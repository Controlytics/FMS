/**
 * P-1 (perf audit 2026-12-03): the four reference lists every tablet polls are served from ONE shared,
 * versioned copy (`lib/reference-list-cache.ts`), and every committed change is seen at once.
 *
 * Real routes, real Prisma, digilog_test_db, the real commit-time triggers of migration
 * 20261203090000. Owned hierarchy + filter + user only.
 *
 *   1. A repeat poll with no change in between is served from the copy, and the copy is byte-identical to
 *      what the same route sends with the cache switched off (the tablet's offline cache stores these
 *      answers; it must not see any difference).
 *   2. A cleaning-state write (filter_details) and a master-data write (a filter rename through the typed
 *      table + its mirror; an RFID tag) are visible on the very next poll of every list that shows them.
 *   3. A write that rolls back changes nothing and moves no counter.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp, authGet } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import {
  runSuffix, createUser, deleteUsers, login, cleanupAll,
  createHierarchy, createFilter, deleteFilters, deleteHierarchy,
} from './support/owned-fixtures.js';
import { clearReferenceListCache, referenceListCacheStats } from '../lib/reference-list-cache.js';
import hierarchyRoutes from '../modules/hierarchy/routes.js';

const SUF = runSuffix();
const PW = 'RefCache@2026xY';
const LISTS = ['/api/assets/instances', '/api/assets/identifiers', '/api/hierarchy/tree', '/api/hierarchy/filters'] as const;

let app: FastifyInstance;
let tok = '';
let userId = '';
let h: Awaited<ReturnType<typeof createHierarchy>> | undefined;
let filterId = '';

const get = (url: string) => authGet(app, url, tok);
const versions = async () => Object.fromEntries(
  (await prisma.$queryRaw<Array<{ domain: string; version: bigint }>>`SELECT domain, version FROM cache_versions`)
    .map((r) => [r.domain, Number(r.version)]),
);

/** Our filter as each list shows it. */
async function ours(url: (typeof LISTS)[number]): Promise<any> {
  const res = await get(url);
  expect(res.statusCode).toBe(200);
  const body = res.json();
  if (url === '/api/assets/identifiers') return (body as any[]).find((r) => r.assetId === filterId);
  if (url === '/api/hierarchy/tree') {
    for (const b of body as any[]) {
      for (const a of b.areas ?? []) for (const x of a.ahus ?? []) for (const f of x.filters ?? []) if (f.id === filterId) return f;
      for (const x of b.ahus ?? []) for (const f of x.filters ?? []) if (f.id === filterId) return f;
    }
    return undefined;
  }
  return (body.data as any[]).find((r) => r.id === filterId);
}

beforeAll(async () => {
  // The harness mounts /api/assets by default; the hierarchy lists are mounted here.
  app = await buildApp([{ prefix: '/api/hierarchy', plugin: hierarchyRoutes }]);
  const username = `refcache_${SUF}`.toLowerCase();
  userId = await createUser(username, 'SUPER_ADMIN', PW);
  tok = await login(app, username, PW);
  h = await createHierarchy(`RLC-${SUF}`);
  filterId = await createFilter(h.ahuId, `RLC-F-${SUF}`);
  // A typed filter create through the fixture writes no FilterDetails sidecar; the cycle state lives there.
  await prisma.filterDetails.create({ data: { assetInstanceId: filterId } });
}, 60_000);

afterAll(async () => {
  await cleanupAll([
    ['filters', () => deleteFilters([filterId])],
    ['hierarchy', () => deleteHierarchy(h)],
    ['users', () => deleteUsers([userId])],
    ['app', async () => { await app?.close(); }],
  ]);
  delete process.env.REFERENCE_LIST_CACHE;
}, 60_000);

describe('shared reference-list cache', () => {
  it.each(LISTS)('%s: a repeat poll is served from the copy, byte-identical to the uncached route', async (url) => {
    clearReferenceListCache();
    process.env.REFERENCE_LIST_CACHE = 'off';
    const uncached = await get(url);
    delete process.env.REFERENCE_LIST_CACHE;
    const first = await get(url);
    const hitsBefore = referenceListCacheStats().hits;
    const second = await get(url);
    expect(second.statusCode).toBe(200);
    expect(referenceListCacheStats().hits).toBe(hitsBefore + 1);
    expect(first.body).toBe(uncached.body);
    expect(second.body).toBe(uncached.body);
    expect(second.headers['content-type']).toBe(uncached.headers['content-type']);
  });

  it('a cleaning-state write is visible on the next poll of instances, filters and tree (no stale window)', async () => {
    for (const url of LISTS) await get(url); // warm every copy
    const before = await versions();
    await prisma.filterDetails.update({ where: { assetInstanceId: filterId }, data: { currentLifecycleState: 'WASH_IN' } });
    const after = await versions();
    expect(after.cycles).toBe(before.cycles + 1);
    expect(after.assets).toBe(before.assets);
    expect((await ours('/api/assets/instances'))?.currentLifecycleState).toBe('WASH_IN');
    expect((await ours('/api/hierarchy/filters'))?.currentLifecycleState).toBe('WASH_IN');
    expect((await ours('/api/hierarchy/tree'))?.currentLifecycleState).toBe('WASH_IN');
  });

  it('a master-data write (filter rename via the typed table + mirror, an RFID tag) is visible on the next poll of all four', async () => {
    for (const url of LISTS) await get(url);
    const before = await versions();
    const name = `RLC-F2-${SUF}`;
    await prisma.filter.update({ where: { id: filterId }, data: { name } });
    const value = `RLC${SUF}TAG`;
    await prisma.assetIdentifier.create({ data: { assetId: filterId, identifierType: 'RFID', identifierValue: value } as any });
    expect((await versions()).assets).toBeGreaterThan(before.assets);
    expect((await ours('/api/assets/instances'))?.name).toBe(name);
    expect((await ours('/api/hierarchy/filters'))?.name).toBe(name);
    expect((await ours('/api/hierarchy/tree'))?.name).toBe(name);
    const tag = await ours('/api/assets/identifiers');
    expect(tag?.identifierValue).toBe(value);
    expect(tag?.asset?.name).toBe(name);
  });

  it('a rolled-back write changes nothing and moves no counter', async () => {
    for (const url of LISTS) await get(url);
    const before = await versions();
    await expect(prisma.$transaction(async (tx) => {
      await tx.filterDetails.update({ where: { assetInstanceId: filterId }, data: { currentLifecycleState: 'DRY_IN' } });
      await tx.filter.update({ where: { id: filterId }, data: { name: `RLC-RB-${SUF}` } });
      throw new Error('roll back');
    })).rejects.toThrow('roll back');
    expect(await versions()).toEqual(before);
    expect((await ours('/api/assets/instances'))?.currentLifecycleState).toBe('WASH_IN');
  });
});
