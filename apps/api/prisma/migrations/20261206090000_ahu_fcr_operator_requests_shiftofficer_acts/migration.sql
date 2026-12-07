-- 2026-12-06 -- AHU ON/OFF and FCR: the OPERATOR raises the requests, the
-- SHIFTOFFICER takes the next action (operator decision 2026-12-06, DECISIONS #54:
-- "ahu and fcr request will sent by operator and shift officer will take next
-- action"; then "Migration + baseline", "remove the privileges that no longer
-- fit", "AHU on web and tablet", "AHU actions ask for the password like FCR").
--
--   AHU ON/OFF: Request = OPERATOR only; Switch (key approveRoles) = SHIFTOFFICER only.
--   FCR:        Request = OPERATOR only; Receive (key approveRoles) = SHIFTOFFICER only.
--
-- DATA migration only: no table, column, index or enum changes.
-- NOT add-only, unlike 20261203160000: it REPLACES the two role lists and TAKES
-- the privileges that no longer fit (SHIFTOFFICER: FCR request; OPERATOR: FCR
-- receive / reject) on every database it runs on, installed servers included at
-- their next upgrade. Like 20261203160000 it writes no audit-trail row.
-- Idempotent: every statement skips rows that already hold the target value.
-- Only the roles OPERATOR and SHIFTOFFICER are touched; other roles keep what a
-- Super Admin gave them. A signed-in user gets the change at their next sign-in.

-- 1. roles.permissions -------------------------------------------------------
--    OPERATOR:     + AHU_STATE_VIEW, AHU_STATE_REQUEST, FCR_VIEW, FCR_REQUEST
--                  - AHU_STATE_APPROVE, FCR_APPROVE
--    SHIFTOFFICER: + AHU_STATE_VIEW, AHU_STATE_APPROVE, FCR_VIEW, FCR_APPROVE
--                  - AHU_STATE_REQUEST, FCR_REQUEST
UPDATE "roles" r
SET "permissions" = (
  SELECT COALESCE(jsonb_agg(p ORDER BY p), '[]'::jsonb)
  FROM (
    SELECT DISTINCT p FROM (
      SELECT jsonb_array_elements_text(r."permissions") AS p
      UNION ALL
      SELECT jsonb_array_elements_text('["AHU_STATE_VIEW", "AHU_STATE_REQUEST", "FCR_VIEW", "FCR_REQUEST"]'::jsonb)
    ) s
    WHERE p NOT IN ('AHU_STATE_APPROVE', 'FCR_APPROVE')
  ) d
)
WHERE r."name" = 'OPERATOR'
  AND jsonb_typeof(r."permissions") = 'array'
  AND (NOT (r."permissions" ?& ARRAY['AHU_STATE_VIEW', 'AHU_STATE_REQUEST', 'FCR_VIEW', 'FCR_REQUEST'])
       OR r."permissions" ?| ARRAY['AHU_STATE_APPROVE', 'FCR_APPROVE']);

UPDATE "roles" r
SET "permissions" = (
  SELECT COALESCE(jsonb_agg(p ORDER BY p), '[]'::jsonb)
  FROM (
    SELECT DISTINCT p FROM (
      SELECT jsonb_array_elements_text(r."permissions") AS p
      UNION ALL
      SELECT jsonb_array_elements_text('["AHU_STATE_VIEW", "AHU_STATE_APPROVE", "FCR_VIEW", "FCR_APPROVE"]'::jsonb)
    ) s
    WHERE p NOT IN ('AHU_STATE_REQUEST', 'FCR_REQUEST')
  ) d
)
WHERE r."name" = 'SHIFTOFFICER'
  AND jsonb_typeof(r."permissions") = 'array'
  AND (NOT (r."permissions" ?& ARRAY['AHU_STATE_VIEW', 'AHU_STATE_APPROVE', 'FCR_VIEW', 'FCR_APPROVE'])
       OR r."permissions" ?| ARRAY['AHU_STATE_REQUEST', 'FCR_REQUEST']);

-- 2. role_configs: the six AHU / FCR toggles, kept in step with roles.permissions
--    (a Roles & Access save rebuilds the mapped permissions from these toggles,
--    so a mismatch would silently undo step 1), and the AHU + FCR menu items ---
UPDATE "role_configs" rc
SET "permissions" = rc."permissions" || '{"ahu_state.view": true, "ahu_state.request": true, "ahu_state.approve": false, "fcr.view": true, "fcr.request": true, "fcr.approve": false}'::jsonb
WHERE rc."role" = 'OPERATOR'
  AND jsonb_typeof(rc."permissions") = 'object'
  AND NOT rc."permissions" @> '{"ahu_state.view": true, "ahu_state.request": true, "ahu_state.approve": false, "fcr.view": true, "fcr.request": true, "fcr.approve": false}'::jsonb;

UPDATE "role_configs" rc
SET "permissions" = rc."permissions" || '{"ahu_state.view": true, "ahu_state.request": false, "ahu_state.approve": true, "fcr.view": true, "fcr.request": false, "fcr.approve": true}'::jsonb
WHERE rc."role" = 'SHIFTOFFICER'
  AND jsonb_typeof(rc."permissions") = 'object'
  AND NOT rc."permissions" @> '{"ahu_state.view": true, "ahu_state.request": false, "ahu_state.approve": true, "fcr.view": true, "fcr.request": false, "fcr.approve": true}'::jsonb;

UPDATE "role_configs" rc
SET "sidebar_items" = rc."sidebar_items" || (
  SELECT COALESCE(jsonb_agg(s), '[]'::jsonb)
  FROM jsonb_array_elements_text('["ahu-state", "fcr"]'::jsonb) s
  WHERE NOT rc."sidebar_items" ? s
)
WHERE rc."role" IN ('OPERATOR', 'SHIFTOFFICER')
  AND jsonb_typeof(rc."sidebar_items") = 'array'
  AND NOT (rc."sidebar_items" ?& ARRAY['ahu-state', 'fcr']);

-- 3. tablet-access: the AHU and FCR tiles, where the role already has a tablet
--    list (one statement per role: an UPDATE changes a row once) ---------------
UPDATE "system_config" sc
SET "config_value" = jsonb_set(sc."config_value", '{OPERATOR}', (sc."config_value" -> 'OPERATOR') || (
      SELECT COALESCE(jsonb_agg(f), '[]'::jsonb)
      FROM jsonb_array_elements_text('["ahu_state", "fcr"]'::jsonb) f
      WHERE NOT (sc."config_value" -> 'OPERATOR') ? f)),
    "updated_at" = now()
WHERE sc."config_key" = 'tablet-access'
  AND jsonb_typeof(sc."config_value" -> 'OPERATOR') = 'array'
  AND NOT ((sc."config_value" -> 'OPERATOR') ?& ARRAY['ahu_state', 'fcr']);

UPDATE "system_config" sc
SET "config_value" = jsonb_set(sc."config_value", '{SHIFTOFFICER}', (sc."config_value" -> 'SHIFTOFFICER') || (
      SELECT COALESCE(jsonb_agg(f), '[]'::jsonb)
      FROM jsonb_array_elements_text('["ahu_state", "fcr"]'::jsonb) f
      WHERE NOT (sc."config_value" -> 'SHIFTOFFICER') ? f)),
    "updated_at" = now()
WHERE sc."config_key" = 'tablet-access'
  AND jsonb_typeof(sc."config_value" -> 'SHIFTOFFICER') = 'array'
  AND NOT ((sc."config_value" -> 'SHIFTOFFICER') ?& ARRAY['ahu_state', 'fcr']);

-- 4. Role Assignments: the two role lists, set exactly ------------------------
--    ahu-state-approval keeps its midCleaningOnPolicy (REFUSE when missing, the
--    app default). Rows are created when missing, as 20261203160000 did.
INSERT INTO "system_config" ("config_key", "config_value", "config_type", "requires_reauth", "updated_at")
SELECT 'ahu-state-approval', '{"requestRoles": [], "approveRoles": [], "midCleaningOnPolicy": "REFUSE"}'::jsonb, 'filter-management', true, now()
WHERE NOT EXISTS (SELECT 1 FROM "system_config" WHERE "config_key" = 'ahu-state-approval');

INSERT INTO "system_config" ("config_key", "config_value", "config_type", "requires_reauth", "updated_at")
SELECT 'fcr-approval', '{"requestRoles": [], "approveRoles": []}'::jsonb, 'filter-management', true, now()
WHERE NOT EXISTS (SELECT 1 FROM "system_config" WHERE "config_key" = 'fcr-approval');

UPDATE "system_config" sc
SET "config_value" = sc."config_value"
      || '{"requestRoles": ["OPERATOR"], "approveRoles": ["SHIFTOFFICER"]}'::jsonb
      || jsonb_build_object('midCleaningOnPolicy', COALESCE(sc."config_value" -> 'midCleaningOnPolicy', '"REFUSE"'::jsonb)),
    "updated_at" = now()
WHERE sc."config_key" = 'ahu-state-approval'
  AND jsonb_typeof(sc."config_value") = 'object'
  AND NOT (sc."config_value" @> '{"requestRoles": ["OPERATOR"], "approveRoles": ["SHIFTOFFICER"]}'::jsonb
           AND jsonb_array_length(sc."config_value" -> 'requestRoles') = 1
           AND jsonb_array_length(sc."config_value" -> 'approveRoles') = 1
           AND sc."config_value" ? 'midCleaningOnPolicy');

UPDATE "system_config" sc
SET "config_value" = sc."config_value" || '{"requestRoles": ["OPERATOR"], "approveRoles": ["SHIFTOFFICER"]}'::jsonb,
    "updated_at" = now()
WHERE sc."config_key" = 'fcr-approval'
  AND jsonb_typeof(sc."config_value") = 'object'
  AND NOT (sc."config_value" @> '{"requestRoles": ["OPERATOR"], "approveRoles": ["SHIFTOFFICER"]}'::jsonb
           AND jsonb_array_length(sc."config_value" -> 'requestRoles') = 1
           AND jsonb_array_length(sc."config_value" -> 'approveRoles') = 1);

-- 5. action-reauth (the e-signature policy): the request asks the OPERATOR for
--    the password, the switch / receive decisions the SHIFTOFFICER. The role that
--    no longer performs an action leaves its row; other roles on a row are kept.
--    Only where the policy row exists. One statement per action.
--    REQUEST_*: + OPERATOR, - SHIFTOFFICER.  APPROVE_* / REJECT_*: + SHIFTOFFICER, - OPERATOR.
UPDATE "system_config" sc
SET "config_value" = sc."config_value" || jsonb_build_object(a.action, (
      SELECT COALESCE(jsonb_agg(DISTINCT x ORDER BY x), '[]'::jsonb)
      FROM jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(sc."config_value" -> a.action) = 'array' THEN sc."config_value" -> a.action ELSE '[]'::jsonb END
        || to_jsonb(ARRAY[a.add_role])) x
      WHERE x <> a.drop_role)),
    "updated_at" = now()
FROM (VALUES ('REQUEST_AHU_STATE', 'OPERATOR', 'SHIFTOFFICER')) AS a(action, add_role, drop_role)
WHERE sc."config_key" = 'action-reauth'
  AND jsonb_typeof(sc."config_value") = 'object'
  AND NOT COALESCE(jsonb_typeof(sc."config_value" -> a.action) = 'array'
                   AND (sc."config_value" -> a.action) ? a.add_role
                   AND NOT (sc."config_value" -> a.action) ? a.drop_role, false);

UPDATE "system_config" sc
SET "config_value" = sc."config_value" || jsonb_build_object(a.action, (
      SELECT COALESCE(jsonb_agg(DISTINCT x ORDER BY x), '[]'::jsonb)
      FROM jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(sc."config_value" -> a.action) = 'array' THEN sc."config_value" -> a.action ELSE '[]'::jsonb END
        || to_jsonb(ARRAY[a.add_role])) x
      WHERE x <> a.drop_role)),
    "updated_at" = now()
FROM (VALUES ('APPROVE_AHU_STATE', 'SHIFTOFFICER', 'OPERATOR')) AS a(action, add_role, drop_role)
WHERE sc."config_key" = 'action-reauth'
  AND jsonb_typeof(sc."config_value") = 'object'
  AND NOT COALESCE(jsonb_typeof(sc."config_value" -> a.action) = 'array'
                   AND (sc."config_value" -> a.action) ? a.add_role
                   AND NOT (sc."config_value" -> a.action) ? a.drop_role, false);

UPDATE "system_config" sc
SET "config_value" = sc."config_value" || jsonb_build_object(a.action, (
      SELECT COALESCE(jsonb_agg(DISTINCT x ORDER BY x), '[]'::jsonb)
      FROM jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(sc."config_value" -> a.action) = 'array' THEN sc."config_value" -> a.action ELSE '[]'::jsonb END
        || to_jsonb(ARRAY[a.add_role])) x
      WHERE x <> a.drop_role)),
    "updated_at" = now()
FROM (VALUES ('REJECT_AHU_STATE', 'SHIFTOFFICER', 'OPERATOR')) AS a(action, add_role, drop_role)
WHERE sc."config_key" = 'action-reauth'
  AND jsonb_typeof(sc."config_value") = 'object'
  AND NOT COALESCE(jsonb_typeof(sc."config_value" -> a.action) = 'array'
                   AND (sc."config_value" -> a.action) ? a.add_role
                   AND NOT (sc."config_value" -> a.action) ? a.drop_role, false);

UPDATE "system_config" sc
SET "config_value" = sc."config_value" || jsonb_build_object(a.action, (
      SELECT COALESCE(jsonb_agg(DISTINCT x ORDER BY x), '[]'::jsonb)
      FROM jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(sc."config_value" -> a.action) = 'array' THEN sc."config_value" -> a.action ELSE '[]'::jsonb END
        || to_jsonb(ARRAY[a.add_role])) x
      WHERE x <> a.drop_role)),
    "updated_at" = now()
FROM (VALUES ('REQUEST_FCR', 'OPERATOR', 'SHIFTOFFICER')) AS a(action, add_role, drop_role)
WHERE sc."config_key" = 'action-reauth'
  AND jsonb_typeof(sc."config_value") = 'object'
  AND NOT COALESCE(jsonb_typeof(sc."config_value" -> a.action) = 'array'
                   AND (sc."config_value" -> a.action) ? a.add_role
                   AND NOT (sc."config_value" -> a.action) ? a.drop_role, false);

UPDATE "system_config" sc
SET "config_value" = sc."config_value" || jsonb_build_object(a.action, (
      SELECT COALESCE(jsonb_agg(DISTINCT x ORDER BY x), '[]'::jsonb)
      FROM jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(sc."config_value" -> a.action) = 'array' THEN sc."config_value" -> a.action ELSE '[]'::jsonb END
        || to_jsonb(ARRAY[a.add_role])) x
      WHERE x <> a.drop_role)),
    "updated_at" = now()
FROM (VALUES ('APPROVE_FCR', 'SHIFTOFFICER', 'OPERATOR')) AS a(action, add_role, drop_role)
WHERE sc."config_key" = 'action-reauth'
  AND jsonb_typeof(sc."config_value") = 'object'
  AND NOT COALESCE(jsonb_typeof(sc."config_value" -> a.action) = 'array'
                   AND (sc."config_value" -> a.action) ? a.add_role
                   AND NOT (sc."config_value" -> a.action) ? a.drop_role, false);

UPDATE "system_config" sc
SET "config_value" = sc."config_value" || jsonb_build_object(a.action, (
      SELECT COALESCE(jsonb_agg(DISTINCT x ORDER BY x), '[]'::jsonb)
      FROM jsonb_array_elements_text(
        CASE WHEN jsonb_typeof(sc."config_value" -> a.action) = 'array' THEN sc."config_value" -> a.action ELSE '[]'::jsonb END
        || to_jsonb(ARRAY[a.add_role])) x
      WHERE x <> a.drop_role)),
    "updated_at" = now()
FROM (VALUES ('REJECT_FCR', 'SHIFTOFFICER', 'OPERATOR')) AS a(action, add_role, drop_role)
WHERE sc."config_key" = 'action-reauth'
  AND jsonb_typeof(sc."config_value") = 'object'
  AND NOT COALESCE(jsonb_typeof(sc."config_value" -> a.action) = 'array'
                   AND (sc."config_value" -> a.action) ? a.add_role
                   AND NOT (sc."config_value" -> a.action) ? a.drop_role, false);
