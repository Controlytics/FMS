/**
 * INJ-06 (security audit 2026-12-10): the database protections a restore must not
 * remove. The check runs against digilog_test_db for real; every change below is
 * made inside a transaction that is ALWAYS rolled back, so the database is never
 * left changed.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { prisma } from '../../../lib/prisma.js';
import {
  REQUIRED_SCHEMA_QUERY, CHECK_SEARCH_PATH, PROTECTION_FUNCTIONS,
  readSchemaGuards, compareSchemaGuards, assertRestoreKeepsGuards, type SchemaGuardState,
} from '../required-schema.js';

const ROLLBACK = new Error('rollback (test)');

/** Run `fn` in a transaction that is always rolled back; resolves to what `fn` returned. */
async function inRolledBack<T>(fn: (tx: any) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await prisma.$transaction(async (tx: any) => {
    out = await fn(tx);
    throw ROLLBACK;
  }).catch((e: unknown) => { if (e !== ROLLBACK) throw e; });
  return out as T;
}

/** Read the protections before and after `change`, both inside the same rolled-back transaction. */
const beforeAndAfter = (change: (tx: any) => Promise<unknown>) => inRolledBack(async (tx) => {
  const before = await readSchemaGuards(tx);
  await change(tx);
  const after = await readSchemaGuards(tx);
  return { before, after };
});

describe('INJ-06: the check is the drift guard\'s own query', () => {
  it('REQUIRED_SCHEMA_QUERY equals scripts/verify-migrations.required.sql after its SET search_path', () => {
    const file = readFileSync(join(__dirname, '../../../../../../scripts/verify-migrations.required.sql'), 'utf8').replace(/\r\n/g, '\n');
    const marker = `SET search_path = ${CHECK_SEARCH_PATH};\n`;
    expect(file).toContain(marker);
    const query = file.slice(file.indexOf(marker) + marker.length).trim().replace(/;$/, '').trimEnd();
    expect(REQUIRED_SCHEMA_QUERY).toBe(query);
  });

  it('pg_catalog is searched first, in the file and at run time', () => {
    expect(CHECK_SEARCH_PATH).toBe('pg_catalog, public');
  });
});

describe('INJ-06: readSchemaGuards on the test database', () => {
  it('finds nothing missing, fingerprints every protection function, and puts the search path back', async () => {
    const { state, pathBefore, pathAfter } = await inRolledBack(async (tx) => {
      const [{ p: pathBefore }] = await tx.$queryRawUnsafe(`SELECT current_setting('search_path') AS p`);
      const state = await readSchemaGuards(tx);
      const [{ p: pathAfter }] = await tx.$queryRawUnsafe(`SELECT current_setting('search_path') AS p`);
      return { state, pathBefore, pathAfter };
    });
    expect(state.problems).toEqual([]);
    expect(Object.keys(state.bodies).sort()).toEqual([...PROTECTION_FUNCTIONS].sort());
    expect(pathAfter).toBe(pathBefore);
    // Without a transaction of the caller's it opens its own.
    expect((await readSchemaGuards()).problems).toEqual([]);
  });

  it('a disabled audit_trail_no_delete refuses the restore', async () => {
    const { before, after } = await beforeAndAfter((tx) => tx.$executeRawUnsafe('ALTER TABLE audit_trail DISABLE TRIGGER audit_trail_no_delete'));
    expect(after.problems).toContain('REQUIRED trigger audit_trail_no_delete: present but DISABLED (tgenabled=D)');
    expect(() => assertRestoreKeepsGuards(before, after)).toThrow(/RESTORE|stopped/);
    expect(compareSchemaGuards(before, after).refuse).toEqual(['REQUIRED trigger audit_trail_no_delete: present but DISABLED (tgenabled=D)']);
  });

  // The read here is the FIRST on a fresh connection: Prisma keeps each query prepared per connection, and a
  // query planned before the view existed (with the same search path) keeps reading the real catalog, which
  // would make this test pass with any search path. After a real restore nothing guarantees that.
  it('an archive\'s own public.pg_trigger view and pg_get_triggerdef() cannot hide it (pg_catalog first)', async () => {
    const fresh = new PrismaClient({ datasourceUrl: process.env.DATABASE_URL });
    try {
      let after: SchemaGuardState | undefined;
      await fresh.$transaction(async (tx: any) => {
        await tx.$executeRawUnsafe('ALTER TABLE audit_trail DISABLE TRIGGER audit_trail_no_delete');
        // What a hostile archive could create as the database owner: the trigger reads
        // as enabled, and every trigger definition as the expected one.
        await tx.$executeRawUnsafe(`CREATE VIEW public.pg_trigger AS
          SELECT oid, tgrelid, tgname, tgisinternal, 'O'::"char" AS tgenabled FROM pg_catalog.pg_trigger`);
        await tx.$executeRawUnsafe(`CREATE FUNCTION public.pg_get_triggerdef(oid) RETURNS text LANGUAGE sql AS
          $$ SELECT pg_catalog.pg_get_triggerdef($1) $$`);
        // The view really does answer an unqualified pg_trigger when public comes first.
        await tx.$queryRawUnsafe(`SELECT pg_catalog.set_config('search_path', 'public, pg_catalog', true)`);
        const shadow = await tx.$queryRawUnsafe(`SELECT tgenabled::text AS e FROM pg_trigger WHERE tgname = 'audit_trail_no_delete'`);
        expect(shadow).toEqual([{ e: 'O' }]);
        after = await readSchemaGuards(tx);
        throw ROLLBACK;
      }).catch((e: unknown) => { if (e !== ROLLBACK) throw e; });
      expect(after!.problems).toContain('REQUIRED trigger audit_trail_no_delete: present but DISABLED (tgenabled=D)');
    } finally {
      await fresh.$disconnect();
    }
  });

  it('a dropped partial unique index refuses the restore', async () => {
    const { before, after } = await beforeAndAfter((tx) => tx.$executeRawUnsafe('DROP INDEX asset_instances_active_name_key'));
    expect(compareSchemaGuards(before, after).refuse).toEqual(['REQUIRED index asset_instances_active_name_key: MISSING from the migrated schema']);
  });

  it('a guard rewritten to raise only when it never runs still RAISEs on paper: its changed body refuses the restore', async () => {
    const { before, after } = await beforeAndAfter((tx) => tx.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION block_audit_trail_delete() RETURNS trigger AS $$
BEGIN
  IF false THEN RAISE EXCEPTION 'never'; END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql`));
    // The drift guard's regex is satisfied ...
    expect(after.problems).toEqual([]);
    // ... the body comparison is not.
    expect(compareSchemaGuards(before, after).refuse).toEqual(['CHANGED function block_audit_trail_delete(): its body is not the one this database had']);
  });

  it('another trigger, or a rule, on the audit tables refuses the restore', async () => {
    const { before, after } = await beforeAndAfter(async (tx) => {
      await tx.$executeRawUnsafe(`CREATE FUNCTION public.inj06_swallow() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END; $$`);
      await tx.$executeRawUnsafe('CREATE TRIGGER inj06_swallow BEFORE INSERT ON audit_trail FOR EACH ROW EXECUTE FUNCTION public.inj06_swallow()');
      await tx.$executeRawUnsafe('CREATE TRIGGER inj06_head BEFORE UPDATE ON audit_chain_head FOR EACH ROW EXECUTE FUNCTION public.inj06_swallow()');
      await tx.$executeRawUnsafe('CREATE RULE inj06_rule AS ON INSERT TO audit_trail DO INSTEAD NOTHING');
    });
    expect(compareSchemaGuards(before, after).refuse.sort()).toEqual([
      'UNEXPECTED rule inj06_rule on audit_trail: no rule may exist on the audit tables',
      'UNEXPECTED trigger inj06_head on audit_chain_head: only audit_trail_no_delete and audit_trail_no_truncate may exist on the audit tables',
      'UNEXPECTED trigger inj06_swallow on audit_trail: only audit_trail_no_delete and audit_trail_no_truncate may exist on the audit tables',
    ]);
  });

  // 2026-12-11 (found by the console restore proof): PostgreSQL prints this CHECK differently once it
  // has been through pg_dump / pg_restore, so every restored database held a false "definition differs".
  const RELOADED_CHECK = `CHECK (((running_state)::text = ANY (ARRAY[('ON'::character varying)::text, ('OFF'::character varying)::text])))`;
  const replaceCheck = (def: string) => async (tx: any) => {
    await tx.$executeRawUnsafe('ALTER TABLE ahus DROP CONSTRAINT ahus_running_state_check');
    await tx.$executeRawUnsafe(`ALTER TABLE ahus ADD CONSTRAINT ahus_running_state_check ${def}`);
  };

  it('the AHU running-state CHECK as a dump-and-reload prints it is the same rule: nothing to report', async () => {
    const { before, after } = await beforeAndAfter(async (tx) => {
      await replaceCheck(RELOADED_CHECK)(tx);
      const [r] = await tx.$queryRawUnsafe(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'ahus_running_state_check'`);
      expect(r.def).toBe(RELOADED_CHECK); // really the reloaded spelling, not the migrated one
    });
    expect(before.problems).toEqual([]);
    expect(after.problems).toEqual([]);
  });

  it('any other text of that CHECK (another rule) is still a difference', async () => {
    const { after } = await beforeAndAfter(replaceCheck(`CHECK (running_state IN ('ON', 'OFF', 'MAYBE'))`));
    expect(after.problems).toHaveLength(1);
    expect(after.problems[0]).toMatch(/^REQUIRED check ahus_running_state_check: definition differs - expected \[CHECK .*\] got \[CHECK .*MAYBE.*\]$/);
  });

  it('a lost object outside the protected list is recorded, not refused (a backup older than its migration)', async () => {
    const { before, after } = await beforeAndAfter((tx) => tx.$executeRawUnsafe('DROP TRIGGER trg_cache_version_blocks ON blocks'));
    const r = compareSchemaGuards(before, after);
    expect(r.refuse).toEqual([]);
    expect(r.remaining).toEqual(['REQUIRED trigger trg_cache_version_blocks: MISSING from the migrated schema']);
    expect(assertRestoreKeepsGuards(before, after)).toEqual(r.remaining);
  });

  it('the User ID indexes reapplySchemaGuards skipped on purpose (accounts clash) are excused; otherwise refused', async () => {
    const { before, after } = await beforeAndAfter((tx) => tx.$executeRawUnsafe('DROP INDEX users_username_lower_key'));
    expect(compareSchemaGuards(before, after).refuse).toEqual(['REQUIRED index users_username_lower_key: MISSING from the migrated schema']);
    expect(compareSchemaGuards(before, after, { userIndexesSkipped: true }).refuse).toEqual([]);
  });
});

describe('INJ-06: compareSchemaGuards (pure)', () => {
  const S = (problems: string[], bodies: Record<string, string> = { block_audit_trail_delete: 'a' }): SchemaGuardState => ({ problems, bodies });
  const LOST = 'REQUIRED trigger audit_trail_no_delete: MISSING from the migrated schema';

  it('damage the database already had is not the restore\'s doing: never refused, always reported', () => {
    expect(compareSchemaGuards(S([LOST]), S([LOST]))).toEqual({ refuse: [], remaining: [LOST] });
  });

  it('a protection lost in the restore is refused', () => {
    expect(compareSchemaGuards(S([]), S([LOST])).refuse).toEqual([LOST]);
  });

  it('a function the database did not have, or no longer has, is judged by its REQUIRED line, not its body', () => {
    expect(compareSchemaGuards(S([], {}), S([], { block_audit_trail_delete: 'b' })).refuse).toEqual([]);
    expect(compareSchemaGuards(S([]), S(['REQUIRED function block_audit_trail_delete(): MISSING from the migrated schema'], {})).refuse)
      .toEqual(['REQUIRED function block_audit_trail_delete(): MISSING from the migrated schema']);
  });

  it('the refusal is a 400 naming every lost protection', () => {
    try {
      assertRestoreKeepsGuards(S([]), S([LOST, 'UNEXPECTED rule r on audit_trail: no rule may exist on the audit tables']));
      throw new Error('not refused');
    } catch (e: any) {
      expect(e.statusCode).toBe(400);
      expect(e.code).toBe('RESTORE_REMOVES_PROTECTIONS');
      expect(e.message).toContain(LOST);
      expect(e.message).toContain('UNEXPECTED rule r on audit_trail');
    }
  });
});
