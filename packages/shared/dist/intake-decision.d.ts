/**
 * Pure, deterministic AI intake decision function (Section 5.4).
 *
 * NOTE:
 * - Lowering minKeyAgreement below aiRunsSolve increases the chance of approving a wrong answer key.
 * - finalDifficulty and finalTimeSeconds are uncalibrated estimates (mean of examiner estimate and median AI estimate).
 */
export declare const HIGH_FLAG_CODES: readonly ["MULTIPLE_DEFENSIBLE_ANSWERS", "UNSOLVABLE", "MISSING_INFORMATION", "KEY_MISMATCH", "UNSTABLE_ANSWER"];
export declare const MEDIUM_LOW_FLAG_CODES: readonly ["AMBIGUOUS_WORDING", "TOPIC_MISMATCH", "POOR_OPTIONS", "LANGUAGE_ISSUE"];
export type FlagAction = 'REJECT' | 'NOTE';
export declare const DEFAULT_FLAG_ACTIONS: Record<string, FlagAction>;
export declare function validateFlagActionsPolicy(flagActions: Record<string, FlagAction>): void;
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
    flags: Array<{
        severity: 'HIGH' | 'MEDIUM' | 'LOW';
        code: string;
    }>;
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
export declare function decideIntake(policySnapshot: IntakePolicySnapshot, mechanicalResults: MechanicalResults, aiResults: AiResultsInput): IntakeDecisionResult;
//# sourceMappingURL=intake-decision.d.ts.map