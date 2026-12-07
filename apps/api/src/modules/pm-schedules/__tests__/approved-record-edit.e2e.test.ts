/**
 * Editing APPROVED records (operator 2026-12-07, DECISIONS #58, tasks/EDIT-APPROVED-RECORDS-PLAN.md).
 *
 * One setting, approved-record-edit.mode, for approved PM visits, replacement schedule rows and filters:
 *  - NOT_EDITABLE: refused, 409 APPROVED_RECORD_NOT_EDITABLE, nothing written;
 *  - REAPPROVE (default): the record takes the new values, goes back to the first step of its workflow
 *    (review), is flagged edited_after_approval, is audited APPROVED_RECORD_CHANGED, and is approved again
 *    through the normal review + approval by OTHER people (the flag is then cleared);
 *  - DIRECT: the record takes the new values and stays APPROVED.
 * A record with work done on it cannot be edited (409 APPROVED_RECORD_WORK_DONE): a PM visit written off,
 * a replacement row with a filter replaced, a filter with a cleaning cycle in progress.
 *
 * Against the real database through the service functions (the routes call the same assert first,
 * before the signature). Own users, hierarchy and rows (pm-fixtures.ts); config served in-process.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../../../lib/prisma.js';
import { toDateColumnDay } from '../../../lib/date-range-guard.js';
import type { RequestContext } from '../../../types/context.js';
import { editApprovedEntry, reviewEntries, approveEntries } from '../pm-approval.js';
import * as replacementWf from '../../replacement-schedule/workflow.js';
import { editFilter, reviewFilters, approveFilters } from '../../assets/filter-approval.service.js';
import { PmFixture, installConfigOverrides, defaultPmConfig, iso, DAY, type ConfigOverrides } from './pm-fixtures.js';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../../e2e/test-helper.js';
import pmScheduleRoutes from '../routes.js';
import replacementScheduleRoutes from '../../replacement-schedule/routes.js';
import hierarchyRoutes from '../../hierarchy/routes.js';

const fx = new PmFixture('ARE');
let cfg: ConfigOverrides;
let T: Date;
const day = (offset: number) => new Date(T.getTime() + offset * DAY);
const u: Record<string, { id: string; username: string; role: string }> = {};
const ctx = (k: string): RequestContext => ({
  userId: u[k].username, userSub: u[k].id, userRole: u[k].role, ipAddress: '127.0.0.1', userAgent: 'vitest', sessionId: 'are-suite',
});
const REASON = 'Corrected after the site survey';
const OPEN = { workflowEnabled: true, uploadRole: '', reviewRole: '', approvalRole: '' };
const replacementRows: string[] = [];
const replacementSchedules: string[] = [];

async function pmVisit(key: string) {
  const ahuId = await fx.instance('AHU', key);
  await fx.filter(`${key}-f1`, ahuId);
  const s = await fx.schedule(ahuId, day(30).getUTCFullYear(), u.sa.id, [{ plannedDate: day(30), toleranceDays: 2 }]);
  return { ahuId, entryId: s.entryIds[0] };
}

async function replacementRow(key: string, extra: Record<string, unknown> = {}) {
  const ahuId = await fx.instance('AHU', key);
  const s = await prisma.replacementSchedule.create({ data: { uploadedBy: u.sa.id, uploadedByName: u.sa.username, fileName: `${fx.tag}.xlsx` } });
  replacementSchedules.push(s.id);
  const planned = day(40);
  const e = await prisma.replacementScheduleEntry.create({
    data: {
      scheduleId: s.id, ahuId, ahuName: key, qty: 1, scheduleDate: planned, toleranceDays: 3,
      windowStart: new Date(planned.getTime() - 3 * DAY), windowEnd: new Date(planned.getTime() + 3 * DAY),
      approvalStatus: 'APPROVED', ...extra,
    },
  });
  replacementRows.push(e.id);
  return e.id;
}

async function approvedFilter(key: string) {
  const ahuId = await fx.instance('AHU', key);
  return fx.filter(`${key}-F`, ahuId);
}

let app: FastifyInstance | undefined;
const auditCount = (targetId: string) => prisma.auditTrail.count({ where: { action: 'APPROVED_RECORD_CHANGED', targetId } });

beforeAll(async () => {
  T = toDateColumnDay(new Date());
  const notifyRole = await fx.role('NOTE', ['DASHBOARD_VIEW']);
  cfg = installConfigOverrides({
    ...defaultPmConfig(notifyRole),
    'pm-schedule-approval': OPEN,
    'replacement-schedule-approval': OPEN,
    'filter-approval': OPEN,
    'approved-record-edit': { mode: 'REAPPROVE' },
  });
  const R = await fx.role('ED', ['PM_READ']);
  u.sa = await fx.user('sa', 'SUPER_ADMIN');
  u.ed = { ...(await fx.user('ed', R)), role: R };
  u.rv = { ...(await fx.user('rv', R)), role: R };
  u.ap = { ...(await fx.user('ap', R)), role: R };
  // Route-level checks: a role holding the three edit permissions (and the reads the lists need).
  const RT = await fx.role('RT', ['PM_READ', 'REPLACEMENT_SCHEDULE_VIEW', 'REPLACEMENT_SCHEDULE_UPLOAD', 'ASSET_READ', 'FILTER_EDIT']);
  u.rt = { ...(await fx.user('rt', RT)), role: RT };
}, 60_000);

afterAll(async () => {
  await prisma.qualityNotification.deleteMany({ where: { performedBy: { in: Object.values(u).map((x) => x.id) } } }).catch(() => undefined);
  await prisma.replacementScheduleEntry.deleteMany({ where: { id: { in: replacementRows } } });
  await prisma.replacementSchedule.deleteMany({ where: { id: { in: replacementSchedules } } });
  await app?.close();
  await fx.cleanup();
}, 60_000);

describe('PM visit', () => {
  it('NOT_EDITABLE: refused before anything is written', async () => {
    cfg.set('approved-record-edit', { mode: 'NOT_EDITABLE' });
    const { entryId } = await pmVisit('PM-NE');
    const before = await prisma.pmScheduleEntry.findUniqueOrThrow({ where: { id: entryId } });
    await expect(editApprovedEntry(ctx('ed'), entryId, { plannedDate: iso(day(33)), reason: REASON }))
      .rejects.toMatchObject({ statusCode: 409, code: 'APPROVED_RECORD_NOT_EDITABLE' });
    expect(await prisma.pmScheduleEntry.findUniqueOrThrow({ where: { id: entryId } })).toEqual(before);
    expect(await auditCount(entryId)).toBe(0);
  });

  it('REAPPROVE: back to review with the new date, flagged; approved again by others, flag cleared', async () => {
    cfg.set('approved-record-edit', { mode: 'REAPPROVE' });
    const { entryId } = await pmVisit('PM-RA');
    await editApprovedEntry(ctx('ed'), entryId, { plannedDate: iso(day(34)), toleranceDays: 1, reason: REASON });
    const edited = await prisma.pmScheduleEntry.findUniqueOrThrow({ where: { id: entryId } });
    expect(edited).toMatchObject({ approvalStatus: 'PENDING_REVIEW', editedAfterApproval: true, submittedBy: u.ed.id, toleranceDays: 1, approvedBy: null });
    expect(iso(edited.plannedDate)).toBe(iso(day(34)));
    expect(edited.pendingPlannedDate).toBeNull();
    expect(await auditCount(entryId)).toBe(1);
    // The editor cannot review their own change.
    await expect(reviewEntries(ctx('ed'), [entryId], 'approve', 'Checked against the plan')).rejects.toMatchObject({ statusCode: 403 });
    await reviewEntries(ctx('rv'), [entryId], 'approve', 'Checked against the plan');
    await approveEntries(ctx('ap'), [entryId], 'Approved after the change');
    expect(await prisma.pmScheduleEntry.findUniqueOrThrow({ where: { id: entryId } }))
      .toMatchObject({ approvalStatus: 'APPROVED', editedAfterApproval: false, approvedBy: u.ap.id });
  });

  it('REAPPROVE with the workflow off: waits for approval only (the steps of a new visit)', async () => {
    cfg.set('approved-record-edit', { mode: 'REAPPROVE' });
    cfg.set('pm-schedule-approval', { ...OPEN, workflowEnabled: false });
    try {
      const { entryId } = await pmVisit('PM-WF');
      await editApprovedEntry(ctx('ed'), entryId, { plannedDate: iso(day(35)), reason: REASON });
      expect(await prisma.pmScheduleEntry.findUniqueOrThrow({ where: { id: entryId } }))
        .toMatchObject({ approvalStatus: 'PENDING', editedAfterApproval: true });
    } finally {
      cfg.set('pm-schedule-approval', OPEN);
    }
  });

  it('DIRECT: updated at once, stays approved, not flagged', async () => {
    cfg.set('approved-record-edit', { mode: 'DIRECT' });
    const { entryId } = await pmVisit('PM-DI');
    await editApprovedEntry(ctx('ed'), entryId, { plannedDate: iso(day(36)), reason: REASON });
    const e = await prisma.pmScheduleEntry.findUniqueOrThrow({ where: { id: entryId } });
    expect(e).toMatchObject({ approvalStatus: 'APPROVED', editedAfterApproval: false });
    expect(iso(e.plannedDate)).toBe(iso(day(36)));
    expect(await auditCount(entryId)).toBe(1);
  });

  it('a visit with work done (written off) cannot be edited', async () => {
    cfg.set('approved-record-edit', { mode: 'REAPPROVE' });
    const { entryId } = await pmVisit('PM-WD');
    await prisma.pmScheduleEntry.update({ where: { id: entryId }, data: { skippedAt: new Date(), skipReason: 'Fixture: not performed' } });
    await expect(editApprovedEntry(ctx('ed'), entryId, { plannedDate: iso(day(37)), reason: REASON }))
      .rejects.toMatchObject({ statusCode: 409, code: 'APPROVED_RECORD_WORK_DONE' });
  });
});

describe('replacement schedule row', () => {
  const change = (d: number) => ({ scheduleDate: iso(day(d)), toleranceDays: 2, qty: 2, reason: REASON });

  it('NOT_EDITABLE: refused', async () => {
    cfg.set('approved-record-edit', { mode: 'NOT_EDITABLE' });
    const id = await replacementRow('RP-NE');
    await expect(replacementWf.editApprovedEntry(ctx('ed'), id, change(41)))
      .rejects.toMatchObject({ statusCode: 409, code: 'APPROVED_RECORD_NOT_EDITABLE' });
  });

  it('REAPPROVE: back to review, flagged; approved again, flag cleared', async () => {
    cfg.set('approved-record-edit', { mode: 'REAPPROVE' });
    const id = await replacementRow('RP-RA');
    await replacementWf.editApprovedEntry(ctx('ed'), id, change(42));
    expect(await prisma.replacementScheduleEntry.findUniqueOrThrow({ where: { id } }))
      .toMatchObject({ approvalStatus: 'PENDING_REVIEW', editedAfterApproval: true, qty: 2, submittedBy: u.ed.id });
    expect(await auditCount(id)).toBe(1);
    await replacementWf.reviewEntries(ctx('rv'), [id], 'approve', 'Checked');
    await replacementWf.approveEntries(ctx('ap'), [id], 'Approved after the change');
    expect(await prisma.replacementScheduleEntry.findUniqueOrThrow({ where: { id } }))
      .toMatchObject({ approvalStatus: 'APPROVED', editedAfterApproval: false });
  });

  it('DIRECT: stays approved with the new values', async () => {
    cfg.set('approved-record-edit', { mode: 'DIRECT' });
    const id = await replacementRow('RP-DI');
    await replacementWf.editApprovedEntry(ctx('ed'), id, change(43));
    expect(await prisma.replacementScheduleEntry.findUniqueOrThrow({ where: { id } }))
      .toMatchObject({ approvalStatus: 'APPROVED', editedAfterApproval: false, qty: 2 });
  });

  it('a row with a filter already replaced cannot be edited', async () => {
    cfg.set('approved-record-edit', { mode: 'REAPPROVE' });
    const id = await replacementRow('RP-WD', { qtyReplaced: 1 });
    await expect(replacementWf.editApprovedEntry(ctx('ed'), id, change(44)))
      .rejects.toMatchObject({ statusCode: 409, code: 'APPROVED_RECORD_WORK_DONE' });
  });
});

describe('filter', () => {
  it('NOT_EDITABLE: refused', async () => {
    cfg.set('approved-record-edit', { mode: 'NOT_EDITABLE' });
    const id = await approvedFilter('FL-NE');
    await expect(editFilter(ctx('ed'), id, { name: `${fx.tag}-FL-NE-renamed` }, REASON))
      .rejects.toMatchObject({ statusCode: 409, code: 'APPROVED_RECORD_NOT_EDITABLE' });
  });

  it('REAPPROVE: out of service (pending review) until approved again; an edit that changes nothing keeps it approved', async () => {
    cfg.set('approved-record-edit', { mode: 'REAPPROVE' });
    const id = await approvedFilter('FL-RA');
    const name = (await prisma.assetInstance.findUniqueOrThrow({ where: { id } })).name;
    await editFilter(ctx('ed'), id, { name }, REASON);
    expect(await prisma.assetInstance.findUniqueOrThrow({ where: { id } })).toMatchObject({ approvalStatus: 'APPROVED', editedAfterApproval: false });

    await editFilter(ctx('ed'), id, { name: `${name}-X` }, REASON);
    expect(await prisma.assetInstance.findUniqueOrThrow({ where: { id } }))
      .toMatchObject({ approvalStatus: 'PENDING_REVIEW', editedAfterApproval: true, submittedBy: u.ed.id, name: `${name}-X` });
    expect(await auditCount(id)).toBe(1);
    await reviewFilters(ctx('rv'), [id], 'Details checked');
    await approveFilters(ctx('ap'), [id], 'Approved after the change');
    expect(await prisma.assetInstance.findUniqueOrThrow({ where: { id } }))
      .toMatchObject({ approvalStatus: 'APPROVED', editedAfterApproval: false });
  });

  it('DIRECT: stays approved', async () => {
    cfg.set('approved-record-edit', { mode: 'DIRECT' });
    const id = await approvedFilter('FL-DI');
    const name = (await prisma.assetInstance.findUniqueOrThrow({ where: { id } })).name;
    await editFilter(ctx('ed'), id, { name: `${name}-D` }, REASON);
    expect(await prisma.assetInstance.findUniqueOrThrow({ where: { id } })).toMatchObject({ approvalStatus: 'APPROVED', name: `${name}-D` });
  });

  it('a filter with a cleaning in progress cannot be edited', async () => {
    cfg.set('approved-record-edit', { mode: 'REAPPROVE' });
    const id = await approvedFilter('FL-WD');
    const cycleId = await fx.cycle(id, u.sa.id, { status: 'IN_PROGRESS', startedAt: new Date() });
    await prisma.filterDetails.update({ where: { assetInstanceId: id }, data: { currentCycleId: cycleId } });
    await expect(editFilter(ctx('ed'), id, { name: 'anything-else' }, REASON))
      .rejects.toMatchObject({ statusCode: 409, code: 'APPROVED_RECORD_WORK_DONE' });
  });
});

// A Super Admin's own edit skips the review step (tier-1 own work, 2026-10-24) and that skip is ALWAYS recorded;
// every change to an approved record writes APPROVED_RECORD_CHANGED, in every mode.
describe('Super Admin own edit and the change record', () => {
  const lastChange = async (targetId: string) =>
    (await prisma.auditTrail.findFirst({ where: { action: 'APPROVED_RECORD_CHANGED', targetId }, orderBy: { chainPosition: 'desc' } }))!.afterValue as any;

  it('filter, REAPPROVE: stays approved, recorded with FILTER_REVIEW skipped', async () => {
    cfg.set('approved-record-edit', { mode: 'REAPPROVE' });
    const id = await approvedFilter('SA-FL');
    const name = (await prisma.assetInstance.findUniqueOrThrow({ where: { id } })).name;
    await editFilter(ctx('sa'), id, { name: `${name}-S` }, REASON);
    expect(await prisma.assetInstance.findUniqueOrThrow({ where: { id } })).toMatchObject({ approvalStatus: 'APPROVED', editedAfterApproval: false, inServiceSince: null });
    expect(await lastChange(id)).toMatchObject({ recordType: 'Filter', mode: 'REAPPROVE', approvalStatus: 'APPROVED', superAdminExemptGates: ['FILTER_REVIEW'] });
  });

  it('filter, DIRECT: recorded as a change, no review skipped (there is none to skip)', async () => {
    cfg.set('approved-record-edit', { mode: 'DIRECT' });
    const id = await approvedFilter('DI-FL');
    const name = (await prisma.assetInstance.findUniqueOrThrow({ where: { id } })).name;
    await editFilter(ctx('ed'), id, { name: `${name}-D` }, REASON);
    const rec = await lastChange(id);
    expect(rec).toMatchObject({ recordType: 'Filter', mode: 'DIRECT', approvalStatus: 'APPROVED', changedFields: ['name'] });
    expect(rec).not.toHaveProperty('superAdminExemptGates');
    expect(await auditCount(id)).toBe(1);
  });

  it('filter, REAPPROVE by another role: keeps its first time in service across the re-approval', async () => {
    cfg.set('approved-record-edit', { mode: 'REAPPROVE' });
    const id = await approvedFilter('IS-FL');
    const before = await prisma.assetInstance.findUniqueOrThrow({ where: { id } });
    await editFilter(ctx('ed'), id, { name: `${before.name}-I` }, REASON);
    const first = (await prisma.assetInstance.findUniqueOrThrow({ where: { id } })).inServiceSince;
    expect(first?.getTime()).toBe((before.approvedAt ?? before.createdAt).getTime());
    await reviewFilters(ctx('rv'), [id], 'Details checked');
    await approveFilters(ctx('ap'), [id], 'Approved after the change');
    await editFilter(ctx('ed'), id, { name: `${before.name}-J` }, REASON); // a second edit never moves it
    expect((await prisma.assetInstance.findUniqueOrThrow({ where: { id } })).inServiceSince?.getTime()).toBe(first!.getTime());
  });

  it('replacement row, REAPPROVE: stays approved, recorded with REPLACEMENT_REVIEW skipped', async () => {
    cfg.set('approved-record-edit', { mode: 'REAPPROVE' });
    const id = await replacementRow('SA-RP');
    await replacementWf.editApprovedEntry(ctx('sa'), id, { scheduleDate: iso(day(46)), toleranceDays: 2, qty: 2, reason: REASON });
    expect(await prisma.replacementScheduleEntry.findUniqueOrThrow({ where: { id } })).toMatchObject({ approvalStatus: 'APPROVED', editedAfterApproval: false });
    expect(await lastChange(id)).toMatchObject({ approvalStatus: 'APPROVED', superAdminExemptGates: ['REPLACEMENT_REVIEW'] });
  });

  it('replacement row with the workflow off: stays approved, like a new row uploaded with the workflow off', async () => {
    cfg.set('approved-record-edit', { mode: 'REAPPROVE' });
    cfg.set('replacement-schedule-approval', { ...OPEN, workflowEnabled: false });
    try {
      const id = await replacementRow('WF-RP');
      await replacementWf.editApprovedEntry(ctx('ed'), id, { scheduleDate: iso(day(47)), toleranceDays: 2, qty: 2, reason: REASON });
      expect(await prisma.replacementScheduleEntry.findUniqueOrThrow({ where: { id } })).toMatchObject({ approvalStatus: 'APPROVED', editedAfterApproval: false, qty: 2 });
      expect(await lastChange(id)).not.toHaveProperty('superAdminExemptGates');
    } finally {
      cfg.set('replacement-schedule-approval', OPEN);
    }
  });
});

// Through the real routes: the new replacement edit route, the setting the pages read, and the three lists
// the pages draw from carry the marker + the editor's name (the Fastify response schemas must not strip them).
describe('routes and lists', () => {
  let token = '';
  const call = (method: 'GET' | 'PUT', url: string, payload?: unknown) =>
    app!.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });

  beforeAll(async () => {
    app = await buildApp([
      { plugin: pmScheduleRoutes, prefix: '/api/pm-schedules' },
      { plugin: replacementScheduleRoutes, prefix: '/api/replacement-schedules' },
      { plugin: hierarchyRoutes, prefix: '/api/hierarchy' },
    ]);
    token = await fx.login(app, u.rt.username);
  }, 60_000);

  it('GET /api/config/approved-record-edit/current answers the mode to any signed-in user', async () => {
    cfg.set('approved-record-edit', { mode: 'DIRECT' });
    const res = await call('GET', '/api/config/approved-record-edit/current');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ mode: 'DIRECT' });
    cfg.set('approved-record-edit', { mode: 'REAPPROVE' });
  });

  it('PUT /api/replacement-schedules/entries/:id/edit: NOT_EDITABLE is refused before the signature; REAPPROVE re-queues, and the list says who changed it', async () => {
    cfg.set('approved-record-edit', { mode: 'NOT_EDITABLE' });
    const id = await replacementRow('RT-RP');
    const body = { scheduleDate: iso(day(45)), toleranceDays: 2, qty: 2, reason: REASON };
    const refused = await call('PUT', `/api/replacement-schedules/entries/${id}/edit`, body);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error).toBe('APPROVED_RECORD_NOT_EDITABLE');
    cfg.set('approved-record-edit', { mode: 'REAPPROVE' });
    const ok = await call('PUT', `/api/replacement-schedules/entries/${id}/edit`, body);
    expect(ok.statusCode).toBe(200);
    expect(ok.json().approvalStatus).toBe('PENDING_REVIEW');
    const list = await call('GET', '/api/replacement-schedules');
    const row = list.json().data.flatMap((s: any) => s.entries).find((e: any) => e.id === id);
    expect(row).toMatchObject({ approvalStatus: 'PENDING_REVIEW', editedAfterApproval: true, submittedByName: u.rt.username, qty: 2 });
  });

  it('GET /api/pm-schedules/entries carries editedAfterApproval for a visit edited under REAPPROVE', async () => {
    cfg.set('approved-record-edit', { mode: 'REAPPROVE' });
    const { entryId } = await pmVisit('RT-PM');
    await editApprovedEntry(ctx('rt'), entryId, { plannedDate: iso(day(31)), reason: REASON });
    const res = await call('GET', `/api/pm-schedules/entries?year=${day(31).getUTCFullYear()}&limit=100000`);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.find((e: any) => e.id === entryId)).toMatchObject({ approvalStatus: 'PENDING_REVIEW', editedAfterApproval: true, submittedByName: u.rt.username });
  });

  it('PUT /api/hierarchy/filters/:id under REAPPROVE answers the new status; the tree carries the marker and the editor', async () => {
    cfg.set('approved-record-edit', { mode: 'REAPPROVE' });
    // The tree starts from blocks: this AHU sits directly under one (the bare fixture AHU is in no tree).
    const blockId = await fx.instance('BLOCK', 'RT-B');
    const id = await fx.filter('RT-FL-F', await fx.instance('AHU', 'RT-FL', { parentId: blockId }));
    const name = (await prisma.assetInstance.findUniqueOrThrow({ where: { id } })).name;
    const res = await call('PUT', `/api/hierarchy/filters/${id}`, { name: `${name}-R`, reason: REASON });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.approvalStatus).toBe('PENDING_REVIEW');
    const tree = await call('GET', '/api/hierarchy/tree');
    expect(tree.statusCode).toBe(200);
    const all: any[] = [];
    for (const b of tree.json().data ?? tree.json()) {
      for (const a of b.areas ?? []) for (const h of a.ahus ?? []) all.push(...(h.filters ?? []));
      for (const h of b.ahus ?? []) all.push(...(h.filters ?? []));
    }
    expect(all.find((f) => f.id === id)).toMatchObject({ approvalStatus: 'PENDING_REVIEW', editedAfterApproval: true, submittedByName: u.rt.username });
  });
});
