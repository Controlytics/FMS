-- Audit Trail text search at any date range (perf audit 2026-12-03, P-3; operator: "fix whatever pending",
-- option (a) = all seven columns). The search ORs `ILIKE '%term%'` over seven columns (audit/routes.ts); a b-tree
-- cannot serve a leading wildcard, so past ~90 days a rare term scanned all rows and hit the 30 s limit.
-- One trigram GIN index per searched column lets Postgres use a BitmapOr instead. Every column needs one: a single
-- unindexed branch of the OR makes the whole condition fall back to a full scan.
-- MEASURED on the one-year copy (7.4 M rows): one-year rare-term search 17.8 s -> 1.5 ms; build ~3.4 min (done
-- during the upgrade, API stopped); ~1.07 GB; +0.14 ms per audit insert.
-- pg_trgm is a trusted extension (PostgreSQL 13+): the database owner (the app role) may create it.

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- CreateIndex
CREATE INDEX "audit_trail_user_id_trgm_idx" ON "audit_trail" USING GIN ("user_id" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "audit_trail_user_name_trgm_idx" ON "audit_trail" USING GIN ("user_name" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "audit_trail_action_trgm_idx" ON "audit_trail" USING GIN ("action" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "audit_trail_target_type_trgm_idx" ON "audit_trail" USING GIN ("target_type" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "audit_trail_target_id_trgm_idx" ON "audit_trail" USING GIN ("target_id" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "audit_trail_user_role_trgm_idx" ON "audit_trail" USING GIN ("user_role" gin_trgm_ops);

-- CreateIndex
CREATE INDEX "audit_trail_reason_trgm_idx" ON "audit_trail" USING GIN ("reason" gin_trgm_ops);
