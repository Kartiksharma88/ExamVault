/**
 * Pure, deterministic AI intake decision function (Section 5.4).
 *
 * NOTE:
 * - Lowering minKeyAgreement below aiRunsSolve increases the chance of approving a wrong answer key.
 * - finalDifficulty and finalTimeSeconds are uncalibrated estimates (mean of examiner estimate and median AI estimate).
 */

export const HIGH_FLAG_CODES = [
  'MULTIPLE_DEFENSIBLE_ANSWERS',
  'UNSOLVABLE',
  'MISSING_INFORMATION',
  'KEY_MISMATCH',
  'UNSTABLE_ANSWER',
] as const;

export const MEDIUM_LOW_FLAG_CODES = [
  'AMBIGUOUS_WORDING',
  'TOPIC_MISMATCH',
  'POOR_OPTIONS',
  'LANGUAGE_ISSUE',
] as const;

export type FlagAction = 'REJECT' | 'NOTE';

export const DEFAULT_FLAG_ACTIONS: Record<string, FlagAction> = {
  MULTIPLE_DEFENSIBLE_ANSWERS: 'REJECT',
  UNSOLVABLE: 'REJECT',
  MISSING_INFORMATION: 'REJECT',
  KEY_MISMATCH: 'REJECT',
  UNSTABLE_ANSWER: 'REJECT',
  AMBIGUOUS_WORDING: 'REJECT',
  TOPIC_MISMATCH: 'REJECT',
  POOR_OPTIONS: 'NOTE',
  LANGUAGE_ISSUE: 'NOTE',
};

export function validateFlagActionsPolicy(flagActions: Record<string, FlagAction>): void {
  for (const code of HIGH_FLAG_CODES) {
    if (flagActions[code] === 'NOTE') {
      throw new Error(`HIGH flag "${code}" can never be set to NOTE`);
    }
  }
}

export interface IntakePolicySnapshot {
  aiRunsSolve: number;
  minKeyAgreement: number;
  stabilityMin: number;
  aiRunCount: number;
  topicConfidenceMin: number;
  difficultyGapTolerance: number;
  flagActions?: Record<string, FlagAction>;
}

export interface MechanicalResults {
  passed: boolean;
  duplicateRisk: 'NONE' | 'LOW' | 'MEDIUM' | 'HIGH' | 'EXACT';
  reasonCodes: string[];
}

export interface AiResultsInput {
  available: boolean;
  outputValid: boolean;
  gateOpen: boolean;
  agreementCount: number;
  modalFrequency: number;
  aiDifficultyMedian: number;
  aiTimeMedian: number;
  examinerDifficulty: number;
  examinerTimeSeconds: number;
  flags: Array<{ severity: 'HIGH' | 'MEDIUM' | 'LOW'; code: string }>;
  bestFitTopic?: string;
  authorTopic?: string;
  topicConfidence?: number;
}

export interface IntakeDecisionResult {
  outcome: 'APPROVE' | 'REJECT' | 'HOLD';
  reasonCodes: string[];
  notes: string[];
  computedFlags: string[];
  finalDifficulty: number;
  finalTimeSeconds: number;
  difficultySource: 'COMBINED_ESTIMATE';
}

export function decideIntake(
  policySnapshot: IntakePolicySnapshot,
  mechanicalResults: MechanicalResults,
  aiResults: AiResultsInput,
): IntakeDecisionResult {
  const flagActions = {
    ...DEFAULT_FLAG_ACTIONS,
    ...(policySnapshot.flagActions || {}),
  };
  validateFlagActionsPolicy(flagActions);

  const finalDifficulty = Math.round(
    (aiResults.examinerDifficulty + aiResults.aiDifficultyMedian) / 2,
  );
  const finalTimeSeconds = Math.round(
    (aiResults.examinerTimeSeconds + aiResults.aiTimeMedian) / 2,
  );

  // Fail closed: unavailable AI or invalid output -> HOLD (no state change)
  if (!aiResults.available || !aiResults.outputValid) {
    return {
      outcome: 'HOLD',
      reasonCodes: [!aiResults.available ? 'AI_UNAVAILABLE' : 'INVALID_AI_OUTPUT'],
      notes: [],
      computedFlags: [],
      finalDifficulty,
      finalTimeSeconds,
      difficultySource: 'COMBINED_ESTIMATE',
    };
  }

  const computedFlags = new Set<string>();
  const reasonCodes = new Set<string>(mechanicalResults.reasonCodes || []);
  const notes = new Set<string>();

  if (aiResults.agreementCount < policySnapshot.minKeyAgreement) {
    computedFlags.add('KEY_MISMATCH');
  }
  if (aiResults.modalFrequency < policySnapshot.stabilityMin) {
    computedFlags.add('UNSTABLE_ANSWER');
  }
  if (
    aiResults.bestFitTopic &&
    aiResults.authorTopic &&
    aiResults.bestFitTopic !== aiResults.authorTopic &&
    (aiResults.topicConfidence ?? 0) >= policySnapshot.topicConfidenceMin
  ) {
    computedFlags.add('TOPIC_MISMATCH');
  }

  for (const f of aiResults.flags) {
    computedFlags.add(f.code);
  }

  const highSet = new Set<string>(HIGH_FLAG_CODES);
  for (const code of computedFlags) {
    const action = flagActions[code];
    const isHigh = highSet.has(code) || aiResults.flags.some((f) => f.code === code && f.severity === 'HIGH');
    if (isHigh || action === 'REJECT') {
      reasonCodes.add(code);
    } else if (action === 'NOTE') {
      notes.add(code);
    }
  }

  if (
    Math.abs(aiResults.examinerDifficulty - aiResults.aiDifficultyMedian) >
    policySnapshot.difficultyGapTolerance
  ) {
    notes.add('DIFFICULTY_ESTIMATE_GAP');
  }

  if (!aiResults.gateOpen) {
    reasonCodes.add('INTAKE_GATE_NOT_OPEN');
  }
  if (!mechanicalResults.passed && reasonCodes.size === 0) {
    reasonCodes.add('MECHANICAL_CHECK_FAILED');
  }

  const approved =
    mechanicalResults.passed &&
    aiResults.gateOpen &&
    aiResults.agreementCount >= policySnapshot.minKeyAgreement &&
    aiResults.modalFrequency >= policySnapshot.stabilityMin &&
    reasonCodes.size === 0;

  return {
    outcome: approved ? 'APPROVE' : 'REJECT',
    reasonCodes: Array.from(reasonCodes),
    notes: Array.from(notes),
    computedFlags: Array.from(computedFlags),
    finalDifficulty,
    finalTimeSeconds,
    difficultySource: 'COMBINED_ESTIMATE',
  };
}
