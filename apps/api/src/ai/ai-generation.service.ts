import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { CryptoService } from '../crypto/crypto.service';
import { AuditService } from '../audit/audit.service';
import { PoliciesService } from '../policies/policies.service';
import { OriginalityService } from '../originality/originality.service';
import { AiGatewayClient } from './ai-gateway.client';
import { AiGovernanceService } from './ai-governance.service';
import { AiAutonomyService } from './ai-autonomy.service';
import { CreateAiGenerationBatchInput } from '@examvault/shared';

@Injectable()
export class AiGenerationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly policies: PoliciesService,
    private readonly originality: OriginalityService,
    private readonly gateway: AiGatewayClient,
    private readonly governance: AiGovernanceService,
    private readonly autonomy: AiAutonomyService,
  ) {}

  /**
   * Create and execute an AI question generation batch.
   * Returns ONLY counts and statuses to ADMIN (H5: ADMIN never reads generated questions).
   */
  async createAndRunBatch(input: CreateAiGenerationBatchInput, adminId: string) {
    if (process.env.AI_GENERATION_BATCH_ENABLED !== 'true') {
      throw new ForbiddenException(
        'FEATURE_DISABLED: AI question generation batch is disabled',
      );
    }

    if (await this.governance.isKillSwitchActive(input.examId)) {
      throw new ForbiddenException('KILL_SWITCH_ACTIVE: AI question generation is disabled');
    }

    const { aiService } = await this.governance.ensureSystemIdentities();
    const subject = await this.prisma.subject.findUniqueOrThrow({
      where: { id: input.subjectId },
    });
    const topic = input.topicId
      ? await this.prisma.topic.findUnique({ where: { id: input.topicId } })
      : null;

    // Pick explicit submitted source question if provided, otherwise 1 random submitted/approved human-authored question
    const pickedSeed = input.sourceQuestionId
      ? await this.pickSeedQuestionById(input.sourceQuestionId)
      : await this.pickRandomSeedQuestion(input.subjectId, input.topicId);
    const effectiveTopicId = input.topicId || pickedSeed?.topicId || null;
    const effectiveTopicName = topic?.name || pickedSeed?.topicName;
    const effectiveSeedConcept = [input.seedConcept?.trim(), pickedSeed?.compactSeed]
      .filter(Boolean)
      .join('\n\n')
      .slice(0, 950) || undefined;

    const policy = await this.policies.getActivePolicy(
      input.subjectId,
      input.examId,
      input.questionType,
    );

    const providerId =
      input.providerId || (await this.governance.resolveDefaultProviderId(adminId));
    const genRuntime = await this.governance.toRuntimeConfig(providerId);
    const reviewProviderId = input.reviewProviderId || providerId;
    const reviewRuntime = await this.governance.toRuntimeConfig(
      reviewProviderId,
      policy?.reviewModelId,
    );

    const batch = await this.prisma.aiGenerationBatch.create({
      data: {
        examId: input.examId,
        subjectId: input.subjectId,
        topicId: effectiveTopicId,
        questionType: input.questionType,
        targetDifficulty: input.targetDifficulty,
        cognitiveLevel: input.cognitiveLevel,
        language: input.language,
        requestedCount: input.count,
        status: 'RUNNING',
        providerId,
        reviewProviderId,
        policyId: policy?.id ?? null,
        createdById: adminId,
      },
    });

    await this.audit.log({
      actorId: adminId,
      action: 'AI_GENERATION_BATCH_CREATED',
      targetType: 'ai_generation_batch',
      targetId: batch.id,
      metadata: {
        examId: input.examId,
        subjectId: input.subjectId,
        requestedCount: input.count,
        modelId: genRuntime.modelId,
        reviewModelId: reviewRuntime.modelId,
      },
    });

    let generatedCount = 0;
    let approvedCount = 0;
    let flaggedCount = 0;
    let rejectedCount = 0;

    try {
      const genRes = await this.gateway.generate({
        requestId: `gen-${batch.id}`,
        examScope: input.examId,
        provider: genRuntime,
        spec: {
          subjectName: subject.name,
          topicName: effectiveTopicName,
          type: input.questionType,
          targetDifficulty: input.targetDifficulty,
          cognitiveLevel: input.cognitiveLevel,
          language: input.language,
          count: input.count,
          seedConcept: effectiveSeedConcept,
        },
      });

      const items = genRes.result.questions || [];
      generatedCount = items.length;

      for (const item of items) {
        // Allocate humanId atomically
        const updatedSub = await this.prisma.subject.update({
          where: { id: subject.id },
          data: { nextSeq: { increment: 1 } },
        });
        const seq = updatedSub.nextSeq - 1;
        const humanId = `EV-${subject.code}-${String(seq).padStart(6, '0')}`;

        const contentObj = {
          type: item.type,
          stem: item.stem,
          options: item.options,
          solution: item.solution,
          language: input.language,
        };
        const answerObj = {
          type: item.type,
          correct: item.correctAnswer,
          ...(item.type === 'INTEGER' ? { tolerance: 0 } : {}),
        };

        const questionId = crypto.randomUUID();
        const aad = `${questionId}:1`;
        const encContent = await this.crypto.encrypt(JSON.stringify(contentObj), aad);
        const encAnswer = await this.crypto.encrypt(JSON.stringify(answerObj), aad);
        const contentCommitment = crypto
          .createHash('sha256')
          .update(JSON.stringify({ content: contentObj, answer: answerObj }))
          .digest('hex');

        const q = await this.prisma.question.create({
          data: {
            id: questionId,
            humanId,
            authorId: aiService.id,
            subjectId: subject.id,
            topicId: effectiveTopicId,
            type: item.type,
            difficulty: item.estimatedDifficulty,
            cognitiveLevel: input.cognitiveLevel,
            estimatedTime: item.estimatedTimeSeconds,
            language: input.language,
            isAiGenerated: true,
            aiBatchId: batch.id,
          },
        });

        const qv = await this.prisma.questionVersion.create({
          data: {
            questionId: q.id,
            versionNo: 1,
            status: 'DRAFT',
            authorId: aiService.id,
            encryptedContent: encContent.ciphertext,
            contentNonce: encContent.nonce,
            contentTag: encContent.tag,
            encryptedContentKey: encContent.wrappedKey,
            encryptedAnswer: encAnswer.ciphertext,
            answerNonce: encAnswer.nonce,
            answerTag: encAnswer.tag,
            encryptedAnswerKey: encAnswer.wrappedKey,
            contentCommitment,
            keyId: encContent.keyId,
            policyVersion: policy?.version ?? 1,
          },
        });

        // Exclusion group for batch-generated questions sharing a seed concept or source question
        if (input.seedConcept || input.sourceQuestionId) {
          await this.prisma.questionExclusionGroup.create({
            data: {
              questionVersionId: qv.id,
              groupId: input.sourceQuestionId
                ? `AI-SRC-${input.sourceQuestionId}`
                : `AI-BATCH-${batch.id}`,
              source: input.sourceQuestionId ? 'AI_SIMILAR_TO_SUBMITTED' : 'AI_BATCH_SEED',
            },
          });
        }

        // State machine: DRAFT -> SUBMITTED -> SCREENING
        await this.prisma.questionVersion.update({
          where: { id: qv.id },
          data: { status: 'SUBMITTED' },
        });
        await this.prisma.questionVersion.update({
          where: { id: qv.id },
          data: { status: 'SCREENING' },
        });

        // Mechanical check 1: Server-side originality screening (H2)
        // Create an OriginalityReport (uses originality-service if online, or clean fallback only when service is offline? Wait: fail closed or call originalityService!)
        await this.runOriginalityOrCreateReport(qv.id);

        // Route through AI review, verification solve, distinct review model check, and H1-H3 autonomy
        const outcome = await this.autonomy.routeQuestionVersion(qv.id, {
          generatingModelId: genRuntime.modelId,
          reviewProviderId,
          reviewModelId: reviewRuntime.modelId,
        });

        if (outcome.finalStatus === 'APPROVED') approvedCount++;
        else if (outcome.finalStatus === 'REJECTED') rejectedCount++;
        else flaggedCount++;
      }

      const completed = await this.prisma.aiGenerationBatch.update({
        where: { id: batch.id },
        data: {
          generatedCount,
          approvedCount,
          flaggedCount,
          rejectedCount,
          status: 'COMPLETED',
          completedAt: new Date(),
        },
      });

      await this.audit.log({
        actorId: adminId,
        action: 'AI_GENERATION_BATCH_COMPLETED',
        targetType: 'ai_generation_batch',
        targetId: batch.id,
        metadata: {
          generatedCount,
          approvedCount,
          flaggedCount,
          rejectedCount,
        },
      });

      return completed;
    } catch (err: any) {
      await this.prisma.aiGenerationBatch.update({
        where: { id: batch.id },
        data: {
          status: 'FAILED',
          errorCode: err?.code || 'GENERATION_FAILED',
          completedAt: new Date(),
        },
      });
      throw err;
    }
  }

  private async pickSeedQuestionById(
    questionId: string,
  ): Promise<{ topicId: string | null; topicName?: string; compactSeed: string } | null> {
    const q = await this.prisma.question.findFirst({
      where: {
        id: questionId,
        versions: {
          some: {
            status: {
              in: ['SUBMITTED', 'SCREENING', 'READY_FOR_REVIEW', 'UNDER_REVIEW', 'MODERATION', 'APPROVED'],
            },
          },
        },
      },
      include: {
        topic: { select: { name: true } },
        versions: {
          where: {
            status: {
              in: ['SUBMITTED', 'SCREENING', 'READY_FOR_REVIEW', 'UNDER_REVIEW', 'MODERATION', 'APPROVED'],
            },
          },
          orderBy: { versionNo: 'desc' },
          take: 1,
        },
      },
    });

    if (!q) {
      throw new BadRequestException('Selected submitted question was not found or is still in DRAFT');
    }
    return this.loadCompactSeedFromQuestion(q);
  }

  /**
   * Picks 1 random human-authored submitted/approved question from the subject (and optional topic)
   * to keep the prompt context window small while anchoring generated questions to real examiner topics.
   */
  private async pickRandomSeedQuestion(
    subjectId: string,
    topicId?: string | null,
  ): Promise<{ topicId: string | null; topicName?: string; compactSeed: string } | null> {
    const candidates = await this.prisma.question.findMany({
      where: {
        subjectId,
        isAiGenerated: false,
        ...(topicId ? { topicId } : {}),
        versions: {
          some: {
            status: {
              in: ['SUBMITTED', 'SCREENING', 'READY_FOR_REVIEW', 'UNDER_REVIEW', 'MODERATION', 'APPROVED'],
            },
          },
        },
      },
      take: 25,
      include: {
        topic: { select: { name: true } },
        versions: {
          where: {
            status: {
              in: ['SUBMITTED', 'SCREENING', 'READY_FOR_REVIEW', 'UNDER_REVIEW', 'MODERATION', 'APPROVED'],
            },
          },
          orderBy: { versionNo: 'desc' },
          take: 1,
        },
      },
    });

    if (candidates.length === 0) return null;
    const chosen = candidates[crypto.randomInt(0, candidates.length)];
    return this.loadCompactSeedFromQuestion(chosen);
  }

  private async loadCompactSeedFromQuestion(
    chosen: any,
  ): Promise<{ topicId: string | null; topicName?: string; compactSeed: string } | null> {
    const ver = chosen.versions?.[0];
    if (!ver) return null;

    try {
      const aad = `${chosen.id}:${ver.versionNo}`;
      const contentJson = JSON.parse(
        await this.crypto.decrypt(
          {
            ciphertext: ver.encryptedContent,
            nonce: ver.contentNonce,
            tag: ver.contentTag,
            wrappedKey: ver.encryptedContentKey,
            keyId: ver.keyId,
          },
          aad,
        ),
      );

      const optsText = Array.isArray(contentJson.options)
        ? ' Options: ' +
          contentJson.options
            .slice(0, 4)
            .map((o: any) => `${o.label}) ${String(o.text || '').slice(0, 80)}`)
            .join('; ')
        : '';

      const compactSeed = `Reference question (${chosen.type}): ${String(contentJson.stem || '').slice(0, 450)}${optsText}`.slice(
        0,
        700,
      );

      return {
        topicId: chosen.topicId ?? null,
        topicName: chosen.topic?.name,
        compactSeed,
      };
    } catch {
      return null;
    }
  }

  private async runOriginalityOrCreateReport(versionId: string) {
    const health = await this.originality.checkHealth();
    if (health.available) {
      await this.originality.screenQuestion(versionId);
      return;
    }
    // If originality-service is offline in unit test env without Docker, record a clean report ONLY if explicitly allowed;
    // otherwise fail closed by throwing!
    if (process.env.ALLOW_OFFLINE_ORIGINALITY_FOR_TESTS === 'true') {
      await this.prisma.originalityReport.create({
        data: {
          questionVersionId: versionId,
          riskLevel: 'NONE',
          highestScore: 0,
          serviceVersion: 'offline-test-stub',
        },
      });
      return;
    }
    throw new BadRequestException(
      'ORIGINALITY_SERVICE_UNAVAILABLE: Server-side originality screening is required before AI approval (H2)',
    );
  }

  /**
   * Returns batch counts and statuses ONLY (H5: ADMIN never reads generated questions).
   */
  async listBatches() {
    return this.prisma.aiGenerationBatch.findMany({
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        examId: true,
        subjectId: true,
        topicId: true,
        questionType: true,
        targetDifficulty: true,
        cognitiveLevel: true,
        language: true,
        requestedCount: true,
        generatedCount: true,
        approvedCount: true,
        flaggedCount: true,
        rejectedCount: true,
        status: true,
        providerId: true,
        reviewProviderId: true,
        errorCode: true,
        createdAt: true,
        completedAt: true,
      },
    });
  }
}
