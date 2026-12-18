import {
  VariantMode,
  OptionItem,
  isOptionOrderLocked,
  rederiveKeyByOptionText,
  checkOrderSets,
  checkPositionBalance,
  groupLinkedUnits,
  LinkedUnit,
} from './set-variants';

export interface AssembledSetQuestion {
  versionId: string;
  questionId: string;
  setItemId: string;
  sectionCode: string;
  position: number;
  type: 'MCQ_SINGLE' | 'MCQ_MULTI' | 'INTEGER';
  marks: number;
  negativeMarks: number;
  authorHandle?: string;
  linkGroupId?: string | null;
  optionOrderLocked?: boolean;
  stem: string;
  options: OptionItem[];
  correctKey: string;
  isVariant?: boolean;
  isFallback?: boolean;
}

export interface AssembledSetsValidationInput {
  variantMode: VariantMode;
  baseAsSetA: boolean;
  minPositionChangePercent: number;
  maxSinglePositionSharePercent: number;
  customLockPatterns?: string[];
  baseQuestions: AssembledSetQuestion[];
  sets: Record<string, AssembledSetQuestion[]>;
  paperAuthorCapLimit?: number;
  sectionAuthorCapLimit?: number;
}

export interface SetValidationReport {
  valid: boolean;
  errors: string[];
  semanticCorrectnessNote?: string;
  metrics: {
    pairwiseOrderChanges: ReturnType<typeof checkOrderSets>['pairwiseChanges'];
    maxPositionShareBySet: Record<string, number>;
    lockedCount: number;
    linkedBlocksCount: number;
    notApplicableOptionShuffleCount: number;
  };
}

export function validateAssembledSets(
  input: AssembledSetsValidationInput,
): SetValidationReport {
  const errors: string[] = [];
  const baseByVersion = new Map<string, AssembledSetQuestion>();
  for (const bq of input.baseQuestions) {
    baseByVersion.set(bq.versionId, bq);
  }

  const baseSections = Array.from(new Set(input.baseQuestions.map((q) => q.sectionCode)));
  const baseUnitsBySection: Record<string, LinkedUnit<{ id: string; linkGroupId?: string | null }>[]> = {};
  let linkedBlocksCount = 0;

  for (const sec of baseSections) {
    const secQs = input.baseQuestions.filter((q) => q.sectionCode === sec);
    const units = groupLinkedUnits(
      secQs.map((q) => ({ id: q.versionId, linkGroupId: q.linkGroupId || null })),
    );
    baseUnitsBySection[sec] = units;
    linkedBlocksCount += units.filter((u) => u.linkGroupId !== null).length;
  }

  const setOrdersBySection: Record<
    string,
    Record<string, LinkedUnit<{ id: string; linkGroupId?: string | null }>[]>
  > = {};
  const fourOptPositionsBySet: Record<string, number[]> = {};
  let lockedCount = 0;
  let notApplicableCount = 0;

  const setCodes = Object.keys(input.sets);

  for (const setCode of setCodes) {
    const setQs = input.sets[setCode] || [];
    setOrdersBySection[setCode] = {};
    fourOptPositionsBySet[setCode] = [];

    if (setQs.length !== input.baseQuestions.length) {
      errors.push(
        `Set ${setCode}: question count (${setQs.length}) does not match base (${input.baseQuestions.length})`,
      );
      continue;
    }

    // Author cap check per set if limits provided
    if (input.paperAuthorCapLimit !== undefined) {
      const authorCounts = new Map<string, number>();
      for (const q of setQs) {
        if (q.authorHandle) {
          authorCounts.set(q.authorHandle, (authorCounts.get(q.authorHandle) || 0) + 1);
        }
      }
      for (const [handle, cnt] of authorCounts.entries()) {
        if (cnt > input.paperAuthorCapLimit) {
          errors.push(`Set ${setCode}: author ${handle} count (${cnt}) exceeds paper cap (${input.paperAuthorCapLimit})`);
        }
      }
    }

    // Check section boundaries and linked group contiguity
    let cursor = 0;
    for (const sec of baseSections) {
      const expectedSecCount = input.baseQuestions.filter((q) => q.sectionCode === sec).length;
      const slice = setQs.slice(cursor, cursor + expectedSecCount);
      cursor += expectedSecCount;

      if (slice.some((q) => q.sectionCode !== sec)) {
        errors.push(`Set ${setCode}: section ${sec} boundary violated`);
      }

      // Check linked groups stay contiguous and preserve relative order
      const seenGroups = new Set<string>();
      let prevGroup: string | null = null;
      const groupItemsSeen: Record<string, string[]> = {};

      for (const q of slice) {
        const gid = q.linkGroupId || null;
        if (gid) {
          if (gid !== prevGroup && seenGroups.has(gid)) {
            errors.push(`Set ${setCode} section ${sec}: linked group ${gid} is not contiguous`);
          }
          seenGroups.add(gid);
          groupItemsSeen[gid] = groupItemsSeen[gid] || [];
          groupItemsSeen[gid].push(q.versionId);
        }
        prevGroup = gid;
      }

      for (const [gid, ids] of Object.entries(groupItemsSeen)) {
        const expectedIds = input.baseQuestions
          .filter((q) => q.sectionCode === sec && q.linkGroupId === gid)
          .map((q) => q.versionId);
        if (JSON.stringify(ids) !== JSON.stringify(expectedIds)) {
          errors.push(`Set ${setCode} section ${sec}: linked group ${gid} internal order changed`);
        }
      }

      setOrdersBySection[setCode][sec] = groupLinkedUnits(
        slice.map((q) => ({ id: q.versionId, linkGroupId: q.linkGroupId || null })),
      );
    }

    // Per-question checks
    for (let i = 0; i < setQs.length; i++) {
      const sq = setQs[i];
      const baseQ = baseByVersion.get(sq.versionId);
      if (!baseQ) {
        errors.push(`Set ${setCode} pos ${i + 1}: unknown base versionId ${sq.versionId}`);
        continue;
      }

      if (input.variantMode === 'AI_VARIANTS') {
        const expectedBase = input.baseQuestions[i];
        if (sq.versionId !== expectedBase.versionId) {
          errors.push(
            `Set ${setCode} pos ${i + 1}: AI_VARIANTS must be position-aligned (expected ${expectedBase.versionId}, got ${sq.versionId})`,
          );
        }
      }

      if (sq.type !== baseQ.type || sq.marks !== baseQ.marks || sq.negativeMarks !== baseQ.negativeMarks) {
        errors.push(`Set ${setCode} pos ${i + 1}: type/marks mismatch with base`);
      }

      if (sq.type === 'INTEGER') {
        if (setCode === setCodes[0]) notApplicableCount++;
        if (String(sq.correctKey) !== String(baseQ.correctKey) && !sq.isVariant) {
          errors.push(`Set ${setCode} pos ${i + 1}: Answer key mismatch for INTEGER`);
        }
        continue;
      }

      if (sq.options.length !== baseQ.options.length) {
        errors.push(`Set ${setCode} pos ${i + 1}: option count mismatch`);
        continue;
      }

      // Duplicate options check
      const normOptTexts = sq.options.map((o) => o.text.normalize('NFKC').trim().toLowerCase());
      if (new Set(normOptTexts).size !== normOptTexts.length) {
        errors.push(`Set ${setCode} pos ${i + 1}: duplicate option text detected`);
      }

      if (input.variantMode === 'ORDER_SHUFFLE') {
        const sameOpts = sq.options.every((o, idx) => o.text === baseQ.options[idx]?.text);
        if (!sameOpts) {
          errors.push(`Set ${setCode} pos ${i + 1}: in ORDER_SHUFFLE options must remain identical to base`);
        }
      }

      const locked = isOptionOrderLocked(
        baseQ.options,
        Boolean(baseQ.optionOrderLocked),
        input.customLockPatterns || [],
      );
      if (locked) {
        if (setCode === setCodes[0]) lockedCount++;
        if (input.variantMode === 'ORDER_AND_OPTION_SHUFFLE') {
          const sameOpts = sq.options.every((o, idx) => o.text === baseQ.options[idx]?.text);
          if (!sameOpts) {
            errors.push(`Set ${setCode} pos ${i + 1}: locked question options were modified`);
          }
        }
      }

      // Independent answer-key re-derivation by option text (for non-AI-variant questions or fallback)
      if (!sq.isVariant || sq.isFallback) {
        const rederived = rederiveKeyByOptionText(
          sq.type,
          baseQ.options,
          baseQ.correctKey,
          sq.options,
        );
        if (rederived !== sq.correctKey) {
          errors.push(
            `Set ${setCode} pos ${i + 1}: Answer key mismatch (expected ${rederived}, got ${sq.correctKey})`,
          );
        }
      }

      if (sq.type === 'MCQ_SINGLE' && sq.options.length === 4) {
        const posNum = Number(sq.correctKey);
        if (Number.isInteger(posNum) && posNum >= 1 && posNum <= 4) {
          fourOptPositionsBySet[setCode].push(posNum);
        }
      }
    }
  }

  let pairwiseOrderChanges: ReturnType<typeof checkOrderSets>['pairwiseChanges'] = [];
  if (
    (input.variantMode === 'ORDER_SHUFFLE' || input.variantMode === 'ORDER_AND_OPTION_SHUFFLE') &&
    setCodes.length > 1
  ) {
    const orderCheck = checkOrderSets(
      baseUnitsBySection,
      setOrdersBySection,
      input.minPositionChangePercent,
    );
    pairwiseOrderChanges = orderCheck.pairwiseChanges;
    if (!orderCheck.valid) {
      errors.push(...orderCheck.errors);
    }
  }

  let maxPositionShareBySet: Record<string, number> = {};
  if (input.variantMode === 'ORDER_AND_OPTION_SHUFFLE') {
    const bal = checkPositionBalance(fourOptPositionsBySet, input.maxSinglePositionSharePercent);
    maxPositionShareBySet = bal.maxSharePercentBySet;
    if (!bal.valid) {
      errors.push(...bal.errors);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    semanticCorrectnessNote:
      input.variantMode === 'AI_VARIANTS'
        ? 'Deterministic validator verified structure, alignment, and recorded checks; semantic correctness of AI-generated variants cannot be proven deterministically.'
        : undefined,
    metrics: {
      pairwiseOrderChanges,
      maxPositionShareBySet,
      lockedCount,
      linkedBlocksCount,
      notApplicableOptionShuffleCount: notApplicableCount,
    },
  };
}
