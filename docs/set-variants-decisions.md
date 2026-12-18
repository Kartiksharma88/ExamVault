# Set Variant Modes — Preflight Inventory & Design Decisions

## 1. Existing Tables, Modules, and Functions (Preflight Inventory)

### Database Schema (`apps/api/prisma/schema.prisma`)
- `GenerationRequest` (`generation_requests`): `id`, `examId`, `blueprintVersionId`, `custodianGroupId`, `proposerId`, `status`, `setsCount`, `setMode`, `exportProfile`, `generateNotBefore`, `generateNotAfter`, `releaseNotBefore`, `answerKeyNotBefore`, `downloadRetentionMinutes`, `requestHash`, `rejectionReason`.
- `GenerationApproval` (`generation_approvals`): `id`, `requestId`, `approverId`, `requestHash`, `signature`, `timestamp`.
- `Paper` (`papers`): `id`, `examId`, `requestId`, `blueprintVersionId`, `setsCount`, `status`, `paperHash`, `seedCommit`, `revealedSeed`, `revealedSalt`, `publicManifest`, `validationSummary`, `failureReason`.
- `PaperArtifact` (`paper_artifacts`): `id`, `paperId`, `artifactType`, `ciphertextLocation`, `ciphertextSha256`, `keyCommitment`, `nonce`, `formatVersion`.
- `Question` (`questions`) & `QuestionVersion` (`question_versions`): `id`, `questionId`, `versionNo`, `status`, `encryptedContent`, `encryptedAnswer`, `contentCommitment`, `keyId`, `finalDifficulty`, `finalTimeSeconds`, `authorHandle`.
- `ApprovalPolicy` (`approval_policies`): `id`, `examId`, `subjectId`, `questionType`, `version`, `isActive`, `proposedById`, `approvedById`, `duplicateMediumAction`, etc.
- `AiCalibrationReport` (`ai_calibration_reports`): `id`, `examId`, `modelId`, `modelDigest`, `promptTemplateVersion`, `status`, `importedById`, `approvedById`, `reportJson`, `reportMarkdown`, `isDemo`.
- `AiGenerationBatch` (`ai_generation_batches`): legacy AI question-generation batch model (gated off by `AI_GENERATION_BATCH_ENABLED=false`).
- `AiKillSwitch` (`ai_kill_switches`): global and per-exam AI kill switch.
- `AuditEvent` (`audit_events`) & `AuditOutbox` (`audit_outbox`): immutable audit trail via `AuditService`.

### Shared Package (`packages/shared/src/`)
- `blueprint.schema.ts`: `BlueprintSchema`, `SectionSchema`, `validateBlueprintConsistency()`.
- `paper-validator.ts`: `validatePaper()`, `CandidateMetadata`, `ValidationResult`, `getDifficultyBinName()`.
- `csv.utils.ts`: `PaperCsvRow`, `AnswerKeyCsvRow`, `generateCsvString()`, `parseCsvString()`, `guardCsvCell()`.
- `schemas.ts`: `AuditAction`, `QuestionType`, `ProposePolicySchema`, `ApprovePolicySchema`, `CreateAiGenerationBatchSchema`.
- `crypto.vault.ts`: Shamir secret sharing & envelope encryption helpers.
- `cap-readiness.ts`: `computeCapMetrics()`, `computeSectionReadiness()`, `computePaperAuthorCaps()`.

### API Modules (`apps/api/src/`)
- `generation/generation.service.ts`: `GenerationService` (`proposeGenerationRequest`, `approveGenerationRequest`, `generatePaper`, `getPaper`, `cancelPaper`, `solveLocally`).
- `generation/generation.controller.ts`: `GenerationController` (`/generation/*`).
- `policies/policies.service.ts` & `policies/policies.controller.ts`: `PoliciesService` (`getOrCreateDefaultPolicy`, `proposePolicy`, `approvePolicy`, `getActivePolicy`).
- `ai/ai-gateway.client.ts`: `AiGatewayClient` (`/health`, `/v1/solve`, `/v1/review`, `/v1/test-connection`, `/v1/kill-switch`).
- `ai/ai-calibration.service.ts`: `AiCalibrationService` (`importReport`, `approveReport`, `wilsonInterval`).
- `ai/ai-governance.service.ts`: `AiGovernanceService` (`isKillSwitchActive`, `toRuntimeConfig`).
- `ai/ai-generation.service.ts`: `AiGenerationService` (legacy batch generation, gated by `AI_GENERATION_BATCH_ENABLED=false`).
- `crypto/crypto.service.ts` & `crypto/key-provider.interface.ts`: `CryptoService`, `KeyProvider` (`KEY_PROVIDER`).
- `audit/audit.service.ts`: `AuditService` (`log`).
- `questions/questions.service.ts` & `questions/questions.controller.ts`: question creation, editing, and submission.
- `internal/internal.controller.ts`: internal metadata-only endpoints.

### Other Services & Packages
- `apps/ai-gateway/src/`: `server.ts`, `types.ts`, `prompt-defense.ts`, `network-guard.ts`, `providers/` (`mock.provider.ts`, `local-ollama.provider.ts`).
- `apps/originality-service/`: `main.py`, `detector.py` (`OriginalityEngine`), `normalizer.py` (`Normalizer`).
- `apps/paper-selector/`: `main.py`, `selector_model.py`.
- `packages/examvault-verify/src/`: `paper-verifier.ts` (`PaperVerifier`), `cli.ts`.
- `apps/web/src/pages/`: `AdminGenerationPage.tsx`, `AdminPoliciesPage.tsx`, `AdminAiPage.tsx`, `QuestionEditorPage.tsx` (or equivalent).

---

## 2. Feature Flags for Legacy Modes
- `LEGACY_DISTINCT_SET_MODE_ENABLED=false`: Gates legacy `DIFFERENT_PER_SET` / `DISTINCT` set mode. Disabled by default.
- `LEGACY_PERMUTED_SET_MODE_ENABLED=false`: Gates legacy `SHUFFLED_SAME` / `PERMUTED` set mode. Disabled by default.
- `AI_GENERATION_BATCH_ENABLED=false`: Gates legacy `AiGenerationService.createAndRunBatch`. Already disabled by default.

---

## 3. Architectural & Design Decisions (Rule R6)
1. **Variant Mode Enum**: `VariantMode = 'NONE' | 'ORDER_SHUFFLE' | 'ORDER_AND_OPTION_SHUFFLE' | 'AI_VARIANTS'`. When `sets_count === 1`, `variant_mode` MUST be `NONE`. When `sets_count > 1`, `variant_mode` MUST be one of `ORDER_SHUFFLE | ORDER_AND_OPTION_SHUFFLE | AI_VARIANTS`.
2. **Legacy Compatibility**: `GenerationRequest.setMode` column is retained for existing rows/migrations; new columns `variantMode`, `baseAsSetA`, `estimatedSeconds`, `policySnapshotId` (or `setVariantPolicySnapshot`) are added to `GenerationRequest`. Legacy `SHUFFLED_SAME` / `DIFFERENT_PER_SET` are rejected when their feature flags are OFF (`false`).
3. **Pure Deterministic Functions**: All core algorithms (HMAC-SHA256 seeded Fisher-Yates with rejection sampling, `remapKeyByOrder`, `remapKeyByOptions`, `isOptionOrderLocked`, `checkOrderSets`, `checkPositionBalance`, `checkVariantDeterministic`, `decideVariant`, `checkSetEquivalence`, linked-block grouping) live in `@examvault/shared` as pure TypeScript functions with zero side effects and comprehensive table-driven unit tests.
4. **Linked Questions (`link_group_id`)**: Stored on `Question` (`linkGroupId`, nullable UUID/string). All questions sharing a `link_group_id` must belong to the same `subjectId` (validated at creation/update/submission). During selection and order shuffling, linked questions are grouped into contiguous blocks preserving their internal relative order.
5. **Option Lock (`option_order_locked` & `lock_suggested`)**: Stored on `Question` / `QuestionVersion`. `isOptionOrderLocked(options, optionOrderLockedFlag, customPatterns)` normalizes text with Unicode NFKC + lowercase and checks built-in English, Hindi, and transliterated patterns plus exam policy `optionLockPatterns`.
6. **Encrypted Variant Work Area**: During `AI_VARIANTS` generation, intermediate variants are stored in a dedicated table `variant_work_items` encrypted with AES-256-GCM using a per-request ephemeral working key wrapped by `KeyProvider`, with AAD = `${requestId}|${setCode}|${position}`. On `SEAL`, `CANCEL`, or `FAIL`, all `variant_work_items` rows and wrapped keys are crypto-erased (deleted and key zeroed) and `WORK_AREA_DESTROYED` is audited.
7. **Originality `comparePair`**: Exposed as `POST /compare-pair` on `originality-service` (and `POST /internal/originality/compare-pair` or direct worker call), returning `rawSimilarity` and `maskedSimilarity` (number-masked), restricted to internal assembly-worker calls.
8. **Variant Calibration Gate**: Stored per exam via `VariantCalibrationReport` (or `AiCalibrationReport` with `calibrationType = 'VARIANT'`) and `Exam.variantGateStatus` (`NOT_CALIBRATED | OPEN | CLOSED`). Two distinct admins must import and approve the report, which is bound to generator model digest, verification model digest, and prompt template version.
9. **Generation Phases**: `Paper.generationPhase` tracks `SELECTING | ASSEMBLING | SHUFFLING | VARIANTS | VALIDATING | SEALING`.
10. **Fail-Closed Principle**: Any missing data, AI unavailability, digest mismatch, closed gate, or failed deterministic/equivalence check holds or fails the generation—never falls back silently unless `variant_failure_action === 'FALLBACK_TO_BASE'` is explicitly approved in `set_variant_policy` and within `max_fallback_percent`.
