# Local AI & Browser Manual Verification Guide

Because this automated session did not run a live Ollama local LLM instance, Docker Compose stack, or live Playwright browser against a running Postgres/API server, follow these exact steps to verify those components manually:

## 1. Local Ollama Model Verification (`AI_VARIANTS`)
1. Start Ollama locally with a pinned model (e.g. `qwen2.5:3b`) and set in `.env`:
   - `AI_LOCAL_ENABLED=true`
   - `AI_LOCAL_BASE_URL=http://127.0.0.1:11434`
   - `AI_LOCAL_MODEL_ID=qwen2.5:3b`
   - `AI_LOCAL_MODEL_VERSION=<pinned-digest>`
2. Run the calibration harness on a verified dataset:
   ```bash
   pnpm variants:calibrate -- --dataset path/to/verified-dataset.json
   ```
   **Expected output**: JSON calibration report per subject with `isSynthetic: false`, 95% Wilson intervals for `badVariantAcceptance` and `falseRejectRate`, and `avgSecondsPerVariant`.

## 2. Database Migration & End-to-End API + Playwright
1. Start PostgreSQL & services (`docker compose up -d` or local Postgres) and apply migration `00009_set_variant_modes`:
   ```bash
   pnpm db:migrate
   pnpm db:seed
   ```
2. Start API, ai-gateway, originality-service, and web app:
   ```bash
   pnpm dev
   ```
3. Run Playwright E2E tests:
   ```bash
   pnpm test:e2e
   ```
   **Expected output**: Two admins propose & approve 4-set papers for `ORDER_SHUFFLE`, `ORDER_AND_OPTION_SHUFFLE`, and `AI_VARIANTS` (with `MockProvider`), verify numbers-only status, release, and download per-set CSVs.
