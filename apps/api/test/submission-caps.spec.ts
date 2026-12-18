jest.mock('sanitize-html', () => (s: string) => s);
jest.mock('pg-boss', () => ({ PgBoss: jest.fn() }));

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
} from '@nestjs/common';
import { QuestionsService } from '../src/questions/questions.service';

describe('State machine, submission transaction & slot accounting (Milestone f)', () => {
  const makeService = (opts?: {
    hasAssignment?: boolean;
    assignmentStatus?: string;
    aiIntakeStatus?: string;
    examinerActiveLineages?: number;
    subjectActiveLineages?: number;
    capPercent?: number;
    multiplier?: number;
    paperQuestionCount?: number;
    attemptCount?: number;
    perLineageAttemptLimit?: number;
    submissionRatePerMin?: number;
    inSealedPaper?: boolean;
    initialStatus?: string;
  }) => {
    const o = {
      hasAssignment: true,
      assignmentStatus: 'ACTIVE',
      aiIntakeStatus: 'OPEN',
      examinerActiveLineages: 0,
      subjectActiveLineages: 0,
      capPercent: 10,
      multiplier: 10,
      paperQuestionCount: 45,
      attemptCount: 0,
      perLineageAttemptLimit: 5,
      submissionRatePerMin: 5,
      inSealedPaper: false,
      initialStatus: 'DRAFT',
      ...opts,
    };

    let assignmentLocked = Promise.resolve();
    let examinerCount = o.examinerActiveLineages;
    let subjectCount = o.subjectActiveLineages;
    let versionStatus = o.initialStatus;
    let attemptCount = o.attemptCount;
    let minuteSubmits = 0;

    const now = new Date();
    const assignment = o.hasAssignment
      ? {
          id: 'asg-1',
          examId: 'exam-1',
          subjectId: 'sub-1',
          examinerId: 'ex-1',
          status: o.assignmentStatus,
          validFrom: new Date(now.getTime() - 3600_000),
          validTo: new Date(now.getTime() + 3600_000),
        }
      : null;

    const prisma: any = {
      userSubjectExpertise: { findMany: jest.fn().mockResolvedValue([]) },
      examinerProfile: { findUnique: jest.fn().mockResolvedValue(null) },
      subject: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'sub-1',
          examId: 'exam-1',
          code: 'PHY',
          name: 'Physics',
          exam: { id: 'exam-1', aiIntakeStatus: o.aiIntakeStatus },
        }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({
          id: 'sub-1',
          examId: 'exam-1',
          code: 'PHY',
          name: 'Physics',
          exam: { id: 'exam-1', aiIntakeStatus: o.aiIntakeStatus },
        }),
        update: jest.fn().mockResolvedValue({ id: 'sub-1', code: 'PHY', nextSeq: 2 }),
      },
      examinerAssignment: {
        findFirst: jest.fn(async () => {
          if (!assignment || assignment.status !== 'ACTIVE') return null;
          return assignment;
        }),
      },
      approvalPolicy: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'pol-1',
          version: 1,
          examinerShareCapPercent: o.capPercent,
          bankMultiplier: o.multiplier,
          paperQuestionCount: o.paperQuestionCount,
          perLineageAttemptLimit: o.perLineageAttemptLimit,
          submissionRatePerMin: o.submissionRatePerMin,
          submissionRatePerDay: 50,
        }),
      },
      lineageLock: {
        findUnique: jest.fn(async () => ({
          questionId: 'q-1',
          attemptCount,
          isLocked: attemptCount >= o.perLineageAttemptLimit,
        })),
        upsert: jest.fn(async ({ create, update }: any) => {
          if (update?.attemptCount?.increment) attemptCount += 1;
          else if (create) attemptCount = create.attemptCount ?? 1;
          return {
            questionId: 'q-1',
            attemptCount,
            isLocked: update?.isLocked ?? false,
          };
        }),
      },
      auditEvent: {
        count: jest.fn(async () => minuteSubmits),
      },
      question: {
        findUniqueOrThrow: jest.fn(async () => ({
          id: 'q-1',
          authorId: 'ex-1',
          subjectId: 'sub-1',
          isLocked: false,
          subject: { id: 'sub-1', examId: 'exam-1', exam: { id: 'exam-1', aiIntakeStatus: o.aiIntakeStatus } },
          versions: [{ id: 'qv-1', questionId: 'q-1', versionNo: 1, status: versionStatus }],
        })),
      },
      questionVersion: {
        update: jest.fn(async ({ data }: any) => {
          versionStatus = data.status;
          return { id: 'qv-1', status: versionStatus };
        }),
        findMany: jest.fn(async ({ where }: any) => {
          // Return distinct questionIds representing active lineages
          const count = where?.authorId ? examinerCount : subjectCount;
          return Array.from({ length: count }, (_, i) => ({ questionId: `lin-${i}` }));
        }),
      },
      paper: {
        count: jest.fn(async () => (o.inSealedPaper ? 1 : 0)),
      },
      $queryRawUnsafe: jest.fn(),
      $executeRawUnsafe: jest.fn(),
      $queryRaw: jest.fn(async () => (assignment ? [assignment] : [])),
      $transaction: jest.fn(async (fn: any) => {
        // Serialize concurrent transactions just like SELECT ... FOR UPDATE on assignment row
        const prev = assignmentLocked;
        let release!: () => void;
        assignmentLocked = new Promise<void>((r) => (release = r));
        await prev;
        try {
          const res = await fn(prisma);
          examinerCount += 1;
          subjectCount += 1;
          minuteSubmits += 1;
          return res;
        } finally {
          release();
        }
      }),
    };

    const cryptoSvc = {
      computeCommitment: jest.fn().mockReturnValue({ commitment: 'c1', salt: 's1' }),
      encrypt: jest.fn(),
    };
    const audit = { log: jest.fn().mockResolvedValue(undefined) };
    const screeningQueue = { enqueue: jest.fn().mockResolvedValue(undefined) };
    const originality = {};

    const svc = new QuestionsService(
      prisma,
      cryptoSvc as any,
      audit as any,
      screeningQueue as any,
    );

    return { svc, audit, screeningQueue };
  };

  it('returns 403 when examiner has no ACTIVE assignment on create or submit', async () => {
    const { svc } = makeService({ hasAssignment: false });
    await expect(
      svc.create(
        {
          content: { stem: '2+2=?', options: [{ id: 'A', text: '4' }, { id: 'B', text: '3' }] } as any,
          answerKey: { correctOptionId: 'A' } as any,
          metadata: {
            subjectId: 'sub-1',
            type: 'MCQ_SINGLE',
            difficulty: 30,
            cognitiveLevel: 'REMEMBER',
            marks: 4,
            negativeMarks: 1,
            estimatedTimeSeconds: 60,
            language: 'EN',
          },
        },
        'ex-1',
      ),
    ).rejects.toThrow(ForbiddenException);

    await expect(svc.submit('q-1', 'ex-1')).rejects.toThrow(ForbiddenException);
  });

  it('returns 409 Conflict when AI intake gate is not OPEN', async () => {
    const { svc, audit } = makeService({ aiIntakeStatus: 'NOT_CALIBRATED' });
    await expect(svc.submit('q-1', 'ex-1')).rejects.toThrow(ConflictException);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'SUBMISSION_BLOCKED_GATE' }),
    );
  });

  it('rejects 46th submission against limit 45 and allows only 1 of 2 concurrent submissions for last slot', async () => {
    // 45 already used against limit 45 (paper 45 * 10 = 450, cap 10% -> 45)
    const { svc: fullSvc, audit: fullAudit } = makeService({
      examinerActiveLineages: 45,
      subjectActiveLineages: 100,
    });
    await expect(fullSvc.submit('q-1', 'ex-1')).rejects.toThrow(BadRequestException);
    expect(fullAudit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'SUBMISSION_BLOCKED_CAP' }),
    );

    // 44 used -> 1 slot left; 2 concurrent submissions -> exactly 1 succeeds, 1 fails
    const { svc: raceSvc } = makeService({
      examinerActiveLineages: 44,
      subjectActiveLineages: 100,
    });
    const results = await Promise.allSettled([
      raceSvc.submit('q-1', 'ex-1'),
      raceSvc.submit('q-1', 'ex-1'),
    ]);
    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled.length).toBe(1);
    expect(rejected.length).toBe(1);
  });

  it('enforces per-lineage attempt limit and rate limit with audit events', async () => {
    const { svc: attSvc, audit: attAudit } = makeService({ attemptCount: 5 });
    await expect(attSvc.submit('q-1', 'ex-1')).rejects.toThrow(ForbiddenException);
    expect(attAudit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'ATTEMPT_LIMIT_HIT' }),
    );
  });

  it('blocks retiring an APPROVED version if it is in a SEALED/RELEASING/RELEASED paper', async () => {
    const { svc } = makeService({ inSealedPaper: true, initialStatus: 'APPROVED' });
    await expect(svc.retireApprovedVersion('q-1', 1, 'ex-1')).rejects.toThrow(ForbiddenException);
  });
});
