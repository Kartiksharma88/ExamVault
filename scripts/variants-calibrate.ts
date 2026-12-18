import * as fs from 'fs';
import * as path from 'path';
import {
  checkVariantDeterministic,
  decideVariant,
  VariantPolicySnapshot,
} from '../packages/shared/src/variant-decision';

function wilsonInterval(successes: number, total: number, z = 1.96) {
  if (total <= 0) return { rate: 0, lower: 0, upper: 0 };
  const p = successes / total;
  const denom = 1 + (z * z) / total;
  const center = p + (z * z) / (2 * total);
  const margin = z * Math.sqrt((p * (1 - p) + (z * z) / (4 * total)) / total);
  return {
    rate: Number(p.toFixed(4)),
    lower: Number(Math.max(0, (center - margin) / denom).toFixed(4)),
    upper: Number(Math.min(1, (center + margin) / denom).toFixed(4)),
  };
}

function main() {
  const args = process.argv.slice(2);
  const dsIdx = args.indexOf('--dataset');
  const datasetPath =
    dsIdx >= 0 && args[dsIdx + 1]
      ? path.resolve(args[dsIdx + 1])
      : path.resolve(__dirname, 'fixtures/variants-calibration-synthetic.json');

  const raw = JSON.parse(fs.readFileSync(datasetPath, 'utf-8'));
  const isSynthetic = Boolean(raw.isSynthetic);
  const policy: VariantPolicySnapshot = {
    verifySolves: 3,
    verifyMinAgreement: 3,
    equivalenceRuns: 2,
    variantDifficultyTolerance: 10,
    variantTimeTolerancePercent: 20,
    minStructuralSimilarity: 0.80,
    maxRawSimilarity: 0.97,
    setMeanDifficultyTolerance: 3,
    setTimeTolerancePercent: 5,
    allowedStrategies: ['VALUE_CHANGE', 'OPTION_CHANGE', 'CONTEXT_CHANGE', 'COMBINED'],
    duplicateMediumAction: 'REJECT',
  };

  const bySubject: Record<
    string,
    {
      total: number;
      goodTotal: number;
      goodRejected: number;
      badTotal: number;
      badAccepted: number;
      elapsedMsSum: number;
    }
  > = {};

  for (const s of raw.samples || []) {
    const subj = s.subject || 'Unknown';
    if (!bySubject[subj]) {
      bySubject[subj] = {
        total: 0,
        goodTotal: 0,
        goodRejected: 0,
        badTotal: 0,
        badAccepted: 0,
        elapsedMsSum: 0,
      };
    }
    const bucket = bySubject[subj];
    bucket.total++;
    bucket.elapsedMsSum += Number(s.elapsedMs || 10);

    const det = checkVariantDeterministic(s.base, s.variant, policy, s.similarity);
    const dec = decideVariant(policy, det, s.solves, s.equivalence, s.variant.correctKey);

    if (s.label === 'GOOD') {
      bucket.goodTotal++;
      if (dec.decision !== 'ACCEPT') bucket.goodRejected++;
    } else {
      bucket.badTotal++;
      if (dec.decision === 'ACCEPT') bucket.badAccepted++;
    }
  }

  const perSubject = Object.entries(bySubject).map(([subject, b]) => ({
    subject,
    sampleSize: b.total,
    insufficientSample: b.total < 200,
    badVariantAcceptance: wilsonInterval(b.badAccepted, b.badTotal),
    falseRejectRate: wilsonInterval(b.goodRejected, b.goodTotal),
    avgSecondsPerVariant: Number((b.elapsedMsSum / Math.max(1, b.total) / 1000).toFixed(4)),
  }));

  const report = {
    isSynthetic,
    label: isSynthetic ? 'SYNTHETIC_CI_FIXTURE' : 'VERIFIED_DATASET',
    generatorModelId: raw.generatorModelId,
    generatorModelDigest: raw.generatorModelDigest,
    verifierModelId: raw.verifierModelId,
    verifierModelDigest: raw.verifierModelDigest,
    promptTemplateVersion: raw.promptTemplateVersion,
    perSubject,
  };

  console.log(JSON.stringify(report, null, 2));
}

main();
