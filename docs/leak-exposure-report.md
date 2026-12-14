# Leak-Exposure Evaluation Report (Synthetic NEET-Style Bank)

Generated using `apps/paper-selector` (OR-Tools CP-SAT) on a synthetic 4-section × 504-question bank (28 examiners).

## Results

| Mode / Cap | Papers | Infeasible Rate | Max Single-Examiner (Mean / p50 / p95 / Worst) | Worst Paper Exposed Fraction | Solver p50 (ms) | Solver p95 (ms) |
|---|---:|---:|---|---:|---:|---:|
| CAPS_ON_5PCT | 20/20 | 0.00% | 8 / 8 / 8 / 8 | 4.44% | 492.54 | 679.68 |
| CAPS_OFF | 20/20 | 0.00% | 11.05 / 11 / 12 / 12 | 6.67% | 335.62 | 790.71 |
| SWEEP_3PCT | 0/10 | 100.00% | 0 / 0 / 0 / 0 | 0.00% | 240.33 | 344.57 |
| SWEEP_5PCT | 10/10 | 0.00% | 8 / 8 / 8 / 8 | 4.44% | 478.3 | 521.67 |
| SWEEP_10PCT | 10/10 | 0.00% | 11.5 / 11 / 14.65 / 16 | 8.89% | 854.46 | 922.66 |
| SWEEP_20PCT | 10/10 | 0.00% | 11.3 / 11.5 / 13.1 / 14 | 7.78% | 1324.23 | 1450.77 |

## Interpretation

_To be completed by the researcher._
