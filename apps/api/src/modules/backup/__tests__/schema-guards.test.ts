/**
 * The 2026-12-10 guards re-applied after an in-app pg_dump restore
 * (modules/backup/schema-guards.ts, DECISIONS #62).
 *
 * 1. Each statement is its migration's own, word for word (whitespace aside):
 *    a later edit to one must be made to both.
 * 2. On the real test database, inside a transaction this file always rolls
 *    back: with every guard removed (as an archive from before the migrations
 *    leaves the schema), reapplySchemaGuards puts each one back; with two
 *    accounts differing only in case it keeps the restore going and names them.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { prisma } from '../../../lib/prisma.js';
import { AUDIT_CHAIN_GUARD_STATEMENTS, USER_INDEX_STATEMENTS, reapplySchemaGuards } from '../schema-guards.js';

const MIGRATIONS = join(process.cwd(), 'prisma', 'migrations');
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
const migration = (name: string) => squash(readFileSync(join(MIGRATIONS, name, 'migration.sql'), 'utf8'));
const ROLLBACK = 'schema-guards test: roll back';

/** Runs `fn` in a transaction that is ALWAYS rolled back; returns what `fn` saw. */
async function inRolledBackTx<T>(fn: (tx: any) => Promise<T>): Promise<T> {
  let seen: T | undefined;
  const err = await prisma.$transaction(async (tx) => {
    seen = await fn(tx);
    throw new Error(ROLLBACK);
  }, { timeout: 60_000 }).catch((e: Error) => e);
  expect((err as Error).message).toBe(ROLLBACK);
  return seen as T;
}

async function guardState(tx: any) {
  const [r] = await tx.$queryRawUnsafe(`
    SELECT to_regclass('public.audit_chain_head') IS NOT NULL AS head_table,
           to_regprocedure('public.next_audit_chain_position()') IS NOT NULL AS position_fn,
           (SELECT pg_get_expr(adbin, adrelid) FROM pg_attrdef d JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
             WHERE d.adrelid = 'audit_trail'::regclass AND a.attname = 'chain_position') AS position_default,
           EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'audit_trail_no_truncate' AND tgenabled = 'O') AS truncate_trigger,
           to_regclass('public.users_username_lower_key') IS NOT NULL AS username_index,
           to_regclass('public.users_ldap_dn_lower_key') IS NOT NULL AS ldap_dn_index`);
  return r;
}

/** What `resetPublicSchema` + a pre-2026-12-10 archive leave: none of the guards. */
async function removeGuards(tx: any) {
  await tx.$executeRawUnsafe(`DROP TRIGGER IF EXISTS audit_trail_no_truncate ON audit_trail`);
  await tx.$executeRawUnsafe(`ALTER TABLE audit_trail ALTER COLUMN chain_position SET DEFAULT nextval('audit_trail_chain_position_seq'::regclass)`);
  await tx.$executeRawUnsafe(`DROP FUNCTION IF EXISTS next_audit_chain_position()`);
  await tx.$executeRawUnsafe(`DROP FUNCTION IF EXISTS block_audit_trail_truncate()`);
  await tx.$executeRawUnsafe(`DROP TABLE IF EXISTS audit_chain_head`);
  await tx.$executeRawUnsafe(`DROP INDEX IF EXISTS users_username_lower_key`);
  await tx.$executeRawUnsafe(`DROP INDEX IF EXISTS users_ldap_dn_lower_key`);
}

describe('schema-guards: the statements are the migrations\' own', () => {
  it('every audit-chain guard is in migration 20261210090000, every user index in 20261210091000', () => {
    const chain = migration('20261210090000_audit_chain_head_and_no_truncate');
    for (const s of AUDIT_CHAIN_GUARD_STATEMENTS) expect(chain).toContain(squash(s));
    const users = migration('20261210091000_username_case_insensitive');
    for (const s of USER_INDEX_STATEMENTS) expect(users).toContain(squash(s));
  });
});

describe('schema-guards: reapplySchemaGuards on the real database (rolled back)', () => {
  it('puts back every guard a pre-2026-12-10 archive leaves out', async () => {
    const { before, after } = await inRolledBackTx(async (tx) => {
      await removeGuards(tx);
      const before = await guardState(tx);
      const result = await reapplySchemaGuards(tx);
      expect(result).toEqual({ userIndexClashes: [] });
      return { before, after: await guardState(tx) };
    });
    expect(before).toEqual({ head_table: false, position_fn: false, position_default: "nextval('audit_trail_chain_position_seq'::regclass)", truncate_trigger: false, username_index: false, ldap_dn_index: false });
    expect(after).toEqual({ head_table: true, position_fn: true, position_default: 'next_audit_chain_position()', truncate_trigger: true, username_index: true, ldap_dn_index: true });
    // ...and the rollback left the live guards as they were.
    expect(await guardState(prisma)).toEqual(after);
  });

  it('is harmless on a database that already has them', async () => {
    const after = await inRolledBackTx(async (tx) => {
      expect(await reapplySchemaGuards(tx)).toEqual({ userIndexClashes: [] });
      return guardState(tx);
    });
    expect(Object.values(after).every((v) => v === true || v === 'next_audit_chain_position()')).toBe(true);
  });

  it('restored accounts that differ only in case: the indexes are skipped, the accounts named, the rest put back', async () => {
    const { result, state } = await inRolledBackTx(async (tx) => {
      await removeGuards(tx);
      await tx.$executeRawUnsafe(`INSERT INTO users (id, username, email, password_hash, role, full_name, updated_at)
        SELECT gen_random_uuid(), upper(username), 'schema-guards-probe@x.invalid', password_hash, role, full_name, now() FROM users WHERE username = 'admin'`);
      return { result: await reapplySchemaGuards(tx), state: await guardState(tx) };
    });
    expect(result.userIndexClashes).toEqual(['User IDs admin, ADMIN']);
    expect(state).toMatchObject({ head_table: true, truncate_trigger: true, username_index: false, ldap_dn_index: false });
  });
});
