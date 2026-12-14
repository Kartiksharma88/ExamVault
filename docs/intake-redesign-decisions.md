# ExamVault Question-Intake Redesign — Preflight, Removal Plan & Design Decisions

This document records the preflight inventory, the removal plan for `REVIEWER` and `MODERATOR` roles, the proposed database schema and state machine, and explicit design assumptions for the ExamVault question-intake redesign.

---

## 1. Preflight Inventory (Exact Existing Names)

### 1.1 Database Schema (`apps/api/prisma/schema.prisma`)
- **Enums**: `Role` (`ADMIN`, `EXAMINER`, `REVIEWER`, `AUDITOR`, `MODERATOR`, `CUSTODIAN`, `AI_SERVICE`, `AI_APPROVER`), `QuestionStatusEnum`, `QuestionTypeEnum`, `CognitiveLevelEnum`, `LanguageEnum`, `CorpusStatusEnum`, `CorpusIndexStatusEnum`.
- **Core Tables**: `users`, `sessions`, `user_subject_expertise`, `user_signing_keys`, `conflict_declarations`, `exams`, `subjects`, `topics`, `subtopics`, `questions`, `question_versions`, `approval_policies`, `approvals`, `originality_reports`, `originality_matches`, `paper_corpora`, `paper_corpus_questions`, `draft_check_rate_limits`, `notifications`, `valid_state_transitions`, `audit_events`, `audit_outbox`, `merkle_checkpoints`, `storage_integrity_scans`, `plain_audit_logs`, `exam_blueprints`, `blueprint_versions`, `custodian_groups`, `custodian_group_members`, `generation_requests`, `generation_approvals`, `papers`, `paper_artifacts`, `key_share_records`, `share_submissions`, `question_reservations`, `download_tokens`, `question_exclusion_groups`, `ai_kill_switch`.
- **SQL View & Triggers (`00002_step2_review_originality/migration.sql` & `00004`, `00005`)**:
  - `valid_state_transitions` + `check_state_machine_transition()` trigger on `question_versions`
  - `prevent_submitted_version_mutation()` trigger on `question_versions`
  - `prevent_approvals_mutation()` trigger on `approvals`
  - `eligible_question_versions` view

### 1.2 Reusable Backend Modules & Services (`apps/api/src/`)
- **Auth & CASL**: `AuthGuard` (`auth.guard.ts`), `AuthService` (`auth.service.ts`), `AuthController` (`auth.controller.ts`), `CaslAbilityFactory` (`casl-ability.factory.ts`). Uses Argon2id password hashing, TOTP MFA (`otpauth`), and HTTP-only `examvault_session` cookie + `x-csrf-token`.
- **Crypto & Signing**: `LocalKeyProvider` (`crypto/local-key-provider.ts`), `KeyProvider` (`crypto/key-provider.interface.ts`), `ServerSigningProvider` (`crypto/server-signing-provider.ts`), `SigningProvider` (`crypto/signing-provider.interface.ts`), `CryptoService` (`crypto/crypto.service.ts`).
- **Audit**: `AuditService` (`audit/audit.service.ts`), `AuditDispatcherService` (`audit/audit-dispatcher.service.ts`), `SignedLogSink`, `FabricSink`, `PlainLogSink`, `AuditOutboxWorker`, `AuditCheckpointService`.
- **Policies**: `PoliciesService` (`policies/policies.service.ts`), `PoliciesController` (`policies/policies.controller.ts`) — supports two-admin `propose` and `approve`.
- **Questions**: `QuestionsService` (`questions/questions.service.ts`), `QuestionsController` (`questions/questions.controller.ts`).
- **Originality & Corpus**: `OriginalityService` (`originality/originality.service.ts`), `ScreeningQueue` (`originality/screening.queue.ts`, `pg-boss` + polling fallback), `PaperCorpusService` (`corpus/paper-corpus.service.ts`).
- **Generation, Blueprints, Release, Custodians**: `BlueprintsService`, `GenerationService`, `ReleaseService`, `CustodiansService`.
- **Job System**: `pg-boss` (`^12.38.0`) in `ScreeningQueue`.

### 1.3 Microservices & Shared Packages
- **`packages/shared/src/`**: `schemas.ts`, `blueprint.schema.ts` (`BlueprintSchema`, `SectionSchema`, `validateBlueprintConsistency`), `paper-validator.ts` (`validatePaper`, `getDifficultyBinName`), `bank-buckets.ts` (`classifyQuestionState`, `BankOverviewBucket`), `crypto.vault.ts`, `csv.utils.ts`, `math-assist.ts`.
- **`packages/examvault-verify/src/`**: `verifier.ts`, `paper-verifier.ts`, `cli.ts`.
- **`apps/ai-gateway/src/`**: `server.ts` (`createGatewayApp`, `executeGuarded`), `providers/mock.provider.ts` (`MockProvider`), `providers/openai-compatible.provider.ts` (`OpenAiCompatibleProvider`), `network-guard.ts`, `prompt-defense.ts`, `reliability.ts` (`BudgetTracker`, `CircuitBreaker`, `ConcurrencyLimiter`, `SlidingWindowRateLimiter`, `withRetry`).
- **`apps/paper-selector/`**: `main.py`, `selector_model.py` (`PaperSelector` using OR-Tools `cp_model`).
- **`apps/originality-service/`**: `main.py`, `detector.py` (`OriginalityEngine`), `normalizer.py`.
- **`apps/web/src/`**: Tailwind CSS + `@phosphor-icons/react` + `katex` design system (`index.css`, `App.tsx`, `Header.tsx`, `AuthContext.tsx`, `lib/api-client.ts`, `AdminPage.tsx`, `AdminPoliciesPage.tsx`, `AdminGenerationPage.tsx`, `AdminAiPage.tsx`, `ExaminerDashboard.tsx`, `QuestionEditorPage.tsx`, `AuditorPage.tsx`).

### 1.4 Face-Auth Code
- None exists in the repository (only comments in `signing-provider.interface.ts` and `server-signing-provider.ts` mentioning future `WebAuthnSigningProvider`). Per Section 2 & 3.1 ("if present"), TOTP MFA continues to be enforced after `VERIFIED`.

---

## 2. Removal Plan (`REVIEWER`, `MODERATOR`, Hosted AI, Legacy Routing)

Before deleting any code, the following items are scheduled for removal in Milestone (b):

1. **Roles & Accounts (Reversible Migration)**:
   - In migration: disable (`is_active = false`) any existing users with `role IN ('REVIEWER', 'MODERATOR')`, preserving their `users`, `approvals`, `reviews`, `audit_events` rows as read-only historical records.
   - Remove `REVIEWER` and `MODERATOR` from `CaslAbilityFactory`, `@Roles(...)` decorators, `AuthController` / `UsersService` role assignment, and `apps/web` role routing (`App.tsx`, `Header.tsx`).
   - Keep `REVIEWER` and `MODERATOR` in the PostgreSQL `Role` enum only if needed for historical `users.role` rows, OR migrate historical `REVIEWER`/`MODERATOR` accounts to disabled status while keeping enum compatibility, and reject login/API access for those roles. (Decision: keep `LEGACY_HUMAN` approval verification working for historical `approvals` rows; disable `REVIEWER`/`MODERATOR` accounts and block them in `AuthGuard` + remove from active `Role` usage in TypeScript/Zod/UI).
2. **Backend Modules & Endpoints to Remove**:
   - `apps/api/src/review/` (`ReviewModule`, `ReviewController`, `ReviewService`)
   - `apps/api/src/moderation/` (`ModerationModule`, `ModerationController`, `ModerationService`)
   - `apps/api/src/conflicts/` (`ConflictsModule`, `ConflictsController`, `ConflictsService`) — replaced by coaching-affiliation declaration on `examiner_profiles`
   - `apps/api/src/originality/originality.controller.ts` disposition endpoint (`POST /originality/disposition/:versionId`)
   - `apps/api/src/ai/ai-autonomy.service.ts` (human routing, retrospective sampling, autonomy ack)
   - `apps/api/src/ai/ai-governance.service.ts` hosted provider & data-policy attestation methods (`createProvider`, `createAttestation`, `cosignAttestation`, `createAutonomyAck`, `cosignAutonomyAck`)
   - `apps/api/src/ai/ai.controller.ts` endpoints for `/ai/providers`, `/ai/attestations`, `/ai/autonomy-ack`, `/ai/reports/:versionId/reviewer`, `/ai/reports/:versionId/moderator`, `/ai/retrospective-samples`
   - `apps/ai-gateway`: remove hosted provider allowlist/routing code so only `MockProvider` and `LocalProvider` (`OpenAiCompatibleProvider` restricted to internal Docker/loopback network) exist.
3. **Database Tables to Archive / Drop (Reversible)**:
   - Archive/preserve historical `approvals` (marking legacy approvals as `approval_path = 'LEGACY_HUMAN'`), `audit_events`.
   - Drop `duplicate_dispositions`, `reviews`, `review_assignments`, `review_rounds`, `ai_provider_data_policies`, `ai_provider_configs`, `ai_autonomy_acknowledgements`, `ai_retrospective_samples` (with reversible `DOWN` migration / snapshot tables if needed, or clean drop in forward migration since seed data is synthetic).
   - Remove obsolete columns on `approval_policies` (`required_reviewers`, `require_blind_solve`, `require_moderator`, `require_language_review`, `max_review_days`, `reviewer_sees_ai_report`, `moderator_signoff_ai_*`, `ai_provider_id`, `retrospective_sample_rate`, `autonomy_ack_expiry_days`) and `question_versions` (`difficulty_conflict_flag`, `difficulty_conflict_resolved`, `difficulty_resolution_note`, `encrypted_diff_justification`, etc.).
4. **Frontend UI to Remove**:
   - `apps/web/src/pages/ReviewerWorkspace.tsx`
   - `apps/web/src/pages/ModeratorConsole.tsx`
   - `apps/web/src/components/JustificationModal.tsx` (if only for duplicate disposition)
   - `REVIEWER` / `MODERATOR` tabs and role checks in `App.tsx`, `Header.tsx`, `AdminPoliciesPage.tsx`, `AdminAiPage.tsx`.
5. **AI Question-Generation Batch Feature Flag**:
   - Gate `AiGenerationService.createAndRunBatch` and `POST /ai/batches` behind `AI_GENERATION_BATCH_ENABLED=false` (default OFF). When OFF, return `403 Forbidden` with `FEATURE_DISABLED: AI question generation batch is disabled`. Update `ai-addon.spec.ts` / tests accordingly.

---

## 3. Proposed Schema Additions & State Machine

### 3.1 New Tables & Columns
- `examiner_profiles`: `id`, `user_id` (unique FK), `full_name`, `email`, `phone`, `institution`, `designation`, `highest_degree`, `highest_field`, `highest_institution`, `highest_year`, `years_experience`, `subjects_of_expertise` (JSONB/relation), `prior_experience` (text, optional), `optional_links` (JSONB), `coaching_affiliation` (boolean), `coaching_details` (text, nullable), `status` (`EMAIL_UNVERIFIED | SUBMITTED | VERIFIED | REJECTED`), `rejection_reason`, `verified_by_id`, `verified_at`, `email_verified_at`, `quarantined` (boolean, default false), `quarantined_at`, `quarantined_reason`, `created_at`, `updated_at`.
- `examiner_verification_tokens`: `id`, `examiner_profile_id`, `token_hash` (SHA-256), `expires_at`, `used_at`, `created_at`.
- `examiner_documents`: `id`, `examiner_profile_id`, `doc_type` (`QUALIFICATION_PROOF | IDENTITY_PROOF`), `original_filename`, `mime_type`, `size_bytes`, `sha256`, `object_key`, `wrapped_key`, `nonce`, `tag`, `key_id`, `retention_delete_after` (nullable), `deleted_at` (nullable), `created_at`.
- `consent_records`: `id`, `examiner_profile_id`, `consent_type` (`CONFIDENTIALITY_UNDERTAKING | DATA_PROCESSING_CONSENT`), `version`, `accepted_at`, `ip_hash`.
- `examiner_assignments`: `id`, `exam_id`, `subject_id`, `examiner_id`, `status` (`ACTIVE | SUSPENDED | ENDED`), `selected_by_id`, `approved_by_id`, `selected_at`, `valid_from`, `valid_to`, `created_at`, `updated_at`.
- `examiner_selection_proposals`: `id`, `exam_id`, `subject_id`, `examiner_id`, `valid_from`, `valid_to`, `proposer_id`, `approver_id`, `status` (`PENDING | APPROVED | REJECTED`), `rejection_reason`, `created_at`, `approved_at`.
- `quarantine_records`: `id`, `examiner_id`, `action` (`QUARANTINE | UNQUARANTINE`), `reason`, `proposed_by_id`, `approved_by_id`, `status` (`PENDING | APPLIED | REJECTED`), `sealed_paper_count`, `created_at`, `applied_at`.
- `lineage_locks`: `id`, `question_id` (unique), `attempt_count`, `is_locked`, `locked_at`, `lock_reason`.
- `ai_intake_runs`: `id`, `question_version_id`, `model_id`, `model_digest`, `prompt_template_version`, `params_hash`, `policy_snapshot_id`, `agreement_count`, `modal_frequency`, `ai_solve_runs` (int), `ai_difficulty_median` (float), `ai_time_median` (int), `flag_codes` (JSONB), `ai_chosen_option` (varchar, nullable, only for KEY_MISMATCH feedback), `outcome` (`APPROVE | REJECT | HOLD`), `reason_codes` (JSONB), `error_code`, `created_at`.
- `ai_intake_rationales`: `id`, `intake_run_id`, `encrypted_rationales` (Bytes), `nonce` (Bytes), `tag` (Bytes), `wrapped_key` (Bytes), `key_id`, `created_at`.
- `ai_intake_approvals` (append-only with trigger): `id`, `question_id`, `version_no`, `content_commitment`, `model_id`, `model_digest`, `prompt_template_version`, `policy_snapshot_id`, `mechanical_results` (JSONB), `decision_inputs` (JSONB), `final_difficulty`, `final_time_seconds`, `difficulty_source`, `timestamp`, `signature`.
- `ai_calibration_reports`: `id`, `exam_id`, `model_id`, `model_digest`, `prompt_template_version`, `min_wrong_key_detection_rate`, `max_false_reject_rate`, `measured_wrong_key_detection_rate`, `measured_false_reject_rate`, `report_json` (JSONB), `report_markdown` (Text), `is_demo` (Boolean), `status` (`PENDING | APPROVED | REJECTED`), `imported_by_id`, `approved_by_id`, `approved_at`, `created_at`.
- `exams`: add `ai_intake_status` (`NOT_CALIBRATED | OPEN | CLOSED`), `active_calibration_id`.
- `approval_policies`: add `examiner_share_cap_percent` (1..50, default 10), `bank_multiplier` (>= 1, default 10), `paper_question_count` (nullable int), `require_two_admin_selection` (bool, default true), `duplicate_medium_action` (`REJECT | NOTE`, default `REJECT`), `ai_runs_solve` (default 3), `min_key_agreement` (default 3), `stability_min` (default 3), `ai_run_count` (default 3), `topic_confidence_min` (default 0.8), `difficulty_gap_tolerance` (default 30), `flag_actions` (JSONB), `per_lineage_attempt_limit` (default 5), `submission_rate_per_min` (default 5), `submission_rate_per_day` (default 50), `min_wrong_key_detection_rate` (default 0.90), `max_false_reject_rate` (default 0.15).
- `question_versions`: add `lineage_id` (UUID, defaults to `question_id`), `author_handle` (nullable varchar), `final_difficulty_source` (`COMBINED_ESTIMATE | LEGACY_HUMAN`).
- `approvals`: add `approval_path` (`LEGACY_HUMAN | AI_INTAKE`, default `LEGACY_HUMAN`).

### 3.2 Question Version State Machine
States: `DRAFT`, `SUBMITTED`, `SCREENING`, `AI_REVIEW`, `APPROVED`, `REJECTED_DUPLICATE`, `REJECTED_BY_AI`, `RETIRED` (`WITHDRAWN` kept for historical rows only).
Valid transitions (`valid_state_transitions` + DB trigger):
- `DRAFT -> SUBMITTED`
- `SUBMITTED -> SCREENING`
- `SCREENING -> REJECTED_DUPLICATE`
- `SCREENING -> AI_REVIEW`
- `AI_REVIEW -> APPROVED` (DB trigger requires matching `ai_intake_approvals` row inserted in the same transaction)
- `AI_REVIEW -> REJECTED_BY_AI`
- `APPROVED -> RETIRED`

---

## 4. Assumptions & Notes
1. **No Docker / Local Postgres in Current Sandbox**: `docker` and `psql` are not available in PATH and `localhost:5432` is not listening in this environment. All unit/integration tests that do not require a live PostgreSQL server (e.g., Jest with mocked Prisma, `packages/shared`, `apps/ai-gateway`, `packages/audit-canonical`, `packages/examvault-verify`) will be executed directly; Prisma migration SQL will be validated via `prisma validate` and documented in `docs/verification-report.md` with exact commands to run against Docker/Postgres.
2. **No Face-Auth Present**: No face-auth module exists in the repository; existing TOTP MFA (`otpauth`) is enforced after `VERIFIED`.
3. **Consent Wording**: Data-processing consent notice text is explicitly marked `[NEEDS LEGAL REVIEW]`.
