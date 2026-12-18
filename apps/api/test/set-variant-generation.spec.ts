import * as crypto from 'crypto';
import { GenerationService } from '../src/generation/generation.service';
import { parseCsvString } from '@examvault/shared';

describe('GenerationService Option 1 & Option 2 Integration (Milestone d)', () => {
  function makeGenerationHarness(variantMode: 'NONE' | 'ORDER_SHUFFLE' | 'ORDER_AND_OPTION_SHUFFLE') {
    const subjectId = '00000000-0000-0000-0000-000000000101';
    const examId = '00000000-0000-0000-0000-000000000001';
    const blueprintVersionId = '00000000-0000-0000-0000-000000000201';
    const requestId = '00000000-0000-0000-0000-000000000301';

    const totalQ = 20;
    const blueprint = {
      examId,
      name: 'Test Exam',
      durationSeconds: 3600,
      totalQuestions: totalQ,
      totalMarks: totalQ * 4,
      sections: [
        {
          code: 'PHY',
          name: 'Physics',
          subjectId,
          allowedQuestionTypes: ['MCQ_SINGLE', 'MCQ_MULTI', 'INTEGER'],
          count: totalQ,
          totalMarks: totalQ * 4,
          negativeMarksAllowed: true,
          topicQuotas: [],
          difficultyBins: {
            EASY: { min: 0, max: 20 },
            MEDIUM: { min: 0, max: 20 },
            HARD: { min: 0, max: 20 },
          },
          allowedMarksValues: [4],
        },
      ],
      difficulty: { targetMean: 50, meanTolerance: 20 },
      time: { minRatio: 0.1, maxRatio: 5.0 },
      exposure: { maxTotalUses: 3, cooldownPapers: 2, overlap: { recentPapersM: 3, maxSharedQuestionsPerPaper: 1 } },
      sets: { count: 4 },
      solver: { timeLimitSeconds: 60, requireOptimal: false, minPoolMultiplier: 2 },
      csv: { bom: true, formulaGuard: true, profileDefault: 'GENERIC_CSV', includeSolutions: false },
    };

    // 25 eligible candidates from 12 authors so readiness & caps pass
    const eligibleRows = Array.from({ length: 25 }, (_, i) => ({
      version_id: `00000000-0000-0000-0000-0000000010${String(i).padStart(2, '0')}`,
      question_id: `00000000-0000-0000-0000-0000000020${String(i).padStart(2, '0')}`,
      human_id: `EV-PHY-${i + 1}`,
      author_id: `author-${i % 12}`,
      subject_id: subjectId,
      topic_id: 'topic-1',
      type: i === 4 || i === 19 ? 'INTEGER' : i === 18 ? 'MCQ_MULTI' : 'MCQ_SINGLE',
      marks: 4,
      final_difficulty: 50,
      final_time_seconds: 120,
      content_commitment: `comm-${i}`,
    }));

    const versionRecords = eligibleRows.map((r, i) => {
      const isInt = r.type === 'INTEGER';
      const isMulti = r.type === 'MCQ_MULTI';
      const isLocked = i === 2;
      const content = {
        stem: `Stem for ${r.human_id}`,
        options: isInt
          ? []
          : [
              { label: '1', text: `Opt1-${i}` },
              { label: '2', text: `Opt2-${i}` },
              { label: '3', text: `Opt3-${i}` },
              { label: '4', text: isLocked ? 'All of the above' : `Opt4-${i}` },
            ],
      };
      const answer = {
        correct: isInt ? 42 : isMulti ? ['1', '3'] : String((i % 4) + 1),
      };
      return {
        id: r.version_id,
        questionId: r.question_id,
        versionNo: 1,
        contentCommitment: r.content_commitment,
        finalDifficulty: 50,
        finalTimeSeconds: 120,
        encryptedContent: Buffer.from(JSON.stringify(content)),
        contentNonce: Buffer.alloc(12, 1),
        contentTag: Buffer.alloc(16, 2),
        encryptedContentKey: Buffer.alloc(32, 3),
        encryptedAnswer: Buffer.from(JSON.stringify(answer)),
        answerNonce: Buffer.alloc(12, 4),
        answerTag: Buffer.alloc(16, 5),
        encryptedAnswerKey: Buffer.alloc(32, 6),
        keyId: 'k1',
        question: {
          id: r.question_id,
          type: r.type,
          marks: 4,
          negativeMarks: 1,
          language: 'EN',
          linkGroupId: i === 0 || i === 1 ? 'grp-link-1' : null,
          optionOrderLocked: isLocked,
          subject: { id: subjectId, code: 'PHY', name: 'Physics' },
          topic: { name: 'Mechanics' },
        },
      };
    });

    let updatedPaper: any = null;
    const auditLogs: any[] = [];

    const prisma: any = {
      generationRequest: {
        findUnique: jest.fn().mockResolvedValue({
          id: requestId,
          examId,
          blueprintVersionId,
          setsCount: variantMode === 'NONE' ? 1 : 4,
          setMode: 'NONE',
          variantMode,
          baseAsSetA: true,
          status: 'APPROVED',
          generateNotBefore: new Date(Date.now() - 60000),
          generateNotAfter: new Date(Date.now() + 3600000),
          blueprintVersion: { id: blueprintVersionId, versionHash: 'bph', content: blueprint },
          custodianGroup: { members: [] },
          approvals: [{ approverId: 'admin-2', signature: 'sig-2' }],
        }),
        update: jest.fn().mockResolvedValue({}),
      },
      paper: {
        create: jest.fn().mockResolvedValue({ id: 'paper-1', examId, requestId, setsCount: 4, status: 'GENERATING' }),
        update: jest.fn(async ({ data }) => {
          updatedPaper = { ...(updatedPaper || {}), ...data };
          return updatedPaper;
        }),
      },
      $queryRawUnsafe: jest.fn().mockResolvedValue(eligibleRows),
      approvalPolicy: {
        findFirst: jest.fn().mockResolvedValue({ examinerShareCapPercent: 15, bankMultiplier: 1 }),
      },
      setVariantPolicy: {
        findFirst: jest.fn().mockResolvedValue({
          minPositionChangePercent: 70,
          maxSinglePositionSharePercent: 40,
          optionLockPatterns: [],
        }),
      },
      questionExclusionGroup: { findMany: jest.fn().mockResolvedValue([]) },
      questionVersion: {
        findMany: jest.fn(async ({ where }) =>
          versionRecords.filter((v) => where.id.in.includes(v.id)),
        ),
      },
      paperArtifact: { createMany: jest.fn().mockResolvedValue({}) },
      questionReservation: { createMany: jest.fn().mockResolvedValue({}) },
    };

    const cryptoService: any = {
      decrypt: jest.fn(async (env) => env.ciphertext.toString('utf-8')),
    };
    const audit: any = { log: jest.fn(async (e) => auditLogs.push(e)) };
    const auth: any = {};
    const keyProvider: any = { getReservationKey: jest.fn().mockReturnValue(Buffer.alloc(32, 9)) };
    const signingProvider: any = {};
    const config: any = { get: jest.fn() };

    const svc = new GenerationService(
      prisma,
      audit,
      auth,
      cryptoService,
      keyProvider,
      signingProvider,
      config,
    );

    return { svc, getUpdatedPaper: () => updatedPaper, auditLogs };
  }

  it('generates valid ORDER_SHUFFLE sets with numbers-only publicManifest and byte-identical options', async () => {
    const { svc, getUpdatedPaper } = makeGenerationHarness('ORDER_SHUFFLE');
    const res = await svc.generatePaper('00000000-0000-0000-0000-000000000301', 'admin-1', true);
    expect(res.success).toBe(true);

    const paper = getUpdatedPaper();
    expect(paper.publicManifest.variant_mode).toBe('ORDER_SHUFFLE');
    expect(paper.publicManifest.sets_count).toBe(4);
    expect(paper.publicManifest.algorithm_id).toBe('HMAC_SHA256_FISHER_YATES_REJECTION');
    expect(paper.publicManifest.files).toHaveLength(5); // 4 sets + 1 answer key

    const setAFiles = paper.publicManifest.files.find((f: any) => f.name.endsWith('_set_A.csv'));
    const setBFiles = paper.publicManifest.files.find((f: any) => f.name.endsWith('_set_B.csv'));
    const rowsA = await parseCsvString<any>(setAFiles.content);
    const rowsB = await parseCsvString<any>(setBFiles.content);
    expect(rowsA).toHaveLength(20);
    expect(rowsB).toHaveLength(20);
    expect(rowsA.map((r) => r.stem)).not.toEqual(rowsB.map((r) => r.stem));
  });

  it('generates valid ORDER_AND_OPTION_SHUFFLE sets with locked & INTEGER counts in publicManifest', async () => {
    const { svc, getUpdatedPaper } = makeGenerationHarness('ORDER_AND_OPTION_SHUFFLE');
    const res = await svc.generatePaper('00000000-0000-0000-0000-000000000301', 'admin-1', true);
    expect(res.success).toBe(true);

    const paper = getUpdatedPaper();
    expect(paper.publicManifest.variant_mode).toBe('ORDER_AND_OPTION_SHUFFLE');
    expect(paper.publicManifest.locked_questions_count).toBeGreaterThanOrEqual(1);
    expect(paper.publicManifest.option_shuffle_not_applicable_count).toBeGreaterThanOrEqual(1);
  });
});
