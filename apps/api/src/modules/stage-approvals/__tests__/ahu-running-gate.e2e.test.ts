/**
 * AHU ON/OFF (2026-12-01, tasks/AHU-ONOFF-AND-FCR-PLAN.md): a stage-approval
 * decision on a filter whose AHU is ON is activity on that filter — under the
 * FREEZE policy a QA approve of a final gated stage would complete the frozen
 * cycle — so approve, reject and bulk-decide refuse it with 409 AHU_RUNNING,
 * BEFORE the always-on signature (no REAUTH_* row). An OFF AHU lets the decision
 * through to the signature. Bulk decides item by item: an ON item fails
 * AHU_RUNNING in the results; the batch is refused up front only when every item
 * is on an ON AHU. Offline replay does not reach these routes.
 *
 * Real routes against digilog_test_db; the approvals are written directly so each
 * sits exactly at its gate.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../../e2e/test-helper.js';
import { prisma } from '../../../lib/prisma.js';
import stageApprovalRoutes from '../routes.js';
import { PmFixture } from '../../pm-schedules/__tests__/pm-fixtures.js';

const fx = new PmFixture('SAG');
let app: FastifyInstance;
let token = '';
let sa = { id: '', username: '' };
let ahuOn = '', ahuOff = '';
const approvalIds: Record<'on' | 'on2' | 'off', string> = { on: '', on2: '', off: '' };

const call = (url: string, payload: unknown, pw?: string) =>
  app.inject({
    method: 'POST', url: `/api/stage-approvals${url}`,
    headers: { authorization: `Bearer ${token}`, ...(pw ? { 'x-reauth-password': pw } : {}) },
    payload: payload as any,
  });
const sigs = (since: Date) =>
  prisma.auditTrail.count({ where: { userId: sa.username, timestamp: { gte: since }, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } } });

/** A filter sitting at WASH_OUT of an in-progress cycle, with a PENDING approval raised by someone else. */
async function pendingAt(ahuId: string, name: string, requester: { id: string; username: string }) {
  const filterId = await fx.filter(name, ahuId);
  const cycleId = await fx.cycle(filterId, requester.id, { status: 'IN_PROGRESS', reason: 'ROUTINE', startedAt: new Date(Date.now() - 60_000) });
  await prisma.filterDetails.update({ where: { assetInstanceId: filterId }, data: { currentLifecycleState: 'WASH_OUT', currentCycleId: cycleId } });
  const row = await prisma.cleaningStageApproval.create({
    data: {
      cycleId, filterId, stageKey: 'WASH_OUT', status: 'PENDING', approverRole: 'QA', rejectToStateKey: 'WASH_IN',
      detailsSnapshot: { filterName: `${fx.tag}-${name}` }, requestedBy: requester.id, requestedByName: requester.username,
    },
  });
  return row.id;
}

beforeAll(async () => {
  app = await buildApp([{ plugin: stageApprovalRoutes, prefix: '/api/stage-approvals' }]);
  sa = await fx.user('sa', 'SUPER_ADMIN');
  const op = await fx.user('op', 'SUPER_ADMIN'); // the requester; never the decider
  token = await fx.login(app, sa.username);
  const block = await fx.instance('BLOCK', 'BLK');
  ahuOn = await fx.instance('AHU', 'ON', { parentId: block });
  ahuOff = await fx.instance('AHU', 'OFF', { parentId: block });
  approvalIds.on = await pendingAt(ahuOn, 'F-ON-1', op);
  approvalIds.on2 = await pendingAt(ahuOn, 'F-ON-2', op);
  approvalIds.off = await pendingAt(ahuOff, 'F-OFF-1', op);
  await prisma.ahu.update({ where: { id: ahuOn }, data: { runningState: 'ON' } });
}, 120_000);

afterAll(async () => {
  await prisma.cleaningStageApproval.deleteMany({ where: { id: { in: Object.values(approvalIds).filter(Boolean) } } });
  await prisma.ahu.updateMany({ where: { id: { in: [ahuOn, ahuOff] } }, data: { runningState: 'OFF' } });
  await fx.cleanup(app);
}, 120_000);

describe('stage-approval decisions on an ON AHU', () => {
  it('approve and reject: 409 AHU_RUNNING before the signature (password sent, no REAUTH row); nothing changes', async () => {
    const since = new Date();
    const approve = await call(`/${approvalIds.on}/approve`, { remarks: 'readings checked' }, fx.password);
    expect([approve.statusCode, approve.json().error]).toEqual([409, 'AHU_RUNNING']);
    expect(approve.json().details).toMatchObject({ ahus: [{ id: ahuOn, name: `${fx.tag}-ON` }] });
    const reject = await call(`/${approvalIds.on}/reject`, { remarks: 'pressure low' }, fx.password);
    expect([reject.statusCode, reject.json().error]).toEqual([409, 'AHU_RUNNING']);
    expect(await sigs(since)).toBe(0);
    expect((await prisma.cleaningStageApproval.findUniqueOrThrow({ where: { id: approvalIds.on } })).status).toBe('PENDING');
  });

  it('an OFF AHU lets the decision through to the signature', async () => {
    const approve = await call(`/${approvalIds.off}/approve`, { remarks: 'readings checked' });
    expect([approve.statusCode, approve.json().error]).toEqual([401, 'REAUTH_REQUIRED']);
    const reject = await call(`/${approvalIds.off}/reject`, { remarks: 'pressure low' });
    expect([reject.statusCode, reject.json().error]).toEqual([401, 'REAUTH_REQUIRED']);
  });

  it('bulk: refused up front only when every item is on an ON AHU; a mixed batch fails its ON items per item', async () => {
    const since = new Date();
    const allOn = await call('/bulk-decide', { ids: [approvalIds.on, approvalIds.on2], action: 'approve', remarks: 'readings checked' }, fx.password);
    expect([allOn.statusCode, allOn.json().error]).toEqual([409, 'AHU_RUNNING']);
    expect(await sigs(since)).toBe(0);

    // Mixed: the batch reaches the signature, and the ON item fails AHU_RUNNING in the results.
    const mixed = await call('/bulk-decide', { ids: [approvalIds.on, approvalIds.off], action: 'reject', remarks: 'pressure low' }, fx.password);
    expect(mixed.statusCode, mixed.body).toBe(200);
    const results = mixed.json().results as Array<{ id: string; status: string; error?: { code: string } }>;
    expect(results.find((r) => r.id === approvalIds.on)).toMatchObject({ status: 'failed', error: { code: 'AHU_RUNNING' } });
    expect((await prisma.cleaningStageApproval.findUniqueOrThrow({ where: { id: approvalIds.on } })).status).toBe('PENDING');
    // The OFF item was decided (rejected back to WASH_IN).
    expect(results.find((r) => r.id === approvalIds.off)).toMatchObject({ status: 'ok' });
    expect((await prisma.cleaningStageApproval.findUniqueOrThrow({ where: { id: approvalIds.off } })).status).toBe('REJECTED');
  });
});
