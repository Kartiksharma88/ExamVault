import {
  decideIntake,
  DEFAULT_FLAG_ACTIONS,
  validateFlagActionsPolicy,
} from '../intake-decision';

describe('decideIntake (pure, deterministic intake decision)', () => {
  const defaultPolicy = {
    aiRunsSolve: 3,
    minKeyAgreement: 3,
    stabilityMin: 3,
    aiRunCount: 3,
    topicConfidenceMin: 0.8,
    difficultyGapTolerance: 30,
    flagActions: DEFAULT_FLAG_ACTIONS,
  };

  const baseMech = { passed: true, duplicateRisk: 'NONE' as const, reasonCodes: [] };
  const baseAi = {
    available: true,
    outputValid: true,
    gateOpen: true,
    agreementCount: 3,
    modalFrequency: 3,
    aiDifficultyMedian: 50,
    aiTimeMedian: 120,
    examinerDifficulty: 40,
    examinerTimeSeconds: 100,
    flags: [],
    bestFitTopic: 'Kinematics',
    authorTopic: 'Kinematics',
    topicConfidence: 0.95,
  };

  it('approves unanimous agreement with no blocking flags and computes combined estimates', () => {
    const res = decideIntake(defaultPolicy, baseMech, baseAi);
    expect(res.outcome).toBe('APPROVE');
    expect(res.finalDifficulty).toBe(45);
    expect(res.finalTimeSeconds).toBe(110);
    expect(res.difficultySource).toBe('COMBINED_ESTIMATE');
    expect(res.notes).toEqual([]);
  });

  it('rejects 2 of 3 key agreement at default (minKeyAgreement=3) with KEY_MISMATCH', () => {
    const res = decideIntake(defaultPolicy, baseMech, { ...baseAi, agreementCount: 2 });
    expect(res.outcome).toBe('REJECT');
    expect(res.reasonCodes).toContain('KEY_MISMATCH');
  });

  it('rejects any HIGH flag and forbids setting HIGH flags to NOTE in policy validation', () => {
    const res = decideIntake(defaultPolicy, baseMech, {
      ...baseAi,
      flags: [{ severity: 'HIGH', code: 'UNSOLVABLE' }],
    });
    expect(res.outcome).toBe('REJECT');
    expect(res.reasonCodes).toContain('UNSOLVABLE');

    expect(() =>
      validateFlagActionsPolicy({ ...DEFAULT_FLAG_ACTIONS, KEY_MISMATCH: 'NOTE' }),
    ).toThrow(/HIGH flag/i);
  });

  it('does not reject TOPIC_MISMATCH below confidence minimum, but rejects at/above minimum', () => {
    const lowConf = decideIntake(defaultPolicy, baseMech, {
      ...baseAi,
      bestFitTopic: 'Optics',
      authorTopic: 'Kinematics',
      topicConfidence: 0.79,
    });
    expect(lowConf.outcome).toBe('APPROVE');

    const highConf = decideIntake(defaultPolicy, baseMech, {
      ...baseAi,
      bestFitTopic: 'Optics',
      authorTopic: 'Kinematics',
      topicConfidence: 0.8,
    });
    expect(highConf.outcome).toBe('REJECT');
    expect(highConf.reasonCodes).toContain('TOPIC_MISMATCH');
  });

  it('returns HOLD when AI is unavailable or output is invalid', () => {
    expect(decideIntake(defaultPolicy, baseMech, { ...baseAi, available: false }).outcome).toBe('HOLD');
    expect(decideIntake(defaultPolicy, baseMech, { ...baseAi, outputValid: false }).outcome).toBe('HOLD');
  });

  it('records non-blocking DIFFICULTY_ESTIMATE_GAP note when gap > tolerance', () => {
    const res = decideIntake(defaultPolicy, baseMech, {
      ...baseAi,
      examinerDifficulty: 10,
      aiDifficultyMedian: 80,
    });
    expect(res.outcome).toBe('APPROVE');
    expect(res.notes).toContain('DIFFICULTY_ESTIMATE_GAP');
  });

  it('is 100% deterministic for identical inputs', () => {
    const r1 = decideIntake(defaultPolicy, baseMech, baseAi);
    const r2 = decideIntake(defaultPolicy, baseMech, baseAi);
    expect(r1).toEqual(r2);
  });
});
