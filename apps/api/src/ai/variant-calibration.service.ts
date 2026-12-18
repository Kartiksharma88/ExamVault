import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AiGovernanceService } from './ai-governance.service';

export interface ImportVariantCalibrationInput {
  generatorModelId: string;
  generatorModelDigest: string;
  verifierModelId: string;
  verifierModelDigest: string;
  promptTemplateVersion: string;
  maxBadVariantAcceptanceRate: number;
  maxFalseRejectRate: number;
  measuredBadVariantAcceptanceRate: number;
  measuredFalseRejectRate: number;
  measuredSecondsPerVariant?: number;
  reportJson: any;
  reportMarkdown: string;
  isSynthetic?: boolean;
}

@Injectable()
export class VariantCalibrationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly governance: AiGovernanceService,
  ) {}

  async importReport(
    examId: string,
    input: ImportVariantCalibrationInput,
    adminId: string,
  ) {
    await this.prisma.exam.findUniqueOrThrow({ where: { id: examId } });
    return (this.prisma as any).variantCalibrationReport.create({
      data: {
        examId,
        generatorModelId: input.generatorModelId,
        generatorModelDigest: input.generatorModelDigest,
        verifierModelId: input.verifierModelId,
        verifierModelDigest: input.verifierModelDigest,
        promptTemplateVersion: input.promptTemplateVersion,
        maxBadVariantAcceptanceRate: input.maxBadVariantAcceptanceRate,
        maxFalseRejectRate: input.maxFalseRejectRate,
        measuredBadVariantAcceptanceRate: input.measuredBadVariantAcceptanceRate,
        measuredFalseRejectRate: input.measuredFalseRejectRate,
        measuredSecondsPerVariant: input.measuredSecondsPerVariant ?? 15,
        reportJson: input.reportJson || {},
        reportMarkdown: input.reportMarkdown,
        isSynthetic: Boolean(input.isSynthetic),
        status: 'PENDING',
        importedById: adminId,
      },
    });
  }

  async approveReport(
    reportId: string,
    decision: 'APPROVE' | 'REJECT',
    approverId: string,
  ) {
    const report = await (this.prisma as any).variantCalibrationReport.findUnique({
      where: { id: reportId },
    });
    if (!report) throw new NotFoundException('Variant calibration report not found');
    if (report.status !== 'PENDING') {
      throw new BadRequestException(`Report is already ${report.status}`);
    }
    if (report.importedById === approverId) {
      throw new ForbiddenException(
        'Two-admin rule: a different ADMIN must approve the variant calibration report',
      );
    }

    if (decision === 'REJECT') {
      return (this.prisma as any).variantCalibrationReport.update({
        where: { id: reportId },
        data: { status: 'REJECTED', approvedById: approverId, approvedAt: new Date() },
      });
    }

    const runtime = await this.governance.toRuntimeConfig();
    const digestsMatch = runtime.modelVersion === report.generatorModelDigest;
    const withinThresholds =
      report.measuredBadVariantAcceptanceRate <= report.maxBadVariantAcceptanceRate &&
      report.measuredFalseRejectRate <= report.maxFalseRejectRate;

    if (!digestsMatch || !withinThresholds) {
      throw new BadRequestException(
        `Cannot open variant gate: digestsMatch=${digestsMatch}, withinThresholds=${withinThresholds}`,
      );
    }

    const updated = await (this.prisma as any).variantCalibrationReport.update({
      where: { id: reportId },
      data: { status: 'APPROVED', approvedById: approverId, approvedAt: new Date() },
    });

    await this.prisma.exam.update({
      where: { id: report.examId },
      data: {
        variantGateStatus: 'OPEN',
        activeVariantCalibrationId: report.id,
      } as any,
    });

    await this.audit.log({
      actorId: approverId,
      action: 'VARIANT_GATE_OPENED',
      targetType: 'exam',
      targetId: report.examId,
      metadata: {
        reportId: report.id,
        generatorModelDigest: report.generatorModelDigest,
        verifierModelDigest: report.verifierModelDigest,
        promptTemplateVersion: report.promptTemplateVersion,
        isSynthetic: report.isSynthetic,
      },
    });

    return updated;
  }

  async checkGate(
    examId: string,
    generatorModelDigest: string,
    verifierModelDigest: string,
    promptTemplateVersion: string,
    actorId: string,
  ): Promise<{ open: boolean; reason?: string }> {
    const exam = await this.prisma.exam.findUnique({ where: { id: examId } });
    if (!exam || (exam as any).variantGateStatus !== 'OPEN' || !(exam as any).activeVariantCalibrationId) {
      return { open: false, reason: 'Variant gate is not OPEN' };
    }

    const rep = await (this.prisma as any).variantCalibrationReport.findUnique({
      where: { id: (exam as any).activeVariantCalibrationId },
    });
    if (
      !rep ||
      rep.generatorModelDigest !== generatorModelDigest ||
      rep.verifierModelDigest !== verifierModelDigest ||
      rep.promptTemplateVersion !== promptTemplateVersion
    ) {
      await this.prisma.exam.update({
        where: { id: examId },
        data: { variantGateStatus: 'CLOSED' } as any,
      });
      await this.audit.log({
        actorId,
        action: 'VARIANT_GATE_CLOSED',
        targetType: 'exam',
        targetId: examId,
        metadata: { reason: 'MODEL_OR_PROMPT_CHANGED' },
      });
      return { open: false, reason: 'Model digest or prompt template changed; variant gate CLOSED' };
    }

    return { open: true };
  }
}
