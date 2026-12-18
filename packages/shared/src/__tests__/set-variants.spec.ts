import {
  SHUFFLE_ALG_ID,
  SHUFFLE_ALG_VERSION,
  seededFisherYates,
  computeSetItemId,
  groupLinkedUnits,
  flattenUnits,
  validateSectionShuffleable,
  isOptionOrderLocked,
  remapKeyByOrder,
  remapKeyByOptions,
  rederiveKeyByOptionText,
  checkOrderSets,
  generateOrderShuffledSets,
  assignOptionPermutationsForQuestion,
  checkPositionBalance,
  generateOptionShuffledSets,
  ShuffleQuestionInput,
} from '../set-variants';

describe('Set Variants Pure Functions (Milestone b)', () => {
  const seedHex = 'a'.repeat(64);
  const kPaper = Buffer.from('b'.repeat(64), 'hex');

  describe('Seeded Fisher-Yates & Item IDs', () => {
    it('exposes algorithm id and version', () => {
      expect(SHUFFLE_ALG_ID).toBe('HMAC_SHA256_FISHER_YATES_REJECTION');
      expect(SHUFFLE_ALG_VERSION).toBe('1.0.0');
    });

    it('is deterministic for identical seed and domain', () => {
      const items = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
      const a = seededFisherYates(items, seedHex, 'order|B|PHY');
      const b = seededFisherYates(items, seedHex, 'order|B|PHY');
      expect(a).toEqual(b);
      expect(a).not.toEqual(items);
    });

    it('produces independent permutations for different domains', () => {
      const items = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
      const orderPerm = seededFisherYates(items, seedHex, 'order|B|PHY');
      const optionPerm = seededFisherYates(items, seedHex, 'option|B|item1');
      expect(orderPerm).not.toEqual(optionPerm);
    });

    it('computes 16-hex-char set item_id pseudonyms deterministically', () => {
      const id1 = computeSetItemId(kPaper, 'paper-1', 'A', 'ver-1', '');
      const id2 = computeSetItemId(kPaper, 'paper-1', 'A', 'ver-1', '');
      const idB = computeSetItemId(kPaper, 'paper-1', 'B', 'ver-1', '');
      const idVar = computeSetItemId(kPaper, 'paper-1', 'B', 'ver-1', 'hash123');
      expect(id1).toMatch(/^[0-9a-f]{16}$/);
      expect(id1).toBe(id2);
      expect(id1).not.toBe(idB);
      expect(idB).not.toBe(idVar);
    });
  });

  describe('Linked Question Blocks', () => {
    it('groups questions sharing link_group_id into contiguous blocks preserving relative order', () => {
      const items = [
        { id: 'q1', linkGroupId: null },
        { id: 'q2', linkGroupId: 'grp-1' },
        { id: 'q3', linkGroupId: null },
        { id: 'q4', linkGroupId: 'grp-1' },
        { id: 'q5', linkGroupId: 'grp-2' },
        { id: 'q6', linkGroupId: 'grp-2' },
      ];
      const units = groupLinkedUnits(items);
      expect(units).toHaveLength(4);
      expect(units.find((u) => u.unitId === 'grp-1')?.items.map((i) => i.id)).toEqual(['q2', 'q4']);
      expect(units.find((u) => u.unitId === 'grp-2')?.items.map((i) => i.id)).toEqual(['q5', 'q6']);
      expect(flattenUnits(units).map((i) => i.id)).toEqual(['q1', 'q2', 'q4', 'q3', 'q5', 'q6']);
    });

    it('rejects sections with fewer than 2 units as non-shuffleable', () => {
      const oneGroup = groupLinkedUnits([
        { id: 'q1', linkGroupId: 'grp-1' },
        { id: 'q2', linkGroupId: 'grp-1' },
      ]);
      const check = validateSectionShuffleable(oneGroup);
      expect(check.shuffleable).toBe(false);
      expect(check.reason).toContain('fewer than 2 units');
    });
  });

  describe('isOptionOrderLocked (table-driven)', () => {
    const cases: Array<{
      name: string;
      options: Array<{ text: string }>;
      flag?: boolean;
      custom?: string[];
      expected: boolean;
    }> = [
      { name: 'normal numeric options', options: [{ text: '3.14' }, { text: '1' }, { text: '0' }, { text: '4' }], expected: false },
      { name: 'examiner flag true', options: [{ text: 'A' }, { text: 'B' }], flag: true, expected: true },
      { name: 'All of the above', options: [{ text: 'X' }, { text: 'All of the above' }], expected: true },
      { name: 'None of the above', options: [{ text: 'X' }, { text: 'None of the above' }], expected: true },
      { name: 'Both of the above', options: [{ text: 'X' }, { text: 'Both of the above' }], expected: true },
      { name: 'All of these', options: [{ text: 'X' }, { text: 'ALL OF THESE' }], expected: true },
      { name: 'None of these', options: [{ text: 'X' }, { text: 'none of these' }], expected: true },
      { name: 'Both (a) and (b)', options: [{ text: 'X' }, { text: 'Both (a) and (b)' }], expected: true },
      { name: 'Reference to (a)', options: [{ text: 'X' }, { text: 'Only (a)' }], expected: true },
      { name: 'Reference to (1) and (2)', options: [{ text: 'X' }, { text: 'Both (1) and (2)' }], expected: true },
      { name: 'Option 1 / Option A', options: [{ text: 'X' }, { text: 'Same as option 1' }], expected: true },
      { name: 'First / Last / Previous option', options: [{ text: 'X' }, { text: 'Previous option is wrong' }], expected: true },
      { name: 'Above / Below', options: [{ text: 'X' }, { text: 'Both above statements' }], expected: true },
      { name: 'Hindi उपरोक्त', options: [{ text: 'क' }, { text: 'उपरोक्त सभी' }], expected: true },
      { name: 'Hindi इनमें से कोई नहीं', options: [{ text: 'क' }, { text: 'इनमें से कोई नहीं' }], expected: true },
      { name: 'Hindi दोनों', options: [{ text: 'क' }, { text: 'क और ख दोनों' }], expected: true },
      { name: 'Transliterated a and b both', options: [{ text: 'X' }, { text: 'a and b both' }], expected: true },
      { name: 'Custom policy pattern', options: [{ text: 'X' }, { text: 'See choice Z' }], custom: ['choice z'], expected: true },
      { name: 'Unicode NFKC fullwidth', options: [{ text: 'X' }, { text: 'Ａｌｌ ｏｆ ｔｈｅ ａｂｏｖｅ' }], expected: true },
    ];

    it.each(cases)('$name -> $expected', ({ options, flag, custom, expected }) => {
      expect(isOptionOrderLocked(options, Boolean(flag), custom ?? [])).toBe(expected);
    });
  });

  describe('Key Remapping & 10,000-case Property Test', () => {
    it('remaps keys by order and by options accurately', () => {
      const baseOrder = ['q1', 'q2', 'q3'];
      const newOrder = ['q3', 'q1', 'q2'];
      const remapped = remapKeyByOrder(baseOrder, newOrder, { q1: '2', q2: '1|3', q3: '42' });
      expect(remapped).toEqual([
        { id: 'q3', position: 1, key: '42' },
        { id: 'q1', position: 2, key: '2' },
        { id: 'q2', position: 3, key: '1|3' },
      ]);

      const baseOpts = [
        { label: '1', text: '3.14' },
        { label: '2', text: '2.71' },
        { label: '3', text: '1.41' },
        { label: '4', text: '1.73' },
      ];
      const shuffledOpts = [baseOpts[2], baseOpts[0], baseOpts[3], baseOpts[1]];
      expect(remapKeyByOptions('MCQ_SINGLE', baseOpts, shuffledOpts, '1')).toBe('2');
      expect(rederiveKeyByOptionText('MCQ_SINGLE', baseOpts, '1', shuffledOpts)).toBe('2');

      expect(remapKeyByOptions('MCQ_MULTI', baseOpts, shuffledOpts, '1|4')).toBe('2|3');
      expect(rederiveKeyByOptionText('MCQ_MULTI', baseOpts, '1|4', shuffledOpts)).toBe('2|3');

      expect(remapKeyByOptions('INTEGER', [], [], '42')).toBe('42');
    });

    it('property test: 10,000 random questions and permutations match option-text rederivation', () => {
      for (let i = 0; i < 10000; i++) {
        const mod = i % 3;
        if (mod === 0) {
          const opts = [
            { label: '1', text: `opt-${i}-a` },
            { label: '2', text: `opt-${i}-b` },
            { label: '3', text: `opt-${i}-c` },
            { label: '4', text: `opt-${i}-d` },
          ];
          const baseKey = String((i % 4) + 1);
          const perm = seededFisherYates(opts, seedHex, `prop|${i}`);
          const remapped = remapKeyByOptions('MCQ_SINGLE', opts, perm, baseKey);
          const rederived = rederiveKeyByOptionText('MCQ_SINGLE', opts, baseKey, perm);
          expect(remapped).toBe(rederived);
          expect(perm[Number(remapped) - 1].text).toBe(opts[Number(baseKey) - 1].text);
        } else if (mod === 1) {
          const opts = [
            { label: '1', text: `mopt-${i}-1` },
            { label: '2', text: `mopt-${i}-2` },
            { label: '3', text: `mopt-${i}-3` },
            { label: '4', text: `mopt-${i}-4` },
          ];
          const baseKey = '1|3';
          const perm = seededFisherYates(opts, seedHex, `prop|${i}`);
          const remapped = remapKeyByOptions('MCQ_MULTI', opts, perm, baseKey);
          const rederived = rederiveKeyByOptionText('MCQ_MULTI', opts, baseKey, perm);
          expect(remapped).toBe(rederived);
        } else {
          const key = String(i * 7);
          expect(remapKeyByOptions('INTEGER', [], [], key)).toBe(key);
        }
      }
    });
  });

  describe('checkOrderSets & Worked Example (45 questions, 4 sets, 70%)', () => {
    it('enforces >= ceil(0.7 * 45) = 32 changed positions between any two sets', () => {
      const units = Array.from({ length: 45 }, (_, idx) => ({
        unitId: `u-${idx + 1}`,
        linkGroupId: null,
        items: [{ id: `q-${idx + 1}` }],
      }));
      const result = generateOrderShuffledSets({
        sectionUnits: { SEC1: units },
        setCodes: ['A', 'B', 'C', 'D'],
        baseAsSetA: true,
        seedHex,
        minPositionChangePercent: 70,
        maxAttempts: 100,
      });

      expect(result.success).toBe(true);
      expect(result.setOrdersBySection.A.SEC1.map((u) => u.unitId)).toEqual(units.map((u) => u.unitId));

      const check = checkOrderSets(
        { SEC1: units },
        result.setOrdersBySection,
        70,
      );
      expect(check.valid).toBe(true);
      for (const pair of check.pairwiseChanges) {
        expect(pair.changedPositions).toBeGreaterThanOrEqual(32);
      }
    });

    it('rejects identical section orders across sets', () => {
      const units = Array.from({ length: 5 }, (_, idx) => ({
        unitId: `u-${idx + 1}`,
        linkGroupId: null,
        items: [{ id: `q-${idx + 1}` }],
      }));
      const check = checkOrderSets(
        { SEC1: units },
        { A: { SEC1: units }, B: { SEC1: units } },
        70,
      );
      expect(check.valid).toBe(false);
      expect(check.errors[0]).toContain('identical');
    });
  });

  describe('Option Permutation & checkPositionBalance Worked Examples', () => {
    it('assigns distinct correct-answer positions for 4-option MCQ_SINGLE across 4 sets (base_as_set_a=true)', () => {
      const q: ShuffleQuestionInput = {
        id: 'q-pi',
        type: 'MCQ_SINGLE',
        options: [
          { label: '1', text: '3.00' },
          { label: '2', text: '3.14' },
          { label: '3', text: '2.71' },
          { label: '4', text: '1.41' },
        ],
        correctKey: '2',
        optionOrderLocked: false,
      };
      const perms = assignOptionPermutationsForQuestion(q, ['A', 'B', 'C', 'D'], true, seedHex, 0);
      expect(perms.A.correctPosition).toBe(2);
      const allPositions = ['A', 'B', 'C', 'D'].map((s) => perms[s].correctPosition);
      expect(new Set(allPositions).size).toBe(4);
      expect(allPositions.sort()).toEqual([1, 2, 3, 4]);
    });

    it('keeps All of the above locked in all sets', () => {
      const q: ShuffleQuestionInput = {
        id: 'q-locked',
        type: 'MCQ_SINGLE',
        options: [
          { label: '1', text: 'Option X' },
          { label: '2', text: 'Option Y' },
          { label: '3', text: 'Option Z' },
          { label: '4', text: 'All of the above' },
        ],
        correctKey: '4',
        optionOrderLocked: false,
      };
      const perms = assignOptionPermutationsForQuestion(q, ['A', 'B', 'C', 'D'], true, seedHex, 0);
      expect(perms.A.locked).toBe(true);
      expect(perms.B.permutation).toEqual([0, 1, 2, 3]);
      expect(perms.C.permutation).toEqual([0, 1, 2, 3]);
      expect(perms.D.permutation).toEqual([0, 1, 2, 3]);
    });

    it('enforces max_single_position_share_percent (40%) when >= 20 4-option MCQ_SINGLE questions', () => {
      const unbalanced = Array.from({ length: 20 }, () => 1);
      const failCheck = checkPositionBalance({ A: unbalanced }, 40);
      expect(failCheck.valid).toBe(false);

      const balanced = [
        ...Array(5).fill(1),
        ...Array(5).fill(2),
        ...Array(5).fill(3),
        ...Array(5).fill(4),
      ];
      const passCheck = checkPositionBalance({ A: balanced }, 40);
      expect(passCheck.valid).toBe(true);
    });

    it('generates balanced option shuffles across 4 sets for 24 questions', () => {
      const questions: ShuffleQuestionInput[] = Array.from({ length: 24 }, (_, idx) => ({
        id: `q-${idx}`,
        type: idx === 23 ? 'INTEGER' : idx === 22 ? 'MCQ_MULTI' : 'MCQ_SINGLE',
        options:
          idx === 23
            ? []
            : [
                { label: '1', text: `A-${idx}` },
                { label: '2', text: `B-${idx}` },
                { label: '3', text: `C-${idx}` },
                { label: '4', text: `D-${idx}` },
              ],
        correctKey: idx === 23 ? '42' : idx === 22 ? '1|3' : String((idx % 4) + 1),
        optionOrderLocked: false,
      }));
      const res = generateOptionShuffledSets({
        questions,
        setCodes: ['A', 'B', 'C', 'D'],
        baseAsSetA: true,
        seedHex,
        maxSinglePositionSharePercent: 40,
        maxAttempts: 100,
      });
      expect(res.success).toBe(true);
      expect(res.notApplicableCount).toBe(1);
    });
  });
});
