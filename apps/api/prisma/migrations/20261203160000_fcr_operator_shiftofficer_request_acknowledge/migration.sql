-- 2026-12-03 -- FCR: Operator and Shift Officer may REQUEST and ACKNOWLEDGE
-- filter cleaning requests (operator decision, same day as "an FCR is
-- acknowledged, not approved; the requester may acknowledge their own").
-- DATA migration only: no table, column, index or enum changes.
-- Add-only and idempotent: nothing is taken from any role, and every statement
-- skips rows that already carry the value. Roles other than OPERATOR and
-- SHIFTOFFICER are not touched (they stay ticked per role by a Super Admin).
-- A signed-in user gets the change at their next sign-in (the auth cache).

-- 1. roles.permissions: FCR_VIEW, FCR_REQUEST, FCR_APPROVE (= acknowledge) -----
UPDATE "roles" r
SET "permissions" = r."permissions" || (
  SELECT COALESCE(jsonb_agg(p), '[]'::jsonb)
  FROM jsonb_array_elements_text('["FCR_VIEW", "FCR_REQUEST", "FCR_APPROVE"]'::jsonb) p
  WHERE NOT r."permissions" ? p
)
WHERE r."name" IN ('OPERATOR', 'SHIFTOFFICER')
  AND jsonb_typeof(r."permissions") = 'array'
  AND NOT (r."permissions" ?& ARRAY['FCR_VIEW', 'FCR_REQUEST', 'FCR_APPROVE']);

-- 2. role_configs: the three FCR toggles (a Roles & Access save rebuilds the
--    mapped permissions from them) and the FCR menu ----------------------------
UPDATE "role_configs" rc
SET "permissions" = rc."permissions" || '{"fcr.view": true, "fcr.request": true, "fcr.approve": true}'::jsonb
WHERE rc."role" IN ('OPERATOR', 'SHIFTOFFICER')
  AND jsonb_typeof(rc."permissions") = 'object'
  AND (
    COALESCE(rc."permissions" ->> 'fcr.view', 'false') <> 'true'
    OR COALESCE(rc."permissions" ->> 'fcr.request', 'false') <> 'true'
    OR COALESCE(rc."permissions" ->> 'fcr.approve', 'false') <> 'true'
  );

UPDATE "role_configs" rc
SET "sidebar_items" = rc."sidebar_items" || '["fcr"]'::jsonb
WHERE rc."role" IN ('OPERATOR', 'SHIFTOFFICER')
  AND jsonb_typeof(rc."sidebar_items") = 'array'
  AND NOT rc."sidebar_items" ? 'fcr';

-- 3. tablet-access: the FCR tile, where the role already has a tablet list ----
-- (one statement per role: an UPDATE changes a row once, whatever it joins.)
UPDATE "system_config" sc
SET "config_value" = jsonb_set(sc."config_value", '{OPERATOR}', (sc."config_value" -> 'OPERATOR') || '["fcr"]'::jsonb),
    "updated_at" = now()
WHERE sc."config_key" = 'tablet-access'
  AND jsonb_typeof(sc."config_value" -> 'OPERATOR') = 'array'
  AND NOT (sc."config_value" -> 'OPERATOR') ? 'fcr';

UPDATE "system_config" sc
SET "config_value" = jsonb_set(sc."config_value", '{SHIFTOFFICER}', (sc."config_value" -> 'SHIFTOFFICER') || '["fcr"]'::jsonb),
    "updated_at" = now()
WHERE sc."config_key" = 'tablet-access'
  AND jsonb_typeof(sc."config_value" -> 'SHIFTOFFICER') = 'array'
  AND NOT (sc."config_value" -> 'SHIFTOFFICER') ? 'fcr';

-- 4. fcr-approval: both roles may request and acknowledge (key approveRoles) ---
INSERT INTO "system_config" ("config_key", "config_value", "config_type", "requires_reauth", "updated_at")
SELECT 'fcr-approval', '{"requestRoles": [], "approveRoles": []}'::jsonb, 'filter-management', true, now()
WHERE NOT EXISTS (SELECT 1 FROM "system_config" WHERE "config_key" = 'fcr-approval');

UPDATE "system_config" sc
SET "config_value" = sc."config_value" || jsonb_build_object('requestRoles', (
      SELECT jsonb_agg(DISTINCT x ORDER BY x)
      FROM jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(sc."config_value" -> 'requestRoles') = 'array' THEN sc."config_value" -> 'requestRoles' ELSE '[]'::jsonb END
        || '["OPERATOR", "SHIFTOFFICER"]'::jsonb) x)),
    "updated_at" = now()
WHERE sc."config_key" = 'fcr-approval'
  AND jsonb_typeof(sc."config_value") = 'object'
  -- COALESCE: a missing key compares as NULL, and NOT NULL would skip the row.
  AND NOT COALESCE(jsonb_typeof(sc."config_value" -> 'requestRoles') = 'array' AND (sc."config_value" -> 'requestRoles') ?& ARRAY['OPERATOR', 'SHIFTOFFICER'], false);

UPDATE "system_config" sc
SET "config_value" = sc."config_value" || jsonb_build_object('approveRoles', (
      SELECT jsonb_agg(DISTINCT x ORDER BY x)
      FROM jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(sc."config_value" -> 'approveRoles') = 'array' THEN sc."config_value" -> 'approveRoles' ELSE '[]'::jsonb END
        || '["OPERATOR", "SHIFTOFFICER"]'::jsonb) x)),
    "updated_at" = now()
WHERE sc."config_key" = 'fcr-approval'
  AND jsonb_typeof(sc."config_value") = 'object'
  -- COALESCE: a missing key compares as NULL, and NOT NULL would skip the row.
  AND NOT COALESCE(jsonb_typeof(sc."config_value" -> 'approveRoles') = 'array' AND (sc."config_value" -> 'approveRoles') ?& ARRAY['OPERATOR', 'SHIFTOFFICER'], false);

-- 5. action-reauth: requesting, acknowledging and rejecting an FCR ask these two
--    roles for their password (the operator's choice: the requester acknowledges
--    their own request as a separate, signed step). Adds the two roles to each
--    row; other roles on a row are kept. Only where the policy row exists.
UPDATE "system_config" sc
SET "config_value" = sc."config_value" || jsonb_build_object('REQUEST_FCR', (
      SELECT jsonb_agg(DISTINCT x ORDER BY x)
      FROM jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(sc."config_value" -> 'REQUEST_FCR') = 'array' THEN sc."config_value" -> 'REQUEST_FCR' ELSE '[]'::jsonb END
        || '["OPERATOR", "SHIFTOFFICER"]'::jsonb) x)),
    "updated_at" = now()
WHERE sc."config_key" = 'action-reauth'
  AND jsonb_typeof(sc."config_value") = 'object'
  -- COALESCE: a missing key compares as NULL, and NOT NULL would skip the row.
  AND NOT COALESCE(jsonb_typeof(sc."config_value" -> 'REQUEST_FCR') = 'array' AND (sc."config_value" -> 'REQUEST_FCR') ?& ARRAY['OPERATOR', 'SHIFTOFFICER'], false);

UPDATE "system_config" sc
SET "config_value" = sc."config_value" || jsonb_build_object('APPROVE_FCR', (
      SELECT jsonb_agg(DISTINCT x ORDER BY x)
      FROM jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(sc."config_value" -> 'APPROVE_FCR') = 'array' THEN sc."config_value" -> 'APPROVE_FCR' ELSE '[]'::jsonb END
        || '["OPERATOR", "SHIFTOFFICER"]'::jsonb) x)),
    "updated_at" = now()
WHERE sc."config_key" = 'action-reauth'
  AND jsonb_typeof(sc."config_value") = 'object'
  -- COALESCE: a missing key compares as NULL, and NOT NULL would skip the row.
  AND NOT COALESCE(jsonb_typeof(sc."config_value" -> 'APPROVE_FCR') = 'array' AND (sc."config_value" -> 'APPROVE_FCR') ?& ARRAY['OPERATOR', 'SHIFTOFFICER'], false);

UPDATE "system_config" sc
SET "config_value" = sc."config_value" || jsonb_build_object('REJECT_FCR', (
      SELECT jsonb_agg(DISTINCT x ORDER BY x)
      FROM jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(sc."config_value" -> 'REJECT_FCR') = 'array' THEN sc."config_value" -> 'REJECT_FCR' ELSE '[]'::jsonb END
        || '["OPERATOR", "SHIFTOFFICER"]'::jsonb) x)),
    "updated_at" = now()
WHERE sc."config_key" = 'action-reauth'
  AND jsonb_typeof(sc."config_value") = 'object'
  -- COALESCE: a missing key compares as NULL, and NOT NULL would skip the row.
  AND NOT COALESCE(jsonb_typeof(sc."config_value" -> 'REJECT_FCR') = 'array' AND (sc."config_value" -> 'REJECT_FCR') ?& ARRAY['OPERATOR', 'SHIFTOFFICER'], false);
