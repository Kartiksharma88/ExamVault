import { VariantPipelineService } from '../src/generation/variant-pipeline.service';

describe('AI_VARIANTS Pipeline, Work Area, & Equivalence (Milestones h, i, j)', () => {
  function makePipelineHarness(opts?: {
    mockMode?: string;
    killSwitch?: boolean;
    variantFailureAction?: 'FAIL_GENERATION' | 'FALLBACK_TO_BASE';
    maxFallbackPercent?: number;
    preExistingAccepted?: boolean;
    setMeanDifficultyTolerance?: number;
  }) {
    const o = {
      mockMode: 'GOOD',
      killSwitch: false,
      variantFailureAction: 'FAIL_GENERATION' as const,
      maxFallbackPercent: 0,
      preExistingAccepted: false,
      setMeanDifficultyTolerance: 3,
      ...opts,
    };

    const workItems: any[] = [];
    if (o.preExistingAccepted) {
      workItems.push({
        id: 'wi-existing',
        requestId: 'req-1',
        paperId: 'paper-1',
        setCode: 'B',
        position: 1,
        baseVersionId: 'ver-1',
        status: 'ACCEPTED',
        attemptsUsed: 1,
        encryptedPayload: Buffer.from(
          JSON.stringify({
            stem: 'What is 12 + 7?',
            options: [
              { label: '1', text: '19' },
              { label: '2', text: '15' },
              { label: '3', text: '22' },
              { label: '4', text: '25' },
            ],
            correctKey: '1',
            strategy: 'VALUE_CHANGE',
            changeSummary: 'Resumed variant',
          }),
        ),
        nonce: Buffer.alloc(12, 1),
        tag: Buffer.alloc(16, 2),
        wrappedKey: Buffer.alloc(32, 3),
        keyId: 'wk-1',
        decision: 'ACCEPT',
        variantHash: 'vh-existing',
        strategy: 'VALUE_CHANGE',
        isFallback: false,
        equivalenceResults: [{ status: 'OK', difficultyBase: 50, difficultyVariant: 51, timeBase: 60, timeVariant: 60 }],
      });
    }

    const auditLogs: any[] = [];
    const solvePayloads: any[] = [];
    const equivPayloads: any[] = [];
    let generateCalls = 0;

    const prisma: any = {
      variantWorkItem: {
        findUnique: jest.fn(async ({ where }) =>
          workItems.find(
            (w) =>
              w.requestId === where.requestId_setCode_position.requestId &&
              w.setCode === where.requestId_setCode_position.setCode &&
              w.position === where.requestId_setCode_position.position,
          ) || null,
        ),
        upsert: jest.fn(async ({ where, create, update }) => {
          const idx = workItems.findIndex(
            (w) =>
              w.requestId === where.requestId_setCode_position.requestId &&
              w.setCode === where.requestId_setCode_position.setCode &&
              w.position === where.requestId_setCode_position.position,
          );
          if (idx >= 0) {
            workItems[idx] = { ...workItems[idx], ...update };
            return workItems[idx];
          }
          const rec = { id: `wi-${workItems.length + 1}`, ...create };
          workItems.push(rec);
          return rec;
        }),
        deleteMany: jest.fn(async ({ where }) => {
          const before = workItems.length;
          for (let i = workItems.length - 1; i >= 0; i--) {
            if (workItems[i].paperId === where.paperId) workItems.splice(i, 1);
          }
          return { count: before - workItems.length };
        }),
      },
      paper: { update: jest.fn().mockResolvedValue({}) },
    };

    const cryptoService: any = {
      encrypt: jest.fn(async (plaintext: string) => ({
        ciphertext: Buffer.from(plaintext, 'utf-8'),
        nonce: Buffer.alloc(12, 1),
        tag: Buffer.alloc(16, 2),
        wrappedKey: Buffer.alloc(32, 3),
        keyId: 'wk-1',
      })),
      decrypt: jest.fn(async (env: any) => env.ciphertext.toString('utf-8')),
    };

    const audit: any = { log: jest.fn(async (e) => auditLogs.push(e)) };

    const aiGateway: any = {
      generateVariant: jest.fn(async (payload) => {
        generateCalls++;
        if (o.mockMode === 'UNAVAILABLE') {
          const err: any = new Error('PROVIDER_UNAVAILABLE');
          err.code = 'PROVIDER_UNAVAILABLE';
          throw err;
        }
        if (o.mockMode === 'INVALID_JSON') {
          const err: any = new Error('INVALID_MODEL_OUTPUT');
          err.code = 'INVALID_MODEL_OUTPUT';
          throw err;
        }
        if (o.mockMode === 'WRONG_KEY') {
          return {
            result: {
              stem: 'What is 12 + 7?',
              options: [
                { label: '1', text: '19' },
                { label: '2', text: '15' },
                { label: '3', text: '22' },
                { label: '4', text: '25' },
              ],
              correctAnswer: '2', // wrong!
              solution: '12+7=19',
              strategy: 'VALUE_CHANGE',
              changeSummary: 'Changed numbers',
            },
          };
        }
        if (o.mockMode === 'DUPLICATE_OPTIONS') {
          return {
            result: {
              stem: 'What is 12 + 7?',
              options: [
                { label: '1', text: '19' },
                { label: '2', text: '19' },
                { label: '3', text: '22' },
                { label: '4', text: '25' },
              ],
              correctAnswer: '1',
              solution: '12+7=19',
              strategy: 'VALUE_CHANGE',
              changeSummary: 'Changed numbers',
            },
          };
        }
        return {
          result: {
            stem: `What is ${12 + payload.seed} + 7?`,
            options: [
              { label: '1', text: String(19 + payload.seed) },
              { label: '2', text: '15' },
              { label: '3', text: '22' },
              { label: '4', text: '25' },
            ],
            correctAnswer: '1',
            solution: 'Arithmetic sum',
            strategy: 'VALUE_CHANGE',
            changeSummary: 'Shifted values',
          },
        };
      }),
      solve: jest.fn(async (payload) => {
        solvePayloads.push(payload);
        // Oracle solve by matching sum in stem against shuffled options
        const m = payload.question.stem.match(/(\d+)\s*\+\s*(\d+)/);
        const sum = m ? Number(m[1]) + Number(m[2]) : 19;
        const matchOpt = payload.question.options.find((opt: any) => Number(opt.text) === sum);
        return { result: { answer: matchOpt ? matchOpt.label : '1' } };
      }),
      equivalenceReview: jest.fn(async (payload) => {
        equivPayloads.push(payload);
        return {
          result: {
            sameConcept: o.mockMode !== 'CONCEPT_DRIFT',
            sameQuestionType: true,
            difficultyBase: 50,
            difficultyVariant: o.mockMode === 'HARDER' ? 75 : 52,
            timeBase: 60,
            timeVariant: 62,
            flags:
              o.mockMode === 'AMBIGUOUS'
                ? ['AMBIGUOUS']
                : o.mockMode === 'CONCEPT_DRIFT'
                  ? ['CHANGED_CONCEPT']
                  : [],
          },
        };
      }),
    };

    const aiGovernance: any = {
      isKillSwitchActive: jest.fn().mockResolvedValue(o.killSwitch),
      toRuntimeConfig: jest.fn().mockResolvedValue({
        providerType: 'MOCK',
        modelId: 'mock-oracle-v1',
        modelVersion: 'mock-digest-v1',
        timeoutMs: 10000,
        maxTokens: 1500,
        temperature: 0,
      }),
    };

    const originality: any = {
      comparePair: jest.fn(async () => ({
        rawSimilarity: o.mockMode === 'CONCEPT_DRIFT' ? 0.25 : 0.88,
        maskedSimilarity: o.mockMode === 'CONCEPT_DRIFT' ? 0.3 : 0.96,
      })),
    };

    const svc = new VariantPipelineService(
      prisma,
      cryptoService,
      audit,
      aiGateway,
      aiGovernance,
      originality,
    );

    const baseQuestions = [
      {
        versionId: 'ver-1',
        questionId: 'q-1',
        setItemId: 'itemA-1',
        sectionCode: 'MATH',
        position: 1,
        type: 'MCQ_SINGLE' as const,
        marks: 4,
        negativeMarks: 1,
        language: 'EN',
        difficulty: 50,
        timeSeconds: 60,
        stem: 'What is 10 + 5?',
        options: [
          { label: '1', text: '15' },
          { label: '2', text: '12' },
          { label: '3', text: '18' },
          { label: '4', text: '20' },
        ],
        correctKey: '1',
        solution: '10+5=15',
      },
    ];

    const policy = {
      verifySolves: 3,
      verifyMinAgreement: 3,
      equivalenceRuns: 2,
      variantDifficultyTolerance: 10,
      variantTimeTolerancePercent: 20,
      minStructuralSimilarity: 0.8,
      maxRawSimilarity: 0.97,
      variantMaxAttempts: 3,
      variantFailureAction: o.variantFailureAction,
      maxFallbackPercent: o.maxFallbackPercent,
      setMeanDifficultyTolerance: o.setMeanDifficultyTolerance,
      setTimeTolerancePercent: 5,
      allowedStrategies: ['VALUE_CHANGE', 'OPTION_CHANGE', 'CONTEXT_CHANGE', 'COMBINED'] as any,
      duplicateMediumAction: 'REJECT' as const,
    };

    return {
      svc,
      baseQuestions,
      policy,
      workItems,
      auditLogs,
      solvePayloads,
      equivPayloads,
      getGenerateCalls: () => generateCalls,
    };
  }

  it('generates and verifies good variants without sending keys in solve or equivalence payloads, then crypto-erases work area', async () => {
    const h = makePipelineHarness();
    const res = await h.svc.runForPaper({
      requestId: 'req-1',
      paperId: 'paper-1',
      examId: 'exam-1',
      adminId: 'admin-1',
      setCodes: ['A', 'B'],
      baseAsSetA: true,
      seedHex: 'a'.repeat(64),
      baseQuestions: h.baseQuestions,
      policy: h.policy,
    });

    expect(res.status).toBe('COMPLETED');
    expect(res.variantsGenerated).toBe(1);
    expect(res.fallbacksUsed).toBe(0);
    // Verify no key was ever sent in solve or equivalence calls
    for (const sp of h.solvePayloads) {
      expect(sp.question.correctAnswer).toBeUndefined();
    }
    for (const ep of h.equivPayloads) {
      expect(ep.base.correctAnswer).toBeUndefined();
      expect(ep.variant.correctAnswer).toBeUndefined();
    }
    // Work area encrypted item exists before destroy
    expect(h.workItems).toHaveLength(1);
    await h.svc.destroyWorkArea('paper-1', 'req-1', 'admin-1');
    expect(h.workItems).toHaveLength(0);
    expect(h.auditLogs.some((l) => l.action === 'WORK_AREA_DESTROYED')).toBe(true);
  });

  it('rejects WRONG_KEY, DUPLICATE_OPTIONS, CONCEPT_DRIFT, and AMBIGUOUS and fails generation when fallback disabled', async () => {
    for (const mode of ['WRONG_KEY', 'DUPLICATE_OPTIONS', 'CONCEPT_DRIFT', 'AMBIGUOUS']) {
      const h = makePipelineHarness({ mockMode: mode });
      const res = await h.svc.runForPaper({
        requestId: 'req-1',
        paperId: 'paper-1',
        examId: 'exam-1',
        adminId: 'admin-1',
        setCodes: ['A', 'B'],
        baseAsSetA: true,
        seedHex: 'a'.repeat(64),
        baseQuestions: h.baseQuestions,
        policy: h.policy,
      });
      expect(res.status).toBe('FAILED');
      expect(h.getGenerateCalls()).toBe(3); // variantMaxAttempts = 3
    }
  });

  it('holds on AI unavailable, kill switch, or invalid JSON after retry', async () => {
    for (const opts of [{ mockMode: 'UNAVAILABLE' }, { killSwitch: true }, { mockMode: 'INVALID_JSON' }]) {
      const h = makePipelineHarness(opts);
      const res = await h.svc.runForPaper({
        requestId: 'req-1',
        paperId: 'paper-1',
        examId: 'exam-1',
        adminId: 'admin-1',
        setCodes: ['A', 'B'],
        baseAsSetA: true,
        seedHex: 'a'.repeat(64),
        baseQuestions: h.baseQuestions,
        policy: h.policy,
      });
      expect(res.status).toBe('HOLD');
      expect(h.auditLogs.some((l) => l.action === 'VARIANT_GENERATION_HELD')).toBe(true);
    }
  });

  it('resumes from existing ACCEPTED work item without regenerating', async () => {
    const h = makePipelineHarness({ preExistingAccepted: true });
    const res = await h.svc.runForPaper({
      requestId: 'req-1',
      paperId: 'paper-1',
      examId: 'exam-1',
      adminId: 'admin-1',
      setCodes: ['A', 'B'],
      baseAsSetA: true,
      seedHex: 'a'.repeat(64),
      baseQuestions: h.baseQuestions,
      policy: h.policy,
    });
    expect(res.status).toBe('COMPLETED');
    expect(h.getGenerateCalls()).toBe(0);
  });

  it('uses FALLBACK_TO_BASE when allowed and within maxFallbackPercent', async () => {
    const h = makePipelineHarness({
      mockMode: 'WRONG_KEY',
      variantFailureAction: 'FALLBACK_TO_BASE',
      maxFallbackPercent: 100,
    });
    const res = await h.svc.runForPaper({
      requestId: 'req-1',
      paperId: 'paper-1',
      examId: 'exam-1',
      adminId: 'admin-1',
      setCodes: ['A', 'B'],
      baseAsSetA: true,
      seedHex: 'a'.repeat(64),
      baseQuestions: h.baseQuestions,
      policy: h.policy,
    });
    expect(res.status).toBe('COMPLETED');
    expect(res.fallbacksUsed).toBe(1);
    expect(h.auditLogs.some((l) => l.action === 'VARIANT_FALLBACK_USED')).toBe(true);
  });
});
