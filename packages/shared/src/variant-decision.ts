import { OptionItem } from './set-variants';

export type VariantStrategy =
  | 'VALUE_CHANGE'
  | 'OPTION_CHANGE'
  | 'CONTEXT_CHANGE'
  | 'COMBINED';

export interface VariantPolicySnapshot {
  verifySolves: number;
  verifyMinAgreement: number;
  equivalenceRuns: number;
  variantDifficultyTolerance: number;
  variantTimeTolerancePercent: number;
  minStructuralSimilarity: number;
  maxRawSimilarity: number;
  setMeanDifficultyTolerance: number;
  setTimeTolerancePercent: number;
  allowedStrategies: VariantStrategy[];
  duplicateMediumAction: 'REJECT' | 'WARN' | 'ALLOW';
}

export interface VariantQuestionInput {
  type: 'MCQ_SINGLE' | 'MCQ_MULTI' | 'INTEGER';
  language: string;
  marks: number;
  stem: string;
  options: OptionItem[];
  correctKey: string;
  strategy?: VariantStrategy;
}

export interface VariantSimilarityMetrics {
  rawSimilarityToBase: number;
  maskedSimilarityToBase: number;
  maxSiblingRawSimilarity?: number;
  maxPaperRawSimilarity?: number;
  originalityRisk?: 'NONE' | 'LOW' | 'MEDIUM' | 'HIGH' | 'EXACT';
}

export interface VariantDeterministicResult {
  passed: boolean;
  reasonCodes: string[];
}

export interface VariantSolveResult {
  status: 'OK' | 'AI_UNAVAILABLE' | 'INVALID_OUTPUT';
  answer?: string;
}

export type EquivalenceFlag =
  | 'CHANGED_CONCEPT'
  | 'EASIER'
  | 'HARDER'
  | 'AMBIGUOUS'
  | 'MISSING_INFORMATION'
  | 'UNSOLVABLE';

export interface VariantEquivalenceRun {
  status: 'OK' | 'AI_UNAVAILABLE' | 'INVALID_OUTPUT';
  sameConcept?: boolean;
  sameQuestionType?: boolean;
  difficultyBase?: number;
  difficultyVariant?: number;
  timeBase?: number;
  timeVariant?: number;
  flags?: string[];
}

export interface VariantDecisionResult {
  decision: 'ACCEPT' | 'REJECT' | 'HOLD';
  reasonCodes: string[];
  medianDifficultyDelta: number;
  medianTimeRatio: number;
}

function hasRawHtml(text: string): boolean {
  return /<\s*\/?\s*[a-zA-Z][^>]*>/.test(text);
}

function hasBalancedLatex(text: string): boolean {
  // Count unescaped $ signs
  let dollarCount = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '$' && (i === 0 || text[i - 1] !== '\\')) {
      if (text[i + 1] === '$') {
        i++;
      }
      dollarCount++;
    }
  }
  if (dollarCount % 2 !== 0) return false;

  const openParen = (text.match(/\\\(/g) || []).length;
  const closeParen = (text.match(/\\\)/g) || []).length;
  if (openParen !== closeParen) return false;

  const openBracket = (text.match(/\\\[/g) || []).length;
  const closeBracket = (text.match(/\\\]/g) || []).length;
  if (openBracket !== closeBracket) return false;

  return true;
}

function extractNumericTokens(text: string): string[] {
  return text.match(/\d+(?:\.\d+)?/g) || [];
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Pure deterministic checks (Step D) for an AI-generated question variant.
 */
export function checkVariantDeterministic(
  base: VariantQuestionInput,
  variant: VariantQuestionInput,
  policy: VariantPolicySnapshot,
  sim: VariantSimilarityMetrics,
): VariantDeterministicResult {
  const reasons: string[] = [];

  if (variant.strategy && !policy.allowedStrategies.includes(variant.strategy)) {
    reasons.push('DISALLOWED_STRATEGY');
  }

  if (variant.type !== base.type) reasons.push('TYPE_MISMATCH');
  if (variant.language !== base.language) reasons.push('LANGUAGE_MISMATCH');
  if (Math.abs(variant.marks - base.marks) > 0.001) reasons.push('MARKS_MISMATCH');

  if (!variant.stem || variant.stem.trim().length === 0) {
    reasons.push('EMPTY_STEM');
  } else {
    if (hasRawHtml(variant.stem)) reasons.push('HTML_FORBIDDEN');
    if (!hasBalancedLatex(variant.stem)) reasons.push('LATEX_UNBALANCED');

    const baseLen = Math.max(1, base.stem.trim().length);
    const varLen = variant.stem.trim().length;
    if (varLen < baseLen * 0.7 || varLen > baseLen * 1.3) {
      reasons.push('STEM_LENGTH_OUT_OF_RANGE');
    }
  }

  if (variant.type === 'INTEGER') {
    if (variant.options.length > 0) reasons.push('UNEXPECTED_OPTIONS_FOR_INTEGER');
    if (!/^-?\d+$/.test(String(variant.correctKey).trim())) {
      reasons.push('INVALID_KEY_RANGE');
    }
  } else {
    if (variant.options.length !== base.options.length) {
      reasons.push('OPTION_COUNT_MISMATCH');
    }

    const normSet = new Set<string>();
    for (const opt of variant.options) {
      const t = (opt.text || '').normalize('NFKC').trim().toLowerCase();
      if (!t) {
        reasons.push('EMPTY_OPTION');
      } else if (normSet.has(t)) {
        reasons.push('DUPLICATE_OPTIONS');
      }
      normSet.add(t);
      if (hasRawHtml(opt.text || '')) reasons.push('HTML_FORBIDDEN');
      if (!hasBalancedLatex(opt.text || '')) reasons.push('LATEX_UNBALANCED');
    }

    if (variant.type === 'MCQ_SINGLE') {
      const k = Number(variant.correctKey);
      if (!Number.isInteger(k) || k < 1 || k > variant.options.length) {
        reasons.push('INVALID_KEY_RANGE');
      }
    } else if (variant.type === 'MCQ_MULTI') {
      const parts = String(variant.correctKey)
        .split('|')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n));
      if (
        parts.length === 0 ||
        parts.some((p) => p < 1 || p > variant.options.length)
      ) {
        reasons.push('INVALID_KEY_RANGE');
      }
    }
  }

  // Must not be identical to base
  if (sim.rawSimilarityToBase > policy.maxRawSimilarity) {
    reasons.push('IDENTICAL_TO_BASE');
  }

  // At least one numeric token or option text differs
  const baseNums = extractNumericTokens(base.stem).join(',');
  const varNums = extractNumericTokens(variant.stem).join(',');
  const baseOptText = base.options.map((o) => o.text.trim()).join('|');
  const varOptText = variant.options.map((o) => o.text.trim()).join('|');
  if (baseNums === varNums && baseOptText === varOptText && variant.stem.trim() === base.stem.trim()) {
    reasons.push('NO_MEANINGFUL_CHANGE');
  }

  // Number-masked structural similarity catches concept drift
  if (sim.maskedSimilarityToBase < policy.minStructuralSimilarity) {
    reasons.push('CONCEPT_DRIFT');
  }

  if (
    sim.maxSiblingRawSimilarity !== undefined &&
    sim.maxSiblingRawSimilarity > policy.maxRawSimilarity
  ) {
    reasons.push('DUPLICATE_OF_SIBLING');
  }

  if (
    sim.maxPaperRawSimilarity !== undefined &&
    sim.maxPaperRawSimilarity > policy.maxRawSimilarity
  ) {
    reasons.push('NEAR_DUPLICATE_IN_PAPER');
  }

  if (sim.originalityRisk === 'EXACT' || sim.originalityRisk === 'HIGH') {
    reasons.push('ORIGINALITY_REJECT');
  } else if (
    sim.originalityRisk === 'MEDIUM' &&
    policy.duplicateMediumAction === 'REJECT'
  ) {
    reasons.push('ORIGINALITY_MEDIUM_REJECT');
  }

  return {
    passed: reasons.length === 0,
    reasonCodes: Array.from(new Set(reasons)),
  };
}

/**
 * Pure decision function combining Step D, Step V1 (blind solves), and Step V2 (equivalence review).
 */
export function decideVariant(
  policy: VariantPolicySnapshot,
  deterministicResult: VariantDeterministicResult,
  solveResults: readonly VariantSolveResult[],
  equivalenceResults: readonly VariantEquivalenceRun[],
  variantCorrectKey: string,
): VariantDecisionResult {
  if (!deterministicResult.passed) {
    return {
      decision: 'REJECT',
      reasonCodes: [...deterministicResult.reasonCodes],
      medianDifficultyDelta: 0,
      medianTimeRatio: 1,
    };
  }

  // Check for AI unavailability / invalid output -> HOLD
  for (const sr of solveResults) {
    if (sr.status !== 'OK') {
      return {
        decision: 'HOLD',
        reasonCodes: [sr.status],
        medianDifficultyDelta: 0,
        medianTimeRatio: 1,
      };
    }
  }
  for (const er of equivalenceResults) {
    if (er.status !== 'OK') {
      return {
        decision: 'HOLD',
        reasonCodes: [er.status],
        medianDifficultyDelta: 0,
        medianTimeRatio: 1,
      };
    }
  }

  if (solveResults.length < policy.verifySolves || equivalenceResults.length < policy.equivalenceRuns) {
    return {
      decision: 'HOLD',
      reasonCodes: ['INSUFFICIENT_VERIFICATION_RUNS'],
      medianDifficultyDelta: 0,
      medianTimeRatio: 1,
    };
  }

  const reasons: string[] = [];

  // Step V1: Blind solve agreement
  const normExpected = String(variantCorrectKey).trim();
  const agreeing = solveResults.filter((s) => String(s.answer || '').trim() === normExpected).length;
  if (agreeing < policy.verifyMinAgreement) {
    reasons.push('SOLVE_DISAGREEMENT');
  }

  // Step V2: Equivalence review
  const diffDeltas: number[] = [];
  const timeRatios: number[] = [];

  for (const eq of equivalenceResults) {
    if (!eq.sameConcept || !eq.sameQuestionType) {
      reasons.push('CONCEPT_DRIFT');
    }
    if (eq.flags && eq.flags.length > 0) {
      for (const f of eq.flags) reasons.push(f);
    }
    const dBase = Number(eq.difficultyBase ?? 50);
    const dVar = Number(eq.difficultyVariant ?? 50);
    diffDeltas.push(dVar - dBase);

    const tBase = Math.max(1, Number(eq.timeBase ?? 60));
    const tVar = Number(eq.timeVariant ?? tBase);
    timeRatios.push(tVar / tBase);
  }

  const medianDiffDelta = median(diffDeltas);
  const medianTimeRatio = median(timeRatios);

  if (Math.abs(medianDiffDelta) > policy.variantDifficultyTolerance) {
    reasons.push('DIFFICULTY_OUT_OF_TOLERANCE');
  }

  const timeTol = policy.variantTimeTolerancePercent / 100;
  if (medianTimeRatio < 1 - timeTol || medianTimeRatio > 1 + timeTol) {
    reasons.push('TIME_OUT_OF_TOLERANCE');
  }

  if (reasons.length > 0) {
    return {
      decision: 'REJECT',
      reasonCodes: Array.from(new Set(reasons)),
      medianDifficultyDelta: medianDiffDelta,
      medianTimeRatio,
    };
  }

  return {
    decision: 'ACCEPT',
    reasonCodes: [],
    medianDifficultyDelta: medianDiffDelta,
    medianTimeRatio,
  };
}

export interface SetEquivalenceInput {
  baseDifficultyMean: number;
  baseTotalTimeSeconds: number;
  setItems: Array<{
    position: number;
    baseDifficulty: number;
    difficultyDelta: number;
    baseTimeSeconds: number;
    timeVariantSeconds: number;
  }>;
}

export interface SetEquivalenceResult {
  valid: boolean;
  meanDifficultyDelta: number;
  timePercentDiff: number;
  worstPositions: number[];
}

/**
 * Pure paper/section-level equivalence check for AI_VARIANTS.
 */
export function checkSetEquivalence(
  input: SetEquivalenceInput,
  setMeanDifficultyTolerance = 3,
  setTimeTolerancePercent = 5,
): SetEquivalenceResult {
  const n = Math.max(1, input.setItems.length);
  const varMeanDiff =
    input.setItems.reduce((acc, it) => acc + it.baseDifficulty + it.difficultyDelta, 0) / n;
  const meanDifficultyDelta = Number((varMeanDiff - input.baseDifficultyMean).toFixed(4));

  const varTotalTime = input.setItems.reduce((acc, it) => acc + it.timeVariantSeconds, 0);
  const baseTotalTime = Math.max(1, input.baseTotalTimeSeconds);
  const timePercentDiff = Number(
    (((varTotalTime - baseTotalTime) / baseTotalTime) * 100).toFixed(4),
  );

  const valid =
    Math.abs(meanDifficultyDelta) <= setMeanDifficultyTolerance &&
    Math.abs(timePercentDiff) <= setTimeTolerancePercent;

  // Rank positions by combined normalized deviation for up to 10% regeneration
  const maxRegen = Math.max(1, Math.ceil(n * 0.1));
  const worstPositions = [...input.setItems]
    .sort((a, b) => {
      const scoreA =
        Math.abs(a.difficultyDelta) +
        Math.abs(a.timeVariantSeconds - a.baseTimeSeconds) / Math.max(1, a.baseTimeSeconds) * 100;
      const scoreB =
        Math.abs(b.difficultyDelta) +
        Math.abs(b.timeVariantSeconds - b.baseTimeSeconds) / Math.max(1, b.baseTimeSeconds) * 100;
      return scoreB - scoreA;
    })
    .slice(0, maxRegen)
    .map((it) => it.position);

  return {
    valid,
    meanDifficultyDelta,
    timePercentDiff,
    worstPositions,
  };
}
