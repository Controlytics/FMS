/**
 * FCR — Filter Cleaning Request (operator 2026-12-01, tasks/AHU-ONOFF-AND-FCR-PLAN.md § B),
 * through the real routes (/api/fcr) plus the two hooks filter-operations calls.
 *
 *  - who may request / reject: the permission opens the route, the `fcr-approval`
 *    config names the roles (empty = Super Admin only); every refusal runs before
 *    the signature, so it writes no REAUTH_* row;
 *  - open at once (operator 2026-12-05, "for fcr also same process"): a request is
 *    stored APPROVED (= open) with what each AHU item covers frozen, its cleaning
 *    is in My Tasks straight away, and the receiving roles are notified — a Super
 *    Admin's request too, with nothing exempted;
 *  - the start gate finds a request that has no decision (fcrOpenedAt: request time);
 *  - Reject (the requester may reject their own) closes an open request only
 *    before its cleaning starts (409 FCR_CLEANING_STARTED, before the signature);
 *  - a request still waiting from before 2026-12-05 (PENDING) is opened by
 *    ACKNOWLEDGE (APPROVE from an older tablet); cleanings count from then;
 *  - the FCR reason needs an open item (400 FCR_TASK_REQUIRED; offline replay exempt);
 *  - a FILTER item, then an AHU item, completes by FCR cleanings after the request
 *    opened; the request becomes COMPLETED (audit FCR_TASK_COMPLETED).
 *
 * Config rows are served in-process (installConfigOverrides); the real rows of
 * the test database are never written.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import fcrRoutes from '../modules/fcr/routes.js';
import { assertFcrStartAllowed } from '../modules/fcr/fcr-cycle.js';
import { findOpenFcrItemForFilter, recordFcrCycleCompleted, reconcileFcrForAhus } from '../modules/fcr/fcr-cycle-hooks.js';
import { FilterOperationsService } from '../modules/filter-operations/filter-operations.service.js';
import { deleteFilters } from './support/owned-fixtures.js';
import type { RequestContext } from '../types/context.js';
import { PmFixture, installConfigOverrides, type ConfigOverrides } from '../modules/pm-schedules/__tests__/pm-fixtures.js';

const fx = new PmFixture('FCR');
const REMARKS = 'visible dust after shutdown';

let app: FastifyInstance;
let cfg: ConfigOverrides;
const u: Record<string, { id: string; username: string; role: string }> = {};
const tok: Record<string, string> = {};
let REQ = '', APR = '', OTH = '', OP = '', BOTH = '';
let blk = '', ahu1 = '', ahuEmpty = '', ahu3 = '';
let f11 = '', f12 = '', f31 = '';
/** The first request (FILTER f11 + AHU ahu3), raised in "raising a request". */
let firstId = '';
const requestIds: string[] = [];
const madeByReplace: string[] = [];
const filterOps = new FilterOperationsService();

const call = (method: 'GET' | 'POST', url: string, k: string, payload?: unknown, pw?: string) =>
  app.inject({
    method, url: `/api/fcr${url}`,
    headers: { authorization: `Bearer ${tok[k]}`, ...(pw ? { 'x-reauth-password': pw } : {}) },
    ...(payload !== undefined ? { payload: payload as any } : {}),
  });
const sigs = (username: string, since: Date) =>
  prisma.auditTrail.count({ where: { userId: username, timestamp: { gte: since }, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } } });
const request = async (k: string, items: unknown[], remarks = REMARKS) => {
  const res = await call('POST', '/requests', k, { items, remarks });
  if (res.statusCode === 201) requestIds.push(res.json().id);
  return res;
};
const decide = (k: string, requestIds: string[], action: 'ACKNOWLEDGE' | 'APPROVE' | 'REJECT', remarks = 'checked on the floor', pw?: string) =>
  call('POST', '/requests/decide', k, { requestIds, action, remarks }, pw);
const reqRow = (id: string) => prisma.fcrRequest.findUniqueOrThrow({ where: { id }, include: { items: true } });
const tasksOf = async (requestId: string) => (await call('GET', '/tasks', 'op')).json().tasks.filter((t: any) => t.requestId === requestId);
const listed = async (requestId: string) => (await call('GET', '/requests?limit=500', 'apr')).json().items.find((r: any) => r.id === requestId);
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);
const today = () => { const d = new Date(); const p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
/** An FCR cleaning of `filterId` for `itemId`, completed now, reported to the hook as filter-operations does. */
const fcrCleaned = async (filterId: string, itemId: string, at = new Date()) => {
  const id = await fx.cycle(filterId, u.op.id, { status: 'COMPLETED', reason: 'FCR', startedAt: new Date(at.getTime() - 60_000), completedAt: at });
  await prisma.cleaningCycle.update({ where: { id }, data: { fcrItemId: itemId } });
  await recordFcrCycleCompleted(prisma, { fcrItemId: itemId, cycleId: id, filterId, completedAt: at, actor: { userId: u.op.username, userRole: OP } });
  return id;
};

beforeAll(async () => {
  app = await buildApp([{ plugin: fcrRoutes, prefix: '/api/fcr' }]);
  REQ = await fx.role('REQ', ['FCR_VIEW', 'FCR_REQUEST']);
  APR = await fx.role('APR', ['FCR_VIEW', 'FCR_APPROVE']);
  OTH = await fx.role('OTH', ['FCR_VIEW', 'FCR_REQUEST', 'FCR_APPROVE']); // permissions, but no configured role
  OP = await fx.role('OP', ['FILTER_OPERATE']);
  BOTH = await fx.role('BOTH', ['FCR_VIEW', 'FCR_REQUEST', 'FCR_APPROVE']); // may request AND reject
  cfg = installConfigOverrides({ 'fcr-approval': { requestRoles: [REQ], approveRoles: [APR] }, 'action-reauth': {} });
  for (const [k, role] of [['sa', 'SUPER_ADMIN'], ['req', REQ], ['apr', APR], ['oth', OTH], ['op', OP], ['both', BOTH]] as const) {
    u[k] = await fx.user(k, role);
    tok[k] = await fx.login(app, u[k].username);
  }
  blk = await fx.instance('BLOCK', 'BLK');
  ahu1 = await fx.instance('AHU', 'A1', { parentId: blk });
  ahuEmpty = await fx.instance('AHU', 'A2', { parentId: blk });
  ahu3 = await fx.instance('AHU', 'A3', { parentId: blk });
  f11 = await fx.filter('F11', ahu1);
  f12 = await fx.filter('F12', ahu1);
  f31 = await fx.filter('F31', ahu3);
}, 120_000);

afterAll(async () => {
  // FK-safe: cycles point at items, items at requests.
  await prisma.cleaningCycle.updateMany({ where: { filterId: { in: fx.filterIds } }, data: { fcrItemId: null } });
  await prisma.fcrItem.deleteMany({ where: { requestId: { in: requestIds } } });
  await prisma.fcrRequest.deleteMany({ where: { id: { in: requestIds } } });
  await deleteFilters(madeByReplace);
  await fx.cleanup(app);
}, 120_000);

beforeEach(() => {
  cfg.set('fcr-approval', { requestRoles: [REQ], approveRoles: [APR] });
  cfg.set('action-reauth', {});
});

describe('raising a request', () => {
  it('the permission opens the route; the configured role decides who may request; refusals cost no signature', async () => {
    expect((await call('POST', '/requests', 'op', { items: [{ type: 'FILTER', filterId: f11 }], remarks: REMARKS })).statusCode).toBe(403);
    cfg.set('action-reauth', { REQUEST_FCR: [REQ, OTH] });
    const since = new Date();
    const notConfigured = await call('POST', '/requests', 'oth', { items: [{ type: 'FILTER', filterId: f11 }], remarks: REMARKS }, fx.password);
    expect([notConfigured.statusCode, notConfigured.json().error]).toEqual([403, 'FORBIDDEN_ROLE']);
    for (const remarks of [undefined, '', '  ab ']) {
      const r = await call('POST', '/requests', 'req', { items: [{ type: 'FILTER', filterId: f11 }], ...(remarks === undefined ? {} : { remarks }) }, fx.password);
      expect([r.statusCode, r.json().error], String(remarks)).toEqual([400, 'REMARKS_REQUIRED']);
    }
    const empty = await call('POST', '/requests', 'req', { items: [{ type: 'AHU', ahuId: ahuEmpty }], remarks: REMARKS }, fx.password);
    expect([empty.statusCode, empty.json().error]).toEqual([400, 'FCR_AHU_EMPTY']);
    const unknown = await call('POST', '/requests', 'req', { items: [{ type: 'FILTER', filterId: ahu1 }], remarks: REMARKS }, fx.password);
    expect([unknown.statusCode, unknown.json().error]).toEqual([400, 'FCR_TARGET_INVALID']);
    expect(await sigs(u.oth.username, since) + await sigs(u.req.username, since)).toBe(0);
    // With the policy on, a valid request asks for the password.
    const unsigned = await call('POST', '/requests', 'req', { items: [{ type: 'FILTER', filterId: f11 }], remarks: REMARKS });
    expect([unsigned.statusCode, unsigned.json().error]).toEqual([401, 'REAUTH_REQUIRED']);
  });

  it('a request is OPEN at once (stored APPROVED): what it covers is frozen, it is in My Tasks, audited once with the reason, the receiving role notified; the same target twice is refused', async () => {
    const res = await request('req', [{ type: 'FILTER', filterId: f11 }, { type: 'FILTER', filterId: f11 }, { type: 'AHU', ahuId: ahu3 }], `  ${REMARKS}  `);
    expect(res.statusCode, res.body).toBe(201);
    const body = res.json();
    firstId = body.id;
    // openedAtOnce, and the two names an older tablet reads.
    expect(body).toMatchObject({ status: 'APPROVED', requestedByName: u.req.username, requestRemarks: REMARKS, openedAtOnce: true, acknowledgedAtOnce: true, approvedAtOnce: true, superAdminExempt: false });
    expect(body).toMatchObject({ decidedBy: null, decidedByName: null, decidedAt: null });
    expect(body.requestNumber).toMatch(/^FCR-\d{6}$/);
    expect(body.items).toHaveLength(2); // the duplicate collapsed
    const covered = Object.fromEntries(body.items.map((i: any) => [i.itemType, i.coveredFilterIds]));
    expect(covered).toEqual({ FILTER: [f11], AHU: [f31] }); // frozen now, not at a later step
    const audit = await prisma.auditTrail.findFirst({ where: { action: 'FCR_REQUESTED', targetId: body.id } });
    expect(audit).toMatchObject({ userId: u.req.username, reason: REMARKS });
    expect(audit?.afterValue).toMatchObject({ name: body.requestNumber, status: 'APPROVED', openedAtOnce: true }); // {targetName} of the audit template
    expect(await prisma.auditTrail.count({ where: { action: { in: ['FCR_ACKNOWLEDGED', 'FCR_APPROVED'] }, targetId: body.id } })).toBe(0);
    const note = await prisma.notification.findFirst({ where: { type: 'FCR_REQUESTED', forRole: APR, title: { startsWith: body.requestNumber } } });
    expect(note?.title).toBe(`${body.requestNumber}: filter cleaning requested`);
    expect(note?.message).toContain(`${u.req.username} requested cleaning of`);
    expect(note?.message).toContain('Open FCR → Requests and clean them with the reason FCR');
    expect(note?.message).toContain(`Reason: ${REMARKS}`);

    // In My Tasks straight away, opened at the request time, with no acknowledgement.
    const tasks = await tasksOf(body.id);
    expect(tasks).toHaveLength(2);
    for (const t of tasks) expect(t).toMatchObject({ status: 'open', openedAt: body.requestedAt, acknowledgedByName: null, acknowledgedAt: null });
    expect(tasks.find((t: any) => t.itemType === 'AHU')).toMatchObject({ ahuId: ahu3, progress: { done: 0, total: 1 } });
    // The period filter reads the opening time too.
    expect((await call('GET', `/tasks?from=${today()}&to=${today()}`, 'op')).json().tasks.filter((t: any) => t.requestId === body.id)).toHaveLength(2);
    expect(await listed(body.id)).toMatchObject({ status: 'APPROVED', openedAt: body.requestedAt, cleaningStarted: false });

    const again = await request('req', [{ type: 'AHU', ahuId: ahu3 }]);
    expect([again.statusCode, again.json().error]).toEqual([409, 'FCR_ALREADY_OPEN']);
    expect(again.json().message).toContain(body.requestNumber);
    // Each clash is named for the page's refusal toast.
    expect(again.json().details.open).toEqual([{ type: 'AHU', filterId: null, ahuId: ahu3, name: `${fx.tag}-A3`, requestNumber: body.requestNumber }]);
  });

  it("a Super Admin's request is the same: open at once, nothing exempted, the receiving roles notified", async () => {
    const fS = await fx.filter('SAF1', await fx.instance('AHU', 'SAA1', { parentId: blk }));
    const before = await prisma.notification.count({ where: { type: 'FCR_REQUESTED', forRole: APR } });
    const res = await request('sa', [{ type: 'FILTER', filterId: fS }]);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ status: 'APPROVED', superAdminExempt: false, decidedByName: null });
    expect(res.json().items[0].coveredFilterIds).toEqual([fS]);
    const requested = await prisma.auditTrail.findFirst({ where: { action: 'FCR_REQUESTED', targetId: res.json().id } });
    expect(requested?.afterValue).not.toHaveProperty('superAdminExemptGates');
    expect(await prisma.auditTrail.count({ where: { action: 'FCR_ACKNOWLEDGED', targetId: res.json().id } })).toBe(0);
    expect(await prisma.notification.count({ where: { type: 'FCR_REQUESTED', forRole: APR } })).toBe(before + 1);
  });
});

describe('cleaning with the FCR reason', () => {
  it('needs an open item covering the filter (400 FCR_TASK_REQUIRED); a request with no decision is found; offline replay is exempt; other reasons are untouched', async () => {
    const lone = await fx.filter('F14', await fx.instance('AHU', 'LONE', { parentId: blk })); // on no FCR item
    expect(await assertFcrStartAllowed(lone, 'PM')).toBeNull();
    await expect(assertFcrStartAllowed(lone, 'FCR')).rejects.toMatchObject({ statusCode: 400, code: 'FCR_TASK_REQUIRED' });
    await expect(assertFcrStartAllowed(lone, 'FCR')).rejects.toThrow(/no open filter cleaning request \(FCR\)/);
    expect(await assertFcrStartAllowed(lone, 'FCR', { isReplay: true })).toEqual({ fcrItemId: null, replayExempt: true });
    // f11 is on the first request, which was never decided (no decided_at): the gate still finds it.
    const item = await prisma.fcrItem.findFirstOrThrow({ where: { requestId: firstId, filterId: f11 }, include: { request: true } });
    expect(item.request.decidedAt).toBeNull();
    expect(await assertFcrStartAllowed(f11, 'FCR')).toEqual({ fcrItemId: item.id });
    // The hook CLEANING calls (it raises the refusal itself).
    expect(await findOpenFcrItemForFilter(lone)).toBeNull();
    expect(await findOpenFcrItemForFilter(f11)).toEqual({ itemId: item.id, requestId: firstId, requestNumber: item.request.requestNumber });
  });

  it('a FILTER item completes on an FCR cleaning after the request time; the request stays open while another item is not done', async () => {
    const item = await prisma.fcrItem.findFirstOrThrow({ where: { requestId: firstId, filterId: f11 } });
    // A cleaning with another reason, or an FCR one completed before the request, does not count.
    await fx.cycle(f11, u.op.id, { status: 'COMPLETED', reason: 'PM', startedAt: minutesAgo(5), completedAt: minutesAgo(4) });
    await fx.cycle(f11, u.op.id, { status: 'COMPLETED', reason: 'FCR', startedAt: minutesAgo(31), completedAt: minutesAgo(30) });
    expect((await tasksOf(firstId)).find((t: any) => t.id === item.id)).toMatchObject({ status: 'open', progress: { done: 0, total: 1 } });
    const cycleId = await fcrCleaned(f11, item.id);
    // Idempotent: a second report of the same completion writes nothing and does not throw.
    const cycle = await prisma.cleaningCycle.findUniqueOrThrow({ where: { id: cycleId } });
    await recordFcrCycleCompleted(prisma, { fcrItemId: item.id, cycleId, filterId: f11, completedAt: cycle.completedAt!, actor: { userId: u.op.username, userRole: OP } });
    expect(await prisma.auditTrail.count({ where: { action: 'FCR_TASK_COMPLETED', targetId: item.id } })).toBe(1);
    const done = await prisma.fcrItem.findUniqueOrThrow({ where: { id: item.id }, include: { request: true } });
    expect(done.completedAt).toBeInstanceOf(Date);
    expect(done.request).toMatchObject({ status: 'APPROVED' }); // the AHU-3 item is still open
    const audit = await prisma.auditTrail.findFirst({ where: { action: 'FCR_TASK_COMPLETED', targetId: item.id } });
    expect(audit).toMatchObject({ userId: u.op.username });
    expect(audit?.afterValue).toMatchObject({ requestCompleted: false, completedByCycleId: cycleId });
    await expect(assertFcrStartAllowed(f11, 'FCR')).rejects.toMatchObject({ code: 'FCR_TASK_REQUIRED' });
  });

  it('an AHU item covers the filters of the AHU when the request is raised, shows per-filter progress, and completes the request when every covered filter is cleaned', async () => {
    const res = await request('req', [{ type: 'AHU', ahuId: ahu1 }]);
    expect(res.statusCode, res.body).toBe(201);
    const id = res.json().id;
    const item = await prisma.fcrItem.findFirstOrThrow({ where: { requestId: id } });
    expect([...(item.coveredFilterIds as string[])].sort()).toEqual([f11, f12].sort());
    // A filter added after the request is not part of the task.
    const late = await fx.filter('F13', ahu1);
    expect((await reqRow(id)).items[0].coveredFilterIds).not.toContain(late);

    // f11's FCR cleaning for the first request was before this one: it does not count here.
    expect((await tasksOf(id))[0]).toMatchObject({ status: 'open', progress: { done: 0, total: 2 } });
    expect(await assertFcrStartAllowed(f11, 'FCR')).toEqual({ fcrItemId: item.id });
    await fcrCleaned(f11, item.id);
    let task = (await tasksOf(id))[0];
    expect(task).toMatchObject({ status: 'open', progress: { done: 1, total: 2 } });
    expect(task.filters.map((f: any) => [f.filterId, f.done])).toEqual(expect.arrayContaining([[f11, true], [f12, false]]));
    expect((await prisma.fcrItem.findUniqueOrThrow({ where: { id: item.id } })).completedAt).toBeNull();

    expect(await assertFcrStartAllowed(f12, 'FCR')).toEqual({ fcrItemId: item.id });
    await fcrCleaned(f12, item.id);
    task = (await tasksOf(id))[0];
    expect(task).toMatchObject({ status: 'done', progress: { done: 2, total: 2 } });
    expect((await reqRow(id)).status).toBe('COMPLETED');
  });
});

describe('rejecting', () => {
  it('the receiving role rejects an open request, signed: it leaves My Tasks and the FCR reason is refused; only the configured role; remarks required', async () => {
    const fR = await fx.filter('RJF1', await fx.instance('AHU', 'RJA1', { parentId: blk }));
    const res = await request('req', [{ type: 'FILTER', filterId: fR }]);
    expect(res.statusCode, res.body).toBe(201);
    const id = res.json().id;
    expect(await tasksOf(id)).toHaveLength(1);

    const bad = await call('POST', '/requests/decide', 'apr', { requestIds: [id], action: 'MAYBE', remarks: 'checked on the floor' });
    expect(bad.statusCode).toBe(400);
    const notConfigured = await decide('oth', [id], 'REJECT');
    expect([notConfigured.statusCode, notConfigured.json().error]).toEqual([403, 'FORBIDDEN_ROLE']);
    const noRemarks = await decide('apr', [id], 'REJECT', ' x ');
    expect([noRemarks.statusCode, noRemarks.json().error]).toEqual([400, 'REMARKS_REQUIRED']);
    // Nothing to acknowledge on an open request.
    const ack = await decide('apr', [id], 'ACKNOWLEDGE');
    expect([ack.statusCode, ack.json().error]).toEqual([409, 'INVALID_STATUS']);
    expect(ack.json().message).toContain('Nothing to acknowledge');
    expect(ack.json().message).toContain('(open)');

    cfg.set('action-reauth', { REJECT_FCR: [APR] });
    const unsigned = await decide('apr', [id], 'REJECT', 'not needed this week');
    expect([unsigned.statusCode, unsigned.json().error]).toEqual([401, 'REAUTH_REQUIRED']);
    const rejected = await decide('apr', [id], 'REJECT', 'not needed this week', fx.password);
    expect(rejected.statusCode, rejected.body).toBe(200);
    expect(rejected.json()).toMatchObject({ processed: 1, results: [{ id, status: 'REJECTED' }], skipped: [] });
    expect(await reqRow(id)).toMatchObject({ status: 'REJECTED', decidedByName: u.apr.username, decisionRemarks: 'not needed this week' });
    const audit = await prisma.auditTrail.findFirst({ where: { action: 'FCR_REJECTED', targetId: id } });
    expect(audit?.reason).toBe('not needed this week');
    expect(audit?.beforeValue).toMatchObject({ status: 'APPROVED' });
    const note = await prisma.notification.findFirst({ where: { type: 'FCR_REJECTED', forUserId: u.req.username, title: { startsWith: res.json().requestNumber } } });
    expect(note?.message).toContain('Its cleaning is no longer in My Tasks');
    expect(await tasksOf(id)).toHaveLength(0);
    await expect(assertFcrStartAllowed(fR, 'FCR')).rejects.toMatchObject({ code: 'FCR_TASK_REQUIRED' });
    const twice = await decide('apr', [id], 'REJECT');
    expect([twice.statusCode, twice.json().error]).toEqual([409, 'INVALID_STATUS']);
    expect(twice.json().message).toContain('(rejected)');
  });

  it('the requester may reject their own request (2026-12-03), with no message to themselves', async () => {
    cfg.set('fcr-approval', { requestRoles: [REQ, BOTH], approveRoles: [APR, BOTH] });
    const fO = await fx.filter('OWNF1', await fx.instance('AHU', 'OWNA1', { parentId: blk }));
    const res = await request('both', [{ type: 'FILTER', filterId: fO }]);
    expect(res.statusCode, res.body).toBe(201);
    const id = res.json().id;
    const own = await decide('both', [id], 'REJECT', 'raised by mistake');
    expect(own.statusCode, own.body).toBe(200);
    expect((await prisma.auditTrail.findFirst({ where: { action: 'FCR_REJECTED', targetId: id } }))?.afterValue).toMatchObject({ status: 'REJECTED', ownRequest: true });
    expect(await prisma.notification.count({ where: { type: 'FCR_REJECTED', forUserId: u.both.username, createdAt: { gte: minutesAgo(5) } } })).toBe(0);
  });

  it('once its cleaning has started a request cannot be rejected (409 FCR_CLEANING_STARTED, before the signature): a running FCR cleaning, or a filter cleaned', async () => {
    const ahuS = await fx.instance('AHU', 'STA1', { parentId: blk });
    const s1 = await fx.filter('STF1', ahuS);
    await fx.filter('STF2', ahuS);
    const res = await request('req', [{ type: 'AHU', ahuId: ahuS }]);
    const id = res.json().id;
    const item = await prisma.fcrItem.findFirstOrThrow({ where: { requestId: id } });
    cfg.set('action-reauth', { REJECT_FCR: [APR] });

    const running = await fx.cycle(s1, u.op.id, { status: 'IN_PROGRESS', reason: 'FCR', startedAt: new Date() });
    await prisma.cleaningCycle.update({ where: { id: running }, data: { fcrItemId: item.id } });
    expect(await listed(id)).toMatchObject({ cleaningStarted: true, items: [expect.objectContaining({ id: item.id, cleaningRunning: true })] });
    let since = new Date();
    const whileRunning = await decide('apr', [id], 'REJECT', 'not needed', fx.password);
    expect([whileRunning.statusCode, whileRunning.json().error]).toEqual([409, 'FCR_CLEANING_STARTED']);
    expect(whileRunning.json().message).toContain('a cleaning for it is in progress');
    expect(await sigs(u.apr.username, since)).toBe(0);

    // The cleaning completes: one of two filters done; still not rejectable.
    await prisma.cleaningCycle.update({ where: { id: running }, data: { status: 'COMPLETED', completedAt: new Date() } });
    await recordFcrCycleCompleted(prisma, { fcrItemId: item.id, cycleId: running, filterId: s1, completedAt: new Date(), actor: { userId: u.op.username, userRole: OP } });
    expect(await listed(id)).toMatchObject({ status: 'APPROVED', cleaningStarted: true, items: [expect.objectContaining({ cleaningRunning: false, progress: { done: 1, total: 2 } })] });
    since = new Date();
    const afterOne = await decide('apr', [id], 'REJECT', 'not needed', fx.password);
    expect([afterOne.statusCode, afterOne.json().error]).toEqual([409, 'FCR_CLEANING_STARTED']);
    expect(afterOne.json().message).toContain('filters are already cleaned for it');
    expect(await sigs(u.apr.username, since)).toBe(0);
    expect((await reqRow(id)).status).toBe('APPROVED');
  });

  // A start and a Reject at the same moment (2026-12-05): both re-check inside their own
  // transaction, so without a lock each could miss the other's uncommitted write and both
  // commit (a running FCR cycle on a rejected request). They serialise on the request row.
  /** Until another backend is parked on a row lock of fcr_requests taken with this clause. */
  const parkedOnRequestRow = async (clause: 'FOR SHARE' | 'FOR UPDATE') => {
    for (let i = 0; i < 200; i++) {
      const [r] = await prisma.$queryRaw<Array<{ n: bigint }>>`
        SELECT count(*) AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query ILIKE ${`%fcr_requests%${clause}%`}`;
      if (Number(r.n) > 0) return;
      await new Promise((res) => setTimeout(res, 50));
    }
    throw new Error(`nothing waited on an fcr_requests row ${clause}`);
  };
  const gate = () => { let open!: () => void; const p = new Promise<void>((r) => { open = r; }); return { p, open }; };

  it('a start that comes while a Reject holds the request waits for it, then finds the request closed (FCR_TASK_REQUIRED)', async () => {
    const fA = await fx.filter('RCF1', await fx.instance('AHU', 'RCA1', { parentId: blk }));
    const id = (await request('req', [{ type: 'FILTER', filterId: fA }])).json().id;
    const held = gate(); const go = gate();
    // The Reject's transaction as decideRequests runs it: the row FOR UPDATE first, then the status.
    const reject = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM fcr_requests WHERE id = ${id}::uuid FOR UPDATE`;
      held.open();
      await go.p;
      await tx.fcrRequest.update({ where: { id }, data: { status: 'REJECTED' } });
    }, { timeout: 30_000 });
    await held.p;
    // The start's own transaction (start-cycle / manual cycle pass db: tx).
    const start = prisma.$transaction((tx) => assertFcrStartAllowed(fA, 'FCR', { db: tx }), { timeout: 30_000 });
    start.catch(() => undefined); // asserted below
    await parkedOnRequestRow('FOR SHARE');
    go.open();
    await reject;
    await expect(start).rejects.toMatchObject({ statusCode: 400, code: 'FCR_TASK_REQUIRED' });
  });

  it('a Reject that comes while a start holds the request waits for it, then sees the running cleaning and skips the request', async () => {
    const fB = await fx.filter('RCF2', await fx.instance('AHU', 'RCA2', { parentId: blk }));
    const id = (await request('req', [{ type: 'FILTER', filterId: fB }])).json().id;
    const item = await prisma.fcrItem.findFirstOrThrow({ where: { requestId: id } });
    const cycleId = await fx.cycle(fB, u.op.id, { status: 'TERMINATED', reason: 'FCR', startedAt: minutesAgo(2), completedAt: minutesAgo(1) });
    const held = gate(); const go = gate();
    // A start in its own transaction: finds the item (SHARE lock on the request) and links a running cycle, not yet committed.
    const start = prisma.$transaction(async (tx) => {
      const link = await assertFcrStartAllowed(fB, 'FCR', { db: tx });
      expect(link).toEqual({ fcrItemId: item.id });
      await tx.cleaningCycle.update({ where: { id: cycleId }, data: { status: 'IN_PROGRESS', completedAt: null, fcrItemId: item.id } });
      held.open();
      await go.p;
    }, { timeout: 30_000 });
    await held.p;
    // Its check before the signature cannot see the uncommitted cycle, so it reaches the write.
    const reject = decide('apr', [id], 'REJECT', 'not needed');
    await parkedOnRequestRow('FOR UPDATE');
    go.open();
    await start;
    const res = await reject;
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ processed: 0, skipped: [{ id, reason: 'Its cleaning started at the same moment.' }] });
    expect((await reqRow(id)).status).toBe('APPROVED');
    expect(await prisma.auditTrail.count({ where: { action: 'FCR_REJECTED', targetId: id } })).toBe(0);
  });
});

describe('a request waiting from before 2026-12-05', () => {
  it('ACKNOWLEDGE (APPROVE from an older tablet) opens it, freezing what it covers; cleanings count from then', async () => {
    const ahuL = await fx.instance('AHU', 'LGA1', { parentId: blk });
    const l1 = await fx.filter('LGF1', ahuL);
    const l2 = await fx.filter('LGF2', ahuL);
    // As a request raised before 2026-12-05 and never acknowledged sits in a backup.
    const legacy = await prisma.fcrRequest.create({
      data: {
        requestedBy: u.req.id, requestedByName: u.req.username, requestRemarks: REMARKS, status: 'PENDING', requestedAt: minutesAgo(60),
        items: { create: [{ itemType: 'AHU', ahuId: ahuL, coveredFilterIds: [] }] },
      },
      include: { items: true },
    });
    requestIds.push(legacy.id);
    expect(await tasksOf(legacy.id)).toHaveLength(0);
    await expect(assertFcrStartAllowed(l1, 'FCR')).rejects.toMatchObject({ code: 'FCR_TASK_REQUIRED' });
    expect(await listed(legacy.id)).toMatchObject({ status: 'PENDING', openedAt: null, cleaningStarted: false });
    // An FCR cleaning after the request but before it is opened does not count.
    await fx.cycle(l1, u.op.id, { status: 'COMPLETED', reason: 'FCR', startedAt: minutesAgo(31), completedAt: minutesAgo(30) });

    cfg.set('action-reauth', { APPROVE_FCR: [APR] });
    const unsigned = await decide('apr', [legacy.id], 'APPROVE', 'clean both');
    expect([unsigned.statusCode, unsigned.json().error]).toEqual([401, 'REAUTH_REQUIRED']);
    const ok = await decide('apr', [legacy.id], 'APPROVE', 'clean both', fx.password);
    expect(ok.statusCode, ok.body).toBe(200);
    const row = await reqRow(legacy.id);
    expect(row).toMatchObject({ status: 'APPROVED', decidedByName: u.apr.username, decisionRemarks: 'clean both' });
    expect([...(row.items[0].coveredFilterIds as string[])].sort()).toEqual([l1, l2].sort());
    expect((await prisma.auditTrail.findFirst({ where: { action: 'FCR_ACKNOWLEDGED', targetId: legacy.id } }))?.reason).toBe('clean both');
    const note = await prisma.notification.findFirst({ where: { type: 'FCR_APPROVED', forUserId: u.req.username, title: { startsWith: legacy.requestNumber } } });
    expect(note?.message).toContain(`${u.apr.username} acknowledged your filter cleaning request`);
    expect(note?.message).toContain('The cleaning tasks are in My Tasks');

    const [task] = await tasksOf(legacy.id);
    expect(task).toMatchObject({ status: 'open', progress: { done: 0, total: 2 }, acknowledgedByName: u.apr.username, approvedByName: u.apr.username });
    expect(task.openedAt).toBe(row.decidedAt!.toISOString());
    const again = await decide('apr', [legacy.id], 'ACKNOWLEDGE', 'twice', fx.password);
    expect([again.statusCode, again.json().error]).toEqual([409, 'INVALID_STATUS']);
  });
});

// Decision 2026-12-01: covered filters follow the operator's "Qty follows the AHU"
// rule (assets/filter-slots.ts): a replacement inherits the place, a retirement
// without one drops it, and an item with no place left completes.
describe('places follow the AHU after the request opened', () => {
  const saCtx = (): RequestContext => ({ userId: u.sa.username, userSub: u.sa.id, userRole: 'SUPER_ADMIN', ipAddress: '127.0.0.1', sessionId: 'fcr-test' });
  const actor = () => ({ userId: u.op.username, userRole: OP });
  const taskOf = async (itemId: string) => (await call('GET', '/tasks', 'op')).json().tasks.find((t: any) => t.id === itemId);
  const blockOf = async () => (await prisma.assetInstance.findUniqueOrThrow({ where: { id: ahu1 } })).parentId;
  const approvedAhuItem = async (ahuId: string) => {
    const res = await request('sa', [{ type: 'AHU', ahuId }]); // open at once, like every request
    expect(res.statusCode, res.body).toBe(201);
    return prisma.fcrItem.findFirstOrThrow({ where: { requestId: res.json().id } });
  };
  const fcrClean = async (filterId: string) => {
    const link = await findOpenFcrItemForFilter(filterId);
    expect(link, `open item for ${filterId}`).not.toBeNull();
    const id = await fx.cycle(filterId, u.op.id, { status: 'COMPLETED', reason: 'FCR', startedAt: minutesAgo(1), completedAt: new Date() });
    await prisma.cleaningCycle.update({ where: { id }, data: { fcrItemId: link!.itemId } });
    await recordFcrCycleCompleted(prisma, { fcrItemId: link!.itemId, cycleId: id, filterId, completedAt: new Date(), actor: actor() });
  };

  it("a replaced filter's place passes to the new filter: its FCR cleaning completes the item", async () => {
    const ahu = await fx.instance('AHU', 'A4', { parentId: await blockOf() });
    const g1 = await fx.filter('G1', ahu);
    const g2 = await fx.filter('G2', ahu);
    const item = await approvedAhuItem(ahu);
    const { newFilterId } = await filterOps.replace(saCtx(), g1, 'media torn');
    madeByReplace.push(newFilterId);

    const task = await taskOf(item.id);
    expect(task.progress).toEqual({ done: 0, total: 2 });
    const shown = task.filters.find((f: any) => f.filterId === newFilterId);
    expect(shown).toMatchObject({ done: false, retired: false, replacedFromId: g1, replacedFromName: `${fx.tag}-G1` });
    // The new filter holds the place; the old one no longer does.
    expect(await findOpenFcrItemForFilter(g1)).toBeNull();
    expect(await findOpenFcrItemForFilter(newFilterId)).toMatchObject({ itemId: item.id });

    await fcrClean(newFilterId);
    expect((await taskOf(item.id)).progress).toEqual({ done: 1, total: 2 });
    await fcrClean(g2);
    const after = await prisma.fcrItem.findUniqueOrThrow({ where: { id: item.id }, include: { request: true } });
    expect(after.completedAt).toBeInstanceOf(Date);
    expect(after.request.status).toBe('COMPLETED');
  });

  it("a retired filter's place drops out: the total is one lower, and the rest completes the item", async () => {
    const ahu = await fx.instance('AHU', 'A5', { parentId: await blockOf() });
    const h1 = await fx.filter('H1', ahu);
    const h2 = await fx.filter('H2', ahu);
    const h3 = await fx.filter('H3', ahu);
    const item = await approvedAhuItem(ahu);
    expect((await taskOf(item.id)).progress).toEqual({ done: 0, total: 3 });
    await filterOps.retire(saCtx(), h3, 'cracked frame');

    const task = await taskOf(item.id);
    expect(task.progress).toEqual({ done: 0, total: 2 });
    expect(task.filters.find((f: any) => f.filterId === h3)).toMatchObject({ retired: true, done: false });
    await fcrClean(h1);
    await fcrClean(h2);
    const after = await prisma.fcrItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(after.completedAt).toBeInstanceOf(Date);
    const audit = await prisma.auditTrail.findFirst({ where: { action: 'FCR_TASK_COMPLETED', targetId: item.id } });
    expect(audit?.reason).toContain('1 retired or deleted, not required');
    expect(audit?.afterValue).toMatchObject({ notRequiredFilterIds: [h3], completedByRetirement: false });
  });

  it('a move: a FILTER task follows its filter; an AHU task loses the place of a filter moved out', async () => {
    const blk = await blockOf();
    const from = await fx.instance('AHU', 'A7', { parentId: blk });
    const to = await fx.instance('AHU', 'A8', { parentId: blk });
    const m1 = await fx.filter('M1', from);
    const m2 = await fx.filter('M2', from);
    const filterTask = await request('sa', [{ type: 'FILTER', filterId: m1 }]);
    const ahuTask = await request('sa', [{ type: 'AHU', ahuId: from }]);
    const fItem = await prisma.fcrItem.findFirstOrThrow({ where: { requestId: filterTask.json().id } });
    const aItem = await prisma.fcrItem.findFirstOrThrow({ where: { requestId: ahuTask.json().id } });
    expect(fItem.ahuId).toBe(from); // a FILTER item records its AHU
    await prisma.assetInstance.update({ where: { id: m1 }, data: { parentId: to } });

    expect((await taskOf(fItem.id)).progress).toEqual({ done: 0, total: 1 }); // still required, under its new AHU
    expect((await taskOf(aItem.id)).progress).toEqual({ done: 0, total: 1 }); // m1 left A7
    // The first open item holding m1 (its FILTER task) takes the cleaning.
    expect(await findOpenFcrItemForFilter(m1)).toMatchObject({ itemId: fItem.id });
    await fcrClean(m1);
    expect((await prisma.fcrItem.findUniqueOrThrow({ where: { id: fItem.id } })).completedAt).toBeInstanceOf(Date);
    await fcrClean(m2);
    expect((await prisma.fcrItem.findUniqueOrThrow({ where: { id: aItem.id } })).completedAt).toBeInstanceOf(Date);
  });

  it('a FILTER task whose filter was moved, then retired, completes on the reconcile of its new AHU', async () => {
    const blk = await blockOf();
    const from = await fx.instance('AHU', 'A9', { parentId: blk });
    const to = await fx.instance('AHU', 'A10', { parentId: blk });
    const n1 = await fx.filter('N1', from);
    const res = await request('sa', [{ type: 'FILTER', filterId: n1 }]);
    const item = await prisma.fcrItem.findFirstOrThrow({ where: { requestId: res.json().id } });
    await prisma.assetInstance.update({ where: { id: n1 }, data: { parentId: to } });
    await filterOps.retire(saCtx(), n1, 'cracked frame');
    await reconcileFcrForAhus([to], actor()); // what the retire path passes: the filter's AHU before retiring
    const after = await prisma.fcrItem.findUniqueOrThrow({ where: { id: item.id }, include: { request: true } });
    expect(after.completedAt).toBeInstanceOf(Date);
    expect(after.request.status).toBe('COMPLETED');
  });

  it('an item whose filters were ALL retired completes, audited as completed by retirement', async () => {
    const ahu = await fx.instance('AHU', 'A6', { parentId: await blockOf() });
    const k1 = await fx.filter('K1', ahu);
    const item = await approvedAhuItem(ahu);
    await filterOps.retire(saCtx(), k1, 'cracked frame');
    // Shown done at once (the rule), and stamped by the reconcile the retire path
    // calls (called here too: idempotent, the item completes once).
    expect(await taskOf(item.id)).toMatchObject({ status: 'done', progress: { done: 0, total: 0 } });
    await reconcileFcrForAhus([ahu], actor());
    await reconcileFcrForAhus([ahu], actor());
    const after = await prisma.fcrItem.findUniqueOrThrow({ where: { id: item.id }, include: { request: true } });
    expect(after.completedAt).toBeInstanceOf(Date);
    expect(after.request.status).toBe('COMPLETED');
    const audits = await prisma.auditTrail.findMany({ where: { action: 'FCR_TASK_COMPLETED', targetId: item.id } });
    expect(audits).toHaveLength(1);
    expect(audits[0].reason).toContain('completed by retirement');
    expect(audits[0].afterValue).toMatchObject({ completedByRetirement: true, requestCompleted: true });
  });
});

describe('reads', () => {
  it('GET /tasks needs FILTER_OPERATE (or Super Admin); GET /requests lists with progress and a status filter', async () => {
    expect((await call('GET', '/tasks', 'req')).statusCode).toBe(403);
    expect((await call('GET', '/tasks', 'sa')).statusCode).toBe(200);
    const all = (await call('GET', `/requests?limit=500`, 'req')).json();
    const mine = all.items.filter((r: any) => requestIds.includes(r.id));
    expect(mine.length).toBe(requestIds.length);
    const completed = (await call('GET', '/requests?status=COMPLETED&limit=500', 'apr')).json().items.filter((r: any) => requestIds.includes(r.id));
    expect(completed.length).toBeGreaterThanOrEqual(2);
    for (const r of completed) expect(r.progress.done).toBe(r.progress.total);
    expect((await call('GET', '/requests', 'op')).statusCode).toBe(403);
  });

  it('GET /scope lists active AHUs with their running state and counted filters flagged when an FCR is open', async () => {
    const s = (await call('GET', '/scope', 'req')).json();
    const a1 = s.ahus.find((a: any) => a.id === ahu1);
    expect(a1).toMatchObject({ name: `${fx.tag}-A1` });
    expect(['ON', 'OFF']).toContain(a1.runningState);
    const f = (id: string) => s.filters.find((x: any) => x.id === id);
    expect(f(f11)).toMatchObject({ ahuId: ahu1 });
    // The first request's AHU-3 item is open and not cleaned: it holds f31.
    expect(f(f31)?.openFcr).toBe(true);
    expect(s.ahus.find((a: any) => a.id === ahu3)).toMatchObject({ openFcr: true });
    // f11's items (the first request's filter item, the AHU-1 item) are both done.
    expect(f(f11)?.openFcr).toBe(false);
    expect(a1.openFcr).toBe(false);
    expect(s.ahus.some((a: any) => a.id === ahuEmpty)).toBe(true); // active AHU, no counted filters
    expect(s.filters.filter((x: any) => x.ahuId === ahuEmpty)).toEqual([]);
    expect((await call('GET', '/scope', 'op')).statusCode).toBe(403);
  });
});
