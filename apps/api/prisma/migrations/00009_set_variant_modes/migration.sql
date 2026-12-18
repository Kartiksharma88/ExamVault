-- Milestone (c)-(h): Set Variant Modes schema & immutability triggers

ALTER TABLE "exams"
  ADD COLUMN IF NOT EXISTS "variant_gate_status" VARCHAR(32) NOT NULL DEFAULT 'NOT_CALIBRATED',
  ADD COLUMN IF NOT EXISTS "active_variant_calibration_id" UUID;

ALTER TABLE "questions"
  ADD COLUMN IF NOT EXISTS "link_group_id" UUID,
  ADD COLUMN IF NOT EXISTS "option_order_locked" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "lock_suggested" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "generation_requests"
  ADD COLUMN IF NOT EXISTS "variant_mode" VARCHAR(32) NOT NULL DEFAULT 'NONE',
  ADD COLUMN IF NOT EXISTS "base_as_set_a" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "estimated_seconds" INTEGER,
  ADD COLUMN IF NOT EXISTS "variant_policy_version" INTEGER;

ALTER TABLE "papers"
  ADD COLUMN IF NOT EXISTS "variant_mode" VARCHAR(32) NOT NULL DEFAULT 'NONE',
  ADD COLUMN IF NOT EXISTS "generation_phase" VARCHAR(32) NOT NULL DEFAULT 'SELECTING',
  ADD COLUMN IF NOT EXISTS "variant_progress" JSONB;

CREATE TABLE IF NOT EXISTS "set_variant_policies" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "exam_id" UUID NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "allowed_modes" JSONB NOT NULL,
  "default_mode" VARCHAR(32) NOT NULL DEFAULT 'ORDER_SHUFFLE',
  "min_position_change_percent" INTEGER NOT NULL DEFAULT 70,
  "max_single_position_share_percent" INTEGER NOT NULL DEFAULT 40,
  "option_lock_patterns" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "verify_solves" INTEGER NOT NULL DEFAULT 3,
  "verify_min_agreement" INTEGER NOT NULL DEFAULT 3,
  "verify_agreement_ack" TEXT,
  "equivalence_runs" INTEGER NOT NULL DEFAULT 2,
  "variant_difficulty_tolerance" DOUBLE PRECISION NOT NULL DEFAULT 10,
  "variant_time_tolerance_percent" DOUBLE PRECISION NOT NULL DEFAULT 20,
  "min_structural_similarity" DOUBLE PRECISION NOT NULL DEFAULT 0.80,
  "max_raw_similarity" DOUBLE PRECISION NOT NULL DEFAULT 0.97,
  "variant_max_attempts" INTEGER NOT NULL DEFAULT 3,
  "variant_failure_action" VARCHAR(32) NOT NULL DEFAULT 'FAIL_GENERATION',
  "max_fallback_percent" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "set_mean_difficulty_tolerance" DOUBLE PRECISION NOT NULL DEFAULT 3,
  "set_time_tolerance_percent" DOUBLE PRECISION NOT NULL DEFAULT 5,
  "allowed_strategies" JSONB NOT NULL DEFAULT '["VALUE_CHANGE","OPTION_CHANGE","CONTEXT_CHANGE","COMBINED"]'::jsonb,
  "duplicate_medium_action" VARCHAR(32) NOT NULL DEFAULT 'REJECT',
  "proposed_by_id" UUID NOT NULL,
  "approved_by_id" UUID,
  "approved_at" TIMESTAMPTZ,
  "is_active" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "set_variant_policies_exam_id_version_key" UNIQUE ("exam_id", "version")
);

CREATE INDEX IF NOT EXISTS "set_variant_policies_exam_id_is_active_idx"
  ON "set_variant_policies" ("exam_id", "is_active");

CREATE TABLE IF NOT EXISTS "variant_calibration_reports" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "exam_id" UUID NOT NULL,
  "generator_model_id" VARCHAR(128) NOT NULL,
  "generator_model_digest" VARCHAR(128) NOT NULL,
  "verifier_model_id" VARCHAR(128) NOT NULL,
  "verifier_model_digest" VARCHAR(128) NOT NULL,
  "prompt_template_version" VARCHAR(64) NOT NULL,
  "max_bad_variant_acceptance_rate" DOUBLE PRECISION NOT NULL,
  "max_false_reject_rate" DOUBLE PRECISION NOT NULL,
  "measured_bad_variant_acceptance_rate" DOUBLE PRECISION NOT NULL,
  "measured_false_reject_rate" DOUBLE PRECISION NOT NULL,
  "measured_seconds_per_variant" DOUBLE PRECISION NOT NULL DEFAULT 15,
  "report_json" JSONB NOT NULL,
  "report_markdown" TEXT NOT NULL,
  "is_synthetic" BOOLEAN NOT NULL DEFAULT false,
  "status" VARCHAR(32) NOT NULL DEFAULT 'PENDING',
  "imported_by_id" UUID NOT NULL,
  "approved_by_id" UUID,
  "approved_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "variant_calibration_reports_exam_id_status_idx"
  ON "variant_calibration_reports" ("exam_id", "status");

CREATE TABLE IF NOT EXISTS "variant_work_items" (
  "id" UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "request_id" UUID NOT NULL,
  "paper_id" UUID NOT NULL,
  "set_code" VARCHAR(8) NOT NULL,
  "position" INTEGER NOT NULL,
  "base_version_id" UUID NOT NULL,
  "status" VARCHAR(32) NOT NULL DEFAULT 'PENDING',
  "attempts_used" INTEGER NOT NULL DEFAULT 0,
  "encrypted_payload" BYTEA,
  "nonce" BYTEA,
  "tag" BYTEA,
  "wrapped_key" BYTEA,
  "key_id" VARCHAR(64),
  "deterministic_result" JSONB,
  "solve_results" JSONB,
  "equivalence_results" JSONB,
  "decision" VARCHAR(32),
  "reason_codes" JSONB,
  "variant_hash" VARCHAR(64),
  "strategy" VARCHAR(32),
  "is_fallback" BOOLEAN NOT NULL DEFAULT false,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "variant_work_items_request_id_set_code_position_key" UNIQUE ("request_id", "set_code", "position")
);

CREATE INDEX IF NOT EXISTS "variant_work_items_paper_id_idx"
  ON "variant_work_items" ("paper_id");

-- Enforce immutability of variant_mode, sets_count, base_as_set_a, request_hash after proposal
CREATE OR REPLACE FUNCTION prevent_generation_request_param_mutation()
RETURNS TRIGGER AS $$
BEGIN
  IF NEW.variant_mode IS DISTINCT FROM OLD.variant_mode
     OR NEW.sets_count IS DISTINCT FROM OLD.sets_count
     OR NEW.base_as_set_a IS DISTINCT FROM OLD.base_as_set_a
     OR NEW.request_hash IS DISTINCT FROM OLD.request_hash THEN
    RAISE EXCEPTION 'IMMUTABLE_REQUEST: variant_mode, sets_count, base_as_set_a, and request_hash cannot be modified after proposal';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_generation_request_immutable ON "generation_requests";
CREATE TRIGGER trg_generation_request_immutable
  BEFORE UPDATE ON "generation_requests"
  FOR EACH ROW
  EXECUTE FUNCTION prevent_generation_request_param_mutation();
