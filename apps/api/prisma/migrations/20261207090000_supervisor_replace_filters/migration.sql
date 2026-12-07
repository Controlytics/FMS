-- 2026-12-07 -- The SUPERVISOR may replace filters, on the web and on the tablet
-- (operator decision 2026-12-07, DECISIONS #56: "Both replace, web + tablet").
--
-- The SOP privilege table (from the Design Specification) gives the Supervisor
-- and the Shift Officer tablet "Replacement Filters" but web "Filter Replacement
-- Activity" to the Operator only. FMS has ONE privilege for both, "Replace
-- Filters" (toggle filters.replace = FILTER_REPLACE + ASSET_READ), so that split
-- cannot be configured. The operator chose: Supervisor and Shift Officer replace
-- on both. The Shift Officer already holds it; this gives it to the Supervisor.
--
-- DATA migration only: no table, column, index or enum changes.
-- Add-only for the SUPERVISOR role: it grants FILTER_REPLACE (+ ASSET_READ, which
-- the role already holds) and ticks filters.replace on every database it runs on,
-- installed servers included at their next upgrade, even where a Super Admin had
-- taken it away. Like 20261206090000 it writes no audit-trail row.
-- The password for a replacement is already asked of the Supervisor
-- (action-reauth REPLACE_FILTER = SUPERVISOR in the install baseline); nothing
-- changes there. Idempotent: each statement skips a row that already holds the
-- value. Other roles are not touched. A signed-in user gets the change at their
-- next sign-in.

-- 1. roles.permissions: SUPERVISOR + FILTER_REPLACE, ASSET_READ (sorted, as the
--    install baseline and 20261206090000 keep them) ----------------------------
UPDATE "roles" r
SET "permissions" = (
  SELECT COALESCE(jsonb_agg(p ORDER BY p), '[]'::jsonb)
  FROM (
    SELECT DISTINCT p FROM (
      SELECT jsonb_array_elements_text(r."permissions") AS p
      UNION ALL
      SELECT jsonb_array_elements_text('["FILTER_REPLACE", "ASSET_READ"]'::jsonb)
    ) s
  ) d
)
WHERE r."name" = 'SUPERVISOR'
  AND jsonb_typeof(r."permissions") = 'array'
  AND NOT (r."permissions" ?& ARRAY['FILTER_REPLACE', 'ASSET_READ']);

-- 2. role_configs: the "Replace Filters" toggle, kept in step with step 1 (a
--    Roles & Access save rebuilds the mapped permissions from the toggles, so a
--    toggle left false would silently take FILTER_REPLACE away again) ----------
UPDATE "role_configs" rc
SET "permissions" = rc."permissions" || '{"filters.replace": true}'::jsonb
WHERE rc."role" = 'SUPERVISOR'
  AND jsonb_typeof(rc."permissions") = 'object'
  AND NOT rc."permissions" @> '{"filters.replace": true}'::jsonb;
