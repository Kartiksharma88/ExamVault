import {
  validateAssembledSets,
  AssembledSetQuestion,
  AssembledSetsValidationInput,
} from '../set-validator';

describe('Independent Set Validator (Milestone d)', () => {
  function makeBaseQuestions(count = 20): AssembledSetQuestion[] {
    return Array.from({ length: count }, (_, idx) => ({
      versionId: `ver-${idx + 1}`,
      questionId: `q-${idx + 1}`,
      setItemId: `itemA-${idx + 1}`,
      sectionCode: 'PHY',
      position: idx + 1,
      type: idx === count - 1 ? 'INTEGER' : 'MCQ_SINGLE',
      marks: 4,
      negativeMarks: 1,
      authorHandle: `auth-${idx}`,
      linkGroupId: idx === 0 || idx === 1 ? 'grp-1' : null,
      optionOrderLocked: idx === 2,
      stem: `Question ${idx + 1} stem`,
      options:
        idx === count - 1
          ? []
          : [
              { label: '1', text: `OptA-${idx + 1}` },
              { label: '2', text: `OptB-${idx + 1}` },
              { label: '3', text: `OptC-${idx + 1}` },
              { label: '4', text: idx === 2 ? 'All of the above' : `OptD-${idx + 1}` },
            ],
      correctKey: idx === count - 1 ? '42' : String((idx % 4) + 1),
    }));
  }

  it('passes valid ORDER_SHUFFLE sets', () => {
    const base = makeBaseQuestions(20);
    // Reverse unit order for set B (keeping grp-1 [ver-1, ver-2] together!)
    const setB = [
      ...base.slice(2).reverse(),
      base[0],
      base[1],
    ].map((q, idx) => ({ ...q, position: idx + 1, setItemId: `itemB-${idx + 1}` }));

    const input: AssembledSetsValidationInput = {
      variantMode: 'ORDER_SHUFFLE',
      baseAsSetA: true,
      minPositionChangePercent: 70,
      maxSinglePositionSharePercent: 40,
      baseQuestions: base,
      sets: { A: base, B: setB },
    };

    const res = validateAssembledSets(input);
    expect(res.valid).toBe(true);
    expect(res.errors).toEqual([]);
  });

  it('catches option order changed in ORDER_SHUFFLE', () => {
    const base = makeBaseQuestions(20);
    const setB = [...base.slice(2).reverse(), base[0], base[1]].map((q, idx) => ({
      ...q,
      position: idx + 1,
      setItemId: `itemB-${idx + 1}`,
      options: idx === 1 ? [...q.options].reverse() : q.options,
    }));

    const res = validateAssembledSets({
      variantMode: 'ORDER_SHUFFLE',
      baseAsSetA: true,
      minPositionChangePercent: 70,
      maxSinglePositionSharePercent: 40,
      baseQuestions: base,
      sets: { A: base, B: setB },
    });
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.includes('options must remain identical'))).toBe(true);
  });

  it('catches split linked block', () => {
    const base = makeBaseQuestions(20);
    const setB = [
      base[0],
      base[5], // splits grp-1!
      base[1],
      ...base.slice(2, 5),
      ...base.slice(6),
    ].map((q, idx) => ({ ...q, position: idx + 1, setItemId: `itemB-${idx + 1}` }));

    const res = validateAssembledSets({
      variantMode: 'ORDER_SHUFFLE',
      baseAsSetA: true,
      minPositionChangePercent: 10,
      maxSinglePositionSharePercent: 40,
      baseQuestions: base,
      sets: { A: base, B: setB },
    });
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.includes('linked group'))).toBe(true);
  });

  it('catches tampered answer key by re-deriving from option text', () => {
    const base = makeBaseQuestions(20);
    const setB = [...base.slice(2).reverse(), base[0], base[1]].map((q, idx) => ({
      ...q,
      position: idx + 1,
      setItemId: `itemB-${idx + 1}`,
      correctKey: q.type === 'MCQ_SINGLE' && q.versionId === 'ver-4' ? '99' : q.correctKey,
    }));

    const res = validateAssembledSets({
      variantMode: 'ORDER_SHUFFLE',
      baseAsSetA: true,
      minPositionChangePercent: 70,
      maxSinglePositionSharePercent: 40,
      baseQuestions: base,
      sets: { A: base, B: setB },
    });
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.includes('Answer key mismatch'))).toBe(true);
  });

  it('catches locked question options shuffled in ORDER_AND_OPTION_SHUFFLE', () => {
    const base = makeBaseQuestions(20);
    const setB = [...base.slice(2).reverse(), base[0], base[1]].map((q, idx) => {
      if (q.versionId === 'ver-3') {
        return {
          ...q,
          position: idx + 1,
          setItemId: `itemB-${idx + 1}`,
          options: [...q.options].reverse(),
          correctKey: '1',
        };
      }
      return { ...q, position: idx + 1, setItemId: `itemB-${idx + 1}` };
    });

    const res = validateAssembledSets({
      variantMode: 'ORDER_AND_OPTION_SHUFFLE',
      baseAsSetA: true,
      minPositionChangePercent: 70,
      maxSinglePositionSharePercent: 40,
      baseQuestions: base,
      sets: { A: base, B: setB },
    });
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.includes('locked'))).toBe(true);
  });
});
