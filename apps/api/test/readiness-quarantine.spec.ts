import { ForbiddenException } from '@nestjs/common';
import { ExaminersService } from '../src/examiners/examiners.service';
import { validatePaper } from '@examvault/shared';

describe('Examiner Quarantine & Validator Author Caps (Milestones j & k)', () => {
  it('enforces two-admin quarantine, counts SEALED papers, and supports reversal', async () => {
    const profile = { userId: 'ex-1', quarantined: false, quarantinedAt: null, quarantinedReason: null };
    const records = new Map<string, any>();

    const prisma: any = {
      examinerProfile: {
        findUnique: jest.fn().mockResolvedValue(profile),
        update: jest.fn(async ({ data }: any) => {
          Object.assign(profile, data);
          return profile;
        }),
      },
      paper: {
        count: jest.fn().mockResolvedValue(3),
      },
      quarantineRecord: {
        create: jest.fn(async ({ data }: any) => {
          const r = { id: `qrec-${records.size + 1}`, ...data };
          records.set(r.id, r);
          return r;
        }),
        findUnique: jest.fn(async ({ where }: any) => records.get(where.id) || null),
        update: jest.fn(async ({ where, data }: any) => {
          const r = records.get(where.id);
          Object.assign(r, data);
          return r;
        }),
      },
      $transaction: jest.fn(async (fn: any) => fn(prisma)),
    };

    const audit: any = { log: jest.fn().mockResolvedValue(undefined) };
    const svc = new ExaminersService(
      prisma,
      audit,
      {} as any,
      {} as any,
      { get: jest.fn((_k: string, d?: any) => d) } as any,
    );

    const prop = await svc.proposeQuarantine('ex-1', 'QUARANTINE', 'Suspected leak', 'admin-1');
    expect(prop.sealedPaperCount).toBe(3);

    // Same admin cannot approve
    await expect(svc.approveQuarantine(prop.id, 'APPROVE', 'admin-1')).rejects.toThrow(
      ForbiddenException,
    );

    // Second admin approves -> quarantined = true
    await svc.approveQuarantine(prop.id, 'APPROVE', 'admin-2');
    expect(profile.quarantined).toBe(true);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'QUARANTINE_APPLIED' }),
    );

    // Reverse quarantine
    const unprop = await svc.proposeQuarantine('ex-1', 'UNQUARANTINE', 'Cleared', 'admin-2');
    await svc.approveQuarantine(unprop.id, 'APPROVE', 'admin-1');
    expect(profile.quarantined).toBe(false);
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'QUARANTINE_REVERSED' }),
    );
  });

  it('validatePaper catches injected section-level and paper-level author-cap violations', () => {
    const bp: any = {
      examId: '00000000-0000-0000-0000-000000000001',
      name: 'Cap Test',
      durationSeconds: 600,
      totalQuestions: 10,
      totalMarks: 40,
      examiner_caps: { section_percent: 10, paper_percent: 10 }, // limitSection=1, limitPaper=1
      sections: [
        {
          code: 'PHY',
          name: 'Physics',
          subjectId: 'sub-1',
          allowedQuestionTypes: ['MCQ_SINGLE'],
          count: 10,
          totalMarks: 40,
          topicQuotas: [],
          difficultyBins: { EASY: { min: 0, max: 10 }, MEDIUM: { min: 0, max: 10 }, HARD: { min: 0, max: 10 } },
          allowedMarksValues: [4],
        },
      ],
      difficulty: { targetMean: 50, meanTolerance: 50 },
      time: { minRatio: 0.1, maxRatio: 2.0 },
      exposure: { maxTotalUses: 5, cooldownPapers: 0, overlap: { recentPapersM: 1, maxSharedQuestionsPerPaper: 10 } },
    };

    const pool = Array.from({ length: 10 }, (_, i) => ({
      version_id: `v-${i}`,
      question_id: `q-${i}`,
      subject_id: 'sub-1',
      type: 'MCQ_SINGLE' as const,
      marks: 4,
      final_difficulty: 50,
      final_time_seconds: 60,
      author_handle: i < 3 ? 'handle-same' : `handle-${i}`, // 3 from same author > limit 1
    }));

    const res = validatePaper(bp, pool.map((p) => p.version_id), pool);
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.includes('author cap exceeded'))).toBe(true);
  });
});
