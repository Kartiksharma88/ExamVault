export declare enum BankOverviewBucket {
    ELIGIBLE = "ELIGIBLE",
    IN_AI_REVIEW = "IN_AI_REVIEW",
    RETURNED_TO_EXAMINER = "RETURNED_TO_EXAMINER",
    NOT_YET_SUBMITTED = "NOT_YET_SUBMITTED",
    EXCLUDED = "EXCLUDED"
}
export declare const ALL_QUESTION_STATUSES: readonly ["DRAFT", "SUBMITTED", "SCREENING", "AI_REVIEW", "APPROVED", "REJECTED_DUPLICATE", "REJECTED_BY_AI", "RETIRED", "WITHDRAWN"];
export interface ClassifyQuestionInput {
    status: string;
    isEligible?: boolean;
    hasNewerVersion?: boolean;
    isLineageLocked?: boolean;
}
/**
 * Maps a question version into one of the 4 admin Paper Generation dashboard buckets
 * or an explicit EXCLUDED bucket (Section 10):
 * 1. ELIGIBLE: in eligible_question_versions
 * 2. IN_AI_REVIEW: SUBMITTED, SCREENING, AI_REVIEW
 * 3. RETURNED_TO_EXAMINER: REJECTED_BY_AI or REJECTED_DUPLICATE whose lineage has no newer version and is not LOCKED
 * 4. NOT_YET_SUBMITTED: DRAFT
 * EXCLUDED: APPROVED not eligible, RETIRED, WITHDRAWN, superseded rejections, locked lineages.
 */
export declare function classifyQuestionState(input: ClassifyQuestionInput): BankOverviewBucket;
//# sourceMappingURL=bank-buckets.d.ts.map