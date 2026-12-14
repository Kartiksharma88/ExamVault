-- Migration 00007: Remove REVIEWER and MODERATOR workflow tables, preserve historical users & approvals

-- 1. Disable REVIEWER and MODERATOR accounts (preserve rows as read-only history)
UPDATE "users"
SET "is_active" = false
WHERE "role" IN ('REVIEWER', 'MODERATOR');

-- 2. Add approval_path to approvals so historical human approvals remain verifiable as LEGACY_HUMAN
ALTER TABLE "approvals"
  ADD COLUMN IF NOT EXISTS "approval_path" VARCHAR(32) NOT NULL DEFAULT 'LEGACY_HUMAN';

-- 3. Drop obsolete review, moderation, conflict, and hosted-AI governance tables
DROP TABLE IF EXISTS "duplicate_dispositions" CASCADE;
DROP TABLE IF EXISTS "reviews" CASCADE;
DROP TABLE IF EXISTS "review_assignments" CASCADE;
DROP TABLE IF EXISTS "review_rounds" CASCADE;
DROP TABLE IF EXISTS "conflict_declarations" CASCADE;
DROP TABLE IF EXISTS "ai_provider_data_policies" CASCADE;
DROP TABLE IF EXISTS "ai_provider_configs" CASCADE;
DROP TABLE IF EXISTS "ai_autonomy_acknowledgements" CASCADE;
DROP TABLE IF EXISTS "ai_retrospective_samples" CASCADE;

-- 4. Remove obsolete columns from approval_policies
ALTER TABLE "approval_policies"
  DROP COLUMN IF EXISTS "required_reviewers",
  DROP COLUMN IF EXISTS "require_blind_solve",
  DROP COLUMN IF EXISTS "require_moderator",
  DROP COLUMN IF EXISTS "require_language_review",
  DROP COLUMN IF EXISTS "max_review_days",
  DROP COLUMN IF EXISTS "reviewer_sees_ai_report",
  DROP COLUMN IF EXISTS "moderator_signoff_ai_reviewed",
  DROP COLUMN IF EXISTS "moderator_signoff_ai_generated",
  DROP COLUMN IF EXISTS "ai_provider_id",
  DROP COLUMN IF EXISTS "retrospective_sample_rate",
  DROP COLUMN IF EXISTS "autonomy_ack_expiry_days";

-- 5. Remove obsolete difficulty-conflict columns from question_versions
ALTER TABLE "question_versions"
  DROP COLUMN IF EXISTS "difficulty_conflict_flag",
  DROP COLUMN IF EXISTS "difficulty_conflict_resolved",
  DROP COLUMN IF EXISTS "difficulty_resolution_note",
  DROP COLUMN IF EXISTS "encrypted_diff_justification",
  DROP COLUMN IF EXISTS "diff_justification_nonce",
  DROP COLUMN IF EXISTS "diff_justification_tag",
  DROP COLUMN IF EXISTS "diff_justification_key";
