/**
 * Pure, deterministic functions for ExamVault share caps, bank size targets,
 * paper-level author caps, and section readiness (Sections 4 & 9).
 */
export interface CapMetricsInput {
    examinerShareCapPercent: number;
    bankMultiplier: number;
    paperQuestionCount: number;
    activeLineagesCount: number;
}
export interface CapMetricsResult {
    targetBankSize: number;
    R: number;
    maxPerExaminer: number;
    minExaminers: number;
    isValid: boolean;
}
export declare function computeCapMetrics(input: CapMetricsInput): CapMetricsResult;
export interface PaperAuthorCapsInput {
    sectionPercent: number;
    sectionQuestionCount: number;
    paperPercent: number;
    totalQuestions: number;
}
export interface PaperAuthorCapsResult {
    limitSection: number;
    limitPaper: number;
}
export declare function computePaperAuthorCaps(input: PaperAuthorCapsInput): PaperAuthorCapsResult;
export interface TopicCountInfo {
    topicName: string;
    eligibleCount: number;
    topicMin: number;
    multiplier: number;
}
export interface SectionReadinessInput {
    sectionName: string;
    eligibleCount: number;
    targetBankSize: number;
    distinctExaminers: number;
    minExaminers: number;
    examinerCounts: number[];
    capPercent: number;
    topicCounts?: TopicCountInfo[];
}
export interface SectionReadinessResult {
    sectionName: string;
    eligibleCount: number;
    targetBankSize: number;
    progressPercent: number;
    distinctExaminers: number;
    minExaminers: number;
    maxExaminerSharePercent: number;
    capPercent: number;
    gate: 'PASS' | 'FAIL';
    failedConditions: string[];
    topicWarnings: string[];
}
export declare function computeSectionReadiness(input: SectionReadinessInput): SectionReadinessResult;
//# sourceMappingURL=cap-readiness.d.ts.map