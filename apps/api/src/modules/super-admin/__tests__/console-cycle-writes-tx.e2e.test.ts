/**
 * Super Admin console (Filter Data Management) cycle / event / retirement writes,
 * 2026-12-02 — three fixes in one place:
 *
 *  1. A request whose CYCLE a console write ends (cycle edited out of
 *     IN_PROGRESS, filter retired) is closed as SUPERSEDED by that write, in its
 *     transaction, with a STAGE_APPROVAL_SUPERSEDED row by the Super Admin
 *     (stage-approvals/supersede.ts). Since DB-12 (operator 2026-12-12, "Refuse
 *     them") a cycle with a stage approval cannot be DELETED, and Unretire does
 *     not delete a replacement filter that has one: both are refused (409
 *     HAS_HISTORY) and the approval is left as it was.
 *  2. The AHU-running check is repeated as the FIRST statement of each gated
 *     transaction (filter_details → AHU → audit chain). The window is simulated:
 *     the preHandler's check is made blind while the AHU row is really ON. The
 *     refusal reaches the client as 409 AHU_RUNNING (the catch blocks used to turn
 *     every failure into a 400 CREATE_FAILED / DELETE_FAILED).
 *  3. PUT /data/cleaning-cycles/:id wrote its MANUAL_RECORD_UPDATED row after the
 *     commit; it is now in the transaction — a failed audit write leaves the
 *     cycle unchanged.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';

const gate = vi.hoisted(() => ({ blindPreCheck: false }));
vi.mock('../../ahu-state/ahu-running-gate.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../ahu-state/ahu-running-gate.js')>();
  return {
    ...actual,
    assertAhusNotRunning: async (...args: Parameters<typeof actual.assertAhusNotRunning>) =>
      gate.blindPreCheck ? { running: [], exempt: false } : actual.assertAhusNotRunning(...args),
  };
});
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
import { FoFixture } from '../../filter-operations/__tests__/support/fo-fixtures.js';

const fx = new FoFixture('SACX');
let app: FastifyInstance;
let sa: { id: string; username: string };
let saH: Record<string, string>;
let B1 = ''; let CP = '';
const REASON = 'Console correction test';

const send = (method: 'POST' | 'PUT' | 'DELETE', url: string, payload: Record<string, unknown>) =>
  app.inject({ method, url: `/api/super-admin${url}`, headers: { ...saH, 'x-reauth-password': fx.password }, payload: { _changeReason: REASON, ...payload } });
const setAhu = (ahuId: string, state: 'ON' | 'OFF') => prisma.ahu.update({ where: { id: ahuId }, data: { runningState: state } });

/** A filter at WASH_OUT on a running cycle with a PENDING approval for it. */
async function parked(label: string) {
  const ahu = await fx.node('AHU', `${label}AHU`, B1);
  const f = await fx.filter(label, ahu, null);
  const cycle = await fx.rawCycle(f, CP, { status: 'IN_PROGRESS', completedAt: null });
  await prisma.filterDetails.update({ where: { assetInstanceId: f }, data: { currentCycleId: cycle.id, currentLifecycleState: 'WASH_OUT' } });
  const approval = await prisma.cleaningStageApproval.create({
    data: { cycleId: cycle.id, filterId: f, stageKey: 'WASH_OUT', approverRole: 'SUPER_ADMIN', rejectToStateKey: 'WASH_IN', detailsSnapshot: { filterName: label }, requestedBy: sa.id, requestedByName: sa.username },
  });
  return { ahu, f, cycleId: cycle.id, approvalId: approval.id };
}
async function expectSupersededBySa(approvalId: string) {
  expect((await prisma.cleaningStageApproval.findUnique({ where: { id: approvalId } }))!.status).toBe('SUPERSEDED');
  const rows = await prisma.auditTrail.findMany({ where: { action: 'STAGE_APPROVAL_SUPERSEDED', targetId: approvalId } });
  expect(rows).toHaveLength(1);
  expect(rows[0].userId).toBe(sa.username);
}

beforeAll(async () => {
  app = await buildApp([
    { prefix: '/api/super-admin', plugin: async (a) => { a.addHook('preHandler', dateRangeGuard); await a.register(superAdminRoutes); } },
  ]);
  sa = await fx.user('sa', 'SUPER_ADMIN');
  B1 = await fx.node('BLOCK', 'B1');
  ({ cleaningProfileId: CP } = await fx.pipeline({ name: 'SACX', stages: ['WASH_IN', 'WASH_OUT', 'STORAGE_IN'] }, sa.id));
  saH = await fx.login(app, sa.username);
}, 90_000);

afterEach(() => { gate.blindPreCheck = false; auditFail.action = null; });

afterAll(async () => {
  try { await fx.cleanup(); } finally { await app?.close(); }
}, 90_000);

describe('console writes that end a cycle close its pending approvals', () => {
  it('PUT cleaning-cycles out of IN_PROGRESS: SUPERSEDED by the Super Admin, the edit audited', async () => {
    const p = await parked('PUT');
    const res = await send('PUT', `/data/cleaning-cycles/${p.cycleId}`, { status: 'TERMINATED' });
    expect(res.statusCode, res.body).toBe(200);
    await expectSupersededBySa(p.approvalId);
    expect(await prisma.auditTrail.count({ where: { action: 'MANUAL_RECORD_UPDATED', targetId: p.cycleId } })).toBe(1);
  });

  it('DELETE cleaning-cycles (DB-12): refused while the approval points to the cycle, the approval left PENDING', async () => {
    const p = await parked('DEL');
    const res = await send('DELETE', `/data/cleaning-cycles/${p.cycleId}`, {});
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json()).toMatchObject({ error: 'HAS_HISTORY', blockers: { stageApprovals: 1 } });
    expect(await prisma.cleaningCycle.findUnique({ where: { id: p.cycleId } })).not.toBeNull();
    expect((await prisma.cleaningStageApproval.findUnique({ where: { id: p.approvalId } }))!.status).toBe('PENDING');
    expect(await prisma.auditTrail.count({ where: { action: 'MANUAL_RECORD_DELETED', targetId: p.cycleId } })).toBe(0);
  });

  it('POST filter-data/retirements: SUPERSEDED', async () => {
    const p = await parked('RET');
    const res = await send('POST', '/filter-data/retirements', { filterId: p.f, remarks: 'Retired by console' });
    expect(res.statusCode, res.body).toBe(200);
    await expectSupersededBySa(p.approvalId);
  });
});

describe('the edit and its audit row are one transaction', () => {
  it('PUT cleaning-cycles whose MANUAL_RECORD_UPDATED row fails changes nothing', async () => {
    const p = await parked('PFAIL');
    auditFail.action = 'MANUAL_RECORD_UPDATED';
    const res = await send('PUT', `/data/cleaning-cycles/${p.cycleId}`, { status: 'TERMINATED' });
    expect(res.statusCode).toBeGreaterThanOrEqual(500);
    expect((await prisma.cleaningCycle.findUnique({ where: { id: p.cycleId } }))!.status).toBe('IN_PROGRESS');
    expect((await prisma.filterDetails.findUnique({ where: { assetInstanceId: p.f } }))!.currentCycleId).toBe(p.cycleId);
    expect((await prisma.cleaningStageApproval.findUnique({ where: { id: p.approvalId } }))!.status).toBe('PENDING');
  });
});

describe('AHU switched ON after the preHandler check: refused in the transaction, 409 AHU_RUNNING, nothing written', () => {
  it.each([
    ['PUT cleaning-cycles', (p: Awaited<ReturnType<typeof parked>>) => send('PUT', `/data/cleaning-cycles/${p.cycleId}`, { status: 'TERMINATED' })],
    ['POST cleaning-cycles', (p: Awaited<ReturnType<typeof parked>>) => send('POST', '/data/cleaning-cycles', { filterId: p.f, profileId: CP, cleaningReasonLabel: 'Routine', status: 'COMPLETED' })],
    ['POST filter-events', (p: Awaited<ReturnType<typeof parked>>) => send('POST', '/data/filter-events', { filterId: p.f, eventType: 'STATE_TRANSITION', toState: 'WASH_IN' })],
    ['POST filter-data/retirements', (p: Awaited<ReturnType<typeof parked>>) => send('POST', '/filter-data/retirements', { filterId: p.f, remarks: 'Retired by console' })],
  ])('%s', async (_name, call) => {
    const p = await parked(`A${_name.length}${_name.charCodeAt(0)}`);
    const cyclesBefore = await prisma.cleaningCycle.count({ where: { filterId: p.f } });
    const eventsBefore = await prisma.filterEvent.count({ where: { filterId: p.f } });
    await setAhu(p.ahu, 'ON');
    gate.blindPreCheck = true;
    const res = await call(p);
    gate.blindPreCheck = false;
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error).toBe('AHU_RUNNING');
    expect((await prisma.cleaningCycle.findUnique({ where: { id: p.cycleId } }))!.status).toBe('IN_PROGRESS');
    expect(await prisma.cleaningCycle.count({ where: { filterId: p.f } })).toBe(cyclesBefore);
    expect(await prisma.filterEvent.count({ where: { filterId: p.f } })).toBe(eventsBefore);
    expect((await prisma.assetInstance.findUnique({ where: { id: p.f } }))!.status).not.toBe('Retired');
    expect((await prisma.cleaningStageApproval.findUnique({ where: { id: p.approvalId } }))!.status).toBe('PENDING');
    await setAhu(p.ahu, 'OFF');
  });

  it('DELETE cleaning-cycles (a cycle with no history: DB-12 lets it through to the AHU check)', async () => {
    const p = await parked('CDEL');
    await prisma.cleaningStageApproval.delete({ where: { id: p.approvalId } });
    await setAhu(p.ahu, 'ON');
    gate.blindPreCheck = true;
    const res = await send('DELETE', `/data/cleaning-cycles/${p.cycleId}`, {});
    gate.blindPreCheck = false;
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error).toBe('AHU_RUNNING');
    expect((await prisma.cleaningCycle.findUnique({ where: { id: p.cycleId } }))!.status).toBe('IN_PROGRESS');
    expect((await prisma.filterDetails.findUnique({ where: { assetInstanceId: p.f } }))!.currentCycleId).toBe(p.cycleId);
    await setAhu(p.ahu, 'OFF');
  });

  it('PUT / DELETE filter-events', async () => {
    const p = await parked('EVT');
    const ev = await fx.rawEvent({ filterId: p.f, cycleId: p.cycleId, eventType: 'STATE_TRANSITION', toState: 'WASH_IN', performedBy: sa.id });
    await setAhu(p.ahu, 'ON');
    gate.blindPreCheck = true;
    const put = await send('PUT', `/data/filter-events/${ev.id}`, { remarks: 'corrected' });
    const del = await send('DELETE', `/data/filter-events/${ev.id}`, {});
    gate.blindPreCheck = false;
    expect([put.statusCode, put.json().error]).toEqual([409, 'AHU_RUNNING']);
    expect([del.statusCode, del.json().error]).toEqual([409, 'AHU_RUNNING']);
    expect(await prisma.filterEvent.findUnique({ where: { id: ev.id } })).toMatchObject({ remarks: null });
    await setAhu(p.ahu, 'OFF');
  });

  it('PUT filter-data/filters/:id (record edit) moving a filter INTO an ON AHU', async () => {
    const p = await parked('MOV');
    const to = await fx.node('AHU', 'MOVTOAHU', B1);
    await prisma.cleaningStageApproval.delete({ where: { id: p.approvalId } });
    await prisma.cleaningCycle.update({ where: { id: p.cycleId }, data: { status: 'COMPLETED', completedAt: new Date() } });
    await prisma.filterDetails.update({ where: { assetInstanceId: p.f }, data: { currentCycleId: null, currentLifecycleState: null } });
    await setAhu(to, 'ON');
    gate.blindPreCheck = true;
    const res = await send('PUT', `/filter-data/filters/${p.f}`, { ahuId: to });
    gate.blindPreCheck = false;
    expect([res.statusCode, res.json().error]).toEqual([409, 'AHU_RUNNING']);
    expect((await prisma.filter.findUnique({ where: { id: p.f } }))!.ahuId).toBe(p.ahu);
    await setAhu(to, 'OFF');
  });
});
