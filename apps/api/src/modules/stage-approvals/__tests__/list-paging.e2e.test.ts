/**
 * GET /api/stage-approvals is paged (indexing review I-1, 2026-12-03).
 *
 * The Stage Approvals page's "All" tab asked for every PENDING row plus 30 days at once. On the one-year copy that is
 * 84,080 approvals: more than 32,767 ids in one statement (500), and 55 s for a year. Now:
 *  - with `page` / `limit`: EVERY PENDING row pinned in `pending` (any age, newest first), and one page of the
 *    window's DECIDED rows in `data`, newest first (requested_at, id), with a "10,000+" total;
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
const WINDOW_ROWS = 5_003; // 2 PENDING + 5,001 decided (one more than a page may carry)
const minutesAgo = (m: number) => new Date(NOW - m * 60_000);
const FROM = new Date(NOW - 30 * 86_400_000).toISOString();
/** The window's DECIDED rows, newest first (the paged `data`). */
let decidedOrder: string[] = [];
/** Every PENDING row, newest first (the pinned `pending`): 2 in the window, 3 older. */
let pendingOrder: string[] = [];
/** The unpaged (old-app) answer: the window newest first, then the older PENDING rows. */
let legacyOrder: string[] = [];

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
  decidedOrder = window.filter((r) => r.status === 'APPROVED').map((r) => r.id);
  pendingOrder = [...window.filter((r) => r.status === 'PENDING'), ...olderPending].map((r) => r.id);
  legacyOrder = [...window, ...olderPending].map((r) => r.id);
}, 120_000);

afterAll(async () => {
  try {
    await prisma.cleaningStageApproval.deleteMany({ where: { approverRole: ROLE } });
    await fx.cleanup();
  } finally { await app?.close(); }
}, 120_000);

describe('GET /api/stage-approvals - paged (page / limit)', () => {
  const DECIDED = WINDOW_ROWS - 2;
  it('page 1: every PENDING row pinned (any age), 50 decided rows newest first, their exact total', async () => {
    const { status, body } = await get(`/api/stage-approvals?from=${encodeURIComponent(FROM)}&page=1&limit=50`, aprH);
    expect(status).toBe(200);
    expect(body.pending.map((r: any) => r.id)).toEqual(pendingOrder);
    expect(body).toMatchObject({ pendingTotal: 5, pendingCapped: false, total: DECIDED, totalCapped: false, page: 1, limit: 50, totalPages: Math.ceil(DECIDED / 50) });
    expect(body.data.map((r: any) => r.id)).toEqual(decidedOrder.slice(0, 50));
    expect(body.data.every((r: any) => r.status !== 'PENDING')).toBe(true);
    expect(body.data[0]).toHaveProperty('stageDetails'); // details are still attached
  });

  it('every page keeps the same pinned PENDING rows; the last page ends the decided rows; past the end is empty', async () => {
    const last = Math.ceil(DECIDED / 50);
    const { body } = await get(`/api/stage-approvals?from=${encodeURIComponent(FROM)}&page=${last}&limit=50`, aprH);
    expect(body.pending.map((r: any) => r.id)).toEqual(pendingOrder);
    expect(body.data.map((r: any) => r.id)).toEqual(decidedOrder.slice((last - 1) * 50));
    const past = await get(`/api/stage-approvals?from=${encodeURIComponent(FROM)}&page=${last + 1}&limit=50`, aprH);
    expect(past.status).toBe(200);
    expect(past.body.data).toEqual([]);
  });

  it('walking every page gives every decided row exactly once, in order (no repeat, no gap at a page boundary)', async () => {
    const ids: string[] = [];
    for (let page = 1; page <= 7; page++) {
      const { body } = await get(`/api/stage-approvals?from=${encodeURIComponent(FROM)}&page=${page}&limit=1000`, aprH);
      ids.push(...body.data.map((r: any) => r.id));
      if (body.data.length < 1000) break;
    }
    expect(ids).toEqual(decidedOrder);
  });

  it('a page asking for more than 5,000 rows that would really send them is refused; 5,000 is allowed', async () => {
    const big = await get(`/api/stage-approvals?from=${encodeURIComponent(FROM)}&page=1&limit=5001`, aprH);
    expect(big.status).toBe(400);
    expect(big.body.error).toBe('PAGE_TOO_LARGE');
    const ok = await get(`/api/stage-approvals?from=${encodeURIComponent(FROM)}&page=2&limit=5000`, aprH);
    expect(ok.status).toBe(200);
    expect(ok.body.data.map((r: any) => r.id)).toEqual(decidedOrder.slice(5000));
  });

  it('a status filter applies to both parts: PENDING empties the page, APPROVED empties the pinned rows', async () => {
    const p = await get(`/api/stage-approvals?status=PENDING&from=${encodeURIComponent(FROM)}&page=1&limit=50`, aprH);
    expect(p.body.pending.map((r: any) => r.id)).toEqual(pendingOrder);
    expect(p.body.data).toEqual([]);
    const a = await get(`/api/stage-approvals?status=APPROVED&from=${encodeURIComponent(FROM)}&page=1&limit=50`, aprH);
    expect(a.body.pending).toEqual([]);
    expect(a.body.data.map((r: any) => r.id)).toEqual(decidedOrder.slice(0, 50));
  });

  it('role scope is unchanged: another role (not the requester) sees none of these rows', async () => {
    const { body } = await get(`/api/stage-approvals?from=${encodeURIComponent(FROM)}&page=1&limit=50`, otherH);
    const mine = new Set(legacyOrder);
    expect(body.data.filter((r: any) => mine.has(r.id))).toEqual([]);
    expect(body.pending.filter((r: any) => mine.has(r.id))).toEqual([]);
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
    expect(body.data.map((r: any) => r.id)).toEqual([...legacyOrder.slice(0, 30), ...legacyOrder.slice(-3)]);
    expect(body).not.toHaveProperty('total');
  });
});
