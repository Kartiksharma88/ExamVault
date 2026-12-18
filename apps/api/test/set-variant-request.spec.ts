import { BadRequestException, ForbiddenException, ConflictException } from '@nestjs/common';
import { GenerationService } from '../src/generation/generation.service';

describe('Set Variant Request Model & Immutability (Milestone c)', () => {
  function makeHarness(opts?: {
    variantGateStatus?: string;
    allowedModes?: string[];
    gatewayHealthy?: boolean;
    modelDigest?: string;
    calibratedDigest?: string;
    measuredSecondsPerVariant?: number;
  }) {
    const o = {
      variantGateStatus: 'OPEN',
      allowedModes: ['NONE', 'ORDER_SHUFFLE', 'ORDER_AND_OPTION_SHUFFLE', 'AI_VARIANTS'],
      gatewayHealthy: true,
      modelDigest: 'digest-v1',
      calibratedDigest: 'digest-v1',
      measuredSecondsPerVariant: 10,
      ...opts,
    };

    const requests: any[] = [];
    const auditLogs: any[] = [];

    const prisma: any = {
      exam: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'exam-1',
          variantGateStatus: o.variantGateStatus,
          activeVariantCalibrationId: 'cal-1',
        }),
      },
      setVariantPolicy: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'pol-1',
          examId: 'exam-1',
          version: 1,
          isActive: true,
          allowedModes: o.allowedModes,
          defaultMode: 'ORDER_SHUFFLE',
          minPositionChangePercent: 70,
          maxSinglePositionSharePercent: 40,
        }),
      },
      variantCalibrationReport: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'cal-1',
          examId: 'exam-1',
          status: 'APPROVED',
          generatorModelDigest: o.calibratedDigest,
          verifierModelDigest: o.calibratedDigest,
          promptTemplateVersion: 'v1.0.0',
          measuredSecondsPerVariant: o.measuredSecondsPerVariant,
        }),
      },
      blueprintVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'bp-1',
          versionHash: 'bphash',
          isApproved: true,
          content: {
            totalQuestions: 10,
            sections: [{ code: 'PHY', subjectId: 'sub-1', count: 10 }],
          },
        }),
      },
      paper: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
      generationRequest: {
        create: jest.fn(async ({ data }) => {
          const rec = { id: `req-${requests.length + 1}`, ...data };
          requests.push(rec);
          return rec;
        }),
      },
    };

    const audit: any = {
      log: jest.fn(async (entry) => {
        auditLogs.push(entry);
      }),
    };
    const auth: any = { verifyStepUpTotp: jest.fn().mockResolvedValue(true) };
    const cryptoService: any = {};
    const keyProvider: any = { getReservationKey: jest.fn().mockReturnValue(Buffer.alloc(32, 1)) };
    const signingProvider: any = {};
    const config: any = { get: jest.fn() };
    const aiGateway: any = {
      health: jest.fn().mockResolvedValue({ available: o.gatewayHealthy, status: o.gatewayHealthy ? 'OK' : 'OFFLINE' }),
    };
    const aiGovernance: any = {
      isKillSwitchActive: jest.fn().mockResolvedValue(false),
      toRuntimeConfig: jest.fn().mockResolvedValue({ modelVersion: o.modelDigest }),
    };

    const svc = new GenerationService(
      prisma,
      audit,
      auth,
      cryptoService,
      keyProvider,
      signingProvider,
      config,
      aiGateway,
      aiGovernance,
    );

    return { svc, requests, auditLogs };
  }

  const baseWindows = {
    generateNotBefore: new Date('2026-12-20T10:00:00Z'),
    generateNotAfter: new Date('2026-12-20T11:00:00Z'), // 3600s window
    releaseNotBefore: new Date('2026-12-20T12:00:00Z'),
    answerKeyNotBefore: new Date('2026-12-20T13:00:00Z'),
  };

  it('requires variantMode = NONE when setsCount = 1 and rejects NONE when setsCount > 1', async () => {
    const { svc } = makeHarness();
    await expect(
      svc.proposeGenerationRequest({
        examId: 'exam-1',
        blueprintVersionId: 'bp-1',
        custodianGroupId: '',
        setsCount: 1,
        variantMode: 'ORDER_SHUFFLE',
        proposerId: 'admin-1',
        ...baseWindows,
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      svc.proposeGenerationRequest({
        examId: 'exam-1',
        blueprintVersionId: 'bp-1',
        custodianGroupId: '',
        setsCount: 4,
        variantMode: 'NONE',
        proposerId: 'admin-1',
        ...baseWindows,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('blocks disallowed mode per set_variant_policy', async () => {
    const { svc } = makeHarness({ allowedModes: ['NONE', 'ORDER_SHUFFLE'] });
    await expect(
      svc.proposeGenerationRequest({
        examId: 'exam-1',
        blueprintVersionId: 'bp-1',
        custodianGroupId: '',
        setsCount: 4,
        variantMode: 'ORDER_AND_OPTION_SHUFFLE',
        proposerId: 'admin-1',
        ...baseWindows,
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('blocks AI_VARIANTS when variant gate is closed, gateway unhealthy, or digest mismatches', async () => {
    const closed = makeHarness({ variantGateStatus: 'NOT_CALIBRATED' });
    await expect(
      closed.svc.proposeGenerationRequest({
        examId: 'exam-1',
        blueprintVersionId: 'bp-1',
        custodianGroupId: '',
        setsCount: 4,
        variantMode: 'AI_VARIANTS',
        proposerId: 'admin-1',
        ...baseWindows,
      }),
    ).rejects.toThrow(ConflictException);

    const down = makeHarness({ gatewayHealthy: false });
    await expect(
      down.svc.proposeGenerationRequest({
        examId: 'exam-1',
        blueprintVersionId: 'bp-1',
        custodianGroupId: '',
        setsCount: 4,
        variantMode: 'AI_VARIANTS',
        proposerId: 'admin-1',
        ...baseWindows,
      }),
    ).rejects.toThrow(BadRequestException);

    const mismatch = makeHarness({ modelDigest: 'digest-v2', calibratedDigest: 'digest-v1' });
    await expect(
      mismatch.svc.proposeGenerationRequest({
        examId: 'exam-1',
        blueprintVersionId: 'bp-1',
        custodianGroupId: '',
        setsCount: 4,
        variantMode: 'AI_VARIANTS',
        proposerId: 'admin-1',
        ...baseWindows,
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('blocks AI_VARIANTS when estimated_seconds exceeds generation window', async () => {
    // 10 questions * 3 sets (baseAsSetA=true) = 30 variants * 200s = 6000s > 3600s window
    const { svc } = makeHarness({ measuredSecondsPerVariant: 200 });
    await expect(
      svc.proposeGenerationRequest({
        examId: 'exam-1',
        blueprintVersionId: 'bp-1',
        custodianGroupId: '',
        setsCount: 4,
        variantMode: 'AI_VARIANTS',
        baseAsSetA: true,
        proposerId: 'admin-1',
        ...baseWindows,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('includes variantMode and baseAsSetA in requestHash and logs SET_VARIANT_MODE_SELECTED', async () => {
    const h1 = makeHarness();
    const r1 = await h1.svc.proposeGenerationRequest({
      examId: 'exam-1',
      blueprintVersionId: 'bp-1',
      custodianGroupId: '',
      setsCount: 4,
      variantMode: 'ORDER_SHUFFLE',
      baseAsSetA: true,
      proposerId: 'admin-1',
      ...baseWindows,
    });

    const h2 = makeHarness();
    const r2 = await h2.svc.proposeGenerationRequest({
      examId: 'exam-1',
      blueprintVersionId: 'bp-1',
      custodianGroupId: '',
      setsCount: 4,
      variantMode: 'ORDER_AND_OPTION_SHUFFLE',
      baseAsSetA: false,
      proposerId: 'admin-1',
      ...baseWindows,
    });

    expect(r1.requestHash).not.toBe(r2.requestHash);
    expect(h1.auditLogs.some((l) => l.action === 'SET_VARIANT_MODE_SELECTED')).toBe(true);
  });
});
