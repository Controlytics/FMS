-- 2026-12-07 -- Editing APPROVED records (operator decision 2026-12-07, DECISIONS #58,
-- tasks/EDIT-APPROVED-RECORDS-PLAN.md).
--
-- One setting, approved-record-edit.mode, for approved filters, PM schedule visits and replacement
-- schedule rows: NOT_EDITABLE | REAPPROVE (default: the edit goes back through review and approval and
-- the record is not in force until approved again) | DIRECT (updated at once).
--
-- 1. SCHEMA (additive): edited_after_approval on the three record tables. Set when an approved record
--    is edited under REAPPROVE ("Approved record details changed by <user>"); cleared when it is
--    approved again. Existing rows: false.
-- 2. DATA:
--    - the setting row, inserted only where it is missing (REAPPROVE, the operator's default);
--    - SUPERVISOR and SHIFTOFFICER (the upload roles) may edit an approved PM visit: toggle
--      pm.edit_entry + PM_EDIT_ENTRY (+ PM_READ, already held). Deferred from 20261207120000 so the old
--      "date change to QA only" flow was never switched on for them;
--    - the password is asked when they edit an approved PM visit (EDIT_PM_SCHEDULE) or replacement row
--      (EDIT_REPLACEMENT_ENTRY, new). Only roles that exist on this server are written.
-- Idempotent; writes no audit-trail row. A signed-in user gets the privilege at the next sign-in.

-- 1. schema -------------------------------------------------------------------------------------------
ALTER TABLE "asset_instances" ADD COLUMN IF NOT EXISTS "edited_after_approval" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "pm_schedule_entries" ADD COLUMN IF NOT EXISTS "edited_after_approval" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "replacement_schedule_entries" ADD COLUMN IF NOT EXISTS "edited_after_approval" BOOLEAN NOT NULL DEFAULT false;

-- 2a. the setting ------------------------------------------------------------------------------------------
INSERT INTO "system_config" ("config_key", "config_value", "config_type", "requires_reauth", "updated_at")
SELECT 'approved-record-edit', '{"mode": "REAPPROVE"}'::jsonb, 'filter-management', true, now()
WHERE NOT EXISTS (SELECT 1 FROM "system_config" WHERE "config_key" = 'approved-record-edit');

-- 2b. Edit PM Entries for the upload roles -------------------------------------------------------------------
UPDATE "roles" r
SET "permissions" = (
  SELECT COALESCE(jsonb_agg(p ORDER BY p), '[]'::jsonb)
  FROM (
    SELECT DISTINCT p FROM (
      SELECT jsonb_array_elements_text(r."permissions") AS p
      UNION ALL
      SELECT jsonb_array_elements_text('["PM_EDIT_ENTRY", "PM_READ"]'::jsonb)
    ) s
  ) d
)
WHERE r."name" IN ('SUPERVISOR', 'SHIFTOFFICER')
  AND jsonb_typeof(r."permissions") = 'array'
  AND NOT (r."permissions" ?& ARRAY['PM_EDIT_ENTRY', 'PM_READ']);

UPDATE "role_configs" rc
SET "permissions" = rc."permissions" || '{"pm.edit_entry": true}'::jsonb
WHERE rc."role" IN ('SUPERVISOR', 'SHIFTOFFICER')
  AND jsonb_typeof(rc."permissions") = 'object'
  AND NOT rc."permissions" @> '{"pm.edit_entry": true}'::jsonb;

-- 2c. e-signature rows (SUPER_ADMIN kept where stored; only existing roles) ---------------------------------
-- One statement per action: an UPDATE joined to several rows applies only one of them to the target row.
UPDATE "system_config" sc
SET "config_value" = jsonb_set(sc."config_value", ARRAY[a.action],
  (CASE WHEN COALESCE(sc."config_value" -> a.action, '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
  || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
               WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
FROM (VALUES ('EDIT_PM_SCHEDULE')) AS a(action)
WHERE sc."config_key" = 'action-reauth'
  AND jsonb_typeof(sc."config_value") = 'object'
  AND sc."config_value" -> a.action IS DISTINCT FROM
      (CASE WHEN COALESCE(sc."config_value" -> a.action, '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
      || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                   WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);

UPDATE "system_config" sc
SET "config_value" = jsonb_set(sc."config_value", ARRAY[a.action],
  (CASE WHEN COALESCE(sc."config_value" -> a.action, '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
  || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
               WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb), true)
FROM (VALUES ('EDIT_REPLACEMENT_ENTRY')) AS a(action)
WHERE sc."config_key" = 'action-reauth'
  AND jsonb_typeof(sc."config_value") = 'object'
  AND sc."config_value" -> a.action IS DISTINCT FROM
      (CASE WHEN COALESCE(sc."config_value" -> a.action, '[]'::jsonb) ? 'SUPER_ADMIN' THEN '["SUPER_ADMIN"]'::jsonb ELSE '[]'::jsonb END)
      || COALESCE((SELECT jsonb_agg(t.x ORDER BY t.o) FROM jsonb_array_elements_text('["SUPERVISOR", "SHIFTOFFICER"]'::jsonb) WITH ORDINALITY AS t(x, o)
                   WHERE EXISTS (SELECT 1 FROM "roles" ro WHERE ro."name" = t.x)), '[]'::jsonb);
