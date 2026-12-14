-- Down migration for 00007_remove_reviewer_moderator
-- Re-adds dropped columns and re-enables REVIEWER/MODERATOR accounts (data in dropped tables cannot be restored without backup)
UPDATE "users" SET "is_active" = true WHERE "role" IN ('REVIEWER', 'MODERATOR');
ALTER TABLE "approvals" DROP COLUMN IF EXISTS "approval_path";
