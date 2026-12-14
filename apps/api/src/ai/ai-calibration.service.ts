import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AiGovernanceService } from './ai-governance.service';

export function wilsonInterval(successes: number, total: number, z = 1.96): {
  rate: number;
  lower: number;
  upper: number;
} {
  if (total <= 0) return { rate: 0, lower: 0, upper: 0 };
  const p = successes / total;
  const denom = 1 + (z * z) / total;
  const center = p + (z * z) / (2 * total);
  const margin = z * Math.sqrt((p * (1 - p) + (z * z) / (4 * total)) / total);
  return {
    rate: Math.round(p * 10000) / 10000,
    lower: Math.max(0, Math.round(((center - margin) / denom) * 10000) / 10000),
    upper: Math.min(1, Math.round(((center + margin) / denom) * 10000) / 10000),
  };
}

export interface ImportCalibrationInput {
  modelId: string;
  modelDigest: string;
  promptTemplateVersion: string;
  measuredWrongKeyDetectionRate: number;
  measuredFalseRejectRate: number;
  reportMarkdown: string;
  reportJson?: any;
  isDemo?: boolean;
}

@Injectable()
export class AiCalibrationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly governance: AiGovernanceService,
  ) {}

  async importReport(examId: string, input: ImportCalibrationInput, adminId: string) {
    await this.prisma.exam.findUniqueOrThrow({ where: { id: examId } });
    const policy = await this.prisma.approvalPolicy.findFirst({
      where: {
        isActive: true,
        OR: [{ examId, subjectId: null }, { examId: null, subjectId: null }],
      },
      orderBy: { version: 'desc' },
    });

    const minWrongKeyDetectionRate = (policy as any)?.minWrongKeyDetectionRate ?? 0.9;
    const maxFalseRejectRate = (policy as any)?.maxFalseRejectRate ?? 0.15;

    const report = await this.prisma.aiCalibrationReport.create({
      data: {
        examId,
        modelId: input.modelId,
        modelDigest: input.modelDigest,
        promptTemplateVersion: input.promptTemplateVersion,
        minWrongKeyDetectionRate,
        maxFalseRejectRate,
        measuredWrongKeyDetectionRate: input.measuredWrongKeyDetectionRate,
        measuredFalseRejectRate: input.measuredFalseRejectRate,
        reportJson: input.reportJson || {},
        reportMarkdown: input.reportMarkdown,
        isDemo: Boolean(input.isDemo),
        status: 'PENDING',
        importedById: adminId,
      },
    });

    await this.audit.log({
      actorId: adminId,
      action: 'CALIBRATION_IMPORTED',
      targetType: 'ai_calibration_report',
      targetId: report.id,
      metadata: {
        examId,
        modelId: input.modelId,
        modelDigest: input.modelDigest,
        isDemo: Boolean(input.isDemo),
      },
    });

    return report;
  }

  async approveReport(
    reportId: string,
    decision: 'APPROVE' | 'REJECT',
    approverId: string,
  ) {
    const report = await this.prisma.aiCalibrationReport.findUnique({ where: { id: reportId } });
    if (!report) throw new NotFoundException('Calibration report not found');
    if (report.status !== 'PENDING') {
      throw new BadRequestException(`Calibration report is already ${report.status}`);
    }
    if (report.importedById === approverId) {
      throw new ForbiddenException(
        'Two-admin rule: a different ADMIN must approve the calibration report',
      );
    }

    if (decision === 'REJECT') {
      return this.prisma.aiCalibrationReport.update({
        where: { id: reportId },
        data: { status: 'REJECTED', approvedById: approverId, approvedAt: new Date() },
      });
    }

    const runtime = await this.governance.toRuntimeConfig();
    const currentDigest = runtime.modelVersion;
    const currentTemplate = 'v1.0.0';

    if (
      report.modelDigest !== currentDigest ||
      report.promptTemplateVersion !== currentTemplate
    ) {
      throw new BadRequestException(
        `Calibration report (${report.modelDigest}@${report.promptTemplateVersion}) does not match current model (${currentDigest}@${currentTemplate})`,
      );
    }

    const policy = await this.prisma.approvalPolicy.findFirst({
      where: {
        isActive: true,
        OR: [{ examId: report.examId, subjectId: null }, { examId: null, subjectId: null }],
      },
      orderBy: { version: 'desc' },
    });
    const minWrongKey = (policy as any)?.minWrongKeyDetectionRate ?? report.minWrongKeyDetectionRate;
    const maxFalseReject = (policy as any)?.maxFalseRejectRate ?? report.maxFalseRejectRate;

    if (
      report.measuredWrongKeyDetectionRate < minWrongKey ||
      report.measuredFalseRejectRate > maxFalseReject
    ) {
      throw new BadRequestException(
        `Calibration metrics failed thresholds (wrongKey=${report.measuredWrongKeyDetectionRate} < ${minWrongKey} or falseReject=${report.measuredFalseRejectRate} > ${maxFalseReject})`,
      );
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const r = await tx.aiCalibrationReport.update({
        where: { id: reportId },
        data: { status: 'APPROVED', approvedById: approverId, approvedAt: new Date() },
      });
      await tx.exam.update({
        where: { id: report.examId },
        data: {
          aiIntakeStatus: 'OPEN',
          activeCalibrationId: reportId,
        },
      });
      return r;
    });

    await this.audit.log({
      actorId: approverId,
      action: 'CALIBRATION_GATE_OPENED',
      targetType: 'exam',
      targetId: report.examId,
      metadata: {
        reportId,
        modelDigest: report.modelDigest,
        promptTemplateVersion: report.promptTemplateVersion,
      },
    });

    return updated;
  }

  async verifyGateFreshness(
    examId: string,
    currentModelDigest: string,
    currentTemplateVersion: string,
  ) {
    const exam = await this.prisma.exam.findUniqueOrThrow({ where: { id: examId } });
    if (exam.aiIntakeStatus !== 'OPEN' || !exam.activeCalibrationId) {
      return exam.aiIntakeStatus;
    }

    const report = await this.prisma.aiCalibrationReport.findUnique({
      where: { id: exam.activeCalibrationId },
    });
    if (
      !report ||
      report.modelDigest !== currentModelDigest ||
      report.promptTemplateVersion !== currentTemplateVersion
    ) {
      await this.prisma.exam.update({
        where: { id: examId },
        data: { aiIntakeStatus: 'CLOSED' },
      });
      await this.audit.log({
        action: 'CALIBRATION_GATE_CLOSED',
        targetType: 'exam',
        targetId: examId,
        metadata: {
          reason: 'MODEL_OR_TEMPLATE_CHANGED',
          currentModelDigest,
          currentTemplateVersion,
        },
      });
      return 'CLOSED';
    }
    return 'OPEN';
  }

  async listReports(examId?: string) {
    return this.prisma.aiCalibrationReport.findMany({
      where: examId ? { examId } : undefined,
      orderBy: { createdAt: 'desc' },
    });
  }
}
