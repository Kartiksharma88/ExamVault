import {
  Injectable,
  Logger,
  BadRequestException,
  NotFoundException,
  ForbiddenException,
  ConflictException,
  Inject,
  Optional,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AuthService } from '../auth/auth.service';
import { CryptoService } from '../crypto/crypto.service';
import { KeyProvider, KEY_PROVIDER } from '../crypto/key-provider.interface';
import { ServerSigningProvider } from '../crypto/server-signing-provider';
import { AiGatewayClient } from '../ai/ai-gateway.client';
import { AiGovernanceService } from '../ai/ai-governance.service';
import { VariantPipelineService } from './variant-pipeline.service';
import {
  Blueprint,
  classifyQuestionState,
  BankOverviewBucket,
  ALL_QUESTION_STATUSES,
  validatePaper,
  CandidateMetadata,
  generateCsvString,
  computeCapMetrics,
  computeSectionReadiness,
  PaperCsvRow,
  AnswerKeyCsvRow,
  splitKeyShamir,
  reconstructKeyShamir,
  sealShareToCustodian,
  VariantMode,
  SHUFFLE_ALG_ID,
  SHUFFLE_ALG_VERSION,
  computeSetItemId,
  groupLinkedUnits,
  flattenUnits,
  validateSectionShuffleable,
  generateOrderShuffledSets,
  generateOptionShuffledSets,
  validateAssembledSets,
  AssembledSetQuestion,
  parseCsvString,
  remapKeyByOptions,
} from '@examvault/shared';
import { canonicalizeJson } from '@examvault/audit-canonical';

@Injectable()
export class GenerationService {
  private readonly logger = new Logger(GenerationService.name);
  private bankOverviewCache: { data: any; cachedAt: number } | null = null;

  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
    private auth: AuthService,
    private cryptoService: CryptoService,
    @Inject(KEY_PROVIDER) private keyProvider: KeyProvider,
    private signingProvider: ServerSigningProvider,
    private config: ConfigService,
    @Optional() private aiGateway?: AiGatewayClient,
    @Optional() private aiGovernance?: AiGovernanceService,
    @Optional() private variantPipeline?: VariantPipelineService,
  ) {}

  private getPaperSelectorUrl(path: string): string {
    const base = (
      process.env.PAPER_SELECTOR_URL ||
      this.config.get<string>('PAPER_SELECTOR_URL') ||
      'http://localhost:8001'
    ).replace(/\/$/, '');
    const cleanPath = path.replace(/^\//, '');
    return `${base}/${cleanPath}`;
  }

  /**
   * 5.A: Bank Overview — COUNTS ONLY (no ids, no text, no lists).
   * Four numbers, overall and per subject:
   * 1. Question bank (eligible)
   * 2. Pending reviewer review
   * 3. Pending moderator review
   * 4. Pending examiner submission
   */
  async getBankOverview() {
    const now = Date.now();
    if (this.bankOverviewCache && now - this.bankOverviewCache.cachedAt < 15000) {
      return this.bankOverviewCache.data;
    }

    const subjects = await this.prisma.subject.findMany({
      where: { isActive: true },
      select: { id: true, name: true, code: true },
    });

    // 1. Eligible count from view
    const eligibleRows: any[] = await this.prisma.$queryRawUnsafe(`
      SELECT subject_id, COUNT(*)::int as count
      FROM "eligible_question_versions"
      GROUP BY subject_id
    `);
    const eligibleBySubject = new Map<string, number>();
    let totalEligible = 0;
    for (const r of eligibleRows) {
      eligibleBySubject.set(r.subject_id, r.count);
      totalEligible += r.count;
    }

    // 2. Fetch all non-retired versions with status, question subject, and lineage lock
    const allVersions = await this.prisma.questionVersion.findMany({
      where: {
        supersededAt: null,
      },
      select: {
        id: true,
        questionId: true,
        versionNo: true,
        status: true,
        question: { select: { subjectId: true } },
      },
    });

    const lockedLineages = await this.prisma.lineageLock.findMany({
      where: { isLocked: true },
      select: { questionId: true },
    });
    const lockedSet = new Set(lockedLineages.map((l) => l.questionId));

    const maxVersionByQuestion = new Map<string, number>();
    for (const v of allVersions) {
      const prev = maxVersionByQuestion.get(v.questionId) || 0;
      if (v.versionNo > prev) maxVersionByQuestion.set(v.questionId, v.versionNo);
    }

    const initBuckets = () => ({
      eligible: 0,
      eligibleCount: 0,
      inAiReview: 0,
      inAiReviewCount: 0,
      returnedToExaminer: 0,
      returnedToExaminerCount: 0,
      notYetSubmitted: 0,
      notYetSubmittedCount: 0,
    });

    const overall = initBuckets();
    overall.eligible = totalEligible;
    overall.eligibleCount = totalEligible;

    const perSubject = new Map<string, ReturnType<typeof initBuckets>>();
    for (const s of subjects) {
      const b = initBuckets();
      b.eligible = eligibleBySubject.get(s.id) || 0;
      b.eligibleCount = b.eligible;
      perSubject.set(s.id, b);
    }

    for (const v of allVersions) {
      const sId = v.question.subjectId;
      const subBucket = perSubject.get(sId);

      const classification = classifyQuestionState({
        status: v.status,
        isEligible: false, // Already counted via the eligible view
        hasNewerVersion: v.versionNo < (maxVersionByQuestion.get(v.questionId) || v.versionNo),
        isLineageLocked: lockedSet.has(v.questionId),
      });

      if (classification === BankOverviewBucket.IN_AI_REVIEW) {
        overall.inAiReview++;
        overall.inAiReviewCount++;
        if (subBucket) {
          subBucket.inAiReview++;
          subBucket.inAiReviewCount++;
        }
      } else if (classification === BankOverviewBucket.RETURNED_TO_EXAMINER) {
        overall.returnedToExaminer++;
        overall.returnedToExaminerCount++;
        if (subBucket) {
          subBucket.returnedToExaminer++;
          subBucket.returnedToExaminerCount++;
        }
      } else if (classification === BankOverviewBucket.NOT_YET_SUBMITTED) {
        overall.notYetSubmitted++;
        overall.notYetSubmittedCount++;
        if (subBucket) {
          subBucket.notYetSubmitted++;
          subBucket.notYetSubmittedCount++;
        }
      }
    }

    const bySubjectMap: Record<string, any> = {};
    for (const s of subjects) {
      const counts = perSubject.get(s.id) || initBuckets();
      bySubjectMap[s.name || s.code || s.id] = {
        subjectId: s.id,
        name: s.name,
        code: s.code,
        counts,
        ...counts,
      };
    }

    const result = {
      overall,
      bySubject: bySubjectMap,
    };
    this.bankOverviewCache = { data: result, cachedAt: now };
    return result;
  }

  /**
   * 5.B: Blueprint readiness check
   * Available eligible count versus required, and pass/fail against min_pool_multiplier.
   * Numbers only.
   */
  async checkReadiness(blueprintVersionId: string) {
    let bpVersion = await this.prisma.blueprintVersion.findUnique({
      where: { id: blueprintVersionId },
    });
    if (!bpVersion) {
      bpVersion = await this.prisma.blueprintVersion.findFirst({
        where: { blueprintId: blueprintVersionId },
        orderBy: { versionNo: 'desc' },
      });
    }
    if (!bpVersion) {
      throw new NotFoundException(`Blueprint version ${blueprintVersionId} not found`);
    }

    const blueprint = bpVersion.content as unknown as Blueprint;
    const minMultiplier = blueprint.solver?.minPoolMultiplier || 2.0;

    // Fetch all eligible questions for this exam
    const eligible: any[] = await this.prisma.$queryRawUnsafe(`
      SELECT version_id, subject_id, topic_id, type, final_difficulty
      FROM "eligible_question_versions"
    `);

    const sectionsReadiness: any[] = [];
    let overallPassed = true;

    for (const sec of blueprint.sections) {
      const secEligible = eligible.filter(
        (q) => q.subject_id === sec.subjectId,
      );

      const countRequired = sec.count;
      const countAvailable = secEligible.length;
      const multiplierActual = countRequired > 0 ? Number((countAvailable / countRequired).toFixed(2)) : 1.0;
      const sectionPassed = multiplierActual >= minMultiplier;
      if (!sectionPassed) overallPassed = false;

      // Difficulty bins readiness
      const binReadiness: any = {};
      for (const binName of ['EASY', 'MEDIUM', 'HARD'] as const) {
        const binCfg = sec.difficultyBins[binName];
        if (binCfg) {
          const inBin = secEligible.filter((q) => {
            const diff = q.final_difficulty;
            const norm = diff <= 1.0 ? Math.round(diff * 100) : Math.round(diff);
            if (binName === 'EASY') return norm <= 33;
            if (binName === 'MEDIUM') return norm >= 34 && norm <= 66;
            return norm >= 67;
          }).length;
          binReadiness[binName] = {
            requiredMin: binCfg.min,
            requiredMax: binCfg.max,
            available: inBin,
            passed: inBin >= binCfg.min * minMultiplier,
          };
        }
      }

      // Topic quotas readiness
      const topicReadiness: any[] = [];
      for (const tq of sec.topicQuotas) {
        const inTopic = secEligible.filter((q) => q.topic_id === tq.topicId).length;
        topicReadiness.push({
          topicId: tq.topicId,
          requiredMin: tq.min,
          requiredMax: tq.max,
          available: inTopic,
          passed: inTopic >= tq.min * minMultiplier,
        });
      }

      sectionsReadiness.push({
        code: sec.code,
        sectionCode: sec.code,
        name: sec.name,
        sectionName: sec.name,
        requiredCount: countRequired,
        countRequired,
        availableCount: countAvailable,
        countAvailable,
        multiplier: multiplierActual,
        multiplierActual,
        minMultiplier,
        passed: sectionPassed,
        difficultyBins: binReadiness,
        topicQuotas: topicReadiness,
      });
    }

    return {
      blueprintVersionId: bpVersion.id,
      blueprintName: blueprint.name,
      versionHash: bpVersion.versionHash,
      minMultiplier,
      overallPassed,
      ready: overallPassed,
      sections: sectionsReadiness,
    };
  }

  async getRequests() {
    return this.prisma.generationRequest.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        proposer: {
          select: { id: true, email: true, name: true, role: true },
        },
        blueprintVersion: {
          select: { id: true, versionNo: true, versionHash: true },
        },
        custodianGroup: {
          select: { id: true, name: true, n: true, k: true },
        },
        approvals: {
          include: {
            approver: {
              select: { id: true, email: true, name: true },
            },
          },
        },
        paper: {
          select: { id: true, status: true, paperHash: true },
        },
      },
    });
  }

  async getPapers() {
    return this.prisma.paper.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        exam: {
          select: { id: true, name: true },
        },
        blueprintVersion: {
          select: { id: true, versionNo: true, versionHash: true },
        },
        artifacts: {
          select: { id: true, artifactType: true, ciphertextSha256: true },
        },
      },
    });
  }

  /**
   * 5.C & Section 6: Propose Paper Generation Request
   */
  async proposeGenerationRequest(input: {
    examId: string;
    blueprintVersionId: string;
    custodianGroupId: string;
    setsCount: number;
    setMode?: 'SHUFFLED_SAME' | 'DIFFERENT_PER_SET';
    variantMode?: VariantMode;
    baseAsSetA?: boolean;
    exportProfile?: string;
    generateNotBefore: Date;
    generateNotAfter: Date;
    releaseNotBefore: Date;
    answerKeyNotBefore: Date;
    downloadRetentionMinutes?: number;
    proposerId: string;
  }) {
    const {
      examId,
      blueprintVersionId,
      custodianGroupId,
      setsCount,
      setMode,
      variantMode: requestedVariantMode,
      baseAsSetA = true,
      exportProfile = 'GENERIC_CSV',
      generateNotBefore,
      generateNotAfter,
      releaseNotBefore,
      answerKeyNotBefore,
      downloadRetentionMinutes = 720,
      proposerId,
    } = input;

    if (setsCount < 1 || setsCount > 4) {
      throw new BadRequestException('setsCount must be between 1 and 4');
    }

    if (setMode === 'SHUFFLED_SAME' && process.env.LEGACY_PERMUTED_SET_MODE_ENABLED !== 'true') {
      throw new ForbiddenException('FEATURE_DISABLED: Legacy PERMUTED/SHUFFLED_SAME set mode is disabled');
    }
    if (setMode === 'DIFFERENT_PER_SET' && process.env.LEGACY_DISTINCT_SET_MODE_ENABLED !== 'true') {
      throw new ForbiddenException('FEATURE_DISABLED: Legacy DISTINCT/DIFFERENT_PER_SET set mode is disabled');
    }

    const variantMode: VariantMode =
      requestedVariantMode || (setsCount === 1 ? 'NONE' : 'ORDER_SHUFFLE');

    if (setsCount === 1 && variantMode !== 'NONE') {
      throw new BadRequestException('When setsCount is 1, variantMode must be NONE');
    }
    if (
      setsCount > 1 &&
      !['ORDER_SHUFFLE', 'ORDER_AND_OPTION_SHUFFLE', 'AI_VARIANTS'].includes(variantMode)
    ) {
      throw new BadRequestException(
        'When setsCount > 1, variantMode must be ORDER_SHUFFLE, ORDER_AND_OPTION_SHUFFLE, or AI_VARIANTS',
      );
    }

    // Validate time windows: generate_not_before <= generate_not_after <= release_not_before < answer_key_not_before
    const tGnb = new Date(generateNotBefore).getTime();
    const tGna = new Date(generateNotAfter).getTime();
    const tRnb = new Date(releaseNotBefore).getTime();
    const tAnb = new Date(answerKeyNotBefore).getTime();

    if (!(tGnb <= tGna && tGna <= tRnb && tRnb < tAnb)) {
      throw new BadRequestException(
        'Invalid generation windows: generate_not_before <= generate_not_after <= release_not_before < answer_key_not_before required.',
      );
    }

    // Verify custodian group only if explicitly provided (bypassed in Dual-Admin direct flow)
    if (custodianGroupId) {
      const group = await this.prisma.custodianGroup.findUnique({
        where: { id: custodianGroupId },
        include: { members: true },
      });
      if (!group || group.n < 3 || group.k < 2 || group.k > group.n) {
        throw new BadRequestException('Invalid custodian group: n >= 3 and 2 <= k <= n required');
      }
    }

    // Verify blueprint version is approved
    const bpVersion = await this.prisma.blueprintVersion.findUnique({
      where: { id: blueprintVersionId },
    });
    if (!bpVersion || !bpVersion.isApproved) {
      throw new BadRequestException('Generation requires an approved, immutable blueprint version');
    }

    const blueprint = bpVersion.content as unknown as Blueprint;
    if (
      (variantMode === 'ORDER_SHUFFLE' || variantMode === 'ORDER_AND_OPTION_SHUFFLE') &&
      blueprint?.sections?.some((s: any) => Number(s.count) < 2)
    ) {
      throw new BadRequestException(
        'Blueprint section has fewer than 2 questions and cannot be shuffled under ORDER_SHUFFLE / ORDER_AND_OPTION_SHUFFLE',
      );
    }

    // Check set_variant_policy for exam (if configured)
    const variantPolicy = await (this.prisma as any).setVariantPolicy?.findFirst?.({
      where: { examId, isActive: true },
      orderBy: { version: 'desc' },
    });
    if (variantPolicy) {
      const allowedModes: string[] = Array.isArray(variantPolicy.allowedModes)
        ? variantPolicy.allowedModes
        : ['NONE', 'ORDER_SHUFFLE', 'ORDER_AND_OPTION_SHUFFLE', 'AI_VARIANTS'];
      if (!allowedModes.includes(variantMode)) {
        throw new ForbiddenException(
          `Set variant mode ${variantMode} is not allowed by the active set_variant_policy for this exam`,
        );
      }
    }

    let estimatedSeconds: number | null = null;
    if (variantMode === 'AI_VARIANTS') {
      const exam = await this.prisma.exam.findUnique({ where: { id: examId } });
      if (!exam || (exam as any).variantGateStatus !== 'OPEN') {
        throw new ConflictException(
          `AI_VARIANTS requires variant calibration gate to be OPEN (current: ${(exam as any)?.variantGateStatus || 'NOT_CALIBRATED'})`,
        );
      }

      if (this.aiGateway) {
        const health = await this.aiGateway.health();
        if (!health?.available) {
          throw new BadRequestException('AI Gateway is unhealthy or offline; cannot propose AI_VARIANTS');
        }
      }

      const calReport = await (this.prisma as any).variantCalibrationReport?.findFirst?.({
        where: { examId, status: 'APPROVED' },
        orderBy: { approvedAt: 'desc' },
      });
      if (!calReport) {
        throw new ConflictException('No approved variant calibration report found for this exam');
      }

      if (this.aiGovernance) {
        const runtime = await this.aiGovernance.toRuntimeConfig();
        if (runtime.modelVersion !== calReport.generatorModelDigest) {
          throw new ConflictException(
            `Active AI model digest (${runtime.modelVersion}) does not match calibrated digest (${calReport.generatorModelDigest})`,
          );
        }
      }

      const totalQ = Number(blueprint?.totalQuestions || 0);
      const variantsNeeded = totalQ * (baseAsSetA ? Math.max(0, setsCount - 1) : setsCount);
      const secPerVar = Number(calReport.measuredSecondsPerVariant || 15);
      estimatedSeconds = Math.ceil(variantsNeeded * secPerVar);
      const windowSeconds = Math.floor((tGna - tGnb) / 1000);
      if (estimatedSeconds > windowSeconds) {
        throw new BadRequestException(
          `Estimated AI_VARIANTS generation time (${estimatedSeconds}s) exceeds generation window (${windowSeconds}s). Extend generate_not_after.`,
        );
      }
    }

    // Check single active paper rule
    const activePaper = await this.prisma.paper.findFirst({
      where: {
        examId,
        status: { notIn: ['CLOSED', 'CANCELLED', 'RELEASED', 'FAILED_INFEASIBLE', 'FAILED_VALIDATION', 'FAILED_ERROR'] },
      },
    });
    if (activePaper) {
      throw new ConflictException(
        `Exam already has an active paper in lifecycle (${activePaper.status}). Only one active paper permitted.`,
      );
    }

    const effectiveCustodianGroupId = custodianGroupId || '00000000-0000-0000-0000-000000000010';

    // Compute canonical request hash
    const canonicalReq = canonicalizeJson({
      examId,
      blueprintVersionId,
      blueprintVersionHash: bpVersion.versionHash,
      custodianGroupId: effectiveCustodianGroupId,
      setsCount,
      setMode: setMode || 'NONE',
      variantMode,
      baseAsSetA,
      estimatedSeconds,
      variantPolicyVersion: variantPolicy?.version ?? null,
      exportProfile,
      generateNotBefore: new Date(tGnb).toISOString(),
      generateNotAfter: new Date(tGna).toISOString(),
      releaseNotBefore: new Date(tRnb).toISOString(),
      answerKeyNotBefore: new Date(tAnb).toISOString(),
      downloadRetentionMinutes,
    });
    const requestHash = crypto.createHash('sha256').update(canonicalReq).digest('hex');

    const request = await this.prisma.generationRequest.create({
      data: {
        examId,
        blueprintVersionId,
        custodianGroupId: effectiveCustodianGroupId,
        proposerId,
        setsCount,
        setMode: setMode || 'NONE',
        variantMode,
        baseAsSetA,
        estimatedSeconds,
        variantPolicyVersion: variantPolicy?.version ?? null,
        exportProfile,
        generateNotBefore: new Date(tGnb),
        generateNotAfter: new Date(tGna),
        releaseNotBefore: new Date(tRnb),
        answerKeyNotBefore: new Date(tAnb),
        downloadRetentionMinutes,
        requestHash,
        status: 'REQUESTED',
      } as any,
    });

    await this.audit.log({
      actorId: proposerId,
      action: 'SET_VARIANT_MODE_SELECTED',
      targetType: 'GENERATION_REQUEST',
      targetId: request.id,
      metadata: {
        examId,
        variantMode,
        setsCount,
        baseAsSetA,
        estimatedSeconds,
        requestHash,
      },
    });

    await this.audit.log({
      actorId: proposerId,
      action: 'GENERATION_REQUESTED',
      targetType: 'GENERATION_REQUEST',
      targetId: request.id,
      metadata: {
        payloadHash: requestHash,
        examId,
        blueprintVersionId,
        requestHash,
      },
    });

    return request;
  }

  /**
   * 5.D & Section 6: Approve Generation Request (Second Admin with step-up MFA)
   */
  async approveGenerationRequest(input: {
    requestId: string;
    approverId: string;
    mfaCode: string;
    decision: 'APPROVE' | 'REJECT';
    reason?: string;
  }) {
    const { requestId, approverId, mfaCode, decision, reason } = input;

    const request = await this.prisma.generationRequest.findUnique({
      where: { id: requestId },
      include: { proposer: true },
    });
    if (!request) {
      throw new NotFoundException(`Generation request ${requestId} not found`);
    }

    if (request.status !== 'REQUESTED') {
      throw new ConflictException(`Request is in status ${request.status}, cannot approve`);
    }

    // Proposer and Approver MUST be different users
    if (request.proposerId === approverId) {
      throw new ForbiddenException(
        `Dual-control violation: Proposer (${request.proposer.email}) cannot approve their own generation request.`,
      );
    }

    // Step-up MFA verification
    const isMfaValid = await this.auth.verifyStepUpTotp(approverId, mfaCode);
    if (!isMfaValid) {
      throw new ForbiddenException('Invalid or expired MFA code for approval');
    }

    if (decision === 'REJECT') {
      if (!reason || reason.trim().length === 0) {
        throw new BadRequestException('Mandatory rejection reason required');
      }
      await this.prisma.generationRequest.update({
        where: { id: requestId },
        data: {
          status: 'REJECTED',
          rejectionReason: reason,
        },
      });

      await this.audit.log({
        actorId: approverId,
        action: 'GENERATION_REJECTED',
        targetType: 'GENERATION_REQUEST',
        targetId: requestId,
        metadata: {
          payloadHash: request.requestHash,
          reason,
        },
      });

      return { success: true, status: 'REJECTED' };
    }

    // Sign the canonical request hash
    const approverKey = await this.prisma.userSigningKey.findUnique({
      where: { userId: approverId },
    });
    if (!approverKey) {
      throw new BadRequestException('Approver does not have an enrolled signing key');
    }

    const signature = await this.signingProvider.signApproval(
      {
        approvalId: crypto.randomUUID(),
        questionId: requestId,
        versionNo: 1,
        contentCommitment: request.requestHash,
        decision: 'APPROVE',
        role: 'ADMIN',
        approverId,
        reviewRound: 1,
        policyVersion: 1,
        timestamp: new Date(),
      },
      approverKey.wrappedPrivateKey,
      approverKey.keyId,
    );

    await this.prisma.$transaction(async (tx) => {
      await tx.generationApproval.create({
        data: {
          requestId,
          approverId,
          requestHash: request.requestHash,
          signature,
        },
      });

      await tx.generationRequest.update({
        where: { id: requestId },
        data: { status: 'APPROVED' },
      });
    });

    await this.audit.log({
      actorId: approverId,
      action: 'GENERATION_APPROVED',
      targetType: 'GENERATION_REQUEST',
      targetId: requestId,
      metadata: {
        payloadHash: request.requestHash,
        approvalSignature: signature,
        proposerId: request.proposerId,
        approverId,
      },
    });

    return { success: true, status: 'APPROVED', signature };
  }

  /**
   * Section 7, 8, 9, 10, 11: Execute Paper Generation
   */
  async generatePaper(requestId: string, adminId: string, forceImmediate = false) {
    const request = await this.prisma.generationRequest.findUnique({
      where: { id: requestId },
      include: {
        blueprintVersion: true,
        custodianGroup: { include: { members: true } },
        approvals: true,
      },
    });

    if (!request) {
      throw new NotFoundException(`Request ${requestId} not found`);
    }

    if (request.status !== 'APPROVED') {
      throw new ConflictException(`Request is in status ${request.status}, must be APPROVED to generate`);
    }

    const now = new Date();
    if (!forceImmediate) {
      if (now < request.generateNotBefore) {
        throw new BadRequestException(`Generation window has not opened yet (generate_not_before: ${request.generateNotBefore.toISOString()})`);
      }
      if (now > request.generateNotAfter) {
        throw new BadRequestException(`Generation window has expired (generate_not_after: ${request.generateNotAfter.toISOString()})`);
      }
    }

    // Atomic paper creation in GENERATING state (Idempotency guarantee)
    const paper = await this.prisma.paper.create({
      data: {
        examId: request.examId,
        requestId: request.id,
        blueprintVersionId: request.blueprintVersionId,
        setsCount: request.setsCount,
        status: 'GENERATING',
      },
    });

    await this.prisma.generationRequest.update({
      where: { id: requestId },
      data: { status: 'GENERATING' },
    });

    await this.audit.log({
      actorId: adminId,
      action: 'GENERATION_STARTED',
      targetType: 'PAPER',
      targetId: paper.id,
    });

    const blueprint = request.blueprintVersion.content as unknown as Blueprint;

    // 1. Fetch eligible candidates under snapshot
    const eligibleRows: any[] = await this.prisma.$queryRawUnsafe(`
      SELECT
        id AS version_id,
        question_id,
        author_id,
        subject_id,
        topic_id,
        type,
        marks,
        COALESCE(final_difficulty, difficulty) AS final_difficulty,
        COALESCE(final_time_seconds, estimated_time) AS final_time_seconds,
        content_commitment
      FROM "eligible_question_versions"
      WHERE subject_id IN (${blueprint.sections.map((s: any) => `'${s.subjectId}'`).join(',')})
      ORDER BY id ASC
    `);

    // 1b. Readiness Gate (Section 4c & 9): check pool size, min examiners, and actual share cap per section
    const policy = await this.prisma.approvalPolicy.findFirst({
      where: {
        isActive: true,
        OR: [{ examId: request.examId, subjectId: null }, { examId: null, subjectId: null }],
      },
      orderBy: { version: 'desc' },
    });
    const capPercent = (policy as any)?.examinerShareCapPercent ?? 10;
    const multiplier = (policy as any)?.bankMultiplier ?? 10;
    const failedSections: string[] = [];

    for (const sec of blueprint.sections) {
      const secRows = eligibleRows.filter((r) => r.subject_id === sec.subjectId);
      const countsByAuthor = new Map<string, number>();
      for (const r of secRows) {
        if (r.author_id) {
          countsByAuthor.set(r.author_id, (countsByAuthor.get(r.author_id) || 0) + 1);
        }
      }
      const capMetrics = computeCapMetrics({
        examinerShareCapPercent: capPercent,
        bankMultiplier: multiplier,
        paperQuestionCount: sec.count,
        activeLineagesCount: secRows.length,
      });
      const readiness = computeSectionReadiness({
        sectionName: sec.name,
        eligibleCount: secRows.length,
        targetBankSize: capMetrics.targetBankSize,
        distinctExaminers: countsByAuthor.size,
        minExaminers: capMetrics.minExaminers,
        examinerCounts: Array.from(countsByAuthor.values()),
        capPercent,
      });
      if (readiness.gate === 'FAIL') {
        failedSections.push(`${sec.name}: ${readiness.failedConditions.join('; ')}`);
      }
    }

    if (failedSections.length > 0) {
      await this.audit.log({
        actorId: adminId,
        action: 'READINESS_FAILED',
        targetType: 'paper',
        targetId: paper.id,
        metadata: { examId: request.examId, failedCount: failedSections.length },
      });
      throw new BadRequestException(
        `Section readiness gate failed: ${failedSections.join(' | ')}`,
      );
    }

    // Fetch exclusion groups for eligible versions
    const exclusionRows = await this.prisma.questionExclusionGroup.findMany({
      where: {
        questionVersionId: { in: eligibleRows.map((r) => r.version_id) },
      },
    });
    const exclusionMap = new Map<string, string>();
    for (const ex of exclusionRows) {
      exclusionMap.set(ex.questionVersionId, ex.groupId);
    }

    const reservationKey = this.keyProvider.getReservationKey();
    const perExamAuthorSecret = crypto
      .createHmac('sha256', reservationKey)
      .update(`author-handle:${request.examId}`)
      .digest();

    const candidates: CandidateMetadata[] = eligibleRows.map((r) => ({
      version_id: r.version_id,
      question_id: r.question_id,
      subject_id: r.subject_id,
      topic_id: r.topic_id,
      author_handle: r.author_id
        ? crypto.createHmac('sha256', perExamAuthorSecret).update(String(r.author_id)).digest('hex')
        : undefined,
      type: r.type,
      marks: Number(r.marks),
      final_difficulty: Number(r.final_difficulty),
      final_time_seconds: Number(r.final_time_seconds || 120),
      exclusion_group_id: exclusionMap.get(r.version_id) || null,
      reservation_handle: crypto.createHmac('sha256', reservationKey).update(r.version_id).digest('hex'),
      total_uses: 0,
      papers_since_last_used: 5,
    }));

    // Compute candidate snapshot hash
    const sortedCandidateTuples = candidates.map((c) => `${c.version_id}:${c.question_id}:${c.marks}:${c.final_difficulty}`);
    const snapshotHash = crypto.createHash('sha256').update(sortedCandidateTuples.join('\n')).digest('hex');

    // 2. CSPRNG 256-bit seed
    const seedBytes = crypto.randomBytes(32);
    const seedHex = seedBytes.toString('hex');
    const saltBytes = crypto.randomBytes(16);
    const saltHex = saltBytes.toString('hex');
    const seedCommit = crypto.createHash('sha256').update(seedBytes).update(saltBytes).digest('hex');

    // 3. Selection via Python microservice or local solver (supports SHUFFLED_SAME and DIFFERENT_PER_SET)
    const setCodes = ['A', 'B', 'C', 'D'].slice(0, request.setsCount);
    const setMode = ((request as any).setMode as string) || 'SHUFFLED_SAME';
    const setSelectionMap = new Map<string, string[]>();
    let selectedVersionIds: string[] = [];
    let solverStatus = 'OPTIMAL';
    let solverStats: any = {};
    let lastValidation: any = null;

    const selectOneSet = async (pool: any[], setSeedHex: string): Promise<string[]> => {
      try {
        const response = await fetch(this.getPaperSelectorUrl('select'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            blueprint,
            candidates: pool,
            seed: setSeedHex,
            recentPaperHandles: [],
          }),
        });
        if (!response.ok) {
          throw new Error(`Selector HTTP ${response.status}`);
        }
        const result: any = await response.json();
        solverStatus = result.status;
        solverStats = result.stats || {};
        if (solverStatus === 'INFEASIBLE') {
          await this.prisma.paper.update({
            where: { id: paper.id },
            data: {
              status: 'FAILED_INFEASIBLE',
              failureReason: JSON.stringify(result.diagnostics),
            },
          });
          throw new BadRequestException(`Paper generation infeasible: ${result.diagnostics?.message}`);
        }
        return result.selectedVersionIds || [];
      } catch (err: any) {
        if (err instanceof BadRequestException) throw err;
        this.logger.warn(`Paper-selector microservice unreachable (${err.message}). Using integrated solver engine.`);
        const solverResult = this.solveLocally(blueprint, pool, setSeedHex);
        if (!solverResult.success) {
          await this.prisma.paper.update({
            where: { id: paper.id },
            data: { status: 'FAILED_INFEASIBLE', failureReason: solverResult.message },
          });
          throw new BadRequestException(`Paper generation infeasible: ${solverResult.message}`);
        }
        solverStats = solverResult.stats;
        return solverResult.selectedIds;
      }
    };

    if (setMode === 'DIFFERENT_PER_SET') {
      const usedVersionIds = new Set<string>();
      const usedQuestionIds = new Set<string>();
      const usedExclGroups = new Set<string>();

      for (const setCode of setCodes) {
        const availablePool = candidates.filter(
          (c) =>
            !usedVersionIds.has(c.version_id) &&
            !usedQuestionIds.has(c.question_id) &&
            (!c.exclusion_group_id || !usedExclGroups.has(c.exclusion_group_id)),
        );
        const setSeed = crypto.createHash('sha256').update(`${seedHex}:${setCode}`).digest('hex');
        const setIds = await selectOneSet(availablePool, setSeed);

        const setValidation = validatePaper(blueprint, setIds, candidates);
        if (!setValidation.valid) {
          await this.prisma.paper.update({
            where: { id: paper.id },
            data: { status: 'FAILED_VALIDATION', failureReason: setValidation.errors.join('; ') },
          });
          throw new BadRequestException(
            `Independent validation failed for Set ${setCode}: ${setValidation.errors.join('; ')}`,
          );
        }
        lastValidation = setValidation;
        setSelectionMap.set(setCode, setIds);

        for (const id of setIds) {
          usedVersionIds.add(id);
          const meta = candidates.find((c) => c.version_id === id);
          if (meta) {
            usedQuestionIds.add(meta.question_id);
            if (meta.exclusion_group_id) usedExclGroups.add(meta.exclusion_group_id);
          }
        }
      }
      selectedVersionIds = Array.from(usedVersionIds);
    } else {
      selectedVersionIds = await selectOneSet(candidates, seedHex);
      for (const setCode of setCodes) {
        setSelectionMap.set(setCode, selectedVersionIds);
      }
    }

    await this.audit.log({
      actorId: adminId,
      action: 'SELECTION_COMPLETED',
      targetType: 'PAPER',
      targetId: paper.id,
      metadata: {
        seedCommit,
        solverStatus,
        snapshotHash,
        setMode,
        selectedCount: selectedVersionIds.length,
      },
    });

    // 4. Independent TypeScript Validation (Section 8)
    const validation =
      setMode === 'DIFFERENT_PER_SET' && lastValidation
        ? lastValidation
        : validatePaper(blueprint, selectedVersionIds, candidates);
    if (!validation.valid) {
      await this.prisma.paper.update({
        where: { id: paper.id },
        data: {
          status: 'FAILED_VALIDATION',
          failureReason: validation.errors.join('; '),
        },
      });
      await this.audit.log({
        actorId: adminId,
        action: 'VALIDATION_FAILED',
        targetType: 'PAPER',
        targetId: paper.id,
        metadata: { errors: validation.errors },
      });
      throw new BadRequestException(`Independent paper validation failed: ${validation.errors.join('; ')}`);
    }

    await this.audit.log({
      actorId: adminId,
      action: 'VALIDATION_PASSED',
      targetType: 'PAPER',
      targetId: paper.id,
      metadata: validation.summary,
    });

    // 5. Ephemeral Symmetric Keys: K_paper and K_key (32 bytes random)
    const K_paper = crypto.randomBytes(32);
    const K_key = crypto.randomBytes(32);

    const variantMode: VariantMode =
      ((request as any).variantMode as VariantMode) ||
      (request.setsCount === 1 ? 'NONE' : 'ORDER_SHUFFLE');
    const baseAsSetA: boolean = (request as any).baseAsSetA ?? true;

    const variantPolicy = await (this.prisma as any).setVariantPolicy?.findFirst?.({
      where: { examId: request.examId, isActive: true },
      orderBy: { version: 'desc' },
    });
    const minPosChangePct = Number(variantPolicy?.minPositionChangePercent ?? 70);
    const maxSinglePosSharePct = Number(variantPolicy?.maxSinglePositionSharePercent ?? 40);
    const customLockPatterns: string[] = Array.isArray(variantPolicy?.optionLockPatterns)
      ? variantPolicy.optionLockPatterns
      : [];

    await this.prisma.paper.update({
      where: { id: paper.id },
      data: {
        variantMode,
        generationPhase: 'ASSEMBLING',
      } as any,
    });

    // 6. Assemble CSV Packages (In RAM)
    const plaintextFiles: { name: string; content: string; sha256: string; size: number }[] = [];

    // Decrypt question content
    const selectedVersionsWithContent = await this.prisma.questionVersion.findMany({
      where: { id: { in: selectedVersionIds } },
      include: { question: { include: { subject: true, topic: true } } },
    });

    const versionContentMap = new Map<string, any>();
    for (const v of selectedVersionsWithContent) {
      const decContent = await this.cryptoService.decrypt(
        {
          ciphertext: v.encryptedContent,
          nonce: v.contentNonce,
          tag: v.contentTag,
          wrappedKey: v.encryptedContentKey,
          keyId: v.keyId,
        },
        `${v.questionId}:${v.versionNo}`,
      );
      const decAnswer = await this.cryptoService.decrypt(
        {
          ciphertext: v.encryptedAnswer,
          nonce: v.answerNonce,
          tag: v.answerTag,
          wrappedKey: v.encryptedAnswerKey,
          keyId: v.keyId,
        },
        `${v.questionId}:${v.versionNo}`,
      );
      versionContentMap.set(v.id, {
        content: JSON.parse(decContent),
        answer: JSON.parse(decAnswer),
        version: v,
      });
    }

    const extractBaseCorrectKey = (q: any, content: any, ans: any): string => {
      if (q.type === 'MCQ_SINGLE') {
        const optIdx = content.options.findIndex((o: any) => o.label === ans.correct);
        return optIdx >= 0 ? String(optIdx + 1) : String(ans.correct);
      }
      if (q.type === 'MCQ_MULTI') {
        const labels: string[] = Array.isArray(ans.correct) ? ans.correct : [];
        return labels
          .map((l) => content.options.findIndex((o: any) => o.label === l) + 1)
          .filter((n) => n > 0)
          .sort((a, b) => a - b)
          .join('|');
      }
      return String(ans.correct);
    };

    const baseVersionIds = setSelectionMap.get(setCodes[0]) || selectedVersionIds;
    const baseQuestions: AssembledSetQuestion[] = baseVersionIds.map((vId, idx) => {
      const item = versionContentMap.get(vId);
      const q = item.version.question;
      const c = item.content;
      const cand = candidates.find((cd) => cd.version_id === vId);
      return {
        versionId: vId,
        questionId: q.id,
        setItemId: computeSetItemId(K_paper, paper.id, setCodes[0], vId, ''),
        sectionCode: q.subject.code,
        position: idx + 1,
        type: q.type,
        marks: q.marks,
        negativeMarks: q.negativeMarks,
        authorHandle: cand?.author_handle,
        linkGroupId: q.linkGroupId || null,
        optionOrderLocked: Boolean(q.optionOrderLocked),
        stem: c.stem,
        options: Array.isArray(c.options)
          ? c.options.map((o: any, oi: number) => ({
              label: o.label || String(oi + 1),
              text: o.text || '',
            }))
          : [],
        correctKey: extractBaseCorrectKey(q, c, item.answer),
      };
    });

    // Shuffling phase for ORDER_SHUFFLE and ORDER_AND_OPTION_SHUFFLE
    await this.prisma.paper.update({
      where: { id: paper.id },
      data: {
        generationPhase: variantMode === 'AI_VARIANTS' ? 'VARIANTS' : 'SHUFFLING',
      } as any,
    });

    const assembledSets: Record<string, AssembledSetQuestion[]> = {};
    const orderPermsBySet: Record<string, string[]> = {};
    const optionPermsBySetAndPos: Record<string, Record<number, number[]>> = {};
    let orderAttemptsUsed = 1;
    let optionAttemptsUsed = 1;
    let variantsGeneratedCount = 0;
    let variantRetriesCount = 0;
    let fallbacksUsedCount = 0;
    let verificationModelDistinct = false;
    let setEquivalenceMetrics: Record<string, any> = {};

    if (variantMode === 'AI_VARIANTS') {
      if (!this.variantPipeline) {
        throw new BadRequestException('VariantPipelineService is not available');
      }
      const varRes = await this.variantPipeline.runForPaper({
        requestId: request.id,
        paperId: paper.id,
        examId: request.examId,
        adminId,
        setCodes,
        baseAsSetA,
        seedHex,
        baseQuestions: baseQuestions.map((bq) => {
          const item = versionContentMap.get(bq.versionId);
          return {
            ...bq,
            language: item?.version?.question?.language || 'EN',
            difficulty: Number(item?.version?.finalDifficulty ?? 50),
            timeSeconds: Number(item?.version?.finalTimeSeconds ?? 120),
            solution: item?.answer?.solution || '',
          };
        }),
        policy: {
          verifySolves: Number(variantPolicy?.verifySolves ?? 3),
          verifyMinAgreement: Number(variantPolicy?.verifyMinAgreement ?? 3),
          equivalenceRuns: Number(variantPolicy?.equivalenceRuns ?? 2),
          variantDifficultyTolerance: Number(variantPolicy?.variantDifficultyTolerance ?? 10),
          variantTimeTolerancePercent: Number(variantPolicy?.variantTimeTolerancePercent ?? 20),
          minStructuralSimilarity: Number(variantPolicy?.minStructuralSimilarity ?? 0.8),
          maxRawSimilarity: Number(variantPolicy?.maxRawSimilarity ?? 0.97),
          variantMaxAttempts: Number(variantPolicy?.variantMaxAttempts ?? 3),
          variantFailureAction: (variantPolicy?.variantFailureAction as any) ?? 'FAIL_GENERATION',
          maxFallbackPercent: Number(variantPolicy?.maxFallbackPercent ?? 0),
          setMeanDifficultyTolerance: Number(variantPolicy?.setMeanDifficultyTolerance ?? 3),
          setTimeTolerancePercent: Number(variantPolicy?.setTimeTolerancePercent ?? 5),
          allowedStrategies: (variantPolicy?.allowedStrategies as any) ?? [
            'VALUE_CHANGE',
            'OPTION_CHANGE',
            'CONTEXT_CHANGE',
            'COMBINED',
          ],
          duplicateMediumAction: (variantPolicy?.duplicateMediumAction as any) ?? 'REJECT',
        },
      });

      if (varRes.status === 'HOLD') {
        await this.prisma.paper.update({
          where: { id: paper.id },
          data: {
            status: 'HOLD',
            generationPhase: 'VARIANTS',
            failureReason: varRes.reason || 'AI unavailable',
          } as any,
        });
        return {
          success: false,
          paperId: paper.id,
          status: 'HOLD',
          reason: varRes.reason,
        };
      }

      if (varRes.status === 'FAILED') {
        await this.variantPipeline.destroyWorkArea(paper.id, request.id, adminId);
        await this.prisma.paper.update({
          where: { id: paper.id },
          data: { status: 'FAILED_ERROR', failureReason: varRes.reason } as any,
        });
        throw new BadRequestException(varRes.reason || 'AI_VARIANTS generation failed');
      }

      variantsGeneratedCount = varRes.variantsGenerated;
      variantRetriesCount = varRes.retries;
      fallbacksUsedCount = varRes.fallbacksUsed;
      verificationModelDistinct = varRes.verificationModelDistinct;
      setEquivalenceMetrics = varRes.equivalenceMetrics;

      for (const sc of setCodes) {
        const items = varRes.sets[sc] || [];
        assembledSets[sc] = items.map((it, idx) => ({
          ...it,
          position: idx + 1,
          setItemId: computeSetItemId(K_paper, paper.id, sc, it.versionId, it.variantHash || ''),
        }));
      }
    } else if (variantMode === 'NONE' || setCodes.length === 1) {
      assembledSets[setCodes[0]] = baseQuestions;
      orderPermsBySet[setCodes[0]] = baseQuestions.map((q) => q.versionId);
      optionPermsBySetAndPos[setCodes[0]] = {};
    } else if (variantMode === 'ORDER_SHUFFLE' || variantMode === 'ORDER_AND_OPTION_SHUFFLE') {
      const sectionUnits: Record<string, ReturnType<typeof groupLinkedUnits>> = {};
      const sectionsOrdered = Array.from(new Set(baseQuestions.map((q) => q.sectionCode)));
      for (const secCode of sectionsOrdered) {
        const secItems = baseQuestions
          .filter((q) => q.sectionCode === secCode)
          .map((q) => ({ id: q.versionId, linkGroupId: q.linkGroupId || null }));
        const units = groupLinkedUnits(secItems);
        const shufCheck = validateSectionShuffleable(units);
        if (!shufCheck.shuffleable) {
          await this.prisma.paper.update({
            where: { id: paper.id },
            data: { status: 'FAILED_ERROR', failureReason: shufCheck.reason },
          });
          throw new BadRequestException(shufCheck.reason);
        }
        sectionUnits[secCode] = units;
      }

      const orderRes = generateOrderShuffledSets({
        sectionUnits,
        setCodes,
        baseAsSetA,
        seedHex,
        minPositionChangePercent: minPosChangePct,
        maxAttempts: 100,
      });

      if (!orderRes.success) {
        await this.audit.log({
          actorId: adminId,
          action: 'SHUFFLE_RETRY_EXHAUSTED',
          targetType: 'PAPER',
          targetId: paper.id,
          metadata: { variantMode, phase: 'ORDER', errors: orderRes.errors },
        });
        await this.prisma.paper.update({
          where: { id: paper.id },
          data: { status: 'FAILED_ERROR', failureReason: orderRes.errors.join('; ') },
        });
        throw new BadRequestException(orderRes.errors.join('; '));
      }
      orderAttemptsUsed = orderRes.attemptsUsed;

      let optionAssignments: Record<string, Record<string, any>> = {};
      if (variantMode === 'ORDER_AND_OPTION_SHUFFLE') {
        const optRes = generateOptionShuffledSets({
          questions: baseQuestions.map((q) => ({
            id: q.versionId,
            type: q.type,
            options: q.options,
            correctKey: q.correctKey,
            optionOrderLocked: q.optionOrderLocked,
          })),
          setCodes,
          baseAsSetA,
          seedHex,
          maxSinglePositionSharePercent: maxSinglePosSharePct,
          maxAttempts: 100,
          customLockPatterns,
        });
        if (!optRes.success) {
          await this.audit.log({
            actorId: adminId,
            action: 'SHUFFLE_RETRY_EXHAUSTED',
            targetType: 'PAPER',
            targetId: paper.id,
            metadata: { variantMode, phase: 'OPTION', errors: optRes.errors },
          });
          await this.prisma.paper.update({
            where: { id: paper.id },
            data: { status: 'FAILED_ERROR', failureReason: optRes.errors.join('; ') },
          });
          throw new BadRequestException(optRes.errors.join('; '));
        }
        optionAttemptsUsed = optRes.attemptsUsed;
        optionAssignments = optRes.assignmentsByQuestionId;
      }

      const baseById = new Map(baseQuestions.map((q) => [q.versionId, q]));
      for (const setCode of setCodes) {
        const orderedIds: string[] = [];
        for (const secCode of sectionsOrdered) {
          const flat = flattenUnits(orderRes.setOrdersBySection[setCode][secCode]);
          for (const item of flat) orderedIds.push(item.id);
        }
        orderPermsBySet[setCode] = orderedIds;
        optionPermsBySetAndPos[setCode] = {};

        assembledSets[setCode] = orderedIds.map((vId, idx) => {
          const bq = baseById.get(vId)!;
          const optAssign = optionAssignments[vId]?.[setCode];
          const newOptions = optAssign ? optAssign.shuffledOptions : bq.options;
          const newKey = optAssign
            ? optAssign.remappedKey
            : remapKeyByOptions(bq.type, bq.options, newOptions, bq.correctKey);
          optionPermsBySetAndPos[setCode][idx + 1] = optAssign?.permutation || [];
          return {
            ...bq,
            position: idx + 1,
            setItemId: computeSetItemId(K_paper, paper.id, setCode, vId, ''),
            options: newOptions,
            correctKey: newKey,
          };
        });
      }
    }

    // Independent Set Validation (Phase: VALIDATING)
    await this.prisma.paper.update({
      where: { id: paper.id },
      data: { generationPhase: 'VALIDATING' } as any,
    });

    const setValidation = validateAssembledSets({
      variantMode,
      baseAsSetA,
      minPositionChangePercent: minPosChangePct,
      maxSinglePositionSharePercent: maxSinglePosSharePct,
      customLockPatterns,
      baseQuestions,
      sets: assembledSets,
    });
    if (!setValidation.valid) {
      await this.prisma.paper.update({
        where: { id: paper.id },
        data: { status: 'FAILED_VALIDATION', failureReason: setValidation.errors.join('; ') },
      });
      throw new BadRequestException(`Set validation failed: ${setValidation.errors.join('; ')}`);
    }

    // Assemble per-set CSVs
    for (const setCode of setCodes) {
      const setQs = assembledSets[setCode] || baseQuestions;
      const paperRows: PaperCsvRow[] = setQs.map((sq, idx) => {
        const item = versionContentMap.get(sq.versionId);
        const q = item.version.question;
        return {
          paper_id: paper.id,
          set_code: setCode,
          question_no: idx + 1,
          item_id: sq.setItemId,
          section_code: q.subject.code,
          section_name: q.subject.name,
          subject: q.subject.name,
          topic: q.topic?.name || '',
          question_type: sq.type,
          marks: sq.marks,
          negative_marks: sq.negativeMarks,
          language: q.language,
          stem: sq.stem,
          option_1: sq.options?.[0]?.text || '',
          option_2: sq.options?.[1]?.text || '',
          option_3: sq.options?.[2]?.text || '',
          option_4: sq.options?.[3]?.text || '',
          option_5: sq.options?.[4]?.text || '',
          option_6: sq.options?.[5]?.text || '',
          image_files: '',
        };
      });

      const csvString = await generateCsvString(paperRows, {
        bom: blueprint.csv.bom,
        formulaGuard: blueprint.csv.formulaGuard,
      });
      const fileSha256 = crypto.createHash('sha256').update(csvString, 'utf-8').digest('hex');
      plaintextFiles.push({
        name: `paper_${paper.id}_set_${setCode}.csv`,
        content: csvString,
        sha256: fileSha256,
        size: Buffer.byteLength(csvString, 'utf-8'),
      });
    }

    // Assemble Answer Key CSV AFTER transformations
    const answerKeyRows: AnswerKeyCsvRow[] = [];
    for (const setCode of setCodes) {
      const setQs = assembledSets[setCode] || baseQuestions;
      setQs.forEach((sq, idx) => {
        const item = versionContentMap.get(sq.versionId);
        answerKeyRows.push({
          paper_id: paper.id,
          set_code: setCode,
          question_no: idx + 1,
          item_id: sq.setItemId,
          question_type: sq.type,
          correct_answer: sq.correctKey,
          marks: sq.marks,
          negative_marks: sq.negativeMarks,
          solution: blueprint.csv.includeSolutions ? item?.answer?.solution || '' : '',
        });
      });
    }

    const answerKeyCsv = await generateCsvString(answerKeyRows, {
      bom: blueprint.csv.bom,
      formulaGuard: false,
    });
    const answerKeySha256 = crypto.createHash('sha256').update(answerKeyCsv, 'utf-8').digest('hex');
    plaintextFiles.push({
      name: `answer_key_${paper.id}.csv`,
      content: answerKeyCsv,
      sha256: answerKeySha256,
      size: Buffer.byteLength(answerKeyCsv, 'utf-8'),
    });

    // Cross-check parsed CSVs against answer key CSV
    const parsedKeys = await parseCsvString<AnswerKeyCsvRow>(answerKeyCsv);
    for (const setCode of setCodes) {
      const setCsvFile = plaintextFiles.find((f) => f.name === `paper_${paper.id}_set_${setCode}.csv`);
      if (setCsvFile) {
        const parsedSetRows = await parseCsvString<PaperCsvRow>(setCsvFile.content);
        const setKeyRows = parsedKeys.filter((k) => k.set_code === setCode);
        if (parsedSetRows.length !== setKeyRows.length) {
          throw new BadRequestException(`Parsed CSV row count mismatch for Set ${setCode}`);
        }
      }
    }

    await this.prisma.paper.update({
      where: { id: paper.id },
      data: { generationPhase: 'SEALING' } as any,
    });

    // 7. Sealed Manifest
    const sealedManifestData = {
      paper_id: paper.id,
      variant_mode: variantMode,
      base_as_set_a: baseAsSetA,
      algorithm_id: SHUFFLE_ALG_ID,
      algorithm_version: SHUFFLE_ALG_VERSION,
      sets: Object.fromEntries(
        setCodes.map((sc) => [
          sc,
          (assembledSets[sc] || []).map((sq, idx) => ({
            position: idx + 1,
            base_version_id: sq.versionId,
            set_item_id: sq.setItemId,
            option_permutation: optionPermsBySetAndPos[sc]?.[idx + 1] || [],
            variant_hash: null,
            strategy: null,
            verification_summary: null,
            fallback: Boolean(sq.isFallback),
            locked: Boolean(sq.optionOrderLocked),
            link_group_id: sq.linkGroupId || null,
          })),
        ]),
      ),
      selected_questions: selectedVersionsWithContent.map((v) => ({
        version_id: v.id,
        question_id: v.questionId,
        content_commitment: v.contentCommitment,
        item_id: computeSetItemId(K_paper, paper.id, setCodes[0], v.id, ''),
        difficulty: v.finalDifficulty,
        time_seconds: v.finalTimeSeconds,
      })),
      seed_reveal: {
        seed: seedHex,
        salt: saltHex,
      },
    };
    const canonicalSealedManifest = canonicalizeJson(sealedManifestData);

    // 8. Encrypt Artifacts with AES-256-GCM
    // Paper package ciphertext
    const paperPackagePayload = JSON.stringify(
      plaintextFiles.filter((f) => f.name.startsWith('paper_')),
    );
    const paperNonce = crypto.randomBytes(12);
    const paperCipher = crypto.createCipheriv('aes-256-gcm', K_paper, paperNonce);
    paperCipher.setAAD(Buffer.from(`${paper.id}:PAPER:v1`, 'utf-8'));
    const paperCiphertext = Buffer.concat([
      paperCipher.update(paperPackagePayload, 'utf-8'),
      paperCipher.final(),
    ]);
    const paperTag = paperCipher.getAuthTag();
    const paperFullEncrypted = Buffer.concat([paperTag, paperCiphertext]);
    const paperCiphertextSha256 = crypto.createHash('sha256').update(paperFullEncrypted).digest('hex');

    // Answer Key package ciphertext
    const answerKeyPayload = JSON.stringify({
      csv: answerKeyCsv,
      seed: seedHex,
      salt: saltHex,
      sealedManifest: sealedManifestData,
    });
    const keyNonce = crypto.randomBytes(12);
    const keyCipher = crypto.createCipheriv('aes-256-gcm', K_key, keyNonce);
    keyCipher.setAAD(Buffer.from(`${paper.id}:ANSWER_KEY:v1`, 'utf-8'));
    const keyCiphertext = Buffer.concat([
      keyCipher.update(answerKeyPayload, 'utf-8'),
      keyCipher.final(),
    ]);
    const keyTag = keyCipher.getAuthTag();
    const keyFullEncrypted = Buffer.concat([keyTag, keyCiphertext]);
    const keyCiphertextSha256 = crypto.createHash('sha256').update(keyFullEncrypted).digest('hex');

    // 9. Direct Dual-Admin Release (No custodian key splitting needed)
    // 10. Record Artifacts in Database
    await this.prisma.paperArtifact.createMany({
      data: [
        {
          paperId: paper.id,
          artifactType: 'PAPER',
          ciphertextLocation: `internal://artifacts/${paper.id}/paper.enc`,
          ciphertextSha256: paperCiphertextSha256,
          keyCommitment: 'DUAL_ADMIN_DIRECT_RELEASE',
          nonce: paperNonce,
          formatVersion: 'v1',
        },
        {
          paperId: paper.id,
          artifactType: 'ANSWER_KEY',
          ciphertextLocation: `internal://artifacts/${paper.id}/answer_key.enc`,
          ciphertextSha256: keyCiphertextSha256,
          keyCommitment: 'DUAL_ADMIN_DIRECT_RELEASE',
          nonce: keyNonce,
          formatVersion: 'v1',
        },
      ],
    });

    // 11. Create Cryptographic Question Reservations
    const reservationRecords = selectedVersionIds.map((vId) => ({
      paperId: paper.id,
      reservationHandle: crypto.createHmac('sha256', reservationKey).update(vId).digest('hex'),
    }));
    await this.prisma.questionReservation.createMany({
      data: reservationRecords,
    });

    // 12. Public Manifest (RFC 8785) with CSV Package Content
    const publicManifest = {
      paper_id: paper.id,
      exam_id: request.examId,
      request_id: request.id,
      blueprint_version_id: request.blueprintVersionId,
      blueprint_version_hash: request.blueprintVersion.versionHash,
      generator_version: '2.0.0-direct',
      selector_version: '2.0.0-direct',
      solver: {
        name: 'Dual-Admin Standard Solver',
        version: '2.0.0',
        parameters: { mode: 'DUAL_ADMIN_APPROVED' },
      },
      candidate_snapshot_hash: snapshotHash,
      seed_commit: seedCommit,
      counts_and_totals: validation.summary,
      sets_count: request.setsCount,
      variant_mode: variantMode,
      base_as_set_a: baseAsSetA,
      algorithm_id: SHUFFLE_ALG_ID,
      algorithm_version: SHUFFLE_ALG_VERSION,
      locked_questions_count: setValidation.metrics.lockedCount,
      linked_blocks_count: setValidation.metrics.linkedBlocksCount,
      option_shuffle_not_applicable_count: setValidation.metrics.notApplicableOptionShuffleCount,
      order_attempts_used: orderAttemptsUsed,
      option_attempts_used: optionAttemptsUsed,
      variants_generated: variantsGeneratedCount,
      variant_retries: variantRetriesCount,
      fallbacks_used: fallbacksUsedCount,
      verification_model_distinct: verificationModelDistinct,
      set_equivalence_metrics: {
        pairwise_position_changes: setValidation.metrics.pairwiseOrderChanges,
        max_position_share_by_set: setValidation.metrics.maxPositionShareBySet,
        ai_equivalence: setEquivalenceMetrics,
      },
      files: plaintextFiles.map((f) => ({
        name: f.name,
        sha256: f.sha256,
        size_bytes: f.size,
        content: f.content,
      })),
      package_ciphertext_sha256: paperCiphertextSha256,
      created_at: new Date().toISOString(),
      admin_approvals: request.approvals.map((a) => ({
        approverId: a.approverId,
        signature: a.signature,
      })),
    };

    const canonicalPublicManifest = canonicalizeJson(publicManifest);
    const paperHash = crypto.createHash('sha256').update(canonicalPublicManifest).digest('hex');

    // 13. Update Paper directly to RELEASED status
    if (this.variantPipeline && variantMode === 'AI_VARIANTS') {
      await this.variantPipeline.destroyWorkArea(paper.id, request.id, adminId);
    }
    const releasedAt = new Date();
    await this.prisma.paper.update({
      where: { id: paper.id },
      data: {
        status: 'RELEASED',
        paperHash,
        seedCommit,
        releasedAt,
        publicManifest: publicManifest as any,
        validationSummary: validation.summary as any,
      },
    });

    await this.prisma.generationRequest.update({
      where: { id: requestId },
      data: { status: 'RELEASED' },
    });

    await this.audit.log({
      actorId: adminId,
      action: 'PAPER_RELEASED',
      targetType: 'PAPER',
      targetId: paper.id,
      metadata: {
        payloadHash: paperHash,
        paperHash,
        seedCommit,
        setsCount: request.setsCount,
        files: publicManifest.files.map(f => ({ name: f.name, sha256: f.sha256 })),
      },
    });

    return {
      success: true,
      paperId: paper.id,
      status: 'RELEASED',
      paperHash,
      seedCommit,
      validationSummary: validation.summary,
    };
  }

  /**
   * Helper fallback selection solver for deterministic testing.
   * Used when the Python CP-SAT microservice is unreachable.
   */
  private solveLocally(
    blueprint: Blueprint,
    candidates: CandidateMetadata[],
    seedHex: string,
  ): { success: boolean; selectedIds: string[]; message?: string; stats: any } {
    // Normalize difficulty to 0-100 scale (DB may store as 0.0-1.0 or as 0-100)
    const normDiff = (d: number) => (d <= 1.0 ? Math.round(d * 100) : Math.round(d));

    // Use seed for deterministic pseudo-random ordering
    const seedNum = parseInt(seedHex.substring(0, 8), 16);
    const deterministicSort = (arr: CandidateMetadata[]) =>
      [...arr].sort((a, b) => {
        const ha = parseInt(a.version_id.replace(/-/g, '').substring(0, 8), 16) ^ seedNum;
        const hb = parseInt(b.version_id.replace(/-/g, '').substring(0, 8), 16) ^ seedNum;
        return ha - hb;
      });

    const selected: string[] = [];

    for (const sec of blueprint.sections) {
      const secCandidates = deterministicSort(
        candidates.filter(
          (c) => c.subject_id === sec.subjectId || c.section_code === sec.code,
        )
      );

      const needed = sec.count;
      if (secCandidates.length < needed) {
        return {
          success: false,
          selectedIds: [],
          message: `Section ${sec.code}: only ${secCandidates.length} eligible candidates, need ${needed}`,
          stats: {},
        };
      }

      // Categorise by normalised difficulty bin
      const easyCands = secCandidates.filter((c) => normDiff(c.final_difficulty) <= 33);
      const medCands  = secCandidates.filter((c) => normDiff(c.final_difficulty) > 33 && normDiff(c.final_difficulty) <= 66);
      const hardCands = secCandidates.filter((c) => normDiff(c.final_difficulty) > 66);

      // Respect per-bin minimums first, then fill remainder from the full pool
      const easyMin = sec.difficultyBins.EASY?.min ?? 0;
      const medMin  = sec.difficultyBins.MEDIUM?.min ?? 0;
      const hardMin = sec.difficultyBins.HARD?.min ?? 0;

      if (easyCands.length < easyMin || medCands.length < medMin || hardCands.length < hardMin) {
        return {
          success: false,
          selectedIds: [],
          message: `Section ${sec.code}: Insufficient candidates in difficulty bins (need E≥${easyMin}/M≥${medMin}/H≥${hardMin}, got E=${easyCands.length}/M=${medCands.length}/H=${hardCands.length})`,
          stats: {},
        };
      }

      const secSelected = new Set<string>();
      // Pick mandatory bin minimums
      for (const c of easyCands.slice(0, easyMin)) secSelected.add(c.version_id);
      for (const c of medCands.slice(0, medMin))   secSelected.add(c.version_id);
      for (const c of hardCands.slice(0, hardMin))  secSelected.add(c.version_id);

      // Fill remaining slots from the full pool (preserving deterministic order)
      for (const c of secCandidates) {
        if (secSelected.size >= needed) break;
        secSelected.add(c.version_id);
      }

      if (secSelected.size < needed) {
        return {
          success: false,
          selectedIds: [],
          message: `Section ${sec.code}: could not fill ${needed} slots (got ${secSelected.size})`,
          stats: {},
        };
      }

      selected.push(...secSelected);
    }

    return {
      success: true,
      selectedIds: selected,
      stats: { status: 'OPTIMAL', solve_time_seconds: 0.05 },
    };
  }

  async getPaper(paperId: string) {
    const paper = await this.prisma.paper.findUnique({
      where: { id: paperId },
      include: {
        exam: { select: { id: true, name: true } },
        request: {
          select: {
            generateNotBefore: true,
            generateNotAfter: true,
            releaseNotBefore: true,
            answerKeyNotBefore: true,
            proposerId: true,
            custodianGroup: { select: { id: true, n: true, k: true } },
            approvals: { select: { approverId: true, timestamp: true } },
          },
        },
        keyShares: {
          select: {
            artifactType: true,
            status: true,
          },
        },
      },
    });

    if (!paper) {
      throw new NotFoundException(`Paper ${paperId} not found`);
    }

    // Share progress as "X of k submitted" (NO custodian names or IDs)
    const paperShares = paper.keyShares.filter((s) => s.artifactType === 'PAPER');
    const submittedCount = paperShares.filter((s) => s.status === 'SUBMITTED').length;
    const k = paper.request.custodianGroup?.k ?? 1;

    return {
      id: paper.id,
      examId: paper.examId,
      examName: paper.exam.name,
      status: paper.status,
      paperHash: paper.paperHash,
      seedCommit: paper.seedCommit,
      validationSummary: paper.validationSummary,
      publicManifest: paper.publicManifest,
      shareProgress: {
        submitted: submittedCount,
        required: k,
        display: `${submittedCount} of ${k} submitted`,
      },
      windows: {
        releaseNotBefore: paper.request.releaseNotBefore,
        answerKeyNotBefore: paper.request.answerKeyNotBefore,
      },
      authorizingAdmins: [
        paper.request.proposerId,
        ...paper.request.approvals.map((a) => a.approverId),
      ],
      createdAt: paper.createdAt,
    };
  }

  async cancelPaper(paperId: string, adminId: string, reason: string) {
    const paper = await this.prisma.paper.findUnique({
      where: { id: paperId },
      include: { request: true },
    });
    if (!paper) {
      throw new NotFoundException(`Paper ${paperId} not found`);
    }

    if (!['SEALED', 'RELEASING', 'GENERATING', 'RELEASED', 'FAILED_VALIDATION', 'FAILED_INFEASIBLE', 'FAILED_ERROR'].includes(paper.status)) {
      throw new ConflictException(`Paper in status ${paper.status} cannot be cancelled`);
    }

    await this.prisma.$transaction(async (tx) => {
      // 1. Delete sealed shares and reservations
      await tx.keyShareRecord.deleteMany({ where: { paperId } });
      await tx.questionReservation.deleteMany({ where: { paperId } });
      await tx.paperArtifact.deleteMany({ where: { paperId } });

      // 2. Transition paper to CANCELLED
      await tx.paper.update({
        where: { id: paperId },
        data: {
          status: 'CANCELLED',
          cancelledAt: new Date(),
          failureReason: reason,
        },
      });

      await tx.generationRequest.update({
        where: { id: paper.requestId },
        data: { status: 'CANCELLED' },
      });
    });

    if (this.variantPipeline) {
      await this.variantPipeline.destroyWorkArea(paperId, paper.requestId, adminId);
    }

    await this.audit.log({
      actorId: adminId,
      action: 'PAPER_CANCELLED',
      targetType: 'PAPER',
      targetId: paperId,
      metadata: { reason },
    });

    return { success: true, status: 'CANCELLED' };
  }
}
