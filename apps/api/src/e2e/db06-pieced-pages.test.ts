/**
 * DB-06 (security audit 2026-12-10, DECISIONS #62; operator: "Send in pieces,
 * no cap"): a big page of GET /api/audit or GET /api/debug/traces is read and
 * sent 1,000 rows at a time (lib/page-pieces.ts), never in one read.
 *
 * Before: one findMany of `limit` rows, so `limit=3000000` put the whole page in
 * the single API process's memory. Now:
 *  - no read of a page asks for more than one piece;
 *  - the answer is the same JSON as the same rows sent as ordinary pages;
 *  - rows on piece borders are neither lost nor repeated, for every sort column
 *    and direction, including on NULL roles and tied timestamps / actions;
 *  - a failure before anything is sent is still an ordinary error answer;
 *  - a reader that goes away stops the reads.
 * Real routes and database.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { Readable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { buildApp, authGet } from './test-helper.js';
import debugTraceRoutes from '../modules/debug-traces/routes.js';
import { prisma } from '../lib/prisma.js';
import { auditLog } from '../lib/audit.js';
import { AppError } from '../lib/errors.js';
import { __setPagePieceRowsForTest, piecedPageJson } from '../lib/page-pieces.js';
import { auditListOrderBy } from '../modules/audit/routes.js';
import { cleanupAll, runSuffix, createUser, deleteUsers, login } from './support/owned-fixtures.js';

const S = runSuffix().toLowerCase();
const PW = 'Db06Pieces@2026x';
const TARGET = `db06_${S}`;
let app: FastifyInstance;
let tok = '';
let saId = '';
/** Rows written after this instant (this file's own sign-in) stay out of the windows compared. */
let pinnedEnd = '';

const get = (url: string) => authGet(app, url, tok);
type FindArgs = { take?: number; orderBy?: unknown };
type Delegate = { findMany: (args: FindArgs) => Promise<unknown> };
/**
 * Records every prisma.auditTrail.findMany of the request and passes it through.
 * Not vi.spyOn: a Prisma model's methods come from a proxy, and a spy that calls
 * through returns undefined (and its restore leaves no findMany at all).
 * `failFirst` makes the first read fail instead.
 */
let restoreFindMany: (() => void) | null = null;
function watchFindMany(failFirst?: Error): FindArgs[] {
  const d = prisma.auditTrail as unknown as Delegate;
  const original = d.findMany;
  const calls: FindArgs[] = [];
  let failed = false;
  d.findMany = (args: FindArgs) => {
    calls.push(args);
    if (failFirst && !failed) { failed = true; return Promise.reject(failFirst); }
    return original.call(d, args);
  };
  restoreFindMany = () => { d.findMany = original; restoreFindMany = null; };
  return calls;
}
/** The `take` of every read of the list itself (the list's own ORDER BY), in order. */
const listTakes = (calls: FindArgs[], orderBy: unknown) =>
  calls.filter((a) => JSON.stringify(a?.orderBy) === JSON.stringify(orderBy)).map((a) => a.take);
/** No read of the audit trail in the request asked for more than one piece. */
const everyTakeWithinPiece = (calls: FindArgs[]) => calls.every((a) => a?.take === undefined || a.take <= 1000);

beforeAll(async () => {
  app = await buildApp([{ plugin: debugTraceRoutes, prefix: '/api/debug/traces' }]);
  const sa = `db06_sa_${S}`;
  saId = await createUser(sa, 'SUPER_ADMIN', PW);
  // 40 owned rows: NULL and set roles, NULL and set users (a system action has no
  // user), several actions, timestamps in tied groups of 4.
  for (let i = 0; i < 40; i++) {
    const noUser = i % 7 === 5;
    await auditLog({
      userId: noUser ? undefined : sa,
      userRole: i % 3 === 0 ? undefined : (i % 2 ? 'QA' : 'OPERATOR'),
      action: noUser ? 'SYSTEM_HEALTH_CHECK' : ['DB06_A', 'DB06_B', 'DB06_C'][i % 3],
      targetType: TARGET,
      targetId: `t${String(i).padStart(2, '0')}`,
      timestamp: new Date(Date.UTC(2020, 0, 1 + Math.floor(i / 4))).toISOString(),
    });
  }
  pinnedEnd = new Date(Date.now() - 1).toISOString();
  tok = await login(app, sa, PW);
}, 120_000);

afterEach(() => { restoreFindMany?.(); __setPagePieceRowsForTest(null); });

afterAll(async () => {
  await cleanupAll([
    ['users', () => deleteUsers([saId])],
    ['app', async () => { await app?.close(); }],
  ]);
}, 60_000);

describe('GET /api/audit: a page above 1,000 rows', () => {
  it('the fixture really holds rows with no user and no role (the cases a cursor gets wrong)', async () => {
    expect(await prisma.auditTrail.count({ where: { targetType: TARGET, userId: null } })).toBeGreaterThan(0);
    expect(await prisma.auditTrail.count({ where: { targetType: TARGET, userRole: null } })).toBeGreaterThan(0);
    expect(await prisma.auditTrail.count({ where: { targetType: TARGET } })).toBe(40);
  });

  it('is never read in one piece: every read asks for 1,000 rows or fewer', async () => {
    const calls = watchFindMany();
    const res = await get(`/api/audit?limit=2500&endDate=${encodeURIComponent(pinnedEnd)}`);
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toHaveLength(2500);
    expect(listTakes(calls, auditListOrderBy('timestamp', 'desc'))).toEqual([1000, 1000, 500]);
    expect(everyTakeWithinPiece(calls)).toBe(true);
  });

  it('is the same answer as the same rows sent as five ordinary pages of 500', async () => {
    for (const sort of ['', '&sortBy=userRole&sortOrder=asc', '&sortBy=action&sortOrder=desc']) {
      const base = `/api/audit?endDate=${encodeURIComponent(pinnedEnd)}${sort}`;
      const big = await get(`${base}&limit=2500`);
      expect(big.statusCode).toBe(200);
      const pages = [];
      for (let p = 1; p <= 5; p++) pages.push(...(await get(`${base}&limit=500&page=${p}`)).json().data);
      expect(big.json().data).toEqual(pages);
      const small = (await get(`${base}&limit=500&page=1`)).json();
      expect(big.json()).toMatchObject({ total: small.total, totalCapped: small.totalCapped, page: 1, limit: 2500 });
      // The same keys as an ordinary page, nothing more (the route's row schema serialized both).
      expect(Object.keys(big.json()).sort()).toEqual(Object.keys(small).sort());
      expect(Object.keys(big.json().data[0]).sort()).toEqual(Object.keys(small.data[0]).sort());
    }
    // 120 s (operator 2026-12-15): 21 page requests over the whole shared test DB (16,500 rows, each request
    // also loads every redaction record the test DB has collected): 26 s alone, over 30 s inside a full run.
  }, 120_000);

  it('piece borders lose or repeat no row, for every sort column and direction, on NULL roles and ties', async () => {
    for (const field of ['timestamp', 'action', 'userId', 'userRole'] as const) {
      for (const dir of ['asc', 'desc'] as const) {
        const url = `/api/audit?targetType=${TARGET}&sortBy=${field}&sortOrder=${dir}&limit=40`;
        // The reference: one read of the rows, in the list's own order.
        const ref = (await prisma.auditTrail.findMany({ where: { targetType: TARGET }, orderBy: auditListOrderBy(field, dir), select: { id: true } })).map((r) => r.id);
        expect(ref).toHaveLength(40);
        const ordinary = (await get(url)).json();
        for (const piece of [3, 4, 7]) {
          __setPagePieceRowsForTest(piece);
          const pieced = (await get(url)).json();
          expect(pieced.data.map((r: { id: string }) => r.id), `${field} ${dir} pieces of ${piece}`).toEqual(ref);
          expect(pieced).toEqual(ordinary);
        }
        __setPagePieceRowsForTest(null);
      }
    }
  });

  it('a page beyond the first starts at its offset, then continues piece by piece', async () => {
    __setPagePieceRowsForTest(4);
    const url = (p: number, limit: number) => `/api/audit?targetType=${TARGET}&sortBy=userRole&sortOrder=desc&limit=${limit}&page=${p}`;
    const all = (await get(url(1, 40))).json().data.map((r: { id: string }) => r.id);
    const third = (await get(url(3, 13))).json();
    expect(third.data.map((r: { id: string }) => r.id)).toEqual(all.slice(26, 39));
    // The last page is short and ends the reads.
    const last = (await get(url(4, 13))).json();
    expect(last.data.map((r: { id: string }) => r.id)).toEqual(all.slice(39));
    expect(last).toMatchObject({ total: 40, totalPages: 4 });
  });

  it('a failure in the first piece is still an ordinary error answer, sent before any row', async () => {
    watchFindMany(new AppError(503, 'QUERY_TIMEOUT', 'The search took too long. Narrow the date range and try again.'));
    const res = await get(`/api/audit?limit=2500&endDate=${encodeURIComponent(pinnedEnd)}`);
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ error: 'QUERY_TIMEOUT' });
  });
});

describe('GET /api/debug/traces: a page above 1,000 rows', () => {
  it('is read 1,000 rows at a time and is the same answer as five ordinary pages', async () => {
    const base = `/api/debug/traces?to=${encodeURIComponent(pinnedEnd)}`;
    const calls = watchFindMany();
    const big = await get(`${base}&pageSize=2500`);
    expect(big.statusCode).toBe(200);
    expect(listTakes(calls, { chainPosition: 'desc' })).toEqual([1000, 1000, 500]);
    expect(everyTakeWithinPiece(calls)).toBe(true);
    restoreFindMany?.();
    const pages = [];
    for (let p = 1; p <= 5; p++) pages.push(...(await get(`${base}&pageSize=500&page=${p}`)).json().data);
    expect(big.json().data).toEqual(pages);
    const small = (await get(`${base}&pageSize=500&page=1`)).json();
    expect(big.json()).toMatchObject({ total: small.total, totalCapped: small.totalCapped, page: 1, limit: 2500 });
  });
});

describe('lib/page-pieces.ts', () => {
  it('a reader that goes away stops the reads', async () => {
    let reads = 0;
    const stream = Readable.from(piecedPageJson({
      first: [1, 2], firstTake: 2, limit: 1_000_000,
      next: async () => { reads++; return [3, 4]; },
      render: async (rows) => rows.map(String),
      tail: () => ({ total: 0 }),
    }), { objectMode: false });
    await new Promise<void>((resolve) => stream.once('data', () => resolve()));
    stream.destroy();
    await new Promise((r) => setTimeout(r, 50));
    expect(reads).toBeLessThanOrEqual(2);
  });

  it('writes valid JSON for an empty page and for one without totals', async () => {
    const text = async (first: number[]) => {
      let out = '';
      for await (const c of piecedPageJson({ first, firstTake: 5, limit: 10, next: async () => [], render: async (r) => r.map(String), tail: () => ({}) })) out += c;
      return out;
    };
    expect(JSON.parse(await text([]))).toEqual({ data: [] });
    expect(JSON.parse(await text([1, 2]))).toEqual({ data: [1, 2] });
  });
});
