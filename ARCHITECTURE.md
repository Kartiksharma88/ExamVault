# ExamVault Architecture Document

## 1. System Overview

ExamVault is a zero-trust, end-to-end examination paper generation framework covering:
- **Examiner Onboarding & Two-Admin Selection** (`apps/api/src/examiners`)
- **Envelope-Encrypted Question Authoring & Originality Screening** (`apps/api/src/questions`, `apps/originality-service`)
- **Isolated Local AI Blind-Solve Intake & Calibration Gate** (`apps/api/src/ai`, `apps/ai-gateway`)
- **Metadata-Only CP-SAT Paper Generation & Shamir Threshold Release** (`apps/paper-selector`, `apps/api/src/generation`, `apps/api/src/release`)
- **Dual Tamper-Evident Audit Trail** (`apps/witness-service`, `blockchain/`, `packages/examvault-verify`)

```mermaid
graph TB
    subgraph "Frontend — apps/web (React 18 + Vite)"
        LOGIN["Login & Step-Up TOTP MFA"]
        REG["Examiner Self-Registration & Doc Upload"]
        DASH["Examiner Bank Dashboard"]
        EDITOR["LaTeX/KaTeX Question Editor + AI Assist"]
        ORIGINALITY_BAR["Live Originality Advisory Bar"]
        ADMIN_EX["Admin: Examiner Verification & 2-Admin Selection"]
        ADMIN_AI["Admin: AI Calibration & Readiness Gate"]
        ADMIN_POL["Admin: Dual-Control Policies & Share Caps"]
        ADMIN_CORPUS["Admin: Past-Paper Corpus Portal"]
        ADMIN_GEN["Admin: Paper Generation & Release"]
        CUSTODIAN["Custodian Portal: X25519 + Shamir Shares"]
        AUDITOR["Auditor Console: Hash Chain & Ledger Verifier"]
    end

    subgraph "Backend — apps/api (NestJS 10 REST API)"
        AUTH_MOD["Auth & Users: Argon2id + TOTP + CASL"]
        EX_MOD["Examiners: Verification & 2-Admin Selection"]
        QUESTIONS_MOD["Questions: Envelope Encryption & Caps"]
        ORIGINALITY_QUEUE["Screening Worker: PgBoss Queue"]
        AI_MOD["AI Intake & Calibration Gate"]
        POLICIES_MOD["Policies: Dual-Admin Rules"]
        CORPUS_MOD["Corpus: Auto-Adapting Parser & Bulk Import"]
        GEN_MOD["Generation & Release: Shamir + X25519 Seal"]
        CRYPTO_MOD["Crypto: AES-256-GCM + Ed25519 + KeyProvider"]
        AUDIT_MOD["Audit: Hash Chain + RFC 6962 Merkle + Outbox"]
    end

    subgraph "Isolated Internal Services (internal_net — Zero Outbound Internet)"
        ORIG_SVC["originality-service: FastAPI + MinHash LSH + TF-IDF"]
        AI_GW["ai-gateway: MOCK / LOCAL Ollama + Prompt Defense"]
        SELECTOR["paper-selector: FastAPI + OR-Tools CP-SAT Metadata Solver"]
    end

    subgraph "Storage & External Audit Sinks"
        POSTGRES[("PostgreSQL 16: Ciphertexts + Triggers + Views")]
        MINIO[("MinIO S3: Encrypted Diagrams & Examiner Docs")]
        WITNESS["witness-service: Append-Only Merkle Witness"]
        FABRIC["Hyperledger Fabric 2.5: 3-Org Consortium"]
    end

    LOGIN --> AUTH_MOD
    REG --> EX_MOD
    DASH --> QUESTIONS_MOD
    EDITOR --> QUESTIONS_MOD
    EDITOR --> ORIGINALITY_BAR
    ORIGINALITY_BAR --> ORIG_SVC
    ADMIN_EX --> EX_MOD
    ADMIN_AI --> AI_MOD
    ADMIN_POL --> POLICIES_MOD
    ADMIN_CORPUS --> CORPUS_MOD
    ADMIN_GEN --> GEN_MOD
    CUSTODIAN --> GEN_MOD
    AUDITOR --> AUDIT_MOD

    QUESTIONS_MOD --> ORIGINALITY_QUEUE
    ORIGINALITY_QUEUE --> ORIG_SVC
    ORIGINALITY_QUEUE --> AI_MOD
    AI_MOD --> AI_GW
    GEN_MOD --> SELECTOR
    GEN_MOD --> CRYPTO_MOD
    EX_MOD --> MINIO
    QUESTIONS_MOD --> MINIO
    AUDIT_MOD --> WITNESS
    AUDIT_MOD --> FABRIC
    AUTH_MOD --> POSTGRES
    QUESTIONS_MOD --> POSTGRES
    AUDIT_MOD --> POSTGRES
```

---

## 2. Question Version State Machine

All transitions are enforced in both NestJS application services and PostgreSQL triggers (`trg_question_versions_state_machine` + `question_state_transitions`). Direct SQL mutations or illegal state jumps are aborted at the database layer.

```mermaid
stateDiagram-v2
    [*] --> DRAFT: Author creates question

    DRAFT --> SUBMITTED: Author submits (atomic cap lock)
    SUBMITTED --> SCREENING: PgBoss auto-enqueues

    SCREENING --> AI_REVIEW: Originality check passes (NONE / LOW)
    SCREENING --> DUPLICATE_FLAGGED: Originality risk >= MEDIUM
    SCREENING --> REJECTED_DUPLICATE: Confirmed duplicate policy

    DUPLICATE_FLAGGED --> AI_REVIEW: Cleared with justification
    DUPLICATE_FLAGGED --> REJECTED_DUPLICATE: Duplicate confirmed

    AI_REVIEW --> APPROVED: Mechanical checks pass & 3/3 AI blind-solve agreement
    AI_REVIEW --> REJECTED_BY_AI: Mechanical failure or AI disagreement

    SUBMITTED --> WITHDRAWN: Author withdraws before screening completes
    APPROVED --> RETIRED: Superseded by revision or retired

    REJECTED_DUPLICATE --> [*]
    REJECTED_BY_AI --> [*]
    WITHDRAWN --> [*]
    RETIRED --> [*]
```

### Transition Matrix Summary

| Current State | Target State | Trigger / Actor | Condition / Guard |
|---|---|---|---|
| `DRAFT` | `SUBMITTED` | Author | Content & answer key encrypted; commitment saved; author cap lock checked |
| `SUBMITTED` | `SCREENING` | System | Auto-enqueued to PgBoss job queue |
| `SCREENING` | `AI_REVIEW` | System | Originality risk level `NONE` or `LOW` |
| `SCREENING` | `DUPLICATE_FLAGGED` | System | Originality risk level `MEDIUM`, `HIGH`, or `EXACT` |
| `DUPLICATE_FLAGGED` | `REJECTED_DUPLICATE` | System / Admin | Duplicate confirmed |
| `AI_REVIEW` | `APPROVED` | System (`AI_APPROVER`) | Mechanical checks pass, 3/3 unanimous blind-solve agreement, signed `ai_intake_approvals` record persisted |
| `AI_REVIEW` | `REJECTED_BY_AI` | System (`AI_APPROVER`) | Mechanical check failed or AI blind-solve agreement `< min_key_agreement` |
| `APPROVED` | `RETIRED` | System / Admin | Revision approved (`SUPERSEDED`) or question retired (`OUTDATED` / `FLAWED`) |
| `SUBMITTED` | `WITHDRAWN` | Author | Permitted before intake decision |

---

## 3. Screening & Local AI Blind-Solve Intake Sequence

Both `originality-service` and `ai-gateway` operate on `internal_net` (`internal: true`, zero outbound internet).

```mermaid
sequenceDiagram
    autonumber
    actor Examiner
    participant API as QuestionsService
    participant Queue as PgBoss Worker
    participant Orig as originality-service (FastAPI)
    participant AI as AiIntakeService / ai-gateway
    participant DB as PostgreSQL

    Examiner->>API: POST /questions/:id/submit
    API->>DB: Lock author cap & set status = 'SUBMITTED'
    API->>Queue: enqueue(versionId)
    API-->>Examiner: 200 OK (SUBMITTED)

    Queue->>DB: UPDATE question_versions SET status = 'SCREENING'
    Queue->>Orig: POST /check (internal token)
    Note over Orig: LaTeX/Devanagari normalize,<br/>RAM BankIndex + Disk CorpusIndex,<br/>MinHash LSH + TF-IDF + option scramble
    Orig-->>Queue: OriginalityReport { riskLevel, matches }
    Queue->>DB: INSERT originality_reports & originality_matches

    alt Risk is EXACT, HIGH, or MEDIUM
        Queue->>DB: UPDATE status = 'DUPLICATE_FLAGGED' / 'REJECTED_DUPLICATE'
    else Risk is NONE or LOW
        Queue->>DB: UPDATE status = 'AI_REVIEW'
        Queue->>AI: decideIntake(versionId)
        Note over AI: 1. Verify calibration gate open<br/>2. Run mechanical checks<br/>3. Execute 3 independent blind solves (no answer key sent)
        AI-->>Queue: Decision { approved, agreementCount, medianDifficulty }
        alt Approved (3/3 agreement)
            Queue->>DB: INSERT ai_intake_approvals (signed) & set status = 'APPROVED'
        else Rejected
            Queue->>DB: Set status = 'REJECTED_BY_AI'
        end
    end
```

---

## 4. Architectural Choices & Justifications

### 4.1 Why PgBoss for Job Queueing?
- **Zero Additional Infrastructure**: PgBoss runs on PostgreSQL using `SKIP LOCKED` queries, avoiding Redis or RabbitMQ attack surfaces.
- **Transactional Enqueue Semantics**: Question state transitions and screening job enqueues share the same database instance, preventing phantom jobs.
- **Failure Resilience**: If `originality-service` or `ai-gateway` is offline, jobs retry with exponential backoff; questions remain safely in `SCREENING` or `AI_REVIEW` without skipping gates.

### 4.2 Why Memory-Only `BankIndex` for Unreleased Questions?
- Unreleased examination questions must never be written to plaintext disk caches or external search indices.
- `BankIndex` is populated in volatile RAM via an authenticated internal feed from `apps/api`, whereas `CorpusIndex` persists only public reference past papers.

### 4.3 Metadata-Only CP-SAT Paper Selection
- `apps/paper-selector` (Google OR-Tools CP-SAT) receives only integer IDs, marks, difficulty, estimated time, exclusion groups, and author IDs — **zero question text or answer keys**.
- A separate TypeScript validator (`validatePaper()`) re-verifies every blueprint constraint and author share cap (`examinerShareCapPercent`) on `apps/api` before cryptographic sealing.

### 4.4 Dual-Sink Tamper-Evident Audit
- Every sensitive state transition, calibration approval, paper generation, and download emits a canonical RFC 8785 event into a forward-chained SHA-256 + Ed25519 `audit_events` log, anchored to both **Design A** (Hyperledger Fabric 2.5 with 2-of-3 org endorsement) and **Design B** (RFC 6962 Merkle checkpoints countersigned by `apps/witness-service`).
