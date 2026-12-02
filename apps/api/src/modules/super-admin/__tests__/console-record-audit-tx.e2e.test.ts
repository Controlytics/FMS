/**
 * Super Admin console record edits: the change and its MANUAL_RECORD_* audit row
 * are ONE transaction (2026-12-02, lead decision on misc §4.2).
 *
 * PUT/POST /data/notifications, PUT /data/deviations, PUT
 * /data/quality-notifications, and PUT/POST /data/admin-requests,
 * /data/block-change-requests and /data/pm-entries wrote the change first and the
 * audit row after the commit, on its own: a failed audit write left an edit (or a new record) with no
 * record of who made it, when or why (§11.10(e)). Here the audit write is made to
 * fail (only MANUAL_RECORD_*; everything else is real) and nothing may change; a
 * control per route shows the same call succeeding with its audit row.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';

const auditFail = vi.hoisted(() => ({ action: null as string | null }));
vi.mock('../../../lib/audit.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/audit.js')>();
  return {
    ...actual,
    auditLog: async (...args: Parameters<typeof actual.auditLog>) => {
      if (auditFail.action && args[0].action === auditFail.action) throw new Error(`simulated: audit write failed (${args[0].action})`);
      return actual.auditLog(...args);
    },
  };
});

import { buildApp } from '../../../e2e/test-helper.js';
import { prisma } from '../../../lib/prisma.js';
import { dateRangeGuard } from '../../../lib/date-range-guard.js';
import superAdminRoutes from '../routes.js';
import { runSuffix, createUser, login, deleteUsers, cleanupAll } from '../../../e2e/support/owned-fixtures.js';
import { FoFixture } from '../../filter-operations/__tests__/support/fo-fixtures.js';

const SUF = runSuffix();
const SA = `crat_sa_${SUF}`.toLowerCase();
const PW = 'CratSa@2026xY';
const REASON = 'Console record correction';
let app: FastifyInstance;
let token = '';
const userIds: string[] = [];
const notificationIds: string[] = [];
const deviationIds: string[] = [];
const qnnIds: string[] = [];
const adminRequestIds: string[] = [];
const fx = new FoFixture('CRAT');
const TAG = `CRAT-${SUF}`;

const send = (method: 'POST' | 'PUT', url: string, payload: Record<string, unknown>) =>
  app.inject({ method, url: `/api/super-admin${url}`, headers: { authorization: `Bearer ${token}`, 'x-reauth-password': PW }, payload: { _changeReason: REASON, ...payload } });
const audits = (action: string, targetId: string) => prisma.auditTrail.count({ where: { action, targetId } });

beforeAll(async () => {
  app = await buildApp([
    { prefix: '/api/super-admin', plugin: async (a) => { a.addHook('preHandler', dateRangeGuard); await a.register(superAdminRoutes); } },
  ]);
  userIds.push(await createUser(SA, 'SUPER_ADMIN', PW));
  token = await login(app, SA, PW);
});

afterEach(() => { auditFail.action = null; });

afterAll(async () => {
  await cleanupAll([
    ['notifications', () => prisma.notification.deleteMany({ where: { OR: [{ id: { in: notificationIds } }, { title: { startsWith: TAG } }] } })],
    ['deviations', () => prisma.deviation.deleteMany({ where: { id: { in: deviationIds } } })],
    ['qnns', () => prisma.qualityNotification.deleteMany({ where: { id: { in: qnnIds } } })],
    ['admin requests', () => prisma.adminRequest.deleteMany({ where: { OR: [{ id: { in: adminRequestIds } }, { requesterName: { startsWith: TAG } }] } })],
    ['fixture', () => fx.cleanup()],
    ['users', () => deleteUsers(userIds)],
    ['app', () => app?.close()],
  ]);
});

describe('PUT /data/notifications/:id', () => {
  it('an audit failure leaves the notification unchanged; the control commits with its row', async () => {
    const n = await prisma.notification.create({ data: { type: 'USER_CREATED', title: `${TAG} original`, message: 'Fixture', createdBy: 'crat' } });
    notificationIds.push(n.id);
    auditFail.action = 'MANUAL_RECORD_UPDATED';
    const res = await send('PUT', `/data/notifications/${n.id}`, { title: `${TAG} edited` });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect((await prisma.notification.findUnique({ where: { id: n.id } }))!.title).toBe(`${TAG} original`);
    expect(await audits('MANUAL_RECORD_UPDATED', n.id)).toBe(0);

    auditFail.action = null;
    expect((await send('PUT', `/data/notifications/${n.id}`, { title: `${TAG} edited` })).statusCode).toBe(200);
    expect((await prisma.notification.findUnique({ where: { id: n.id } }))!.title).toBe(`${TAG} edited`);
    expect(await audits('MANUAL_RECORD_UPDATED', n.id)).toBe(1);
  });
});

describe('POST /data/notifications', () => {
  it('an audit failure creates nothing; the control creates with its row', async () => {
    auditFail.action = 'MANUAL_RECORD_CREATED';
    const res = await send('POST', '/data/notifications', { type: 'USER_CREATED', title: `${TAG} new-fail`, message: 'Manual record' });
    expect(res.statusCode).toBe(400);
    expect(await prisma.notification.count({ where: { title: `${TAG} new-fail` } })).toBe(0);

    auditFail.action = null;
    const ok = await send('POST', '/data/notifications', { type: 'USER_CREATED', title: `${TAG} new-ok`, message: 'Manual record' });
    expect(ok.statusCode, ok.body).toBe(200);
    notificationIds.push(ok.json().id);
    expect(await audits('MANUAL_RECORD_CREATED', ok.json().id)).toBe(1);
  });
});

describe('PUT /data/deviations/:id', () => {
  it('an audit failure leaves the deviation unchanged; the control commits with its row', async () => {
    const d = await prisma.deviation.create({
      data: { pmScheduleEntryId: randomUUID(), ahuId: randomUUID(), ahuName: `${TAG} AHU`, scheduledDate: new Date('2026-11-01'), windowEnd: new Date('2026-11-05'), overdueDaysAtOpen: 3 },
    });
    deviationIds.push(d.id);
    auditFail.action = 'MANUAL_RECORD_UPDATED';
    const res = await send('PUT', `/data/deviations/${d.id}`, { ahuName: `${TAG} AHU edited` });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect((await prisma.deviation.findUnique({ where: { id: d.id } }))!.ahuName).toBe(`${TAG} AHU`);
    expect(await audits('MANUAL_RECORD_UPDATED', d.id)).toBe(0);

    auditFail.action = null;
    expect((await send('PUT', `/data/deviations/${d.id}`, { ahuName: `${TAG} AHU edited` })).statusCode).toBe(200);
    expect((await prisma.deviation.findUnique({ where: { id: d.id } }))!.ahuName).toBe(`${TAG} AHU edited`);
    expect(await audits('MANUAL_RECORD_UPDATED', d.id)).toBe(1);
  });
});

describe('PUT /data/quality-notifications/:id', () => {
  it('an audit failure leaves the QNN unchanged; the control commits with its row', async () => {
    const q = await prisma.qualityNotification.create({ data: { qnn: `${TAG}-Q`.slice(0, 40), action: 'UPLOAD', message: 'original' } });
    qnnIds.push(q.id);
    auditFail.action = 'MANUAL_RECORD_UPDATED';
    const res = await send('PUT', `/data/quality-notifications/${q.id}`, { message: 'edited' });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect((await prisma.qualityNotification.findUnique({ where: { id: q.id } }))!.message).toBe('original');
    expect(await audits('MANUAL_RECORD_UPDATED', q.id)).toBe(0);

    auditFail.action = null;
    expect((await send('PUT', `/data/quality-notifications/${q.id}`, { message: 'edited' })).statusCode).toBe(200);
    expect((await prisma.qualityNotification.findUnique({ where: { id: q.id } }))!.message).toBe('edited');
    expect(await audits('MANUAL_RECORD_UPDATED', q.id)).toBe(1);
  });
});

describe('PUT / POST /data/admin-requests', () => {
  it('PUT: an audit failure leaves the request unchanged; the control commits with its row', async () => {
    const r = await prisma.adminRequest.create({ data: { requestType: 'UNLOCK', requesterName: `${TAG} requester` } });
    adminRequestIds.push(r.id);
    auditFail.action = 'MANUAL_RECORD_UPDATED';
    expect((await send('PUT', `/data/admin-requests/${r.id}`, { remarks: 'edited' })).statusCode).toBeGreaterThanOrEqual(400);
    expect((await prisma.adminRequest.findUnique({ where: { id: r.id } }))!.remarks ?? null).toBeNull();
    expect(await audits('MANUAL_RECORD_UPDATED', r.id)).toBe(0);
    auditFail.action = null;
    expect((await send('PUT', `/data/admin-requests/${r.id}`, { remarks: 'edited' })).statusCode).toBe(200);
    expect((await prisma.adminRequest.findUnique({ where: { id: r.id } }))!.remarks).toBe('edited');
    expect(await audits('MANUAL_RECORD_UPDATED', r.id)).toBe(1);
  });

  it('POST: an audit failure creates nothing; the control creates with its row', async () => {
    auditFail.action = 'MANUAL_RECORD_CREATED';
    expect((await send('POST', '/data/admin-requests', { requestType: 'UNLOCK', requesterName: `${TAG} fail` })).statusCode).toBe(400);
    expect(await prisma.adminRequest.count({ where: { requesterName: `${TAG} fail` } })).toBe(0);
    auditFail.action = null;
    const ok = await send('POST', '/data/admin-requests', { requestType: 'UNLOCK', requesterName: `${TAG} ok` });
    expect(ok.statusCode, ok.body).toBe(200);
    adminRequestIds.push(ok.json().id);
    expect(await audits('MANUAL_RECORD_CREATED', ok.json().id)).toBe(1);
  });
});

describe('PUT / POST /data/block-change-requests', () => {
  let filterId = ''; let fromBlock = ''; let toBlock = '';
  beforeAll(async () => {
    fromBlock = await fx.node('BLOCK', 'FROM');
    toBlock = await fx.node('BLOCK', 'TO');
    const ahu = await fx.node('AHU', 'AHU', fromBlock);
    filterId = await fx.filter('BCR', ahu, null);
  });

  it('PUT: an audit failure leaves the request unchanged; the control commits with its row', async () => {
    const saRow = await prisma.user.findFirst({ where: { username: SA } });
    const id = await fx.blockChange(filterId, fromBlock, toBlock, saRow!.id, 'PENDING');
    auditFail.action = 'MANUAL_RECORD_UPDATED';
    expect((await send('PUT', `/data/block-change-requests/${id}`, { reason: 'edited reason' })).statusCode).toBeGreaterThanOrEqual(400);
    expect((await prisma.blockChangeRequest.findUnique({ where: { id } }))!.reason ?? null).toBeNull();
    expect(await audits('MANUAL_RECORD_UPDATED', id)).toBe(0);
    auditFail.action = null;
    expect((await send('PUT', `/data/block-change-requests/${id}`, { reason: 'edited reason' })).statusCode).toBe(200);
    expect((await prisma.blockChangeRequest.findUnique({ where: { id } }))!.reason).toBe('edited reason');
    expect(await audits('MANUAL_RECORD_UPDATED', id)).toBe(1);
  });

  it('POST: an audit failure creates nothing; the control creates with its row', async () => {
    const body = { filterId, filterName: `${TAG} filter`, fromBlockId: fromBlock, fromBlockName: 'From', toBlockId: toBlock, toBlockName: 'To', status: 'PENDING' };
    auditFail.action = 'MANUAL_RECORD_CREATED';
    expect((await send('POST', '/data/block-change-requests', body)).statusCode).toBe(400);
    expect(await prisma.blockChangeRequest.count({ where: { filterName: `${TAG} filter` } })).toBe(0);
    auditFail.action = null;
    const ok = await send('POST', '/data/block-change-requests', body);
    expect(ok.statusCode, ok.body).toBe(200);
    fx.blockChangeIds.push(ok.json().id);
    expect(await audits('MANUAL_RECORD_CREATED', ok.json().id)).toBe(1);
  });
});

describe('PUT / POST /data/pm-entries', () => {
  let scheduleId = ''; let entryId = '';
  beforeAll(async () => {
    const ahu = await fx.node('AHU', 'PMAHU');
    ({ scheduleId, entryId } = await fx.overduePm(ahu, userIds[0])); // createdBy is a user uuid
  });

  it('PUT: an audit failure leaves the entry unchanged; the control commits with its row', async () => {
    auditFail.action = 'MANUAL_RECORD_UPDATED';
    expect((await send('PUT', `/data/pm-entries/${entryId}`, { notes: 'edited note' })).statusCode).toBeGreaterThanOrEqual(400);
    expect((await prisma.pmScheduleEntry.findUnique({ where: { id: entryId } }))!.notes ?? null).toBeNull();
    expect(await audits('MANUAL_RECORD_UPDATED', entryId)).toBe(0);
    auditFail.action = null;
    expect((await send('PUT', `/data/pm-entries/${entryId}`, { notes: 'edited note' })).statusCode).toBe(200);
    expect((await prisma.pmScheduleEntry.findUnique({ where: { id: entryId } }))!.notes).toBe('edited note');
    expect(await audits('MANUAL_RECORD_UPDATED', entryId)).toBe(1);
  });

  it('POST: an audit failure creates nothing; the control creates with its row', async () => {
    const base = (await prisma.pmScheduleEntry.findUnique({ where: { id: entryId } }))!.plannedDate;
    const planned = new Date(base.getTime() + 120 * 86_400_000);
    const body = { scheduleId, month: planned.getUTCMonth() + 1, plannedDate: planned.toISOString().slice(0, 10), toleranceDays: 0, notes: `${TAG} visit` };
    auditFail.action = 'MANUAL_RECORD_CREATED';
    expect((await send('POST', '/data/pm-entries', body)).statusCode).toBe(400);
    expect(await prisma.pmScheduleEntry.count({ where: { scheduleId, notes: `${TAG} visit` } })).toBe(0);
    auditFail.action = null;
    const ok = await send('POST', '/data/pm-entries', body);
    expect(ok.statusCode, ok.body).toBe(200);
    expect(await audits('MANUAL_RECORD_CREATED', ok.json().id)).toBe(1);
  });
});

describe('PUT /api-lock (Super Admin API switch)', () => {
  // The switch is GLOBAL state: these cases only ever write the value it already
  // holds, so no other suite is ever locked out. What is checked is whether the
  // write committed (the row's updatedBy / updatedAt, or the row's existence).
  const KEY = 'super-admin-api-access';
  let rowExisted = false;
  beforeAll(async () => { rowExisted = !!(await prisma.systemConfig.findUnique({ where: { configKey: KEY } })); });
  afterAll(async () => { if (!rowExisted) await prisma.systemConfig.deleteMany({ where: { configKey: KEY } }); });
  const flip = (enabled: boolean) => app.inject({
    method: 'PUT', url: '/api/super-admin/api-lock',
    headers: { authorization: `Bearer ${token}`, 'x-reauth-password': PW }, payload: { enabled },
  });
  const current = async () => {
    const row = await prisma.systemConfig.findUnique({ where: { configKey: KEY } });
    return { row, enabled: row ? (row.configValue as { enabled?: boolean }).enabled !== false : true };
  };

  it('an audit failure leaves the switch row as it was; the control commits with its row', async () => {
    const before = await current();
    auditFail.action = 'SUPER_ADMIN_API_ACCESS_CHANGED';
    const res = await flip(before.enabled);
    expect(res.statusCode).toBeGreaterThanOrEqual(500);
    const afterFail = await current();
    expect(afterFail.row?.updatedBy ?? null).toBe(before.row?.updatedBy ?? null);
    expect(afterFail.row?.updatedAt?.getTime() ?? null).toBe(before.row?.updatedAt?.getTime() ?? null);
    const auditsBefore = await prisma.auditTrail.count({ where: { action: 'SUPER_ADMIN_API_ACCESS_CHANGED', userId: SA } });
    expect(auditsBefore).toBe(0);

    auditFail.action = null;
    const ok = await flip(before.enabled);
    expect(ok.statusCode, ok.body).toBe(200);
    const saRow = await prisma.user.findFirst({ where: { username: SA } });
    expect((await current()).row?.updatedBy).toBe(saRow!.id);
    expect(await prisma.auditTrail.count({ where: { action: 'SUPER_ADMIN_API_ACCESS_CHANGED', userId: SA } })).toBe(1);
  });
});
