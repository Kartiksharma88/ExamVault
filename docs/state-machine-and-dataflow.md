# ExamVault Question-Intake State Machine & Data Flow

## 1. Question Version Lifecycle State Machine

```mermaid
stateDiagram-v2
    [*] --> DRAFT: Examiner creates draft (ACTIVE assignment required)
    DRAFT --> SUBMITTED: Examiner submits (1 tx: lock assignment, cap check, gate OPEN, attempt & rate limits)
    SUBMITTED --> SCREENING: ScreeningQueue worker
    SCREENING --> REJECTED_DUPLICATE: Originality check (EXACT/HIGH, or MEDIUM if policy=REJECT)
    SCREENING --> AI_REVIEW: Originality check passed
    AI_REVIEW --> AI_REVIEW: HOLD (AI unavailable, invalid JSON, or kill switch)
    AI_REVIEW --> APPROVED: decideIntake=APPROVE + signed AiIntakeApproval in 1 tx
    AI_REVIEW --> REJECTED_BY_AI: decideIntake=REJECT (KEY_MISMATCH, UNSTABLE_ANSWER, HIGH flag, TOPIC_MISMATCH)
    APPROVED --> RETIRED: Author retires (if not in SEALED/RELEASING/RELEASED paper) or superseded
    REJECTED_DUPLICATE --> [*]: Terminal (create new version in same lineage)
    REJECTED_BY_AI --> [*]: Terminal (create new version in same lineage)
    RETIRED --> [*]
```

## 2. End-to-End Intake & Paper Generation Data Flow

```mermaid
flowchart LR
    EX[Verified & Selected Examiner] -->|1. Create & Submit| API[ExamVault API]
    API -->|2. Originality Check| ORIG[originality-service]
    ORIG -->|Past Paper / Bank Index| CORPUS[(Paper Corpora & Bank Index)]
    API -->|3. Blind Solve xN + Review xM\nNo Answer Key / No IDs| GW[ai-gateway\ninternal_net only]
    GW -->|LocalProvider| OLLAMA[Local Model Server\nNo outbound internet]
    API -->|4. decideIntake + Sign| DB[(PostgreSQL\nEncrypted Bank + Append-Only Approvals)]
    API -->|5. Pseudonymous author_handle\nHMAC-SHA256| SEL[paper-selector CP-SAT]
    SEL -->|Selected IDs| VAL[validatePaper]
    VAL -->|Sealed Package + Manifest| REL[Custodian Threshold Release]
```
