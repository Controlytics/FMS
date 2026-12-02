/**
 * Every write that ENDS a cycle closes that cycle's still-PENDING stage approvals
 * itself, in its own transaction (2026-12-02; stage-approvals/supersede.ts).
 *
 * `GET /api/stage-approvals/queue` used to do the closing — a GET that wrote. Now
 * the write that ends the cycle does it: the approval becomes SUPERSEDED and a
 * STAGE_APPROVAL_SUPERSEDED audit row is written by the person who made that
 * write, committed (or rolled back) with it. A write that only moves the filter
 * away from the gate on the SAME cycle leaves the request PENDING (the filter can
 * come back to the gate, and then that request is the one to decide).
 *
 * Each case parks a filter at WASH_OUT on a running cycle with a PENDING approval
 * (written directly: the interlock config is mocked OFF so no gate refuses the
 * writes under test and the approvals are this file's own rows), then performs one
 * write through its real route or service. The offline-replay advance and the
 * offline bypass back are covered in stage-approvals-flow.e2e.test.ts.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';

vi.mock('../../filter-operations/stage-interlock.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../filter-operations/stage-interlock.js')>();
  return { ...actual, getInterlockConfig: async () => ({ enabled: false, washOutApproverRole: 'UNSET', dryOutApproverRole: 'UNSET' }) };
});

import { buildApp } from '../../../e2e/test-helper.js';
import { prisma } from '../../../lib/prisma.js';
import filterOperationsRoutes from '../../filter-operations/routes.js';
import { FoFixture } from '../../filter-operations/__tests__/support/fo-fixtures.js';
import { FilterOperationsService } from '../../filter-operations/filter-operations.service.js';
import { instanceService } from '../../assets/services/instance.service.js';
import { stageApprovalService } from '../service.js';

const fx = new FoFixture('OSP');
let app: FastifyInstance;
let sa: { id: string; username: string };
let op: { id: string; username: string };
let opH: Record<string, string>;
let B1 = ''; let FP = ''; let OP = '';
const extraFilters: string[] = [];

const post = (url: string, payload: Record<string, unknown>) =>
  app.inject({ method: 'POST', url, headers: { ...opH, 'x-reauth-password': fx.password }, payload: { _currentPassword: fx.password, ...payload } });
const tape = async (id: string) => (await app.inject({ method: 'GET', url: `/api/filters/${id}/current-state`, headers: opH })).json().tapeVersion as number;
const ctxOf = (u: { id: string; username: string }, role: string) => ({ userId: u.username, userSub: u.id, userRole: role, ipAddress: '127.0.0.1', userAgent: 'vitest', sessionId: 'osp' });

/** A filter at WASH_OUT on a running cycle, with a PENDING approval for that stage. */
async function parked(label: string) {
  const ahu = await fx.node('AHU', `${label}AHU`, B1);
  const f = await fx.filter(label, ahu, FP);
  expect((await post(`/api/filters/${f}/start-cycle`, { cleaningReasonKey: 'ROUTINE' })).statusCode).toBe(201);
  for (const s of ['WASH_IN', 'WASH_OUT']) {
    const r = await post(`/api/filters/${f}/advance`, { targetState: s, remarks: 'Stage done', tapeVersion: await tape(f) });
    expect(r.statusCode, r.body).toBe(200);
  }
  const fd = await prisma.filterDetails.findUnique({ where: { assetInstanceId: f } });
  const approval = await prisma.cleaningStageApproval.create({
    data: { cycleId: fd!.currentCycleId!, filterId: f, stageKey: 'WASH_OUT', approverRole: 'SUPER_ADMIN', rejectToStateKey: 'WASH_IN', detailsSnapshot: { filterName: label }, requestedBy: op.id, requestedByName: op.username },
  });
  return { f, ahu, cycleId: fd!.currentCycleId!, approvalId: approval.id };
}

/** SUPERSEDED, with exactly one audit row by `actor`, whose reason names `why`. */
async function expectSuperseded(approvalId: string, actor: string, why: RegExp) {
  expect((await prisma.cleaningStageApproval.findUnique({ where: { id: approvalId } }))!.status).toBe('SUPERSEDED');
  const rows = await prisma.auditTrail.findMany({ where: { action: 'STAGE_APPROVAL_SUPERSEDED', targetId: approvalId } });
  expect(rows).toHaveLength(1);
  expect(rows[0].userId).toBe(actor);
  expect(rows[0].reason).toMatch(why);
  expect(rows[0].signatureMeaning).toBeNull();
}
const ENDED = /cleaning cycle this approval belongs to ended/;

beforeAll(async () => {
  app = await buildApp([{ plugin: filterOperationsRoutes, prefix: '/api/filters' }]);
  sa = await fx.user('sa', 'SUPER_ADMIN');
  OP = await fx.role('OP', ['FILTER_OPERATE', 'FILTER_BYPASS', 'FILTER_RETIRE', 'FILTER_REPLACE', 'ASSET_READ']);
  op = await fx.user('op', OP);
  B1 = await fx.node('BLOCK', 'B1');
  ({ filterProfileId: FP } = await fx.pipeline({ name: 'OSP', stages: ['WASH_IN', 'WASH_OUT', 'STORAGE_IN', 'STORAGE_OUT'] }, sa.id));
  opH = await fx.login(app, op.username);
}, 90_000);

afterAll(async () => {
  try {
    // replace() creates the new filter; it is this file's too.
    await fx.cleanup({ filterIds: extraFilters });
  } finally { await app?.close(); }
}, 90_000);

describe('a write that ends the cycle closes its pending approvals', () => {
  it('terminate', async () => {
    const p = await parked('TRM');
    const res = await post(`/api/filters/${p.f}/terminate-cycle`, { justification: 'Filter dropped, restart', tapeVersion: await tape(p.f) });
    expect(res.statusCode, res.body).toBe(200);
    await expectSuperseded(p.approvalId, op.username, ENDED);
  });

  it('an advance off the gate on the SAME cycle leaves it PENDING; the completion that follows closes it', async () => {
    const p = await parked('CMP');
    const off = await post(`/api/filters/${p.f}/advance`, { targetState: 'STORAGE_IN', remarks: 'Stored', tapeVersion: await tape(p.f) });
    expect(off.statusCode, off.body).toBe(200);
    expect((await prisma.cleaningStageApproval.findUnique({ where: { id: p.approvalId } }))!.status).toBe('PENDING');
    expect(await prisma.auditTrail.count({ where: { action: 'STAGE_APPROVAL_SUPERSEDED', targetId: p.approvalId } })).toBe(0);
    const res = await post(`/api/filters/${p.f}/advance`, { targetState: 'STORAGE_OUT', remarks: 'Out of storage', tapeVersion: await tape(p.f) });
    expect(res.statusCode, res.body).toBe(200);
    expect((await prisma.cleaningCycle.findUnique({ where: { id: p.cycleId } }))!.status).toBe('COMPLETED');
    await expectSuperseded(p.approvalId, op.username, ENDED);
  });

  it('retire', async () => {
    const p = await parked('RET');
    const res = await post(`/api/filters/${p.f}/retire`, { remarks: 'End of life' });
    expect(res.statusCode, res.body).toBe(200);
    await expectSuperseded(p.approvalId, op.username, ENDED);
  });

  it('replace', async () => {
    const p = await parked('REP');
    const res = await post(`/api/filters/${p.f}/replace`, { remarks: 'Swapped for a new one' });
    expect(res.statusCode, res.body).toBe(200);
    extraFilters.push(res.json().newFilterId);
    await expectSuperseded(p.approvalId, op.username, ENDED);
  });
});

describe('a manual move that ends the cycle closes it; another filter\'s write does not', () => {
  it('a manual lifecycle move (force-complete)', async () => {
    const p = await parked('MAN');
    await instanceService.changeLifecycleState(p.f, 'CLEANING_CYCLE_COMPLETED', ctxOf(sa, 'SUPER_ADMIN'), 'Completed by hand');
    await expectSuperseded(p.approvalId, sa.username, ENDED);
  });

  it('a write on ANOTHER filter leaves this filter\'s approval PENDING (nothing closed)', async () => {
    const p = await parked('KEEP');
    const other = await parked('KEEPB');
    const res = await post(`/api/filters/${other.f}/terminate-cycle`, { justification: 'Unrelated filter ends', tapeVersion: await tape(other.f) });
    expect(res.statusCode).toBe(200);
    expect((await prisma.cleaningStageApproval.findUnique({ where: { id: p.approvalId } }))!.status).toBe('PENDING');
    expect(await prisma.auditTrail.count({ where: { action: 'STAGE_APPROVAL_SUPERSEDED', targetId: p.approvalId } })).toBe(0);
  });
});

describe('the close is part of the write\'s transaction', () => {
  it('a terminate that fails after its writes rolls the close back too: the approval stays PENDING, no SUPERSEDED row', async () => {
    const p = await parked('RBK');
    const tapeVersion = await tape(p.f);
    const client = prisma as any;
    const original = client.$transaction;
    // Run the real transaction body, then fail before commit — as a late
    // constraint violation or a dropped connection would.
    client.$transaction = (cb: any, opts?: any) => (typeof cb === 'function'
      ? original.call(client, async (tx: any) => { await cb(tx); throw new Error('simulated: failed before commit'); }, opts)
      : original.call(client, cb, opts));
    try {
      const svc = new FilterOperationsService();
      await expect(svc.terminateCycle(ctxOf(op, OP), p.f, { justification: 'This one will roll back', tapeVersion }))
        .rejects.toThrow('simulated: failed before commit');
    } finally {
      client.$transaction = original;
    }
    expect((await prisma.cleaningStageApproval.findUnique({ where: { id: p.approvalId } }))!.status).toBe('PENDING');
    expect(await prisma.auditTrail.count({ where: { action: 'STAGE_APPROVAL_SUPERSEDED', targetId: p.approvalId } })).toBe(0);
    expect((await prisma.cleaningCycle.findUnique({ where: { id: p.cycleId } }))!.status).toBe('IN_PROGRESS');
  });
});
