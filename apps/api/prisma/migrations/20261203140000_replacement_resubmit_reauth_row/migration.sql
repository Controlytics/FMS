-- 2026-12-03 (operator decision D5) -- "Resubmit Rejected Replacement Entry" gets
-- its own Action Re-auth row, RESUBMIT_REPLACEMENT_ENTRY.
--
-- DATA migration only: no table, column, index or enum changes.
--
-- The resubmit route used to sign under REVIEW_REPLACEMENT_SCHEDULE (the
-- reviewer's row), so the uploader's resubmit could not be switched on alone.
-- So that nothing changes on upgrade, the new row starts with exactly the roles
-- the review row holds today. Where the review row is not set (the shipped
-- baseline, this dev DB), nothing is written and the new row starts off, as the
-- review row was. Idempotent: skipped once the key exists.
UPDATE "system_config" sc
SET "config_value" = sc."config_value"
      || jsonb_build_object('RESUBMIT_REPLACEMENT_ENTRY', sc."config_value" -> 'REVIEW_REPLACEMENT_SCHEDULE'),
    "updated_at" = now()
WHERE sc."config_key" = 'action-reauth'
  AND jsonb_typeof(sc."config_value") = 'object'
  AND jsonb_typeof(sc."config_value" -> 'REVIEW_REPLACEMENT_SCHEDULE') = 'array'
  AND NOT sc."config_value" ? 'RESUBMIT_REPLACEMENT_ENTRY';
