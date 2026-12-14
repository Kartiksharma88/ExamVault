import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { AiCalibrationService, wilsonInterval } from '../src/ai/ai-calibration.service';

describe('AI Calibration Gate (Milestone i)', () => {
  const makeService = (opts?: {
    minWrongKey?: number;
    maxFalseReject?: number;
    currentDigest?: string;
    currentTemplate?: string;
  }) => {
    const o = {
      minWrongKey: 0.9,
      maxFalseReject: 0.15,
      currentDigest: '2026-12-01',
      currentTemplate: 'v1.0.0',
      ...opts,
    };
    const reports = new Map<string, any>();
    let exam = { id: 'exam-1', aiIntakeStatus: 'NOT_CALIBRATED', activeCalibrationId: null as string | null };

    const prisma: any = {
      exam: {
        findUniqueOrThrow: jest.fn(async () => exam),
        update: jest.fn(async ({ data }: any) => {
          Object.assign(exam, data);
          return exam;
        }),
      },
      approvalPolicy: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'pol-1',
          minWrongKeyDetectionRate: o.minWrongKey,
          maxFalseRejectRate: o.maxFalseReject,
        }),
      },
      aiCalibrationReport: {
        create: jest.fn(async ({ data }: any) => {
          const r = { id: `cal-${reports.size + 1}`, ...data };
          reports.set(r.id, r);
          return r;
        }),
        findUnique: jest.fn(async ({ where }: any) => reports.get(where.id) || null),
        update: jest.fn(async ({ where, data }: any) => {
          const r = reports.get(where.id);
          Object.assign(r, data);
          return r;
        }),
      },
      $transaction: jest.fn(async (fn: any) => fn(prisma)),
    };

    const audit: any = { log: jest.fn().mockResolvedValue(undefined) };
    const governance: any = {
      toRuntimeConfig: jest.fn().mockResolvedValue({
        providerType: 'MOCK',
        modelId: 'mock-deterministic-v1',
        modelVersion: o.currentDigest,
      }),
    };

    const svc = new AiCalibrationService(prisma, audit, governance);
    return { svc, exam, reports, audit };
  };

  it('computes 95% Wilson confidence interval accurately', () => {
    const ci = wilsonInterval(90, 100);
    expect(ci.lower).toBeGreaterThan(0.82);
    expect(ci.upper).toBeLessThan(0.95);
  });

  it('requires two different admins to open gate, enforces thresholds, and closes when digest changes', async () => {
    const { svc, exam, audit } = makeService();

    const imported = await svc.importReport(
      'exam-1',
      {
        modelId: 'mock-deterministic-v1',
        modelDigest: '2026-12-01',
        promptTemplateVersion: 'v1.0.0',
        measuredWrongKeyDetectionRate: 0.95,
        measuredFalseRejectRate: 0.05,
        reportMarkdown: '# Report',
        isDemo: true,
      },
      'admin-1',
    );
    expect(exam.aiIntakeStatus).toBe('NOT_CALIBRATED');

    // Same admin cannot approve
    await expect(
      svc.approveReport(imported.id, 'APPROVE', 'admin-1'),
    ).rejects.toThrow(ForbiddenException);

    // Second admin approves -> gate opens
    const approved = await svc.approveReport(imported.id, 'APPROVE', 'admin-2');
    expect(approved.status).toBe('APPROVED');
    expect(exam.aiIntakeStatus).toBe('OPEN');
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'CALIBRATION_GATE_OPENED' }),
    );

    // Model digest changes -> gate closes
    await svc.verifyGateFreshness('exam-1', '2026-12-15', 'v1.0.0');
    expect(exam.aiIntakeStatus).toBe('CLOSED');
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'CALIBRATION_GATE_CLOSED' }),
    );
  });

  it('rejects opening gate if measured metrics fail policy thresholds', async () => {
    const { svc, exam } = makeService({ minWrongKey: 0.95, maxFalseReject: 0.1 });
    const imported = await svc.importReport(
      'exam-1',
      {
        modelId: 'mock-deterministic-v1',
        modelDigest: '2026-12-01',
        promptTemplateVersion: 'v1.0.0',
        measuredWrongKeyDetectionRate: 0.80,
        measuredFalseRejectRate: 0.05,
        reportMarkdown: '# Report',
        isDemo: true,
      },
      'admin-1',
    );

    await expect(svc.approveReport(imported.id, 'APPROVE', 'admin-2')).rejects.toThrow(
      BadRequestException,
    );
    expect(exam.aiIntakeStatus).toBe('NOT_CALIBRATED');
  });
});
