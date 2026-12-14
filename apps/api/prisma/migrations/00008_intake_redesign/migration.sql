-- Migration 00008: Question-Intake Redesign Schema, State Machine, Triggers & Eligibility View

-- 1. Extend question_status enum
ALTER TYPE "question_status" ADD VALUE IF NOT EXISTS 'AI_REVIEW';
ALTER TYPE "question_status" ADD VALUE IF NOT EXISTS 'REJECTED_DUPLICATE';
ALTER TYPE "question_status" ADD VALUE IF NOT EXISTS 'REJECTED_BY_AI';

-- 2. Exams: AI calibration gate
ALTER TABLE "exams"
  ADD COLUMN IF NOT EXISTS "ai_intake_status" VARCHAR(32) NOT NULL DEFAULT 'NOT_CALIBRATED',
  ADD COLUMN IF NOT EXISTS "active_calibration_id" UUID;

-- 3. Question versions: lineage, author handle, difficulty source
ALTER TABLE "question_versions"
  ADD COLUMN IF NOT EXISTS "lineage_id" UUID,
  ADD COLUMN IF NOT EXISTS "author_handle" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "final_difficulty_source" VARCHAR(32);

UPDATE "question_versions" SET "lineage_id" = "question_id" WHERE "lineage_id" IS NULL;

-- 4. Approval policies: cap, bank size, intake decision, rate limits, calibration thresholds
ALTER TABLE "approval_policies"
  ADD COLUMN IF NOT EXISTS "examiner_share_cap_percent" INTEGER NOT NULL DEFAULT 10,
  ADD COLUMN IF NOT EXISTS "bank_multiplier" INTEGER NOT NULL DEFAULT 10,
  ADD COLUMN IF NOT EXISTS "paper_question_count" INTEGER,
  ADD COLUMN IF NOT EXISTS "require_two_admin_selection" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "duplicate_medium_action" VARCHAR(16) NOT NULL DEFAULT 'REJECT',
  ADD COLUMN IF NOT EXISTS "ai_runs_solve" INTEGER NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS "min_key_agreement" INTEGER NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS "stability_min" INTEGER NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS "topic_confidence_min" DOUBLE PRECISION NOT NULL DEFAULT 0.8,
  ADD COLUMN IF NOT EXISTS "difficulty_gap_tolerance" DOUBLE PRECISION NOT NULL DEFAULT 30,
  ADD COLUMN IF NOT EXISTS "flag_actions" JSONB,
  ADD COLUMN IF NOT EXISTS "per_lineage_attempt_limit" INTEGER NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS "submission_rate_per_min" INTEGER NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS "submission_rate_per_day" INTEGER NOT NULL DEFAULT 50,
  ADD COLUMN IF NOT EXISTS "min_wrong_key_detection_rate" DOUBLE PRECISION NOT NULL DEFAULT 0.90,
  ADD COLUMN IF NOT EXISTS "max_false_reject_rate" DOUBLE PRECISION NOT NULL DEFAULT 0.15,
  ADD COLUMN IF NOT EXISTS "rejected_doc_retention_days" INTEGER NOT NULL DEFAULT 30;

-- 5. Examiner profiles, tokens, documents, consents
CREATE TABLE IF NOT EXISTS "examiner_profiles" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL UNIQUE REFERENCES "users"("id") ON DELETE CASCADE,
  "full_name" VARCHAR(255) NOT NULL,
  "email" VARCHAR(255) NOT NULL UNIQUE,
  "phone" VARCHAR(64) NOT NULL,
  "institution" VARCHAR(255) NOT NULL,
  "designation" VARCHAR(255) NOT NULL,
  "highest_degree" VARCHAR(128) NOT NULL,
  "highest_field" VARCHAR(128) NOT NULL,
  "highest_institution" VARCHAR(255) NOT NULL,
  "highest_year" INTEGER NOT NULL,
  "years_experience" INTEGER NOT NULL,
  "subjects_of_expertise" JSONB NOT NULL,
  "prior_experience" TEXT,
  "optional_links" JSONB,
  "coaching_affiliation" BOOLEAN NOT NULL DEFAULT false,
  "coaching_details" TEXT,
  "status" VARCHAR(32) NOT NULL DEFAULT 'EMAIL_UNVERIFIED',
  "rejection_reason" TEXT,
  "verified_by_id" UUID,
  "verified_at" TIMESTAMPTZ,
  "email_verified_at" TIMESTAMPTZ,
  "quarantined" BOOLEAN NOT NULL DEFAULT false,
  "quarantined_at" TIMESTAMPTZ,
  "quarantined_reason" TEXT,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idx_examiner_profiles_status" ON "examiner_profiles"("status");
CREATE INDEX IF NOT EXISTS "idx_examiner_profiles_quarantined" ON "examiner_profiles"("quarantined");

CREATE TABLE IF NOT EXISTS "examiner_verification_tokens" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "examiner_profile_id" UUID NOT NULL REFERENCES "examiner_profiles"("id") ON DELETE CASCADE,
  "token_hash" VARCHAR(64) NOT NULL UNIQUE,
  "expires_at" TIMESTAMPTZ NOT NULL,
  "used_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idx_examiner_verif_tokens_profile" ON "examiner_verification_tokens"("examiner_profile_id");

CREATE TABLE IF NOT EXISTS "examiner_documents" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "examiner_profile_id" UUID NOT NULL REFERENCES "examiner_profiles"("id") ON DELETE CASCADE,
  "doc_type" VARCHAR(32) NOT NULL,
  "original_filename" VARCHAR(255) NOT NULL,
  "mime_type" VARCHAR(64) NOT NULL,
  "size_bytes" INTEGER NOT NULL,
  "sha256" VARCHAR(64) NOT NULL,
  "object_key" VARCHAR(512) NOT NULL,
  "wrapped_key" BYTEA NOT NULL,
  "nonce" BYTEA NOT NULL,
  "tag" BYTEA NOT NULL,
  "key_id" VARCHAR(64) NOT NULL,
  "retention_delete_after" TIMESTAMPTZ,
  "deleted_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE("examiner_profile_id", "doc_type")
);
CREATE INDEX IF NOT EXISTS "idx_examiner_documents_retention" ON "examiner_documents"("retention_delete_after");

CREATE TABLE IF NOT EXISTS "consent_records" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "examiner_profile_id" UUID NOT NULL REFERENCES "examiner_profiles"("id") ON DELETE CASCADE,
  "consent_type" VARCHAR(64) NOT NULL,
  "version" VARCHAR(32) NOT NULL,
  "accepted_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "ip_hash" VARCHAR(64)
);
CREATE INDEX IF NOT EXISTS "idx_consent_records_profile" ON "consent_records"("examiner_profile_id");

-- 6. Examiner assignments & selection proposals
CREATE TABLE IF NOT EXISTS "examiner_assignments" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "exam_id" UUID NOT NULL REFERENCES "exams"("id") ON DELETE CASCADE,
  "subject_id" UUID NOT NULL REFERENCES "subjects"("id") ON DELETE CASCADE,
  "examiner_id" UUID NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "status" VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
  "selected_by_id" UUID NOT NULL,
  "approved_by_id" UUID,
  "selected_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "valid_from" TIMESTAMPTZ NOT NULL,
  "valid_to" TIMESTAMPTZ NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE("exam_id", "subject_id", "examiner_id")
);
CREATE INDEX IF NOT EXISTS "idx_examiner_assignments_examiner_status" ON "examiner_assignments"("examiner_id", "status");
CREATE INDEX IF NOT EXISTS "idx_examiner_assignments_exam_subject" ON "examiner_assignments"("exam_id", "subject_id");

CREATE TABLE IF NOT EXISTS "examiner_selection_proposals" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "exam_id" UUID NOT NULL REFERENCES "exams"("id") ON DELETE CASCADE,
  "subject_id" UUID NOT NULL REFERENCES "subjects"("id") ON DELETE CASCADE,
  "examiner_id" UUID NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "valid_from" TIMESTAMPTZ NOT NULL,
  "valid_to" TIMESTAMPTZ NOT NULL,
  "proposer_id" UUID NOT NULL,
  "approver_id" UUID,
  "status" VARCHAR(32) NOT NULL DEFAULT 'PENDING',
  "rejection_reason" TEXT,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "approved_at" TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS "idx_examiner_selection_proposals" ON "examiner_selection_proposals"("exam_id", "subject_id", "status");

-- 7. Quarantine & Lineage locks
CREATE TABLE IF NOT EXISTS "quarantine_records" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "examiner_id" UUID NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "action" VARCHAR(32) NOT NULL,
  "reason" TEXT NOT NULL,
  "proposed_by_id" UUID NOT NULL,
  "approved_by_id" UUID,
  "status" VARCHAR(32) NOT NULL DEFAULT 'PENDING',
  "sealed_paper_count" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "applied_at" TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS "idx_quarantine_records_examiner" ON "quarantine_records"("examiner_id", "status");

CREATE TABLE IF NOT EXISTS "lineage_locks" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "question_id" UUID NOT NULL UNIQUE REFERENCES "questions"("id") ON DELETE CASCADE,
  "attempt_count" INTEGER NOT NULL DEFAULT 0,
  "is_locked" BOOLEAN NOT NULL DEFAULT false,
  "locked_at" TIMESTAMPTZ,
  "lock_reason" VARCHAR(255),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 8. AI Intake runs, rationales, append-only approvals, calibration reports
CREATE TABLE IF NOT EXISTS "ai_intake_runs" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "question_version_id" UUID NOT NULL REFERENCES "question_versions"("id") ON DELETE CASCADE,
  "model_id" VARCHAR(128) NOT NULL,
  "model_digest" VARCHAR(128) NOT NULL,
  "prompt_template_version" VARCHAR(64) NOT NULL,
  "params_hash" VARCHAR(64) NOT NULL,
  "policy_snapshot_id" UUID NOT NULL,
  "agreement_count" INTEGER NOT NULL,
  "modal_frequency" INTEGER NOT NULL,
  "ai_solve_runs" INTEGER NOT NULL,
  "ai_difficulty_median" DOUBLE PRECISION,
  "ai_time_median" INTEGER,
  "flag_codes" JSONB NOT NULL,
  "ai_chosen_option" VARCHAR(32),
  "outcome" VARCHAR(16) NOT NULL,
  "reason_codes" JSONB NOT NULL,
  "error_code" VARCHAR(64),
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idx_ai_intake_runs_version" ON "ai_intake_runs"("question_version_id");

CREATE TABLE IF NOT EXISTS "ai_intake_rationales" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "intake_run_id" UUID NOT NULL REFERENCES "ai_intake_runs"("id") ON DELETE CASCADE,
  "encrypted_rationales" BYTEA NOT NULL,
  "nonce" BYTEA NOT NULL,
  "tag" BYTEA NOT NULL,
  "wrapped_key" BYTEA NOT NULL,
  "key_id" VARCHAR(64) NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idx_ai_intake_rationales_run" ON "ai_intake_rationales"("intake_run_id");

CREATE TABLE IF NOT EXISTS "ai_intake_approvals" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "question_id" UUID NOT NULL,
  "version_no" INTEGER NOT NULL,
  "content_commitment" VARCHAR(128) NOT NULL,
  "model_id" VARCHAR(128) NOT NULL,
  "model_digest" VARCHAR(128) NOT NULL,
  "prompt_template_version" VARCHAR(64) NOT NULL,
  "policy_snapshot_id" UUID NOT NULL,
  "mechanical_results" JSONB NOT NULL,
  "decision_inputs" JSONB NOT NULL,
  "final_difficulty" DOUBLE PRECISION NOT NULL,
  "final_time_seconds" INTEGER NOT NULL,
  "difficulty_source" VARCHAR(32) NOT NULL DEFAULT 'COMBINED_ESTIMATE',
  "timestamp" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "signature" VARCHAR(512) NOT NULL,
  UNIQUE("question_id", "version_no")
);
CREATE INDEX IF NOT EXISTS "idx_ai_intake_approvals_policy" ON "ai_intake_approvals"("policy_snapshot_id");

CREATE OR REPLACE FUNCTION prevent_ai_intake_approvals_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'ai_intake_approvals is append-only: UPDATE and DELETE are forbidden';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_prevent_ai_intake_approvals_mutation ON "ai_intake_approvals";
CREATE TRIGGER trg_prevent_ai_intake_approvals_mutation
BEFORE UPDATE OR DELETE ON "ai_intake_approvals"
FOR EACH ROW EXECUTE FUNCTION prevent_ai_intake_approvals_mutation();

CREATE TABLE IF NOT EXISTS "ai_calibration_reports" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "exam_id" UUID NOT NULL REFERENCES "exams"("id") ON DELETE CASCADE,
  "model_id" VARCHAR(128) NOT NULL,
  "model_digest" VARCHAR(128) NOT NULL,
  "prompt_template_version" VARCHAR(64) NOT NULL,
  "min_wrong_key_detection_rate" DOUBLE PRECISION NOT NULL,
  "max_false_reject_rate" DOUBLE PRECISION NOT NULL,
  "measured_wrong_key_detection_rate" DOUBLE PRECISION NOT NULL,
  "measured_false_reject_rate" DOUBLE PRECISION NOT NULL,
  "report_json" JSONB NOT NULL,
  "report_markdown" TEXT NOT NULL,
  "is_demo" BOOLEAN NOT NULL DEFAULT false,
  "status" VARCHAR(32) NOT NULL DEFAULT 'PENDING',
  "imported_by_id" UUID NOT NULL,
  "approved_by_id" UUID,
  "approved_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "idx_ai_calibration_reports_exam_status" ON "ai_calibration_reports"("exam_id", "status");

-- 9. Update valid_state_transitions and state machine trigger (Section 5.1)
DELETE FROM "valid_state_transitions";
INSERT INTO "valid_state_transitions" ("from_status", "to_status") VALUES
  ('DRAFT', 'SUBMITTED'),
  ('SUBMITTED', 'SCREENING'),
  ('SCREENING', 'REJECTED_DUPLICATE'),
  ('SCREENING', 'AI_REVIEW'),
  ('AI_REVIEW', 'APPROVED'),
  ('AI_REVIEW', 'REJECTED_BY_AI'),
  ('APPROVED', 'RETIRED');

CREATE OR REPLACE FUNCTION check_state_machine_transition()
RETURNS TRIGGER AS $$
BEGIN
  IF OLD.status = NEW.status THEN
    RETURN NEW;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM "valid_state_transitions"
    WHERE "from_status" = OLD.status::text AND "to_status" = NEW.status::text
  ) THEN
    RAISE EXCEPTION 'Invalid state transition from % to %', OLD.status, NEW.status;
  END IF;

  IF OLD.status::text = 'AI_REVIEW' AND NEW.status::text = 'APPROVED' THEN
    IF NOT EXISTS (
      SELECT 1 FROM "ai_intake_approvals" a
      WHERE a.question_id = NEW.question_id
        AND a.version_no = NEW.version_no
        AND a.content_commitment = NEW.content_commitment
    ) THEN
      RAISE EXCEPTION 'AI_REVIEW -> APPROVED requires a matching ai_intake_approvals record in the same transaction';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 10. Update eligible_question_versions view (Section 8)
CREATE OR REPLACE VIEW "eligible_question_versions" AS
SELECT
  qv.id,
  qv.question_id,
  qv.version_no,
  qv.author_id,
  qv.author_handle,
  qv.content_commitment,
  qv.final_difficulty,
  qv.final_time_seconds,
  q.subject_id,
  q.topic_id,
  q.type,
  q.difficulty,
  q.estimated_time,
  q.marks,
  q.negative_marks
FROM "question_versions" qv
JOIN "questions" q ON q.id = qv.question_id
LEFT JOIN "examiner_profiles" ep ON ep.user_id = qv.author_id
WHERE qv.status = 'APPROVED'
  AND qv.retired_by_id IS NULL
  AND qv.superseded_at IS NULL
  AND COALESCE(ep.quarantined, false) = false
  AND (
    EXISTS (
      SELECT 1 FROM "ai_intake_approvals" aia
      WHERE aia.question_id = qv.question_id
        AND aia.version_no = qv.version_no
        AND aia.content_commitment = qv.content_commitment
    )
    OR EXISTS (
      SELECT 1 FROM "approvals" app
      WHERE app.question_id = qv.question_id
        AND app.version_no = qv.version_no
        AND app.content_commitment = qv.content_commitment
        AND app.approval_path = 'LEGACY_HUMAN'
        AND app.decision = 'APPROVE'
    )
  );
