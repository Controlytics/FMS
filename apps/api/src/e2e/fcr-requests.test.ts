/**
 * FCR — Filter Cleaning Request (operator 2026-12-01, tasks/AHU-ONOFF-AND-FCR-PLAN.md § B),
 * through the real routes (/api/fcr) plus the two hooks filter-operations calls.
 *
 *  - who may request / decide: the permission opens the route, the `fcr-approval`
 *    config names the roles (empty = Super Admin only); every refusal runs before
 *    the signature, so it writes no REAUTH_* row;
 *  - acknowledge, not approve (2026-12-03): the requester may acknowledge or reject
 *    their own request; a Super Admin's own request is acknowledged at once and
 *    recorded (superAdminExemptGates ['FCR_ACKNOWLEDGEMENT']); the stored status
 *    of an acknowledged request is APPROVED;
 *  - acknowledge freezes what an AHU item covers (its counted filters then);
 *    reject adds no task;
 *  - the FCR reason needs an open item (400 FCR_TASK_REQUIRED; offline replay exempt);
 *  - a FILTER item, then an AHU item, completes by FCR cleanings after the
 *    approval; the request becomes COMPLETED (audit FCR_TASK_COMPLETED);
 *  - in-app notifications: approver roles on a request, the requester on a decision.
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
let ahu1 = '', ahuEmpty = '', ahu3 = '';
let f11 = '', f12 = '', f31 = '';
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
const decide = (k: string, requestIds: string[], action: 'ACKNOWLEDGE' | 'APPROVE' | 'REJECT', remarks = 'checked on the floor') =>
  call('POST', '/requests/decide', k, { requestIds, action, remarks });
const reqRow = (id: string) => prisma.fcrRequest.findUniqueOrThrow({ where: { id }, include: { items: true } });
const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);

beforeAll(async () => {
  app = await buildApp([{ plugin: fcrRoutes, prefix: '/api/fcr' }]);
  REQ = await fx.role('REQ', ['FCR_VIEW', 'FCR_REQUEST']);
  APR = await fx.role('APR', ['FCR_VIEW', 'FCR_APPROVE']);
  OTH = await fx.role('OTH', ['FCR_VIEW', 'FCR_REQUEST', 'FCR_APPROVE']); // permissions, but no configured role
  OP = await fx.role('OP', ['FILTER_OPERATE']);
  BOTH = await fx.role('BOTH', ['FCR_VIEW', 'FCR_REQUEST', 'FCR_APPROVE']); // may request AND approve
  cfg = installConfigOverrides({ 'fcr-approval': { requestRoles: [REQ], approveRoles: [APR] }, 'action-reauth': {} });
  for (const [k, role] of [['sa', 'SUPER_ADMIN'], ['req', REQ], ['apr', APR], ['oth', OTH], ['op', OP], ['both', BOTH]] as const) {
    u[k] = await fx.user(k, role);
    tok[k] = await fx.login(app, u[k].username);
  }
  const block = await fx.instance('BLOCK', 'BLK');
  ahu1 = await fx.instance('AHU', 'A1', { parentId: block });
  ahuEmpty = await fx.instance('AHU', 'A2', { parentId: block });
  ahu3 = await fx.instance('AHU', 'A3', { parentId: block });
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

  it('a request is PENDING with a number, audited with the typed reason, and the approver role is notified; the same target twice is refused', async () => {
    const res = await request('req', [{ type: 'FILTER', filterId: f11 }, { type: 'FILTER', filterId: f11 }, { type: 'AHU', ahuId: ahu3 }], `  ${REMARKS}  `);
    expect(res.statusCode, res.body).toBe(201);
    const body = res.json();
    expect(body).toMatchObject({ status: 'PENDING', requestedByName: u.req.username, requestRemarks: REMARKS, approvedAtOnce: false });
    expect(body.requestNumber).toMatch(/^FCR-\d{6}$/);
    expect(body.items).toHaveLength(2); // the duplicate collapsed
    expect(body.items.every((i: any) => Array.isArray(i.coveredFilterIds) && i.coveredFilterIds.length === 0)).toBe(true); // frozen only at approval
    const audit = await prisma.auditTrail.findFirst({ where: { action: 'FCR_REQUESTED', targetId: body.id } });
    expect(audit).toMatchObject({ userId: u.req.username, reason: REMARKS });
    expect(audit?.afterValue).toMatchObject({ name: body.requestNumber }); // {targetName} of the audit template
    const note = await prisma.notification.findFirst({ where: { type: 'FCR_REQUESTED', forRole: APR } });
    expect(note?.title).toBe(`${body.requestNumber}: filter cleaning request needs acknowledgement`);
    expect(note?.message).toContain(`${u.req.username} requested cleaning of`);

    const again = await request('req', [{ type: 'AHU', ahuId: ahu3 }]);
    expect([again.statusCode, again.json().error]).toEqual([409, 'FCR_ALREADY_OPEN']);
    expect(again.json().message).toContain(body.requestNumber);
    // Each clash is named for the page's refusal toast.
    expect(again.json().details.open).toEqual([{ type: 'AHU', filterId: null, ahuId: ahu3, name: `${fx.tag}-A3`, requestNumber: body.requestNumber }]);
  });
});

describe('deciding', () => {
  it('the requester may acknowledge their own request (2026-12-03), signed, with no message to themselves', async () => {
    cfg.set('fcr-approval', { requestRoles: [REQ, BOTH], approveRoles: [APR, BOTH] });
    cfg.set('action-reauth', { APPROVE_FCR: [BOTH] });
    try {
      const blk = await fx.instance('BLOCK', 'OWNBLK');
      const f41 = await fx.filter('OWNF1', await fx.instance('AHU', 'OWNA1', { parentId: blk }));
      const res = await request('both', [{ type: 'FILTER', filterId: f41 }]);
      expect(res.statusCode, res.body).toBe(201);
      const id = res.json().id;
      const unsigned = await decide('both', [id], 'ACKNOWLEDGE');
      expect([unsigned.statusCode, unsigned.json().error]).toEqual([401, 'REAUTH_REQUIRED']);
      const own = await call('POST', '/requests/decide', 'both', { requestIds: [id], action: 'ACKNOWLEDGE', remarks: 'my own, acknowledged' }, fx.password);
      expect(own.statusCode, own.body).toBe(200);
      expect(own.json()).toMatchObject({ processed: 1, results: [{ id, status: 'APPROVED' }] });
      expect(await reqRow(id)).toMatchObject({ status: 'APPROVED', decidedByName: u.both.username, decisionRemarks: 'my own, acknowledged' });
      const audit = await prisma.auditTrail.findFirst({ where: { action: 'FCR_ACKNOWLEDGED', targetId: id } });
      expect(audit?.reason).toBe('my own, acknowledged');
      expect(audit?.afterValue).toMatchObject({ status: 'APPROVED', ownRequest: true });
      expect(await prisma.auditTrail.count({ where: { action: 'FCR_APPROVED', targetId: id } })).toBe(0);
      expect(await prisma.notification.count({ where: { type: 'FCR_APPROVED', forUserId: u.both.username, createdAt: { gte: minutesAgo(5) } } })).toBe(0);
      expect((await call('GET', '/tasks', 'op')).json().tasks.some((t: any) => t.requestId === id)).toBe(true);
    } finally {
      cfg.set('fcr-approval', { requestRoles: [REQ], approveRoles: [APR] });
      cfg.set('action-reauth', {});
    }
  });

  it('only the configured acknowledge role; only PENDING; reject adds no task; an unknown action is refused', async () => {
    cfg.set('fcr-approval', { requestRoles: [REQ, BOTH], approveRoles: [APR, BOTH] });
    const res = await request('both', [{ type: 'FILTER', filterId: f12 }]);
    expect(res.statusCode, res.body).toBe(201);
    const id = res.json().id;
    cfg.set('fcr-approval', { requestRoles: [REQ], approveRoles: [APR] });
    const bad = await call('POST', '/requests/decide', 'apr', { requestIds: [id], action: 'MAYBE', remarks: 'checked on the floor' });
    expect(bad.statusCode).toBe(400);
    const notConfigured = await decide('oth', [id], 'ACKNOWLEDGE');
    expect([notConfigured.statusCode, notConfigured.json().error]).toEqual([403, 'FORBIDDEN_ROLE']);
    const noRemarks = await decide('apr', [id], 'REJECT', ' x ');
    expect([noRemarks.statusCode, noRemarks.json().error]).toEqual([400, 'REMARKS_REQUIRED']);

    const rejected = await decide('apr', [id], 'REJECT', 'not needed this week');
    expect(rejected.statusCode, rejected.body).toBe(200);
    expect(rejected.json()).toMatchObject({ processed: 1, results: [{ id, status: 'REJECTED' }] });
    expect(await reqRow(id)).toMatchObject({ status: 'REJECTED', decidedByName: u.apr.username, decisionRemarks: 'not needed this week' });
    expect((await prisma.auditTrail.findFirst({ where: { action: 'FCR_REJECTED', targetId: id } }))?.reason).toBe('not needed this week');
    const note = await prisma.notification.findFirst({ where: { type: 'FCR_REJECTED', forUserId: u.both.username } });
    expect(note?.message).toContain('Nothing was added to My Tasks');
    // Nothing in My Tasks for it.
    expect((await call('GET', '/tasks', 'op')).json().tasks.some((t: any) => t.requestId === id)).toBe(false);
    const twice = await decide('apr', [id], 'ACKNOWLEDGE');
    expect([twice.statusCode, twice.json().error]).toEqual([409, 'INVALID_STATUS']);
    expect(twice.json().message).toContain('(rejected)');
  });

  it('acknowledge freezes what each item covers, audits, notifies the requester, and the task appears in My Tasks', async () => {
    const res = await request('req', [{ type: 'AHU', ahuId: ahu1 }]);
    const id = res.json().id;
    cfg.set('action-reauth', { APPROVE_FCR: [APR] });
    // APPROVE: what a tablet built before 2026-12-03 sends; the same decision, the same signature row.
    const unsigned = await decide('apr', [id], 'APPROVE');
    expect([unsigned.statusCode, unsigned.json().error]).toEqual([401, 'REAUTH_REQUIRED']);
    const ok = await call('POST', '/requests/decide', 'apr', { requestIds: [id], action: 'APPROVE', remarks: 'clean both' }, fx.password);
    expect(ok.statusCode, ok.body).toBe(200);
    const row = await reqRow(id);
    expect(row).toMatchObject({ status: 'APPROVED', decidedByName: u.apr.username, decisionRemarks: 'clean both' });
    expect([...(row.items[0].coveredFilterIds as string[])].sort()).toEqual([f11, f12].sort());
    expect((await prisma.auditTrail.findFirst({ where: { action: 'FCR_ACKNOWLEDGED', targetId: id } }))?.reason).toBe('clean both');
    const note = await prisma.notification.findFirst({ where: { type: 'FCR_APPROVED', forUserId: u.req.username } });
    expect(note?.title).toContain('filter cleaning request acknowledged');
    expect(note?.message).toContain(`${u.apr.username} acknowledged your filter cleaning request`);
    expect(note?.message).toContain('The cleaning tasks are in My Tasks');

    const tasks = (await call('GET', '/tasks', 'op')).json().tasks.filter((t: any) => t.requestId === id);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ itemType: 'AHU', ahuId: ahu1, ahuName: `${fx.tag}-A1`, status: 'open', progress: { done: 0, total: 2 }, acknowledgedByName: u.apr.username, approvedByName: u.apr.username });
    // A filter added after the approval is not part of the task.
    const late = await fx.filter('F13', ahu1);
    expect((await reqRow(id)).items[0].coveredFilterIds).not.toContain(late);
  });

  it("a Super Admin's own request is acknowledged at once and recorded; no one is asked", async () => {
    const before = await prisma.notification.count({ where: { type: 'FCR_REQUESTED' } });
    const res = await request('sa', [{ type: 'FILTER', filterId: f31 }]);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json()).toMatchObject({ status: 'APPROVED', acknowledgedAtOnce: true, approvedAtOnce: true, superAdminExempt: true, decidedByName: u.sa.username });
    expect(res.json().items[0].coveredFilterIds).toEqual([f31]);
    const requested = await prisma.auditTrail.findFirst({ where: { action: 'FCR_REQUESTED', targetId: res.json().id } });
    expect(requested?.afterValue).toMatchObject({ superAdminExemptGates: ['FCR_ACKNOWLEDGEMENT'] });
    expect(await prisma.auditTrail.count({ where: { action: 'FCR_ACKNOWLEDGED', targetId: res.json().id } })).toBe(1);
    expect(await prisma.notification.count({ where: { type: 'FCR_REQUESTED' } })).toBe(before);
  });
});

describe('cleaning with the FCR reason', () => {
  it('needs an open approved item covering the filter (400 FCR_TASK_REQUIRED); offline replay is exempt; other reasons are untouched', async () => {
    const lone = await fx.filter('F14', ahu1); // on no FCR item
    expect(await assertFcrStartAllowed(lone, 'PM')).toBeNull();
    await expect(assertFcrStartAllowed(lone, 'FCR')).rejects.toMatchObject({ statusCode: 400, code: 'FCR_TASK_REQUIRED' });
    expect(await assertFcrStartAllowed(lone, 'FCR', { isReplay: true })).toEqual({ fcrItemId: null, replayExempt: true });
    // f31 is on the Super Admin's approved request.
    const item = await prisma.fcrItem.findFirstOrThrow({ where: { filterId: f31, completedAt: null }, include: { request: true } });
    expect(await assertFcrStartAllowed(f31, 'FCR')).toEqual({ fcrItemId: item.id });
    // The hook CLEANING calls (it raises the refusal itself).
    expect(await findOpenFcrItemForFilter(lone)).toBeNull();
    expect(await findOpenFcrItemForFilter(f31)).toEqual({ itemId: item.id, requestId: item.requestId, requestNumber: item.request.requestNumber });
  });

  it('a FILTER item completes on its FCR cleaning; the request becomes COMPLETED; the reason is then refused again', async () => {
    const item = await prisma.fcrItem.findFirstOrThrow({ where: { filterId: f31, completedAt: null } });
    // A cleaning with another reason, or one completed before the approval, does not count.
    await fx.cycle(f31, u.op.id, { status: 'COMPLETED', reason: 'PM', startedAt: minutesAgo(5), completedAt: minutesAgo(4) });
    const cycleId = await fx.cycle(f31, u.op.id, { status: 'COMPLETED', reason: 'FCR', startedAt: minutesAgo(1), completedAt: new Date() });
    await prisma.cleaningCycle.update({ where: { id: cycleId }, data: { fcrItemId: item.id } });
    const cycle = await prisma.cleaningCycle.findUniqueOrThrow({ where: { id: cycleId } });
    const args = { fcrItemId: item.id, cycleId, filterId: f31, completedAt: cycle.completedAt!, actor: { userId: u.op.username, userRole: OP } };
    await recordFcrCycleCompleted(prisma, args);
    // Idempotent: a second report of the same completion writes nothing and does not throw.
    await recordFcrCycleCompleted(prisma, args);
    expect(await prisma.auditTrail.count({ where: { action: 'FCR_TASK_COMPLETED', targetId: item.id } })).toBe(1);
    const done = await prisma.fcrItem.findUniqueOrThrow({ where: { id: item.id }, include: { request: true } });
    expect(done.completedAt).toBeInstanceOf(Date);
    expect(done.request).toMatchObject({ status: 'COMPLETED' });
    const audit = await prisma.auditTrail.findFirst({ where: { action: 'FCR_TASK_COMPLETED', targetId: item.id } });
    expect(audit).toMatchObject({ userId: u.op.username });
    expect(audit?.afterValue).toMatchObject({ requestCompleted: true, completedByCycleId: cycleId });
    await expect(assertFcrStartAllowed(f31, 'FCR')).rejects.toMatchObject({ code: 'FCR_TASK_REQUIRED' });
  });

  it('an AHU item shows per-filter progress and completes only when every covered filter is cleaned', async () => {
    const item = await prisma.fcrItem.findFirstOrThrow({ where: { itemType: 'AHU', ahuId: ahu1, completedAt: null, request: { status: 'APPROVED' } } });
    const clean = async (filterId: string) => {
      const link = await assertFcrStartAllowed(filterId, 'FCR');
      expect(link).toEqual({ fcrItemId: item.id });
      const id = await fx.cycle(filterId, u.op.id, { status: 'COMPLETED', reason: 'FCR', startedAt: minutesAgo(1), completedAt: new Date() });
      await prisma.cleaningCycle.update({ where: { id }, data: { fcrItemId: item.id } });
      await recordFcrCycleCompleted(prisma, { fcrItemId: item.id, cycleId: id, filterId, completedAt: new Date(), actor: { userId: u.op.username, userRole: OP } });
    };
    await clean(f11);
    let task = (await call('GET', '/tasks', 'op')).json().tasks.find((t: any) => t.id === item.id);
    expect(task).toMatchObject({ status: 'open', progress: { done: 1, total: 2 } });
    expect(task.filters.map((f: any) => [f.filterId, f.done])).toEqual(expect.arrayContaining([[f11, true], [f12, false]]));
    expect((await prisma.fcrItem.findUniqueOrThrow({ where: { id: item.id } })).completedAt).toBeNull();

    await clean(f12);
    task = (await call('GET', '/tasks', 'op')).json().tasks.find((t: any) => t.id === item.id);
    expect(task).toMatchObject({ status: 'done', progress: { done: 2, total: 2 } });
    expect((await reqRow(item.requestId)).status).toBe('COMPLETED');
  });
});

// Decision 2026-12-01: covered filters follow the operator's "Qty follows the AHU"
// rule (assets/filter-slots.ts): a replacement inherits the place, a retirement
// without one drops it, and an item with no place left completes.
describe('places follow the AHU after approval', () => {
  const saCtx = (): RequestContext => ({ userId: u.sa.username, userSub: u.sa.id, userRole: 'SUPER_ADMIN', ipAddress: '127.0.0.1', sessionId: 'fcr-test' });
  const actor = () => ({ userId: u.op.username, userRole: OP });
  const taskOf = async (itemId: string) => (await call('GET', '/tasks', 'op')).json().tasks.find((t: any) => t.id === itemId);
  const blockOf = async () => (await prisma.assetInstance.findUniqueOrThrow({ where: { id: ahu1 } })).parentId;
  const approvedAhuItem = async (ahuId: string) => {
    const res = await request('sa', [{ type: 'AHU', ahuId }]); // a Super Admin's own: approved at once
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
    expect(a1).toMatchObject({ name: `${fx.tag}-A1`, openFcr: false });
    expect(['ON', 'OFF']).toContain(a1.runningState);
    const f = (id: string) => s.filters.find((x: any) => x.id === id);
    expect(f(f11)).toMatchObject({ ahuId: ahu1 });
    // f31's own request is COMPLETED, but AHU-3 has a PENDING AHU item, which holds every counted filter of the AHU.
    expect(f(f31)?.openFcr).toBe(true);
    expect(f(f11)?.openFcr).toBe(true); // a PENDING filter item
    expect(s.ahus.find((a: any) => a.id === ahu3)).toMatchObject({ openFcr: true });
    expect(s.ahus.some((a: any) => a.id === ahuEmpty)).toBe(true); // active AHU, no counted filters
    expect(s.filters.filter((x: any) => x.ahuId === ahuEmpty)).toEqual([]);
    expect((await call('GET', '/scope', 'op')).statusCode).toBe(403);
  });
});
