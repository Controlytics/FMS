/**
 * No PM schedule change commits without its audit row (2026-12-03, same class as
 * users/__tests__/user-change-audit-atomic.e2e.test.ts).
 *
 * The PM workflow decisions (review, approve, reject, resubmit, edit of an
 * approved visit, the reviewer's change), schedule create / new version / delete,
 * the AHU's PM filter-set mode and a missed-PM write-off made outside a cleaning
 * used to commit the change and THEN write the audit row on its own: an audit
 * write that failed left a committed change with no §11 record. Each now writes
 * the row through the change's own transaction; the QNN (its own row and a
 * notification) and the deviation follow-up run after the commit. An upload
 * (operator decision B) writes one PM_SCHEDULE_IMPORTED row per (AHU, year)
 * inside that bucket's transaction, plus the end-of-upload summary row
 * (`summary: true`) as the upload event.
 *
 * Against the real database: the audit write is made to fail (the audit module
 * is wrapped — every other call goes to the real auditLog, chain lock included),
 * and the visit, its QNNs, its deviation and its audit rows must all be exactly
 * as before — the QNN count proves the QNN really follows the commit. With the
 * audit working, the same call commits with exactly one audit row (and one QNN).
 *
 * Own users, hierarchy and schedules (pm-fixtures.ts); PM config served in-process.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';

// failOn: every row of these actions fails. failWhen: only the rows it matches.
const { failOn, failWhen } = vi.hoisted(() => ({
  failOn: new Set<string>(),
  failWhen: { fn: null as null | ((e: { action: string; targetId?: string; afterValue?: unknown }) => boolean) },
}));
vi.mock('../../../lib/audit.js', async (orig) => {
  const real = await orig<typeof import('../../../lib/audit.js')>();
  return {
    ...real,
    auditLog: (entry: Parameters<typeof real.auditLog>[0], tx?: Parameters<typeof real.auditLog>[1]) =>
      failOn.has(entry.action) || failWhen.fn?.(entry)
        ? Promise.reject(new Error(`simulated: the ${entry.action} audit write failed`))
        : real.auditLog(entry, tx),
  };
});

import { prisma } from '../../../lib/prisma.js';
import { toDateColumnDay } from '../../../lib/date-range-guard.js';
import type { RequestContext } from '../../../types/context.js';
import {
  reviewEntries, approveEntries, rejectEntries, resubmitEntry, editApprovedEntry, modifyReviewEntry,
} from '../pm-approval.js';
import { create, update, remove } from '../pm-schedule-crud.js';
import { importSchedules } from '../pm-import.js';
import { updateAhuFilterSetMode } from '../pm-ahu-config.js';
import { applyPmSkips, type PendingPmTask } from '../pm-pending-tasks.js';
import { PmFixture, installConfigOverrides, defaultPmConfig, iso, DAY, type ConfigOverrides } from './pm-fixtures.js';

const fx = new PmFixture('PAA');
let cfg: ConfigOverrides;
let T: Date; // today's local calendar day, as a DATE value
const day = (offset: number) => new Date(T.getTime() + offset * DAY);
const u: Record<string, { id: string; username: string }> = {};
const REMARKS = 'Atomic audit remarks';
const REASON = 'Atomic audit reason';

const ctxOf = (k: string, role: string): RequestContext => ({
  userId: u[k].username, userSub: u[k].id, userRole: role, ipAddress: '127.0.0.1', userAgent: 'vitest', sessionId: 'paa-suite',
});
let qa: RequestContext; // not a Super Admin: its submissions and changes go through the workflow
let sa: RequestContext;

/** One AHU (with a long-fitted filter) and one visit on its own ACTIVE schedule. */
async function visit(key: string, opts: { planned?: Date; tol?: number; approvalStatus?: string; extra?: Record<string, unknown> } = {}) {
  const ahuId = await fx.instance('AHU', key);
  await fx.filter(`${key}-f1`, ahuId);
  const planned = opts.planned ?? day(20);
  const s = await fx.schedule(ahuId, planned.getUTCFullYear(), u.sa.id, [{
    plannedDate: planned, toleranceDays: opts.tol ?? 2, approvalStatus: opts.approvalStatus ?? 'APPROVED', extra: opts.extra,
  }]);
  return { ahuId, scheduleId: s.scheduleId, entryId: s.entryIds[0], planned };
}

const snapshot = async (entryId: string) => ({
  entry: await prisma.pmScheduleEntry.findUniqueOrThrow({ where: { id: entryId } }),
  deviation: await prisma.deviation.findUnique({ where: { pmScheduleEntryId: entryId } }),
  qnns: await prisma.qualityNotification.count({ where: { pmScheduleEntryId: entryId } }),
  audit: await prisma.auditTrail.count({ where: { targetId: entryId } }),
});

/** Call with the audit for `action` failing: refused, and nothing about the visit changed. */
async function expectNothingChanges(entryId: string, action: string, call: () => Promise<unknown>) {
  const before = await snapshot(entryId);
  failOn.add(action);
  try {
    await expect(call()).rejects.toThrow(`simulated: the ${action} audit write failed`);
  } finally {
    failOn.delete(action);
  }
  expect(await snapshot(entryId)).toEqual(before);
}

/** With auditing working: exactly one row for the action, and one QNN after it. */
async function expectCommitted(entryId: string, action: string) {
  expect(await prisma.auditTrail.count({ where: { action, targetId: entryId } })).toBe(1);
  expect(await prisma.qualityNotification.count({ where: { pmScheduleEntryId: entryId } })).toBe(1);
}

beforeAll(async () => {
  T = toDateColumnDay(new Date());
  const notifyRole = await fx.role('NOTE', ['DASHBOARD_VIEW']);
  cfg = installConfigOverrides({
    ...defaultPmConfig(notifyRole),
    // 3-step workflow ON; no role restriction, so any caller may act.
    'pm-schedule-approval': { workflowEnabled: true, uploadRole: '', reviewRole: '', approvalRole: '' },
  });
  const QA = await fx.role('QA', ['PM_READ']);
  u.sa = await fx.user('sa', 'SUPER_ADMIN');
  u.qa = await fx.user('qa', QA);
  qa = ctxOf('qa', QA);
  sa = ctxOf('sa', 'SUPER_ADMIN');
}, 60_000);

afterEach(() => { failOn.clear(); failWhen.fn = null; });

afterAll(async () => {
  cfg?.passthrough('pm-schedule-settings');
  cfg?.passthrough('pm-schedule-approval');
  await fx.cleanup();
}, 60_000);

describe('PM workflow decisions and their audit rows commit together', () => {
  it('review: send on', async () => {
    const { entryId } = await visit('RVA', { approvalStatus: 'PENDING_REVIEW' });
    await expectNothingChanges(entryId, 'PM_SCHEDULE_REVIEWED', () => reviewEntries(qa, [entryId], 'approve', REMARKS));
    expect(await reviewEntries(qa, [entryId], 'approve', REMARKS)).toMatchObject({ processed: 1 });
    expect((await snapshot(entryId)).entry).toMatchObject({ approvalStatus: 'PENDING_APPROVAL', reviewedBy: u.qa.id });
    await expectCommitted(entryId, 'PM_SCHEDULE_REVIEWED');
  });

  it('review: reject', async () => {
    const { entryId } = await visit('RVR', { approvalStatus: 'PENDING_REVIEW' });
    await expectNothingChanges(entryId, 'PM_SCHEDULE_REJECTED', () => reviewEntries(qa, [entryId], 'reject', REMARKS));
    await reviewEntries(qa, [entryId], 'reject', REMARKS);
    expect((await snapshot(entryId)).entry).toMatchObject({ approvalStatus: 'REJECTED', rejectionStage: 'REVIEW' });
    await expectCommitted(entryId, 'PM_SCHEDULE_REJECTED');
  });

  it('final approval of a staged date change (the change goes live)', async () => {
    const { entryId } = await visit('APR', {
      approvalStatus: 'PENDING_APPROVAL',
      extra: { pendingPlannedDate: day(40), pendingToleranceDays: 3, pendingEditBy: u.sa.id, pendingEditAt: new Date() },
    });
    await expectNothingChanges(entryId, 'PM_SCHEDULE_APPROVED', () => approveEntries(qa, [entryId], REMARKS));
    expect(await approveEntries(qa, [entryId], REMARKS)).toMatchObject({ processed: 1 });
    const { entry } = await snapshot(entryId);
    expect(entry).toMatchObject({ approvalStatus: 'APPROVED', pendingPlannedDate: null, toleranceDays: 3 });
    expect(iso(entry.plannedDate)).toBe(iso(day(40)));
    await expectCommitted(entryId, 'PM_SCHEDULE_APPROVED');
  });

  it('reject at approval', async () => {
    const { entryId } = await visit('APJ', { approvalStatus: 'PENDING_APPROVAL' });
    await expectNothingChanges(entryId, 'PM_SCHEDULE_REJECTED', () => rejectEntries(qa, [entryId], REMARKS));
    expect(await rejectEntries(qa, [entryId], REMARKS)).toMatchObject({ processed: 1 });
    expect((await snapshot(entryId)).entry).toMatchObject({ approvalStatus: 'REJECTED', rejectionStage: 'APPROVAL' });
    await expectCommitted(entryId, 'PM_SCHEDULE_REJECTED');
  });

  it('resubmit a rejected visit', async () => {
    const { entryId } = await visit('RSB', { approvalStatus: 'REJECTED' });
    const change = { plannedDate: iso(day(25)), toleranceDays: 1, reason: REASON };
    await expectNothingChanges(entryId, 'PM_SCHEDULE_RESUBMITTED', () => resubmitEntry(qa, entryId, change));
    const r = await resubmitEntry(qa, entryId, change);
    expect(r).toMatchObject({ approvalStatus: 'PENDING_REVIEW', toleranceDays: 1 });
    expect(r.qnn).toMatch(/^QN-/);
    await expectCommitted(entryId, 'PM_SCHEDULE_RESUBMITTED');
  });

  // 2026-12-07 (#58): an approved visit's edit is APPROVED_RECORD_CHANGED and, under REAPPROVE, sends the
  // visit itself back for review (it used to stage the date as PM_SCHEDULE_EDIT_REQUESTED).
  it('edit an approved visit (back to review)', async () => {
    const { entryId } = await visit('EDS');
    const change = { plannedDate: iso(day(30)), reason: REASON };
    await expectNothingChanges(entryId, 'APPROVED_RECORD_CHANGED', () => editApprovedEntry(qa, entryId, change));
    await editApprovedEntry(qa, entryId, change);
    const { entry } = await snapshot(entryId);
    expect(entry).toMatchObject({ approvalStatus: 'PENDING_REVIEW', editedAfterApproval: true, pendingPlannedDate: null });
    expect(iso(entry.plannedDate)).toBe(iso(day(30)));
    await expectCommitted(entryId, 'APPROVED_RECORD_CHANGED');
  });

  it("a Super Admin's edit goes live at once; its deviation follows only after the commit", async () => {
    // An overdue visit with its open deviation; moved to a future window.
    const { ahuId, entryId, planned } = await visit('EDA', { planned: day(-15), tol: 3 });
    const dev = await prisma.deviation.create({
      data: {
        pmScheduleEntryId: entryId, ahuId, ahuName: `${fx.tag}-EDA`, scheduledDate: planned,
        windowStart: day(-18), windowEnd: day(-12), overdueDaysAtOpen: 15, status: 'OPEN',
      },
    });
    const change = { plannedDate: iso(day(20)), reason: REASON };
    // The failed edit wrote nothing — the deviation (part of the snapshot) is still OPEN.
    await expectNothingChanges(entryId, 'APPROVED_RECORD_CHANGED', () => editApprovedEntry(sa, entryId, change));
    await editApprovedEntry(sa, entryId, change);
    const after = await snapshot(entryId);
    expect(after.entry.approvalStatus).toBe('APPROVED');
    expect(iso(after.entry.plannedDate)).toBe(iso(day(20)));
    expect(after.deviation).toMatchObject({ status: 'CLOSED', closureKind: 'RESCHEDULED' });
    await expectCommitted(entryId, 'APPROVED_RECORD_CHANGED');
    expect(await prisma.auditTrail.count({ where: { action: 'DEVIATION_CLOSED', targetId: dev.id } })).toBe(1);
  });

  it("the reviewer's change", async () => {
    const { entryId } = await visit('RVM', { approvalStatus: 'PENDING_REVIEW' });
    const change = { plannedDate: iso(day(22)), toleranceDays: 1, reason: REASON };
    await expectNothingChanges(entryId, 'PM_SCHEDULE_REVIEW_MODIFIED', () => modifyReviewEntry(qa, entryId, change));
    await modifyReviewEntry(qa, entryId, change);
    const { entry } = await snapshot(entryId);
    expect(entry).toMatchObject({ approvalStatus: 'PENDING_REVIEW', toleranceDays: 1, reviewedBy: u.qa.id });
    expect(iso(entry.plannedDate)).toBe(iso(day(22)));
    await expectCommitted(entryId, 'PM_SCHEDULE_REVIEW_MODIFIED');
  });
});

describe('schedule create / new version / delete and their audit rows commit together', () => {
  const schedulesOf = (ahuId: string) => prisma.pmSchedule.findMany({ where: { entityId: ahuId }, orderBy: { version: 'asc' } });

  it('create', async () => {
    const ahuId = await fx.instance('AHU', 'CRT');
    const data = { entityId: ahuId, year: day(20).getUTCFullYear(), entries: [{ month: day(20).getUTCMonth() + 1, plannedDate: iso(day(20)), toleranceDays: 2 }], reason: REASON };
    failOn.add('CREATED');
    await expect(create(qa, data)).rejects.toThrow('simulated: the CREATED audit write failed');
    failOn.clear();
    expect(await schedulesOf(ahuId)).toEqual([]);

    const schedule = await create(qa, data);
    expect(schedule.entries).toHaveLength(1);
    expect(schedule.entries[0].approvalStatus).toBe('PENDING_REVIEW');
    expect(await prisma.auditTrail.count({ where: { action: 'CREATED', targetId: schedule.id } })).toBe(1);
  });

  it('new version (archive + recreate)', async () => {
    const { ahuId, scheduleId, planned } = await visit('UPD');
    const data = { entries: [{ month: planned.getUTCMonth() + 1, plannedDate: iso(planned), toleranceDays: 2 }], reason: REASON };
    const before = await schedulesOf(ahuId);
    failOn.add('UPDATED');
    await expect(update(qa, scheduleId, data)).rejects.toThrow('simulated: the UPDATED audit write failed');
    failOn.clear();
    expect(await schedulesOf(ahuId)).toEqual(before);

    const created = await update(qa, scheduleId, data);
    expect((await schedulesOf(ahuId)).map((s) => s.status)).toEqual(['ARCHIVED', 'ACTIVE']);
    expect(await prisma.auditTrail.count({ where: { action: 'UPDATED', targetId: created.id } })).toBe(1);
  });

  it('delete', async () => {
    const { ahuId, scheduleId, entryId } = await visit('DEL');
    failOn.add('DELETED');
    await expect(remove(qa, scheduleId, REASON)).rejects.toThrow('simulated: the DELETED audit write failed');
    failOn.clear();
    expect(await schedulesOf(ahuId)).toHaveLength(1);
    expect(await prisma.pmScheduleEntry.count({ where: { id: entryId } })).toBe(1);

    await remove(qa, scheduleId, REASON);
    expect(await schedulesOf(ahuId)).toEqual([]);
    expect(await prisma.auditTrail.count({ where: { action: 'DELETED', targetId: scheduleId } })).toBe(1);
  });
});

describe('an upload: each (AHU, year) commits with its own audit row; the summary row is the upload event', () => {
  const entriesOf = (ahuId: string) => prisma.pmScheduleEntry.findMany({ where: { schedule: { entityId: ahuId } } });
  const scheduleOf = async (ahuId: string) => (await prisma.pmSchedule.findFirstOrThrow({ where: { entityId: ahuId } })).id;
  const bucketRows = (scheduleId: string) => prisma.auditTrail.findMany({ where: { action: 'PM_SCHEDULE_IMPORTED', targetId: scheduleId } });
  const summaryRow = () => prisma.auditTrail.findFirst({
    where: { action: 'PM_SCHEDULE_IMPORTED', userId: u.qa.username, targetId: 'bulk' }, orderBy: { chainPosition: 'desc' },
  });
  const failBucketOf = (ahuName: string) => (e: { action: string; afterValue?: unknown }) =>
    e.action === 'PM_SCHEDULE_IMPORTED' && (e.afterValue as { ahuName?: string } | undefined)?.ahuName === ahuName;

  it('a bucket whose row cannot be written rolls back alone and is reported; the others import (partial success as before)', async () => {
    const a = await fx.instance('AHU', 'IMA');
    const b = await fx.instance('AHU', 'IMB');
    const A = `${fx.tag}-IMA`;
    const B = `${fx.tag}-IMB`;
    const rows = [
      { ahu_name: A, scheduled_date: iso(day(20)), tolerance_days: '2' },
      { ahu_name: B, scheduled_date: iso(day(21)), tolerance_days: '2' },
    ];

    failWhen.fn = failBucketOf(B);
    const first = await importSchedules(qa, rows, [2, 3], REASON);
    failWhen.fn = null;
    expect(first).toMatchObject({ imported: 1, skipped: 1 });
    expect(first.details.skipped).toEqual([{ row: 3, reason: 'Database error while saving this schedule — nothing was written for it.', data: rows[1] }]);
    // B: nothing written — no schedule, no visit, no QNN.
    expect(await prisma.pmSchedule.count({ where: { entityId: b } })).toBe(0);
    expect(await entriesOf(b)).toEqual([]);
    expect(await prisma.qualityNotification.count({ where: { ahuName: B } })).toBe(0);
    // A: its visit, its own row (in its transaction) and its QNN.
    const schA = await scheduleOf(a);
    const [rowA, ...moreA] = await bucketRows(schA);
    expect(moreA).toEqual([]);
    expect(rowA).toMatchObject({
      targetType: 'pm_schedule', userId: u.qa.username, reason: REASON,
      afterValue: {
        name: `${A} (${day(20).getUTCFullYear()})`, ahuName: A, year: day(20).getUTCFullYear(), scheduleCreated: true,
        entriesAdded: 1, visits: [{ row: 2, plannedDate: iso(day(20)), toleranceDays: 2 }], approvalStatus: 'PENDING_REVIEW',
      },
    });
    const [entryA] = await entriesOf(a);
    expect(await prisma.qualityNotification.count({ where: { pmScheduleEntryId: entryA.id } })).toBe(1);
    // The upload event, after the buckets: what imported and what did not.
    expect((await summaryRow())?.afterValue).toEqual({ summary: true, imported: 1, skipped: 1, ahuNames: [A] });

    // Re-uploaded with auditing working: A is already scheduled (no new row), B imports with its own row.
    const second = await importSchedules(qa, rows, [2, 3], REASON);
    expect(second).toMatchObject({ imported: 1, skipped: 1 });
    expect(await bucketRows(schA)).toHaveLength(1);
    const rowsB = await bucketRows(await scheduleOf(b));
    expect(rowsB).toHaveLength(1);
    expect(rowsB[0].afterValue).toMatchObject({ ahuName: B, entriesAdded: 1, scheduleCreated: true });
    expect((await summaryRow())?.afterValue).toEqual({ summary: true, imported: 1, skipped: 1, ahuNames: [B] });
  });

  it('a failed summary write leaves the committed visits WITH their own audit row', async () => {
    const c = await fx.instance('AHU', 'IMC');
    const C = `${fx.tag}-IMC`;
    failWhen.fn = (e) => e.action === 'PM_SCHEDULE_IMPORTED' && e.targetId === 'bulk';
    await expect(importSchedules(qa, [{ ahu_name: C, scheduled_date: iso(day(20)), tolerance_days: '2' }], [2], REASON))
      .rejects.toThrow('simulated: the PM_SCHEDULE_IMPORTED audit write failed');
    failWhen.fn = null;
    expect(await entriesOf(c)).toHaveLength(1);
    expect(await bucketRows(await scheduleOf(c))).toHaveLength(1);
  });
});

describe("an AHU's PM filter-set mode and its audit row commit together", () => {
  it('set mode', async () => {
    const ahuId = await fx.instance('AHU', 'MODE', { customAttributes: { keep: 'me' } });
    const attrs = async () => (await prisma.assetInstance.findUniqueOrThrow({ where: { id: ahuId } })).customAttributes;
    failOn.add('AHU_PM_FILTER_SET_MODE_UPDATED');
    await expect(updateAhuFilterSetMode(qa, ahuId, 'SET_A')).rejects.toThrow(/simulated/);
    failOn.clear();
    expect(await attrs()).toEqual({ keep: 'me' });

    await updateAhuFilterSetMode(qa, ahuId, 'SET_A');
    expect(await attrs()).toEqual({ keep: 'me', pmFilterSetMode: 'SET_A' });
    expect(await prisma.auditTrail.count({ where: { action: 'AHU_PM_FILTER_SET_MODE_UPDATED', targetId: ahuId } })).toBe(1);
  });
});

describe('a missed-PM write-off made outside a cleaning commits with its audit row', () => {
  it('applyPmSkips with no caller transaction', async () => {
    const { ahuId, scheduleId, entryId, planned } = await visit('SKP', { planned: day(-15), tol: 3 });
    await prisma.deviation.create({
      data: {
        pmScheduleEntryId: entryId, ahuId, ahuName: `${fx.tag}-SKP`, scheduledDate: planned,
        windowStart: day(-18), windowEnd: day(-12), overdueDaysAtOpen: 15, status: 'OPEN',
      },
    });
    const pending: PendingPmTask[] = [{
      entryId, scheduleId, ahuId, ahuName: `${fx.tag}-SKP`, plannedDate: planned, windowStart: day(-18), windowEnd: day(-12), overdueDays: 12,
    }];
    const actor = { userSub: u.qa.id, userId: u.qa.username, userRole: qa.userRole, ipAddress: '127.0.0.1', userAgent: 'vitest' };
    await expectNothingChanges(entryId, 'PM_TASK_SKIPPED', () => applyPmSkips([{ entryId, reason: 'Plant shutdown' }], pending, actor));

    await applyPmSkips([{ entryId, reason: 'Plant shutdown' }], pending, actor);
    const after = await snapshot(entryId);
    expect(after.entry).toMatchObject({ skipReason: 'Plant shutdown', skippedBy: u.qa.id });
    expect(after.deviation).toMatchObject({ status: 'CLOSED', closureKind: 'SKIPPED', closureReason: 'Plant shutdown' });
    expect(await prisma.auditTrail.count({ where: { action: 'PM_TASK_SKIPPED', targetId: entryId } })).toBe(1);
  });
});
