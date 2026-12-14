"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const cap_readiness_1 = require("../cap-readiness");
describe('Share caps, bank size, and readiness (pure functions)', () => {
    describe('computeCapMetrics — worked examples & table-driven cases', () => {
        it.each([
            {
                name: 'paper 45, multiplier 10, cap 5, active 0 -> target 450, max 22, minExaminers 20',
                input: { examinerShareCapPercent: 5, bankMultiplier: 10, paperQuestionCount: 45, activeLineagesCount: 0 },
                expected: { targetBankSize: 450, R: 450, maxPerExaminer: 22, minExaminers: 20, isValid: true },
            },
            {
                name: 'paper 45, multiplier 10, cap 10, active 0 -> target 450, max 45, minExaminers 10',
                input: { examinerShareCapPercent: 10, bankMultiplier: 10, paperQuestionCount: 45, activeLineagesCount: 0 },
                expected: { targetBankSize: 450, R: 450, maxPerExaminer: 45, minExaminers: 10, isValid: true },
            },
            {
                name: 'paper 45, multiplier 10, cap 5, active 500 -> R 500, max 25, minExaminers 20',
                input: { examinerShareCapPercent: 5, bankMultiplier: 10, paperQuestionCount: 45, activeLineagesCount: 500 },
                expected: { targetBankSize: 450, R: 500, maxPerExaminer: 25, minExaminers: 20, isValid: true },
            },
            {
                name: 'cap 1, target 50 -> maxPerExaminer 0 -> isValid false (rejected)',
                input: { examinerShareCapPercent: 1, bankMultiplier: 1, paperQuestionCount: 50, activeLineagesCount: 0 },
                expected: { targetBankSize: 50, R: 50, maxPerExaminer: 0, minExaminers: 100, isValid: false },
            },
        ])('$name', ({ input, expected }) => {
            expect((0, cap_readiness_1.computeCapMetrics)(input)).toEqual(expected);
        });
    });
    describe('computePaperAuthorCaps — worked examples', () => {
        it.each([
            { sectionPercent: 5, sectionCount: 45, paperPercent: 5, total: 180, expSection: 2, expPaper: 9 },
            { sectionPercent: 10, sectionCount: 45, paperPercent: 10, total: 180, expSection: 4, expPaper: 18 },
            { sectionPercent: 1, sectionCount: 10, paperPercent: 1, total: 20, expSection: 1, expPaper: 1 },
        ])('cap $sectionPercent% of $sectionCount / $total -> $expSection section, $expPaper paper', ({ sectionPercent, sectionCount, paperPercent, total, expSection, expPaper }) => {
            expect((0, cap_readiness_1.computePaperAuthorCaps)({
                sectionPercent,
                sectionQuestionCount: sectionCount,
                paperPercent,
                totalQuestions: total,
            })).toEqual({ limitSection: expSection, limitPaper: expPaper });
        });
    });
    describe('computeSectionReadiness', () => {
        it('returns PASS when eligible >= target, examiners >= minExaminers, and max share <= cap', () => {
            const res = (0, cap_readiness_1.computeSectionReadiness)({
                sectionName: 'Physics',
                eligibleCount: 450,
                targetBankSize: 450,
                distinctExaminers: 20,
                minExaminers: 20,
                examinerCounts: Array(20).fill(22).map((v, i) => (i < 10 ? v + 1 : v)), // max 23/450 = 5.11%? Wait: 22/450 = 4.89%
                capPercent: 5,
            });
            // Fix counts so max <= 22 (22/450 = 4.89% <= 5%)
            expect(res.gate).toBe('FAIL'); // 23/450 = 5.11% > 5%
            const passRes = (0, cap_readiness_1.computeSectionReadiness)({
                sectionName: 'Physics',
                eligibleCount: 450,
                targetBankSize: 450,
                distinctExaminers: 25,
                minExaminers: 20,
                examinerCounts: Array(25).fill(18), // 18/450 = 4.0% <= 5%
                capPercent: 5,
            });
            expect(passRes.gate).toBe('PASS');
            expect(passRes.failedConditions).toEqual([]);
            expect(passRes.progressPercent).toBe(100);
        });
        it('returns FAIL when pool < target, examiners < minExaminers, or share > cap', () => {
            const res = (0, cap_readiness_1.computeSectionReadiness)({
                sectionName: 'Chemistry',
                eligibleCount: 200,
                targetBankSize: 450,
                distinctExaminers: 5,
                minExaminers: 10,
                examinerCounts: [80, 30, 30, 30, 30], // 40% > 10%
                capPercent: 10,
                topicCounts: [{ topicName: 'Organic', eligibleCount: 20, topicMin: 5, multiplier: 10 }],
            });
            expect(res.gate).toBe('FAIL');
            expect(res.failedConditions.length).toBe(3);
            expect(res.topicWarnings.length).toBe(1);
        });
    });
});
//# sourceMappingURL=cap-readiness.spec.js.map