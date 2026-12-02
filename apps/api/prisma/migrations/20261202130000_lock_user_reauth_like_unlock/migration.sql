-- 2026-12-02 -- An administrator may now LOCK an account (POST /api/users/:id/lock),
-- signed per the new LOCK_USER row of the Action Re-auth policy.
--
-- DATA migration only: no table, column, index, trigger or enum changes.
--
-- The seed is create-only, so an existing install's stored policy has no
-- LOCK_USER entry and Lock would go unsigned until a Super Admin ticked it.
-- Lock shares its permission with Unlock ("Lock / Unlock Accounts"), so it is
-- signed by exactly the roles that sign Unlock today.
--
-- Rule: in the CURRENT (flat) shape of `action-reauth` -- { "ACTION": ["ROLE", ...] } --
-- set LOCK_USER to the stored UNLOCK_USER value when
--   * the policy row exists and is a JSON object,
--   * UNLOCK_USER is stored as an array (an empty array is copied as is), and
--   * LOCK_USER is not stored yet (an existing value, even [], is never changed).
-- Every other key is left exactly as it is. No UNLOCK_USER entry -> nothing.
--
-- Not touched:
--   * the legacy nested shape { "actions": [{ "action", "roles" }] } (no
--     top-level UNLOCK_USER key; the reader converts it and asks for a re-save);
--   * a fresh install: no policy row exists yet when migrations run, and the
--     install baseline (prisma/install-baseline.json) already carries LOCK_USER;
--   * updated_at / updated_by.
--
-- No audit_trail row: the chain checksum is computed by the application, so a
-- row written here would not verify. This file is the record of the change.
--
-- Idempotent: once LOCK_USER is stored the WHERE clause no longer matches.

UPDATE "system_config"
SET "config_value" = "config_value" || jsonb_build_object('LOCK_USER', "config_value" -> 'UNLOCK_USER')
WHERE "config_key" = 'action-reauth'
  AND jsonb_typeof("config_value") = 'object'
  AND jsonb_typeof("config_value" -> 'UNLOCK_USER') = 'array'
  AND NOT ("config_value" ? 'LOCK_USER');
