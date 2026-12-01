/**
 * "AHU is ON" on the cleaning path (operator 2026-12-01, tasks/AHU-ONOFF-AND-FCR-PLAN.md).
 *
 *  - Every write of filter-operations to a filter of an ON AHU — start, advance,
 *    advance-with-checklist, submit-checklist, bypass, terminate, bulk-operate,
 *    retire, replace — is 409 AHU_RUNNING with the operator's message and the
 *    AHU named, BEFORE the signature (no REAUTH_* row; this file's role is on the
 *    re-auth policy of every action, so a check after the gate would leave one).
 *  - Nothing is written for a refused request.
 *  - An offline replay is applied and records AHU_RUNNING in replayExemptGates on
 *    the event and the audit row (exempt, never silent).
 *  - FREEZE in effect: a cycle in progress under an AHU switched ON cannot go on
 *    until the AHU is OFF again; then it continues.
 *  - FCR (D3): the FCR reason needs an open, approved FCR item (400
 *    FCR_TASK_REQUIRED before the signature), links the cycle to it, and the
 *    cycle's completion completes the item and the request; a replay without an
 *    item starts unlinked, recorded (FCR_TASK_REQUIRED).
 *
 * Owned fixtures: one AHU per scenario (a single filter, so the AHU-completion
 * gate has no sibling to wait for); pipelines avoid WASH_OUT / DRY_OUT (the shared
 * stage-interlock row never engages). The AHU state is set on the row directly:
 * the request/approve flow has its own suite (ahu-state/__tests__).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp, internalErrors, obtainOfflineGrant } from '../../../e2e/test-helper.js';
import { addReauth, removeReauth, type ReauthGrant } from '../../../e2e/support/owned-fixtures.js';
import { prisma } from '../../../lib/prisma.js';
import filterOperationsRoutes from '../routes.js';
import { FoFixture, DEFAULT_REASONS } from './support/fo-fixtures.js';
import { AHU_RUNNING_MESSAGE, findRunningAhus, assertAhusNotRunning } from '../../ahu-state/ahu-running-gate.js';

const fx = new FoFixture('AHG');
let app: FastifyInstance;
let OP = '';
let op: { id: string; username: string };
let sa: { id: string; username: string };
let opH: Record<string, string>;
let grant = '';
let B1 = '';
let FP = ''; let FP_CL = ''; let FP_BYP = ''; let CLQ = '';
let grants: ReauthGrant = [];
const fcrRequestIds: string[] = [];

const REMARK = 'Washed per SOP-17';
const REASONS = [...DEFAULT_REASONS, { key: 'FCR', name: 'FCR – Filter Cleaning Request', requiresJustification: false }];

const post = (url: string, payload: Record<string, unknown>, h = opH) =>
  app.inject({ method: 'POST', url, headers: { ...h, 'x-reauth-password': fx.password }, payload: { _currentPassword: fx.password, ...payload } });
const replay = (url: string, payload: Record<string, unknown>) =>
  app.inject({
    method: 'POST', url, headers: { ...opH, 'x-offline-replay-token': grant },
    payload: { offlinePerformedAt: new Date().toISOString(), clientOpId: randomUUID(), ...payload },
  });
const tape = async (id: string) => {
  const res = await app.inject({ method: 'GET', url: `/api/filters/${id}/current-state`, headers: opH });
  expect(res.statusCode).toBe(200);
  return res.json().tapeVersion as number;
};
const start = async (id: string, reason = 'ROUTINE') => {
  const res = await post(`/api/filters/${id}/start-cycle`, { cleaningReasonKey: reason });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: string };
};
const signatures = (username: string, since: Date) => prisma.auditTrail.count({
  where: { userId: username, timestamp: { gte: since }, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } },
});
const setAhu = (ahuId: string, state: 'ON' | 'OFF') => prisma.ahu.update({ where: { id: ahuId }, data: { runningState: state } });

/** A fresh AHU (OFF) under B1 with one filter on `fp`. */
async function scenario(label: string, fp = FP) {
  const ahu = await fx.node('AHU', `${label}AHU`, B1);
  const f = await fx.filter(label, ahu, fp);
  const ahuName = (await prisma.ahu.findUnique({ where: { id: ahu }, select: { name: true } }))!.name;
  return { ahu, f, ahuName };
}

function expectAhuRunning(res: Awaited<ReturnType<typeof post>>, ahu: { ahu: string; ahuName: string }) {
  expect(res.statusCode, res.body).toBe(409);
  const body = res.json();
  expect(body.error).toBe('AHU_RUNNING');
  expect(body.message).toBe(AHU_RUNNING_MESSAGE);
  expect(body.details).toEqual({ ahus: [{ id: ahu.ahu, name: ahu.ahuName }] });
}

beforeAll(async () => {
  app = await buildApp([{ plugin: filterOperationsRoutes, prefix: '/api/filters' }]);
  sa = await fx.user('sa', 'SUPER_ADMIN');
  OP = await fx.role('OP', ['FILTER_OPERATE', 'FILTER_BYPASS', 'FILTER_RETIRE', 'FILTER_REPLACE', 'ASSET_READ']);
  op = await fx.user('op', OP);
  B1 = await fx.node('BLOCK', 'B1');
  ({ filterProfileId: FP } = await fx.pipeline({ name: 'AG', stages: ['WASH_IN', 'STORAGE_IN'], reasons: REASONS }, sa.id));
  ({ filterProfileId: FP_BYP } = await fx.pipeline({ name: 'AGB', stages: ['WASH_IN', 'STORAGE_IN'], flowMode: 'BYPASS_ENABLED', reasons: REASONS }, sa.id));
  const cl = await fx.checklist('AGCL', [{ question: 'Clean?' }]);
  CLQ = cl.questionIds[0];
  ({ filterProfileId: FP_CL } = await fx.pipeline({ name: 'AGC', stages: ['WASH_IN', 'STORAGE_IN'], checklistAfter: { 0: cl.id }, reasons: REASONS }, sa.id));
  grants = await addReauth([
    'START_CLEANING_CYCLE', 'ADVANCE_FILTER_STAGE', 'SUBMIT_CHECKLIST_WITH_SIGNATURE', 'BYPASS_FILTER_STAGE',
    'TERMINATE_CLEANING_CYCLE', 'RETIRE_FILTER', 'REPLACE_FILTER',
  ].map((a) => [a, OP] as [string, string]));
  opH = await fx.login(app, op.username);
  grant = await obtainOfflineGrant(app, opH.authorization.slice(7), fx.password);
}, 90_000);

afterAll(async () => {
  try {
    await removeReauth(grants);
    if (fcrRequestIds.length) {
      await prisma.cleaningCycle.updateMany({ where: { fcrItem: { requestId: { in: fcrRequestIds } } }, data: { fcrItemId: null } });
      await prisma.fcrRequest.deleteMany({ where: { id: { in: fcrRequestIds } } });
    }
    await fx.cleanup();
  } finally { await app?.close(); }
}, 90_000);

beforeEach(() => { internalErrors.length = 0; });
// No request of this suite may answer a 500.
afterEach(() => { expect(internalErrors).toEqual([]); });

describe('the gate helper', () => {
  it('resolves filters to their AHU (containment parent) and lists only ON AHUs; AHU ids work directly', async () => {
    const a = await scenario('HLP');
    const loose = await fx.filter('LOOSE', null, FP);
    expect(await findRunningAhus([a.f, loose])).toEqual([]);
    await setAhu(a.ahu, 'ON');
    expect(await findRunningAhus([a.f, loose, a.f])).toEqual([{ id: a.ahu, name: a.ahuName }]);
    expect(await findRunningAhus({ ahuIds: [a.ahu] })).toEqual([{ id: a.ahu, name: a.ahuName }]);
    expect(await findRunningAhus([])).toEqual([]);
    // Replay: not thrown, recorded once.
    const gates: string[] = ['REAUTH'];
    await expect(assertAhusNotRunning([a.f], { isOfflineReplay: true, replayExemptGates: gates })).resolves.toEqual({ running: [{ id: a.ahu, name: a.ahuName }], exempt: true });
    await assertAhusNotRunning([a.f], { isOfflineReplay: true, replayExemptGates: gates });
    expect(gates).toEqual(['REAUTH', 'AHU_RUNNING']);
    await expect(assertAhusNotRunning([a.f])).rejects.toMatchObject({ statusCode: 409, code: 'AHU_RUNNING' });
    await setAhu(a.ahu, 'OFF');
  });
});

describe('every cleaning write is refused with 409 AHU_RUNNING before the signature', () => {
  it('start-cycle: refused, no REAUTH row, no cycle', async () => {
    const s = await scenario('ST');
    await setAhu(s.ahu, 'ON');
    const since = new Date();
    expectAhuRunning(await post(`/api/filters/${s.f}/start-cycle`, { cleaningReasonKey: 'ROUTINE' }), s);
    expect(await signatures(op.username, since)).toBe(0);
    expect(await prisma.cleaningCycle.count({ where: { filterId: s.f } })).toBe(0);
  });

  it('advance, advance-with-checklist, submit-checklist, bypass, terminate: refused on a cycle frozen by the AHU', async () => {
    const adv = await scenario('ADV');
    const awc = await scenario('AWC', FP_CL);
    const sub = await scenario('SUB', FP_CL);
    const byp = await scenario('BYP', FP_BYP);
    const trm = await scenario('TRM');
    for (const s of [adv, awc, sub, byp, trm]) await start(s.f);
    // submit-checklist needs the filter at the stage the checklist follows.
    expect((await post(`/api/filters/${sub.f}/advance-with-checklist`, { targetState: 'WASH_IN', answers: { [CLQ]: 'YES' }, tapeVersion: await tape(sub.f), remarks: REMARK })).statusCode).toBe(200);
    const tapes = new Map<string, number>();
    for (const s of [adv, awc, sub, byp, trm]) tapes.set(s.f, await tape(s.f));
    for (const s of [adv, awc, sub, byp, trm]) await setAhu(s.ahu, 'ON');
    const eventsBefore = await prisma.filterEvent.count({ where: { filterId: { in: [adv.f, awc.f, sub.f, byp.f, trm.f] } } });
    const since = new Date();

    expectAhuRunning(await post(`/api/filters/${adv.f}/advance`, { targetState: 'WASH_IN', tapeVersion: tapes.get(adv.f), remarks: REMARK }), adv);
    expectAhuRunning(await post(`/api/filters/${awc.f}/advance-with-checklist`, { targetState: 'WASH_IN', answers: { [CLQ]: 'YES' }, tapeVersion: tapes.get(awc.f), remarks: REMARK }), awc);
    expectAhuRunning(await post(`/api/filters/${sub.f}/submit-checklist`, { answers: { [CLQ]: 'YES' }, tapeVersion: tapes.get(sub.f) }), sub);
    expectAhuRunning(await post(`/api/filters/${byp.f}/bypass`, { targetState: 'STORAGE_IN', justification: 'Bypass for the test run', tapeVersion: tapes.get(byp.f) }), byp);
    expectAhuRunning(await post(`/api/filters/${trm.f}/terminate-cycle`, { justification: 'Terminate for the test run', tapeVersion: tapes.get(trm.f) }), trm);

    expect(await signatures(op.username, since)).toBe(0);
    expect(await prisma.filterEvent.count({ where: { filterId: { in: [adv.f, awc.f, sub.f, byp.f, trm.f] } } })).toBe(eventsBefore);
  });

  it('bulk-operate: one filter of an ON AHU refuses the WHOLE batch before the signature, naming the AHU', async () => {
    const on = await scenario('BKON');
    const off = await scenario('BKOFF');
    await start(on.f); await start(off.f);
    const [tOn, tOff] = [await tape(on.f), await tape(off.f)];
    await setAhu(on.ahu, 'ON');
    const since = new Date();
    const res = await post('/api/filters/bulk-operate', {
      items: [
        { clientOpId: randomUUID(), filterId: off.f, kind: 'advance', payload: { targetState: 'WASH_IN', tapeVersion: tOff, remarks: REMARK } },
        { clientOpId: randomUUID(), filterId: on.f, kind: 'advance', payload: { targetState: 'WASH_IN', tapeVersion: tOn, remarks: REMARK } },
      ],
    });
    expectAhuRunning(res, on);
    expect(await signatures(op.username, since)).toBe(0);
    expect(await prisma.filterEvent.count({ where: { filterId: { in: [on.f, off.f] }, eventType: 'STATE_TRANSITION' } })).toBe(0);
  });

  it('retire and replace: refused, the filter stays', async () => {
    const r = await scenario('RET');
    const p = await scenario('REP');
    await setAhu(r.ahu, 'ON'); await setAhu(p.ahu, 'ON');
    const since = new Date();
    expectAhuRunning(await post(`/api/filters/${r.f}/retire`, { remarks: 'Damaged media' }), r);
    expectAhuRunning(await post(`/api/filters/${p.f}/replace`, { remarks: 'Damaged media' }), p);
    expect(await signatures(op.username, since)).toBe(0);
    const rows = await prisma.assetInstance.findMany({ where: { id: { in: [r.f, p.f] } }, select: { isActive: true, status: true, parentId: true } });
    expect(rows.every((x) => x.isActive && x.status !== 'Retired' && x.parentId)).toBe(true);
  });

  it('switched OFF again, the same writes go through (FREEZE: the frozen cycle continues)', async () => {
    const s = await scenario('THAW');
    await start(s.f);
    await setAhu(s.ahu, 'ON');
    expectAhuRunning(await post(`/api/filters/${s.f}/advance`, { targetState: 'WASH_IN', tapeVersion: await tape(s.f), remarks: REMARK }), s);
    await setAhu(s.ahu, 'OFF');
    const res = await post(`/api/filters/${s.f}/advance`, { targetState: 'WASH_IN', tapeVersion: await tape(s.f), remarks: REMARK });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().currentState).toBe('WASH_IN');
  });

  it('a filter with no AHU (retired, or never placed) is never gated', async () => {
    const loose = await fx.filter('NOAHU', null, FP);
    const res = await post(`/api/filters/${loose}/start-cycle`, { cleaningReasonKey: 'ROUTINE' });
    expect(res.statusCode, res.body).toBe(201);
  });
});

describe('offline replay is exempt and recorded', () => {
  it('a replayed start and advance on an ON AHU are applied; AHU_RUNNING is on the events and the audit rows', async () => {
    const s = await scenario('RPL');
    await setAhu(s.ahu, 'ON');
    const st = await replay(`/api/filters/${s.f}/start-cycle`, { cleaningReasonKey: 'ROUTINE' });
    expect(st.statusCode, st.body).toBe(201);
    const cycleId = st.json().id as string;
    const started = await prisma.filterEvent.findFirst({ where: { cycleId, eventType: 'CYCLE_STARTED' } });
    expect((started!.attributes as any).replayExemptGates).toEqual(expect.arrayContaining(['REAUTH', 'AHU_RUNNING']));
    const startAudit = await prisma.auditTrail.findFirst({ where: { action: 'CYCLE_STARTED', targetId: cycleId } });
    expect((startAudit!.afterValue as any).replayExemptGates).toEqual(expect.arrayContaining(['AHU_RUNNING']));

    const adv = await replay(`/api/filters/${s.f}/advance`, { targetState: 'WASH_IN', tapeVersion: await tape(s.f), remarks: REMARK });
    expect(adv.statusCode, adv.body).toBe(200);
    const moved = await prisma.filterEvent.findFirst({ where: { cycleId, eventType: 'STATE_TRANSITION' } });
    expect((moved!.attributes as any).replayExemptGates).toEqual(expect.arrayContaining(['REAUTH', 'AHU_RUNNING']));
    // Recorded once, not once per check.
    expect(((moved!.attributes as any).replayExemptGates as string[]).filter((g) => g === 'AHU_RUNNING')).toHaveLength(1);
  });

  it('a replay on an OFF AHU records nothing about it', async () => {
    const s = await scenario('RPLOFF');
    const st = await replay(`/api/filters/${s.f}/start-cycle`, { cleaningReasonKey: 'ROUTINE' });
    expect(st.statusCode, st.body).toBe(201);
    const started = await prisma.filterEvent.findFirst({ where: { cycleId: st.json().id, eventType: 'CYCLE_STARTED' } });
    expect((started!.attributes as any).replayExemptGates).not.toContain('AHU_RUNNING');
  });
});

describe('FCR reason (D3): only for a filter on an open, approved FCR; linked; its completion counts', () => {
  /** An APPROVED FCR with one FILTER item, as fcr.service writes it (the item carries the filter's AHU at request time). */
  async function approvedFcr(filterId: string, ahuId: string) {
    const r = await prisma.fcrRequest.create({
      data: {
        requestedBy: sa.id, requestedByName: sa.username, requestRemarks: 'Clean it for the audit',
        status: 'APPROVED', decidedBy: sa.id, decidedByName: sa.username, decidedAt: new Date(Date.now() - 60_000), decisionRemarks: 'ok',
        items: { create: [{ itemType: 'FILTER', filterId, ahuId, coveredFilterIds: [filterId] }] },
      },
      include: { items: true },
    });
    fcrRequestIds.push(r.id);
    return { requestId: r.id, itemId: r.items[0].id };
  }

  it('without an open FCR item: 400 FCR_TASK_REQUIRED before the signature, nothing started', async () => {
    const s = await scenario('FCRNO');
    const since = new Date();
    const res = await post(`/api/filters/${s.f}/start-cycle`, { cleaningReasonKey: 'FCR' });
    expect([res.statusCode, res.json().error]).toEqual([400, 'FCR_TASK_REQUIRED']);
    expect(await signatures(op.username, since)).toBe(0);
    expect(await prisma.cleaningCycle.count({ where: { filterId: s.f } })).toBe(0);
    // bulk start-and-advance: the same refusal for the whole batch.
    const bulk = await post('/api/filters/bulk-operate', {
      items: [{ clientOpId: randomUUID(), filterId: s.f, kind: 'start-and-advance', cyclePayload: { cleaningReasonKey: 'FCR' }, advancePayload: { targetState: 'WASH_IN', remarks: REMARK } }],
    });
    expect([bulk.statusCode, bulk.json().error]).toEqual([400, 'FCR_TASK_REQUIRED']);
    expect(await signatures(op.username, since)).toBe(0);
  });

  it('with one: the cycle is linked; completing it completes the item and the request (FCR_TASK_COMPLETED)', async () => {
    const s = await scenario('FCRYES');
    const { requestId, itemId } = await approvedFcr(s.f, s.ahu);
    const cyc = await start(s.f, 'FCR');
    expect((await prisma.cleaningCycle.findUnique({ where: { id: cyc.id } }))!.fcrItemId).toBe(itemId);
    const startAudit = await prisma.auditTrail.findFirst({ where: { action: 'CYCLE_STARTED', targetId: cyc.id } });
    expect((startAudit!.afterValue as any).fcrItemId).toBe(itemId);
    for (const stage of ['WASH_IN', 'STORAGE_IN']) {
      const res = await post(`/api/filters/${s.f}/advance`, { targetState: stage, tapeVersion: await tape(s.f), remarks: REMARK });
      expect(res.statusCode, res.body).toBe(200);
    }
    expect((await prisma.cleaningCycle.findUnique({ where: { id: cyc.id } }))!.status).toBe('COMPLETED');
    expect((await prisma.fcrItem.findUnique({ where: { id: itemId } }))!.completedAt).not.toBeNull();
    expect((await prisma.fcrRequest.findUnique({ where: { id: requestId } }))!.status).toBe('COMPLETED');
    expect(await prisma.auditTrail.count({ where: { action: 'FCR_TASK_COMPLETED', targetId: itemId } })).toBe(1);
    const done = await prisma.auditTrail.findFirst({ where: { action: 'CYCLE_COMPLETED', targetId: s.f }, orderBy: { chainPosition: 'desc' } });
    expect((done!.afterValue as any).fcrItemId).toBe(itemId);
    // The item is done: a second FCR cleaning of the filter has nothing to be for.
    const again = await post(`/api/filters/${s.f}/start-cycle`, { cleaningReasonKey: 'FCR' });
    expect([again.statusCode, again.json().error]).toEqual([400, 'FCR_TASK_REQUIRED']);
  });

  it('another reason is never linked, even with an open FCR item', async () => {
    const s = await scenario('FCROTHER');
    await approvedFcr(s.f, s.ahu);
    const cyc = await start(s.f, 'ROUTINE');
    expect((await prisma.cleaningCycle.findUnique({ where: { id: cyc.id } }))!.fcrItemId).toBeNull();
  });

  it('retiring the only filter of an open FCR item completes the item and the request (reconcile after the commit)', async () => {
    const s = await scenario('FCRRET');
    const { requestId, itemId } = await approvedFcr(s.f, s.ahu);
    const res = await post(`/api/filters/${s.f}/retire`, { remarks: 'Media torn, retired' });
    expect(res.statusCode, res.body).toBe(200);
    expect((await prisma.fcrItem.findUnique({ where: { id: itemId } }))!.completedAt).not.toBeNull();
    expect((await prisma.fcrRequest.findUnique({ where: { id: requestId } }))!.status).toBe('COMPLETED');
    expect(await prisma.auditTrail.count({ where: { action: 'FCR_TASK_COMPLETED', targetId: itemId } })).toBe(1);
  });

  it('an offline replay with no item starts unlinked and records FCR_TASK_REQUIRED', async () => {
    const s = await scenario('FCRRPL');
    const res = await replay(`/api/filters/${s.f}/start-cycle`, { cleaningReasonKey: 'FCR' });
    expect(res.statusCode, res.body).toBe(201);
    const cycle = await prisma.cleaningCycle.findUnique({ where: { id: res.json().id } });
    expect(cycle!.fcrItemId).toBeNull();
    const started = await prisma.filterEvent.findFirst({ where: { cycleId: cycle!.id, eventType: 'CYCLE_STARTED' } });
    expect((started!.attributes as any).replayExemptGates).toEqual(expect.arrayContaining(['FCR_TASK_REQUIRED']));
  });
});
