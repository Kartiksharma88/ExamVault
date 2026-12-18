import * as crypto from 'crypto';

export const SHUFFLE_ALG_ID = 'HMAC_SHA256_FISHER_YATES_REJECTION';
export const SHUFFLE_ALG_VERSION = '1.0.0';

export type VariantMode =
  | 'NONE'
  | 'ORDER_SHUFFLE'
  | 'ORDER_AND_OPTION_SHUFFLE'
  | 'AI_VARIANTS';

export interface OptionItem {
  label: string;
  text: string;
  imageRef?: string;
}

export interface LinkedUnit<T extends { id: string; linkGroupId?: string | null }> {
  unitId: string;
  linkGroupId: string | null;
  items: T[];
}

/**
 * Deterministic HMAC-SHA256 byte stream with rejection sampling to eliminate modulo bias.
 */
function createHmacRng(seedHex: string, domainLabel: string): (upperBoundExclusive: number) => number {
  const key = Buffer.from(seedHex, 'hex');
  let counter = 0;
  let buffer = Buffer.alloc(0);
  let offset = 0;

  const nextUint32 = (): number => {
    if (offset + 4 > buffer.length) {
      buffer = crypto
        .createHmac('sha256', key)
        .update(`${domainLabel}|${counter}`)
        .digest();
      counter++;
      offset = 0;
    }
    const val = buffer.readUInt32BE(offset);
    offset += 4;
    return val;
  };

  return (upperBoundExclusive: number): number => {
    if (upperBoundExclusive <= 1) return 0;
    const maxUint32 = 0x100000000;
    const limit = Math.floor(maxUint32 / upperBoundExclusive) * upperBoundExclusive;
    while (true) {
      const r = nextUint32();
      if (r < limit) {
        return r % upperBoundExclusive;
      }
    }
  };
}

/**
 * Pure Fisher-Yates shuffle driven by HMAC-SHA256 with rejection sampling.
 */
export function seededFisherYates<T>(
  items: readonly T[],
  seedHex: string,
  domainLabel: string,
): T[] {
  const arr = [...items];
  const nextInt = createHmacRng(seedHex, domainLabel);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = nextInt(i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

/**
 * Computes the per-set pseudonym item_id:
 * first 16 hex chars of HMAC-SHA256(K_paper, paper_id|set_code|source_item_id|variant_hash_or_empty).
 */
export function computeSetItemId(
  kPaper: Buffer,
  paperId: string,
  setCode: string,
  sourceItemId: string,
  variantHashOrEmpty = '',
): string {
  return crypto
    .createHmac('sha256', kPaper)
    .update(`${paperId}|${setCode}|${sourceItemId}|${variantHashOrEmpty}`)
    .digest('hex')
    .slice(0, 16);
}

/**
 * Groups items sharing a linkGroupId into contiguous units preserving relative order.
 * Single items without linkGroupId become units of size 1.
 */
export function groupLinkedUnits<T extends { id: string; linkGroupId?: string | null }>(
  items: readonly T[],
): LinkedUnit<T>[] {
  const units: LinkedUnit<T>[] = [];
  const groupUnitMap = new Map<string, LinkedUnit<T>>();

  for (const item of items) {
    const gid = item.linkGroupId || null;
    if (!gid) {
      units.push({
        unitId: item.id,
        linkGroupId: null,
        items: [item],
      });
    } else {
      let existing = groupUnitMap.get(gid);
      if (!existing) {
        existing = {
          unitId: gid,
          linkGroupId: gid,
          items: [],
        };
        groupUnitMap.set(gid, existing);
        units.push(existing);
      }
      existing.items.push(item);
    }
  }

  return units;
}

/**
 * Flattens an ordered array of linked units back into an ordered array of items.
 */
export function flattenUnits<T extends { id: string; linkGroupId?: string | null }>(
  units: readonly LinkedUnit<T>[],
): T[] {
  const out: T[] = [];
  for (const u of units) {
    for (const item of u.items) {
      out.push(item);
    }
  }
  return out;
}

/**
 * Checks whether a section has enough independent units (>= 2) to be shuffled.
 */
export function validateSectionShuffleable<T extends { id: string; linkGroupId?: string | null }>(
  units: readonly LinkedUnit<T>[],
): { shuffleable: boolean; reason?: string } {
  if (units.length < 2) {
    return {
      shuffleable: false,
      reason: `Section has fewer than 2 units (${units.length}) and cannot be shuffled`,
    };
  }
  return { shuffleable: true };
}

const DEFAULT_LOCK_PATTERNS: RegExp[] = [
  /\ball of the above\b/,
  /\bnone of the above\b/,
  /\bboth of the above\b/,
  /\ball of these\b/,
  /\bnone of these\b/,
  /\bboth\s*\(a\)\s*and\s*\(b\)/,
  /\bboth\s*\(1\)\s*and\s*\(2\)/,
  /\(\s*[ab12]\s*\)/,
  /\boption\s*[12ab]\b/,
  /\bfirst option\b/,
  /\blast option\b/,
  /\bprevious option\b/,
  /\babove\b/,
  /\bbelow\b/,
  /\ba and b both\b/,
  /उपरोक्त/,
  /सभी/,
  /इनमें से कोई नहीं/,
  /दोनों/,
  /ऊपर के सभी/,
  /\buparyukt\b/,
  /\bsabhi\b/,
  /\binme se koi nahi\b/,
  /\bdono\b/,
];

/**
 * Pure shuffle-lock detection.
 * Returns true if optionOrderLockedFlag is true OR any option text (after Unicode NFKC + lowercase)
 * matches built-in positional/reference patterns or admin-configured custom patterns.
 */
export function isOptionOrderLocked(
  options: readonly { text: string }[],
  optionOrderLockedFlag = false,
  customPatterns: readonly string[] = [],
): boolean {
  if (optionOrderLockedFlag) return true;
  if (!options || options.length === 0) return false;

  const normalizedCustom = customPatterns
    .map((p) => p.normalize('NFKC').toLowerCase().trim())
    .filter(Boolean);

  for (const opt of options) {
    const norm = (opt.text || '').normalize('NFKC').toLowerCase();
    for (const regex of DEFAULT_LOCK_PATTERNS) {
      if (regex.test(norm)) {
        return true;
      }
    }
    for (const custom of normalizedCustom) {
      if (norm.includes(custom)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Remaps answer keys after question order permutation.
 */
export function remapKeyByOrder<K>(
  _baseOrderIds: readonly string[],
  newOrderIds: readonly string[],
  baseKeysById: Readonly<Record<string, K>>,
): Array<{ id: string; position: number; key: K }> {
  return newOrderIds.map((id, idx) => ({
    id,
    position: idx + 1,
    key: baseKeysById[id],
  }));
}

function parseCorrectIndices(
  questionType: 'MCQ_SINGLE' | 'MCQ_MULTI' | 'INTEGER',
  baseOptions: readonly OptionItem[],
  baseCorrectKey: string,
): number[] {
  if (questionType === 'INTEGER') return [];
  const rawTokens =
    questionType === 'MCQ_MULTI'
      ? baseCorrectKey.split('|').map((s) => s.trim()).filter(Boolean)
      : [baseCorrectKey.trim()];

  const indices: number[] = [];
  for (const tok of rawTokens) {
    const asNum = Number(tok);
    if (Number.isInteger(asNum) && asNum >= 1 && asNum <= baseOptions.length) {
      indices.push(asNum - 1);
      continue;
    }
    const byLabel = baseOptions.findIndex(
      (o) => o.label.trim().toLowerCase() === tok.toLowerCase(),
    );
    if (byLabel >= 0) {
      indices.push(byLabel);
    }
  }
  return indices;
}

/**
 * Pure function to remap a question's answer key from baseOptions to shuffledOptions.
 * Uses option identity (matching label/text) and returns 1-based position(s) (e.g. "2" or "1|3").
 */
export function remapKeyByOptions(
  questionType: 'MCQ_SINGLE' | 'MCQ_MULTI' | 'INTEGER',
  baseOptions: readonly OptionItem[],
  shuffledOptions: readonly OptionItem[],
  baseCorrectKey: string,
): string {
  if (questionType === 'INTEGER') {
    return String(baseCorrectKey);
  }
  const baseIndices = parseCorrectIndices(questionType, baseOptions, baseCorrectKey);
  if (baseIndices.length === 0) {
    return String(baseCorrectKey);
  }

  const mappedPositions = baseIndices.map((bIdx) => {
    const target = baseOptions[bIdx];
    const foundIdx = shuffledOptions.findIndex(
      (o) => o.text === target.text && o.label === target.label,
    );
    return (foundIdx >= 0 ? foundIdx : shuffledOptions.findIndex((o) => o.text === target.text)) + 1;
  });

  if (questionType === 'MCQ_SINGLE') {
    return String(mappedPositions[0]);
  }
  return Array.from(new Set(mappedPositions))
    .sort((a, b) => a - b)
    .join('|');
}

/**
 * Independent validator re-derivation of the answer key by comparing option TEXT.
 */
export function rederiveKeyByOptionText(
  questionType: 'MCQ_SINGLE' | 'MCQ_MULTI' | 'INTEGER',
  baseOptions: readonly OptionItem[],
  baseCorrectKey: string,
  setOptions: readonly OptionItem[],
): string {
  if (questionType === 'INTEGER') {
    return String(baseCorrectKey);
  }
  const baseIndices = parseCorrectIndices(questionType, baseOptions, baseCorrectKey);
  const baseTexts = baseIndices.map((i) => baseOptions[i]?.text);
  const setPositions: number[] = [];

  for (const text of baseTexts) {
    const pos = setOptions.findIndex((o) => o.text === text);
    if (pos >= 0) {
      setPositions.push(pos + 1);
    }
  }

  if (questionType === 'MCQ_SINGLE') {
    return String(setPositions[0] ?? '');
  }
  return Array.from(new Set(setPositions))
    .sort((a, b) => a - b)
    .join('|');
}

export interface PairwiseOrderCheck {
  setA: string;
  setB: string;
  sectionCode: string;
  totalUnits: number;
  changedPositions: number;
  requiredMinChanges: number;
}

export interface OrderSetCheckResult {
  valid: boolean;
  errors: string[];
  pairwiseChanges: PairwiseOrderCheck[];
}

/**
 * Pure constraint checker for Option 1 & Option 2 question ordering:
 * - No two sets have an identical section order.
 * - For sections with >= 10 units, at least ceil(minPositionChangePercent/100 * n) positions differ.
 * - For sections with < 10 units, at least 1 position differs.
 */
export function checkOrderSets<T extends { id: string; linkGroupId?: string | null }>(
  baseUnitsBySection: Readonly<Record<string, readonly LinkedUnit<T>[]>>,
  setOrdersBySection: Readonly<Record<string, Readonly<Record<string, readonly LinkedUnit<T>[]>>>>,
  minPositionChangePercent = 70,
): OrderSetCheckResult {
  const errors: string[] = [];
  const pairwiseChanges: PairwiseOrderCheck[] = [];
  const setCodes = Object.keys(setOrdersBySection);

  for (const sectionCode of Object.keys(baseUnitsBySection)) {
    const baseLen = baseUnitsBySection[sectionCode].length;
    if (baseLen < 2) {
      errors.push(`Section ${sectionCode} has fewer than 2 units and cannot be shuffled`);
      continue;
    }

    for (let i = 0; i < setCodes.length; i++) {
      for (let j = i + 1; j < setCodes.length; j++) {
        const sA = setCodes[i];
        const sB = setCodes[j];
        const orderA = setOrdersBySection[sA]?.[sectionCode] || [];
        const orderB = setOrdersBySection[sB]?.[sectionCode] || [];

        if (orderA.length !== baseLen || orderB.length !== baseLen) {
          errors.push(`Section ${sectionCode}: unit count mismatch between sets ${sA} and ${sB}`);
          continue;
        }

        let changed = 0;
        for (let k = 0; k < baseLen; k++) {
          if (orderA[k].unitId !== orderB[k].unitId) {
            changed++;
          }
        }

        const requiredMin =
          baseLen >= 10 ? Math.ceil((minPositionChangePercent / 100) * baseLen) : 1;

        pairwiseChanges.push({
          setA: sA,
          setB: sB,
          sectionCode,
          totalUnits: baseLen,
          changedPositions: changed,
          requiredMinChanges: requiredMin,
        });

        if (changed === 0) {
          errors.push(`Section ${sectionCode}: sets ${sA} and ${sB} have an identical order`);
        } else if (changed < requiredMin) {
          errors.push(
            `Section ${sectionCode}: sets ${sA} and ${sB} differ in ${changed}/${baseLen} positions (required >= ${requiredMin})`,
          );
        }
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    pairwiseChanges,
  };
}

export function generateOrderShuffledSets<T extends { id: string; linkGroupId?: string | null }>(params: {
  sectionUnits: Readonly<Record<string, readonly LinkedUnit<T>[]>>;
  setCodes: readonly string[];
  baseAsSetA: boolean;
  seedHex: string;
  minPositionChangePercent?: number;
  maxAttempts?: number;
}): {
  success: boolean;
  attemptsUsed: number;
  setOrdersBySection: Record<string, Record<string, LinkedUnit<T>[]>>;
  check: OrderSetCheckResult;
  errors: string[];
} {
  const {
    sectionUnits,
    setCodes,
    baseAsSetA,
    seedHex,
    minPositionChangePercent = 70,
    maxAttempts = 100,
  } = params;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const setOrdersBySection: Record<string, Record<string, LinkedUnit<T>[]>> = {};
    for (const setCode of setCodes) {
      setOrdersBySection[setCode] = {};
      for (const [secCode, units] of Object.entries(sectionUnits)) {
        if (baseAsSetA && setCode === 'A') {
          setOrdersBySection[setCode][secCode] = [...units];
        } else {
          const domain = `order|${setCode}|${secCode}|${attempt}`;
          setOrdersBySection[setCode][secCode] = seededFisherYates(units, seedHex, domain);
        }
      }
    }

    const check = checkOrderSets(sectionUnits, setOrdersBySection, minPositionChangePercent);
    if (check.valid) {
      return {
        success: true,
        attemptsUsed: attempt + 1,
        setOrdersBySection,
        check,
        errors: [],
      };
    }
  }

  return {
    success: false,
    attemptsUsed: maxAttempts,
    setOrdersBySection: {},
    check: { valid: false, errors: ['SHUFFLE_RETRY_EXHAUSTED'], pairwiseChanges: [] },
    errors: [`SHUFFLE_RETRY_EXHAUSTED: could not satisfy order constraints in ${maxAttempts} attempts`],
  };
}

export interface ShuffleQuestionInput {
  id: string;
  type: 'MCQ_SINGLE' | 'MCQ_MULTI' | 'INTEGER';
  options: OptionItem[];
  correctKey: string;
  optionOrderLocked?: boolean;
}

export interface SetOptionAssignment {
  permutation: number[];
  shuffledOptions: OptionItem[];
  correctPosition: number | null;
  remappedKey: string;
  locked: boolean;
  notApplicable: boolean;
}

/**
 * Pure option permutation assignment for a single question across sets.
 */
export function assignOptionPermutationsForQuestion(
  question: ShuffleQuestionInput,
  setCodes: readonly string[],
  baseAsSetA: boolean,
  seedHex: string,
  attempt = 0,
  customLockPatterns: readonly string[] = [],
): Record<string, SetOptionAssignment> {
  const result: Record<string, SetOptionAssignment> = {};
  const n = question.options.length;

  if (question.type === 'INTEGER' || n === 0) {
    for (const setCode of setCodes) {
      result[setCode] = {
        permutation: [],
        shuffledOptions: [],
        correctPosition: null,
        remappedKey: question.correctKey,
        locked: false,
        notApplicable: true,
      };
    }
    return result;
  }

  const locked = isOptionOrderLocked(
    question.options,
    Boolean(question.optionOrderLocked),
    customLockPatterns,
  );
  const identity = Array.from({ length: n }, (_, i) => i);

  if (locked) {
    const baseIndices = parseCorrectIndices(question.type, question.options, question.correctKey);
    const basePos = question.type === 'MCQ_SINGLE' && baseIndices.length > 0 ? baseIndices[0] + 1 : null;
    for (const setCode of setCodes) {
      result[setCode] = {
        permutation: [...identity],
        shuffledOptions: [...question.options],
        correctPosition: basePos,
        remappedKey: remapKeyByOptions(question.type, question.options, question.options, question.correctKey),
        locked: true,
        notApplicable: false,
      };
    }
    return result;
  }

  if (question.type === 'MCQ_SINGLE') {
    const baseIndices = parseCorrectIndices('MCQ_SINGLE', question.options, question.correctKey);
    const baseCorrectIdx = baseIndices[0] ?? 0;

    // Assign target correct-answer positions injectively across sets when k <= n
    const targetCorrectIdxBySet: Record<string, number> = {};
    const setsToAssign = [...setCodes];
    let availableIndices = Array.from({ length: n }, (_, i) => i);

    if (baseAsSetA && setsToAssign.includes('A')) {
      targetCorrectIdxBySet['A'] = baseCorrectIdx;
      availableIndices = availableIndices.filter((i) => i !== baseCorrectIdx);
    }

    const remainingSets = setsToAssign.filter((s) => !(baseAsSetA && s === 'A'));
    const shuffledPool = seededFisherYates(
      availableIndices,
      seedHex,
      `option-pos|${question.id}|${attempt}`,
    );

    remainingSets.forEach((setCode, idx) => {
      if (idx < shuffledPool.length) {
        targetCorrectIdxBySet[setCode] = shuffledPool[idx];
      } else {
        // k > n: balanced repeat
        const fullPool = seededFisherYates(identity, seedHex, `option-pos-rep|${question.id}|${idx}|${attempt}`);
        targetCorrectIdxBySet[setCode] = fullPool[0];
      }
    });

    const distractorIndices = identity.filter((i) => i !== baseCorrectIdx);

    for (const setCode of setCodes) {
      if (baseAsSetA && setCode === 'A') {
        result[setCode] = {
          permutation: [...identity],
          shuffledOptions: [...question.options],
          correctPosition: baseCorrectIdx + 1,
          remappedKey: String(baseCorrectIdx + 1),
          locked: false,
          notApplicable: false,
        };
        continue;
      }

      const targetIdx = targetCorrectIdxBySet[setCode];
      const shuffledDistractors = seededFisherYates(
        distractorIndices,
        seedHex,
        `option|${setCode}|${question.id}|${attempt}`,
      );

      const perm = new Array<number>(n);
      let dCursor = 0;
      for (let pos = 0; pos < n; pos++) {
        if (pos === targetIdx) {
          perm[pos] = baseCorrectIdx;
        } else {
          perm[pos] = shuffledDistractors[dCursor++];
        }
      }

      const shuffledOptions = perm.map((origIdx) => question.options[origIdx]);
      result[setCode] = {
        permutation: perm,
        shuffledOptions,
        correctPosition: targetIdx + 1,
        remappedKey: String(targetIdx + 1),
        locked: false,
        notApplicable: false,
      };
    }

    return result;
  }

  // MCQ_MULTI: distinct non-identity permutation per set
  const usedPerms = new Set<string>([identity.join(',')]);
  for (const setCode of setCodes) {
    if (baseAsSetA && setCode === 'A') {
      result[setCode] = {
        permutation: [...identity],
        shuffledOptions: [...question.options],
        correctPosition: null,
        remappedKey: remapKeyByOptions('MCQ_MULTI', question.options, question.options, question.correctKey),
        locked: false,
        notApplicable: false,
      };
      continue;
    }

    let chosen = [...identity];
    for (let retry = 0; retry < 50; retry++) {
      const candidate = seededFisherYates(
        identity,
        seedHex,
        `option|${setCode}|${question.id}|${attempt}|${retry}`,
      );
      const key = candidate.join(',');
      if (!usedPerms.has(key)) {
        usedPerms.add(key);
        chosen = candidate;
        break;
      }
    }

    const shuffledOptions = chosen.map((origIdx) => question.options[origIdx]);
    result[setCode] = {
      permutation: chosen,
      shuffledOptions,
      correctPosition: null,
      remappedKey: remapKeyByOptions('MCQ_MULTI', question.options, shuffledOptions, question.correctKey),
      locked: false,
      notApplicable: false,
    };
  }

  return result;
}

export interface PositionBalanceResult {
  valid: boolean;
  errors: string[];
  maxSharePercentBySet: Record<string, number>;
}

/**
 * Pure position-balance check:
 * For each set, among 4-option MCQ_SINGLE questions, if count >= 20,
 * no single correct-answer position (1..4) may exceed maxSinglePositionSharePercent (default 40%).
 */
export function checkPositionBalance(
  correctPositionsPerSet: Readonly<Record<string, readonly number[]>>,
  maxSinglePositionSharePercent = 40,
): PositionBalanceResult {
  const errors: string[] = [];
  const maxSharePercentBySet: Record<string, number> = {};

  for (const [setCode, positions] of Object.entries(correctPositionsPerSet)) {
    const total = positions.length;
    if (total === 0) {
      maxSharePercentBySet[setCode] = 0;
      continue;
    }

    const counts: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0 };
    for (const p of positions) {
      counts[p] = (counts[p] || 0) + 1;
    }

    const maxCount = Math.max(...Object.values(counts));
    const maxShare = Number(((maxCount / total) * 100).toFixed(2));
    maxSharePercentBySet[setCode] = maxShare;

    if (total >= 20 && maxShare > maxSinglePositionSharePercent) {
      errors.push(
        `Set ${setCode}: max correct-position share ${maxShare}% exceeds limit ${maxSinglePositionSharePercent}%`,
      );
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    maxSharePercentBySet,
  };
}

export function generateOptionShuffledSets(params: {
  questions: readonly ShuffleQuestionInput[];
  setCodes: readonly string[];
  baseAsSetA: boolean;
  seedHex: string;
  maxSinglePositionSharePercent?: number;
  maxAttempts?: number;
  customLockPatterns?: readonly string[];
}): {
  success: boolean;
  attemptsUsed: number;
  assignmentsByQuestionId: Record<string, Record<string, SetOptionAssignment>>;
  lockedCount: number;
  notApplicableCount: number;
  balanceCheck: PositionBalanceResult;
  errors: string[];
} {
  const {
    questions,
    setCodes,
    baseAsSetA,
    seedHex,
    maxSinglePositionSharePercent = 40,
    maxAttempts = 100,
    customLockPatterns = [],
  } = params;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const assignmentsByQuestionId: Record<string, Record<string, SetOptionAssignment>> = {};
    const fourOptPositionsPerSet: Record<string, number[]> = {};
    for (const sc of setCodes) fourOptPositionsPerSet[sc] = [];

    let lockedCount = 0;
    let notApplicableCount = 0;

    for (const q of questions) {
      const perms = assignOptionPermutationsForQuestion(
        q,
        setCodes,
        baseAsSetA,
        seedHex,
        attempt,
        customLockPatterns,
      );
      assignmentsByQuestionId[q.id] = perms;

      const firstSet = perms[setCodes[0]];
      if (firstSet?.locked) lockedCount++;
      if (firstSet?.notApplicable) notApplicableCount++;

      if (q.type === 'MCQ_SINGLE' && q.options.length === 4) {
        for (const sc of setCodes) {
          const pos = perms[sc]?.correctPosition;
          if (pos !== null && pos !== undefined) {
            fourOptPositionsPerSet[sc].push(pos);
          }
        }
      }
    }

    const balanceCheck = checkPositionBalance(
      fourOptPositionsPerSet,
      maxSinglePositionSharePercent,
    );
    if (balanceCheck.valid) {
      return {
        success: true,
        attemptsUsed: attempt + 1,
        assignmentsByQuestionId,
        lockedCount,
        notApplicableCount,
        balanceCheck,
        errors: [],
      };
    }
  }

  return {
    success: false,
    attemptsUsed: maxAttempts,
    assignmentsByQuestionId: {},
    lockedCount: 0,
    notApplicableCount: 0,
    balanceCheck: { valid: false, errors: ['POSITION_BALANCE_RETRY_EXHAUSTED'], maxSharePercentBySet: {} },
    errors: [`POSITION_BALANCE_RETRY_EXHAUSTED: could not satisfy balance in ${maxAttempts} attempts`],
  };
}
