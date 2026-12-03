-- 2026-12-03 (OQ finding A16) -- Export Options: Manager PDF only, and the pages
-- that joined the matrix later (Retirement List, Replacement List, AHU ON / OFF,
-- FCR) PDF only too.
--
-- DATA migration only: no table, column, index or enum changes.
--
-- An unset cell means "PDF and Excel" (formatToFlags fails open). The shipped
-- setting holds PDF for every page of every role it names, but it names no
-- MANAGER, and no role has a value for the four pages added after it was
-- written -- so the Manager, and every role on those four pages, were offered
-- Excel, against the signed DS (PDF only).
--
-- Only on a site whose setting is "PDF everywhere": every role entry is a
-- non-empty object and every value in it is PDF. A site that has chosen Excel or
-- None for any cell is left exactly as it is. On such a site:
--   * MANAGER is added (when the role exists and the setting has no entry);
--   * every role gets PDF for each of the 14 pages it has no value for.
-- An existing cell is never changed. Idempotent: a second run finds nothing missing.
DO $$
DECLARE
  cfg      jsonb;
  surfaces text[] := ARRAY[
    'filters', 'audit', 'cleaning-record', 'cleaning-detail', 'lifecycle',
    'deviations', 'replacement', 'rfid-track-record', 'pm', 'qnn',
    'retirement-list', 'replacement-list', 'ahu-state', 'fcr'];
  role_key text;
  s        text;
  pdf_only boolean;
  changed  boolean := false;
BEGIN
  SELECT "config_value" INTO cfg FROM "system_config" WHERE "config_key" = 'export-options' FOR UPDATE;
  IF cfg IS NULL OR jsonb_typeof(cfg) <> 'object' OR cfg = '{}'::jsonb THEN
    RETURN;
  END IF;

  SELECT bool_and(
           jsonb_typeof(r.v) = 'object'
           AND r.v <> '{}'::jsonb
           AND NOT EXISTS (SELECT 1 FROM jsonb_each(r.v) e WHERE e.value <> '"PDF"'::jsonb))
    INTO pdf_only
    FROM jsonb_each(cfg) AS r(k, v);
  IF NOT pdf_only THEN
    RETURN;
  END IF;

  IF NOT cfg ? 'MANAGER' AND EXISTS (SELECT 1 FROM "roles" WHERE "name" = 'MANAGER') THEN
    cfg := cfg || jsonb_build_object('MANAGER', '{}'::jsonb);
    changed := true;
  END IF;

  FOR role_key IN SELECT jsonb_object_keys(cfg) LOOP
    FOREACH s IN ARRAY surfaces LOOP
      IF NOT (cfg -> role_key) ? s THEN
        cfg := jsonb_set(cfg, ARRAY[role_key, s], '"PDF"'::jsonb);
        changed := true;
      END IF;
    END LOOP;
  END LOOP;

  IF changed THEN
    UPDATE "system_config" SET "config_value" = cfg, "updated_at" = now()
     WHERE "config_key" = 'export-options';
  END IF;
END $$;
