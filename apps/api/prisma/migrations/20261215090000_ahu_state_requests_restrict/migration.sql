-- Security audit 2026-12-10, DB-13 (INFO), fixed 2026-12-15 (DECISIONS #82).
-- An AHU's signed ON/OFF requests are history: deleting the AHU row must not
-- erase them. The app never hard-deletes a Block, Area or AHU (it deactivates
-- them), so nothing the app does is refused; a database-level or future hard
-- delete of an AHU that has requests is now refused instead of silently taking
-- them with it (the asset_instances -> ahus mirror trigger deletes the ahus row).
-- Safe to run twice (an in-app restore of an older pg_dump archive brings back
-- the CASCADE rule and an older _prisma_migrations; the next upgrade re-applies this).

ALTER TABLE "ahu_state_requests" DROP CONSTRAINT IF EXISTS "ahu_state_requests_ahu_id_fkey";
ALTER TABLE "ahu_state_requests" ADD CONSTRAINT "ahu_state_requests_ahu_id_fkey" FOREIGN KEY ("ahu_id") REFERENCES "ahus"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
