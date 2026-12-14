import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { CryptoService } from '../crypto/crypto.service';
import { AuditService } from '../audit/audit.service';
import { PoliciesService } from '../policies/policies.service';
import { AiGatewayClient, GatewayProviderConfig } from './ai-gateway.client';
import { AiGovernanceService } from './ai-governance.service';

export interface AiFlagItem {
  severity: 'HIGH' | 'MEDIUM' | 'LOW';
  code: string;
  check?: string;
  summary: string;
}

export function normalizeAnswerForComparison(
  type: string,
  val: unknown,
): string {
  if (type === 'INTEGER') {
    const n = Number(val);
    return Number.isFinite(n) ? String(Math.round(n)) : String(val).trim();
  }
  if (type === 'MCQ_MULTI') {
    const arr = Array.isArray(val)
      ? val.map((v) => String(v).trim().toUpperCase())
      : String(val)
          .split(',')
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean);
    return Array.from(new Set(arr)).sort().join(',');
  }
  return String(val ?? '').trim().toUpperCase();
}

export function compareAnswersWithKey(
  type: string,
  aiAnswer: unknown,
  storedKey: { type: string; correct: unknown },
): boolean {
  return (
    normalizeAnswerForComparison(type, aiAnswer) ===
    normalizeAnswerForComparison(type, storedKey.correct)
  );
}

export function computeMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

@Injectable()
export class AiReviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly policies: PoliciesService,
    private readonly gateway: AiGatewayClient,
    private readonly governance: AiGovernanceService,
  ) {}

  async runAiReview(
    versionId: string,
    options?: {
      overrideProviderId?: string;
      overrideModelId?: string;
      isVerificationSolveOnly?: boolean;
    },
  ) {
    const version = await this.prisma.questionVersion.findUnique({
      where: { id: versionId },
      include: {
        question: {
          include: {
            subject: { include: { exam: true } },
            topic: true,
          },
        },
      },
    });
    if (!version) throw new NotFoundException('Question version not found');

    const examId = version.question.subject.examId;
    if (await this.governance.isKillSwitchActive(examId)) {
      throw new ForbiddenException('KILL_SWITCH_ACTIVE: AI review is disabled');
    }

    const policy = await this.policies.getActivePolicy(
      version.question.subjectId,
      examId,
      version.question.type,
    );
    if (!policy) throw new BadRequestException('No active approval policy found');

    const providerId =
      options?.overrideProviderId ||
      (await this.governance.resolveDefaultProviderId(version.authorId));

    const runtimeConfig: GatewayProviderConfig = await this.governance.toRuntimeConfig(
      providerId,
      options?.overrideModelId || policy.reviewModelId,
    );

    // Decrypt question content & answer key
    const aad = `${version.questionId}:${version.versionNo}`;
    const contentJson = JSON.parse(
      await this.crypto.decrypt(
        {
          ciphertext: version.encryptedContent,
          nonce: version.contentNonce,
          tag: version.contentTag,
          wrappedKey: version.encryptedContentKey,
          keyId: version.keyId,
        },
        aad,
      ),
    );
    const answerKeyJson = JSON.parse(
      await this.crypto.decrypt(
        {
          ciphertext: version.encryptedAnswer,
          nonce: version.answerNonce,
          tag: version.answerTag,
          wrappedKey: version.encryptedAnswerKey,
          keyId: version.keyId,
        },
        aad,
      ),
    );

    // Minimum data only (P2): no user IDs, humanId, internal UUIDs, or policy data
    const minimalQuestion = {
      type: version.question.type as 'MCQ_SINGLE' | 'MCQ_MULTI' | 'INTEGER',
      stem: contentJson.stem,
      options: (contentJson.options || []).map((o: any) => ({
        label: o.label,
        text: o.text,
      })),
      subjectName: version.question.subject.name,
      topicName: version.question.topic?.name,
      cognitiveLevel: version.question.cognitiveLevel,
      language: contentJson.language || version.question.language || 'EN',
    };

    const minRuns = version.question.isAiGenerated ? 2 : 1;
    const configuredRuns =
      runtimeConfig.providerType === 'LOCAL' && process.env.AI_LOCAL_RUN_COUNT
        ? Number(process.env.AI_LOCAL_RUN_COUNT)
        : policy.aiRunCount || 3;
    const runCount = Math.max(minRuns, Number.isFinite(configuredRuns) ? configuredRuns : 3);
    const solveRuns: Array<{
      answer: unknown;
      confidence: number;
      estimatedDifficulty: number;
      estimatedTimeSeconds: number;
      reasoningSummary: string;
      meta: any;
    }> = [];

    try {
      for (let i = 0; i < runCount; i++) {
        const res = await this.gateway.solve({
          requestId: `solve-${versionId}-${i}-${crypto.randomUUID().slice(0, 8)}`,
          examScope: examId,
          runIndex: i,
          provider: runtimeConfig,
          question: minimalQuestion,
        });
        solveRuns.push({
          ...res.result,
          meta: res.meta,
        });
      }

      // Record exposure (P4)
      await this.governance.recordExposure({
        questionVersionId: versionId,
        providerId,
        providerType: runtimeConfig.providerType,
        modelId: runtimeConfig.modelId,
        operation: 'SOLVE',
      });

      // Our-own-code answer key comparison (H2) & stability check (H3)
      const normalizedAnswers = solveRuns.map((r) =>
        normalizeAnswerForComparison(version.question.type, r.answer),
      );
      const uniqueAnswers = new Set(normalizedAnswers);
      const unstableAnswers = uniqueAnswers.size > 1;

      const allMatchKey = solveRuns.every((r) =>
        compareAnswersWithKey(version.question.type, r.answer, answerKeyJson),
      );
      const keyMismatch = !allMatchKey;

      // Median difficulty & time + spread check
      const difficulties = solveRuns.map((r) => Number(r.estimatedDifficulty));
      const times = solveRuns.map((r) => Number(r.estimatedTimeSeconds));
      const medianDifficulty = computeMedian(difficulties);
      const medianTime = Math.round(computeMedian(times));

      const diffSpread = Math.max(...difficulties) - Math.min(...difficulties);
      const timeSpreadPercent =
        medianTime > 0 ? ((Math.max(...times) - Math.min(...times)) / medianTime) * 100 : 0;

      const spreadExceeded =
        diffSpread > (policy.aiSpreadToleranceDifficulty ?? 25) ||
        timeSpreadPercent > (policy.aiSpreadToleranceTimePercent ?? 30);

      // Structured review call
      const checks = Array.isArray(policy.aiChecks) && policy.aiChecks.length > 0
        ? (policy.aiChecks as string[])
        : [
            'ANSWER_CORRECTNESS',
            'TOPIC_FIT',
            'DIFFICULTY_AND_TIME',
            'CLARITY_AMBIGUITY',
            'OPTION_QUALITY',
            'LANGUAGE',
          ];

      const sendKey =
        Boolean(policy.sendAnswerKeyToProvider) &&
        (runtimeConfig.providerType === 'LOCAL' ||
          runtimeConfig.providerType === 'MOCK' ||
          runtimeConfig.providerType === 'HOSTED');

      const reviewRes = await this.gateway.review({
        requestId: `review-${versionId}-${crypto.randomUUID().slice(0, 8)}`,
        examScope: examId,
        provider: runtimeConfig,
        question: minimalQuestion,
        checks,
        optionalAnswerKey: sendKey ? answerKeyJson : undefined,
      });

      await this.governance.recordExposure({
        questionVersionId: versionId,
        providerId,
        providerType: runtimeConfig.providerType,
        modelId: runtimeConfig.modelId,
        operation: 'REVIEW',
      });

      const flags: AiFlagItem[] = [...(reviewRes.result.flags || [])];
      if (keyMismatch && !flags.some((f) => f.code === 'KEY_MISMATCH')) {
        flags.push({
          severity: 'HIGH',
          code: 'KEY_MISMATCH',
          check: 'ANSWER_CORRECTNESS',
          summary: 'AI blind solve answer did not match the stored answer key.',
        });
      }
      if (unstableAnswers && !flags.some((f) => f.code === 'UNSTABLE_ANSWER')) {
        flags.push({
          severity: 'HIGH',
          code: 'UNSTABLE_ANSWER',
          check: 'ANSWER_CORRECTNESS',
          summary: `AI blind solve produced ${uniqueAnswers.size} distinct answers across ${runCount} runs.`,
        });
      }
      if (spreadExceeded) {
        flags.push({
          severity: 'MEDIUM',
          code: 'AI_SPREAD',
          check: 'DIFFICULTY_AND_TIME',
          summary: `AI difficulty/time spread exceeded tolerance (diffSpread=${diffSpread.toFixed(1)}, timeSpread=${timeSpreadPercent.toFixed(1)}%).`,
        });
      }

      const hasHighFlag = flags.some((f) => f.severity === 'HIGH');
      const hasMediumFlag = flags.some((f) => f.severity === 'MEDIUM');
      const flagCodes = flags.map((f) => ({ severity: f.severity, code: f.code }));

      const fullReportPayload = {
        flags,
        topicFitScore: reviewRes.result.topicFitScore,
        clarityScore: reviewRes.result.clarityScore,
        languageScore: reviewRes.result.languageScore,
        summary: reviewRes.result.summary,
        medianDifficulty,
        medianTimeSeconds: medianTime,
        diffSpread,
        timeSpreadPercent,
        keyMismatch,
        unstableAnswers,
        spreadExceeded,
        runCount,
        runs: solveRuns.map((r, idx) => ({
          runIndex: idx,
          answer: r.answer,
          confidence: r.confidence,
          estimatedDifficulty: r.estimatedDifficulty,
          estimatedTimeSeconds: r.estimatedTimeSeconds,
        })),
        meta: reviewRes.meta,
      };

      // Encrypt report (P3: zero plaintext model responses in DB)
      const enc = await this.crypto.encrypt(JSON.stringify(fullReportPayload), versionId);

      const saved = await this.prisma.aiReviewReport.upsert({
        where: { questionVersionId: versionId },
        create: {
          questionVersionId: versionId,
          providerId,
          modelId: runtimeConfig.modelId,
          modelVersion: runtimeConfig.modelVersion,
          promptTemplateVersion: reviewRes.meta.promptTemplateVersion,
          paramsHash: reviewRes.meta.paramsHash,
          encryptedReport: enc.ciphertext,
          reportNonce: enc.nonce,
          reportTag: enc.tag,
          encryptedReportKey: enc.wrappedKey,
          keyId: enc.keyId,
          hasHighFlag,
          hasMediumFlag,
          keyMismatch,
          unstableAnswers,
          spreadExceeded,
          flagCodes: flagCodes as any,
          aiEstimatedDifficulty: medianDifficulty,
          aiEstimatedTimeSeconds: medianTime,
          runCount,
          status: 'COMPLETED',
        },
        update: {
          providerId,
          modelId: runtimeConfig.modelId,
          modelVersion: runtimeConfig.modelVersion,
          promptTemplateVersion: reviewRes.meta.promptTemplateVersion,
          paramsHash: reviewRes.meta.paramsHash,
          encryptedReport: enc.ciphertext,
          reportNonce: enc.nonce,
          reportTag: enc.tag,
          encryptedReportKey: enc.wrappedKey,
          keyId: enc.keyId,
          hasHighFlag,
          hasMediumFlag,
          keyMismatch,
          unstableAnswers,
          spreadExceeded,
          flagCodes: flagCodes as any,
          aiEstimatedDifficulty: medianDifficulty,
          aiEstimatedTimeSeconds: medianTime,
          runCount,
          status: 'COMPLETED',
          errorCode: null,
        },
      });

      await this.prisma.questionVersion.update({
        where: { id: versionId },
        data: { aiReviewStatus: 'COMPLETED' },
      });

      await this.audit.log({
        action: 'AI_REVIEW_COMPLETED',
        targetType: 'question_version',
        targetId: versionId,
        metadata: {
          modelId: runtimeConfig.modelId,
          modelVersion: runtimeConfig.modelVersion,
          promptTemplateVersion: reviewRes.meta.promptTemplateVersion,
          paramsHash: reviewRes.meta.paramsHash,
          hasHighFlag,
          hasMediumFlag,
          keyMismatch,
          unstableAnswers,
          spreadExceeded,
        },
      });

      return saved;
    } catch (err: any) {
      const errorCode = err?.code || 'AI_REVIEW_ERROR';
      await this.audit.log({
        action: 'AI_REVIEW_FAILED',
        targetType: 'question_version',
        targetId: versionId,
        metadata: { errorCode },
      });
      throw err;
    }
  }

  /**
   * Server-side enforcement of reviewer_sees_ai_report (AFTER_BLIND_ANSWER | HIDDEN).
   * Reviewer can ONLY see the AI report after saving their own blind answer, difficulty rating, and time estimate.
   */
  async getDecryptedReportForReviewer(_versionId: string, _reviewerId: string) {
    throw new ForbiddenException('Reviewer role has been removed');
  }

  async getDecryptedReportForModerator(_versionId: string) {
    throw new ForbiddenException('Moderator role has been removed');
  }

  /**
   * Lists submitted/active question versions (metadata only — H5: never stem/options/answer)
   * so ADMIN/MODERATOR can generate related questions or run local AI review.
   */
  async listSubmittedQuestionMetadata(filters?: {
    subjectId?: string;
    topicId?: string;
    onlyWithoutAiReport?: boolean;
    limit?: number;
  }) {
    const limit = Math.min(Math.max(filters?.limit ?? 50, 1), 100);
    const versions = await this.prisma.questionVersion.findMany({
      where: {
        status: {
          in: ['SUBMITTED', 'SCREENING', 'READY_FOR_REVIEW', 'UNDER_REVIEW', 'MODERATION', 'APPROVED'],
        },
        question: {
          isAiGenerated: false,
          ...(filters?.subjectId ? { subjectId: filters.subjectId } : {}),
          ...(filters?.topicId ? { topicId: filters.topicId } : {}),
        },
      },
      orderBy: { createdAt: 'desc' },
      take: filters?.onlyWithoutAiReport ? limit * 3 : limit,
      select: {
        id: true,
        versionNo: true,
        status: true,
        aiReviewStatus: true,
        createdAt: true,
        question: {
          select: {
            id: true,
            humanId: true,
            type: true,
            cognitiveLevel: true,
            subjectId: true,
            topicId: true,
            subject: { select: { id: true, name: true, code: true } },
            topic: { select: { id: true, name: true } },
          },
        },
      },
    });

    const reports = await this.prisma.aiReviewReport.findMany({
      where: { questionVersionId: { in: versions.map((v) => v.id) } },
      select: {
        questionVersionId: true,
        modelId: true,
        hasHighFlag: true,
        hasMediumFlag: true,
        keyMismatch: true,
        status: true,
      },
    });
    const reportMap = new Map(reports.map((r) => [r.questionVersionId, r]));

    const filtered = filters?.onlyWithoutAiReport
      ? versions.filter((v) => !reportMap.has(v.id)).slice(0, limit)
      : versions.slice(0, limit);

    return filtered.map((v) => {
      const rep = reportMap.get(v.id);
      return {
        versionId: v.id,
        questionId: v.question.id,
        humanId: v.question.humanId,
        versionNo: v.versionNo,
        type: v.question.type,
        cognitiveLevel: v.question.cognitiveLevel,
        status: v.status,
        aiReviewStatus: v.aiReviewStatus,
        hasAiReport: Boolean(rep),
        aiReportSummary: rep
          ? {
              modelId: rep.modelId,
              hasHighFlag: rep.hasHighFlag,
              hasMediumFlag: rep.hasMediumFlag,
              keyMismatch: rep.keyMismatch,
              status: rep.status,
            }
          : null,
        subjectId: v.question.subjectId,
        subjectName: v.question.subject.name,
        subjectCode: v.question.subject.code,
        topicId: v.question.topicId,
        topicName: v.question.topic?.name ?? null,
      };
    });
  }

  /**
   * Runs local AI review on already-submitted questions lacking an AI report.
   * Returns counts and opaque flag statuses only (H5).
   */
  async reviewPendingSubmittedQuestions(limit = 5, actorId?: string) {
    const safeLimit = Math.min(Math.max(limit, 1), 10);
    const providerId = actorId
      ? await this.governance.resolveDefaultProviderId(actorId)
      : undefined;

    const versions = await this.prisma.questionVersion.findMany({
      where: {
        status: { in: ['SUBMITTED', 'SCREENING', 'READY_FOR_REVIEW', 'UNDER_REVIEW', 'MODERATION'] },
        question: { isAiGenerated: false },
      },
      orderBy: { createdAt: 'desc' },
      take: safeLimit * 4,
      select: {
        id: true,
        question: { select: { humanId: true } },
      },
    });

    const existingReports = await this.prisma.aiReviewReport.findMany({
      where: { questionVersionId: { in: versions.map((v) => v.id) } },
      select: { questionVersionId: true },
    });
    const reviewedIds = new Set(existingReports.map((r) => r.questionVersionId));
    const candidates = versions.filter((v) => !reviewedIds.has(v.id)).slice(0, safeLimit);

    let succeeded = 0;
    let failed = 0;
    const results: Array<{
      versionId: string;
      humanId: string;
      status: 'COMPLETED' | 'FAILED';
      hasHighFlag?: boolean;
      hasMediumFlag?: boolean;
      keyMismatch?: boolean;
      errorCode?: string;
    }> = [];

    for (const c of candidates) {
      try {
        const saved = await this.runAiReview(c.id, providerId ? { overrideProviderId: providerId } : undefined);
        succeeded++;
        results.push({
          versionId: c.id,
          humanId: c.question.humanId,
          status: 'COMPLETED',
          hasHighFlag: saved.hasHighFlag,
          hasMediumFlag: saved.hasMediumFlag,
          keyMismatch: saved.keyMismatch,
        });
      } catch (err: any) {
        failed++;
        results.push({
          versionId: c.id,
          humanId: c.question.humanId,
          status: 'FAILED',
          errorCode: err?.code || 'AI_REVIEW_ERROR',
        });
      }
    }

    return {
      processed: candidates.length,
      succeeded,
      failed,
      results,
    };
  }

  private async decryptReport(versionId: string) {
    const report = await this.prisma.aiReviewReport.findUnique({
      where: { questionVersionId: versionId },
    });
    if (!report) return null;

    const plaintext = await this.crypto.decrypt(
      {
        ciphertext: report.encryptedReport,
        nonce: report.reportNonce,
        tag: report.reportTag,
        wrappedKey: report.encryptedReportKey,
        keyId: report.keyId,
      },
      versionId,
    );

    return {
      id: report.id,
      questionVersionId: report.questionVersionId,
      modelId: report.modelId,
      modelVersion: report.modelVersion,
      promptTemplateVersion: report.promptTemplateVersion,
      paramsHash: report.paramsHash,
      hasHighFlag: report.hasHighFlag,
      hasMediumFlag: report.hasMediumFlag,
      keyMismatch: report.keyMismatch,
      unstableAnswers: report.unstableAnswers,
      spreadExceeded: report.spreadExceeded,
      status: report.status,
      createdAt: report.createdAt,
      report: JSON.parse(plaintext),
    };
  }
}
