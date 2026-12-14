import {
  ALL_QUESTION_STATUSES,
  BankOverviewBucket,
  classifyQuestionState,
} from '../bank-buckets';

describe('Bank overview bucket classification (exhaustive & exclusive)', () => {
  it('maps every status in ALL_QUESTION_STATUSES to a valid bucket or EXCLUDED', () => {
    const validBuckets = new Set(Object.values(BankOverviewBucket));
    for (const status of ALL_QUESTION_STATUSES) {
      const b = classifyQuestionState({ status, isEligible: status === 'APPROVED' });
      expect(validBuckets.has(b)).toBe(true);
    }
  });

  it('classifies the 4 admin dashboard buckets and EXCLUDED cases deterministically', () => {
    expect(classifyQuestionState({ status: 'APPROVED', isEligible: true })).toBe(
      BankOverviewBucket.ELIGIBLE,
    );
    expect(classifyQuestionState({ status: 'APPROVED', isEligible: false })).toBe(
      BankOverviewBucket.EXCLUDED,
    );

    for (const s of ['SUBMITTED', 'SCREENING', 'AI_REVIEW'] as const) {
      expect(classifyQuestionState({ status: s })).toBe(BankOverviewBucket.IN_AI_REVIEW);
    }

    // Returned to examiners only if no newer version and lineage not locked
    expect(
      classifyQuestionState({ status: 'REJECTED_BY_AI', hasNewerVersion: false, isLineageLocked: false }),
    ).toBe(BankOverviewBucket.RETURNED_TO_EXAMINER);
    expect(
      classifyQuestionState({ status: 'REJECTED_DUPLICATE', hasNewerVersion: false, isLineageLocked: false }),
    ).toBe(BankOverviewBucket.RETURNED_TO_EXAMINER);
    expect(
      classifyQuestionState({ status: 'REJECTED_BY_AI', hasNewerVersion: true, isLineageLocked: false }),
    ).toBe(BankOverviewBucket.EXCLUDED);
    expect(
      classifyQuestionState({ status: 'REJECTED_DUPLICATE', hasNewerVersion: false, isLineageLocked: true }),
    ).toBe(BankOverviewBucket.EXCLUDED);

    expect(classifyQuestionState({ status: 'DRAFT' })).toBe(BankOverviewBucket.NOT_YET_SUBMITTED);
    expect(classifyQuestionState({ status: 'RETIRED' })).toBe(BankOverviewBucket.EXCLUDED);
    expect(classifyQuestionState({ status: 'WITHDRAWN' })).toBe(BankOverviewBucket.EXCLUDED);
  });
});
