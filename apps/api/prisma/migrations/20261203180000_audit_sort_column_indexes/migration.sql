-- Audit Trail sorted by Role / Action / User at any date range (indexing review I-2, 2026-12-03; operator approved).
-- The list's sort is TOTAL since 2026-12-02 - (column, chain_position, id), audit/routes.ts auditListOrderBy - so the
-- single-column indexes could no longer give the order: Postgres read the whole first group (463 k pages for one year)
-- to sort it by chain_position. (column, chain_position) gives the order directly.
-- MEASURED on the one-year copy (7.4 M rows): role one year 7,263 ms -> 0.6 ms; role one month 595 ms -> 0.08 ms;
-- action one month 690 ms -> 0.19 ms. Each REPLACES a single-column index (same number of index writes per audit
-- insert). Build ~25-30 s each at 7.4 M rows - plain CREATE INDEX blocks audit writes while it runs, so it runs
-- during the upgrade with the API stopped (Prisma migrations cannot use CONCURRENTLY). No data, checksum or chain
-- change. audit_trail_user_id_idx was already redundant (leading prefix of audit_trail_user_id_timestamp_idx).
-- Rollback: DROP the three new indexes and recreate audit_trail_user_role_idx / _action_idx / _user_id_idx on
-- (user_role) / (action) / (user_id).

-- DropIndex
DROP INDEX IF EXISTS "audit_trail_user_role_idx";

-- DropIndex
DROP INDEX IF EXISTS "audit_trail_action_idx";

-- DropIndex
DROP INDEX IF EXISTS "audit_trail_user_id_idx";

-- CreateIndex
CREATE INDEX "audit_trail_user_role_chain_position_idx" ON "audit_trail"("user_role", "chain_position");

-- CreateIndex
CREATE INDEX "audit_trail_action_chain_position_idx" ON "audit_trail"("action", "chain_position");

-- CreateIndex
CREATE INDEX "audit_trail_user_id_chain_position_idx" ON "audit_trail"("user_id", "chain_position");
