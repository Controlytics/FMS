/**
 * No replacement-schedule change commits without its audit row (2026-12-03, same
 * class as users/__tests__/user-change-audit-atomic.e2e.test.ts).
 *
 * The workflow decisions (review, approve, reject, resubmit, the reviewer's
 * change) and the upload used to commit the change and THEN write the audit row
 * on its own: an audit write that failed left a committed change with no §11
 * record. Each now writes the row through the change's own transaction; the QNN
 * (its own row and a notification) is minted after the commit.
 *
 * Against the real database: the audit write is made to fail (the audit module
 * is wrapped — every other call goes to the real auditLog), and the entry, its
 * QNNs and its audit rows must be exactly as before — the QNN count proves the
 * QNN follows the commit. With the audit working, the same call commits with
 * exactly one audit row and one QNN.
 *
 * Owns: a BLOCK + AHU + one typed filter, two users, one schedule per case. The
 * workflow config is served in-process (pm-fixtures.ts installConfigOverrides),
 * so no shared config row is written.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';

const { failOn } = vi.hoisted(() => ({ failOn: new Set<string>() }));
vi.mock('../../../lib/audit.js', async (orig) => {
  const real = await orig<typeof import('../../../lib/audit.js')>();
  return {
    ...real,
    auditLog: (entry: Parameters<typeof real.auditLog>[0], tx?: Parameters<typeof real.auditLog>[1]) =>
      failOn.has(entry.action) ? Promise.reject(new Error(`simulated: the ${entry.action} audit write failed`)) : real.auditLog(entry, tx),
  };
});

import ExcelJS from 'exceljs';
import { prisma } from '../../../lib/prisma.js';
import type { RequestContext } from '../../../types/context.js';
import { reviewEntries, approveEntries, rejectEntries, resubmitEntry, modifyReviewEntry } from '../workflow.js';
import { processUpload } from '../service.js';
import { installConfigOverrides, type ConfigOverrides } from '../../pm-schedules/__tests__/pm-fixtures.js';
import {
  cleanupAll, createRole, createUser, deleteRoles, deleteUsers, runSuffix, createHierarchy, deleteHierarchy, deleteFilters,
} from '../../../e2e/support/owned-fixtures.js';

const S = runSuffix();
const PW = 'RpaAudit@2026!x';
const ROLE = `rpaQA${S}`;
const FILE = `rpa-${S}`;
const REMARKS = 'Atomic audit remarks';
const REASON = 'Atomic audit reason';
const ids: Record<string, string> = {};
let ctx: RequestContext;
let cfg: ConfigOverrides;
let hier: Awaited<ReturnType<typeof createHierarchy>> | undefined;
let AHU = '';
const filterIds: string[] = [];
const FUTURE = (() => { const d = new Date(); d.setUTCDate(d.getUTCDate() + 30); return d.toISOString().slice(0, 10); })();
const utc = (iso: string) => new Date(`${iso}T00:00:00Z`);

/** One schedule holding one entry in the given workflow state. */
async function entry(approvalStatus: 'PENDING_REVIEW' | 'PENDING_APPROVAL' | 'REJECTED') {
  const sch = await prisma.replacementSchedule.create({ data: { fileName: FILE, status: 'ACTIVE', uploadedBy: ids.sa, uploadedByName: 'fixture' } });
  const e = await prisma.replacementScheduleEntry.create({
    data: {
      scheduleId: sch.id, ahuId: hier!.ahuId, ahuName: AHU, filterMicron: '10', qty: 1,
      scheduleDate: utc(FUTURE), toleranceDays: 0, windowStart: utc(FUTURE), windowEnd: utc(FUTURE),
      approvalStatus, ...(approvalStatus === 'REJECTED' ? { rejectionStage: 'REVIEW' } : {}),
    },
  });
  return e.id;
}

const snapshot = async (entryId: string) => ({
  entry: await prisma.replacementScheduleEntry.findUniqueOrThrow({ where: { id: entryId } }),
  qnns: await prisma.qualityNotification.count({ where: { pmScheduleEntryId: entryId } }),
  audit: await prisma.auditTrail.count({ where: { targetId: entryId } }),
});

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

async function expectCommitted(entryId: string, action: string) {
  expect(await prisma.auditTrail.count({ where: { action, targetId: entryId } })).toBe(1);
  expect(await prisma.qualityNotification.count({ where: { pmScheduleEntryId: entryId } })).toBe(1);
}

beforeAll(async () => {
  // 3-step workflow ON, no role restriction (blank roles), for PM and replacement.
  const wf = { workflowEnabled: true, uploadRole: '', reviewRole: '', approvalRole: '' };
  cfg = installConfigOverrides({ 'pm-schedule-approval': wf, 'replacement-schedule-approval': wf });
  await createRole(ROLE, ['REPLACEMENT_SCHEDULE_VIEW']);
  ids.sa = await createUser(`rpasa${S}`.toLowerCase(), 'SUPER_ADMIN', PW);
  ids.qa = await createUser(`rpaqa${S}`.toLowerCase(), ROLE, PW);
  ctx = { userId: `rpaqa${S}`.toLowerCase(), userSub: ids.qa, userRole: ROLE, ipAddress: '127.0.0.1', userAgent: 'vitest', sessionId: 'rpa-suite' };
  hier = await createHierarchy(`rpa${S}`);
  AHU = `rpa${S}-AHU`;
  filterIds.push((await prisma.filter.create({ data: { ahuId: hier.ahuId, name: `rpa${S}-F1`, status: 'Active', attributes: { micronSize: '10' } } as any })).id);
}, 60_000);

afterEach(() => { failOn.clear(); });

afterAll(async () => {
  const sch = await prisma.replacementSchedule.findMany({ where: { fileName: { startsWith: FILE } }, select: { id: true, entries: { select: { id: true } } } });
  const schIds = sch.map((s) => s.id);
  const entryIds = sch.flatMap((s) => s.entries.map((e) => e.id));
  await cleanupAll([
    ['qnn', () => prisma.qualityNotification.deleteMany({ where: { OR: [{ scheduleId: { in: schIds } }, { pmScheduleEntryId: { in: entryIds } }] } })],
    ['notifications', () => prisma.notification.deleteMany({ where: { createdBy: ctx?.userId } })],
    ['schedules', () => prisma.replacementSchedule.deleteMany({ where: { id: { in: schIds } } })],
    ['filters', () => deleteFilters(filterIds)],
    ['hierarchy', () => deleteHierarchy(hier)],
    ['config', async () => { cfg?.passthrough('pm-schedule-approval'); cfg?.passthrough('replacement-schedule-approval'); }],
    ['users', () => deleteUsers(Object.values(ids))],
    ['roles', () => deleteRoles([ROLE])],
  ]);
}, 60_000);

describe('replacement workflow decisions and their audit rows commit together', () => {
  it('review: send on', async () => {
    const id = await entry('PENDING_REVIEW');
    await expectNothingChanges(id, 'REPLACEMENT_SCHEDULE_REVIEWED', () => reviewEntries(ctx, [id], 'approve', REMARKS));
    expect(await reviewEntries(ctx, [id], 'approve', REMARKS)).toMatchObject({ processed: 1 });
    expect((await snapshot(id)).entry).toMatchObject({ approvalStatus: 'PENDING_APPROVAL', reviewedBy: ids.qa });
    await expectCommitted(id, 'REPLACEMENT_SCHEDULE_REVIEWED');
  });

  it('review: reject', async () => {
    const id = await entry('PENDING_REVIEW');
    await expectNothingChanges(id, 'REPLACEMENT_SCHEDULE_REJECTED', () => reviewEntries(ctx, [id], 'reject', REMARKS));
    await reviewEntries(ctx, [id], 'reject', REMARKS);
    expect((await snapshot(id)).entry).toMatchObject({ approvalStatus: 'REJECTED', rejectionStage: 'REVIEW' });
    await expectCommitted(id, 'REPLACEMENT_SCHEDULE_REJECTED');
  });

  it('final approval', async () => {
    const id = await entry('PENDING_APPROVAL');
    await expectNothingChanges(id, 'REPLACEMENT_SCHEDULE_APPROVED', () => approveEntries(ctx, [id], REMARKS));
    await approveEntries(ctx, [id], REMARKS);
    expect((await snapshot(id)).entry).toMatchObject({ approvalStatus: 'APPROVED', approvedBy: ids.qa });
    await expectCommitted(id, 'REPLACEMENT_SCHEDULE_APPROVED');
  });

  it('reject at approval', async () => {
    const id = await entry('PENDING_APPROVAL');
    await expectNothingChanges(id, 'REPLACEMENT_SCHEDULE_REJECTED', () => rejectEntries(ctx, [id], REMARKS));
    await rejectEntries(ctx, [id], REMARKS);
    expect((await snapshot(id)).entry).toMatchObject({ approvalStatus: 'REJECTED', rejectionStage: 'APPROVAL' });
    await expectCommitted(id, 'REPLACEMENT_SCHEDULE_REJECTED');
  });

  it('resubmit a rejected entry', async () => {
    const id = await entry('REJECTED');
    const change = { scheduleDate: FUTURE, toleranceDays: 2, reason: REASON };
    await expectNothingChanges(id, 'REPLACEMENT_SCHEDULE_RESUBMITTED', () => resubmitEntry(ctx, id, change));
    const r = await resubmitEntry(ctx, id, change);
    expect(r).toMatchObject({ approvalStatus: 'PENDING_REVIEW', toleranceDays: 2 });
    expect(r.qnn).toMatch(/^QN-/);
    await expectCommitted(id, 'REPLACEMENT_SCHEDULE_RESUBMITTED');
  });

  it("the reviewer's change", async () => {
    const id = await entry('PENDING_REVIEW');
    const change = { scheduleDate: FUTURE, toleranceDays: 3, reason: REASON };
    await expectNothingChanges(id, 'REPLACEMENT_SCHEDULE_REVIEW_MODIFIED', () => modifyReviewEntry(ctx, id, change));
    await modifyReviewEntry(ctx, id, change);
    expect((await snapshot(id)).entry).toMatchObject({ approvalStatus: 'PENDING_REVIEW', toleranceDays: 3, reviewedBy: ids.qa });
    await expectCommitted(id, 'REPLACEMENT_SCHEDULE_REVIEW_MODIFIED');
  });
});

describe('a replacement upload and its audit row commit together', () => {
  it('upload', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Replacements');
    ws.addRow(['S.No', 'AHU Name', 'Filter Micron', 'Filter Dimensions', 'Qty', 'Schedule Date', 'Tolerance Days']);
    // A date of its own, so no case above ("already on the schedule") skips the row.
    const d = new Date(); d.setUTCDate(d.getUTCDate() + 45);
    ws.addRow([1, AHU, '10', '', 1, d.toISOString().slice(0, 10), 0]);
    const buffer = Buffer.from(await wb.xlsx.writeBuffer());
    const fileName = `${FILE}.xlsx`;
    const mine = () => prisma.replacementSchedule.findMany({ where: { fileName }, select: { id: true } });

    failOn.add('REPLACEMENT_SCHEDULE_UPLOADED');
    await expect(processUpload(buffer, fileName, ctx, { reason: REASON })).rejects.toThrow('simulated: the REPLACEMENT_SCHEDULE_UPLOADED audit write failed');
    failOn.clear();
    expect(await mine()).toEqual([]);
    expect(await prisma.replacementScheduleEntry.count({ where: { ahuId: hier!.ahuId, scheduleDate: utc(d.toISOString().slice(0, 10)) } })).toBe(0);

    const out = await processUpload(buffer, fileName, ctx, { reason: REASON });
    expect(out).toMatchObject({ created: 1, failed: 0 });
    const [sch] = await mine();
    expect(sch.id).toBe(out.scheduleId);
    expect(await prisma.auditTrail.count({ where: { action: 'REPLACEMENT_SCHEDULE_UPLOADED', targetId: sch.id } })).toBe(1);
    expect(await prisma.qualityNotification.count({ where: { scheduleId: sch.id } })).toBe(1);
  });
});
