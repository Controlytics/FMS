/**
 * FCR (Filter Cleaning Request, 2026-12-01) on the filter / hierarchy paths this
 * slice owns. The rules live in modules/fcr/fcr-cycle.ts (SCHEDULES); these
 * tests prove the assets / hierarchy routes call them:
 *
 *  - a manual lifecycle move that starts a cycle with the FCR reason needs an
 *    OPEN, approved FCR item for the filter (D3), refused BEFORE the always-on
 *    signature (400 FCR_TASK_REQUIRED, no REAUTH row); with one, the cycle is
 *    linked to it;
 *  - a manual "Cleaning Cycle Completed" that finishes an FCR cycle completes its
 *    FILTER task and the request (FCR_TASK_COMPLETED), as a scanned completion does;
 *  - deleting a filter takes its place out of an AHU task ("Qty follows the
 *    AHU"): an AHU task whose other places are done completes.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { prisma } from '../../../lib/prisma.js';
import { buildApp } from '../../../e2e/test-helper.js';
import hierarchyRoutes from '../../hierarchy/routes.js';
import superAdminRoutes from '../../super-admin/routes.js';
import { SliceOwner, runTag, PASSWORD, auditFor, type Caller } from './slice-support.js';

const own = new SliceOwner(runTag('FCRP'));
let app: FastifyInstance;
type U = { id: string; username: string; call: Caller };
let sa: U;
let blockId: string, ahuTpl: string, cpId: string, fpId: string;
const requestIds: string[] = [];

const signatures = (username: string, since: Date) => prisma.auditTrail.count({
  where: { userId: username, timestamp: { gte: since }, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } },
});

/** An APPROVED request (decided an hour ago) with these items. */
async function approvedRequest(items: Array<{ itemType: 'FILTER' | 'AHU'; filterId?: string; ahuId?: string; covered: string[] }>) {
  const r = await prisma.fcrRequest.create({
    data: {
      status: 'APPROVED', requestedBy: sa.id, requestedByName: sa.username, requestRemarks: 'visible dust on the grille',
      decidedBy: sa.id, decidedByName: sa.username, decisionRemarks: 'approved for cleaning', decidedAt: new Date(Date.now() - 3600_000),
      items: { create: items.map((i) => ({ itemType: i.itemType, filterId: i.filterId ?? null, ahuId: i.ahuId ?? null, coveredFilterIds: i.covered })) },
    },
    include: { items: true },
  });
  requestIds.push(r.id);
  return r;
}

beforeAll(async () => {
  app = await buildApp([
    { plugin: hierarchyRoutes, prefix: '/api/hierarchy' },
    { plugin: superAdminRoutes, prefix: '/api/super-admin' },
  ]);
  sa = await own.user(app, 'sa', 'SUPER_ADMIN');
  await own.template('FILTER', { isActive: true });
  blockId = await own.instance('BLOCK', await own.template('BLOCK', { isActive: true }));
  ahuTpl = await own.template('AHU', { isActive: true });
  // ARCHIVED: never another suite's fallback default profile. Its reasons list FCR.
  cpId = (await own.cleaningProfile('CP', ['WASH_IN', 'WASH_OUT'], sa.id, {
    status: 'ARCHIVED',
    cleaningReasons: [
      { key: 'PM', name: 'Preventive maintenance', isActive: true },
      { key: 'FCR', name: 'FCR – Filter Cleaning Request', isActive: true },
    ],
  })).id;
  fpId = await own.filterProfile('FP', cpId);
}, 60_000);

afterAll(async () => {
  await prisma.cleaningCycle.updateMany({ where: { fcrItem: { requestId: { in: requestIds } } }, data: { fcrItemId: null } }).catch(() => undefined);
  await prisma.fcrRequest.deleteMany({ where: { id: { in: requestIds } } }).catch(() => undefined);
  await own.cleanup();
  await app?.close();
}, 60_000);

describe('manual lifecycle move with the FCR reason', () => {
  it('without an open FCR task: 400 FCR_TASK_REQUIRED before the always-on signature; no cycle starts', async () => {
    const ahu = await own.instance('AHU-NO', ahuTpl, blockId);
    const f = await own.filter('NO-FCR', ahu, { filterProfileId: fpId });
    const since = new Date();
    const res = await sa.call('PATCH', `/api/assets/instances/${f}/lifecycle-state`, {
      body: { lifecycleState: 'WASH_IN', remarks: 'hand wash started', cleaningReasonKey: 'FCR' }, pw: PASSWORD,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(res.body.error).toBe('FCR_TASK_REQUIRED');
    expect(await signatures(sa.username, since)).toBe(0);
    expect(await prisma.cleaningCycle.count({ where: { filterId: f } })).toBe(0);
  });

  it('with one: the cycle is linked to the item; "Cleaning Cycle Completed" by hand completes the task and the request', async () => {
    const ahu = await own.instance('AHU-YES', ahuTpl, blockId);
    const f = await own.filter('YES-FCR', ahu, { filterProfileId: fpId });
    const req = await approvedRequest([{ itemType: 'FILTER', filterId: f, covered: [f] }]);
    const item = req.items[0];

    const start = await sa.call('PATCH', `/api/assets/instances/${f}/lifecycle-state`, {
      body: { lifecycleState: 'WASH_IN', remarks: 'hand wash started', cleaningReasonKey: 'FCR' }, pw: PASSWORD,
    });
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    const cycle = await prisma.cleaningCycle.findFirst({ where: { filterId: f, status: 'IN_PROGRESS' } });
    expect(cycle).toMatchObject({ cleaningReasonKey: 'FCR', fcrItemId: item.id });

    const done = await sa.call('PATCH', `/api/assets/instances/${f}/lifecycle-state`, {
      body: { lifecycleState: 'CLEANING_CYCLE_COMPLETED', remarks: 'finished by hand' }, pw: PASSWORD,
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect((await prisma.cleaningCycle.findUnique({ where: { id: cycle!.id } }))!.status).toBe('COMPLETED');
    expect((await prisma.fcrItem.findUnique({ where: { id: item.id } }))!.completedAt).not.toBeNull();
    expect((await prisma.fcrRequest.findUnique({ where: { id: req.id } }))!.status).toBe('COMPLETED');
    const [row] = await auditFor(item.id, 'FCR_TASK_COMPLETED');
    expect(row.afterValue).toMatchObject({ requestId: req.id, completedByCycleId: cycle!.id, requestCompleted: true });
  });

  it('a hand completion of a cycle with no FCR item leaves open FCR tasks alone', async () => {
    const ahu = await own.instance('AHU-PM', ahuTpl, blockId);
    const f = await own.filter('PM-ONLY', ahu, { filterProfileId: fpId });
    const req = await approvedRequest([{ itemType: 'FILTER', filterId: f, covered: [f] }]);
    const start = await sa.call('PATCH', `/api/assets/instances/${f}/lifecycle-state`, {
      body: { lifecycleState: 'WASH_IN', remarks: 'hand wash started', cleaningReasonKey: 'PM' }, pw: PASSWORD,
    });
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    const done = await sa.call('PATCH', `/api/assets/instances/${f}/lifecycle-state`, {
      body: { lifecycleState: 'CLEANING_CYCLE_COMPLETED', remarks: 'finished by hand' }, pw: PASSWORD,
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect((await prisma.fcrItem.findUnique({ where: { id: req.items[0].id } }))!.completedAt).toBeNull();
    expect((await prisma.fcrRequest.findUnique({ where: { id: req.id } }))!.status).toBe('APPROVED');
  });
});

describe('deleting a filter reconciles its AHU\'s open FCR tasks ("Qty follows the AHU")', () => {
  it('an AHU task whose only other place is done completes when the last undone filter is deleted', async () => {
    const ahu = await own.instance('AHU-DEL', ahuTpl, blockId);
    const f1 = await own.filter('DEL-1', ahu, { filterProfileId: fpId });
    const f2 = await own.filter('DEL-2', ahu, { filterProfileId: fpId });
    const req = await approvedRequest([{ itemType: 'AHU', ahuId: ahu, covered: [f1, f2] }]);
    const item = req.items[0];
    // f1 cleaned with the FCR reason after the approval
    await own.cycle(f1, cpId, { status: 'COMPLETED', cleaningReasonKey: 'FCR', cleaningReasonLabel: 'FCR', completedAt: new Date(), fcrItemId: item.id });
    expect((await prisma.fcrItem.findUnique({ where: { id: item.id } }))!.completedAt).toBeNull();

    const res = await sa.call('DELETE', `/api/hierarchy/filters/${f2}`, { body: { reason: 'entered twice by mistake' }, pw: PASSWORD });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await prisma.fcrItem.findUnique({ where: { id: item.id } }))!.completedAt).not.toBeNull();
    expect((await prisma.fcrRequest.findUnique({ where: { id: req.id } }))!.status).toBe('COMPLETED');
  });

  it('the same through DELETE /api/assets/instances/:id', async () => {
    const ahu = await own.instance('AHU-DEL2', ahuTpl, blockId);
    const f1 = await own.filter('DEL2-1', ahu, { filterProfileId: fpId });
    const f2 = await own.filter('DEL2-2', ahu, { filterProfileId: fpId });
    const req = await approvedRequest([{ itemType: 'AHU', ahuId: ahu, covered: [f1, f2] }]);
    await own.cycle(f1, cpId, { status: 'COMPLETED', cleaningReasonKey: 'FCR', cleaningReasonLabel: 'FCR', completedAt: new Date(), fcrItemId: req.items[0].id });
    const res = await sa.call('DELETE', `/api/assets/instances/${f2}`, { body: { reason: 'entered twice by mistake' }, pw: PASSWORD });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await prisma.fcrItem.findUnique({ where: { id: req.items[0].id } }))!.completedAt).not.toBeNull();
  });

  it('a delete that leaves an undone place keeps the task open', async () => {
    const ahu = await own.instance('AHU-OPEN', ahuTpl, blockId);
    const f1 = await own.filter('OPEN-1', ahu, { filterProfileId: fpId });
    const f2 = await own.filter('OPEN-2', ahu, { filterProfileId: fpId });
    const f3 = await own.filter('OPEN-3', ahu, { filterProfileId: fpId });
    const req = await approvedRequest([{ itemType: 'AHU', ahuId: ahu, covered: [f1, f2, f3] }]);
    await own.cycle(f1, cpId, { status: 'COMPLETED', cleaningReasonKey: 'FCR', cleaningReasonLabel: 'FCR', completedAt: new Date(), fcrItemId: req.items[0].id });
    const res = await sa.call('DELETE', `/api/hierarchy/filters/${f2}`, { body: { reason: 'entered twice by mistake' }, pw: PASSWORD });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await prisma.fcrItem.findUnique({ where: { id: req.items[0].id } }))!.completedAt).toBeNull();
    void f3;
  });
});

// Lead, 2026-12-01: an FCR item whose ONLY filter leaves its AHU (deleted, or
// retired by the Super Admin console) has no place left, so it completes and so
// does its request — on every removal path this slice owns. A FILTER item
// carries its filter's AHU (fcr.service.ts), as here.
describe('an FCR item whose only filter is removed completes its request', () => {
  const paths: Array<[string, (f: string, ahu: string) => Promise<{ status: number; body: any }>]> = [
    ['DELETE /api/hierarchy/filters/:id', (f) => sa.call('DELETE', `/api/hierarchy/filters/${f}`, { body: { reason: 'entered twice by mistake' }, pw: PASSWORD })],
    ['DELETE /api/assets/instances/:id (the filter)', (f) => sa.call('DELETE', `/api/assets/instances/${f}`, { body: { reason: 'entered twice by mistake' }, pw: PASSWORD })],
    ['DELETE /api/assets/instances/:id (its AHU: the cascade)', (_f, ahu) => sa.call('DELETE', `/api/assets/instances/${ahu}`, { body: { reason: 'AHU taken out of service' }, pw: PASSWORD })],
    ['POST /api/super-admin/filter-data/retirements (retires the live filter)', (f) => sa.call('POST', '/api/super-admin/filter-data/retirements', { body: { _changeReason: 'retired outside the app', filterId: f, remarks: 'media torn' }, pw: PASSWORD })],
  ];
  paths.forEach(([label, remove], n) => {
    it(label, async () => {
      const ahu = await own.instance(`AHU-ONLY-${n}`, ahuTpl, blockId);
      const f = await own.filter(`ONLY-${n}`, ahu, { filterProfileId: fpId });
      const req = await approvedRequest([{ itemType: 'FILTER', filterId: f, ahuId: ahu, covered: [f] }]);
      expect((await prisma.fcrRequest.findUnique({ where: { id: req.id } }))!.status).toBe('APPROVED');
      const res = await remove(f, ahu);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect((await prisma.fcrItem.findUnique({ where: { id: req.items[0].id } }))!.completedAt).not.toBeNull();
      expect((await prisma.fcrRequest.findUnique({ where: { id: req.id } }))!.status).toBe('COMPLETED');
    });
  });
});
