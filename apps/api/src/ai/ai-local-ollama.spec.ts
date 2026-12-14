import { AiGovernanceService } from './ai-governance.service';
import { AiReviewService } from './ai-review.service';
import { AiGenerationService } from './ai-generation.service';

describe('Local Ollama AI Review & Generation', () => {
  const OLD_ENV = process.env;

  beforeEach(() => {
    process.env = {
      ...OLD_ENV,
      AI_LOCAL_ENABLED: 'true',
      AI_LOCAL_BASE_URL: 'http://localhost:11434',
      AI_LOCAL_MODEL_ID: 'qwen2.5:3b',
      AI_LOCAL_MODEL_VERSION: '2026-12-01',
      AI_LOCAL_TIMEOUT_MS: '120000',
      AI_ENV_PROVIDER_ENABLED: 'false',
    };
  });

  afterAll(() => {
    process.env = OLD_ENV;
  });

  it('resolveDefaultProviderId creates and selects LOCAL Ollama provider from env', async () => {
    const prisma: any = {
      aiProviderConfig: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({
          id: 'local-ollama-id',
          providerType: 'LOCAL',
          baseUrl: 'http://localhost:11434',
          modelId: 'qwen2.5:3b',
          modelVersion: '2026-12-01',
        }),
      },
    };
    const svc = new AiGovernanceService(
      prisma,
      { log: jest.fn() } as any,
      {} as any,
      {} as any,
      {} as any,
    );

    const id = await svc.resolveDefaultProviderId('admin-1');
    expect(id).toBe('local-env');
    const cfg = await svc.toRuntimeConfig(id);
    expect(cfg).toEqual(
      expect.objectContaining({
        providerType: 'LOCAL',
        baseUrl: 'http://localhost:11434',
        modelId: 'qwen2.5:3b',
      }),
    );
  });

  it('AiReviewService falls back to default LOCAL provider when policy.aiProviderId is null', async () => {
    const prisma: any = {
      questionVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'ver-1',
          questionId: 'q-1',
          versionNo: 1,
          keyId: 'k1',
          encryptedContent: Buffer.from('c'),
          contentNonce: Buffer.from('n'),
          contentTag: Buffer.from('t'),
          encryptedContentKey: Buffer.from('wk'),
          encryptedAnswer: Buffer.from('a'),
          answerNonce: Buffer.from('an'),
          answerTag: Buffer.from('at'),
          encryptedAnswerKey: Buffer.from('awk'),
          question: {
            id: 'q-1',
            type: 'MCQ_SINGLE',
            subjectId: 'sub-1',
            cognitiveLevel: 'APPLY',
            language: 'EN',
            isAiGenerated: false,
            subject: { id: 'sub-1', name: 'Physics', examId: 'exam-1' },
            topic: { name: 'Mechanics' },
          },
        }),
        update: jest.fn().mockResolvedValue({}),
      },
      aiReviewReport: {
        upsert: jest.fn().mockResolvedValue({
          id: 'rep-1',
          questionVersionId: 'ver-1',
          hasHighFlag: false,
          hasMediumFlag: false,
          keyMismatch: false,
          unstableAnswers: false,
          spreadExceeded: false,
          status: 'COMPLETED',
        }),
      },
    };

    const cryptoSvc: any = {
      decrypt: jest
        .fn()
        .mockResolvedValueOnce(
          JSON.stringify({
            stem: 'What is 2+2?',
            options: [
              { label: 'A', text: '4' },
              { label: 'B', text: '5' },
            ],
          }),
        )
        .mockResolvedValueOnce(JSON.stringify({ type: 'MCQ_SINGLE', correct: 'A' })),
      encrypt: jest.fn().mockResolvedValue({
        ciphertext: Buffer.from('enc'),
        nonce: Buffer.from('n'),
        tag: Buffer.from('t'),
        wrappedKey: Buffer.from('wk'),
        keyId: 'k1',
      }),
    };

    const gateway: any = {
      solve: jest.fn().mockResolvedValue({
        result: {
          answer: 'A',
          confidence: 0.95,
          estimatedDifficulty: 30,
          estimatedTimeSeconds: 45,
          reasoningSummary: 'Correct',
        },
        meta: { promptTemplateVersion: 'v1.0.0', paramsHash: 'h', usage: {} },
      }),
      review: jest.fn().mockResolvedValue({
        result: {
          flags: [],
          topicFitScore: 0.9,
          clarityScore: 0.9,
          languageScore: 0.9,
          estimatedDifficulty: 30,
          estimatedTimeSeconds: 45,
          summary: 'Clean question',
        },
        meta: { promptTemplateVersion: 'v1.0.0', paramsHash: 'h', usage: {} },
      }),
    };

    const governance: any = {
      isKillSwitchActive: jest.fn().mockResolvedValue(false),
      resolveDefaultProviderId: jest.fn().mockResolvedValue('local-ollama-id'),
      toRuntimeConfig: jest.fn().mockResolvedValue({
        providerType: 'LOCAL',
        baseUrl: 'http://localhost:11434',
        modelId: 'qwen2.5:3b',
        modelVersion: '2026-12-01',
        timeoutMs: 120000,
      }),
      recordExposure: jest.fn().mockResolvedValue({}),
    };

    const policies: any = {
      getActivePolicy: jest.fn().mockResolvedValue({
        id: 'pol-1',
        aiProviderId: null,
        aiRunCount: 1,
        sendAnswerKeyToProvider: false,
      }),
    };

    const svc = new AiReviewService(
      prisma,
      cryptoSvc,
      { log: jest.fn() } as any,
      policies,
      gateway,
      governance,
    );

    const saved = await svc.runAiReview('ver-1');
    expect(governance.resolveDefaultProviderId).toHaveBeenCalled();
    expect(gateway.solve).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: expect.objectContaining({
          providerType: 'LOCAL',
          baseUrl: 'http://localhost:11434',
          modelId: 'qwen2.5:3b',
        }),
      }),
    );
    expect(saved.status).toBe('COMPLETED');
  });

  it('AiGenerationService generates related questions anchored to a specific submitted question', async () => {
    const prisma: any = {
      subject: {
        findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'sub-1', name: 'Physics', code: 'PHY', nextSeq: 10 }),
        update: jest.fn().mockResolvedValue({ nextSeq: 11 }),
      },
      topic: { findUnique: jest.fn().mockResolvedValue(null) },
      question: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'src-q-1',
          type: 'MCQ_SINGLE',
          topicId: 'top-1',
          topic: { name: 'Mechanics' },
          versions: [
            {
              versionNo: 1,
              keyId: 'k1',
              encryptedContent: Buffer.from('c'),
              contentNonce: Buffer.from('n'),
              contentTag: Buffer.from('t'),
              encryptedContentKey: Buffer.from('wk'),
            },
          ],
        }),
        create: jest.fn().mockResolvedValue({ id: 'new-q-1' }),
      },
      questionVersion: {
        create: jest.fn().mockResolvedValue({ id: 'new-qv-1' }),
        update: jest.fn().mockResolvedValue({}),
      },
      questionExclusionGroup: { create: jest.fn().mockResolvedValue({}) },
      aiGenerationBatch: {
        create: jest.fn().mockResolvedValue({ id: 'batch-1' }),
        update: jest.fn().mockImplementation(({ data }) => Promise.resolve({ id: 'batch-1', ...data })),
      },
      originalityReport: { create: jest.fn().mockResolvedValue({}) },
    };

    const cryptoSvc: any = {
      decrypt: jest.fn().mockResolvedValue(
        JSON.stringify({
          stem: 'A ball of mass 2 kg moves at 3 m/s. Find kinetic energy.',
          options: [
            { label: 'A', text: '9 J' },
            { label: 'B', text: '6 J' },
          ],
        }),
      ),
      encrypt: jest.fn().mockResolvedValue({
        ciphertext: Buffer.from('e'),
        nonce: Buffer.from('n'),
        tag: Buffer.from('t'),
        wrappedKey: Buffer.from('wk'),
        keyId: 'k1',
      }),
    };

    const gateway: any = {
      generate: jest.fn().mockResolvedValue({
        result: {
          questions: [
            {
              type: 'MCQ_SINGLE',
              stem: 'A car of mass 4 kg moves at 5 m/s. Find its kinetic energy.',
              options: [
                { label: 'A', text: '50 J' },
                { label: 'B', text: '20 J' },
                { label: 'C', text: '100 J' },
                { label: 'D', text: '25 J' },
              ],
              correctAnswer: 'A',
              solution: 'KE = 1/2 * 4 * 25 = 50 J',
              estimatedDifficulty: 45,
              estimatedTimeSeconds: 60,
            },
          ],
        },
      }),
    };

    const governance: any = {
      isKillSwitchActive: jest.fn().mockResolvedValue(false),
      ensureSystemIdentities: jest.fn().mockResolvedValue({ aiService: { id: 'ai-svc' } }),
      resolveDefaultProviderId: jest.fn().mockResolvedValue('local-ollama-id'),
      toRuntimeConfig: jest.fn().mockResolvedValue({
        providerType: 'LOCAL',
        baseUrl: 'http://localhost:11434',
        modelId: 'qwen2.5:3b',
        modelVersion: '2026-12-01',
      }),
    };

    const svc = new AiGenerationService(
      prisma,
      cryptoSvc,
      { log: jest.fn() } as any,
      { getActivePolicy: jest.fn().mockResolvedValue({ id: 'pol-1', version: 1 }) } as any,
      {
        checkHealth: jest.fn().mockResolvedValue({ available: true }),
        screenQuestion: jest.fn().mockResolvedValue({}),
      } as any,
      gateway,
      governance,
    );

    const prevFlag = process.env.AI_GENERATION_BATCH_ENABLED;
    process.env.AI_GENERATION_BATCH_ENABLED = 'true';
    let batch: any;
    try {
      batch = await svc.createAndRunBatch(
        {
          examId: 'exam-1',
          subjectId: 'sub-1',
          sourceQuestionId: 'src-q-1',
          questionType: 'MCQ_SINGLE',
          targetDifficulty: 50,
          cognitiveLevel: 'APPLY',
          language: 'EN',
          count: 1,
        },
        'admin-1',
      );
      expect(batch).toBeDefined();
    } finally {
      if (prevFlag === undefined) delete process.env.AI_GENERATION_BATCH_ENABLED;
      else process.env.AI_GENERATION_BATCH_ENABLED = prevFlag;
    }

    expect(gateway.generate).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: expect.objectContaining({ providerType: 'LOCAL', modelId: 'qwen2.5:3b' }),
        spec: expect.objectContaining({
          topicName: 'Mechanics',
          seedConcept: expect.stringContaining('kinetic energy'),
        }),
      }),
    );
    expect(prisma.questionExclusionGroup.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        groupId: 'AI-SRC-src-q-1',
        source: 'AI_SIMILAR_TO_SUBMITTED',
      }),
    });
    expect(batch.status).toBe('COMPLETED');
    expect(batch.generatedCount).toBe(1);
  });
});
