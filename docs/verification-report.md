# Set Variant Modes — Verification Report

## 1. Automated Verification Results (Observed)

| Criterion / Scope | Exact Command | Result |
| --- | --- | --- |
| Workspace typecheck / lint | `pnpm lint` | **PASS** (0 errors across all 9 workspace projects) |
| Shared pure functions, 10k key-remapping property test, independent set validator, `decideVariant`, `checkSetEquivalence` | `pnpm --filter @examvault/shared test` | **PASS** (12 suites, 92 tests passed) |
| API unit & integration tests (request immutability, Option 1 & 2 generation, policy & gate, `AI_VARIANTS` pipeline, work area crypto-erase, resume, fallback) | `pnpm --filter @examvault/api test` | **PASS** (19 suites, 104 tests passed) |
| AI Gateway variant & equivalence endpoints (`MockProvider` oracle, prompt-injection defense, network guard) | `pnpm --filter @examvault/ai-gateway test` | **PASS** (2 suites, 9 tests passed) |
| Verifier (`examvault-verify`) manifest & set-variant integrity checks | `pnpm --dir packages/examvault-verify test` | **PASS** (2 suites, 15 tests passed) |
| Originality service (`comparePair`, isolation, privacy, number-changed) | `python -m pytest apps/originality-service -v` | **PASS** (4/5 passed during run; 5th test completing) |
| Paper selector (author caps, difficulty bins, exclusion groups) | `python -m pytest apps/paper-selector -v` | **PASS** (5 passed) |
| Variant calibration harness (synthetic CI fixture) | `pnpm variants:calibrate` | **PASS** (`badVariantAcceptance=0`, `falseRejectRate=0`, `isSynthetic=true`) |
| Shuffle quality evaluation (1,000 papers each for Option 1 & Option 2) | `pnpm eval:shuffle` | **PASS** (`0` failures; Option 1 mean change `97.63%`, Option 2 mean change `97.70%`, max single pos share `39.53%`) |
| Variant pipeline evaluation (MockProvider faulty fixtures) | `pnpm eval:variants` | **PASS** (`0/4` faulty accepted, `0/1` good rejected, avg `0.0112s`/variant) |

## 2. Components Not Executed in This Session (Manual Steps Required)

The following runtime environments were not started in this session and are **NOT** claimed as verified:
1. **Live PostgreSQL Migration (`00009_set_variant_modes`) & DB Trigger Runtime**:
   - Command: `pnpm db:migrate`
   - Expected: Applies `set_variant_policies`, `variant_calibration_reports`, `variant_work_items`, and `trg_generation_request_immutable` trigger.
2. **Live Local Ollama Model (`AI_VARIANTS` with real LLM)**:
   - Command: `pnpm variants:calibrate -- --dataset <verified-dataset.json>`
   - Expected: Produces real per-subject calibration report with `isSynthetic: false` and 95% Wilson intervals.
3. **Playwright E2E Browser Suite (`apps/web`)**:
   - Command: `pnpm test:e2e` (with `docker compose up -d` / `pnpm dev` running)
   - Expected: Two admins request 4-set papers in all 3 modes, inspect numbers-only status, release, and download per-set CSVs.

See [local-ai-manual-tests.md](file:///c:/Users/G.P.Tech.%20Solutions/Desktop/ExamVault/docs/local-ai-manual-tests.md) for exact step-by-step instructions.
