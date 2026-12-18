# ExamVault — Zero-Trust Examination Paper Generation Framework

> **End-to-End Cryptographic Examination Lifecycle**  
> Examiner onboarding & two-admin selection • Envelope-encrypted question authoring • Isolated originality screening • Local AI blind-solve intake & calibration gate • CP-SAT paper generation with author share caps • Shamir threshold release • Dual tamper-evident audit (Signed Hash Chain + External Witness & Hyperledger Fabric)

---

## Table of Contents

- [Architecture at a Glance](#architecture-at-a-glance)
- [Core Security & Workflow Capabilities](#core-security--workflow-capabilities)
- [Quickstart Setup](#quickstart-setup)
- [Synthetic Test Accounts](#synthetic-test-accounts)
- [Originality Engine & Past-Paper Corpus](#originality-engine--past-paper-corpus)
- [AI-Intake Redesign, Calibration & Share Caps](#ai-intake-redesign-calibration--share-caps)
- [Step 3: Audit Trail, Witness & Hyperledger Fabric](#step-3-audit-trail-witness--hyperledger-fabric)
- [Paper Generation & Threshold Release](#paper-generation--threshold-release)
- [Running Tests, Evaluations & Benchmarks](#running-tests-evaluations--benchmarks)
- [Documentation Index](#documentation-index)

---

## Architecture at a Glance

ExamVault is organized as a `pnpm` monorepo with strict network boundaries separating public/admin portals from confidential question processing:

| Component | Path | Stack / Port | Responsibility |
|---|---|---|---|
| **Web Portal** | `apps/web` | React 18, Vite (`5173` / Docker `80`) | Examiner, Admin, Custodian, and Auditor portals with KaTeX math rendering |
| **Core API** | `apps/api` | NestJS 10, Prisma, PostgreSQL 16 (`3001`) | Auth/TOTP MFA, envelope encryption, PgBoss queues, state machine, dual-admin controls |
| **Originality Service** | `apps/originality-service` | Python FastAPI (`8000`, `internal_net` only) | Dual-index (`BankIndex` RAM-only + `CorpusIndex` disk) MinHash LSH & TF-IDF similarity |
| **AI Gateway** | `apps/ai-gateway` | Node/TS (`8002`, `internal_net` only) | Isolated `MOCK` / `LOCAL` (Ollama) inference proxy with token budgets, rate limits & kill switch |
| **Paper Selector** | `apps/paper-selector` | Python FastAPI + OR-Tools CP-SAT (`internal_net`) | Metadata-only constraint solver enforcing blueprints, exclusion groups & author share caps |
| **External Witness** | `apps/witness-service` | Node/TS (`3005`) | Independent append-only service countersigning RFC 6962 Merkle checkpoints |
| **Fabric Network** | `blockchain/` | Hyperledger Fabric 2.5.11 LTS | 3-org consortium (`ExamBodyMSP`, `UniversityMSP`, `AuditorMSP`), 2-of-3 endorsement |
| **Shared Logic** | `packages/shared` | TypeScript | Pure cap/readiness/bucket functions and CSV formula-injection guards |
| **Audit Canonical** | `packages/audit-canonical` | TypeScript | RFC 8785 JCS canonicalization, SHA-256 forward chaining & RFC 6962 Merkle proofs |
| **Verifier CLI** | `packages/examvault-verify` | Node/TS CLI | Zero-business-logic offline/online auditor verification tool |

---

## Core Security & Workflow Capabilities

1. **Examiner Onboarding & Two-Admin Selection**
   - Faculty self-register via `/register` with academic credentials, specialization tags, conflict-of-interest declarations, and encrypted verification documents stored in MinIO.
   - Administrators verify applicants and assign subjects; selecting examiners for an exam cycle requires a two-admin proposal/approval workflow (`proposerId !== approverId`).
2. **Envelope-Encrypted Question Bank & Immutable State Machine**
   - Question stems, options, and answer keys are encrypted in separate AES-256-GCM envelopes using per-version ephemeral 256-bit data keys wrapped by `KeyProvider`, bound with `question_id:version_no` AAD.
   - PostgreSQL row-level triggers (`trg_question_versions_immutability`, `trg_question_versions_state_machine`, `trg_approvals_append_only`) reject illegal state transitions and direct SQL mutations.
   - Workflow states: `DRAFT` → `SUBMITTED` → `SCREENING` → `AI_REVIEW` → `APPROVED` (or `DUPLICATE_FLAGGED`, `REJECTED_DUPLICATE`, `REJECTED_BY_AI`, `WITHDRAWN`, `RETIRED`).
3. **Isolated Originality Screening & Live Advisory Feedback**
   - Sub-5ms candidate retrieval via inverted token index + MinHash LSH over LaTeX/Devanagari-normalized text and masked numbers.
   - **Probing protection**: Matches against unreleased `BankIndex` items are masked (`"Possible duplicate in the question bank"`), while public `CorpusIndex` matches reveal official past-paper citations.
4. **Local AI Blind-Solve Intake & Calibration Gate**
   - Zero hosted/cloud LLM calls: `ai-gateway` runs strictly on `internal_net` in `MOCK` or `LOCAL` (on-prem Ollama) mode.
   - Submitted questions undergo mechanical checks and 3 independent blind-solve passes (`min_key_agreement = 3`).
   - An exam cannot open intake until an AI calibration report (`pnpm ai:calibrate`) is imported by Admin 1 and approved by Admin 2, and the readiness gate (distinct examiners, share caps, bank targets) is satisfied.
5. **CP-SAT Paper Generation & Shamir Threshold Release**
   - `paper-selector` optimizes paper sets using **integer metadata only** (zero question text or answers).
   - Dual-admin approved papers are sealed with ephemeral keys ($K_{\text{paper}}$, $K_{\text{key}}$) split via Shamir Secret Sharing ($k$-of-$n$) and delivered to custodians using Libsodium `crypto_box_seal` (X25519).
   - Time-gated reconstruction (`releaseNotBefore`, `answerKeyNotBefore`) and automatic volatile memory wiping after the retention window.

---

## Quickstart Setup

### 1. Prerequisites
- **Node.js**: v20+ LTS (`node -v`)
- **pnpm**: v9+ (`npm install -g pnpm`)
- **Python**: 3.10+ (`python --version`)
- **Docker & Docker Compose**: (`docker compose version`)

### 2. Configure Environment
```bash
cp .env.example .env
```
*(Development defaults for `MASTER_KEY`, `AUDIT_SIGNING_KEY`, database credentials, and internal service tokens are pre-populated for local evaluation. Set `AI_PROVIDER_MODE=MOCK` for offline/CI runs without a local Ollama instance.)*

### 3. Install Dependencies & Start Infrastructure
```bash
pnpm install
pnpm docker:up
```

### 4. Apply Database Migrations & Seed NEET-UG Bank
Applies Prisma migrations, PostgreSQL immutability triggers, and eligibility views, then seeds the NEET-UG dataset:
```bash
pnpm db:migrate
pnpm db:seed
```
`pnpm db:seed` is idempotent and populates:
- **3 Administrators** (`admin`, `admin2`, `admin3`) with dual-control policy & selection workflows
- **1 Auditor** (`auditor@examvault.local`)
- **28 Verified Examiners** (`examiner1`–`examiner28`) across Physics (`PHY`), Chemistry (`CHE`), Botany (`BOT`), and Zoology (`ZOO`), plus sample `PENDING` and `REJECTED` applicants
- **1,920 Approved NEET-UG Questions** (480 per subject distributed round-robin across the 28 examiners to satisfy author share caps)
- **NEET-UG Reference Corpus** (2022–2024 sample items) and active exam blueprint/policies

### 5. Start Development Servers
```bash
pnpm dev
```

### 6. Open Application
- **Web Application**: [http://localhost:5173](http://localhost:5173) (or `http://localhost:80` via Docker)
- **API Swagger Docs**: [http://localhost:3001/api/docs](http://localhost:3001/api/docs)
- **MinIO Console**: [http://localhost:9001](http://localhost:9001) (`examvault_minio` / `examvault_minio_secret`)
- **MailCatcher UI**: [http://localhost:1080](http://localhost:1080)

---

## Synthetic Test Accounts

| Role | Email | Password | Capabilities & Boundaries |
|---|---|---|---|
| **ADMIN (1–3)** | `admin@examvault.local`, `admin2@examvault.local`, `admin3@examvault.local` | `Admin@ExamVault2024!` | Manage users, verify examiners, propose/approve policies, AI calibration, corpora, and paper generation (`proposerId !== approverId`). **403 Forbidden** on unreleased question content. |
| **EXAMINER (1–28)** | `examiner1@examvault.local` … `examiner28@examvault.local` | `Examiner@2024!pass` | Author encrypted questions with KaTeX & live originality checks, use AI author assist, view own submissions and intake decisions. |
| **AUDITOR** | `auditor@examvault.local` | `Auditor123!@#$` | Verify cryptographic audit chain, Merkle proofs, and signed approvals (`/audit/verify`). **403 Forbidden** on question content. |

*(Additional sample applicant profiles `applicant.pending@examvault.local` and `applicant.rejected@examvault.local` are seeded for testing the examiner verification console.)*

---

## Originality Engine & Past-Paper Corpus

- **Auto-Adapting Corpus Parser (`apps/api/src/corpus/corpus-parser.ts`)**: Supports standard 17-column RFC 4180 CSV, arbitrary 2-column/aliased CSVs (`stem`, `question`, `eng`, `subject`), embedded option extraction (`A.`–`D.`), and canonical JSON (`/corpus/paper-corpora/template/csv` and `/template/json`).
- **Streaming Validation & Bulk Ingestion**: Validates up to 25 MB / 200,000 questions before persistence, with duplicate resolution (`SKIP` / `KEEP`), background indexing, and step-up MFA decommissioning.
- **Dual-Index Separation**: `BankIndex` lives exclusively in volatile RAM (never written to disk); `CorpusIndex` persists public past-paper indices for fast startup.
- **CSV Formula-Injection Guard**: All CSV exports sanitize leading `=`, `+`, `-`, `@`, `\t`, and `\r` characters via `guardCsvCell` / `escapeCsvCell`.

---

## AI-Intake Redesign, Calibration & Share Caps

### Running Offline with `MockProvider`
Set `AI_PROVIDER_MODE=MOCK` in `.env` for deterministic offline testing and CI without GPU/Ollama dependencies.

### Connecting a Local Model & Running Calibration
1. Run an OpenAI-compatible local model (e.g., Ollama `qwen2.5:3b`) strictly on `internal_net` (no outbound internet, no published host ports).
2. Configure `.env`:
   ```env
   AI_PROVIDER_MODE=LOCAL
   AI_LOCAL_ENABLED=true
   AI_LOCAL_BASE_URL=http://ollama:11434
   AI_LOCAL_MODEL_ID=qwen2.5:3b
   AI_LOCAL_MODEL_VERSION=<pinned-digest>
   ```
3. Run the calibration harness against a licensed dataset ($\ge 200$ samples/subject; replace the synthetic fixture for production):
   ```bash
   pnpm ai:calibrate -- --dataset scripts/fixtures/synthetic-calibration-dataset.json
   ```
4. Import `docs/calibration-report.json` via `POST /ai/calibration/import` (Admin 1) and approve via `POST /ai/calibration/:id/approve` (Admin 2) to open the intake gate.

---

## Step 3: Audit Trail, Witness & Hyperledger Fabric

ExamVault compares two tamper-evident audit designs:
- **Design A (Hyperledger Fabric `2.5.11 LTS` + Fabric CA `1.5.12`)**: 3-org consortium (`ExamBodyMSP`, `UniversityMSP`, `AuditorMSP`), 3 Raft orderers, 2-of-3 endorsement policy, RFC 8785 canonicalization (`canonicalize: ^2.0.0`), and `audit-registry` TypeScript chaincode (`fabric-contract-api: ~2.5.8`).
- **Design B (Signed Hash Chain + External Witness)**: Forward-linked SHA-256 chain with Ed25519 signatures and RFC 6962 Merkle roots countersigned by `apps/witness-service` (`port 3005`).

### Operating Witness, Fabric, and Verifier CLI
```bash
# 1. Start External Witness (Design B)
cd apps/witness-service && pnpm build && pnpm start
# Health check: curl http://localhost:3005/health

# 2. Start Hyperledger Fabric (Design A - PowerShell or bash)
cd blockchain/scripts
./network.sh up && ./network.sh deployChaincode   # or .\network.ps1 up; .\network.ps1 deployChaincode

# 3. Run Independent Verifier CLI
cd packages/examvault-verify && pnpm build
node dist/cli.js --export /path/to/dataset-export.json --json
```

---

## Running Tests, Evaluations & Benchmarks

```bash
# Monorepo build, lint, unit & integration tests
pnpm build
pnpm lint
pnpm test

# End-to-end Playwright tests
pnpm test:e2e

# Originality evaluation harness (5,000 synthetic questions) & network isolation test
cd apps/originality-service
pip install -r requirements.txt
python evaluation_harness.py
python test_isolation.py

# Leak-exposure evaluation (500 papers cap ON vs OFF + 3%/5%/10%/20% cap sweep)
pnpm eval:leak

# Step 3 Audit Experiments (Tamper Matrix, Performance, Failure Injection, Ops Complexity)
pnpm experiment:all
```

---

## Documentation Index

- [ARCHITECTURE.md](ARCHITECTURE.md) — System architecture, state machine, screening & AI-intake sequence diagrams
- [SECURITY.md](SECURITY.md) — Threat model, cryptographic design, DPDP Act compliance, and honest security limits
- [docs/intake-redesign-decisions.md](docs/intake-redesign-decisions.md) — Examiner selection, share caps, local AI & calibration decisions
- [docs/step3-architecture.md](docs/step3-architecture.md) & [docs/step3-decisions.md](docs/step3-decisions.md) — Dual-sink audit architecture and Fabric vs. Witness trade-offs
- [docs/step45-architecture.md](docs/step45-architecture.md) & [docs/step45-decisions.md](docs/step45-decisions.md) — CP-SAT paper generation & Shamir threshold release
- [docs/experiments/](docs/experiments/) — Empirical reports for Tamper Matrix, Performance, Failure Injection, and Ops Complexity
- [docs/verification-report.md](docs/verification-report.md), [docs/calibration-report.md](docs/calibration-report.md) & [docs/leak-exposure-report.md](docs/leak-exposure-report.md) — Verification, calibration, and leak-exposure results
- [openapi.json](openapi.json) — OpenAPI 3.0 specification

## Set Variant Modes (NONE, ORDER_SHUFFLE, ORDER_AND_OPTION_SHUFFLE, AI_VARIANTS)

- **Option 1 (`ORDER_SHUFFLE`)**: Same questions and same option order; only question order differs per set (HMAC-SHA256 Fisher-Yates with rejection sampling, linked-block preservation, >=70% pairwise change for sections >=10 units).
- **Option 2 (`ORDER_AND_OPTION_SHUFFLE`)**: Question order AND option order differ per set, respecting shuffle-lock detection ("All of the above", Hindi/transliterated equivalents, `option_order_locked`), `INTEGER` questions, and 40% correct-position balance.
- **Option 3 (`AI_VARIANTS`)**: Local AI (`ai-gateway`) generates similar variants at the same position, verified by deterministic checks, `comparePair`, blind solves with shuffled options, equivalence review, and set-level equivalence. Requires the variant calibration gate to be `OPEN`.

### Running Calibration & Evaluations Locally (MockProvider / Synthetic)
```bash
pnpm variants:calibrate
pnpm eval:shuffle
pnpm eval:variants
```

### Adding a Local Model & Running `variants:calibrate` on a Verified Dataset
1. Start local Ollama on `http://127.0.0.1:11434` with your pinned model digest (`AI_LOCAL_MODEL_ID`, `AI_LOCAL_MODEL_VERSION`).
2. Run `pnpm variants:calibrate -- --dataset path/to/verified-dataset.json`.
3. Import and approve the resulting report with two distinct admins via `POST /ai/variant-calibration/import` and `POST /ai/variant-calibration/:id/approve`.
