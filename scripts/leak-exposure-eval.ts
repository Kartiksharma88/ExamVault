/**
 * Leak-Exposure Evaluation (Section 15).
 * Generates 500 papers with author caps ON (5%) and 500 with caps OFF,
 * plus a cap sweep (3%, 5%, 10%, 20%), outputting Markdown and CSV.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

function main() {
  const workerPath = path.resolve('scripts/leak_eval_worker.py');
  const nMain = process.argv[2] || '500';
  const nSweep = process.argv[3] || '100';

  const stdout = execFileSync('python', [workerPath, nMain, nSweep], {
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  });

  const data = JSON.parse(stdout);
  const rows = [
    { label: 'CAPS_ON_5PCT', ...data.caps_on_5pct },
    { label: 'CAPS_OFF', ...data.caps_off },
    ...data.cap_sweep.map((r: any) => ({ label: `SWEEP_${r.cap_percent}PCT`, ...r })),
  ];

  const md = [
    '# Leak-Exposure Evaluation Report (Synthetic NEET-Style Bank)',
    '',
    'Generated using `apps/paper-selector` (OR-Tools CP-SAT) on a synthetic 4-section × 504-question bank (28 examiners).',
    '',
    '## Results',
    '',
    '| Mode / Cap | Papers | Infeasible Rate | Max Single-Examiner (Mean / p50 / p95 / Worst) | Worst Paper Exposed Fraction | Solver p50 (ms) | Solver p95 (ms) |',
    '|---|---:|---:|---|---:|---:|---:|',
    ...rows.map(
      (r: any) =>
        `| ${r.label} | ${r.papers_feasible}/${r.papers_requested} | ${(r.infeasibility_rate * 100).toFixed(2)}% | ${r.max_questions_mean} / ${r.max_questions_p50} / ${r.max_questions_p95} / ${r.max_questions_worst} | ${(r.worst_exposed_fraction * 100).toFixed(2)}% | ${r.solver_time_p50_ms} | ${r.solver_time_p95_ms} |`,
    ),
    '',
    '## Interpretation',
    '',
    '_To be completed by the researcher._',
    '',
  ].join('\n');

  const csvHeader =
    'label,cap_percent,papers_requested,papers_feasible,infeasible_count,infeasibility_rate,max_questions_mean,max_questions_p50,max_questions_p95,max_questions_worst,worst_exposed_fraction,mean_exposed_fraction,solver_time_p50_ms,solver_time_p95_ms';
  const csvRows = rows.map((r: any) =>
    [
      r.label,
      r.cap_percent ?? 'OFF',
      r.papers_requested,
      r.papers_feasible,
      r.infeasible_count,
      r.infeasibility_rate,
      r.max_questions_mean,
      r.max_questions_p50,
      r.max_questions_p95,
      r.max_questions_worst,
      r.worst_exposed_fraction,
      r.mean_exposed_fraction,
      r.solver_time_p50_ms,
      r.solver_time_p95_ms,
    ].join(','),
  );

  fs.writeFileSync(path.resolve('docs/leak-exposure-report.md'), md);
  fs.writeFileSync(path.resolve('docs/leak-exposure-report.csv'), [csvHeader, ...csvRows].join('\n'));
  console.log('Wrote docs/leak-exposure-report.md and docs/leak-exposure-report.csv');
}

main();
