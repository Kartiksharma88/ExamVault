import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { SetVariantPolicyService } from '../src/policies/set-variant-policy.service';
import { VariantCalibrationService } from '../src/ai/variant-calibration.service';

describe('Set Variant Policy & Variant Calibration Gate (Milestone f)', () => {
  describe('SetVariantPolicyService', () => {
    function makePolicyHarness() {
      const policies: any[] = [];
      const auditLogs: any[] = [];
      const prisma: any = {
        user: {
          findUniqueOrThrow: jest.fn(async ({ where }) => ({
            id: where.id,
            role: 'ADMIN',
          })),
        },
        setVariantPolicy: {
          findMany: jest.fn(async ({ where }) =>
            policies.filter((p) => p.examId === where.examId).sort((a, b) => b.version - a.version),
          ),
          findFirst: jest.fn(async ({ where }) =>
            policies.find((p) => p.examId === where.examId && p.isActive) || null,
          ),
          findUnique: jest.fn(async ({ where }) =>
            policies.find((p) => p.id === where.id) || null,
          ),
          create: jest.fn(async ({ data }) => {
            const rec = { id: `svp-${policies.length + 1}`, ...data };
            policies.push(rec);
            return rec;
          }),
          updateMany: jest.fn(async ({ where, data }) => {
            for (const p of policies) {
              if (p.examId === where.examId && p.isActive) Object.assign(p, data);
            }
          }),
          update: jest.fn(async ({ where, data }) => {
            const p = policies.find((x) => x.id === where.id);
            if (p) Object.assign(p, data);
            return p;
          }),
        },
        $transaction: jest.fn(async (fn) => fn(prisma)),
      };
      const audit: any = { log: jest.fn(async (e) => auditLogs.push(e)) };
      const svc = new SetVariantPolicyService(prisma, audit);
      return { svc, policies, auditLogs };
    }

    it('rejects verifyMinAgreement < verifySolves without typed acknowledgement', async () => {
      const { svc } = makePolicyHarness();
      await expect(
        svc.proposePolicy(
          {
            examId: 'exam-1',
            allowedModes: ['NONE', 'ORDER_SHUFFLE', 'AI_VARIANTS'],
            defaultMode: 'ORDER_SHUFFLE',
            verifySolves: 3,
            verifyMinAgreement: 2,
          },
          'admin-1',
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects minStructuralSimilarity >= maxRawSimilarity', async () => {
      const { svc } = makePolicyHarness();
      await expect(
        svc.proposePolicy(
          {
            examId: 'exam-1',
            allowedModes: ['NONE', 'ORDER_SHUFFLE'],
            defaultMode: 'ORDER_SHUFFLE',
            minStructuralSimilarity: 0.98,
            maxRawSimilarity: 0.95,
          },
          'admin-1',
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('enforces two-admin approval and audits VARIANT_POLICY_CHANGED', async () => {
      const { svc, auditLogs } = makePolicyHarness();
      const proposed = await svc.proposePolicy(
        {
          examId: 'exam-1',
          allowedModes: ['NONE', 'ORDER_SHUFFLE', 'ORDER_AND_OPTION_SHUFFLE', 'AI_VARIANTS'],
          defaultMode: 'ORDER_SHUFFLE',
          verifySolves: 3,
          verifyMinAgreement: 2,
          verifyAgreementAck: 'I acknowledge lower agreement threshold',
        },
        'admin-1',
      );
      expect(proposed.isActive).toBe(false);

      await expect(svc.approvePolicy(proposed.id, 'APPROVE', 'admin-1')).rejects.toThrow(
        ForbiddenException,
      );

      const approved = await svc.approvePolicy(proposed.id, 'APPROVE', 'admin-2');
      expect(approved.isActive).toBe(true);
      expect(auditLogs.some((l) => l.action === 'VARIANT_POLICY_CHANGED')).toBe(true);
    });
  });

  describe('VariantCalibrationService', () => {
    function makeCalHarness(runtimeDigest = 'dig-gen-1') {
      const exams: Record<string, any> = {
        'exam-1': { id: 'exam-1', variantGateStatus: 'NOT_CALIBRATED', activeVariantCalibrationId: null },
      };
      const reports: any[] = [];
      const auditLogs: any[] = [];

      const prisma: any = {
        exam: {
          findUniqueOrThrow: jest.fn(async ({ where }) => exams[where.id]),
          findUnique: jest.fn(async ({ where }) => exams[where.id]),
          update: jest.fn(async ({ where, data }) => {
            Object.assign(exams[where.id], data);
            return exams[where.id];
          }),
        },
        variantCalibrationReport: {
          create: jest.fn(async ({ data }) => {
            const rec = { id: `vcr-${reports.length + 1}`, ...data };
            reports.push(rec);
            return rec;
          }),
          findUnique: jest.fn(async ({ where }) => reports.find((r) => r.id === where.id) || null),
          update: jest.fn(async ({ where, data }) => {
            const r = reports.find((x) => x.id === where.id);
            if (r) Object.assign(r, data);
            return r;
          }),
        },
      };
      const audit: any = { log: jest.fn(async (e) => auditLogs.push(e)) };
      const governance: any = {
        toRuntimeConfig: jest.fn().mockResolvedValue({ modelVersion: runtimeDigest }),
      };

      const svc = new VariantCalibrationService(prisma, audit, governance);
      return { svc, exams, auditLogs };
    }

    it('opens variant gate on two-admin approval and closes on digest change', async () => {
      const { svc, exams, auditLogs } = makeCalHarness('dig-gen-1');
      const rep = await svc.importReport(
        'exam-1',
        {
          generatorModelId: 'qwen2.5:3b',
          generatorModelDigest: 'dig-gen-1',
          verifierModelId: 'qwen2.5:3b',
          verifierModelDigest: 'dig-gen-1',
          promptTemplateVersion: 'v1.0.0',
          maxBadVariantAcceptanceRate: 0.05,
          maxFalseRejectRate: 0.15,
          measuredBadVariantAcceptanceRate: 0.01,
          measuredFalseRejectRate: 0.05,
          measuredSecondsPerVariant: 12,
          reportJson: {},
          reportMarkdown: '# Report',
          isSynthetic: true,
        },
        'admin-1',
      );

      await expect(svc.approveReport(rep.id, 'APPROVE', 'admin-1')).rejects.toThrow(
        ForbiddenException,
      );

      const approved = await svc.approveReport(rep.id, 'APPROVE', 'admin-2');
      expect(approved.status).toBe('APPROVED');
      expect(exams['exam-1'].variantGateStatus).toBe('OPEN');
      expect(auditLogs.some((l) => l.action === 'VARIANT_GATE_OPENED')).toBe(true);

      const gate = await svc.checkGate('exam-1', 'dig-gen-2', 'dig-gen-1', 'v1.0.0', 'admin-2');
      expect(gate.open).toBe(false);
      expect(exams['exam-1'].variantGateStatus).toBe('CLOSED');
      expect(auditLogs.some((l) => l.action === 'VARIANT_GATE_CLOSED')).toBe(true);
    });
  });
});
