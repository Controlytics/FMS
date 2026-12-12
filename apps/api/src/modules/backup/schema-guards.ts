/**
 * The 2026-12-10 security objects, put back after an in-app pg_dump restore
 * (security audit DB-08 part 2, DB-02, AUTH-03; DECISIONS #62).
 *
 * restoreDump empties the public schema and loads the archive. An archive taken
 * before migrations 20261210090000 / 20261210091000 (every nightly backup made
 * before the upgrade) brings back a schema without them, and the app restores
 * no migration. Without this step the restored database would have:
 *   - no audit_chain_head / next_audit_chain_position(): every audit write fails;
 *   - no audit_trail_no_truncate: the trail can be emptied again, silently;
 *   - no users_username_lower_key / users_ldap_dn_lower_key: case-variant
 *     accounts can be stored again.
 * Each statement is the migration's own, word for word
 * (__tests__/schema-guards.test.ts holds them equal) and safe to run again on a
 * database that already has the object. Runs in the restore's post-load
 * transaction, before resyncSequencesAfterRestore sets the counter.
 */
import { getModuleLogger } from '../../lib/logger.js';

const log = getModuleLogger('backup');

type Tx = { $executeRawUnsafe(sql: string): Promise<unknown>; $queryRawUnsafe<T = unknown>(sql: string): Promise<T> };

/** From migration 20261210090000_audit_chain_head_and_no_truncate, in order. */
export const AUDIT_CHAIN_GUARD_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS "audit_chain_head" (
    "id" SMALLINT NOT NULL DEFAULT 1,
    "last_position" BIGINT NOT NULL,

    CONSTRAINT "audit_chain_head_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "audit_chain_head_one_row" CHECK ("id" = 1)
)`,
  `CREATE OR REPLACE FUNCTION next_audit_chain_position() RETURNS BIGINT AS $$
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
$$ LANGUAGE plpgsql`,
  `ALTER TABLE "audit_trail" ALTER COLUMN "chain_position" SET DEFAULT next_audit_chain_position()`,
  `CREATE OR REPLACE FUNCTION block_audit_trail_truncate() RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'audit_trail cannot be emptied (TRUNCATE): audit records are retained permanently.'
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql`,
  `DROP TRIGGER IF EXISTS audit_trail_no_truncate ON "audit_trail"`,
  `CREATE TRIGGER audit_trail_no_truncate
  BEFORE TRUNCATE ON "audit_trail"
  FOR EACH STATEMENT EXECUTE FUNCTION block_audit_trail_truncate()`,
];

/** From migration 20261210091000_username_case_insensitive. */
export const USER_INDEX_STATEMENTS: readonly string[] = [
  `CREATE UNIQUE INDEX IF NOT EXISTS "users_username_lower_key" ON "users" (lower("username"))`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "users_ldap_dn_lower_key" ON "users" (lower("ldap_dn")) WHERE "ldap_dn" IS NOT NULL`,
];

/**
 * The same clashes, found in a JSON / BAK / SQL backup's `users` rows before a
 * restore touches anything (2026-12-10). That restore keeps the live schema,
 * indexes included, so a clashing backup would fail half-way through its
 * transaction with a bare unique-violation; it is refused up front instead,
 * naming the accounts in the words reapplySchemaGuards uses.
 */
export function userIdClashesInBackup(rows: unknown): string[] {
  if (!Array.isArray(rows)) return [];
  const groups = (key: (r: Record<string, unknown>) => unknown) => {
    const by = new Map<string, string[]>();
    for (const r of rows as Array<Record<string, unknown>>) {
      const v = key(r);
      if (typeof v !== 'string') continue;
      const k = v.toLowerCase();
      by.set(k, [...(by.get(k) ?? []), String(r.username)]);
    }
    return [...by.values()].filter((names) => names.length > 1).map((names) => names.sort().join(', '));
  };
  return [
    ...groups((r) => r.username).map((n) => `User IDs ${n}`),
    ...groups((r) => r.ldap_dn ?? r.ldapDn).map((n) => `one directory entry for ${n}`),
  ];
}

/**
 * Re-apply the guards. The user indexes are skipped - never the restore - when
 * the restored accounts clash (two User IDs differing only in case, or two on
 * one directory entry: possible only in a backup older than this version); the
 * accounts are named in the error log and returned. The app's lookups still
 * refuse to pick one of them (lib/username.ts).
 */
export async function reapplySchemaGuards(tx: Tx): Promise<{ userIndexClashes: string[] }> {
  for (const sql of AUDIT_CHAIN_GUARD_STATEMENTS) await tx.$executeRawUnsafe(sql);
  const clashes = await tx.$queryRawUnsafe<Array<{ names: string }>>(
    `SELECT 'User IDs ' || string_agg(username, ', ' ORDER BY username) AS names
       FROM users GROUP BY lower(username) HAVING count(*) > 1
     UNION ALL
     SELECT 'one directory entry for ' || string_agg(username, ', ' ORDER BY username)
       FROM users WHERE ldap_dn IS NOT NULL GROUP BY lower(ldap_dn) HAVING count(*) > 1`,
  );
  const userIndexClashes = clashes.map((c) => c.names);
  if (userIndexClashes.length > 0) {
    log.error({ clashes: userIndexClashes },
      'Restored backup holds accounts that differ only in case (or share a directory entry): the unique User ID indexes were NOT re-created. Resolve these accounts.');
  } else {
    for (const sql of USER_INDEX_STATEMENTS) await tx.$executeRawUnsafe(sql);
  }
  return { userIndexClashes };
}
