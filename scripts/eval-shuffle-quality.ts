import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import {
  groupLinkedUnits,
  generateOrderShuffledSets,
  generateOptionShuffledSets,
  ShuffleQuestionInput,
} from '../packages/shared/src/set-variants';

function runMode(mode: 'ORDER_SHUFFLE' | 'ORDER_AND_OPTION_SHUFFLE', count: number) {
  const questions: ShuffleQuestionInput[] = Array.from({ length: 45 }, (_, i) => ({
    id: `q-${i + 1}`,
    type: i === 44 ? 'INTEGER' : i === 43 ? 'MCQ_MULTI' : 'MCQ_SINGLE',
    options:
      i === 44
        ? []
        : [
            { label: '1', text: `OptA-${i}` },
            { label: '2', text: `OptB-${i}` },
            { label: '3', text: `OptC-${i}` },
            { label: '4', text: i === 2 || i === 10 ? 'All of the above' : `OptD-${i}` },
          ],
    correctKey: i === 44 ? '42' : i === 43 ? '1|3' : String((i % 4) + 1),
    optionOrderLocked: i === 2 || i === 10,
  }));

  const units = groupLinkedUnits(
    questions.map((q, i) => ({
      id: q.id,
      linkGroupId: i === 0 || i === 1 ? 'grp-1' : i === 5 || i === 6 ? 'grp-2' : null,
    })),
  );

  let failures = 0;
  let orderRetriesSum = 0;
  let optionRetriesSum = 0;
  let minPairwiseChange = 100;
  let maxPairwiseChange = 0;
  let sumPairwiseChange = 0;
  let pairCount = 0;
  let maxPosShareObserved = 0;
  let lockedCount = 0;

  for (let p = 0; p < count; p++) {
    const seedHex = crypto.createHash('sha256').update(`eval-${mode}-${p}`).digest('hex');
    const orderRes = generateOrderShuffledSets({
      sectionUnits: { SEC1: units },
      setCodes: ['A', 'B', 'C', 'D'],
      baseAsSetA: true,
      seedHex,
      minPositionChangePercent: 70,
      maxAttempts: 100,
    });
    if (!orderRes.success) {
      failures++;
      continue;
    }
    orderRetriesSum += orderRes.attemptsUsed - 1;
    for (const pc of orderRes.check.pairwiseChanges) {
      const pct = (pc.changedPositions / pc.totalUnits) * 100;
      if (pct < minPairwiseChange) minPairwiseChange = pct;
      if (pct > maxPairwiseChange) maxPairwiseChange = pct;
      sumPairwiseChange += pct;
      pairCount++;
    }

    if (mode === 'ORDER_AND_OPTION_SHUFFLE') {
      const optRes = generateOptionShuffledSets({
        questions,
        setCodes: ['A', 'B', 'C', 'D'],
        baseAsSetA: true,
        seedHex,
        maxSinglePositionSharePercent: 40,
        maxAttempts: 100,
      });
      if (!optRes.success) {
        failures++;
        continue;
      }
      optionRetriesSum += optRes.attemptsUsed - 1;
      lockedCount = optRes.lockedCount;
      for (const share of Object.values(optRes.balanceCheck.maxSharePercentBySet)) {
        if (share > maxPosShareObserved) maxPosShareObserved = share;
      }
    }
  }

  return {
    mode,
    papers: count,
    failures,
    failureRate: Number((failures / count).toFixed(4)),
    meanPairwiseChangePct: Number((sumPairwiseChange / Math.max(1, pairCount)).toFixed(2)),
    minPairwiseChangePct: Number(minPairwiseChange.toFixed(2)),
    maxPairwiseChangePct: Number(maxPairwiseChange.toFixed(2)),
    maxSinglePosSharePct: mode === 'ORDER_AND_OPTION_SHUFFLE' ? maxPosShareObserved : null,
    lockedCount,
    linkedBlocksCount: 2,
    avgOrderRetries: Number((orderRetriesSum / count).toFixed(4)),
    avgOptionRetries: Number((optionRetriesSum / count).toFixed(4)),
  };
}

function main() {
  const r1 = runMode('ORDER_SHUFFLE', 1000);
  const r2 = runMode('ORDER_AND_OPTION_SHUFFLE', 1000);
  const rows = [r1, r2];

  const csvHeader = 'mode,papers,failures,failure_rate,mean_pairwise_change_pct,min_pairwise_change_pct,max_pairwise_change_pct,max_single_pos_share_pct,locked_count,linked_blocks_count,avg_order_retries,avg_option_retries';
  const csvLines = rows.map((r) =>
    [
      r.mode,
      r.papers,
      r.failures,
      r.failureRate,
      r.meanPairwiseChangePct,
      r.minPairwiseChangePct,
      r.maxPairwiseChangePct,
      r.maxSinglePosSharePct ?? '',
      r.lockedCount,
      r.linkedBlocksCount,
      r.avgOrderRetries,
      r.avgOptionRetries,
    ].join(','),
  );
  fs.writeFileSync(path.resolve(__dirname, '../docs/eval-shuffle-quality.csv'), [csvHeader, ...csvLines].join('\n'));

  const md = `# Shuffle Quality Evaluation (1,000 Papers per Mode)

| Mode | Papers | Failures | Mean Pairwise Change (%) | Min / Max Change (%) | Max Single Pos Share (%) | Locked | Linked Blocks | Avg Order Retries | Avg Option Retries |
| --- | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: |
| ${r1.mode} | ${r1.papers} | ${r1.failures} | ${r1.meanPairwiseChangePct} | ${r1.minPairwiseChangePct} / ${r1.maxPairwiseChangePct} | N/A | ${r1.lockedCount} | ${r1.linkedBlocksCount} | ${r1.avgOrderRetries} | ${r1.avgOptionRetries} |
| ${r2.mode} | ${r2.papers} | ${r2.failures} | ${r2.meanPairwiseChangePct} | ${r2.minPairwiseChangePct} / ${r2.maxPairwiseChangePct} | ${r2.maxSinglePosSharePct} | ${r2.lockedCount} | ${r2.linkedBlocksCount} | ${r2.avgOrderRetries} | ${r2.avgOptionRetries} |

## Interpretation
*(To be completed by the researcher.)*
`;
  fs.writeFileSync(path.resolve(__dirname, '../docs/eval-shuffle-quality.md'), md);
  console.log(JSON.stringify(rows, null, 2));
}

main();
