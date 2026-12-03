/**
 * GET /api/stage-approvals is paged (indexing review I-1, 2026-12-03).
 *
 * The Stage Approvals page's "All" tab asked for every PENDING row plus 30 days at once. On the one-year copy that is
 * 84,080 approvals: more than 32,767 ids in one statement (500), and 55 s for a year. Now:
 *  - with `page` / `limit`: one page, newest first (requested_at, id), the window then the PENDING rows requested
 *    before it, a "10,000+" total;
 *  - without them (tablet apps built before 2026-12-04): every row while the answer holds at most 5,000, else
 *    400 PAGE_TOO_LARGE before any row is read.
 * Real routes on the test DB, 5,004 approvals routed to this file's own role, so other files' rows never count.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../../e2e/test-helper.js';
import { prisma } from '../../../lib/prisma.js';
import stageApprovalRoutes from '../routes.js';
import { FoFixture } from '../../filter-operations/__tests__/support/fo-fixtures.js';

const fx = new FoFixture('SAPG');
let app: FastifyInstance;
let ROLE: string;
let aprH: Record<string, string>;
let otherH: Record<string, string>;
const NOW = Date.now();
const WINDOW_ROWS = 5_001;
const minutesAgo = (m: number) => new Date(NOW - m * 60_000);
const FROM = new Date(NOW - 30 * 86_400_000).toISOString();
/** Every row's id in the order the list must give: window newest first, then the older PENDING rows. */
let expectedOrder: string[] = [];

async function get(url: string, h: Record<string, string>) {
  const res = await app.inject({ method: 'GET', url, headers: h });
  return { status: res.statusCode, body: res.json() as any };
}

beforeAll(async () => {
  app = await buildApp([{ plugin: stageApprovalRoutes, prefix: '/api/stage-approvals' }]);
  ROLE = await fx.role('APR', ['STAGE_APPROVAL_VIEW', 'STAGE_APPROVAL_DECIDE']);
  const OTHER = await fx.role('OTH', ['STAGE_APPROVAL_VIEW']);
  const requester = await fx.user('op', ROLE);
  const apr = await fx.user('apr', ROLE);
  const other = await fx.user('oth', OTHER);
  aprH = await fx.login(app, apr.username);
  otherH = await fx.login(app, other.username);

  const base = (requestedAt: Date, status: 'PENDING' | 'APPROVED') => ({
    id: randomUUID(), cycleId: randomUUID(), filterId: randomUUID(), stageKey: 'WASH_OUT', status, approverRole: ROLE,
    rejectToStateKey: 'WASH_IN', detailsSnapshot: {}, requestedBy: requester.id, requestedByName: requester.username, requestedAt,
  });
  // The window: one approval a minute, the newest PENDING, the rest decided.
  const window = Array.from({ length: WINDOW_ROWS }, (_, i) => base(minutesAgo(i + 1), i < 2 ? 'PENDING' : 'APPROVED'));
  // Older than the window: 3 still PENDING (they must be listed after every window row), 2 decided (never listed).
  const olderPending = [40, 45, 50].map((d) => base(new Date(NOW - d * 86_400_000), 'PENDING'));
  const olderDecided = [41, 60].map((d) => base(new Date(NOW - d * 86_400_000), 'APPROVED'));
  await prisma.cleaningStageApproval.createMany({ data: [...window, ...olderPending, ...olderDecided] as any });
  expectedOrder = [...window, ...olderPending].map((r) => r.id); // already newest first in each part
}, 120_000);

afterAll(async () => {
  try {
    await prisma.cleaningStageApproval.deleteMany({ where: { approverRole: ROLE } });
    await fx.cleanup();
  } finally { await app?.close(); }
}, 120_000);

describe('GET /api/stage-approvals - paged (page / limit)', () => {
  it('page 1: 50 rows newest first, the exact total (window + older PENDING), page count', async () => {
    const { status, body } = await get(`/api/stage-approvals?from=${encodeURIComponent(FROM)}&page=1&limit=50`, aprH);
    expect(status).toBe(200);
    expect(body).toMatchObject({ total: WINDOW_ROWS + 3, totalCapped: false, page: 1, limit: 50, totalPages: Math.ceil((WINDOW_ROWS + 3) / 50) });
    expect(body.data.map((r: any) => r.id)).toEqual(expectedOrder.slice(0, 50));
    expect(body.data[0]).toHaveProperty('stageDetails'); // details are still attached
  });

  it('the last page holds the end of the window, then the older PENDING rows; past the end is empty', async () => {
    const last = Math.ceil((WINDOW_ROWS + 3) / 50);
    const { body } = await get(`/api/stage-approvals?from=${encodeURIComponent(FROM)}&page=${last}&limit=50`, aprH);
    expect(body.data.map((r: any) => r.id)).toEqual(expectedOrder.slice((last - 1) * 50));
    expect(body.data.slice(-3).every((r: any) => r.status === 'PENDING')).toBe(true);
    const past = await get(`/api/stage-approvals?from=${encodeURIComponent(FROM)}&page=${last + 1}&limit=50`, aprH);
    expect(past.status).toBe(200);
    expect(past.body.data).toEqual([]);
  });

  it('walking every page gives every row exactly once, in order (no repeat, no gap at a page boundary)', async () => {
    const ids: string[] = [];
    for (let page = 1; page <= 6; page++) {
      const { body } = await get(`/api/stage-approvals?from=${encodeURIComponent(FROM)}&page=${page}&limit=1000`, aprH);
      ids.push(...body.data.map((r: any) => r.id));
      if (body.data.length < 1000) break;
    }
    expect(ids).toEqual(expectedOrder);
  });

  it('a page asking for more than 5,000 rows that would really send them is refused; 5,000 is allowed', async () => {
    const big = await get(`/api/stage-approvals?from=${encodeURIComponent(FROM)}&page=1&limit=5001`, aprH);
    expect(big.status).toBe(400);
    expect(big.body.error).toBe('PAGE_TOO_LARGE');
    const ok = await get(`/api/stage-approvals?from=${encodeURIComponent(FROM)}&page=2&limit=5000`, aprH);
    expect(ok.status).toBe(200);
    expect(ok.body.data.map((r: any) => r.id)).toEqual(expectedOrder.slice(5000));
  });

  it('role scope is unchanged: another role (not the requester) sees none of these rows', async () => {
    const { body } = await get(`/api/stage-approvals?from=${encodeURIComponent(FROM)}&page=1&limit=50`, otherH);
    expect(body.data.filter((r: any) => expectedOrder.includes(r.id))).toEqual([]);
  });
});

describe('GET /api/stage-approvals - unpaged (tablet apps built before 2026-12-04)', () => {
  it('more than 5,000 matching rows: 400 PAGE_TOO_LARGE, not a 500 after a minute', async () => {
    const t0 = Date.now();
    const { status, body } = await get(`/api/stage-approvals?from=${encodeURIComponent(FROM)}`, aprH);
    expect(status).toBe(400);
    expect(body.error).toBe('PAGE_TOO_LARGE');
    expect(Date.now() - t0).toBeLessThan(10_000);
  });

  it('a window under the cap answers exactly as before: the window newest first, then the older PENDING rows', async () => {
    const from = minutesAgo(30.5).toISOString(); // 30 window rows
    const { status, body } = await get(`/api/stage-approvals?from=${encodeURIComponent(from)}`, aprH);
    expect(status).toBe(200);
    expect(body.data.map((r: any) => r.id)).toEqual([...expectedOrder.slice(0, 30), ...expectedOrder.slice(-3)]);
    expect(body).not.toHaveProperty('total');
  });
});
