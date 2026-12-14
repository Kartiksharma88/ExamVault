"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ALL_QUESTION_STATUSES = exports.BankOverviewBucket = void 0;
exports.classifyQuestionState = classifyQuestionState;
var BankOverviewBucket;
(function (BankOverviewBucket) {
    BankOverviewBucket["ELIGIBLE"] = "ELIGIBLE";
    BankOverviewBucket["IN_AI_REVIEW"] = "IN_AI_REVIEW";
    BankOverviewBucket["RETURNED_TO_EXAMINER"] = "RETURNED_TO_EXAMINER";
    BankOverviewBucket["NOT_YET_SUBMITTED"] = "NOT_YET_SUBMITTED";
    BankOverviewBucket["EXCLUDED"] = "EXCLUDED";
})(BankOverviewBucket || (exports.BankOverviewBucket = BankOverviewBucket = {}));
exports.ALL_QUESTION_STATUSES = [
    'DRAFT',
    'SUBMITTED',
    'SCREENING',
    'AI_REVIEW',
    'APPROVED',
    'REJECTED_DUPLICATE',
    'REJECTED_BY_AI',
    'RETIRED',
    'WITHDRAWN',
];
/**
 * Maps a question version into one of the 4 admin Paper Generation dashboard buckets
 * or an explicit EXCLUDED bucket (Section 10):
 * 1. ELIGIBLE: in eligible_question_versions
 * 2. IN_AI_REVIEW: SUBMITTED, SCREENING, AI_REVIEW
 * 3. RETURNED_TO_EXAMINER: REJECTED_BY_AI or REJECTED_DUPLICATE whose lineage has no newer version and is not LOCKED
 * 4. NOT_YET_SUBMITTED: DRAFT
 * EXCLUDED: APPROVED not eligible, RETIRED, WITHDRAWN, superseded rejections, locked lineages.
 */
function classifyQuestionState(input) {
    const { status, isEligible = false, hasNewerVersion = false, isLineageLocked = false, } = input;
    switch (status) {
        case 'APPROVED':
            return isEligible ? BankOverviewBucket.ELIGIBLE : BankOverviewBucket.EXCLUDED;
        case 'SUBMITTED':
        case 'SCREENING':
        case 'AI_REVIEW':
            return BankOverviewBucket.IN_AI_REVIEW;
        case 'REJECTED_BY_AI':
        case 'REJECTED_DUPLICATE':
            return !hasNewerVersion && !isLineageLocked
                ? BankOverviewBucket.RETURNED_TO_EXAMINER
                : BankOverviewBucket.EXCLUDED;
        case 'DRAFT':
            return BankOverviewBucket.NOT_YET_SUBMITTED;
        case 'RETIRED':
        case 'WITHDRAWN':
        default:
            return BankOverviewBucket.EXCLUDED;
    }
}
//# sourceMappingURL=bank-buckets.js.map