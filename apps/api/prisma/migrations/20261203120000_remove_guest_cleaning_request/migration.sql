-- Remove the "Guest filter cleaning request" feature (operator decision 2026-12-03: "remove entire concept of
-- guest filter cleaning request ... all the related data should be deleted").
--
-- The feature never had a table of its own. A guest request was:
--   * a `notifications` row of type GUEST_CLEANING_REQUEST          -> deleted here;
--   * the `system_config` row 'guest-cleaning-requests'
--     (which roles received them)                                  -> deleted here;
--   * an `audit_trail` row GUEST_CLEANING_REQUEST_SUBMITTED        -> deleted by the API at its next start, NOT
--     here: audit_trail is hash-chained and delete-protected, and the app's rule for deleting audit records is
--     to write one chained AUDIT_RECORDS_BULK_DELETED record first (who / which / why), which plain SQL cannot
--     compute. So this migration only leaves a one-time marker, and only when such records exist; the API
--     (modules/audit/purge-removed-guest-records.ts) deletes them with that record and removes the marker in the
--     same transaction. Operator decision 2026-12-03: delete them although it breaks the audit chain at that
--     position (verify-chain reports it, permanently).
-- Then the enum value goes (Prisma's own AlterEnum pattern).

BEGIN;

DELETE FROM "notifications" WHERE "type" = 'GUEST_CLEANING_REQUEST';

DELETE FROM "system_config" WHERE "config_key" = 'guest-cleaning-requests';

INSERT INTO "system_config" ("config_key", "config_value", "config_type", "requires_reauth", "updated_by")
SELECT 'pending-purge:guest-cleaning-request-audit',
       jsonb_build_object('reason', 'Guest filter cleaning request feature removed (migration 20261203120000)'),
       'maintenance', false, 'migration'
WHERE EXISTS (SELECT 1 FROM "audit_trail" WHERE "action" = 'GUEST_CLEANING_REQUEST_SUBMITTED')
ON CONFLICT ("config_key") DO NOTHING;

-- AlterEnum
CREATE TYPE "NotificationType_new" AS ENUM ('ACCOUNT_LOCKED', 'ACCOUNT_DISABLED', 'ACCOUNT_ENABLED', 'PASSWORD_RESET_REQUEST', 'PASSWORD_RESET_APPROVED', 'PASSWORD_RESET_REJECTED', 'USER_CREATED', 'USER_UPDATED', 'ROLE_CHANGED', 'USER_CREATION_REQUEST_SUBMITTED', 'USER_CREATION_REQUEST_APPROVED', 'USER_CREATION_REQUEST_REJECTED', 'DEVICE_ONLINE', 'DEVICE_OFFLINE', 'DEVICE_INACTIVITY', 'USER_LOGIN', 'USER_LOCKED', 'CHECKLIST_SUBMITTED', 'CHECKLIST_APPROVED', 'CHECKLIST_REJECTED', 'SYSTEM_ERROR', 'PM_OVERDUE', 'PM_OVERDUE_COMPLETED', 'PM_SCHEDULE_QNN', 'REPORT_REVIEW_REQUESTED', 'REPORT_REVIEW_APPROVED', 'REPORT_REVIEW_REJECTED', 'PASSWORD_EXPIRY_WARNING', 'PASSWORD_EXPIRED_NOTICE', 'STAGE_APPROVAL_REQUESTED', 'STAGE_APPROVAL_APPROVED', 'STAGE_APPROVAL_REJECTED', 'BLOCK_CHANGE_REQUESTED', 'BLOCK_CHANGE_APPROVED', 'BLOCK_CHANGE_REJECTED', 'AHU_STATE_REQUESTED', 'AHU_STATE_APPROVED', 'AHU_STATE_REJECTED', 'FCR_REQUESTED', 'FCR_APPROVED', 'FCR_REJECTED');
ALTER TABLE "notifications" ALTER COLUMN "type" TYPE "NotificationType_new" USING ("type"::text::"NotificationType_new");
ALTER TYPE "NotificationType" RENAME TO "NotificationType_old";
ALTER TYPE "NotificationType_new" RENAME TO "NotificationType";
DROP TYPE "public"."NotificationType_old";

COMMIT;
