/**
 * e2e — F-21 (2026-12-02): list search, date range and per-status counts on the
 * server, through the real routes.
 *
 *  - GET /api/block-change-requests: `from` / `to` (requested on, local days),
 *    `search` (filter / blocks / requester, or a status by name) and
 *    `statusCounts` (every status in the same mine / range / search scope, never
 *    the status tab). The Filter Data Management Block Changes tab showed a
 *    From/To and never sent it (undeclared params were silently ignored), and the
 *    Approvals tiles counted the rows of the page on screen.
 *  - GET /api/super-admin/data/notifications and /data/pm-entries: `search`,
 *    ANDed onto the range / type / status filter, the same fields the console
 *    searched in the browser over one page only.
 *
 * Determinism: every fixture is back-dated into March 1971, so a `from`/`to` on
 * that window gives exact answers whatever else the database holds. Owns its
 * SUPER_ADMIN, a requester role + user, and every row it creates.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import { dateRangeGuard } from '../lib/date-range-guard.js';
import superAdminRoutes from '../modules/super-admin/routes.js';
import blockChangeRoutes from '../modules/block-change-requests/routes.js';
import { runSuffix, createRole, createUser, login, deleteUsers, deleteRoles, cleanupAll } from './support/owned-fixtures.js';

const SUF = runSuffix();
const PREFIX = `ZZLSS-${SUF}`;
const SA = `cv_lss_sa_${SUF}`.toLowerCase();
const REQ = `cv_lss_req_${SUF}`.toLowerCase();
const PW = 'CovLss@2026x';
const ROLE_REQ = `CVLSS_${SUF}`;
const WINDOW = 'from=1971-03-01&to=1971-03-31';
const d = (day: number, h = 12) => new Date(1971, 2, day, h, 0, 0); // local time: the range is local days

let app: FastifyInstance;
let saToken = '', reqToken = '';
let saId = '', reqId = '';
let scheduleId = '';
const bcrIds: string[] = [];
const notificationIds: string[] = [];

const get = (url: string, token = saToken) => app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });

async function mkBcr(over: Record<string, unknown>) {
  const r = await prisma.blockChangeRequest.create({
    data: {
      filterId: randomUUID(), filterName: `${PREFIX}-F`, fromBlockId: randomUUID(), fromBlockName: `${PREFIX}-B1`,
      toBlockId: randomUUID(), toBlockName: `${PREFIX}-B2`, reason: 'coverage', status: 'PENDING',
      requestedBy: saId, requestedByName: SA, createdAt: d(10), ...over,
    } as any,
  });
  bcrIds.push(r.id);
  return r;
}

beforeAll(async () => {
  app = await buildApp([
    { prefix: '/api/super-admin', plugin: async (a) => { a.addHook('preHandler', dateRangeGuard); await a.register(superAdminRoutes); } },
    { prefix: '/api/block-change-requests', plugin: async (a) => { a.addHook('preHandler', dateRangeGuard); await a.register(blockChangeRoutes); } },
  ]);
  saId = await createUser(SA, 'SUPER_ADMIN', PW, 'List Search SA');
  await createRole(ROLE_REQ, ['BLOCK_CHANGE_REQUEST']);
  reqId = await createUser(REQ, ROLE_REQ, PW, 'List Search Requester');
  saToken = await login(app, SA, PW);
  reqToken = await login(app, REQ, PW);
  // An orphan schedule (no FK on entityId), year 1971: only this file's entries hang off it.
  scheduleId = (await prisma.pmSchedule.create({ data: { entityId: randomUUID(), year: 1971, createdBy: saId, status: 'ACTIVE' } })).id;
}, 120_000);

afterAll(async () => {
  try {
    await cleanupAll([
      scheduleId ? ['pm entries', () => prisma.pmScheduleEntry.deleteMany({ where: { scheduleId } })] : null,
      scheduleId ? ['pm schedule', () => prisma.pmSchedule.deleteMany({ where: { id: scheduleId } })] : null,
      ['notifications', () => prisma.notification.deleteMany({ where: { OR: [{ id: { in: notificationIds } }, { title: { contains: PREFIX } }] } })],
      ['block change requests', () => prisma.blockChangeRequest.deleteMany({ where: { OR: [{ id: { in: bcrIds } }, { filterName: { contains: PREFIX } }] } })],
      ['users', () => deleteUsers([saId, reqId])],
      ['roles', () => deleteRoles([ROLE_REQ])],
    ]);
  } finally {
    await app?.close();
  }
}, 120_000);

describe('GET /api/block-change-requests — range, search, statusCounts', () => {
  let p1: { id: string }, p2: { id: string }, ap: { id: string }, rj: { id: string }, ex: { id: string }, mineReq: { id: string };

  beforeAll(async () => {
    p1 = await mkBcr({ status: 'PENDING', filterName: `${PREFIX}-ALPHA`, createdAt: d(1, 0) }); // first minute of the window's first day
    p2 = await mkBcr({ status: 'PENDING', toBlockName: `${PREFIX}-NORTH`, createdAt: d(15) });
    ap = await mkBcr({ status: 'APPROVED', createdAt: d(20) });
    rj = await mkBcr({ status: 'REJECTED', requestedByName: `${PREFIX}-someone`, createdAt: d(31, 23) }); // last hour of the last day
    ex = await mkBcr({ status: 'EXPIRED', createdAt: new Date(1971, 3, 1, 0, 0, 0) }); // 1 April: outside
    mineReq = await mkBcr({ status: 'APPROVED', requestedBy: reqId, requestedByName: REQ, createdAt: d(5) });
  });

  it('from / to bound the requested-on date as whole local days; statusCounts cover every status in that scope', async () => {
    const res = await get(`/api/block-change-requests?${WINDOW}&status=ALL&limit=50`);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.data.map((r: any) => r.id).sort()).toEqual([p1.id, p2.id, ap.id, rj.id, mineReq.id].sort());
    expect(body.total).toBe(5);
    expect(body.statusCounts).toEqual({ PENDING: 2, APPROVED: 2, REJECTED: 1, EXPIRED: 0, ALL: 5 });
    expect(body.data.some((r: any) => r.id === ex.id)).toBe(false);
  });

  it('the status tab narrows the rows and the total, never the counts', async () => {
    const body = (await get(`/api/block-change-requests?${WINDOW}&status=PENDING&limit=1`)).json();
    expect(body.total).toBe(2);
    expect(body.data).toHaveLength(1);
    expect(body.totalPages).toBe(2);
    expect(body.statusCounts).toEqual({ PENDING: 2, APPROVED: 2, REJECTED: 1, EXPIRED: 0, ALL: 5 });
  });

  it('search matches filter / blocks / requester (any case) or a status by name, across every page', async () => {
    const ids = async (q: string) => (await get(`/api/block-change-requests?${WINDOW}&status=ALL&limit=1&search=${encodeURIComponent(q)}`)).json();
    let b = await ids('alpha');
    expect(b.total).toBe(1);
    expect(b.data[0].id).toBe(p1.id);
    b = await ids('north');
    expect(b.data[0].id).toBe(p2.id);
    b = await ids(`${PREFIX}-SOMEONE`.toLowerCase());
    expect(b.data[0].id).toBe(rj.id);
    // "reject" is a status name; with limit=1 the match is still counted over all pages
    b = await ids('reject');
    expect(b.total).toBe(1);
    expect(b.statusCounts).toEqual({ PENDING: 0, APPROVED: 0, REJECTED: 1, EXPIRED: 0, ALL: 1 });
    // the whole prefix: every row of the window, counted
    b = await ids(PREFIX);
    expect(b.total).toBe(5);
  });

  it('mine=true scopes rows AND counts to the caller', async () => {
    const body = (await get(`/api/block-change-requests?${WINDOW}&status=ALL&mine=true`, reqToken)).json();
    expect(body.data.map((r: any) => r.id)).toEqual([mineReq.id]);
    expect(body.statusCounts).toEqual({ PENDING: 0, APPROVED: 1, REJECTED: 0, EXPIRED: 0, ALL: 1 });
  });

  it('an inverted range is refused by the global guard; an unreadable date is a 400 naming the parameter', async () => {
    const inv = await get('/api/block-change-requests?from=1971-03-31&to=1971-03-01');
    expect(inv.statusCode).toBe(400);
    expect(inv.json().error).toBe('INVALID_DATE_RANGE');
    const bad = await get('/api/block-change-requests?from=not-a-date');
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ error: 'INVALID_DATE', message: '"from" is not a valid date.' });
  });

  it('with none of the new params the list behaves as before (newest first, every status)', async () => {
    const body = (await get('/api/block-change-requests?status=ALL&limit=100000')).json();
    const mine = body.data.filter((r: any) => bcrIds.includes(r.id)).map((r: any) => r.id);
    expect(mine).toEqual([ex.id, rj.id, ap.id, p2.id, mineReq.id, p1.id]);
    expect(body.statusCounts.ALL).toBe(body.total);
  });
});

describe('GET /api/super-admin/data/notifications?search=', () => {
  it('searches title / message / target user / type over every page, ANDed with the range and type', async () => {
    const mk = async (over: Record<string, unknown>) => {
      const n = await prisma.notification.create({
        data: { type: 'SYSTEM_ERROR', title: `${PREFIX} note`, message: 'plain', createdAt: d(12), ...over } as any,
      });
      notificationIds.push(n.id);
      return n;
    };
    const byTitle = await mk({ title: `${PREFIX} Pump BRAVO` });
    const byMessage = await mk({ message: 'pump bravo tripped' });
    const byTarget = await mk({ targetUserId: 'bravo-user' });
    const byType = await mk({ type: 'PM_OVERDUE' });
    await mk({}); // matches nothing
    const outside = await mk({ title: `${PREFIX} Pump BRAVO`, createdAt: new Date(1971, 3, 2) });

    const list = async (qs: string) => (await get(`/api/super-admin/data/notifications?${WINDOW}&limit=2&${qs}`)).json();
    let b = await list('search=bravo');
    expect(b.total).toBe(3); // paged at 2, counted over all
    const all = (await get(`/api/super-admin/data/notifications?${WINDOW}&limit=50&search=bravo`)).json();
    expect(all.data.map((n: any) => n.id).sort()).toEqual([byTitle.id, byMessage.id, byTarget.id].sort());
    expect(all.data.some((n: any) => n.id === outside.id)).toBe(false);
    // a type by name, as the console did
    b = await list('search=overdue');
    expect(b.data.map((n: any) => n.id)).toEqual([byType.id]);
    // ANDed with the type filter, not replacing it
    b = await list('search=bravo&type=PM_OVERDUE');
    expect(b.total).toBe(0);
    // a blank search is no search
    expect((await list('search=%20%20')).total).toBe(5); // the five in the window
  });
});

describe('GET /api/super-admin/data/pm-entries?search=', () => {
  it('searches month label / approval status / submitter / approver / notes, ANDed with the range and status', async () => {
    const mk = async (day: number, over: Record<string, unknown>) => prisma.pmScheduleEntry.create({
      data: {
        scheduleId, month: 3, plannedDate: new Date(Date.UTC(1971, 2, day)), toleranceDays: 0,
        windowStart: new Date(Date.UTC(1971, 2, day)), windowEnd: new Date(Date.UTC(1971, 2, day)), approvalStatus: 'PENDING', ...over,
      } as any,
    });
    const sub = await mk(2, { submittedByName: 'Zed Submitter' });
    const apr = await mk(9, { approvedByName: 'zed approver', approvalStatus: 'APPROVED' });
    const note = await mk(16, { notes: 'needs ZED ladder' });
    const rev = await mk(23, { approvalStatus: 'PENDING_REVIEW' });
    const feb = await mk(27, { month: 2 }); // month label "Feb" (a data quirk on purpose: the label, not the date, is searched)

    const ids = async (qs: string) => (await get(`/api/super-admin/data/pm-entries?${WINDOW}&limit=50&${qs}`)).json().data.map((e: any) => e.id).sort();
    expect(await ids('search=zed')).toEqual([sub.id, apr.id, note.id].sort());
    expect(await ids('search=review')).toEqual([rev.id]);
    expect(await ids('search=feb')).toEqual([feb.id]);
    // "mar" = every March entry (the month label), as the console's search did
    expect(await ids('search=mar')).toEqual([sub.id, apr.id, note.id, rev.id].sort());
    // ANDed with the approval status
    expect(await ids('search=zed&approvalStatus=APPROVED')).toEqual([apr.id]);
  });
});
