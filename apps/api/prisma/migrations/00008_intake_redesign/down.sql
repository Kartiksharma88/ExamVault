-- Down migration for 00008_intake_redesign
DROP VIEW IF EXISTS "eligible_question_versions";
DROP TRIGGER IF EXISTS trg_prevent_ai_intake_approvals_mutation ON "ai_intake_approvals";
DROP FUNCTION IF EXISTS prevent_ai_intake_approvals_mutation();
DROP TABLE IF EXISTS "ai_calibration_reports" CASCADE;
DROP TABLE IF EXISTS "ai_intake_approvals" CASCADE;
DROP TABLE IF EXISTS "ai_intake_rationales" CASCADE;
DROP TABLE IF EXISTS "ai_intake_runs" CASCADE;
DROP TABLE IF EXISTS "lineage_locks" CASCADE;
DROP TABLE IF EXISTS "quarantine_records" CASCADE;
DROP TABLE IF EXISTS "examiner_selection_proposals" CASCADE;
DROP TABLE IF EXISTS "examiner_assignments" CASCADE;
DROP TABLE IF EXISTS "consent_records" CASCADE;
DROP TABLE IF EXISTS "examiner_documents" CASCADE;
DROP TABLE IF EXISTS "examiner_verification_tokens" CASCADE;
DROP TABLE IF EXISTS "examiner_profiles" CASCADE;
