import { Inject, Injectable, Logger } from '@nestjs/common';
import * as crypto from 'crypto';
import {
  decideIntake,
  DEFAULT_FLAG_ACTIONS,
  IntakePolicySnapshot,
} from '@examvault/shared';
import { PrismaService } from '../prisma/prisma.service';
import { CryptoService } from '../crypto/crypto.service';
import { AuditService } from '../audit/audit.service';
import { PoliciesService } from '../policies/policies.service';
import { KEY_PROVIDER, KeyProvider } from '../crypto/key-provider.interface';
import { AiGatewayClient } from './ai-gateway.client';
import { AiGovernanceService } from './ai-governance.service';

@Injectable()
export class AiIntakeService {
  private readonly logger = new Logger(AiIntakeService.name);
  private readonly processingVersions = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly cryptoSvc: CryptoService,
    private readonly audit: AuditService,
    private readonly policies: PoliciesService,
    private readonly gateway: AiGatewayClient,
    private readonly governance: AiGovernanceService,
    @Inject(KEY_PROVIDER) private readonly keyProvider: KeyProvider,
  ) {}

  private normalizeAnswer(val: unknown): string {
    if (Array.isArray(val)) return [...val].map(String).sort().join(',');
    if (val === undefined || val === null) return '';
    return String(val).trim().toUpperCase();
  }

  private median(nums: number[]): number {
    if (nums.length === 0) return 50;
    const sorted = [...nums].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 !== 0
      ? sorted[mid]
      : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  private async signApprovalPayload(payload: {
    questionId: string;
    versionNo: number;
    contentCommitment: string;
    modelId: string;
    modelDigest: string;
    promptTemplateVersion: string;
    policySnapshotId: string;
    finalDifficulty: number;
    finalTimeSeconds: number;
    timestamp: string;
  }): Promise<string> {
    const canonical = [
      payload.questionId,
      String(payload.versionNo),
      payload.contentCommitment,
      payload.modelId,
      payload.modelDigest,
      payload.promptTemplateVersion,
      payload.policySnapshotId,
      String(payload.finalDifficulty),
      String(payload.finalTimeSeconds),
      payload.timestamp,
    ].join('|');
    const sigBuf = await this.keyProvider.sign(Buffer.from(canonical, 'utf8'));
    return sigBuf.toString('base64');
  }

  /**
   * Process a question version in AI_REVIEW (idempotent, fail-closed).
   */
  async processVersion(versionId: string): Promise<{
    outcome: 'APPROVE' | 'REJECT' | 'HOLD' | 'SKIPPED';
    reasonCodes: string[];
  }> {
    if (this.processingVersions.has(versionId)) {
      return { outcome: 'SKIPPED', reasonCodes: ['ALREADY_PROCESSING'] };
    }
    this.processingVersions.add(versionId);

    try {
      const version = await this.prisma.questionVersion.findUnique({
        where: { id: versionId },
        include: {
          question: {
            include: {
              subject: { include: { exam: true, topics: true } },
              topic: true,
            },
          },
          originalityReport: true,
        },
      });

      if (!version || version.status !== 'AI_REVIEW') {
        return { outcome: 'SKIPPED', reasonCodes: ['NOT_IN_AI_REVIEW'] };
      }

      const exam = version.question.subject.exam;
      const examId = exam.id;

      // Kill switch -> HOLD
      if (await this.governance.isKillSwitchActive(examId)) {
        await this.audit.log({
          action: 'AI_HOLD',
          targetType: 'question_version',
          targetId: versionId,
          metadata: { reason: 'KILL_SWITCH_ACTIVE' },
        });
        return { outcome: 'HOLD', reasonCodes: ['KILL_SWITCH_ACTIVE'] };
      }

      const policy = await this.policies.getActivePolicy(
        version.question.subjectId,
        examId,
        version.question.type,
      );
      if (!policy) {
        await this.audit.log({
          action: 'AI_HOLD',
          targetType: 'question_version',
          targetId: versionId,
          metadata: { reason: 'NO_ACTIVE_POLICY' },
        });
        return { outcome: 'HOLD', reasonCodes: ['NO_ACTIVE_POLICY'] };
      }

      const policySnapshot: IntakePolicySnapshot = {
        aiRunsSolve: (policy as any).aiRunsSolve ?? 3,
        minKeyAgreement: (policy as any).minKeyAgreement ?? 3,
        stabilityMin: (policy as any).stabilityMin ?? 3,
        aiRunCount: policy.aiRunCount ?? 3,
        topicConfidenceMin: (policy as any).topicConfidenceMin ?? 0.8,
        difficultyGapTolerance: (policy as any).difficultyGapTolerance ?? 30,
        flagActions: ((policy as any).flagActions as Record<string, any>) || DEFAULT_FLAG_ACTIONS,
      };

      const runtimeConfig = await this.governance.toRuntimeConfig(
        undefined,
        policy.reviewModelId,
      );

      // Decrypt content & answer key locally; NEVER send answer key or solution to AI gateway
      const aad = `${version.questionId}:${version.versionNo}`;
      const contentJson = JSON.parse(
        await this.cryptoSvc.decrypt(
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
      const answerJson = JSON.parse(
        await this.cryptoSvc.decrypt(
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

      const minimalQuestion = {
        type: version.question.type as 'MCQ_SINGLE' | 'MCQ_MULTI' | 'INTEGER',
        stem: contentJson.stem,
        options: Array.isArray(contentJson.options)
          ? contentJson.options.map((o: any) => ({ label: o.label, text: o.text }))
          : undefined,
        subjectName: version.question.subject.name,
        topicName: version.question.topic?.name,
        language: version.question.language,
      };

      const topicNames = (version.question.subject.topics || []).map((t: any) => t.name);
      const expectedKey = this.normalizeAnswer(answerJson.correct);

      // 1. N independent blind solves (stem & options ONLY)
      const solveAnswers: string[] = [];
      const solveDiffs: number[] = [];
      const solveTimes: number[] = [];
      let aiAvailable = true;
      let aiOutputValid = true;
      let modelDigest = runtimeConfig.modelVersion;
      let promptTemplateVersion = 'v1.0.0';
      let paramsHash = '';

      for (let i = 0; i < policySnapshot.aiRunsSolve; i++) {
        let solved = false;
        for (let attempt = 0; attempt < 2 && !solved; attempt++) {
          try {
            const res = await this.gateway.solve({
              requestId: `intake-solve-${versionId}-${i}-${attempt}-${crypto.randomUUID().slice(0, 8)}`,
              examScope: examId,
              runIndex: i,
              provider: runtimeConfig,
              question: minimalQuestion,
            });
            solveAnswers.push(this.normalizeAnswer(res.result.answer));
            solveDiffs.push(res.result.estimatedDifficulty);
            solveTimes.push(res.result.estimatedTimeSeconds);
            modelDigest = res.meta.modelVersion || runtimeConfig.modelVersion;
            promptTemplateVersion = res.meta.promptTemplateVersion;
            paramsHash = res.meta.paramsHash;
            solved = true;
          } catch (err: any) {
            const msg = String(err?.message || '');
            if (attempt === 1) {
              if (msg.includes('INVALID_MODEL_OUTPUT')) aiOutputValid = false;
              else aiAvailable = false;
            }
          }
        }
        if (!aiAvailable || !aiOutputValid) break;
      }

      // 2. Local comparison in OUR code
      let agreementCount = 0;
      const freqMap = new Map<string, number>();
      for (const ans of solveAnswers) {
        if (ans === expectedKey) agreementCount++;
        freqMap.set(ans, (freqMap.get(ans) || 0) + 1);
      }
      let modalFrequency = 0;
      let modalAnswer: string | null = null;
      for (const [ans, count] of freqMap.entries()) {
        if (count > modalFrequency) {
          modalFrequency = count;
          modalAnswer = ans;
        }
      }

      // 3. Review calls (aiRunCount times)
      const reviewFlags: Array<{ severity: 'HIGH' | 'MEDIUM' | 'LOW'; code: string }> = [];
      const rationales: string[] = [];
      let bestFitTopic: string | undefined;
      let topicConfidence: number | undefined;
      const reviewDiffs: number[] = [...solveDiffs];
      const reviewTimes: number[] = [...solveTimes];

      if (aiAvailable && aiOutputValid) {
        for (let r = 0; r < policySnapshot.aiRunCount; r++) {
          let reviewed = false;
          for (let attempt = 0; attempt < 2 && !reviewed; attempt++) {
            try {
              const rev = await this.gateway.review({
                requestId: `intake-rev-${versionId}-${r}-${attempt}-${crypto.randomUUID().slice(0, 8)}`,
                examScope: examId,
                provider: runtimeConfig,
                question: minimalQuestion,
                checks: ['ANSWER_CORRECTNESS', 'TOPIC_FIT', 'DIFFICULTY_AND_TIME', 'CLARITY_AMBIGUITY', 'OPTION_QUALITY', 'LANGUAGE'],
                topicNames,
              } as any);
              for (const f of rev.result.flags || []) {
                reviewFlags.push({ severity: f.severity, code: f.code });
                if (f.summary) rationales.push(String(f.summary).slice(0, 300));
              }
              if (rev.result.summary) rationales.push(String(rev.result.summary).slice(0, 300));
              if ((rev.result as any).bestFitTopic) bestFitTopic = (rev.result as any).bestFitTopic;
              if ((rev.result as any).topicConfidence !== undefined) {
                topicConfidence = (rev.result as any).topicConfidence;
              }
              reviewDiffs.push(rev.result.estimatedDifficulty);
              reviewTimes.push(rev.result.estimatedTimeSeconds);
              reviewed = true;
            } catch (err: any) {
              const msg = String(err?.message || '');
              if (attempt === 1) {
                if (msg.includes('INVALID_MODEL_OUTPUT')) aiOutputValid = false;
                else aiAvailable = false;
              }
            }
          }
          if (!aiAvailable || !aiOutputValid) break;
        }
      }

      const mechPassed =
        !version.originalityReport ||
        (version.originalityReport.riskLevel !== 'EXACT' &&
          version.originalityReport.riskLevel !== 'HIGH' &&
          !(
            version.originalityReport.riskLevel === 'MEDIUM' &&
            ((policy as any).duplicateMediumAction || 'REJECT') === 'REJECT'
          ));

      const decision = decideIntake(
        policySnapshot,
        {
          passed: mechPassed,
          duplicateRisk: (version.originalityReport?.riskLevel as any) || 'NONE',
          reasonCodes: mechPassed ? [] : ['DUPLICATE_RISK'],
        },
        {
          available: aiAvailable,
          outputValid: aiOutputValid,
          gateOpen: exam.aiIntakeStatus === 'OPEN',
          agreementCount,
          modalFrequency,
          aiDifficultyMedian: this.median(reviewDiffs),
          aiTimeMedian: Math.round(this.median(reviewTimes)),
          examinerDifficulty: version.question.difficulty,
          examinerTimeSeconds: version.question.estimatedTime,
          flags: reviewFlags,
          bestFitTopic,
          authorTopic: version.question.topic?.name,
          topicConfidence,
        },
      );

      // Persist run (plaintext codes/numbers) + encrypted rationales
      const aiChosenOption =
        decision.reasonCodes.includes('KEY_MISMATCH') ? modalAnswer : null;

      const intakeRun = await this.prisma.aiIntakeRun.create({
        data: {
          questionVersionId: versionId,
          modelId: runtimeConfig.modelId,
          modelDigest,
          promptTemplateVersion,
          paramsHash: paramsHash || 'uncomputed',
          policySnapshotId: policy.id,
          agreementCount,
          modalFrequency,
          aiSolveRuns: policySnapshot.aiRunsSolve,
          aiDifficultyMedian: this.median(reviewDiffs),
          aiTimeMedian: Math.round(this.median(reviewTimes)),
          flagCodes: decision.computedFlags,
          aiChosenOption,
          outcome: decision.outcome,
          reasonCodes: decision.reasonCodes,
          errorCode: decision.outcome === 'HOLD' ? decision.reasonCodes[0] : null,
        },
      });

      if (rationales.length > 0) {
        const encRat = await this.cryptoSvc.encrypt(
          JSON.stringify(rationales.map((r) => r.slice(0, 300))),
          `intake-rationale:${intakeRun.id}`,
        );
        await this.prisma.aiIntakeRationale.create({
          data: {
            intakeRunId: intakeRun.id,
            encryptedRationales: encRat.ciphertext,
            nonce: encRat.nonce,
            tag: encRat.tag,
            wrappedKey: encRat.wrappedKey,
            keyId: encRat.keyId,
          },
        });
      }

      if (decision.outcome === 'HOLD') {
        await this.audit.log({
          action: 'AI_HOLD',
          targetType: 'question_version',
          targetId: versionId,
          metadata: { reasonCodes: decision.reasonCodes },
        });
        return { outcome: 'HOLD', reasonCodes: decision.reasonCodes };
      }

      if (decision.outcome === 'REJECT') {
        await this.prisma.questionVersion.update({
          where: { id: versionId },
          data: { status: 'REJECTED_BY_AI' },
        });
        await this.audit.log({
          action: 'INTAKE_DECIDED',
          targetType: 'question_version',
          targetId: versionId,
          metadata: {
            outcome: 'REJECT',
            reasonCodes: decision.reasonCodes,
            agreementCount,
            modalFrequency,
          },
        });
        return { outcome: 'REJECT', reasonCodes: decision.reasonCodes };
      }

      // APPROVE: insert append-only approval + transition AI_REVIEW -> APPROVED in ONE transaction
      const now = new Date();
      const signature = await this.signApprovalPayload({
        questionId: version.questionId,
        versionNo: version.versionNo,
        contentCommitment: version.contentCommitment,
        modelId: runtimeConfig.modelId,
        modelDigest,
        promptTemplateVersion,
        policySnapshotId: policy.id,
        finalDifficulty: decision.finalDifficulty,
        finalTimeSeconds: decision.finalTimeSeconds,
        timestamp: now.toISOString(),
      });

      await this.prisma.$transaction(async (tx) => {
        const fresh = await tx.questionVersion.findUnique({ where: { id: versionId } });
        if (!fresh || fresh.status !== 'AI_REVIEW') {
          return; // Idempotent guard
        }

        // Retire any previous APPROVED version in the same lineage
        await tx.questionVersion.updateMany({
          where: {
            questionId: version.questionId,
            id: { not: versionId },
            status: 'APPROVED',
          },
          data: {
            status: 'RETIRED',
            supersededAt: now,
            retirementReason: 'SUPERSEDED',
          },
        });

        await tx.aiIntakeApproval.create({
          data: {
            questionId: version.questionId,
            versionNo: version.versionNo,
            contentCommitment: version.contentCommitment,
            modelId: runtimeConfig.modelId,
            modelDigest,
            promptTemplateVersion,
            policySnapshotId: policy.id,
            mechanicalResults: {
              passed: mechPassed,
              duplicateRisk: version.originalityReport?.riskLevel || 'NONE',
              reasonCodes: [],
            },
            decisionInputs: {
              agreementCount,
              modalFrequency,
              aiDifficultyMedian: this.median(reviewDiffs),
              aiTimeMedian: Math.round(this.median(reviewTimes)),
              examinerDifficulty: version.question.difficulty,
              examinerTimeSeconds: version.question.estimatedTime,
              flags: reviewFlags,
              bestFitTopic,
              authorTopic: version.question.topic?.name,
              topicConfidence,
            },
            finalDifficulty: decision.finalDifficulty,
            finalTimeSeconds: decision.finalTimeSeconds,
            difficultySource: 'COMBINED_ESTIMATE',
            timestamp: now,
            signature,
          },
        });

        await tx.questionVersion.update({
          where: { id: versionId },
          data: {
            status: 'APPROVED',
            finalDifficulty: decision.finalDifficulty,
            finalTimeSeconds: decision.finalTimeSeconds,
            finalDifficultySource: 'COMBINED_ESTIMATE',
            aiReviewStatus: 'APPROVED',
          },
        });
      });

      await this.audit.log({
        action: 'AI_INTAKE_APPROVED',
        targetType: 'question_version',
        targetId: versionId,
        metadata: {
          modelId: runtimeConfig.modelId,
          modelDigest,
          agreementCount,
          finalDifficulty: decision.finalDifficulty,
          finalTimeSeconds: decision.finalTimeSeconds,
        },
      });

      await this.audit.log({
        action: 'INTAKE_DECIDED',
        targetType: 'question_version',
        targetId: versionId,
        metadata: {
          outcome: 'APPROVE',
          reasonCodes: [],
          agreementCount,
          modalFrequency,
        },
      });

      return { outcome: 'APPROVE', reasonCodes: [] };
    } finally {
      this.processingVersions.delete(versionId);
    }
  }

  /**
   * Independent eligibility verification (Section 8):
   * Rejects manually set APPROVED statuses, tampered flags/counts, or forged signatures.
   */
  async verifyVersionEligibility(versionId: string): Promise<{
    eligible: boolean;
    reason?: string;
  }> {
    const version = await this.prisma.questionVersion.findUnique({
      where: { id: versionId },
    });
    if (!version || version.status !== 'APPROVED' || version.retiredById || version.supersededAt) {
      return { eligible: false, reason: 'NOT_APPROVED_OR_RETIRED' };
    }

    const profile = await this.prisma.examinerProfile.findUnique({
      where: { userId: version.authorId },
    });
    if (profile?.quarantined) {
      return { eligible: false, reason: 'EXAMINER_QUARANTINED' };
    }

    const aiApproval = await this.prisma.aiIntakeApproval.findUnique({
      where: {
        questionId_versionNo: {
          questionId: version.questionId,
          versionNo: version.versionNo,
        },
      },
    });

    if (aiApproval) {
      if (aiApproval.contentCommitment !== version.contentCommitment) {
        return { eligible: false, reason: 'CONTENT_COMMITMENT_MISMATCH' };
      }
      const canonical = [
        aiApproval.questionId,
        String(aiApproval.versionNo),
        aiApproval.contentCommitment,
        aiApproval.modelId,
        aiApproval.modelDigest,
        aiApproval.promptTemplateVersion,
        aiApproval.policySnapshotId,
        String(aiApproval.finalDifficulty),
        String(aiApproval.finalTimeSeconds),
        aiApproval.timestamp.toISOString(),
      ].join('|');
      const sigOk = await this.keyProvider.verify(
        Buffer.from(canonical, 'utf8'),
        Buffer.from(aiApproval.signature, 'base64'),
      );
      if (!sigOk) {
        return { eligible: false, reason: 'INVALID_AI_APPROVAL_SIGNATURE' };
      }

      const policy = await this.prisma.approvalPolicy.findUnique({
        where: { id: aiApproval.policySnapshotId },
      });
      if (!policy) {
        return { eligible: false, reason: 'MISSING_POLICY_SNAPSHOT' };
      }
      const snap: IntakePolicySnapshot = {
        aiRunsSolve: (policy as any).aiRunsSolve ?? 3,
        minKeyAgreement: (policy as any).minKeyAgreement ?? 3,
        stabilityMin: (policy as any).stabilityMin ?? 3,
        aiRunCount: policy.aiRunCount ?? 3,
        topicConfidenceMin: (policy as any).topicConfidenceMin ?? 0.8,
        difficultyGapTolerance: (policy as any).difficultyGapTolerance ?? 30,
        flagActions: ((policy as any).flagActions as Record<string, any>) || DEFAULT_FLAG_ACTIONS,
      };
      const di = aiApproval.decisionInputs as any;
      const mech = aiApproval.mechanicalResults as any;
      const rerun = decideIntake(snap, mech, {
        available: true,
        outputValid: true,
        gateOpen: true,
        ...di,
      });
      if (rerun.outcome !== 'APPROVE') {
        return { eligible: false, reason: 'DECISION_RECOMPUTATION_FAILED' };
      }
      return { eligible: true };
    }

    // Legacy human approval fallback
    const legacy = await this.prisma.approval.findFirst({
      where: {
        questionId: version.questionId,
        versionNo: version.versionNo,
        contentCommitment: version.contentCommitment,
        approvalPath: 'LEGACY_HUMAN',
        decision: 'APPROVE',
      },
    });
    if (legacy) {
      return { eligible: true };
    }

    return { eligible: false, reason: 'NO_VALID_APPROVAL_RECORD' };
  }
}
