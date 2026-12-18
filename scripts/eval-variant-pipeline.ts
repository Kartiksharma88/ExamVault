import * as fs from 'fs';
import * as path from 'path';
import {
  checkVariantDeterministic,
  decideVariant,
  VariantPolicySnapshot,
} from '../packages/shared/src/variant-decision';

function main() {
  const fixturePath = path.resolve(__dirname, 'fixtures/variants-calibration-synthetic.json');
  const raw = JSON.parse(fs.readFileSync(fixturePath, 'utf-8'));

  const policy: VariantPolicySnapshot = {
    verifySolves: 3,
    verifyMinAgreement: 3,
    equivalenceRuns: 2,
    variantDifficultyTolerance: 10,
    variantTimeTolerancePercent: 20,
    minStructuralSimilarity: 0.8,
    maxRawSimilarity: 0.97,
    setMeanDifficultyTolerance: 3,
    setTimeTolerancePercent: 5,
    allowedStrategies: ['VALUE_CHANGE', 'OPTION_CHANGE', 'CONTEXT_CHANGE', 'COMBINED'],
    duplicateMediumAction: 'REJECT',
  };

  let total = 0;
  let goodTotal = 0;
  let goodRejected = 0;
  let badTotal = 0;
  let badAccepted = 0;
  let elapsedSum = 0;

  const perLabel: Record<string, { total: number; accepted: number; rejected: number; held: number }> = {};

  for (const s of raw.samples || []) {
    total++;
    elapsedSum += Number(s.elapsedMs || 10);
    const label = s.label || 'UNKNOWN';
    if (!perLabel[label]) perLabel[label] = { total: 0, accepted: 0, rejected: 0, held: 0 };
    perLabel[label].total++;

    const det = checkVariantDeterministic(s.base, s.variant, policy, s.similarity);
    const dec = decideVariant(policy, det, s.solves, s.equivalence, s.variant.correctKey);

    if (dec.decision === 'ACCEPT') perLabel[label].accepted++;
    else if (dec.decision === 'REJECT') perLabel[label].rejected++;
    else perLabel[label].held++;

    if (label === 'GOOD') {
      goodTotal++;
      if (dec.decision !== 'ACCEPT') goodRejected++;
    } else {
      badTotal++;
      if (dec.decision === 'ACCEPT') badAccepted++;
    }
  }

  const avgSec = Number((elapsedSum / Math.max(1, total) / 1000).toFixed(4));
  const csvHeader = 'label,total,accepted,rejected,held';
  const csvLines = Object.entries(perLabel).map(
    ([label, v]) => `${label},${v.total},${v.accepted},${v.rejected},${v.held}`,
  );
  fs.writeFileSync(path.resolve(__dirname, '../docs/eval-variant-pipeline.csv'), [csvHeader, ...csvLines].join('\n'));

  const md = `# Variant Pipeline Evaluation (Synthetic MockProvider Fixtures)

- **Total samples**: ${total}
- **Faulty variants accepted**: ${badAccepted} / ${badTotal}
- **Good variants rejected**: ${goodRejected} / ${goodTotal}
- **Average time per variant (s)**: ${avgSec}

| Fixture Label | Total | Accepted | Rejected | Held |
| --- | ---: | ---: | ---: | ---: |
${Object.entries(perLabel)
  .map(([label, v]) => `| ${label} | ${v.total} | ${v.accepted} | ${v.rejected} | ${v.held} |`)
  .join('\n')}

## Interpretation
*(To be completed by the researcher.)*
`;
  fs.writeFileSync(path.resolve(__dirname, '../docs/eval-variant-pipeline.md'), md);
  console.log(JSON.stringify({ total, badAccepted, badTotal, goodRejected, goodTotal, avgSec }, null, 2));
}

main();
