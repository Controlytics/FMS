-- DECISIONS #83 (2026-12-15; operator: "yes correct the Granules rows at next upgrade").
-- Until 2026-12-15 the API's HTML cleaner stored & < > as &amp; &lt; &gt;. Text is now stored as typed. This
-- migration only LEAVES A MARKER, and only when such text exists in the rows that are still in use; the API's
-- start-up step `typed_text_restore` (lib/typed-text-restore.ts) then restores them ONCE, as the system, with a
-- version snapshot for each equipment group and one chained TYPED_TEXT_RESTORED audit row, and removes the marker
-- in the same transaction. Plain SQL cannot write the audit row (hash chain) or the version snapshots.
-- Data only: no table, index or trigger changes. Safe to run twice (ON CONFLICT DO NOTHING).

INSERT INTO "system_config" ("config_key", "config_value", "config_type", "requires_reauth", "updated_by")
SELECT 'pending-fix:typed-text-restore',
       jsonb_build_object('reason', 'Text saved before 2026-12-15 holds &amp; / &lt; / &gt; (migration 20261215100000, DECISIONS #83)'),
       'maintenance', false, 'migration'
WHERE EXISTS (SELECT 1 FROM "users" WHERE "full_name" ~ '&(amp|lt|gt);' OR "department" ~ '&(amp|lt|gt);')
   OR EXISTS (SELECT 1 FROM "equipment_groups" WHERE "name" ~ '&(amp|lt|gt);' OR "reading_url" ~ '&(amp|lt|gt);')
   OR EXISTS (SELECT 1 FROM "equipment_group_instruments"
              WHERE "description" ~ '&(amp|lt|gt);' OR "serial_number" ~ '&(amp|lt|gt);'
                 OR "instrument_id" ~ '&(amp|lt|gt);' OR "uom" ~ '&(amp|lt|gt);' OR "response_key" ~ '&(amp|lt|gt);')
   OR EXISTS (SELECT 1 FROM "admin_requests"
              WHERE "status" = 'PENDING'
                AND ("requester_name" ~ '&(amp|lt|gt);' OR "request_data"->>'department' ~ '&(amp|lt|gt);'))
ON CONFLICT ("config_key") DO NOTHING;
