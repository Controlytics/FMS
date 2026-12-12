/**
 * Known limit "AHU check vs transaction" (2026-12-01), closed 2026-12-02.
 *
 * The AHU-running gate refuses a write on a filter of an ON AHU BEFORE the
 * signature (no password for a refused request). Until 2026-12-02 most writes
 * did not repeat it inside their transaction, so an AHU switched ON between
 * that check and the write slipped through. Every such write now repeats it in
 * its transaction under a lock on the AHU row (assertAhuNotRunningTx).
 *
 * The window is simulated exactly: the pre-check is made blind (it answers "OFF"
 * as it would have a moment before the ON approval landed) while the AHU row is
 * really ON. Every write below must then be refused 409 AHU_RUNNING by its
 * in-transaction check and write NOTHING (no row, no audit row, no event).
 * One control per kind proves the same call succeeds with the AHU OFF, so the
 * refusals are not an artefact of the fixture.
 *
 * Offline replay stays exempt: a replay in the same window is applied. (Its
 * replayExemptGates records AHU_RUNNING only when the pre-check saw the AHU ON —
 * the in-transaction check does not add to the record, because the replay's
 * event attributes and checksum are fixed before its transaction.)
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';

const gate = vi.hoisted(() => ({ blindPreCheck: false }));
vi.mock('../ahu-running-gate.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../ahu-running-gate.js')>();
  return {
    ...actual,
    // The pre-check (before the signature) as it answered just before the AHU
    // went ON. The in-transaction check (assertAhuNotRunningTx) stays real.
    assertAhusNotRunning: async (...args: Parameters<typeof actual.assertAhusNotRunning>) =>
      gate.blindPreCheck ? { running: [], exempt: false } : actual.assertAhusNotRunning(...args),
  };
});

import { buildApp, internalErrors, obtainOfflineGrant } from '../../../e2e/test-helper.js';
import { prisma } from '../../../lib/prisma.js';
import filterOperationsRoutes from '../../filter-operations/routes.js';
import superAdminRoutes from '../../super-admin/routes.js';
import { FoFixture } from '../../filter-operations/__tests__/support/fo-fixtures.js';
import { identifierService } from '../../assets/services/identifier.service.js';
import { instanceService } from '../../assets/services/instance.service.js';
import { filterService } from '../../assets/services/filter.service.js';
import { stageApprovalService } from '../../stage-approvals/service.js';
import { AHU_RUNNING_MESSAGE } from '../ahu-running-gate.js';

const fx = new FoFixture('AGTX');
let app: FastifyInstance;
let sa: { id: string; username: string };
let op: { id: string; username: string };
let opH: Record<string, string>;
let grant = '';
let B1 = ''; let FP = ''; let FP_BYP = ''; let CP = '';
const tagIds: string[] = [];
const createdNames: string[] = [];

const saCtx = () => ({ userId: sa.username, userSub: sa.id, userRole: 'SUPER_ADMIN', ipAddress: '127.0.0.1', userAgent: 'vitest', sessionId: 'agtx' });
const setAhu = (ahuId: string, state: 'ON' | 'OFF') => prisma.ahu.update({ where: { id: ahuId }, data: { runningState: state } });
const post = (url: string, payload: Record<string, unknown>) =>
  app.inject({ method: 'POST', url, headers: { ...opH, 'x-reauth-password': fx.password }, payload: { _currentPassword: fx.password, ...payload } });
const tape = async (id: string) => (await app.inject({ method: 'GET', url: `/api/filters/${id}/current-state`, headers: opH })).json().tapeVersion as number;
const auditCount = (where: Record<string, unknown>) => prisma.auditTrail.count({ where });

/** A fresh AHU (OFF) under B1 with one filter. */
async function scenario(label: string, fp = FP) {
  const ahu = await fx.node('AHU', `${label}AHU`, B1);
  const f = await fx.filter(label, ahu, fp);
  return { ahu, f };
}

/** The write was refused by the in-transaction check: 409 AHU_RUNNING naming the AHU. */
function expectRefusedInTx(err: unknown, ahuId: string) {
  expect(err).toMatchObject({ statusCode: 409, code: 'AHU_RUNNING', message: AHU_RUNNING_MESSAGE });
  expect(((err as { details?: { ahus?: Array<{ id: string }> } }).details?.ahus ?? []).map((a) => a.id)).toEqual([ahuId]);
}
async function refused(promise: Promise<unknown>, ahuId: string) {
  const err = await promise.then(() => null, (e) => e);
  expect(err, 'the write went through').not.toBeNull();
  expectRefusedInTx(err, ahuId);
}

beforeAll(async () => {
  app = await buildApp([
    { plugin: filterOperationsRoutes, prefix: '/api/filters' },
    { plugin: superAdminRoutes, prefix: '/api/super-admin' },
  ]);
  sa = await fx.user('sa', 'SUPER_ADMIN');
  const OP = await fx.role('OP', ['FILTER_OPERATE', 'FILTER_BYPASS', 'FILTER_RETIRE', 'FILTER_REPLACE', 'ASSET_READ']);
  op = await fx.user('op', OP);
  B1 = await fx.node('BLOCK', 'B1');
  ({ filterProfileId: FP, cleaningProfileId: CP } = await fx.pipeline({ name: 'TX', stages: ['WASH_IN', 'STORAGE_IN'] }, sa.id));
  ({ filterProfileId: FP_BYP } = await fx.pipeline({ name: 'TXB', stages: ['WASH_IN', 'STORAGE_IN'], flowMode: 'BYPASS_ENABLED' }, sa.id));
  opH = await fx.login(app, op.username);
  grant = await obtainOfflineGrant(app, opH.authorization.slice(7), fx.password);
}, 90_000);

afterAll(async () => {
  try {
    gate.blindPreCheck = false;
    if (tagIds.length) await prisma.assetIdentifier.deleteMany({ where: { id: { in: tagIds } } });
    await prisma.assetIdentifier.deleteMany({ where: { assetId: { in: fx.filterIds } } });
    if (createdNames.length) {
      const rows = await prisma.assetInstance.findMany({ where: { name: { in: createdNames } }, select: { id: true } });
      fx.filterIds.push(...rows.map((r) => r.id));
    }
    await fx.cleanup();
  } finally { await app?.close(); }
}, 90_000);

beforeEach(() => { internalErrors.length = 0; gate.blindPreCheck = true; });
afterEach(() => { gate.blindPreCheck = false; expect(internalErrors).toEqual([]); });

describe('RFID (identifier service): an AHU switched ON after the pre-check stops the write in its transaction', () => {
  it('assign: refused, no tag row, no ASSET_IDENTIFIER_CREATED row; with the AHU OFF the same assign works', async () => {
    const s = await scenario('RFA');
    const tag = `E2801160${randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase()}`;
    await setAhu(s.ahu, 'ON');
    await refused(identifierService.create({ assetId: s.f, identifierType: 'RFID', identifierValue: tag }, saCtx(), { reason: 'Tag fitted' }), s.ahu);
    expect(await prisma.assetIdentifier.count({ where: { assetId: s.f } })).toBe(0);
    expect(await auditCount({ action: 'ASSET_IDENTIFIER_CREATED', afterValue: { path: ['assetId'], equals: s.f } })).toBe(0);

    await setAhu(s.ahu, 'OFF');
    const row = await identifierService.create({ assetId: s.f, identifierType: 'RFID', identifierValue: tag }, saCtx(), { reason: 'Tag fitted' });
    tagIds.push(row.id);
    expect(await prisma.assetIdentifier.count({ where: { assetId: s.f } })).toBe(1);
  });

  it('remove: refused, the tag stays, no ASSET_IDENTIFIER_DELETED row', async () => {
    const s = await scenario('RFR');
    const tag = `E2801160${randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase()}`;
    const row = await identifierService.create({ assetId: s.f, identifierType: 'RFID', identifierValue: tag }, saCtx(), { reason: 'Tag fitted' });
    tagIds.push(row.id);
    await setAhu(s.ahu, 'ON');
    await refused(identifierService.delete(row.id, saCtx(), 'Tag damaged'), s.ahu);
    expect(await prisma.assetIdentifier.findUnique({ where: { id: row.id } })).not.toBeNull();
    expect(await auditCount({ action: 'ASSET_IDENTIFIER_DELETED', targetId: row.id })).toBe(0);
    await setAhu(s.ahu, 'OFF');
  });
});

describe('filters and hierarchy (instance / filter services)', () => {
  // AZ-01 (2026-12-10): the generic instance edit no longer takes a filter at all
  // (409 USE_FILTER_EDIT, whatever the AHU state). The one door that still moves a
  // filter is the Super Admin edit (Filters page / Filter Data Management), and its
  // in-transaction check is what this window tests.
  it('move a filter INTO an AHU that went ON (Super Admin edit, the one move door): refused in the transaction after the signature, parent unchanged, no audit row; OFF it moves', async () => {
    const s = await scenario('MVA');
    const target = await fx.node('AHU', 'MVBAHU', B1);
    await setAhu(target, 'ON');
    // The generic door refuses a filter before any AHU question.
    await expect(instanceService.update(s.f, { parentId: target }, saCtx(), { reason: 'Moved to the other AHU' }))
      .rejects.toMatchObject({ statusCode: 409, code: 'USE_FILTER_EDIT' });

    const saH = await fx.login(app, sa.username);
    const move = () => app.inject({
      method: 'PUT', url: `/api/super-admin/filter-data/filters/${s.f}`,
      headers: { ...saH, 'x-reauth-password': fx.password },
      payload: { _currentPassword: fx.password, _changeReason: 'Moved to the other AHU', ahuId: target },
    });
    const since = new Date();
    const res = await move();
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json()).toMatchObject({ error: 'AHU_RUNNING', message: AHU_RUNNING_MESSAGE });
    expect((res.json().details?.ahus ?? []).map((a: { id: string }) => a.id)).toEqual([target]);
    // The pre-check was blind, so the signature was given: the refusal is the
    // transaction's own check, not the one before the password.
    expect(await auditCount({ action: 'REAUTH_SUCCESS', userId: sa.username, timestamp: { gte: since } })).toBe(1);
    expect((await prisma.filter.findUnique({ where: { id: s.f } }))!.ahuId).toBe(s.ahu);
    expect((await prisma.assetInstance.findUnique({ where: { id: s.f } }))!.parentId).toBe(s.ahu);
    expect(await auditCount({ action: { in: ['ASSET_UPDATED', 'MANUAL_RECORD_UPDATED'] }, targetId: s.f })).toBe(0);

    await setAhu(target, 'OFF');
    const ok = await move();
    expect(ok.statusCode, ok.body).toBe(200);
    expect((await prisma.filter.findUnique({ where: { id: s.f } }))!.ahuId).toBe(target);
    expect((await prisma.assetInstance.findUnique({ where: { id: s.f } }))!.parentId).toBe(target);
    expect(await auditCount({ action: 'MANUAL_RECORD_UPDATED', targetId: s.f })).toBe(1);
  });

  // A filter's status itself is lifecycle-owned (409 FILTER_STATUS_LIFECYCLE_OWNED
  // for any other value), so PATCH /status on a filter can only restate it — the
  // AHU gate still covers that write, as the route's pre-check does.
  it('status write on a filter of an ON AHU: refused, no ASSET_STATUS_CHANGED row; OFF it writes in one transaction', async () => {
    const s = await scenario('STS');
    const current = (await prisma.assetInstance.findUnique({ where: { id: s.f } }))!.status!;
    await setAhu(s.ahu, 'ON');
    await refused(instanceService.changeStatus(s.f, current, saCtx(), 'Status confirmed'), s.ahu);
    expect(await auditCount({ action: 'ASSET_STATUS_CHANGED', targetId: s.f })).toBe(0);

    await setAhu(s.ahu, 'OFF');
    const changed = await instanceService.changeStatus(s.f, current, saCtx(), 'Status confirmed');
    expect(changed.status).toBe(current);
    // The typed row follows through the mirror in the same transaction.
    expect((await prisma.filter.findUnique({ where: { id: s.f } }))!.status).toBe(current);
    expect(await auditCount({ action: 'ASSET_STATUS_CHANGED', targetId: s.f })).toBe(1);
  });

  it('status change of an AHU itself (rename / status edits of hierarchy nodes are not gated): goes through while ON', async () => {
    const s = await scenario('STA');
    await setAhu(s.ahu, 'ON');
    const changed = await instanceService.changeStatus(s.ahu, 'Maintenance', saCtx(), 'AHU under maintenance');
    expect(changed.status).toBe('Maintenance');
    expect((await prisma.ahu.findUnique({ where: { id: s.ahu } }))!.status).toBe('Maintenance');
    await setAhu(s.ahu, 'OFF');
  });

  it('delete a filter of an ON AHU, and delete an ON AHU (cascade): refused, nothing deactivated', async () => {
    const s = await scenario('DEL');
    await setAhu(s.ahu, 'ON');
    await refused(instanceService.delete(s.f, saCtx(), { reason: 'Remove this filter' }), s.ahu);
    await refused(instanceService.delete(s.ahu, saCtx(), { reason: 'Remove this AHU' }), s.ahu);
    const rows = await prisma.assetInstance.findMany({ where: { id: { in: [s.f, s.ahu] } }, select: { isActive: true } });
    expect(rows.every((r) => r.isActive)).toBe(true);
    expect(await auditCount({ action: 'ASSET_DELETED', targetId: { in: [s.f, s.ahu] } })).toBe(0);
    await setAhu(s.ahu, 'OFF');
  });

  it('create a filter under an ON AHU: refused, no row', async () => {
    const s = await scenario('CRT');
    const name = fx.name('CRTNEW');
    createdNames.push(name);
    await setAhu(s.ahu, 'ON');
    await refused(instanceService.create({ name, templateId: await fx.template('FILTER'), parentId: s.ahu }, saCtx()), s.ahu);
    expect(await prisma.assetInstance.count({ where: { name } })).toBe(0);
    await setAhu(s.ahu, 'OFF');
  });

  it('typed filter edit and soft delete (hierarchy routes, resubmit): refused, nothing changed', async () => {
    const s = await scenario('TYP');
    const name = (await prisma.assetInstance.findUnique({ where: { id: s.f } }))!.name;
    await setAhu(s.ahu, 'ON');
    await refused(filterService.update(s.f, { name: `${name}-X` }, saCtx(), { reason: 'Rename the filter' }), s.ahu);
    await refused(filterService.softDelete(s.f, saCtx(), { reason: 'Remove the filter' }), s.ahu);
    const row = await prisma.assetInstance.findUnique({ where: { id: s.f } });
    expect(row).toMatchObject({ name, isActive: true });
    await setAhu(s.ahu, 'OFF');
  });
});

describe('the cleaning path (routes; pre-check blind, in-transaction check real)', () => {
  /** A filter mid-cycle at WASH_IN, AHU OFF. */
  async function midCycle(label: string, fp = FP) {
    const s = await scenario(label, fp);
    gate.blindPreCheck = false;
    expect((await post(`/api/filters/${s.f}/start-cycle`, { cleaningReasonKey: 'ROUTINE' })).statusCode).toBe(201);
    expect((await post(`/api/filters/${s.f}/advance`, { targetState: 'WASH_IN', remarks: 'Washed per SOP', tapeVersion: await tape(s.f) })).statusCode).toBe(200);
    gate.blindPreCheck = true;
    return s;
  }
  const events = (f: string, where: Record<string, unknown>) => prisma.filterEvent.count({ where: { filterId: f, ...where } });

  it('advance: refused, the filter stays at WASH_IN, no event, no STATE_TRANSITION row', async () => {
    const s = await midCycle('ADV');
    await setAhu(s.ahu, 'ON');
    const res = await post(`/api/filters/${s.f}/advance`, { targetState: 'STORAGE_IN', remarks: 'Stored', tapeVersion: await tape(s.f) });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json()).toMatchObject({ error: 'AHU_RUNNING', message: AHU_RUNNING_MESSAGE });
    expect((await prisma.filterDetails.findUnique({ where: { assetInstanceId: s.f } }))!.currentLifecycleState).toBe('WASH_IN');
    expect(await events(s.f, { toState: 'STORAGE_IN' })).toBe(0);
    expect(await auditCount({ action: 'STATE_TRANSITION', targetId: s.f, afterValue: { path: ['state'], equals: 'STORAGE_IN' } })).toBe(0);
    await setAhu(s.ahu, 'OFF');
  });

  it('terminate and bypass: refused, the cycle stays IN_PROGRESS', async () => {
    const s = await midCycle('TRM', FP_BYP);
    await setAhu(s.ahu, 'ON');
    const term = await post(`/api/filters/${s.f}/terminate-cycle`, { justification: 'Wrong filter scanned in', tapeVersion: await tape(s.f) });
    expect([term.statusCode, term.json().error]).toEqual([409, 'AHU_RUNNING']);
    const byp = await post(`/api/filters/${s.f}/bypass`, { targetState: 'STORAGE_IN', justification: 'Wash out not needed today', tapeVersion: await tape(s.f) });
    expect([byp.statusCode, byp.json().error]).toEqual([409, 'AHU_RUNNING']);
    expect(await prisma.cleaningCycle.count({ where: { filterId: s.f, status: 'IN_PROGRESS' } })).toBe(1);
    expect(await events(s.f, { eventType: { in: ['CYCLE_TERMINATED', 'BYPASS_DEVIATION'] } })).toBe(0);
    await setAhu(s.ahu, 'OFF');
  });

  it('retire and replace: refused, the filter stays Active and its cycle running', async () => {
    const s = await midCycle('RET');
    await setAhu(s.ahu, 'ON');
    const ret = await post(`/api/filters/${s.f}/retire`, { remarks: 'End of life' });
    expect([ret.statusCode, ret.json().error]).toEqual([409, 'AHU_RUNNING']);
    const rep = await post(`/api/filters/${s.f}/replace`, { remarks: 'Swap for a new one' });
    expect([rep.statusCode, rep.json().error]).toEqual([409, 'AHU_RUNNING']);
    expect((await prisma.assetInstance.findUnique({ where: { id: s.f } }))).toMatchObject({ status: 'Active', isActive: true, parentId: s.ahu });
    expect(await prisma.cleaningCycle.count({ where: { filterId: s.f, status: 'IN_PROGRESS' } })).toBe(1);
    expect(await auditCount({ action: { in: ['FILTER_RETIRED', 'FILTER_REPLACED'] }, targetId: s.f })).toBe(0);
    await setAhu(s.ahu, 'OFF');
  });

  it('an offline replay in the same window is still applied (exempt)', async () => {
    const s = await midCycle('RPL');
    await setAhu(s.ahu, 'ON');
    const res = await app.inject({
      method: 'POST', url: `/api/filters/${s.f}/advance`, headers: { ...opH, 'x-offline-replay-token': grant },
      payload: { offlinePerformedAt: new Date().toISOString(), clientOpId: randomUUID(), tapeVersion: await tape(s.f), targetState: 'STORAGE_IN', remarks: 'Stored offline' },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(await events(s.f, { toState: 'STORAGE_IN' })).toBe(1);
    await setAhu(s.ahu, 'OFF');
  });
});

describe('stage-approval decisions', () => {
  it('approve and reject of a filter whose AHU went ON: refused in the transaction, the approval stays PENDING', async () => {
    const s = await scenario('SAP');
    const cycle = await fx.rawCycle(s.f, CP, { status: 'IN_PROGRESS', completedAt: null });
    await prisma.filterDetails.update({ where: { assetInstanceId: s.f }, data: { currentCycleId: cycle.id, currentLifecycleState: 'WASH_OUT' } });
    const approval = await prisma.cleaningStageApproval.create({
      data: { cycleId: cycle.id, filterId: s.f, stageKey: 'WASH_OUT', approverRole: 'SUPER_ADMIN', rejectToStateKey: 'WASH_IN', detailsSnapshot: {}, requestedBy: op.id, requestedByName: op.username },
    });
    await setAhu(s.ahu, 'ON');
    await refused(stageApprovalService.approve(saCtx(), approval.id, 'Released'), s.ahu);
    await refused(stageApprovalService.reject(saCtx(), approval.id, 'Rewash it'), s.ahu);
    expect((await prisma.cleaningStageApproval.findUnique({ where: { id: approval.id } }))!.status).toBe('PENDING');
    expect((await prisma.filterDetails.findUnique({ where: { assetInstanceId: s.f } }))!.currentLifecycleState).toBe('WASH_OUT');
    await setAhu(s.ahu, 'OFF');
    await prisma.cleaningStageApproval.delete({ where: { id: approval.id } });
  });
});
