/**
 * DB-12 deletes (security audit 2026-12-10; operator 2026-12-12 "Refuse them"): the Filter Data
 * Management deletes that left history pointing to a record that no longer exists, or destroyed that
 * history with the record, are REFUSED while history points to the record (lib/history-links.ts,
 * modules/super-admin/history-gates.ts). The PM schedule delete is covered in
 * e2e/pm-schedules-crud-routes.test.ts.
 *
 * Each delete is held to three things:
 *  1. refused with 409 HAS_HISTORY, `blockers` counted per kind, BEFORE the signature (no REAUTH_* row,
 *     D03-09), and nothing changed;
 *  2. the same check again inside the transaction: with the first check made blind (as if the history
 *     was written in between), the delete is still refused after the signature and nothing changed;
 *  3. control: with no history the delete goes through, audited.
 * On the old code every refusal below was a 200 that deleted the record (and its cycles, filter
 * events, tag with it), or a 400 DELETE_FAILED for a PM visit with an execution record.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';

const blind = vi.hoisted(() => ({ preCheck: false }));
vi.mock('../lib/history-links.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/history-links.js')>();
  const { prisma: client } = await import('../lib/prisma.js');
  return {
    ...actual,
    // The first check runs on the shared client (or none); the second on the transaction.
    assertNoHistoryLinks: async (...args: Parameters<typeof actual.assertNoHistoryLinks>) =>
      blind.preCheck && (args[3] === undefined || args[3] === client) ? undefined : actual.assertNoHistoryLinks(...args),
  };
});

import { buildApp } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import { auditLog } from '../lib/audit.js';
import { dateRangeGuard } from '../lib/date-range-guard.js';
import superAdminRoutes from '../modules/super-admin/routes.js';
import { FoFixture } from '../modules/filter-operations/__tests__/support/fo-fixtures.js';

const fx = new FoFixture('DB12D');
const REASON = 'DB-12 delete refusal check';
let app: FastifyInstance;
let sa: { id: string; username: string };
let saH: Record<string, string>;
let B1 = ''; let CP = '';
const startedAt = new Date();
const executionIds: string[] = [];
const deviationIds: string[] = [];

const send = (method: 'POST' | 'DELETE', url: string, payload: Record<string, unknown> = {}) =>
  app.inject({ method, url: `/api/super-admin${url}`, headers: { ...saH, 'x-reauth-password': fx.password }, payload: { _changeReason: REASON, ...payload } });

const reauthRows = () => prisma.auditTrail.count({
  where: { userId: sa.username, timestamp: { gte: startedAt }, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } },
});

/** Answer, signature count before/after, and the refusal's shape. */
async function expectRefused(call: () => Promise<Awaited<ReturnType<typeof send>>>, blockers: Record<string, number>, opts: { signed: boolean }) {
  const before = await reauthRows();
  const res = await call();
  expect(res.statusCode, res.body).toBe(409);
  const body = res.json();
  expect(body.error).toBe('HAS_HISTORY');
  expect(body.blockers).toEqual(blockers);
  expect(body.message).toMatch(/cannot be (deleted|unretired)/);
  // Refused before the signature: no password asked, no REAUTH_* row. Refused in the
  // transaction: the signature happened (one row), the delete did not.
  expect(await reauthRows()).toBe(before + (opts.signed ? 1 : 0));
  return body as { message: string };
}

async function filterUnder(label: string) {
  const ahu = await fx.node('AHU', `${label}AHU`, B1);
  const f = await fx.filter(label, ahu, null);
  return { ahu, f };
}

async function retired(label: string, preRetireParentId: string | null) {
  const { ahu, f } = await filterUnder(label);
  await prisma.assetInstance.update({
    where: { id: f },
    data: { status: 'Retired', isActive: false, parentId: null, customAttributes: preRetireParentId ? { _preRetireParentId: preRetireParentId } : {} },
  });
  return { ahu, f };
}

beforeAll(async () => {
  app = await buildApp([
    { prefix: '/api/super-admin', plugin: async (a) => { a.addHook('preHandler', dateRangeGuard); await a.register(superAdminRoutes); } },
  ]);
  sa = await fx.user('sa', 'SUPER_ADMIN');
  B1 = await fx.node('BLOCK', 'B1');
  ({ cleaningProfileId: CP } = await fx.pipeline({ name: 'DB12D', stages: ['WASH_IN', 'WASH_OUT'] }, sa.id));
  saH = await fx.login(app, sa.username);
}, 90_000);

afterEach(() => { blind.preCheck = false; });

afterAll(async () => {
  try {
    await prisma.pmExecution.deleteMany({ where: { id: { in: executionIds } } });
    await prisma.deviation.deleteMany({ where: { id: { in: deviationIds } } });
    await prisma.cleaningCycle.updateMany({ where: { pmScheduleEntryId: { not: null }, filterId: { in: fx.filterIds } }, data: { pmScheduleEntryId: null } });
    await fx.cleanup();
  } finally {
    await app?.close();
  }
}, 90_000);

describe('DELETE /data/cleaning-cycles/:id', () => {
  it('a cycle with its own filter events: refused before the signature, cycle and events kept', async () => {
    const { f } = await filterUnder('CEV');
    const c = await fx.rawCycle(f, CP);
    for (const toState of ['WASH_IN', 'WASH_OUT']) await fx.rawEvent({ filterId: f, cycleId: c.id, eventType: 'STATE_TRANSITION', toState, performedBy: sa.id });
    const body = await expectRefused(() => send('DELETE', `/data/cleaning-cycles/${c.id}`), { events: 2 }, { signed: false });
    expect(body.message).toContain(`Cleaning cycle ${c.cycleCode} cannot be deleted — it still has 2 filter events.`);
    expect(await prisma.cleaningCycle.count({ where: { id: c.id } })).toBe(1);
    expect(await prisma.filterEvent.count({ where: { cycleId: c.id } })).toBe(2);
    expect(await prisma.auditTrail.count({ where: { action: 'MANUAL_RECORD_DELETED', targetId: c.id } })).toBe(0);
  });

  it('a cycle with a stage approval: refused, the approval left as it was', async () => {
    const { f } = await filterUnder('CAP');
    const c = await fx.rawCycle(f, CP);
    const a = await prisma.cleaningStageApproval.create({
      data: { cycleId: c.id, filterId: f, stageKey: 'WASH_OUT', approverRole: 'SUPER_ADMIN', rejectToStateKey: 'WASH_IN', detailsSnapshot: {}, requestedBy: sa.id, requestedByName: sa.username },
    });
    await expectRefused(() => send('DELETE', `/data/cleaning-cycles/${c.id}`), { stageApprovals: 1 }, { signed: false });
    expect(await prisma.cleaningStageApproval.findUnique({ where: { id: a.id } })).toMatchObject({ status: 'PENDING' });
  });

  it('history written after the first check is caught in the transaction (signed, nothing deleted)', async () => {
    const { f } = await filterUnder('CTX');
    const c = await fx.rawCycle(f, CP);
    await fx.rawEvent({ filterId: f, cycleId: c.id, eventType: 'STATE_TRANSITION', toState: 'WASH_IN', performedBy: sa.id });
    blind.preCheck = true;
    await expectRefused(() => send('DELETE', `/data/cleaning-cycles/${c.id}`), { events: 1 }, { signed: true });
    expect(await prisma.cleaningCycle.count({ where: { id: c.id } })).toBe(1);
    expect(await prisma.auditTrail.count({ where: { action: 'MANUAL_RECORD_DELETED', targetId: c.id } })).toBe(0);
  });

  it('control: a cycle with no history is deleted and audited', async () => {
    const { f } = await filterUnder('COK');
    const c = await fx.rawCycle(f, CP);
    const res = await send('DELETE', `/data/cleaning-cycles/${c.id}`);
    expect(res.statusCode, res.body).toBe(200);
    expect(await prisma.cleaningCycle.count({ where: { id: c.id } })).toBe(0);
    expect(await prisma.auditTrail.count({ where: { action: 'MANUAL_RECORD_DELETED', targetId: c.id } })).toBe(1);
  });
});

describe('DELETE /data/pm-entries/:id (PM visit)', () => {
  async function visitWithHistory(label: string) {
    const ahu = await fx.node('AHU', `${label}AHU`, B1);
    const { entryId } = await fx.overduePm(ahu, sa.id);
    const ex = await prisma.pmExecution.create({ data: { scheduleEntryId: entryId, entityId: ahu } });
    executionIds.push(ex.id);
    const today = new Date();
    const dev = await prisma.deviation.create({
      data: { pmScheduleEntryId: entryId, ahuId: ahu, ahuName: label, scheduledDate: today, windowEnd: today, overdueDaysAtOpen: 3 },
    });
    deviationIds.push(dev.id);
    const f = await fx.filter(`${label}F`, ahu, null);
    const c = await fx.rawCycle(f, CP);
    await prisma.cleaningCycle.update({ where: { id: c.id }, data: { pmScheduleEntryId: entryId } });
    return entryId;
  }

  it('a visit with an execution record, a deviation and a cleaning cycle: refused before the signature', async () => {
    const entryId = await visitWithHistory('PV');
    const body = await expectRefused(() => send('DELETE', `/data/pm-entries/${entryId}`), { cycles: 1, deviations: 1, pmExecutions: 1 }, { signed: false });
    expect(body.message).toMatch(/^The PM visit of .+ cannot be deleted — it still has 1 cleaning cycle, 1 deviation, 1 PM execution record\./);
    expect(await prisma.pmScheduleEntry.count({ where: { id: entryId } })).toBe(1);
  });

  it('caught again in the transaction', async () => {
    const entryId = await visitWithHistory('PVT');
    blind.preCheck = true;
    await expectRefused(() => send('DELETE', `/data/pm-entries/${entryId}`), { cycles: 1, deviations: 1, pmExecutions: 1 }, { signed: true });
    expect(await prisma.pmScheduleEntry.count({ where: { id: entryId } })).toBe(1);
    expect(await prisma.auditTrail.count({ where: { action: 'MANUAL_RECORD_DELETED', targetId: entryId } })).toBe(0);
  });

  it('control: a visit with no history is deleted', async () => {
    const ahu = await fx.node('AHU', 'PVOKAHU', B1);
    const { entryId } = await fx.overduePm(ahu, sa.id);
    const res = await send('DELETE', `/data/pm-entries/${entryId}`);
    expect(res.statusCode, res.body).toBe(200);
    expect(await prisma.pmScheduleEntry.count({ where: { id: entryId } })).toBe(0);
  });
});

describe('DELETE /filter-data/retirements/:id (retired filter)', () => {
  it('kinds the 2026-08-27 refusal did not count (a stage approval, a block change request) now refuse it, before the signature', async () => {
    const { f, ahu } = await retired('RS', null);
    const c = await fx.rawCycle(f, CP);
    await prisma.cleaningStageApproval.create({
      data: { cycleId: c.id, filterId: f, stageKey: 'WASH_OUT', approverRole: 'SUPER_ADMIN', rejectToStateKey: 'WASH_IN', detailsSnapshot: {}, requestedBy: sa.id, requestedByName: sa.username },
    });
    await fx.blockChange(f, B1, ahu, sa.id);
    const body = await expectRefused(() => send('DELETE', `/filter-data/retirements/${f}`), { cycles: 1, stageApprovals: 1, blockChangeRequests: 1 }, { signed: false });
    expect(body.message).toContain('it still has 1 cleaning cycle, 1 stage approval, 1 block change request. Delete or reassign those first, or use Unretire instead.');
    expect(await prisma.assetInstance.count({ where: { id: f } })).toBe(1);
  });

  it('caught again in the transaction', async () => {
    const { f, ahu } = await retired('RST', null);
    await fx.blockChange(f, B1, ahu, sa.id);
    blind.preCheck = true;
    await expectRefused(() => send('DELETE', `/filter-data/retirements/${f}`), { blockChangeRequests: 1 }, { signed: true });
    expect(await prisma.assetInstance.count({ where: { id: f } })).toBe(1);
    expect(await prisma.auditTrail.count({ where: { action: 'MANUAL_RECORD_DELETED', targetId: f } })).toBe(0);
  });

  it('control: a retired filter with no history is deleted', async () => {
    const { f } = await retired('ROK', null);
    const res = await send('DELETE', `/filter-data/retirements/${f}`);
    expect(res.statusCode, res.body).toBe(200);
    expect(await prisma.assetInstance.count({ where: { id: f } })).toBe(0);
  });
});

describe('POST /filter-data/retirements/:id/unretire (deletes the replacement filter)', () => {
  async function replaced(label: string, withHistory: boolean) {
    const ahu = await fx.node('AHU', `${label}AHU`, B1);
    const { f: old } = await retired(label, ahu);
    const repl = await fx.filter(`${label}R`, ahu, null);
    if (withHistory) {
      const c = await fx.rawCycle(repl, CP);
      await fx.rawEvent({ filterId: repl, cycleId: c.id, eventType: 'STATE_TRANSITION', toState: 'WASH_IN', performedBy: sa.id });
      await prisma.assetIdentifier.create({ data: { assetId: repl, identifierType: 'RFID', identifierValue: `${fx.tag}-${label}-TAG` } });
    }
    await auditLog({
      userId: sa.username, userName: sa.username, userRole: 'SUPER_ADMIN', action: 'FILTER_REPLACED', targetType: 'filter', targetId: old,
      afterValue: { oldFilterId: old, newFilterId: repl },
    });
    return { old, repl };
  }

  it('a replacement with cycles, filter events and a tag: refused before the signature, nothing changed', async () => {
    const { old, repl } = await replaced('UH', true);
    const replName = (await prisma.assetInstance.findUniqueOrThrow({ where: { id: repl } })).name;
    const body = await expectRefused(() => send('POST', `/filter-data/retirements/${old}/unretire`), { cycles: 1, events: 1, identifiers: 1 }, { signed: false });
    expect(body.message).toContain(`Unretire deletes its replacement filter "${replName}", which still has 1 cleaning cycle, 1 filter event, 1 RFID/identifier tag.`);
    expect((await prisma.assetInstance.findUniqueOrThrow({ where: { id: old } })).status).toBe('Retired');
    expect(await prisma.assetInstance.count({ where: { id: repl } })).toBe(1);
    expect(await prisma.cleaningCycle.count({ where: { filterId: repl } })).toBe(1);
    expect(await prisma.assetIdentifier.count({ where: { assetId: repl } })).toBe(1);
  });

  it('caught again in the transaction', async () => {
    const { old, repl } = await replaced('UHT', true);
    blind.preCheck = true;
    await expectRefused(() => send('POST', `/filter-data/retirements/${old}/unretire`), { cycles: 1, events: 1, identifiers: 1 }, { signed: true });
    expect((await prisma.assetInstance.findUniqueOrThrow({ where: { id: old } })).status).toBe('Retired');
    expect(await prisma.assetInstance.count({ where: { id: repl } })).toBe(1);
  });

  it('control: a replacement with no history is deleted, the filter restored, audited with the replacement named', async () => {
    const { old, repl } = await replaced('UOK', false);
    const replName = (await prisma.assetInstance.findUniqueOrThrow({ where: { id: repl } })).name;
    const res = await send('POST', `/filter-data/retirements/${old}/unretire`);
    expect(res.statusCode, res.body).toBe(200);
    expect((await prisma.assetInstance.findUniqueOrThrow({ where: { id: old } })).status).toBe('Active');
    expect(await prisma.assetInstance.count({ where: { id: repl } })).toBe(0);
    const row = await prisma.auditTrail.findFirstOrThrow({ where: { action: 'MANUAL_RECORD_UPDATED', targetId: old }, orderBy: { chainPosition: 'desc' } });
    expect((row.afterValue as any)._sideEffects.replacementFilterDeleted).toEqual({ replacementFilterId: repl, name: replName });
  });
});
