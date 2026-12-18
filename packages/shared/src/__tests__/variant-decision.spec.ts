import {
  checkVariantDeterministic,
  decideVariant,
  checkSetEquivalence,
  VariantPolicySnapshot,
  VariantQuestionInput,
} from '../variant-decision';

describe('Variant Deterministic Checks, Decision, & Set Equivalence (Milestone g)', () => {
  const policy: VariantPolicySnapshot = {
    verifySolves: 3,
    verifyMinAgreement: 3,
    equivalenceRuns: 2,
    variantDifficultyTolerance: 10,
    variantTimeTolerancePercent: 20,
    minStructuralSimilarity: 0.80,
    maxRawSimilarity: 0.97,
    setMeanDifficultyTolerance: 3,
    setTimeTolerancePercent: 5,
    allowedStrategies: ['VALUE_CHANGE', 'OPTION_CHANGE', 'CONTEXT_CHANGE', 'COMBINED'],
    duplicateMediumAction: 'REJECT',
  };

  const baseQ: VariantQuestionInput = {
    type: 'MCQ_SINGLE',
    language: 'EN',
    marks: 4,
    stem: 'A car of mass 10 kg accelerates at 2 m/s^2. What is the force?',
    options: [
      { label: '1', text: '20 N' },
      { label: '2', text: '10 N' },
      { label: '3', text: '5 N' },
      { label: '4', text: '40 N' },
    ],
    correctKey: '1',
  };

  const goodVariant: VariantQuestionInput = {
    type: 'MCQ_SINGLE',
    language: 'EN',
    marks: 4,
    stem: 'A car of mass 15 kg accelerates at 3 m/s^2. What is the force?',
    options: [
      { label: '1', text: '45 N' },
      { label: '2', text: '15 N' },
      { label: '3', text: '5 N' },
      { label: '4', text: '30 N' },
    ],
    correctKey: '1',
    strategy: 'VALUE_CHANGE',
  };

  describe('checkVariantDeterministic', () => {
    it('passes a valid variant', () => {
      const res = checkVariantDeterministic(baseQ, goodVariant, policy, {
        rawSimilarityToBase: 0.85,
        maskedSimilarityToBase: 0.96,
        maxSiblingRawSimilarity: 0.80,
        maxPaperRawSimilarity: 0.40,
        originalityRisk: 'NONE',
      });
      expect(res.passed).toBe(true);
      expect(res.reasonCodes).toEqual([]);
    });

    it('rejects duplicate options, HTML, unbalanced LaTeX, and concept drift', () => {
      const dupVar = {
        ...goodVariant,
        options: [
          { label: '1', text: '45 N' },
          { label: '2', text: '45 n' },
          { label: '3', text: '5 N' },
          { label: '4', text: '30 N' },
        ],
      };
      const r1 = checkVariantDeterministic(baseQ, dupVar, policy, {
        rawSimilarityToBase: 0.85,
        maskedSimilarityToBase: 0.96,
      });
      expect(r1.passed).toBe(false);
      expect(r1.reasonCodes).toContain('DUPLICATE_OPTIONS');

      const htmlVar = { ...goodVariant, stem: '<script>alert(1)</script> ' + goodVariant.stem };
      const r2 = checkVariantDeterministic(baseQ, htmlVar, policy, {
        rawSimilarityToBase: 0.85,
        maskedSimilarityToBase: 0.96,
      });
      expect(r2.passed).toBe(false);
      expect(r2.reasonCodes).toContain('HTML_FORBIDDEN');

      const driftRes = checkVariantDeterministic(baseQ, goodVariant, policy, {
        rawSimilarityToBase: 0.30,
        maskedSimilarityToBase: 0.40,
      });
      expect(driftRes.passed).toBe(false);
      expect(driftRes.reasonCodes).toContain('CONCEPT_DRIFT');
    });
  });

  describe('decideVariant (table-driven)', () => {
    const okDet = { passed: true, reasonCodes: [] };
    const okSolves = [
      { status: 'OK' as const, answer: '1' },
      { status: 'OK' as const, answer: '1' },
      { status: 'OK' as const, answer: '1' },
    ];
    const okEquiv = [
      {
        status: 'OK' as const,
        sameConcept: true,
        sameQuestionType: true,
        difficultyBase: 50,
        difficultyVariant: 55,
        timeBase: 100,
        timeVariant: 105,
        flags: [],
      },
      {
        status: 'OK' as const,
        sameConcept: true,
        sameQuestionType: true,
        difficultyBase: 50,
        difficultyVariant: 53,
        timeBase: 100,
        timeVariant: 102,
        flags: [],
      },
    ];

    it('accepts when all checks pass', () => {
      const d = decideVariant(policy, okDet, okSolves, okEquiv, '1');
      expect(d.decision).toBe('ACCEPT');
    });

    it('rejects when one solve disagrees', () => {
      const solves = [okSolves[0], { status: 'OK' as const, answer: '2' }, okSolves[2]];
      const d = decideVariant(policy, okDet, solves, okEquiv, '1');
      expect(d.decision).toBe('REJECT');
      expect(d.reasonCodes).toContain('SOLVE_DISAGREEMENT');
    });

    it('rejects when any equivalence flag is present', () => {
      const eq = [{ ...okEquiv[0], flags: ['AMBIGUOUS'] }, okEquiv[1]];
      const d = decideVariant(policy, okDet, okSolves, eq, '1');
      expect(d.decision).toBe('REJECT');
      expect(d.reasonCodes).toContain('AMBIGUOUS');
    });

    it('rejects when median difficulty delta is 11 with tolerance 10', () => {
      const eq = [
        { ...okEquiv[0], difficultyBase: 50, difficultyVariant: 61 },
        { ...okEquiv[1], difficultyBase: 50, difficultyVariant: 61 },
      ];
      const d = decideVariant(policy, okDet, okSolves, eq, '1');
      expect(d.decision).toBe('REJECT');
      expect(d.reasonCodes).toContain('DIFFICULTY_OUT_OF_TOLERANCE');
    });

    it('returns HOLD when AI is unavailable or returns invalid JSON', () => {
      const badSolves = [okSolves[0], { status: 'INVALID_OUTPUT' as const }, okSolves[2]];
      const d = decideVariant(policy, okDet, badSolves, okEquiv, '1');
      expect(d.decision).toBe('HOLD');
    });
  });

  describe('checkSetEquivalence', () => {
    it('passes within tolerances and fails when set mean difficulty or time exceeds tolerance', () => {
      const pass = checkSetEquivalence(
        {
          baseDifficultyMean: 50,
          baseTotalTimeSeconds: 1000,
          setItems: [
            { position: 1, baseDifficulty: 50, difficultyDelta: 2, baseTimeSeconds: 500, timeVariantSeconds: 510 },
            { position: 2, baseDifficulty: 50, difficultyDelta: -1, baseTimeSeconds: 500, timeVariantSeconds: 495 },
          ],
        },
        3,
        5,
      );
      expect(pass.valid).toBe(true);

      const fail = checkSetEquivalence(
        {
          baseDifficultyMean: 50,
          baseTotalTimeSeconds: 1000,
          setItems: [
            { position: 1, baseDifficulty: 50, difficultyDelta: 8, baseTimeSeconds: 500, timeVariantSeconds: 600 },
            { position: 2, baseDifficulty: 50, difficultyDelta: 6, baseTimeSeconds: 500, timeVariantSeconds: 580 },
          ],
        },
        3,
        5,
      );
      expect(fail.valid).toBe(false);
      expect(fail.worstPositions[0]).toBe(1);
    });
  });
});
