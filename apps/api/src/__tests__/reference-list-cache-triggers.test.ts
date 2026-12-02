/**
 * The change counters behind the shared reference-list cache (P-1, migration 20261203090000), on the real
 * test database.
 *
 *   - Every table a cached list reads has its trigger, bound to the right counter, and nothing else does:
 *     `CACHE_DOMAIN_TABLES` (lib/reference-list-cache.ts) is the catalog, read back from pg_trigger.
 *   - The triggers are DEFERRABLE INITIALLY DEFERRED and enabled (a trigger that fired immediately would
 *     lock the counter row before the audit-chain lock: see the deadlock case below).
 *   - A transaction moves its counter ONCE however many rows it writes, at COMMIT; a rollback moves nothing.
 *   - Two writers taking another lock in OPPOSITE orders do not deadlock on the counter row. With an
 *     immediate trigger this exact interleaving is a 40P01.
 *   - `bumpAllCacheVersions` (the restore paths) moves both counters.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../lib/prisma.js';
import { CACHE_DOMAIN_TABLES, bumpAllCacheVersions } from '../lib/reference-list-cache.js';
import { runSuffix, cleanupAll, createHierarchy, createFilter, deleteFilters, deleteHierarchy } from '../e2e/support/owned-fixtures.js';

const SUF = runSuffix();
let h: Awaited<ReturnType<typeof createHierarchy>> | undefined;
const filters: string[] = [];

type Db = { $queryRaw: typeof prisma.$queryRaw };
const versions = async (db: Db = prisma) => Object.fromEntries(
  (await db.$queryRaw<Array<{ domain: string; version: bigint }>>`SELECT domain, version FROM cache_versions`)
    .map((r) => [r.domain, Number(r.version)]),
);

beforeAll(async () => {
  h = await createHierarchy(`RLT-${SUF}`);
  filters.push(await createFilter(h.ahuId, `RLT-A-${SUF}`), await createFilter(h.ahuId, `RLT-B-${SUF}`));
  // The fixture's typed filter create writes no FilterDetails sidecar; the cycle state lives there.
  for (const id of filters) await prisma.filterDetails.create({ data: { assetInstanceId: id } });
}, 60_000);

afterAll(async () => {
  await cleanupAll([
    ['filters', () => deleteFilters(filters)],
    ['hierarchy', () => deleteHierarchy(h)],
  ]);
}, 60_000);

describe('cache_versions triggers', () => {
  it('exist on exactly the tables CACHE_DOMAIN_TABLES names, bound to the right counter, deferred and enabled', async () => {
    const rows = await prisma.$queryRaw<Array<{ tbl: string; tgname: string; def: string; deferrable: boolean; initdeferred: boolean; enabled: string }>>`
      SELECT c.relname::text AS tbl, t.tgname::text AS tgname, pg_get_triggerdef(t.oid) AS def,
             t.tgdeferrable AS deferrable, t.tginitdeferred AS initdeferred, t.tgenabled::text AS enabled
        FROM pg_trigger t
        JOIN pg_class c ON c.oid = t.tgrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND NOT t.tgisinternal AND t.tgname LIKE 'trg_cache_version_%'
       ORDER BY 1`;
    const expected = Object.entries(CACHE_DOMAIN_TABLES)
      .flatMap(([domain, tables]) => tables.map((tbl) => ({ tbl, domain })))
      .sort((a, b) => a.tbl.localeCompare(b.tbl));
    expect(rows.map((r) => r.tbl)).toEqual(expected.map((e) => e.tbl));
    for (const r of rows) {
      const domain = expected.find((e) => e.tbl === r.tbl)!.domain;
      expect(r.tgname).toBe(`trg_cache_version_${r.tbl}`);
      expect(r.deferrable && r.initdeferred).toBe(true);
      expect(r.enabled).toBe('O');
      expect(r.def).toContain('AFTER INSERT OR DELETE OR UPDATE');
      expect(r.def).toContain(`WHEN (cache_version_mark('${domain}'::text))`);
      expect(r.def).toContain(`EXECUTE FUNCTION cache_version_bump('${domain}')`);
    }
  });

  it('a transaction moves its counter ONCE, at commit, however many rows and tables it writes', async () => {
    const before = await versions();
    let inside: Record<string, number> = {};
    await prisma.$transaction(async (tx) => {
      await tx.filterDetails.updateMany({ where: { assetInstanceId: { in: filters } }, data: { currentLifecycleState: 'WASH_IN' } });
      await tx.filterDetails.updateMany({ where: { assetInstanceId: { in: filters } }, data: { currentLifecycleState: 'WASH_OUT' } });
      await tx.filter.update({ where: { id: filters[0] }, data: { name: `RLT-A2-${SUF}` } });
      inside = await versions(tx);
    });
    expect(inside).toEqual(before); // nothing moves before COMMIT
    expect(await versions()).toEqual({ ...before, cycles: before.cycles + 1, assets: before.assets + 1 });
  });

  it('a rolled-back transaction moves nothing; a zero-row update moves nothing', async () => {
    const before = await versions();
    await expect(prisma.$transaction(async (tx) => {
      await tx.filterDetails.updateMany({ where: { assetInstanceId: { in: filters } }, data: { currentLifecycleState: 'DRY_IN' } });
      throw new Error('roll back');
    })).rejects.toThrow('roll back');
    await prisma.filterDetails.updateMany({ where: { assetInstanceId: '00000000-0000-0000-0000-000000000000' }, data: { currentLifecycleState: 'DRY_IN' } });
    expect(await versions()).toEqual(before);
  });

  it('no deadlock when two writers take another lock in opposite orders (the audit-chain shape)', async () => {
    const KEY = 734_201_203; // an advisory lock standing in for the audit-chain lock
    let kTaken!: () => void; const kTakenP = new Promise<void>((r) => { kTaken = r; });
    let aWrote!: () => void; const aWroteP = new Promise<void>((r) => { aWrote = r; });
    const before = await versions();

    // B: takes the "chain" lock first, then writes a covered table (an audit-first, write-after path).
    const b = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${KEY})`;
      kTaken();
      await aWroteP;
      await tx.filterDetails.update({ where: { assetInstanceId: filters[1] }, data: { currentLifecycleState: 'STORAGE_IN' } });
    }, { timeout: 20_000 });
    // A: writes a covered table first, then wants the "chain" lock (a write-then-audit path).
    const a = prisma.$transaction(async (tx) => {
      await kTakenP;
      await tx.filterDetails.update({ where: { assetInstanceId: filters[0] }, data: { currentLifecycleState: 'STORAGE_IN' } });
      aWrote();
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${KEY})`;
    }, { timeout: 20_000 });

    await expect(Promise.all([a, b])).resolves.toBeDefined();
    expect((await versions()).cycles).toBe(before.cycles + 2);
  }, 30_000);

  it('bumpAllCacheVersions (the restore paths) moves both counters', async () => {
    const before = await versions();
    await bumpAllCacheVersions();
    expect(await versions()).toEqual({ ...before, assets: before.assets + 1, cycles: before.cycles + 1 });
  });
});
