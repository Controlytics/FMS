-- 2026-12-03 -- OQ findings: two role settings that disagreed with the signed
-- role matrix (DS). DATA migration only: no table, column, index or enum changes.
-- Idempotent: every statement skips rows that already carry the target value.
--
-- 1. Supervisor and Shift Officer: no Audit Trail.
--    The DS lists "NO Audit Trail" for both. Their Audit Trail MENU was already
--    off (role_configs.sidebar_items has no 'audit'), but the "View Audit Trail"
--    permission (audit.view -> AUDIT_READ) was still on, so the page opened when
--    its address was typed. Fixed only where the menu is off: a site that gave
--    either role the Audit Trail menu on purpose keeps it.
--    All three audit toggles go off, because audit.export and audit.delete grant
--    AUDIT_READ too: one left on would put AUDIT_READ back at the next Roles &
--    Access save. A signed-in user keeps the old permission until they sign in
--    again (the auth cache).
--
-- 2. QA: Filter Cleaning Analytics on the dashboard.
--    QA held every analytics sub-card (stage distribution, cycle status, daily /
--    monthly chart) but not the block that contains them ('filter_analytics'), so
--    nothing showed. QA holds CYCLE_READ, which the block's data needs. Appended
--    only when QA has a stored card list that lacks it; the rest of the setting is
--    not rewritten.

-- 1a. roles.permissions -------------------------------------------------------
UPDATE "roles" r
SET "permissions" = (
  SELECT COALESCE(jsonb_agg(p), '[]'::jsonb)
  FROM jsonb_array_elements(r."permissions") p
  WHERE p #>> '{}' NOT IN ('AUDIT_READ', 'AUDIT_EXPORT', 'AUDIT_DELETE')
)
WHERE r."name" IN ('SUPERVISOR', 'SHIFTOFFICER')
  AND jsonb_typeof(r."permissions") = 'array'
  AND (r."permissions" ? 'AUDIT_READ' OR r."permissions" ? 'AUDIT_EXPORT' OR r."permissions" ? 'AUDIT_DELETE')
  AND EXISTS (
    SELECT 1 FROM "role_configs" rc
    WHERE rc."role" = r."name"
      AND jsonb_typeof(rc."sidebar_items") = 'array'
      AND jsonb_array_length(rc."sidebar_items") > 0
      AND NOT rc."sidebar_items" ? 'audit'
  );

-- 1b. role_configs.permissions (the stored toggle map a save rebuilds from) -----
UPDATE "role_configs" rc
SET "permissions" = rc."permissions"
  || '{"audit.view": false, "audit.export": false, "audit.delete": false}'::jsonb
WHERE rc."role" IN ('SUPERVISOR', 'SHIFTOFFICER')
  AND jsonb_typeof(rc."permissions") = 'object'
  AND rc."permissions" <> '{}'::jsonb
  AND jsonb_typeof(rc."sidebar_items") = 'array'
  AND jsonb_array_length(rc."sidebar_items") > 0
  AND NOT rc."sidebar_items" ? 'audit'
  AND (
    COALESCE(rc."permissions" ->> 'audit.view', 'false') <> 'false'
    OR COALESCE(rc."permissions" ->> 'audit.export', 'false') <> 'false'
    OR COALESCE(rc."permissions" ->> 'audit.delete', 'false') <> 'false'
  );

-- 2. system_config 'dashboard-cards': QA gets the analytics block ----------------
UPDATE "system_config" sc
SET "config_value" = jsonb_set(
      sc."config_value",
      '{roles,QA}',
      (sc."config_value" -> 'roles' -> 'QA') || '["filter_analytics"]'::jsonb
    ),
    "updated_at" = now()
WHERE sc."config_key" = 'dashboard-cards'
  AND jsonb_typeof(sc."config_value" -> 'roles' -> 'QA') = 'array'
  AND NOT (sc."config_value" -> 'roles' -> 'QA') ? 'filter_analytics';
