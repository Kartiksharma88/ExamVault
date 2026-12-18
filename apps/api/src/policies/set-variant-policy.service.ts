import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';

export interface ProposeSetVariantPolicyInput {
  examId: string;
  allowedModes: string[];
  defaultMode: string;
  minPositionChangePercent?: number;
  maxSinglePositionSharePercent?: number;
  optionLockPatterns?: string[];
  verifySolves?: number;
  verifyMinAgreement?: number;
  verifyAgreementAck?: string;
  equivalenceRuns?: number;
  variantDifficultyTolerance?: number;
  variantTimeTolerancePercent?: number;
  minStructuralSimilarity?: number;
  maxRawSimilarity?: number;
  variantMaxAttempts?: number;
  variantFailureAction?: 'FAIL_GENERATION' | 'FALLBACK_TO_BASE';
  maxFallbackPercent?: number;
  setMeanDifficultyTolerance?: number;
  setTimeTolerancePercent?: number;
  allowedStrategies?: string[];
  duplicateMediumAction?: 'REJECT' | 'WARN' | 'ALLOW';
}

const VALID_MODES = new Set([
  'NONE',
  'ORDER_SHUFFLE',
  'ORDER_AND_OPTION_SHUFFLE',
  'AI_VARIANTS',
]);

@Injectable()
export class SetVariantPolicyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async getActivePolicy(examId: string) {
    return (this.prisma as any).setVariantPolicy.findFirst({
      where: { examId, isActive: true },
      orderBy: { version: 'desc' },
    });
  }

  async listPolicies(examId: string) {
    return (this.prisma as any).setVariantPolicy.findMany({
      where: { examId },
      orderBy: { version: 'desc' },
    });
  }

  async proposePolicy(input: ProposeSetVariantPolicyInput, proposerId: string) {
    const proposer = await this.prisma.user.findUniqueOrThrow({ where: { id: proposerId } });
    if (proposer.role !== 'ADMIN') {
      throw new ForbiddenException('Only ADMIN can propose set_variant_policy');
    }

    if (!Array.isArray(input.allowedModes) || input.allowedModes.length === 0) {
      throw new BadRequestException('allowedModes must be a non-empty array');
    }
    for (const m of input.allowedModes) {
      if (!VALID_MODES.has(m)) {
        throw new BadRequestException(`Invalid variant mode: ${m}`);
      }
    }
    if (!input.allowedModes.includes(input.defaultMode)) {
      throw new BadRequestException('defaultMode must be included in allowedModes');
    }

    const minPosChange = input.minPositionChangePercent ?? 70;
    if (minPosChange < 1 || minPosChange > 100) {
      throw new BadRequestException('minPositionChangePercent must be between 1 and 100');
    }

    const maxPosShare = input.maxSinglePositionSharePercent ?? 40;
    if (maxPosShare < 25 || maxPosShare > 100) {
      throw new BadRequestException('maxSinglePositionSharePercent must be between 25 and 100');
    }

    const verifySolves = input.verifySolves ?? 3;
    if (verifySolves < 2 || verifySolves > 5) {
      throw new BadRequestException('verifySolves must be between 2 and 5');
    }

    const verifyMinAgreement = input.verifyMinAgreement ?? verifySolves;
    if (verifyMinAgreement < 1 || verifyMinAgreement > verifySolves) {
      throw new BadRequestException('verifyMinAgreement must be between 1 and verifySolves');
    }
    if (verifyMinAgreement < verifySolves && !input.verifyAgreementAck?.trim()) {
      throw new BadRequestException(
        'Setting verifyMinAgreement below verifySolves requires an explicit typed acknowledgement (verifyAgreementAck)',
      );
    }

    const equivalenceRuns = input.equivalenceRuns ?? 2;
    if (equivalenceRuns < 1 || equivalenceRuns > 3) {
      throw new BadRequestException('equivalenceRuns must be between 1 and 3');
    }

    const minStruct = input.minStructuralSimilarity ?? 0.8;
    const maxRaw = input.maxRawSimilarity ?? 0.97;
    if (minStruct < 0 || minStruct > 1 || maxRaw < 0 || maxRaw > 1 || minStruct >= maxRaw) {
      throw new BadRequestException(
        'Similarity thresholds must satisfy 0 <= minStructuralSimilarity < maxRawSimilarity <= 1',
      );
    }

    const maxFallback = input.maxFallbackPercent ?? 0;
    if (maxFallback < 0 || maxFallback > 100) {
      throw new BadRequestException('maxFallbackPercent must be between 0 and 100');
    }

    const existing = await (this.prisma as any).setVariantPolicy.findMany({
      where: { examId: input.examId },
      orderBy: { version: 'desc' },
      take: 1,
    });
    const nextVersion = existing.length > 0 ? existing[0].version + 1 : 1;

    return (this.prisma as any).setVariantPolicy.create({
      data: {
        examId: input.examId,
        version: nextVersion,
        allowedModes: input.allowedModes,
        defaultMode: input.defaultMode,
        minPositionChangePercent: minPosChange,
        maxSinglePositionSharePercent: maxPosShare,
        optionLockPatterns: input.optionLockPatterns ?? [],
        verifySolves,
        verifyMinAgreement,
        verifyAgreementAck: input.verifyAgreementAck ?? null,
        equivalenceRuns,
        variantDifficultyTolerance: input.variantDifficultyTolerance ?? 10,
        variantTimeTolerancePercent: input.variantTimeTolerancePercent ?? 20,
        minStructuralSimilarity: minStruct,
        maxRawSimilarity: maxRaw,
        variantMaxAttempts: input.variantMaxAttempts ?? 3,
        variantFailureAction: input.variantFailureAction ?? 'FAIL_GENERATION',
        maxFallbackPercent: maxFallback,
        setMeanDifficultyTolerance: input.setMeanDifficultyTolerance ?? 3,
        setTimeTolerancePercent: input.setTimeTolerancePercent ?? 5,
        allowedStrategies: input.allowedStrategies ?? [
          'VALUE_CHANGE',
          'OPTION_CHANGE',
          'CONTEXT_CHANGE',
          'COMBINED',
        ],
        duplicateMediumAction: input.duplicateMediumAction ?? 'REJECT',
        proposedById: proposerId,
        approvedById: null,
        isActive: false,
      },
    });
  }

  async approvePolicy(
    policyId: string,
    decision: 'APPROVE' | 'REJECT',
    approverId: string,
  ) {
    const policy = await (this.prisma as any).setVariantPolicy.findUnique({
      where: { id: policyId },
    });
    if (!policy) throw new NotFoundException('Set variant policy not found');
    if (policy.proposedById === approverId) {
      throw new ForbiddenException('Two-admin rule: proposer cannot approve own policy');
    }

    if (decision === 'REJECT') {
      return (this.prisma as any).setVariantPolicy.update({
        where: { id: policyId },
        data: { isActive: false, approvedById: approverId, approvedAt: new Date() },
      });
    }

    const updated = await this.prisma.$transaction(async (tx: any) => {
      await tx.setVariantPolicy.updateMany({
        where: { examId: policy.examId, isActive: true },
        data: { isActive: false },
      });
      return tx.setVariantPolicy.update({
        where: { id: policyId },
        data: { isActive: true, approvedById: approverId, approvedAt: new Date() },
      });
    });

    await this.audit.log({
      actorId: approverId,
      action: 'VARIANT_POLICY_CHANGED',
      targetType: 'set_variant_policy',
      targetId: policyId,
      metadata: {
        examId: policy.examId,
        version: policy.version,
        proposedById: policy.proposedById,
        approvedById: approverId,
      },
    });

    return updated;
  }
}
