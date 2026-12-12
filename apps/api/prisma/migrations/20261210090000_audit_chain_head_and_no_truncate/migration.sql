-- Security audit 2026-12-10, DECISIONS #62: DB-08 part 2 (gap-free chain positions)
-- and DB-02 (the audit trail cannot be emptied; verify-chain anchors).
-- Written to be safe to run twice (an in-app pg_dump restore of an older archive
-- leaves objects it does not carry in place).

-- DB-08 part 2: the last audit chain position handed out, ONE row. lib/audit.ts
-- takes the next position from it in the SAME transaction as the audit row, so a
-- rolled-back audit write gives its number back instead of leaving a gap that
-- verify-chain reads as a deleted row. A row deleted later still leaves a gap.
CREATE TABLE IF NOT EXISTS "audit_chain_head" (
    "id" SMALLINT NOT NULL DEFAULT 1,
    "last_position" BIGINT NOT NULL,

    CONSTRAINT "audit_chain_head_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "audit_chain_head_one_row" CHECK ("id" = 1)
);

-- Start at the highest position handed out so far: the old sequence's
-- high-water mark, so a gap the old scheme would have shown is still shown.
INSERT INTO "audit_chain_head" ("id", "last_position")
SELECT 1, GREATEST(
  COALESCE((SELECT max("chain_position") FROM "audit_trail"), 0),
  (SELECT CASE WHEN is_called THEN last_value ELSE last_value - 1 END FROM "audit_trail_chain_position_seq")
)
ON CONFLICT ("id") DO NOTHING;

-- The ONE place a chain position comes from: lib/audit.ts calls it under the
-- audit-chain lock, and it is the column's default, so a row inserted any other
-- way (a test fixture, a hand insert) cannot take a number the counter will
-- hand out again. Runs in the caller's transaction: a rollback gives it back.
-- With the row gone (only a hand edit removes it) it is re-created from the
-- highest number the trail holds or the old sequence handed out, never lower:
-- a lower start would reuse the numbers of deleted newest rows.
CREATE OR REPLACE FUNCTION next_audit_chain_position() RETURNS BIGINT AS $$
DECLARE
  p BIGINT;
BEGIN
  UPDATE audit_chain_head SET last_position = last_position + 1 WHERE id = 1
    RETURNING last_position INTO p;
  IF p IS NULL THEN
    RAISE WARNING 'audit_chain_head had no row; re-created from the highest chain position';
    INSERT INTO audit_chain_head (id, last_position)
    SELECT 1, GREATEST(
      COALESCE((SELECT max(chain_position) FROM audit_trail), 0),
      (SELECT CASE WHEN is_called THEN last_value ELSE last_value - 1 END FROM audit_trail_chain_position_seq)
    ) + 1
    ON CONFLICT (id) DO UPDATE SET last_position = audit_chain_head.last_position + 1
    RETURNING last_position INTO p;
  END IF;
  RETURN p;
END;
$$ LANGUAGE plpgsql;

ALTER TABLE "audit_trail" ALTER COLUMN "chain_position" SET DEFAULT next_audit_chain_position();

-- DB-02: TRUNCATE fires no DELETE trigger, so audit_trail_no_delete never saw
-- it. Restores switch every user trigger off for their own transaction
-- (DISABLE TRIGGER USER), exactly as they already do for audit_trail_no_delete.
CREATE OR REPLACE FUNCTION block_audit_trail_truncate() RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'audit_trail cannot be emptied (TRUNCATE): audit records are retained permanently.'
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_trail_no_truncate ON "audit_trail";
CREATE TRIGGER audit_trail_no_truncate
  BEFORE TRUNCATE ON "audit_trail"
  FOR EACH STATEMENT EXECUTE FUNCTION block_audit_trail_truncate();
