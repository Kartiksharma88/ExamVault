"use strict";
/**
 * Pure, deterministic functions for ExamVault share caps, bank size targets,
 * paper-level author caps, and section readiness (Sections 4 & 9).
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.computeCapMetrics = computeCapMetrics;
exports.computePaperAuthorCaps = computePaperAuthorCaps;
exports.computeSectionReadiness = computeSectionReadiness;
function computeCapMetrics(input) {
    const { examinerShareCapPercent, bankMultiplier, paperQuestionCount, activeLineagesCount, } = input;
    if (!Number.isInteger(examinerShareCapPercent) ||
        examinerShareCapPercent < 1 ||
        examinerShareCapPercent > 50) {
        throw new Error('examinerShareCapPercent must be an integer between 1 and 50');
    }
    if (!Number.isInteger(bankMultiplier) || bankMultiplier < 1) {
        throw new Error('bankMultiplier must be an integer >= 1');
    }
    if (!Number.isInteger(paperQuestionCount) || paperQuestionCount < 1) {
        throw new Error('paperQuestionCount must be an integer >= 1');
    }
    if (!Number.isInteger(activeLineagesCount) || activeLineagesCount < 0) {
        throw new Error('activeLineagesCount must be an integer >= 0');
    }
    const targetBankSize = bankMultiplier * paperQuestionCount;
    const R = Math.max(targetBankSize, activeLineagesCount);
    const maxPerExaminer = Math.floor((examinerShareCapPercent * R) / 100);
    const minExaminers = Math.ceil(100 / examinerShareCapPercent);
    return {
        targetBankSize,
        R,
        maxPerExaminer,
        minExaminers,
        isValid: maxPerExaminer >= 1,
    };
}
function computePaperAuthorCaps(input) {
    const limitSection = Math.max(1, Math.floor((input.sectionPercent * input.sectionQuestionCount) / 100));
    const limitPaper = Math.max(1, Math.floor((input.paperPercent * input.totalQuestions) / 100));
    return { limitSection, limitPaper };
}
function computeSectionReadiness(input) {
    const progressPercent = input.targetBankSize > 0
        ? Math.min(100, Math.round((input.eligibleCount / input.targetBankSize) * 10000) / 100)
        : 0;
    const maxCount = input.examinerCounts.length > 0 ? Math.max(...input.examinerCounts) : 0;
    const maxExaminerSharePercent = input.eligibleCount > 0
        ? Math.round((maxCount / input.eligibleCount) * 10000) / 100
        : 0;
    const failedConditions = [];
    if (input.eligibleCount < input.targetBankSize) {
        failedConditions.push(`Eligible pool (${input.eligibleCount}) is below target bank size (${input.targetBankSize})`);
    }
    if (input.distinctExaminers < input.minExaminers) {
        failedConditions.push(`Distinct examiners (${input.distinctExaminers}) is below minimum (${input.minExaminers})`);
    }
    if (maxExaminerSharePercent > input.capPercent) {
        failedConditions.push(`Max examiner share (${maxExaminerSharePercent}%) exceeds cap (${input.capPercent}%)`);
    }
    const topicWarnings = [];
    for (const t of input.topicCounts || []) {
        const targetTopic = t.multiplier * t.topicMin;
        if (t.eligibleCount < targetTopic) {
            topicWarnings.push(`Topic ${t.topicName}: ${t.eligibleCount} eligible (recommended ${targetTopic})`);
        }
    }
    return {
        sectionName: input.sectionName,
        eligibleCount: input.eligibleCount,
        targetBankSize: input.targetBankSize,
        progressPercent,
        distinctExaminers: input.distinctExaminers,
        minExaminers: input.minExaminers,
        maxExaminerSharePercent,
        capPercent: input.capPercent,
        gate: failedConditions.length === 0 ? 'PASS' : 'FAIL',
        failedConditions,
        topicWarnings,
    };
}
//# sourceMappingURL=cap-readiness.js.map