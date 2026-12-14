"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const bank_buckets_1 = require("../bank-buckets");
describe('Bank overview bucket classification (exhaustive & exclusive)', () => {
    it('maps every status in ALL_QUESTION_STATUSES to a valid bucket or EXCLUDED', () => {
        const validBuckets = new Set(Object.values(bank_buckets_1.BankOverviewBucket));
        for (const status of bank_buckets_1.ALL_QUESTION_STATUSES) {
            const b = (0, bank_buckets_1.classifyQuestionState)({ status, isEligible: status === 'APPROVED' });
            expect(validBuckets.has(b)).toBe(true);
        }
    });
    it('classifies the 4 admin dashboard buckets and EXCLUDED cases deterministically', () => {
        expect((0, bank_buckets_1.classifyQuestionState)({ status: 'APPROVED', isEligible: true })).toBe(bank_buckets_1.BankOverviewBucket.ELIGIBLE);
        expect((0, bank_buckets_1.classifyQuestionState)({ status: 'APPROVED', isEligible: false })).toBe(bank_buckets_1.BankOverviewBucket.EXCLUDED);
        for (const s of ['SUBMITTED', 'SCREENING', 'AI_REVIEW']) {
            expect((0, bank_buckets_1.classifyQuestionState)({ status: s })).toBe(bank_buckets_1.BankOverviewBucket.IN_AI_REVIEW);
        }
        // Returned to examiners only if no newer version and lineage not locked
        expect((0, bank_buckets_1.classifyQuestionState)({ status: 'REJECTED_BY_AI', hasNewerVersion: false, isLineageLocked: false })).toBe(bank_buckets_1.BankOverviewBucket.RETURNED_TO_EXAMINER);
        expect((0, bank_buckets_1.classifyQuestionState)({ status: 'REJECTED_DUPLICATE', hasNewerVersion: false, isLineageLocked: false })).toBe(bank_buckets_1.BankOverviewBucket.RETURNED_TO_EXAMINER);
        expect((0, bank_buckets_1.classifyQuestionState)({ status: 'REJECTED_BY_AI', hasNewerVersion: true, isLineageLocked: false })).toBe(bank_buckets_1.BankOverviewBucket.EXCLUDED);
        expect((0, bank_buckets_1.classifyQuestionState)({ status: 'REJECTED_DUPLICATE', hasNewerVersion: false, isLineageLocked: true })).toBe(bank_buckets_1.BankOverviewBucket.EXCLUDED);
        expect((0, bank_buckets_1.classifyQuestionState)({ status: 'DRAFT' })).toBe(bank_buckets_1.BankOverviewBucket.NOT_YET_SUBMITTED);
        expect((0, bank_buckets_1.classifyQuestionState)({ status: 'RETIRED' })).toBe(bank_buckets_1.BankOverviewBucket.EXCLUDED);
        expect((0, bank_buckets_1.classifyQuestionState)({ status: 'WITHDRAWN' })).toBe(bank_buckets_1.BankOverviewBucket.EXCLUDED);
    });
});
//# sourceMappingURL=bank-buckets.spec.js.map