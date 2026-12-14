import { AiIntakeService } from '../src/ai/ai-intake.service';
import { LocalKeyProvider } from '../src/crypto/local-key-provider';

describe('AI Intake Pipeline, Approval Records & Eligibility (Milestone h)', () => {
  const makeHarness = (opts?: {
    status?: string;
    gateOpen?: boolean;
    killSwitch?: boolean;
    solveAnswers?: string[];
    reviewFlags?: Array<{ severity: 'HIGH' | 'MEDIUM' | 'LOW'; code: string; summary: string }>;
    bestFitTopic?: string;
    topicConfidence?: number;
    providerError?: string;
  }) => {
    const o = {
      status: 'AI_REVIEW',
      gateOpen: true,
      killSwitch: false,
      solveAnswers: ['A', 'A', 'A'],
      reviewFlags: [],
      bestFitTopic: 'Kinematics',
      topicConfidence: 0.95,
      ...opts,
    };

    const approvals: any[] = [];
    const intakeRuns: any[] = [];
    let currentStatus = o.status;
    let solveCallIdx = 0;
    const capturedGatewayPayloads: any[] = [];

    const keyProvider = new LocalKeyProvider({ get: jest.fn() } as any);

    const prisma: any = {
      questionVersion: {
        findUnique: jest.fn(async () => ({
          id: 'qv-1',
          questionId: 'q-1',
          versionNo: 1,
          status: currentStatus,
          authorId: 'ex-1',
          contentCommitment: 'commit-1',
          retiredById: null,
          supersededAt: null,
          encryptedContent: Buffer.from('{}'),
          contentNonce: Buffer.alloc(12),
          contentTag: Buffer.alloc(16),
          encryptedContentKey: Buffer.alloc(32),
          encryptedAnswer: Buffer.from('{}'),
          answerNonce: Buffer.alloc(12),
          answerTag: Buffer.alloc(16),
          encryptedAnswerKey: Buffer.alloc(32),
          keyId: 'local-dev-key-001',
          originalityReport: { riskLevel: 'NONE' },
          question: {
            id: 'q-1',
            subjectId: 'sub-1',
            type: 'MCQ_SINGLE',
            difficulty: 40,
            estimatedTime: 100,
            language: 'EN',
            topic: { name: 'Kinematics' },
            subject: {
              id: 'sub-1',
              name: 'Physics',
              topics: [{ name: 'Kinematics' }, { name: 'Optics' }],
              exam: { id: 'exam-1', aiIntakeStatus: o.gateOpen ? 'OPEN' : 'NOT_CALIBRATED' },
            },
          },
        })),
        update: jest.fn(async ({ data }: any) => {
          if (data.status) currentStatus = data.status;
          return { id: 'qv-1', status: currentStatus };
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      examinerProfile: {
        findUnique: jest.fn().mockResolvedValue({ userId: 'ex-1', quarantined: false }),
      },
      approvalPolicy: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'pol-1',
          aiRunsSolve: 3,
          minKeyAgreement: 3,
          stabilityMin: 3,
          aiRunCount: 3,
          topicConfidenceMin: 0.8,
          difficultyGapTolerance: 30,
        }),
      },
      aiIntakeRun: {
        create: jest.fn(async ({ data }: any) => {
          const r = { id: `run-${intakeRuns.length + 1}`, ...data };
          intakeRuns.push(r);
          return r;
        }),
      },
      aiIntakeRationale: {
        create: jest.fn().mockResolvedValue({ id: 'rat-1' }),
      },
      aiIntakeApproval: {
        create: jest.fn(async ({ data }: any) => {
          approvals.push(data);
          return data;
        }),
        findUnique: jest.fn(async () => approvals[0] || null),
      },
      approval: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
      $transaction: jest.fn(async (fn: any) => fn(prisma)),
    };

    const cryptoSvc: any = {
      decrypt: jest.fn(async (_enc: any, _aad: string) => {
        if (_enc === prisma.questionVersion.findUnique) return '{}';
        return JSON.stringify({
          stem: 'What is 1+1?',
          options: [
            { label: 'A', text: '2' },
            { label: 'B', text: '3' },
            { label: 'C', text: '4' },
            { label: 'D', text: '5' },
          ],
          correct: 'A',
          solution: 'Secret solution',
        });
      }),
      encrypt: jest.fn(async (s: string) => ({
        ciphertext: Buffer.from(s),
        nonce: Buffer.alloc(12),
        tag: Buffer.alloc(16),
        wrappedKey: Buffer.alloc(32),
        keyId: 'local-dev-key-001',
      })),
    };

    const audit: any = { log: jest.fn().mockResolvedValue(undefined) };
    const policies: any = {
      getActivePolicy: jest.fn().mockResolvedValue({
        id: 'pol-1',
        aiRunsSolve: 3,
        minKeyAgreement: 3,
        stabilityMin: 3,
        aiRunCount: 3,
        topicConfidenceMin: 0.8,
        difficultyGapTolerance: 30,
        duplicateMediumAction: 'REJECT',
      }),
    };
    const gateway: any = {
      solve: jest.fn(async (req: any) => {
        capturedGatewayPayloads.push(req);
        if (o.providerError) throw new Error(o.providerError);
        const ans = o.solveAnswers[solveCallIdx++ % o.solveAnswers.length];
        return {
          result: { answer: ans, estimatedDifficulty: 50, estimatedTimeSeconds: 120 },
          meta: { modelVersion: '2026-12-01', promptTemplateVersion: 'v1.0.0', paramsHash: 'abc' },
        };
      }),
      review: jest.fn(async (req: any) => {
        capturedGatewayPayloads.push(req);
        if (o.providerError) throw new Error(o.providerError);
        return {
          result: {
            flags: o.reviewFlags,
            bestFitTopic: o.bestFitTopic,
            topicConfidence: o.topicConfidence,
            estimatedDifficulty: 50,
            estimatedTimeSeconds: 120,
            summary: 'Clean question.',
          },
          meta: { modelVersion: '2026-12-01', promptTemplateVersion: 'v1.0.0', paramsHash: 'abc' },
        };
      }),
    };
    const governance: any = {
      isKillSwitchActive: jest.fn().mockResolvedValue(o.killSwitch),
      toRuntimeConfig: jest.fn().mockResolvedValue({
        providerType: 'MOCK',
        modelId: 'mock-deterministic-v1',
        modelVersion: '2026-12-01',
      }),
    };

    const svc = new AiIntakeService(
      prisma,
      cryptoSvc,
      audit,
      policies,
      gateway,
      governance,
      keyProvider,
    );

    return {
      svc,
      approvals,
      intakeRuns,
      capturedGatewayPayloads,
      getStatus: () => currentStatus,
      setStatus: (s: string) => {
        currentStatus = s;
      },
    };
  };

  it('approves unanimous agreement, never sends key/solution to gateway, is idempotent on retry, and verifies eligibility', async () => {
    const h = makeHarness();
    const res = await h.svc.processVersion('qv-1');
    expect(res.outcome).toBe('APPROVE');
    expect(h.getStatus()).toBe('APPROVED');
    expect(h.approvals.length).toBe(1);

    // Gateway payloads never contain answer key or solution
    for (const p of h.capturedGatewayPayloads) {
      const s = JSON.stringify(p);
      expect(s).not.toContain('Secret solution');
      expect(s).not.toContain('"correct"');
      expect(s).not.toContain('optionalAnswerKey');
    }

    // Retried job is skipped and creates no second approval
    const retryRes = await h.svc.processVersion('qv-1');
    expect(retryRes.outcome).toBe('SKIPPED');
    expect(h.approvals.length).toBe(1);

    // Eligibility passes
    expect(await h.svc.verifyVersionEligibility('qv-1')).toEqual({ eligible: true });

    // Tampering with stored agreementCount fails eligibility recomputation
    h.approvals[0].decisionInputs.agreementCount = 1;
    const tampered = await h.svc.verifyVersionEligibility('qv-1');
    expect(tampered.eligible).toBe(false);
    expect(tampered.reason).toBe('DECISION_RECOMPUTATION_FAILED');
  });

  it('rejects wrong key with KEY_MISMATCH and records aiChosenOption', async () => {
    const h = makeHarness({ solveAnswers: ['D', 'D', 'D'] });
    const res = await h.svc.processVersion('qv-1');
    expect(res.outcome).toBe('REJECT');
    expect(res.reasonCodes).toContain('KEY_MISMATCH');
    expect(h.getStatus()).toBe('REJECTED_BY_AI');
    expect(h.intakeRuns[0].aiChosenOption).toBe('D');
  });

  it('holds in AI_REVIEW on kill switch, provider unavailability, or invalid output', async () => {
    const hKill = makeHarness({ killSwitch: true });
    expect((await hKill.svc.processVersion('qv-1')).outcome).toBe('HOLD');
    expect(hKill.getStatus()).toBe('AI_REVIEW');

    const hErr = makeHarness({ providerError: 'INVALID_MODEL_OUTPUT' });
    expect((await hErr.svc.processVersion('qv-1')).outcome).toBe('HOLD');
    expect(hErr.getStatus()).toBe('AI_REVIEW');
  });

  it('rejects eligibility if status was manually set to APPROVED without an approval record', async () => {
    const h = makeHarness({ status: 'APPROVED' });
    const elig = await h.svc.verifyVersionEligibility('qv-1');
    expect(elig.eligible).toBe(false);
    expect(elig.reason).toBe('NO_VALID_APPROVAL_RECORD');
  });
});
