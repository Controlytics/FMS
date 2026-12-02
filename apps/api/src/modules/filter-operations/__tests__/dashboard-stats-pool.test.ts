/**
 * F-13 (2026-12-02): a dashboard-stats refresh must not occupy the pool.
 *
 *  - its aggregates run at most three at a time (runLimited), not all fifteen at
 *    once on a nine-connection pool;
 *  - the two ALL-TIME aggregates (top reasons, average duration — full scans of
 *    cleaning_cycles) keep their own 10-minute snapshot, so a 60-second refresh
 *    re-runs only the others. The numbers are the same; they may lag by up to
 *    10 minutes.
 * Real queries on the test DB, counted with Prisma query events (the pattern of
 * dashboard-stats-cache.test.ts).
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { prisma } from '../../../lib/prisma.js';
import { FilterOperationsService, runLimited } from '../filter-operations.service.js';

const service = new FilterOperationsService();
const ctx = { userId: 'dashp', userSub: 'dashp', userRole: 'ADMIN', ipAddress: '127.0.0.1', sessionId: 'dashp' };

let capturing = false;
let queries: string[] = [];
prisma.$on('query' as never, (e: { query: string }) => { if (capturing) queries.push(e.query); });
async function counted<T>(fn: () => Promise<T>): Promise<{ value: T; queries: string[] }> {
  queries = []; capturing = true;
  try { return { value: await fn(), queries }; } finally { capturing = false; }
}
const allTimeQueries = (qs: string[]) => qs.filter((q) => /GROUP BY cleaning_reason_label|AVG\(EXTRACT\(EPOCH/.test(q)).length;

afterEach(() => { vi.restoreAllMocks(); });

describe('runLimited', () => {
  it('keeps at most `limit` tasks in flight and returns results in task order', async () => {
    let inFlight = 0;
    let peak = 0;
    const task = (v: number, ms: number) => async () => {
      inFlight++; peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, ms));
      inFlight--;
      return v;
    };
    const out = await runLimited([task(1, 30), task(2, 5), task(3, 20), task(4, 1), task(5, 10), task(6, 5)] as const, 3);
    expect(out).toEqual([1, 2, 3, 4, 5, 6]);
    expect(peak).toBe(3);
    expect(await runLimited([] as const, 3)).toEqual([]);
  });

  it('rejects with the first failure', async () => {
    await expect(runLimited([async () => 1, async () => { throw new Error('boom'); }, async () => 3] as const, 2)).rejects.toThrow('boom');
  });
});

describe('dashboard-stats: the all-time aggregates keep their own 10-minute snapshot', () => {
  it('a recompute after 60 s re-runs everything but the two all-time scans; after 10 min those too; the answer is the same', async () => {
    const t0 = Date.now() + 100 * 60_000; // clear of any snapshot another test left
    vi.spyOn(Date, 'now').mockReturnValue(t0);
    const first = await counted(() => service.getDashboardStats(ctx));
    expect(allTimeQueries(first.queries)).toBe(2);

    vi.spyOn(Date, 'now').mockReturnValue(t0 + 60_001);
    const second = await counted(() => service.getDashboardStats(ctx));
    expect(second.queries.length).toBeGreaterThan(10);   // the 60 s snapshot expired
    expect(allTimeQueries(second.queries)).toBe(0);       // the all-time one did not
    expect(second.value).toEqual(first.value);

    vi.spyOn(Date, 'now').mockReturnValue(t0 + 10 * 60_000 + 1);
    const third = await counted(() => service.getDashboardStats(ctx));
    expect(allTimeQueries(third.queries)).toBe(2);
    expect(third.value).toEqual(first.value);
  });

  // Last in the file: it spies on the client (never restored by hand, see
  // pm-fixtures.ts); the spy passes through once `fail` is off.
  it('a failed all-time computation is not kept', async () => {
    const t0 = Date.now() + 200 * 60_000;
    vi.spyOn(Date, 'now').mockReturnValue(t0);
    let fail = true;
    const real = prisma.$queryRawUnsafe.bind(prisma);
    vi.spyOn(prisma, '$queryRawUnsafe').mockImplementation(((sql: string, ...args: unknown[]) =>
      fail && /GROUP BY cleaning_reason_label/.test(sql) ? Promise.reject(new Error('scan failed')) : real(sql, ...args)) as any);
    await expect(service.getDashboardStats(ctx)).rejects.toThrow('scan failed');
    fail = false;
    vi.spyOn(Date, 'now').mockReturnValue(t0 + 1);
    const again = await counted(() => service.getDashboardStats(ctx));
    expect(allTimeQueries(again.queries)).toBe(2);
  });
});
