/**
 * An APPROVED filter edited under approved-record-edit = REAPPROVE (DECISIONS #58) goes back to pending review and
 * cannot be cleaned or replaced until it is approved again. It STILL belongs to its AHU meanwhile (operator decision
 * 2026-12-07, "Keep counting it"): PM visits, replacement rows, FCR and the AHU completion check keep waiting for it,
 * and re-approval never moves its place in the AHU (in_service_since), so it never becomes a "new" filter.
 *
 * Before this, the counted-filter rule (COUNTED_FILTER_WHERE) took APPROVED filters only and a filter's join time was
 * its latest approvedAt: cleaning the OTHER filters completed the visit — a PM visit recorded as done although one of
 * its filters was never cleaned — and after re-approval the filter counted as one added later.
 *
 * Against the real database through the service functions; own users, hierarchy and rows (pm-fixtures.ts).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../../../lib/prisma.js';
import { toDateColumnDay } from '../../../lib/date-range-guard.js';
import type { RequestContext } from '../../../types/context.js';
import { settlePmVisits, resolvePmReasonKeys } from '../pm-shared.js';
import { evaluateEntries } from '../../replacement-schedule/service.js';
import { loadCountedFilters as loadAhuGateFilters } from '../../filter-operations/ahu-completion-gate.js';
import { editFilter, reviewFilters, approveFilters } from '../../assets/filter-approval.service.js';
import { PmFixture, installConfigOverrides, defaultPmConfig, DAY, type ConfigOverrides } from './pm-fixtures.js';

const fx = new PmFixture('EFC');
let cfg: ConfigOverrides;
let T: Date;
const u: Record<string, { id: string; username: string; role: string }> = {};
const ctx = (k: string): RequestContext => ({
  userId: u[k].username, userSub: u[k].id, userRole: u[k].role, ipAddress: '127.0.0.1', userAgent: 'vitest', sessionId: 'efc-suite',
});
const REASON = 'Corrected after the site survey';
const OPEN = { workflowEnabled: true, uploadRole: '', reviewRole: '', approvalRole: '' };
const replacementRows: string[] = [];
const replacementSchedules: string[] = [];

/** An AHU with two approved filters, A and B. */
async function ahuWithTwo(key: string) {
  const ahuId = await fx.instance('AHU', key);
  const a = await fx.filter(`${key}-A`, ahuId);
  const b = await fx.filter(`${key}-B`, ahuId);
  return { ahuId, a, b };
}

async function editAndHold(filterId: string) {
  const name = (await prisma.assetInstance.findUniqueOrThrow({ where: { id: filterId } })).name;
  await editFilter(ctx('ed'), filterId, { name: `${name}-E` }, REASON);
  expect(await prisma.assetInstance.findUniqueOrThrow({ where: { id: filterId } }))
    .toMatchObject({ approvalStatus: 'PENDING_REVIEW', editedAfterApproval: true });
}

async function reapprove(filterId: string) {
  await reviewFilters(ctx('rv'), [filterId], 'Details checked');
  await approveFilters(ctx('ap'), [filterId], 'Approved after the change');
  expect(await prisma.assetInstance.findUniqueOrThrow({ where: { id: filterId } }))
    .toMatchObject({ approvalStatus: 'APPROVED', editedAfterApproval: false });
}

const pmClean = (filterId: string, at: Date) =>
  fx.cycle(filterId, u.sa.id, { status: 'COMPLETED', startedAt: new Date(at.getTime() - 3_600_000), completedAt: at });

async function settle(entryId: string, ahuId: string) {
  const e = await prisma.pmScheduleEntry.findUniqueOrThrow({ where: { id: entryId } });
  const p = (await settlePmVisits([{ id: e.id, ahuId, windowStart: e.windowStart, windowEnd: e.windowEnd }], await resolvePmReasonKeys())).get(entryId)!;
  return { completedAt: p.completedAt, members: p.members.map((m) => m.id).sort() };
}

beforeAll(async () => {
  T = toDateColumnDay(new Date());
  const notifyRole = await fx.role('NOTE', ['DASHBOARD_VIEW']);
  cfg = installConfigOverrides({
    ...defaultPmConfig(notifyRole),
    'filter-approval': OPEN,
    'replacement-schedule-approval': OPEN,
    'approved-record-edit': { mode: 'REAPPROVE' },
  });
  void cfg;
  const R = await fx.role('ED', ['PM_READ']);
  u.sa = await fx.user('sa', 'SUPER_ADMIN');
  u.ed = { ...(await fx.user('ed', R)), role: R };
  u.rv = { ...(await fx.user('rv', R)), role: R };
  u.ap = { ...(await fx.user('ap', R)), role: R };
}, 60_000);

afterAll(async () => {
  await prisma.qualityNotification.deleteMany({ where: { performedBy: { in: Object.values(u).map((x) => x.id) } } }).catch(() => undefined);
  await prisma.replacementScheduleEntry.deleteMany({ where: { id: { in: replacementRows } } });
  await prisma.replacementSchedule.deleteMany({ where: { id: { in: replacementSchedules } } });
  await fx.cleanup();
}, 60_000);

describe('a filter waiting for re-approval after an edit still counts for its AHU (operator 2026-12-07)', () => {
  it('open PM visit: cleaning the other filter does not complete it; after re-approval it still waits for the edited one', async () => {
    const { ahuId, a, b } = await ahuWithTwo('PM-OPEN');
    const s = await fx.schedule(ahuId, T.getUTCFullYear(), u.sa.id, [{ plannedDate: T, toleranceDays: 3 }]);
    const entryId = s.entryIds[0];
    await editAndHold(b);
    await pmClean(a, new Date());
    let p = await settle(entryId, ahuId);
    expect(p.members).toEqual([a, b].sort());
    expect(p.completedAt).toBeNull();

    await reapprove(b);
    p = await settle(entryId, ahuId);
    expect(p.members).toEqual([a, b].sort()); // its place keeps its original date: not a filter "added" now
    expect(p.completedAt).toBeNull();

    const bDone = new Date(Date.now() + 1000);
    await pmClean(b, bDone);
    p = await settle(entryId, ahuId);
    expect(p.completedAt?.getTime()).toBe(bDone.getTime());
  });

  it('overdue PM visit: the edited filter stays a member; the other filter alone never completes it', async () => {
    const { ahuId, a, b } = await ahuWithTwo('PM-LATE');
    const s = await fx.schedule(ahuId, T.getUTCFullYear(), u.sa.id, [{ plannedDate: new Date(T.getTime() - 10 * DAY), toleranceDays: 2 }]);
    const entryId = s.entryIds[0];
    await editAndHold(b);
    await pmClean(a, new Date());
    let p = await settle(entryId, ahuId);
    expect(p.members).toEqual([a, b].sort());
    expect(p.completedAt).toBeNull();
    await reapprove(b);
    p = await settle(entryId, ahuId);
    expect(p.members).toEqual([a, b].sort());
    expect(p.completedAt).toBeNull();
  });

  it('replacement row and the AHU completion check keep the edited filter while it waits and after re-approval', async () => {
    const { ahuId, a, b } = await ahuWithTwo('RP');
    const sch = await prisma.replacementSchedule.create({ data: { uploadedBy: u.sa.id, uploadedByName: u.sa.username, fileName: `${fx.tag}.xlsx` } });
    replacementSchedules.push(sch.id);
    const planned = new Date(T.getTime() + 2 * DAY);
    const row = await prisma.replacementScheduleEntry.create({
      data: {
        scheduleId: sch.id, ahuId, ahuName: 'RP', qty: 2, scheduleDate: planned, toleranceDays: 3,
        windowStart: new Date(planned.getTime() - 3 * DAY), windowEnd: new Date(planned.getTime() + 3 * DAY), approvalStatus: 'APPROVED',
      },
    });
    replacementRows.push(row.id);
    const qty = async () => {
      const e = await prisma.replacementScheduleEntry.findUniqueOrThrow({ where: { id: row.id } });
      const p = (await evaluateEntries([e as any])).get(row.id)!;
      return { currentQty: p.currentQty, members: [...p.memberFilterIds].sort() };
    };
    expect(await qty()).toEqual({ currentQty: 2, members: [a, b].sort() });
    await editAndHold(b);
    expect(await qty()).toEqual({ currentQty: 2, members: [a, b].sort() });
    expect((await loadAhuGateFilters(ahuId)).map((f) => f.id).sort()).toEqual([a, b].sort());
    await reapprove(b);
    expect(await qty()).toEqual({ currentQty: 2, members: [a, b].sort() });
  });

  it('a filter that was never approved (a new one waiting for review) is still not counted', async () => {
    const ahuId = await fx.instance('AHU', 'NEW');
    const a = await fx.filter('NEW-A', ahuId);
    const fresh = await fx.filter('NEW-B', ahuId);
    await prisma.assetInstance.update({ where: { id: fresh }, data: { approvalStatus: 'PENDING_REVIEW' } });
    expect((await loadAhuGateFilters(ahuId)).map((f) => f.id)).toEqual([a]);
  });
});
