-- 2026-12-01 — AHU ON/OFF requests + FCR (Filter Cleaning Request).
-- Operator request + decisions D1-D4: tasks/AHU-ONOFF-AND-FCR-PLAN.md.
--
-- Hand-authored from `prisma migrate diff --from-url <dev> --to-schema-datamodel`
-- with the out-of-band noise removed (the DROP of the migration-only index
-- asset_identifiers_one_per_asset, and the deviations.deviation_number default
-- that the baseline owns). Additive only: new columns are NULL or defaulted, new
-- tables are empty, and existing rows are untouched apart from every AHU taking
-- running_state 'OFF' (D1: every AHU starts OFF).
--
-- Objects schema.prisma cannot express, created here (and asserted by
-- scripts/verify-migrations.required.sql):
--   ahus_running_state_check                 running_state is 'ON' or 'OFF'
--   ahu_state_requests_one_pending_per_ahu   at most ONE PENDING request per AHU
--   + CHECKs on the request / item status and type columns, and sequence fcr_seq.

-- ─── AHU running state ─────────────────────────────────────────────────────
ALTER TABLE "ahus" ADD COLUMN     "running_state" VARCHAR(3) NOT NULL DEFAULT 'OFF',
ADD COLUMN     "running_state_changed_at" TIMESTAMPTZ,
ADD COLUMN     "running_state_changed_by" UUID,
ADD COLUMN     "running_state_changed_by_name" VARCHAR(255);

ALTER TABLE "ahus" ADD CONSTRAINT "ahus_running_state_check" CHECK ("running_state" IN ('ON', 'OFF'));

CREATE INDEX "ahus_running_state_idx" ON "ahus"("running_state");

-- ─── AHU state requests ────────────────────────────────────────────────────
CREATE TABLE "ahu_state_requests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "batch_id" UUID NOT NULL,
    "ahu_id" UUID NOT NULL,
    "target_state" VARCHAR(3) NOT NULL,
    "status" VARCHAR(10) NOT NULL DEFAULT 'PENDING',
    "requested_by" UUID NOT NULL,
    "requested_by_name" VARCHAR(255) NOT NULL,
    "request_remarks" TEXT NOT NULL,
    "requested_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_by" UUID,
    "decided_by_name" VARCHAR(255),
    "decision_remarks" TEXT,
    "decided_at" TIMESTAMPTZ,
    "super_admin_exempt" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "ahu_state_requests_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ahu_state_requests_target_state_check" CHECK ("target_state" IN ('ON', 'OFF')),
    CONSTRAINT "ahu_state_requests_status_check" CHECK ("status" IN ('PENDING', 'APPROVED', 'REJECTED'))
);

CREATE INDEX "ahu_state_requests_ahu_id_status_idx" ON "ahu_state_requests"("ahu_id", "status");
CREATE INDEX "ahu_state_requests_requested_at_idx" ON "ahu_state_requests"("requested_at");
CREATE INDEX "ahu_state_requests_batch_id_idx" ON "ahu_state_requests"("batch_id");

-- One open request per AHU at a time: the service refuses a second one; this
-- makes the database enforce it too, so two concurrent requests cannot both land.
CREATE UNIQUE INDEX "ahu_state_requests_one_pending_per_ahu" ON "ahu_state_requests" ("ahu_id") WHERE "status" = 'PENDING';

-- An AHU hard-deleted (mirror trigger on asset_instances) takes its request rows
-- with it; every request and decision is also in the hash-chained audit trail.
ALTER TABLE "ahu_state_requests" ADD CONSTRAINT "ahu_state_requests_ahu_id_fkey" FOREIGN KEY ("ahu_id") REFERENCES "ahus"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── FCR requests + items ──────────────────────────────────────────────────
CREATE SEQUENCE IF NOT EXISTS "fcr_seq";

CREATE TABLE "fcr_requests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "request_number" VARCHAR(20) NOT NULL DEFAULT ('FCR-' || lpad((nextval('fcr_seq'))::text, 6, '0')),
    "status" VARCHAR(10) NOT NULL DEFAULT 'PENDING',
    "requested_by" UUID NOT NULL,
    "requested_by_name" VARCHAR(255) NOT NULL,
    "request_remarks" TEXT NOT NULL,
    "requested_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_by" UUID,
    "decided_by_name" VARCHAR(255),
    "decision_remarks" TEXT,
    "decided_at" TIMESTAMPTZ,
    "completed_at" TIMESTAMPTZ,
    "super_admin_exempt" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "fcr_requests_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "fcr_requests_status_check" CHECK ("status" IN ('PENDING', 'APPROVED', 'REJECTED', 'COMPLETED'))
);

CREATE UNIQUE INDEX "fcr_requests_request_number_key" ON "fcr_requests"("request_number");
CREATE INDEX "fcr_requests_status_idx" ON "fcr_requests"("status");
CREATE INDEX "fcr_requests_requested_at_idx" ON "fcr_requests"("requested_at");
CREATE INDEX "fcr_requests_requested_by_idx" ON "fcr_requests"("requested_by");

CREATE TABLE "fcr_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "request_id" UUID NOT NULL,
    "item_type" VARCHAR(10) NOT NULL,
    "filter_id" UUID,
    "ahu_id" UUID,
    "covered_filter_ids" JSONB NOT NULL DEFAULT '[]',
    "completed_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fcr_items_pkey" PRIMARY KEY ("id"),
    -- A FILTER item names its filter, an AHU item its AHU.
    CONSTRAINT "fcr_items_item_type_check" CHECK (
      ("item_type" = 'FILTER' AND "filter_id" IS NOT NULL) OR
      ("item_type" = 'AHU' AND "ahu_id" IS NOT NULL)
    )
);

CREATE INDEX "fcr_items_request_id_idx" ON "fcr_items"("request_id");
CREATE INDEX "fcr_items_filter_id_idx" ON "fcr_items"("filter_id");
CREATE INDEX "fcr_items_ahu_id_idx" ON "fcr_items"("ahu_id");

ALTER TABLE "fcr_items" ADD CONSTRAINT "fcr_items_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "fcr_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── cleaning_cycles.fcr_item_id ───────────────────────────────────────────
-- The FCR item a cycle was started for (reason key FCR). SET NULL: a cycle is a
-- §11 record and must outlive any FCR row.
ALTER TABLE "cleaning_cycles" ADD COLUMN     "fcr_item_id" UUID;

CREATE INDEX "cleaning_cycles_fcr_item_id_idx" ON "cleaning_cycles"("fcr_item_id");

ALTER TABLE "cleaning_cycles" ADD CONSTRAINT "cleaning_cycles_fcr_item_id_fkey" FOREIGN KEY ("fcr_item_id") REFERENCES "fcr_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ─── FCR cleaning reason on EXISTING sites ─────────────────────────────────
-- D3: only an FCR-reason cleaning completes an FCR task, so the reason must
-- exist wherever cleaning reasons are configured. Appended when absent (matched
-- on key, case-insensitive); an existing FCR entry is never changed. A site with
-- no cleaning-reasons row yet gets it from the install baseline / seed instead.
-- It is NOT a PM reason (PM is key/name 'PM').
UPDATE "system_config" sc
SET "config_value" = jsonb_set(
      sc."config_value"::jsonb,
      '{value}',
      (sc."config_value"::jsonb -> 'value') || jsonb_build_array(jsonb_build_object(
        'key', 'FCR',
        'name', 'FCR – Filter Cleaning Request',
        'isActive', true,
        'sortOrder', COALESCE((
          SELECT max((e ->> 'sortOrder')::int)
          FROM jsonb_array_elements(sc."config_value"::jsonb -> 'value') e
          WHERE (e ->> 'sortOrder') ~ '^-?[0-9]+$'
        ), 0) + 1,
        'description', 'Cleaning requested and approved through an FCR (Filter Cleaning Request)',
        'requiresJustification', false
      ))
    ),
    "updated_at" = CURRENT_TIMESTAMP,
    "updated_by" = 'migration:20261201090000'
WHERE sc."config_key" = 'filter-cleaning-reasons'
  AND jsonb_typeof(sc."config_value"::jsonb -> 'value') = 'array'
  AND NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(sc."config_value"::jsonb -> 'value') e
    WHERE upper(e ->> 'key') = 'FCR'
  );
