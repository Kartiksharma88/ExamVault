# ExamVault Question-Intake Redesign — Verification Report

Generated: 2026-12-14

## 1. Automated Verification Summary

| Criterion | Exact Command | Result | Notes |
|---|---|---|---|
| **Roles & Removal**: `REVIEWER` & `MODERATOR` roles, modules, UI removed; historical data preserved | `pnpm --filter @examvault/api test -- test/role-removal.spec.ts` | **PASS** (4/4) | `00007_remove_reviewer_moderator/migration.sql` disables legacy accounts & adds `approval_path = 'LEGACY_HUMAN'`. |
| **Registration & Documents**: Field validation, magic-byte check, rate limits, email verification, no enumeration, ADMIN-only short-lived doc links + audit, retention cleanup | `pnpm --filter @examvault/api test -- test/examiner-registration.spec.ts` | **PASS** (6/6) | Uses mocked Prisma & in-memory object store fallback in unit test. |
| **Verification & Selection**: VERIFIED required, two-admin selection, 403 on unselected/inactive subject | `pnpm --filter @examvault/api test -- test/examiner-selection.spec.ts` | **PASS** (1/1) | Verified at service level; live HTTP/DB test documented below. |
| **Share Caps, Readiness & Buckets (Pure)**: Worked examples (45, 10, 5%->22/20; 10%->45/10; R=500->25), paper caps (2/9, 4/18), readiness gate, exhaustive 4-bucket mapping | `pnpm --filter @examvault/shared test` | **PASS** (46/46 across 9 suites) | Includes `cap-readiness.spec.ts`, `bank-buckets.spec.ts`, `intake-decision.spec.ts`, `paper-validator.spec.ts`, `csv-golden.spec.ts`. |
| **Submission Transaction & Slot Accounting**: 403 without assignment, 409 gate not OPEN, 46th rejected, 2 concurrent for 1 slot -> 1 success, attempt/rate limits, retire guard | `pnpm --filter @examvault/api test -- test/submission-caps.spec.ts` | **PASS** (5/5) | Serialized row-lock simulated in mock `$transaction`. |
| **AI Gateway Isolation**: Bearer auth, `MockProvider` zero plaintext logs, pinned model enforcement, `LOCAL` no-outbound-network, `HOSTED` rejected, prompt-injection delimiter defense, kill switch | `pnpm --filter @examvault/ai-gateway test` | **PASS** (7/7) | `docker-compose.yml` places `ai-gateway` on `internal_net` only. |
| **AI Intake Pipeline & Eligibility**: `decideIntake` rules, key never sent to gateway, `KEY_MISMATCH` feedback, `HOLD` on kill switch/invalid JSON, idempotency on retry, tampered/unapproved eligibility rejected | `pnpm --filter @examvault/api test -- test/ai-intake-pipeline.spec.ts` | **PASS** (4/4) | `00008_intake_redesign/migration.sql` enforces `AI_REVIEW -> APPROVED` trigger in PostgreSQL. |
| **Calibration Gate & Harness**: 95% Wilson CI, two-admin approval, threshold check, closes on digest/template change, `ai:calibrate` synthetic report | `pnpm --filter @examvault/api test -- test/calibration-gate.spec.ts` & `pnpm ai:calibrate` | **PASS** (3/3) | Outputs `docs/calibration-report.{json,md,csv}` (SYNTHETIC fixture). |
| **CP-SAT Author Caps & Quarantine**: 100-paper property test (`limit_section <= 2`, `limit_paper <= 9`), `AUTHOR_DIVERSITY` INFEASIBLE diagnostic, validator violation catch, two-admin quarantine + sealed paper count | `$env:PYTHONPATH="apps/paper-selector"; python -m unittest test_author_caps` & `pnpm --filter @examvault/api test -- test/readiness-quarantine.spec.ts` | **PASS** (2/2 Python + 2/2 API) | — |
| **Full Workspace Test Suite & Typecheck** | `pnpm test` & `pnpm lint` | **PASS** | All 9 workspace projects typecheck cleanly and all Jest suites pass (API: 15/15 suites, 88/88 tests). |

---

## 2. Checks Not Executed in This Environment (Manual Commands & Expected Output)

The following could not be executed in this sandbox because `docker`, `psql`, a running PostgreSQL/MinIO/local-LLM instance, and a headless browser runtime were not started:

1. **PostgreSQL Migrations & Seed Data (`00007` and `00008` triggers, `eligible_question_versions` view, 4x480 synthetic seed)**:
   - Command:
     ```bash
     docker compose up -d postgres minio originality-service
     pnpm db:migrate
     pnpm db:seed
     ```
   - Expected output: Migrations `00007_remove_reviewer_moderator` and `00008_intake_redesign` apply cleanly; `Seed complete: 3 admins, 28 verified examiners, 4x480=1920 synthetic approved questions.`

2. **Real Local Model (`LocalProvider` / Ollama) Verification**:
   - See [docs/local-ai-manual-tests.md](file:///c:/Users/G.P.Tech.%20Solutions/Desktop/ExamVault/docs/local-ai-manual-tests.md) for the full step-by-step checklist.

3. **Playwright End-to-End Flow**:
   - Command:
     ```bash
     docker compose up -d
     pnpm test:e2e
     ```
   - Expected output: All E2E specs pass with `MockProvider` (registration -> verification -> two-admin selection -> submission -> approval/feedback/revision -> paper generation -> custodian CSV download).

4. **Full 500-Paper Leak-Exposure Evaluation (`pnpm eval:leak`)**:
   - Smoke run `pnpm eval:leak 20 10` **PASSED** (54s, wrote `docs/leak-exposure-report.md` and `docs/leak-exposure-report.csv`).
   - Full 500 ON / 500 OFF + 4×100 sweep command:
     ```bash
     pnpm eval:leak
     ```
   - Expected output: Overwrites `docs/leak-exposure-report.md` and `docs/leak-exposure-report.csv` with full 500-paper ON/OFF and cap-sweep (3%, 5%, 10%, 20%) metrics (~12–14 min).
