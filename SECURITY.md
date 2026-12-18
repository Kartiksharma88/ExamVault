# ExamVault Security Architecture & Threat Model

## 1. Overview & Threat Model

ExamVault is a zero-trust examination question bank, review, and authoring framework designed to protect examination paper contents against insider threats, compromised database administrators, and external attackers.

### Adversary Models Addressed

| Adversary | Capabilities | ExamVault Mitigation |
|-----------|--------------|----------------------|
| **Compromised DBA / DB Leaker** | Direct SQL read/write access to PostgreSQL database | Question stems and answer keys are stored exclusively as AES-256-GCM ciphertexts. The master key is held external to the database. State transitions, approvals, and audit records are protected by PostgreSQL row-level triggers (`trg_question_versions_immutability`, `trg_approvals_append_only`, `trg_question_versions_state_machine`). Manual SQL manipulation breaks the cryptographic hash chain and fails view-level approval checks. |
| **Untrusted Cloud / S3 Admin** | Access to MinIO object storage buckets | All question diagram images and attachments are encrypted before upload. |
| **Malicious Examiner / Sybil Collusion** | Legitimate credentials for authoring questions or attempting to dominate a paper | Strict isolation via CASL guards: examiners can only read/edit their own questions. Once submitted, questions become immutable. Authoring a revision creates a new draft version (`v2`, `v3`) with mandatory change justification. Two-admin examiner selection, credential verification, and CP-SAT author share caps (`examinerShareCapPercent`) bound single-examiner exposure. |
| **Prompt Injection / Compromised AI** | Adversarial LaTeX/text in stems attempting to hijack AI intake or exfiltrate bank data | `ai-gateway` enforces prompt-defense framing, strict `MOCK`/`LOCAL`-only mode (`HOSTED` providers removed), token caps, rate limits, concurrency caps, and an admin kill switch. Requires 3/3 unanimous blind-solve agreement (`min_key_agreement = 3`). |
| **Malicious Administrator** | Legitimate credentials for syllabus, policy, and user management | Rigid role boundaries: `ADMIN` and `AUDITOR` are strictly barred from content decryption endpoints (`/questions/:id/content`) returning HTTP 403 Forbidden. Policies, AI calibration approvals, examiner selections, and paper generation requests require two distinct administrators (`proposerId !== approverId`). |
| **Compromised Microservice / Network Exfiltration** | Malicious injection or compromise of internal Python/AI services | `originality-service`, `ai-gateway`, and `paper-selector` containers are attached strictly to a Docker bridge network configured with `internal: true` (`internal_net`), with zero outbound internet routing. They cannot communicate with external search engines, public LLMs, or unauthorized hosts. |
| **Network Eavesdropper** | Man-in-the-middle on network traffic | Session cookies are configured as `httpOnly`, `Secure`, `SameSite=Strict`. API requests enforce TLS, Helmet CSP headers, and anti-CSRF token verification (`X-CSRF-Token`). Step-up TOTP MFA is required for all irreversible approval signatures. |

---

## 2. Cryptographic Architecture

### 2.1 Envelope Encryption
Question content, answer keys, blind answers, and peer review comments are protected using a two-tier envelope encryption architecture:

```
+-----------------------------------------------------------+
|                      Master Key                           |
|       (LocalKeyProvider / AWS KMS / HashiCorp Vault)      |
+-----------------------------------------------------------+
                              |
               Wraps data key | (AES-256-KW / GCM)
                              v
+-----------------------------------------------------------+
|                   Ephemeral Data Key                      |
|            (Random 256-bit key per version)               |
+-----------------------------------------------------------+
                              |
                     Encrypts | (AES-256-GCM with 96-bit nonce)
                              v
+-----------------------------------------------------------+
|      Ciphertext Payload + 128-bit Authentication Tag      |
|         Associated Data (AAD): questionId:versionNo       |
+-----------------------------------------------------------+
```

1. **Ephemeral Data Key**: A cryptographically secure random 256-bit key (`crypto.randomBytes(32)`) is generated for each question version.
2. **Dual Envelopes**: The question stem/options and the answer key are encrypted in separate envelopes using distinct data keys.
3. **Authenticated Additional Data (AAD)**: The string `question_id:version_no` is bound as AAD into AES-256-GCM. Any attempt to transplant a ciphertext from one question or version to another causes decryption authentication to fail.
4. **Key Wrapping & Provider Interface**: Data keys are wrapped by the master key through the extensible `KeyProvider` interface (`apps/api/src/crypto/key-provider.interface.ts`). The `LocalKeyProvider` serves development/testing, with clean extension points for AWS KMS, HashiCorp Vault, or hardware security modules (HSM).

### 2.2 Content Commitment Scheme
To ensure non-repudiation and cryptographic binding without revealing question text in plaintext:
$$\text{Commitment} = \text{SHA-256}(\text{Salt} \mathbin{\Vert} \text{CanonicalJSON}(\text{Content}))$$
- The 128-bit random salt is stored *inside* the encrypted payload, preventing offline dictionary or rainbow table attacks on low-entropy question stems.
- The resulting commitment hash is stored in the database metadata column `content_commitment`. Any change to question text alters this commitment and invalidates all existing signed approvals.

### 2.3 Ed25519 Signed Approval Records
Approvals are recorded in the append-only `approvals` table. Each approval signs a canonical pipe-delimited payload:
$$\text{Payload} = \text{approvalId} \mathbin{\Vert} \text{questionId} \mathbin{\Vert} \text{versionNo} \mathbin{\Vert} \text{contentCommitment} \mathbin{\Vert} \text{decision} \mathbin{\Vert} \text{role} \mathbin{\Vert} \text{approverId} \mathbin{\Vert} \text{round} \mathbin{\Vert} \text{policyVersion} \mathbin{\Vert} \text{timestamp}$$
- Signed using the approver's Ed25519 private key.
- Private keys are wrapped using the `KeyProvider` and stored in `user_signing_keys`.
- Signing requires a fresh step-up TOTP verification at the exact instant of approval.

---

## 3. Tamper-Evident Append-Only Audit Chain

The `audit_events` table maintains an immutable, forward-linked cryptographic log:

```
[Genesis]  -->  [Event 1]  -->  [Event 2]  -->  ...  -->  [Event N]
prev_hash:       prev_hash:      prev_hash:
  0x000...         entry_hash(1)   entry_hash(2)
                 entry_hash:     entry_hash:
                   SHA-256(...)    SHA-256(...)
                 signature:      signature:
                   Ed25519(...)    Ed25519(...)
```

1. **Hash Chain Calculation**:
   $$\text{EntryHash}_i = \text{SHA-256}(\text{EntryHash}_{i-1} \mathbin{\Vert} \text{CanonicalJSON}(\text{Event}_i))$$
2. **Ed25519 Digital Signatures**: Each entry hash is digitally signed using an Ed25519 private key.
3. **Database Trigger Enforcement**: PostgreSQL triggers (`block_audit_events_mutation`) intercept and reject any `UPDATE` or `DELETE` statements on `audit_events`.
4. **Independent Verification**: The `GET /audit/verify` endpoint walks the entire chain from genesis, recomputing hashes and validating Ed25519 signatures.

---

## 4. Honest Security Trade-Offs & Known Limitations

### 4.1 Server-Side Signing Trust Model
- **Current Architecture**: The application server holds user wrapped Ed25519 private keys and unwraps them transiently in memory to perform signatures after verifying a fresh step-up TOTP token.
- **Honest Limitation**: A compromised API server root process could forge approval signatures on a user's behalf without their knowledge.
- **Roadmap / Mitigation**: An abstract `SigningProvider` interface (`apps/api/src/crypto/signing-provider.interface.ts`) is established in Step 2. In Step 3+, server-side signing will be superseded by client-side WebAuthn (FIDO2 / YubiKey hardware tokens), where the private key never leaves the reviewer's physical security token.

### 4.2 Dual-Index Originality Privacy & Probing Protection
- **Dual-Index Separation**:
  - `BankIndex` (Proprietary Question Bank): Resides **exclusively in RAM** (`BankIndex`). It is never persisted to disk, protecting confidential, unreleased examination questions from offline disk leakage or backup compromise.
  - `CorpusIndex` (Public Reference Corpora): Stored in a dedicated disk-persisted index (`/tmp/examvault_corpus_index.pkl`) because past examination papers are public domain. This enables high-performance indexing of 45,000+ past questions with instant startup.
- **Differential Disclosure & Bank Probing Prevention**:
  - *Adversary Model*: A rogue examiner attempting to "probe" whether a specific confidential question exists in the internal question bank by typing candidate sentences.
  - *Mitigation*: The service implements strict role-based masking. If a live draft matches a proprietary question bank item, the response returns only a generic notification: `"Possible duplicate in the question bank"` with no question ID, no text snippet, and no fine similarity score. Conversely, if a question matches a public past-paper corpus, full official citation details (`source_exam`, `year`, `question_no`) and matched text spans are safely revealed.
- **Microsecond Inverted Indexing & DoS Resilience**:
  - Live drafting queries use an in-memory inverted token index and MinHash LSH buckets rather than linear document scans or runtime TF-IDF refits. This limits candidate evaluations to $< 100$ items, ensuring live draft checks execute in $< 5\text{ms}$ and preventing algorithmic denial-of-service against the checking engine.

### 4.3 Limits of Lexical Cross-Language (Hindi-English) Detection
- **Lexical Bounds**: Standard tokenization, character shingles, and TF-IDF can detect exact matches, light edits, scrambled options, and number changes within the same language script.
- **Cross-Language Limitation**: Lexical algorithms cannot detect a Hindi translation of an English question because Unicode code points (Latin vs. Devanagari) share zero n-gram shingles.
- **Semantic Architecture**: Cross-lingual detection requires multilingual semantic embeddings (e.g. `sentence-transformers` LaBSE / paraphrase-multilingual-mpnet-base-v2). To preserve zero-network isolation, semantic embedding models are configured behind a feature flag (`ENABLE_SEMANTIC_MODEL=false` by default). When enabled, the model weights must be pre-packaged into the local container filesystem without outbound runtime downloads.

### 4.4 Screening Resilience & Denial of Service
- If `originality-service` becomes unreachable or crashes, submitted question versions are **never silently approved or skipped**.
- Versions remain in `SCREENING` state with retry backoff.
- The administrator console displays a live health indicator and alerts moderators if background jobs accumulate.

---

## 5. Step 3: Multi-Ledger Audit Layer Threat Model

Step 3 introduces dual tamper-evident audit architectures:
- **Design A**: Permissioned Hyperledger Fabric blockchain (3-organization consortium with 2-of-3 majority endorsement policy and Raft consensus).
- **Design B**: Hardened signed hash chain with RFC 6962 Merkle checkpoints and an independent External Witness service.

### 5.1 Simulated Organizational Independence
- **Prototype Reality**: In this local development and test environment, all three organizations (`ExamBodyMSP`, `UniversityMSP`, `AuditorMSP`), their respective Certificate Authorities, Raft orderer consenters, and peers run as separate Docker containers on a **single host machine**.
- **Security Limitation**: A host-level root compromise or kernel escape compromises all organizations simultaneously.
- **Production Requirement**: For true Byzantine fault tolerance and organizational independence, peers and orderers must be geographically and administratively distributed across distinct cloud providers / data centers with physically isolated HSMs and network perimeters.

### 5.2 Actor Pseudonymization Limits & India's DPDP Act Compliance
- **The Immutability Dilemma**: Blockchains and append-only hash chains are permanent. Under India's Digital Personal Data Protection (DPDP) Act 2023, data principals have the right to correction and erasure of their personal data. Storing names, emails, employee IDs, or IP addresses directly on an immutable ledger violates the DPDP Act.
- **ExamVault Mitigation**:
  $$\text{ActorPseudonym} = \text{HMAC-SHA-256}(\text{UserId}, \text{KeyProviderSecret})$$
  Zero personal data or plaintext content is written to any ledger.
- **Honest Limits of Pseudonymization**:
  1. *Key Compromise*: If an adversary compromises the `KeyProvider` pseudonym key, all pseudonyms can be reversed to identify users.
  2. *Linkage & Traffic Analysis*: If an adversary observes an actor performing actions at specific timestamps, they can correlate pseudonyms with real-world activity through timing and metadata analysis (side-channel linkage). Pseudonymization reduces liability but is not equivalent to complete anonymization.

### 5.3 External Witness Trust Model (Design B)
- **Why the Witness is Required**: In an in-database hash chain, an insider holding database administrator credentials and the Ed25519 signing key can silently rewrite the entire table from genesis and regenerate all signatures (Tamper Scenario 5), or truncate recent entries (Tamper Scenario 4).
- **Witness Role**: The External Witness is an independent, append-only service that countersigns committed Merkle tree roots. It verifies monotonic tree size progression ($S_{t+1} \ge S_t$) and raises an immediate `409 Conflict` alert upon receiving a contradictory root for a previously witnessed tree size.
- **Honest Limitation**: If an attacker compromises both the database server AND the witness service storage, history can be altered. Therefore, the witness service must run under separate administrative control (e.g. by the Auditor).

### 5.4 Honest Scope of Tamper-Evidence
It is critical to be transparent about what cryptographic audit trails can and cannot accomplish:

| Threat Category | Can Audit Layer Detect / Prevent? | Mechanism & Limitation |
|-----------------|----------------------------------|------------------------|
| **Past Event Mutation** | **DETECTS** | SHA-256 forward-chaining and digital signatures break immediately upon any field alteration. |
| **Middle Event Deletion** | **DETECTS** | Forward `prev_hash` link is severed. |
| **Log Tail Truncation** | **DETECTS** | Witness records higher `treeSize`; inclusion proof fails. |
| **Ciphertext Bitrot / Tampering** | **DETECTS** | Write-time `ciphertext_sha256` binding detects mismatch without decrypting. |
| **Single-Org Compromise (Fabric)** | **DETECTS & MITIGATES** | Fabric requires majority (2 of 3) endorsement; 1 compromised peer cannot commit false state. |
| **Two-Org Collusion (Fabric)** | **CANNOT DETECT** | If 2 of 3 orgs collude, 2-of-3 endorsement quorum is satisfied. Consensus cannot defeat majority collusion. |
| **Content Exfiltration / Screen Capture** | **CANNOT PREVENT** | Audit logs record accesses *ex-post*. A log can never prevent an authorized examiner from taking a photo of their monitor. |
| **Compromised Legitimate Approvers** | **CANNOT PREVENT** | If the required number of legitimate approvers collude to approve a flawed question, signatures are valid. Technical audit trails detect procedural tampering, not malicious human consensus. |

---

## 6. Step 4 & 5: Paper Generation, Threshold Release & Delivery Security

Step 4 and Step 5 protect examination papers during on-the-fly automated generation, cryptographic sealing, decentralized threshold key custody, and time-gated delivery.

### 6.1 Two-Admin Approval & Invariant Integrity
- **Dual-Control Invariant**: A paper generation request cannot be initiated or approved by a single administrator. The proposer and approver must be strictly different users (`proposerId !== approverId`).
- **Cryptographic Binding**: The second administrator's signed approval covers a canonical RFC 8785 JSON representation binding:
  - Canonical request hash
  - Blueprint version hash
  - Custodian group snapshot hash
  - Time windows (`generateNotBefore`, `generateNotAfter`, `releaseNotBefore`, `answerKeyNotBefore`)
  - Export profile and retention limits
- **Step-Up MFA**: The second administrator must provide a fresh TOTP MFA token at the moment of approval signing.

### 6.2 Internal-Only Paper Selector Model
- **Metadata-Only Processing**: The Python `paper-selector` service (Google OR-Tools CP-SAT) receives **zero question content, stems, options, or answers**. It operates strictly on integers:
  - Question version ID, subject ID, topic ID
  - Marks, difficulty integer (0..100), time integer (seconds)
  - Exclusion group ID, usage counts, reservation handles
- **Network Isolation**: The `paper-selector` container operates exclusively on an internal Docker bridge network (`internal: true`) with no external routing or internet gateway.
- **Independent Validation**: An independent TypeScript validator (`validatePaper()`) rerun on the backend verifies that the selected paper conforms strictly to the blueprint prior to sealing. The validator shares zero code with the Python solver.

### 6.3 Threshold Cryptographic Custody (Shamir Secret Sharing)
- **Key Hierarchy**:
  - For each paper generated, the server generates two ephemeral 256-bit symmetric keys: $K_{\text{paper}}$ (for the paper files) and $K_{\text{key}}$ (for the answer key).
  - Each key is split into $n$ Shamir shares with threshold $k$ over $\text{GF}(2^8)$ using `secrets.js-grempe`.
- **Per-Share Commitments**:
  $$\text{Commitment}_i = \text{SHA-256}(\text{Share}_i \mathbin{\Vert} \text{Salt}_i)$$
  Recorded in the append-only `key_share_records` table to prevent rogue share replacement or forgery.
- **Anonymous Sealed Box Delivery**:
  - Each share is encrypted directly to the custodian's enrolled X25519 public key using Libsodium anonymous sealed box (`crypto_box_seal`).
  - Only the assigned custodian possessing the corresponding X25519 private key in their browser can decrypt their share.
- **Immediate Plaintext Key Zeroization**:
  - Plaintext symmetric keys ($K_{\text{paper}}$, $K_{\text{key}}$) are immediately zeroized in memory via `Buffer.fill(0)` after envelope encryption and share splitting.

### 6.4 Time-Gated Threshold Release & Retention Wiping
- **Strict Time-Gating**: Share submissions before `release_not_before` (for paper) or `answerKeyNotBefore` (for answer key) are rejected with HTTP 409 Conflict. Rejected submissions are never stored.
- **Threshold Reconstruction**: Plaintext symmetric keys are reconstructed only when $k$ distinct, verified custodian shares are received after the time-gate opens.
- **In-Memory Retention & Automatic Wiping**:
  - Decrypted papers exist in a volatile in-memory/tmpfs cache only during the retention window (`downloadRetentionMinutes`, default 720 minutes).
  - Once retention expires, the paper status transitions to `WIPED`, volatile cache buffers are purged, and the files cannot be downloaded again.

### 6.5 Known Exposure: Authorized Administrator Download Exception
> [!WARNING] Known Administrative Exposure
> Under the ExamVault security architecture, administrators generally have zero access to question content or answers. However, by business necessity for physical print distribution and offline delivery, **the two administrators who proposed and approved the generation request are granted permission to download the released paper files** (CSV and image attachments) only under the following strict conditions:
> 1. Paper status is currently `RELEASED`.
> 2. Current timestamp is within the active retention window (`releaseNotBefore` to `expiresAt`).
> 3. Single-use download tokens with a strict remaining uses decrement counter.
> 
> **Residual Exposure**: During this active release window, an authorized administrator who downloads the plaintext paper CSV has physical access to the examination content and could potentially exfiltrate, photograph, or copy it.
> 
> **Mitigations**:
> - Generation and release windows are restricted to immediate pre-examination timeframes.
> - Every download event is permanently recorded in both audit sinks (Hyperledger Fabric and the signed hash chain) logging the downloading actor ID, timestamp, IP address, and SHA-256 hash of the downloaded file.
> - Once the retention period elapses, the plaintext is destroyed and wiped from server memory.

---

## 7. Previous-Year Question Corpus & Live Originality Security Analysis

### 7.1 Strict Network Isolation & Zero External AI Invariant
- **Isolated Service Architecture**: The `originality-service` container operates strictly inside an isolated internal Docker bridge network (`internal: true`).
- **No Third-Party AI / LLM APIs**: No OpenAI, Anthropic, Google Cloud, or third-party hosted LLM API may ever receive bank or draft question content. All matching uses deterministic algorithmic retrieval (SHA-256 exact hash, MinHash/LSH over word & character shingles, number-masked hashes, option multiset comparison, and TF-IDF cosine similarity).
- **Network Verification**: Automated tests (`apps/originality-service/test_isolation.py`) enforce that attempts to establish outbound sockets to public DNS or external IPs immediately throw `OSError` / network unreachable.

### 7.2 Draft Privacy & Anti-Leakage Guarantee
- **No Disk Storage for Drafts**: Draft question content submitted to `POST /originality/check-draft` is processed entirely in volatile memory and is **never written to disk**.
- **No Ingestion into Bank Index**: Draft checks are purely advisory queries against the already indexed bank and corpus; draft queries are **never added to the question bank index**.
- **Privacy-Preserving Logs**: Application logs for draft checks record only the examiner pseudonym, timestamp, risk level, and match counts (`actor`, `riskLevel`, `totalMatches`). Draft stems, options, and citations are **never printed to console or written to application log files**.

### 7.3 Mitigation of Question Bank Probing & Enumeration
- **The Threat**: A rogue examiner could author synthetic queries against the originality check API to discover whether specific classified questions or topics already exist in the unreleased question bank.
- **ExamVault Defenses**:
  1. **Strict Information Masking for Bank Matches**: When a draft matches an existing question in the bank, the API returns **only** a generic warning:
     - `sourceType`: `"BANK"`
     - `bankMessage`: `"Possible duplicate in the question bank"`
     - `riskLevel`: `"HIGH"` | `"MEDIUM"` | `"EXACT"`
     - `matchType`: `"NEAR"` | `"EXACT"` | `"NUMBERS_CHANGED"` | `"OPTIONS_MATCH"`
     - **Explicitly Withheld**: Question code, author, question version ID, stem text, option text, matched spans, and fine numerical similarity scores are completely stripped from the response.
  2. **Rate Limiting & Threat Telemetry**: Live checks are rate-limited per examiner (default 30 checks/minute, 500 checks/day) via PostgreSQL sliding-window counters. Exceeding limits returns HTTP 429 and logs a security audit event `DRAFT_CHECK_RATE_LIMITED`. Rapid query probing is treated as a high-signal security incident.

### 7.4 Administrator Content Separation Boundary
- **Public vs Confidential Separation**: Past-year examination papers are public domain or institutionally licensed material. Administrators are permitted to view corpus questions, citations, and error reports on the Admin Corpus portal.
- **Bank Confidentiality Preserved**: The admin corpus screen and corpus query endpoints **never expose unreleased question bank items**. Admin and auditor roles remain strictly blocked (HTTP 403) from decrypting bank questions or accessing bank originality reports.

### 7.5 Limitations of Text-Only Retrieval & Cross-Language Translations
1. **Text-Only Scope & Diagram Boundaries**: Matching evaluates textual stems, mathematical expressions (normalized LaTeX), and options. It does not perform computer-vision similarity on accompanying diagrams or circuit schematics. Questions that share identical diagrams but completely different textual descriptions are outside lexical detection scope.
2. **Cross-Lingual Translation Limitation**: Lexical n-gram and TF-IDF matching cannot bridge cross-lingual paraphrases (e.g. English to Hindi) due to disjoint vocabulary. As proven in the empirical evaluation harness, cross-language translation detection requires an offline multilingual embedding model (e.g. `sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2`) loaded from local disk without outbound internet, which is available under a configurable feature flag (`ENABLE_SEMANTIC_MATCHING=false` by default).

### 7.6 Formula-Injection Protection on CSV Exports
- **Attack Vector**: An adversary embeds spreadsheet formulas (`=cmd|' /C ...'!A0`, `+`, `-`, `@`, `\t`, `\r`) into question stems or topics in imported corpus files, targeting administrators who export and inspect validation error reports or question lists in Excel or LibreOffice Calc.
- **Mitigation**: All CSV generation utilities in `@examvault/shared` (`guardCsvCell`) and `apps/api/src/corpus/corpus-parser.ts` (`escapeCsvCell`) prepend a tab (`\t`) or apostrophe (`'`) to any cell beginning with formula trigger characters, neutralizing formula execution.

### 7.7 Corpus Licensing, Copyright & Audit Trail
- **Legal Compliance**: Upload of past-year paper corpora requires mandatory administrative attribution (`licence_note`, `source_label`, `name`).
- **Disabling & Deletion Control**: Decommissioning or disabling a corpus requires a written administrative justification and step-up MFA, immediately disassociates the corpus documents from the live index, and emits a signed audit record `CORPUS_DISABLED`.




---

## 8. AI-Intake Isolation, Calibration Gate & Share Caps

### 8.1 Zero-Hosted-AI & Network Isolation
- **No Cloud LLM Providers**: All hosted/cloud LLM adapters (`HOSTED` mode) are removed. `apps/ai-gateway` only permits `MOCK` (deterministic offline testing) or `LOCAL` (on-premise OpenAI-compatible inference such as Ollama) on `internal_net`.
- **Network Guard & Kill Switch**: `apps/ai-gateway/src/network-guard.ts` validates that configured local endpoints resolve only to internal/private hosts, while `AI_KILL_SWITCH`, `AI_MONTHLY_TOKEN_BUDGET`, `AI_PER_REQUEST_TOKEN_CAP`, `AI_RATE_LIMIT_GLOBAL_PER_MIN`, `AI_RATE_LIMIT_EXAM_PER_MIN`, and `AI_MAX_CONCURRENCY` bound resource abuse.
- **Prompt Injection Defense**: `apps/ai-gateway/src/prompt-defense.ts` isolates untrusted question stems/options from system instructions and enforces strict structured output parsing.

### 8.2 Two-Admin Calibration & Readiness Gates
- **Calibration Gate**: Before an exam can accept AI-reviewed questions, an administrator must import a calibration report (`POST /ai/calibration/import`) and a second distinct administrator must approve it (`POST /ai/calibration/:id/approve`).
- **Readiness Gate**: Exam generation and intake readiness checks (`packages/shared`) enforce minimum distinct verified examiners, subject coverage, and bank size targets before paper generation can proceed.
- **Author Share Caps**: `apps/paper-selector` (CP-SAT) enforces per-examiner section and paper share caps (`examinerShareCapPercent`, default 5%) so compromising a single examiner cannot expose a majority of any examination paper.

### 8.3 Honest Limits of the Redesigned AI-Intake Architecture

1. **AI as the Sole Quality Gate**: Removing human `REVIEWER` and `MODERATOR` roles means the local AI model is now the only automated quality gate after originality screening. It can approve a mathematically or factually wrong question if the model shares the author's misconception.
2. **Unanimous Agreement Reduces but Does Not Eliminate Risk**: Requiring `min_key_agreement = 3` (unanimous across 3 blind solves) filters out random/unstable model errors, not systematic model blind spots.
3. **Weak Local Models**: Smaller on-premise models can produce higher false-reject rates (blocking valid questions) and higher miss rates (failing to detect subtle flaws or multiple defensible options).
4. **Uncalibrated Difficulty and Time Estimates**: `final_difficulty` and `final_time_seconds` (`COMBINED_ESTIMATE`) are averages of uncalibrated examiner and AI estimates; they are not empirically calibrated against candidate response data (IRT/CTT).
5. **Share Caps Limit Single-Examiner Leakage, Not Multi-Examiner Collusion**: Bank-level and paper-level share caps bound the fraction of a paper exposed if one examiner leaks their entire portfolio, but do not prevent collusion across multiple examiners.
6. **Examiners Know Their Own Questions**: An examiner always knows the questions they authored; confidentiality depends on examiner selection diversity and quarantine controls.
7. **Share-Cap Assumptions**: The effectiveness of share caps relies on `target_bank_size` and `distinct_examiners` representing real, independent examiners rather than sybil/sockpuppet accounts.
8. **System-Signed Approvals**: `ai_intake_approvals` are signed by a dedicated system key (`KeyProvider`) rather than named human reviewer signatures, providing cryptographic integrity of the automated decision inputs rather than individual human accountability.

---

## 9. Set Variant Modes Security & Honest Limits

### 9.1 Controls
- **Request Immutability**: `variant_mode`, `sets_count`, `base_as_set_a`, and `estimated_seconds` are part of the canonical `request_hash` signed by two admins and enforced immutable by a PostgreSQL `BEFORE UPDATE` trigger (`trg_generation_request_immutable`).
- **Encrypted Work Area & Crypto-Erase**: `AI_VARIANTS` intermediate variants are encrypted at rest in `variant_work_items` (AES-256-GCM, AAD = `request_id|set_code|position`) and crypto-erased (`WORK_AREA_DESTROYED`) on seal, cancel, or failure.
- **Blind Verification**: Verification solves (`Step V1`) and equivalence reviews (`Step V2`) never receive the answer key. `ai-gateway` and local model servers have no outbound internet and no published ports; prompts and responses are never logged.

### 9.2 Honest Limits
1. **AI variants can still be wrong even after multiple checks**: Multi-pass deterministic and blind-solve checks reduce faulty variants, but cannot mathematically prove semantic correctness.
2. **Verification by the same model shares blind spots**: When generator and verifier share the same model digest (`verification_model_distinct = false`), systematic model misconceptions are not caught.
3. **Full-paper exposure to local AI**: In `AI_VARIANTS` mode, the local AI model processes the complete paper content (on-premise only, never hosted).
4. **Uncalibrated AI difficulty and time estimates**: Equivalence difficulty and time deltas are uncalibrated AI estimates, not empirical IRT/CTT parameters.
5. **Locked questions keep their option order**: Questions flagged `option_order_locked` or matching positional patterns ("All of the above", etc.) keep their option order in `ORDER_AND_OPTION_SHUFFLE`.
6. **INTEGER questions are unchanged by option shuffling**: `INTEGER` questions have no options and differ only by question position in Option 1 and Option 2.
7. **Set equivalence is approximate**: `checkSetEquivalence` uses estimated difficulty deltas and estimated solving times, which approximate real candidate performance.
