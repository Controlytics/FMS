/**
 * Replacement schedule — review / approve / reject / resubmit / review-edit,
 * the task reads (/due, /tasks, /blocked-filters, list status) and executing a
 * replacement, through the real routes (/api/replacement-schedules).
 *
 * Entries are inserted directly (the upload path is covered by
 * upload.coverage.test.ts) so each one sits exactly in the state under test.
 * Everything asserted is what the client or the database observes: status,
 * error code, the entry's columns, QNN + audit rows, filters retired/created.
 *
 * Owns its hierarchy, users, roles and the `replacement-schedule-approval`
 * row (snapshot + exact restore). Re-auth keys are merged for its own roles.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp, internalErrors, authGet, authPost, authPut } from '../../../e2e/test-helper.js';
import replacementScheduleRoutes from '../routes.js';
import { reviewEntries } from '../workflow.js';
import { isFilterBlockedForCleaning } from '../service.js';
import { FilterOperationsService } from '../../filter-operations/filter-operations.service.js';
import { prisma } from '../../../lib/prisma.js';
import {
  cleanupAll, createRole, createUser, deleteRoles, deleteUsers, login, runSuffix, addReauth, removeReauth,
  createHierarchy, deleteHierarchy, deleteFilters, type ReauthGrant,
} from '../../../e2e/support/owned-fixtures.js';
import { installConfigOverrides } from '../../pm-schedules/__tests__/pm-fixtures.js';
import { formatDateTimeWith } from '../../../lib/format-datetime.js';

const S = runSuffix();
const PW = 'CvoRsWf@2026!x';
const ROLE_REV = `cvoWR${S}`;   // REVIEW + APPROVE permission, but not the configured workflow role
const ROLE_OP = `cvoWO${S}`;    // FILTER_OPERATE only (tablet task reads)
const ROLE_RPL = `cvoWP${S}`;   // FILTER_REPLACE (+ re-auth REPLACE_FILTER)
const ROLE_NONE = `cvoWN${S}`;
const U = {
  up: `cvowup${S}`.toLowerCase(), rev: `cvowrv${S}`.toLowerCase(), appr: `cvowap${S}`.toLowerCase(),
  badrev: `cvowbr${S}`.toLowerCase(), op: `cvowop${S}`.toLowerCase(), rpl: `cvowrp${S}`.toLowerCase(), none: `cvownn${S}`.toLowerCase(),
};
const ids: Record<string, string> = {};
const tok: Record<string, string> = {};
let app: FastifyInstance;
let snap: any = null;
let added: ReauthGrant = [];
let scheduleId = '';
let hier: Awaited<ReturnType<typeof createHierarchy>> | undefined;
const extraAhus: string[] = [];
const filterIds: string[] = [];

const day = (n: number) => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() + n); return d; };
const iso = (d: Date) => d.toISOString().slice(0, 10);

async function setApproval(v: Record<string, unknown>) {
  await prisma.systemConfig.upsert({
    where: { configKey: 'replacement-schedule-approval' },
    update: { configValue: v as any },
    create: { configKey: 'replacement-schedule-approval', configValue: v as any, configType: 'workflow' },
  });
}
const WF_ON = { workflowEnabled: true, uploadRole: [], reviewRole: 'SUPERVISOR', approvalRole: 'ADMIN' };

async function newAhu(tag: string) {
  const id = (await prisma.assetInstance.create({ data: { name: `cvoW${S}-${tag}`, templateId: hier!.ahuTemplateId, parentId: hier!.blockId } })).id;
  extraAhus.push(id);
  return id;
}
// A filter of the entries' micron (10), fitted long ago like a real installed
// filter: a row covers its micron's filters that were in the AHU before its
// window closed (evaluateEntries, 2026-10-26). `opts` makes one of another
// micron, or one added later.
async function filterUnder(ahuId: string, tag: string, opts: { micron?: string; installedAt?: Date } = {}) {
  const f = await prisma.assetInstance.create({ data: {
    name: `cvoW${S}-${tag}-00`, templateId: hier!.filterTemplateId, parentId: ahuId, status: 'Active',
    attributes: { micronSize: opts.micron ?? '10' }, createdAt: opts.installedAt ?? day(-400),
  } });
  filterIds.push(f.id);
  return f.id;
}
async function entry(ahuId: string, over: Record<string, unknown> = {}) {
  return (await prisma.replacementScheduleEntry.create({
    data: {
      scheduleId, slNo: 1, ahuId, ahuName: `cvoW${S}-AHU`, filterMicron: '10', filterSize: '610x610x150', qty: 2,
      scheduleDate: day(0), toleranceDays: 3, windowStart: day(-3), windowEnd: day(3),
      status: 'PENDING', approvalStatus: 'PENDING_REVIEW', submittedBy: ids.up, submittedByName: U.up,
      ...over,
    } as any,
  })).id;
}
const get = (id: string) => prisma.replacementScheduleEntry.findUnique({ where: { id } });

beforeAll(async () => {
  snap = await prisma.systemConfig.findUnique({ where: { configKey: 'replacement-schedule-approval' } });
  await createRole(ROLE_REV, ['REPLACEMENT_SCHEDULE_REVIEW', 'REPLACEMENT_SCHEDULE_APPROVE', 'REPLACEMENT_SCHEDULE_UPLOAD']);
  await createRole(ROLE_OP, ['FILTER_OPERATE']);
  await createRole(ROLE_RPL, ['FILTER_REPLACE']);
  await createRole(ROLE_NONE, []);
  ids.up = await createUser(U.up, 'SUPER_ADMIN', PW);
  ids.rev = await createUser(U.rev, 'SUPER_ADMIN', PW);
  ids.appr = await createUser(U.appr, 'SUPER_ADMIN', PW);
  ids.badrev = await createUser(U.badrev, ROLE_REV, PW);
  ids.op = await createUser(U.op, ROLE_OP, PW);
  ids.rpl = await createUser(U.rpl, ROLE_RPL, PW);
  ids.none = await createUser(U.none, ROLE_NONE, PW);
  added = await addReauth([
    ['REPLACE_FILTER', ROLE_RPL], ['REVIEW_REPLACEMENT_SCHEDULE', ROLE_REV],
    ['APPROVE_REPLACEMENT_SCHEDULE', ROLE_REV], ['REJECT_REPLACEMENT_SCHEDULE', ROLE_REV],
    ['RESUBMIT_REPLACEMENT_ENTRY', ROLE_REV],
  ]);
  await setApproval(WF_ON);
  hier = await createHierarchy(`cvoW${S}`);
  scheduleId = (await prisma.replacementSchedule.create({ data: { fileName: `cvo-${S}-wf.xlsx`, status: 'ACTIVE', uploadedBy: ids.up, uploadedByName: U.up } })).id;
  app = await buildApp([{ plugin: replacementScheduleRoutes, prefix: '/api/replacement-schedules' }]);
  for (const k of Object.keys(U) as Array<keyof typeof U>) tok[k] = await login(app, U[k], PW);
}, 60_000);

afterAll(async () => {
  const entryIds = (await prisma.replacementScheduleEntry.findMany({ where: { scheduleId }, select: { id: true } })).map((e) => e.id);
  // Replacement filters created by executeReplacement hang under our AHUs.
  const ahuIds = [hier?.ahuId, ...extraAhus].filter(Boolean) as string[];
  const created = (await prisma.assetInstance.findMany({ where: { parentId: { in: ahuIds } }, select: { id: true } })).map((f) => f.id);
  await cleanupAll([
    ['qnn', () => prisma.qualityNotification.deleteMany({ where: { OR: [{ scheduleId }, { pmScheduleEntryId: { in: entryIds } }] } })],
    ['qnn notifications', () => prisma.notification.deleteMany({ where: { type: 'PM_SCHEDULE_QNN', metadata: { path: ['scheduleId'], equals: scheduleId } } })],
    ['schedule', () => prisma.replacementSchedule.deleteMany({ where: { id: scheduleId } })],
    ['filters', () => deleteFilters([...new Set([...filterIds, ...created])])],
    ['ahus', () => prisma.assetInstance.deleteMany({ where: { id: { in: extraAhus } } })],
    ['hierarchy', () => deleteHierarchy(hier)],
    ['config', async () => {
      if (snap) await prisma.systemConfig.update({ where: { configKey: 'replacement-schedule-approval' }, data: { configValue: snap.configValue, configType: snap.configType } });
      else await prisma.systemConfig.deleteMany({ where: { configKey: 'replacement-schedule-approval' } });
    }],
    ['reauth', () => removeReauth(added)],
    ['users', () => deleteUsers(Object.values(ids))],
    ['roles', () => deleteRoles([ROLE_REV, ROLE_OP, ROLE_RPL, ROLE_NONE])],
    ['app', () => app?.close()],
  ]);
}, 60_000);

beforeEach(() => { internalErrors.length = 0; });

const R = '/api/replacement-schedules';

describe('review step', () => {
  it('approve → PENDING_APPROVAL, reviewer stamped, QNN + audit carry the entry label', async () => {
    const id = await entry(hier!.ahuId);
    const res = await authPost(app, `${R}/entries/review`, tok.rev, { entryIds: [id], action: 'approve', remarks: '  looks right  ' }, PW);
    expect(res.statusCode).toBe(200);
    expect(res.json().processed).toBe(1);
    expect(res.json().qnns[0]).toMatch(/^QN-\d{4}-\d{6}$/);
    expect(await get(id)).toMatchObject({ approvalStatus: 'PENDING_APPROVAL', reviewedBy: ids.rev, reviewedByName: U.rev, reviewRemarks: 'looks right' });
    const q = await prisma.qualityNotification.findFirst({ where: { pmScheduleEntryId: id } });
    expect(q).toMatchObject({ action: 'REVIEW', scheduleId, ahuName: `cvoW${S}-AHU` });
    expect(q!.message).toMatch(new RegExp(`^Filter replacement for cvoW${S}-AHU \\(2 filters, 10 micron, size 610x610x150, due \\S+\\) reviewed\\. Sent for approval\\. Remarks: looks right\\.$`));
    const a = await prisma.auditTrail.findFirst({ where: { action: 'REPLACEMENT_SCHEDULE_REVIEWED', targetId: id } });
    expect(a!.afterValue).toMatchObject({ name: `AHU: cvoW${S}-AHU · Size: 610x610x150 · Micron: 10µ · Qty: 2`, filterMicron: '10', qty: 2 });
    // The typed remarks are the audit row's reason (2026-12-01), trimmed.
    expect(a!.reason).toBe('looks right');
  });

  it('a review needs remarks, refused before the signature (D03-13); labels omit absent size / micron', async () => {
    const id = await entry(hier!.ahuId, { filterSize: null, filterMicron: null });
    const bare = await authPost(app, `${R}/entries/review`, tok.rev, { entryIds: [id], action: 'approve' }, PW);
    expect([bare.statusCode, bare.json().error]).toEqual([400, 'VALIDATION']);
    expect((await get(id))!.approvalStatus).toBe('PENDING_REVIEW');
    await authPost(app, `${R}/entries/review`, tok.rev, { entryIds: [id], action: 'approve', remarks: ' sizes checked ' }, PW);
    expect((await get(id))!.reviewRemarks).toBe('sizes checked');
    const a = await prisma.auditTrail.findFirst({ where: { action: 'REPLACEMENT_SCHEDULE_REVIEWED', targetId: id } });
    expect((a!.afterValue as any).name).toBe(`AHU: cvoW${S}-AHU · Qty: 2`);
    const q = await prisma.qualityNotification.findFirst({ where: { pmScheduleEntryId: id } });
    expect(q!.message).toMatch(new RegExp(`^Filter replacement for cvoW${S}-AHU \\(2 filters, due \\S+\\) reviewed\\. Sent for approval\\. Remarks: sizes checked\\.$`));
  });

  it('reject needs remarks (>= 3 chars after trim); with them → REJECTED at REVIEW', async () => {
    const id = await entry(hier!.ahuId);
    const bad = await authPost(app, `${R}/entries/review`, tok.rev, { entryIds: [id], action: 'reject', remarks: ' x ' }, PW);
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe('VALIDATION'); // refused before the signature (D03-13)
    expect((await get(id))!.approvalStatus).toBe('PENDING_REVIEW');
    const res = await authPost(app, `${R}/entries/review`, tok.rev, { entryIds: [id], action: 'reject', remarks: 'wrong micron' }, PW);
    expect(res.statusCode).toBe(200);
    expect(await get(id)).toMatchObject({ approvalStatus: 'REJECTED', rejectionStage: 'REVIEW', rejectedBy: ids.rev, approvalRemarks: 'wrong micron' });
    const a = await prisma.auditTrail.findFirst({ where: { action: 'REPLACEMENT_SCHEDULE_REJECTED', targetId: id } });
    expect(a!.afterValue).toMatchObject({ stage: 'REVIEW', remarks: 'wrong micron' });
    expect(internalErrors).toEqual([]);
  });

  it('unknown ids → 404; entries not awaiting review are skipped (processed 0)', async () => {
    const res = await authPost(app, `${R}/entries/review`, tok.rev, { entryIds: [randomUUID()], action: 'approve', remarks: 'checked' }, PW);
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toBe('NOT_FOUND');
    const done = await entry(hier!.ahuId, { approvalStatus: 'APPROVED' });
    const skip = await authPost(app, `${R}/entries/review`, tok.rev, { entryIds: [done], action: 'approve', remarks: 'checked' }, PW);
    expect(skip.json()).toEqual({ processed: 0, qnns: [] });
  });

  it('a role that holds the permission but is not the configured review role is refused (FORBIDDEN_ROLE)', async () => {
    const id = await entry(hier!.ahuId);
    const res = await authPost(app, `${R}/entries/review`, tok.badrev, { entryIds: [id], action: 'approve', remarks: 'checked' }, PW);
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('FORBIDDEN_ROLE');
    expect((await get(id))!.approvalStatus).toBe('PENDING_REVIEW');
  });

  it('the review route takes its e-signature first: no password → REAUTH_REQUIRED', async () => {
    const id = await entry(hier!.ahuId);
    const res = await authPost(app, `${R}/entries/review`, tok.badrev, { entryIds: [id], action: 'approve', remarks: 'checked' });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ error: 'REAUTH_REQUIRED', action: 'REVIEW_REPLACEMENT_SCHEDULE' });
  });

  it('every workflow write takes its e-signature before it touches anything', async () => {
    const pa = await entry(hier!.ahuId, { approvalStatus: 'PENDING_APPROVAL' });
    const rj = await entry(hier!.ahuId, { approvalStatus: 'REJECTED' });
    const pr = await entry(hier!.ahuId);
    const calls: Array<[string, () => Promise<any>]> = [
      ['APPROVE_REPLACEMENT_SCHEDULE', () => authPost(app, `${R}/entries/approve`, tok.badrev, { entryIds: [pa], comment: 'released' })],
      ['REJECT_REPLACEMENT_SCHEDULE', () => authPost(app, `${R}/entries/reject`, tok.badrev, { entryIds: [pa], remarks: 'not now' })],
      // Resubmit has its own row since 2026-12-03 (D5); it was REVIEW_REPLACEMENT_SCHEDULE.
      ['RESUBMIT_REPLACEMENT_ENTRY', () => authPost(app, `${R}/entries/${rj}/resubmit`, tok.badrev, { scheduleDate: iso(day(5)), reason: 'date corrected' })],
    ];
    for (const [action, call] of calls) {
      const res = await call();
      expect(res.statusCode, action).toBe(401);
      expect(res.json()).toMatchObject({ error: 'REAUTH_REQUIRED', action });
    }
    // D03-09 (2026-12-01): a reviewer change from a role that is not the
    // configured review role is refused BEFORE the signature (it used to sign first).
    const notReviewer = await authPut(app, `${R}/entries/${pr}/review-edit`, tok.badrev, { scheduleDate: iso(day(5)), reason: 'date corrected' });
    expect([notReviewer.statusCode, notReviewer.json().error]).toEqual([403, 'FORBIDDEN_ROLE']);
    expect((await get(pa))!.approvalStatus).toBe('PENDING_APPROVAL');
    expect((await get(rj))!.approvalStatus).toBe('REJECTED');
    expect(iso((await get(pr))!.scheduleDate)).toBe(iso(day(0)));
  });

  it('a caller that cannot be identified is refused — separation of duties fails closed', async () => {
    const id = await entry(hier!.ahuId);
    await expect(reviewEntries({ userId: 'x', userRole: 'SUPER_ADMIN' } as any, [id], 'approve', 'checked'))
      .rejects.toMatchObject({ code: 'SELF_APPROVAL_FORBIDDEN', message: expect.stringContaining('could not be identified') });
  });

  it('the body is validated (bad action → 400)', async () => {
    const res = await authPost(app, `${R}/entries/review`, tok.rev, { entryIds: [randomUUID()], action: 'maybe' }, PW);
    expect(res.statusCode).toBe(400);
  });
});

describe('approval step', () => {
  it('approves PENDING_APPROVAL and legacy PENDING entries, clearing any rejection trail', async () => {
    const a = await entry(hier!.ahuId, { approvalStatus: 'PENDING_APPROVAL', reviewedBy: ids.rev });
    const b = await entry(hier!.ahuId, { approvalStatus: 'PENDING', rejectedBy: ids.rev, rejectionStage: 'REVIEW' });
    const res = await authPost(app, `${R}/entries/approve`, tok.appr, { entryIds: [a, b], comment: 'ok to run' }, PW);
    expect(res.statusCode).toBe(200);
    expect(res.json().processed).toBe(2);
    expect(await get(a)).toMatchObject({ approvalStatus: 'APPROVED', approvedBy: ids.appr, approvalRemarks: 'ok to run' });
    expect(await get(b)).toMatchObject({ approvalStatus: 'APPROVED', rejectedBy: null, rejectionStage: null });
    const audit = await prisma.auditTrail.findFirst({ where: { action: 'REPLACEMENT_SCHEDULE_APPROVED', targetId: a } });
    expect(audit!.afterValue).toMatchObject({ comment: 'ok to run' });
    const qnns = (await prisma.qualityNotification.findMany({ where: { pmScheduleEntryId: { in: [a, b] }, action: 'APPROVE' } })).map((q) => q.message);
    expect(qnns.every((m) => / Batch B-[0-9A-F]{6}: [12] of 2/.test(m ?? ''))).toBe(true);
  });

  it('an approval needs remarks, refused before the signature (D03-13); they are stored trimmed', async () => {
    const a = await entry(hier!.ahuId, { approvalStatus: 'PENDING_APPROVAL', reviewedBy: ids.rev });
    const bare = await authPost(app, `${R}/entries/approve`, tok.appr, { entryIds: [a] }, PW);
    expect([bare.statusCode, bare.json().error]).toEqual([400, 'VALIDATION']);
    expect((await get(a))!.approvalStatus).toBe('PENDING_APPROVAL');
    await authPost(app, `${R}/entries/approve`, tok.appr, { entryIds: [a], comment: '  released  ' }, PW);
    expect((await get(a))!.approvalRemarks).toBe('released');
  });

  it('the reviewer of an entry may not approve it', async () => {
    const a = await entry(hier!.ahuId, { approvalStatus: 'PENDING_APPROVAL', reviewedBy: ids.rev });
    const res = await authPost(app, `${R}/entries/approve`, tok.rev, { entryIds: [a], comment: 'released' }, PW);
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('SELF_APPROVAL_FORBIDDEN');
    expect((await get(a))!.approvalStatus).toBe('PENDING_APPROVAL');
  });

  it('unknown ids → 404; non-approval role → FORBIDDEN_ROLE', async () => {
    expect((await authPost(app, `${R}/entries/approve`, tok.appr, { entryIds: [randomUUID()], comment: 'released' }, PW)).statusCode).toBe(404);
    const a = await entry(hier!.ahuId, { approvalStatus: 'PENDING_APPROVAL' });
    const res = await authPost(app, `${R}/entries/approve`, tok.badrev, { entryIds: [a], comment: 'released' }, PW);
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('FORBIDDEN_ROLE');
  });

  it('reject at approval: blank-after-trim remarks refused, then REJECTED at APPROVAL', async () => {
    const legacy = await entry(hier!.ahuId, { approvalStatus: 'PENDING' });
    const a = await entry(hier!.ahuId, { approvalStatus: 'PENDING_APPROVAL' });
    const bad = await authPost(app, `${R}/entries/reject`, tok.appr, { entryIds: [a], remarks: '   x  ' }, PW);
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe('VALIDATION'); // refused before the signature (D03-13)
    const res = await authPost(app, `${R}/entries/reject`, tok.appr, { entryIds: [a, legacy], remarks: ' dates clash ' }, PW);
    expect(res.statusCode).toBe(200);
    expect(res.json().processed).toBe(2);
    expect((await get(legacy))!.approvalStatus).toBe('REJECTED');
    expect(await get(a)).toMatchObject({ approvalStatus: 'REJECTED', rejectionStage: 'APPROVAL', rejectedBy: ids.appr, approvalRemarks: 'dates clash' });
    const audit = await prisma.auditTrail.findFirst({ where: { action: 'REPLACEMENT_SCHEDULE_REJECTED', targetId: a } });
    expect(audit!.afterValue).toMatchObject({ stage: 'APPROVAL', remarks: 'dates clash' });
    expect((await authPost(app, `${R}/entries/reject`, tok.appr, { entryIds: [randomUUID()], remarks: 'nope nope' }, PW)).statusCode).toBe(404);
    const short = await authPost(app, `${R}/entries/reject`, tok.appr, { entryIds: [a], remarks: 'no' }, PW);
    expect(short.statusCode).toBe(400);
    // The schema has no minLength since 2026-12-01 (AJV counted spaces): the one
    // trimmed check answers, before the signature.
    expect(short.json().error).toBe('VALIDATION');
  });
});

describe('resubmit + reviewer edit', () => {
  it('only a REJECTED entry can be resubmitted; unknown → 404; a bad date → INVALID_DATE', async () => {
    const pending = await entry(hier!.ahuId);
    const r1 = await authPost(app, `${R}/entries/${pending}/resubmit`, tok.up, { scheduleDate: iso(day(10)) }, PW);
    expect(r1.statusCode).toBe(400);
    expect(r1.json().error).toBe('INVALID_STATUS');
    expect((await authPost(app, `${R}/entries/${randomUUID()}/resubmit`, tok.up, { scheduleDate: iso(day(10)) }, PW)).statusCode).toBe(404);
    const rej = await entry(hier!.ahuId, { approvalStatus: 'REJECTED' });
    const bad = await authPost(app, `${R}/entries/${rej}/resubmit`, tok.up, { scheduleDate: 'tomorrow' }, PW);
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe('INVALID_DATE');
  });

  it('workflow ON: resubmit → PENDING_REVIEW with recomputed window, cleared sign-offs, QNN + audit', async () => {
    const rej = await entry(hier!.ahuId, { approvalStatus: 'REJECTED', rejectedBy: ids.rev, rejectionStage: 'REVIEW', reviewedBy: ids.rev, approvalRemarks: 'x' });
    const date = iso(day(20));
    // An uploader role, not a Super Admin (2026-10-24: a Super Admin's own resubmit is approved at once — next test).
    const res = await authPost(app, `${R}/entries/${rej}/resubmit`, tok.badrev, { scheduleDate: date, toleranceDays: 2, qty: 5, reason: '  date corrected  ' }, PW);
    expect(res.statusCode).toBe(200);
    expect(res.json().qnn).toMatch(/^QN-/);
    const e = await get(rej);
    expect(e).toMatchObject({ approvalStatus: 'PENDING_REVIEW', qty: 5, toleranceDays: 2, rejectedBy: null, reviewedBy: null, approvalRemarks: null, rejectionStage: null, submittedBy: ids.badrev });
    expect(iso(e!.windowStart)).toBe(iso(day(18)));
    expect(iso(e!.windowEnd)).toBe(iso(day(22)));
    const a = await prisma.auditTrail.findFirst({ where: { action: 'REPLACEMENT_SCHEDULE_RESUBMITTED', targetId: rej } });
    expect(a!.afterValue).toMatchObject({ scheduleDate: date, toleranceDays: 2 });
    expect(a!.afterValue).not.toHaveProperty('superAdminExemptGates');
    expect(a!.reason).toBe('date corrected'); // the typed reason, trimmed (2026-12-01)
    expect((await prisma.qualityNotification.findFirst({ where: { pmScheduleEntryId: rej, action: 'RESUBMIT' } }))!.message).toMatch(/^Filter replacement for .+ resubmitted\. Waiting for review\.$/);
  });

  // 2026-10-24 (operator: a Super Admin's own work is not held).
  it('workflow ON: a Super Admin\'s own resubmit is approved at once, recorded REPLACEMENT_REVIEW', async () => {
    const rej = await entry(hier!.ahuId, { approvalStatus: 'REJECTED', rejectedBy: ids.rev, rejectionStage: 'REVIEW', reviewedBy: ids.rev });
    const res = await authPost(app, `${R}/entries/${rej}/resubmit`, tok.up, { scheduleDate: iso(day(40)), reason: 'date corrected' }, PW);
    expect(res.statusCode).toBe(200);
    expect(await get(rej)).toMatchObject({ approvalStatus: 'APPROVED', submittedBy: ids.up, reviewedBy: null, approvedBy: null });
    const a = await prisma.auditTrail.findFirst({ where: { action: 'REPLACEMENT_SCHEDULE_RESUBMITTED', targetId: rej } });
    expect(a!.afterValue).toMatchObject({ superAdminExemptGates: ['REPLACEMENT_REVIEW'] });
  });

  it('workflow OFF: resubmit goes straight to APPROVED and keeps the entry tolerance/qty when omitted', async () => {
    await setApproval({ ...WF_ON, workflowEnabled: false });
    try {
      const rej = await entry(hier!.ahuId, { approvalStatus: 'REJECTED', toleranceDays: 4, qty: 3 });
      const res = await authPost(app, `${R}/entries/${rej}/resubmit`, tok.up, { scheduleDate: iso(day(30)), reason: 'date corrected' }, PW);
      expect(res.statusCode).toBe(200);
      const e = await get(rej);
      expect(e).toMatchObject({ approvalStatus: 'APPROVED', toleranceDays: 4, qty: 3 });
      expect(iso(e!.windowEnd)).toBe(iso(day(34)));
    } finally {
      await setApproval(WF_ON);
    }
  });

  it('reviewer edit: only PENDING_REVIEW, unknown → 404, bad date → 400, wrong role → 403', async () => {
    const appr = await entry(hier!.ahuId, { approvalStatus: 'APPROVED' });
    const r1 = await authPut(app, `${R}/entries/${appr}/review-edit`, tok.rev, { scheduleDate: iso(day(5)) }, PW);
    expect(r1.statusCode).toBe(400);
    expect(r1.json().error).toBe('INVALID_STATUS');
    expect((await authPut(app, `${R}/entries/${randomUUID()}/review-edit`, tok.rev, { scheduleDate: iso(day(5)) }, PW)).statusCode).toBe(404);
    const pend = await entry(hier!.ahuId);
    const bad = await authPut(app, `${R}/entries/${pend}/review-edit`, tok.rev, { scheduleDate: '2026-13-45x' }, PW);
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe('INVALID_DATE');
    const forb = await authPut(app, `${R}/entries/${pend}/review-edit`, tok.badrev, { scheduleDate: iso(day(5)) }, PW);
    expect(forb.statusCode).toBe(403);
    expect(forb.json().error).toBe('FORBIDDEN_ROLE');
  });

  // 2026-12-01 (remarks mandatory, D2): a resubmit and a reviewer change say why.
  // Both routes used to take the signature FIRST; the refusals now run before it.
  it('resubmit and reviewer edit need a reason, refused before the signature; a valid one is the audit reason', async () => {
    const sigs = (since: Date) => prisma.auditTrail.count({ where: { userId: U.badrev, timestamp: { gte: since }, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } } });
    const rej = await entry(hier!.ahuId, { approvalStatus: 'REJECTED' });
    const pend = await entry(hier!.ahuId);
    // badrev's role carries the REVIEW_REPLACEMENT_SCHEDULE + RESUBMIT_REPLACEMENT_ENTRY signatures; make it the review role here.
    await setApproval({ ...WF_ON, reviewRole: ROLE_REV });
    try {
      for (const reason of [undefined, '', '     ', ' ab ']) {
        const body = (b: Record<string, unknown>) => (reason === undefined ? b : { ...b, reason });
        const since = new Date();
        const r1 = await authPost(app, `${R}/entries/${rej}/resubmit`, tok.badrev, body({ scheduleDate: iso(day(6)) }), PW);
        expect([r1.statusCode, r1.json().error], String(reason)).toEqual([400, 'REMARKS_REQUIRED']);
        const r2 = await authPut(app, `${R}/entries/${pend}/review-edit`, tok.badrev, body({ scheduleDate: iso(day(6)) }), PW);
        expect([r2.statusCode, r2.json().error], String(reason)).toEqual([400, 'REMARKS_REQUIRED']);
        expect(await sigs(since)).toBe(0);
      }
      const longSince = new Date();
      expect((await authPost(app, `${R}/entries/${rej}/resubmit`, tok.badrev, { scheduleDate: iso(day(6)), reason: 'r'.repeat(2001) }, PW)).statusCode).toBe(400);
      expect(await sigs(longSince)).toBe(0);
      expect((await get(rej))!.approvalStatus).toBe('REJECTED');
      expect(iso((await get(pend))!.scheduleDate)).toBe(iso(day(0)));

      const ok = await authPut(app, `${R}/entries/${pend}/review-edit`, tok.badrev, { scheduleDate: iso(day(6)), reason: '  moved to the shutdown  ' }, PW);
      expect(ok.statusCode, ok.body).toBe(200);
      expect((await prisma.auditTrail.findFirst({ where: { action: 'REPLACEMENT_SCHEDULE_REVIEW_MODIFIED', targetId: pend } }))!.reason).toBe('moved to the shutdown');
    } finally {
      await setApproval(WF_ON);
    }
  });

  // 2026-12-01: a re-submission is held to step 1 of the separation-of-duties
  // chain, the configured UPLOAD role, as the upload is. Before the signature.
  it('a role holding REPLACEMENT_SCHEDULE_UPLOAD but not the configured upload role cannot resubmit (FORBIDDEN_ROLE, no REAUTH row); a Super Admin still can', async () => {
    const sigs = (since: Date) => prisma.auditTrail.count({ where: { userId: U.badrev, timestamp: { gte: since }, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } } });
    const rej = await entry(hier!.ahuId, { approvalStatus: 'REJECTED' });
    await setApproval({ ...WF_ON, uploadRole: ['SUPERVISOR'] });
    try {
      let since = new Date();
      const refused = await authPost(app, `${R}/entries/${rej}/resubmit`, tok.badrev, { scheduleDate: iso(day(6)), reason: 'date corrected' }, PW);
      expect([refused.statusCode, refused.json().error]).toEqual([403, 'FORBIDDEN_ROLE']);
      expect(refused.json().message).toBe('Only users with role "SUPERVISOR" can re-submit replacement schedules');
      expect(await sigs(since)).toBe(0);
      expect((await get(rej))!.approvalStatus).toBe('REJECTED');

      // The configured upload role passes, signed (badrev's role carries RESUBMIT_REPLACEMENT_ENTRY).
      await setApproval({ ...WF_ON, uploadRole: [ROLE_REV] });
      since = new Date();
      const ok = await authPost(app, `${R}/entries/${rej}/resubmit`, tok.badrev, { scheduleDate: iso(day(6)), reason: 'date corrected' }, PW);
      expect(ok.statusCode, ok.body).toBe(200);
      expect(await sigs(since)).toBe(1);
      expect((await get(rej))!.approvalStatus).toBe('PENDING_REVIEW');

      // A Super Admin passes whatever the upload role; its own work is still approved at once (2026-10-24).
      const rej2 = await entry(hier!.ahuId, { approvalStatus: 'REJECTED' });
      await setApproval({ ...WF_ON, uploadRole: ['SUPERVISOR'] });
      const sa = await authPost(app, `${R}/entries/${rej2}/resubmit`, tok.up, { scheduleDate: iso(day(6)), reason: 'date corrected' }, PW);
      expect(sa.statusCode, sa.body).toBe(200);
      expect(await get(rej2)).toMatchObject({ approvalStatus: 'APPROVED', submittedBy: ids.up });
    } finally {
      await setApproval(WF_ON);
    }
  });

  // 2026-12-01: qty is an Int column; a larger value reached Prisma and answered a bare 500.
  it('an over-large qty is a clean 400 on resubmit and reviewer edit (schema maximum), before the signature; the Int maximum itself is accepted', async () => {
    const sigs = (since: Date) => prisma.auditTrail.count({ where: { userId: { in: [U.up, U.rev] }, timestamp: { gte: since }, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } } });
    const rej = await entry(hier!.ahuId, { approvalStatus: 'REJECTED' });
    const pend = await entry(hier!.ahuId);
    const since = new Date();
    const tooBig = 2147483648;
    const r1 = await authPost(app, `${R}/entries/${rej}/resubmit`, tok.up, { scheduleDate: iso(day(6)), qty: tooBig, reason: 'qty corrected' }, PW);
    expect(r1.statusCode, r1.body).toBe(400);
    const r2 = await authPut(app, `${R}/entries/${pend}/review-edit`, tok.rev, { scheduleDate: iso(day(6)), qty: tooBig, reason: 'qty corrected' }, PW);
    expect(r2.statusCode, r2.body).toBe(400);
    expect(internalErrors).toEqual([]);
    expect(await sigs(since)).toBe(0);
    expect((await get(rej))!.approvalStatus).toBe('REJECTED');
    expect((await get(pend))!.qty).toBe(2);
    const max = await authPut(app, `${R}/entries/${pend}/review-edit`, tok.rev, { scheduleDate: iso(day(6)), qty: 2147483647, reason: 'qty corrected' }, PW);
    expect(max.statusCode, max.body).toBe(200);
    expect((await get(pend))!.qty).toBe(2147483647);
  });

  it('reviewer edit moves the date in place, stays in review, stamps the reviewer, QNN EDIT + audit', async () => {
    const pend = await entry(hier!.ahuId, { toleranceDays: 1, qty: 2 });
    const res = await authPut(app, `${R}/entries/${pend}/review-edit`, tok.rev, { scheduleDate: iso(day(9)), reason: 'moved to shutdown' }, PW);
    expect(res.statusCode).toBe(200);
    const e = await get(pend);
    expect(e).toMatchObject({ approvalStatus: 'PENDING_REVIEW', reviewedBy: ids.rev, toleranceDays: 1, qty: 2 });
    expect(iso(e!.scheduleDate)).toBe(iso(day(9)));
    expect(iso(e!.windowStart)).toBe(iso(day(8)));
    const res2 = await authPut(app, `${R}/entries/${pend}/review-edit`, tok.rev, { scheduleDate: iso(day(9)), toleranceDays: 0, qty: 7, reason: 'qty recounted' }, PW);
    expect(res2.json()).toMatchObject({ qty: 7, toleranceDays: 0 });
    expect(await prisma.auditTrail.count({ where: { action: 'REPLACEMENT_SCHEDULE_REVIEW_MODIFIED', targetId: pend } })).toBe(2);
    const reasons = (await prisma.auditTrail.findMany({ where: { action: 'REPLACEMENT_SCHEDULE_REVIEW_MODIFIED', targetId: pend }, orderBy: { chainPosition: 'asc' } })).map((r) => r.reason);
    expect(reasons).toEqual(['moved to shutdown', 'qty recounted']);
    expect(await prisma.qualityNotification.count({ where: { pmScheduleEntryId: pend, action: 'EDIT' } })).toBe(2);
  });
});

describe('task reads', () => {
  let ahuT = ''; let fA = ''; let fB = '';
  const E: Record<string, string> = {};

  beforeAll(async () => {
    ahuT = await newAhu('TASK');
    fA = await filterUnder(ahuT, 'TA');
    fB = await filterUnder(ahuT, 'TB');
    E.due = await entry(ahuT, { approvalStatus: 'APPROVED', qty: 2, qtyReplaced: 0 });
    E.inprog = await entry(ahuT, { approvalStatus: 'APPROVED', qty: 2, qtyReplaced: 1 });
    E.done = await entry(ahuT, { approvalStatus: 'APPROVED', qty: 2, qtyReplaced: 2 });
    E.future = await entry(ahuT, { approvalStatus: 'APPROVED', windowStart: day(10), windowEnd: day(14), scheduleDate: day(12) });
    E.missed = await entry(ahuT, { approvalStatus: 'APPROVED', windowStart: day(-14), windowEnd: day(-10), scheduleDate: day(-12) });
    E.review = await entry(ahuT, { approvalStatus: 'PENDING_REVIEW' });
    // qtyReplaced says done, but no filter of the AHU was replaced for it.
    E.counter = await entry(ahuT, { approvalStatus: 'APPROVED', qty: 2, qtyReplaced: 2 });
    // Progress (fA and fB are the micron-10 filters the rows cover): fA replaced (newFilterId = fA) for E.inprog, both for E.done.
    await prisma.replacementExecution.createMany({ data: [
      { entryId: E.inprog, oldFilterId: randomUUID(), newFilterId: fA, performedBy: ids.rpl },
      { entryId: E.done, oldFilterId: randomUUID(), newFilterId: fA, performedBy: ids.rpl },
      { entryId: E.done, oldFilterId: randomUUID(), newFilterId: fB, performedBy: ids.rpl },
      { entryId: E.done, oldFilterId: randomUUID(), newFilterId: null, performedBy: ids.rpl },
    ] });
  }, 60_000);

  it('GET / derives COMPLETED / IN_PROGRESS / DUE / PENDING / MISSED from the AHU-filter rule + window, with each row\'s replaced filters', async () => {
    const res = await authGet(app, R, tok.up);
    const mine = res.json().data.find((s: any) => s.id === scheduleId);
    const row = (id: string) => mine.entries.find((e: any) => e.id === id);
    const status = (id: string) => row(id).computedStatus;
    expect([status(E.done), status(E.inprog), status(E.due), status(E.future), status(E.missed)])
      .toEqual(['COMPLETED', 'IN_PROGRESS', 'DUE', 'PENDING', 'MISSED']);
    // 2026-10-24: the page used qtyReplaced >= qty, the tablet and the cleaning
    // block the AHU filters — this row read COMPLETED here and DUE there.
    expect(row(E.counter)).toMatchObject({ computedStatus: 'DUE', total: 2, replaced: 0, replacements: [] });
    expect(row(E.inprog)).toMatchObject({ total: 2, replaced: 1 });
    expect(row(E.inprog).replacements).toEqual([expect.objectContaining({ filterId: fA, performedAt: expect.any(String) })]);
    expect(row(E.done).replacements.map((r: any) => r.filterId).sort()).toEqual([fA, fB].sort());
  });

  it('/due lists only APPROVED entries whose window spans today and that are DUE / IN_PROGRESS', async () => {
    const res = await authGet(app, `${R}/due`, tok.op);
    expect(res.statusCode).toBe(200);
    const mine = res.json().data.filter((e: any) => e.ahuId === ahuT);
    expect(mine.map((e: any) => e.id).sort()).toEqual([E.due, E.inprog, E.counter].sort());
    expect(mine.find((e: any) => e.id === E.inprog)).toMatchObject({ computedStatus: 'IN_PROGRESS', qtyRemaining: 1 });
  });

  it('/tasks reports live AHU-filter progress for every APPROVED entry', async () => {
    const res = await authGet(app, `${R}/tasks`, tok.op);
    expect(res.statusCode).toBe(200);
    const mine = new Map(res.json().data.filter((e: any) => e.ahuId === ahuT).map((e: any) => [e.id, e]));
    expect(mine.has(E.review)).toBe(false);
    expect(mine.get(E.done)).toMatchObject({ total: 2, remaining: 0, replaced: 2, computedStatus: 'COMPLETED', qty: 2, qtyRemaining: 0 });
    expect(mine.get(E.inprog)).toMatchObject({ total: 2, remaining: 1, replaced: 1, computedStatus: 'IN_PROGRESS', replacedNewFilterIds: [fA] });
    // A11 (2026-12-03): who replaced each credited filter, and when - the tablet's
    // Completed tab shows it. Same records as the web list's `replacements`.
    expect(mine.get(E.inprog).replacements).toEqual([expect.objectContaining({ filterId: fA, performedAt: expect.any(String) })]);
    expect('performedByName' in mine.get(E.inprog).replacements[0]).toBe(true);
    expect(mine.get(E.done).replacements.map((r: any) => r.filterId).sort()).toEqual([fA, fB].sort());
    expect(mine.get(E.due).replacements).toEqual([]);
    expect(mine.get(E.due)).toMatchObject({ remaining: 2, computedStatus: 'DUE' });
    expect(mine.get(E.future)).toMatchObject({ computedStatus: 'PENDING' });
    expect(mine.get(E.missed)).toMatchObject({ computedStatus: 'MISSED' });
  });

  it('/blocked-filters blocks the unreplaced filters of an AHU with a MISSED entry; the single-filter check agrees', async () => {
    const res = await authGet(app, `${R}/blocked-filters`, tok.op);
    expect(res.statusCode).toBe(200);
    expect(res.json().filterIds).toEqual(expect.arrayContaining([fA, fB]));
    expect(await isFilterBlockedForCleaning(fA)).toBe(true);
    expect(await isFilterBlockedForCleaning(randomUUID())).toBe(false);
  });

  it('the single-filter cleaning check is false for a filter whose AHU has no approved entry, or that is no longer active', async () => {
    const quiet = await newAhu('QUIET');
    const fq = await filterUnder(quiet, 'Q1');
    expect(await isFilterBlockedForCleaning(fq)).toBe(false);
    const late = await newAhu('LATEINACT');
    const fl = await filterUnder(late, 'LI1');
    await entry(late, { approvalStatus: 'APPROVED', windowStart: day(-14), windowEnd: day(-10), scheduleDate: day(-12) });
    expect(await isFilterBlockedForCleaning(fl)).toBe(true);
    await prisma.assetInstance.update({ where: { id: fl }, data: { isActive: false } });
    expect(await isFilterBlockedForCleaning(fl)).toBe(false);
  });

  it('a soft-deleted AHU produces no task', async () => {
    const ahuGone = await newAhu('GONE');
    const e = await entry(ahuGone, { approvalStatus: 'APPROVED' });
    await prisma.assetInstance.update({ where: { id: ahuGone }, data: { isActive: false } });
    const due = (await authGet(app, `${R}/due`, tok.op)).json().data.map((x: any) => x.id);
    const tasks = (await authGet(app, `${R}/tasks`, tok.op)).json().data.map((x: any) => x.id);
    expect(due).not.toContain(e);
    expect(tasks).not.toContain(e);
  });

  it('the three task reads refuse a role with none of the task permissions', async () => {
    for (const p of ['/due', '/tasks', '/blocked-filters']) {
      expect((await authGet(app, `${R}${p}`, tok.none)).statusCode, p).toBe(403);
    }
  });
});

describe('POST /entries/:id/execute', () => {
  const exec = (entryId: string, body: Record<string, unknown>, t = tok.rpl, pw: string | null = PW) =>
    authPost(app, `${R}/entries/${entryId}/execute`, t, body, pw ?? undefined);

  it('requires FILTER_REPLACE, then the REPLACE_FILTER e-signature', async () => {
    const id = await entry(hier!.ahuId, { approvalStatus: 'APPROVED' });
    const f = await filterUnder(hier!.ahuId, 'SIG');
    expect((await exec(id, { oldFilterId: f, remarks: 'media torn' }, tok.op)).statusCode).toBe(403);
    const nopw = await exec(id, { oldFilterId: f, remarks: 'media torn' }, tok.rpl, null);
    expect(nopw.statusCode).toBe(401);
    expect(nopw.json()).toMatchObject({ error: 'REAUTH_REQUIRED', action: 'REPLACE_FILTER' });
  });

  // D03-09 (2026-10-24): the refusals run BEFORE the signature, so a request that
  // cannot succeed costs no password and writes no REAUTH_* row.
  it('a refused execute asks for no password', async () => {
    const id = await entry(hier!.ahuId, { approvalStatus: 'APPROVED' });
    expect((await exec(randomUUID(), { oldFilterId: randomUUID() }, tok.rpl, null)).statusCode).toBe(404);
    expect((await exec(id, { oldFilterId: randomUUID() }, tok.rpl, null)).json()).toMatchObject({ error: 'NOT_FOUND', message: 'Filter not found' });
  });

  it('unknown entry → 404; unapproved → 409; unknown filter → 404; filter of another AHU → 409', async () => {
    expect((await exec(randomUUID(), { oldFilterId: randomUUID() })).statusCode).toBe(404);
    const pend = await entry(hier!.ahuId, { approvalStatus: 'PENDING_APPROVAL' });
    const r2 = await exec(pend, { oldFilterId: randomUUID() });
    expect(r2.statusCode).toBe(409);
    expect(r2.json().error).toBe('ENTRY_NOT_APPROVED');
    const ok = await entry(hier!.ahuId, { approvalStatus: 'APPROVED' });
    const r3 = await exec(ok, { oldFilterId: randomUUID() });
    expect(r3.statusCode).toBe(404);
    expect(r3.json().message).toBe('Filter not found');
    const otherAhu = await newAhu('OTHER');
    const stray = await filterUnder(otherAhu, 'STRAY');
    const r4 = await exec(ok, { oldFilterId: stray });
    expect(r4.statusCode).toBe(409);
    expect(r4.json().error).toBe('FILTER_NOT_IN_TASK_AHU');
    expect((await prisma.assetInstance.findUnique({ where: { id: stray } }))!.isActive).toBe(true);
  });

  it('an AHU whose filters are all replaced for the task refuses another (ALREADY_COMPLETE)', async () => {
    const ahu = await newAhu('DONE');
    const f = await filterUnder(ahu, 'D1');
    const id = await entry(ahu, { approvalStatus: 'APPROVED' });
    await prisma.replacementExecution.create({ data: { entryId: id, oldFilterId: randomUUID(), newFilterId: f, performedBy: ids.rpl } });
    const res = await exec(id, { oldFilterId: f });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('ALREADY_COMPLETE');
  });

  it('replaces filter by filter: IN_PROGRESS then COMPLETED, each execution recorded (in window, remarks sanitised)', async () => {
    const ahu = await newAhu('EXEC');
    const f1 = await filterUnder(ahu, 'E1');
    const f2 = await filterUnder(ahu, 'E2');
    const id = await entry(ahu, { approvalStatus: 'APPROVED', qty: 2 });

    const r1 = await exec(id, { oldFilterId: f1, remarks: '<b>swapped</b>', sneaky: 'dropped' });
    expect(r1.statusCode).toBe(200);
    const b1 = r1.json();
    expect(b1).toMatchObject({ success: true, total: 2, replaced: 1, qtyReplaced: 1, qtyRemaining: 1, status: 'IN_PROGRESS', newFilterName: `cvoW${S}-E1-01` });
    expect((await prisma.assetInstance.findUnique({ where: { id: f1 } }))!.isActive).toBe(false);
    const x1 = await prisma.replacementExecution.findFirst({ where: { entryId: id, oldFilterId: f1 } });
    expect(x1).toMatchObject({ newFilterId: b1.newFilterId, performedBy: ids.rpl, performedByName: U.rpl, isWithinWindow: true });
    expect(x1!.remarks).toBe('<b>swapped</b>'); // stored as typed (DECISIONS #83; it used to be escaped)

    // Remarks are required since 2026-12-01 and stored trimmed.
    const r2 = await exec(id, { oldFilterId: f2, remarks: '  second swap  ' });
    expect(r2.json()).toMatchObject({ total: 2, replaced: 2, qtyRemaining: 0, status: 'COMPLETED' });
    expect((await prisma.replacementExecution.findFirst({ where: { entryId: id, oldFilterId: f2 } }))!.remarks).toBe('second swap');
    expect((await get(id))).toMatchObject({ qtyReplaced: 2, status: 'COMPLETED' });
  });

  // 2026-10-24: a row that is only PART done refused nothing here — the filter its
  // own replacement had just put in could be replaced again (a stale tablet list:
  // a second tablet, or a batch that partly failed), using a new filter for no count.
  it('a filter the row is already credited with is refused, before the signature, and nothing is written', async () => {
    const ahu = await newAhu('CRED');
    const f1 = await filterUnder(ahu, 'C1');
    await filterUnder(ahu, 'C2');
    const id = await entry(ahu, { approvalStatus: 'APPROVED' });
    const fitted = (await exec(id, { oldFilterId: f1, remarks: 'media torn' })).json().newFilterId as string;
    const execsBefore = await prisma.replacementExecution.count({ where: { entryId: id } });
    // 2026-12-01: when it was replaced, in the configured Date/Time format (it was
    // the UTC ISO day). MM/DD/YYYY + 24-hour is neither ISO nor the default.
    const dt = { dateFormat: 'MM/DD/YYYY', timeFormat: '24-hour', timezone: 'Asia/Kolkata' };
    const cfg = installConfigOverrides({ datetime: dt });
    let again: Awaited<ReturnType<typeof exec>>;
    try {
      again = await exec(id, { oldFilterId: fitted }, tok.rpl, null);
    } finally {
      cfg.passthrough('datetime');
    }
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ error: 'ALREADY_REPLACED_FOR_TASK' });
    const performedAt = (await prisma.replacementExecution.findFirst({ where: { entryId: id } }))!.performedAt;
    const when = formatDateTimeWith(dt, performedAt);
    expect(when).toMatch(/^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/);
    expect(again.json().message).toBe(`Filter "cvoW${S}-C1-01" was already replaced for this task (${when} by ${U.rpl}).`);
    expect(await prisma.replacementExecution.count({ where: { entryId: id } })).toBe(execsBefore);
    expect((await prisma.assetInstance.findUnique({ where: { id: fitted } }))!.isActive).toBe(true);
  });

  it('the same filter cannot be replaced twice: once retired it has left the AHU, so the task refuses it', async () => {
    const ahu = await newAhu('TWICE');
    const f1 = await filterUnder(ahu, 'T1');
    await filterUnder(ahu, 'T2');
    const id = await entry(ahu, { approvalStatus: 'APPROVED' });
    expect((await exec(id, { oldFilterId: f1, remarks: 'media torn' })).statusCode).toBe(200);
    const before = await prisma.assetInstance.count({ where: { parentId: ahu } });
    const again = await exec(id, { oldFilterId: f1, remarks: 'media torn' });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe('FILTER_NOT_IN_TASK_AHU');
    expect(await prisma.assetInstance.count({ where: { parentId: ahu } })).toBe(before);
  });

  // 2026-12-01: the remarks were optional here (`remarks ?? ''`), bypassing the
  // rule /replace applies. Now required, checked before the REPLACE_FILTER signature.
  it('remarks are required (>= 3 once trimmed), refused before the signature; nothing is replaced', async () => {
    const ahu = await newAhu('RMK');
    const f = await filterUnder(ahu, 'R1');
    const id = await entry(ahu, { approvalStatus: 'APPROVED', qty: 1 });
    for (const remarks of [undefined, '', '   ', ' x ', 'r'.repeat(2001)]) {
      const since = new Date();
      const res = await exec(id, remarks === undefined ? { oldFilterId: f } : { oldFilterId: f, remarks });
      expect(res.statusCode, String(remarks)).toBe(400);
      if (remarks === undefined || remarks.length <= 2000) expect(res.json().error).toBe('REMARKS_REQUIRED');
      expect(await prisma.auditTrail.count({ where: { userId: U.rpl, timestamp: { gte: since }, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } } })).toBe(0);
    }
    expect(await prisma.replacementExecution.count({ where: { entryId: id } })).toBe(0);
    expect((await prisma.assetInstance.findUnique({ where: { id: f } }))!.isActive).toBe(true);

    const ok = await exec(id, { oldFilterId: f, remarks: '  media torn  ' });
    expect(ok.statusCode, ok.body).toBe(200);
    filterIds.push(ok.json().newFilterId);
    expect((await prisma.replacementExecution.findFirst({ where: { entryId: id } }))!.remarks).toBe('media torn');
    // The replacement's FILTER_REPLACED audit row carries them as its reason (filter-operations replace()).
    expect((await prisma.auditTrail.findFirst({ where: { action: 'FILTER_REPLACED', targetId: f }, orderBy: { chainPosition: 'desc' } }))?.reason).toBe('media torn');
    // The list page and the export show it, against the filter it replaced.
    const web = (await authGet(app, R, tok.up)).json().data.find((x: any) => x.id === scheduleId);
    const row = web.entries.find((e: any) => e.id === id);
    expect(row.executions).toEqual([expect.objectContaining({ oldFilterId: f, oldFilterName: `cvoW${S}-R1-00`, remarks: 'media torn', performedByName: U.rpl })]);
  });

  it('a replacement after the window closed is recorded as outside the window', async () => {
    const ahu = await newAhu('LATE');
    const f = await filterUnder(ahu, 'L1');
    const id = await entry(ahu, { approvalStatus: 'APPROVED', windowStart: day(-9), windowEnd: day(-5), scheduleDate: day(-7) });
    const res = await exec(id, { oldFilterId: f, remarks: 'late' });
    expect(res.statusCode).toBe(200);
    expect((await prisma.replacementExecution.findFirst({ where: { entryId: id } }))!.isWithinWindow).toBe(false);
  });
});

// 2026-10-24 (operator: "when a filter is replaced it's not showing replaced"). An
// AHU usually has one schedule row per micron, and each row counts every filter
// of the AHU. A row counted a filter only while the filter its replacement put in
// was still active, so replacing that filter again — for the other row, or from
// the Filters page — took the count away: on CWH/RDU the micron-1 row read 1 of 6
// after 7 replacements, a filter fitted five minutes earlier was swapped again
// because the tablet asked for it, and the AHU was blocked from cleaning.
describe('rows on one AHU: one per micron, and a replacement stays counted', () => {
  const exec = (entryId: string, oldFilterId: string) =>
    authPost(app, `${R}/entries/${entryId}/execute`, tok.rpl, { oldFilterId, remarks: 'replaced on schedule' }, PW);
  const tasks = async (ahuId: string) => {
    const res = await authGet(app, `${R}/tasks`, tok.op);
    expect(res.statusCode).toBe(200);
    return new Map<string, any>(res.json().data.filter((e: any) => e.ahuId === ahuId).map((e: any) => [e.id, e]));
  };

  // 2026-10-24 (credit follows the slot) under the 2026-10-26 rule: a row covers
  // its micron's filters only. Row A (1 µm, now) and row C (1 µm, later) cover
  // f1 + f2; row B (15 µm) covers g1 alone.
  it('a row covers its micron only; replacing a filter again for a later row (or from the Filters page) keeps the first row complete; web, tablet and the cleaning block agree', async () => {
    const ahu = await newAhu('TWO');
    const f1 = await filterUnder(ahu, 'W1', { micron: '1' });
    const f2 = await filterUnder(ahu, 'W2', { micron: '1' });
    const g1 = await filterUnder(ahu, 'G1', { micron: '15' });
    const A = await entry(ahu, { approvalStatus: 'APPROVED', filterMicron: '1' });
    const B = await entry(ahu, { approvalStatus: 'APPROVED', filterMicron: '15', qty: 1 });
    const C = await entry(ahu, { approvalStatus: 'APPROVED', filterMicron: '1', windowStart: day(30), windowEnd: day(34), scheduleDate: day(32) });

    let t = await tasks(ahu);
    expect(t.get(A)).toMatchObject({ total: 2, remaining: 2, computedStatus: 'DUE' });
    expect([...t.get(A).toReplaceFilterIds].sort()).toEqual([f1, f2].sort());
    expect(t.get(B)).toMatchObject({ total: 1, remaining: 1, toReplaceFilterIds: [g1], memberFilterIds: [g1] });
    // A filter of another micron is refused before the signature, naming both microns.
    const wrong = await authPost(app, `${R}/entries/${B}/execute`, tok.rpl, { oldFilterId: f1 });
    expect(wrong.statusCode).toBe(409);
    expect(wrong.json()).toMatchObject({ error: 'FILTER_NOT_IN_TASK_MICRON' });
    expect(wrong.json().message).toContain('micron 1');
    expect(wrong.json().message).toContain('micron 15');

    // A retired filter leaves its AHU (parentId cleared), so the afterAll sweep by
    // AHU cannot find the ones replaced twice here: each is registered as made.
    const a1 = (await exec(A, f1)).json().newFilterId as string;
    filterIds.push(a1);
    const a2r = await exec(A, f2);
    expect(a2r.json()).toMatchObject({ status: 'COMPLETED', total: 2, replaced: 2, qtyRemaining: 0 });
    const a2 = a2r.json().newFilterId as string;
    filterIds.push(a2);

    // Row C replaces the filter row A put in.
    const c1r = await exec(C, a1);
    expect(c1r.statusCode, c1r.body).toBe(200);
    expect(c1r.json()).toMatchObject({ status: 'IN_PROGRESS', total: 2, replaced: 1, qtyRemaining: 1 });
    const c1 = c1r.json().newFilterId as string;
    filterIds.push(c1);

    t = await tasks(ahu);
    expect(t.get(A)).toMatchObject({ total: 2, replaced: 2, remaining: 0, computedStatus: 'COMPLETED' });
    expect([...t.get(A).replacedNewFilterIds].sort()).toEqual([c1, a2].sort());
    expect(t.get(C)).toMatchObject({ total: 2, replaced: 1, replacedNewFilterIds: [c1], toReplaceFilterIds: [a2] });
    expect(t.get(B)).toMatchObject({ total: 1, replaced: 0 });
    // The tablet no longer offers the slot to row A, and the server refuses it.
    expect((await exec(A, c1)).json().error).toBe('ALREADY_COMPLETE');

    // A replace from the Filters page (not a schedule task) keeps the credit too.
    const ctx = { userId: U.rpl, userSub: ids.rpl, userRole: 'SUPER_ADMIN', ipAddress: '127.0.0.1', sessionId: 'two-rows' };
    const p = (await new FilterOperationsService().replace(ctx, a2, 'media torn') as any).newFilterId as string;
    filterIds.push(p);
    t = await tasks(ahu);
    expect(t.get(A)).toMatchObject({ replaced: 2, computedStatus: 'COMPLETED' });
    expect([...t.get(A).replacedNewFilterIds].sort()).toEqual([c1, p].sort());
    // ...and the new filter takes the old one's place on the later row: Qty unchanged.
    expect(t.get(C)).toMatchObject({ total: 2, replaced: 1, toReplaceFilterIds: [p] });

    // The web schedule page says the same, per filter, and lists each row's filters.
    const web = (await authGet(app, R, tok.up)).json().data.find((x: any) => x.id === scheduleId);
    const row = (id: string) => web.entries.find((e: any) => e.id === id);
    expect(row(A)).toMatchObject({ computedStatus: 'COMPLETED', currentQty: 2, total: 2, replaced: 2 });
    expect(row(A).replacements.map((r: any) => r.filterId).sort()).toEqual([c1, p].sort());
    expect(row(C)).toMatchObject({ computedStatus: 'PENDING', replaced: 1 });
    expect(row(C).replacements.map((r: any) => r.filterId)).toEqual([c1]);
    expect(row(B)).toMatchObject({ currentQty: 1, memberFilterIds: [g1] });

    // Rows A and C close: only C's unreplaced filter is blocked; the 15 µm filter is not.
    await prisma.replacementScheduleEntry.updateMany({ where: { id: { in: [A, C] } }, data: { windowStart: day(-9), windowEnd: day(-5), scheduleDate: day(-7) } });
    t = await tasks(ahu);
    expect(t.get(A).computedStatus).toBe('COMPLETED');
    expect(t.get(C).computedStatus).toBe('MISSED');
    const blocked = new Set<string>((await authGet(app, `${R}/blocked-filters`, tok.op)).json().filterIds);
    expect(blocked.has(p)).toBe(true);
    expect(blocked.has(c1)).toBe(false);
    expect(blocked.has(g1)).toBe(false);
    expect(await isFilterBlockedForCleaning(p)).toBe(true);
    expect(await isFilterBlockedForCleaning(c1)).toBe(false);
    expect(await isFilterBlockedForCleaning(g1)).toBe(false);
  });
});

// Operator rule 2026-10-26 ("Qty follows the AHU"), the agreed table:
// added → +1 on future / pending / in-window rows; retired or deleted → −1 (an
// overdue row too); replaced → no change; overdue → takes no new filter and never
// blocks it; completed → frozen. A new filter counts once approved.
describe('Qty follows the AHU (2026-10-26)', () => {
  const exec = (entryId: string, oldFilterId: string) =>
    authPost(app, `${R}/entries/${entryId}/execute`, tok.rpl, { oldFilterId, remarks: 'replaced on schedule' }, PW);
  const task = async (entryId: string) => {
    const res = await authGet(app, `${R}/tasks`, tok.op);
    expect(res.statusCode).toBe(200);
    return res.json().data.find((e: any) => e.id === entryId);
  };
  const webRow = async (entryId: string) =>
    (await authGet(app, R, tok.up)).json().data.find((x: any) => x.id === scheduleId).entries.find((e: any) => e.id === entryId);
  const OVERDUE = { windowStart: day(-14), windowEnd: day(-10), scheduleDate: day(-12) };
  const FUTURE = { windowStart: day(20), windowEnd: day(24), scheduleDate: day(22) };

  it('a pending row and an in-window row take a filter of their micron added later; another micron changes nothing', async () => {
    const ahu = await newAhu('ADD');
    const f1 = await filterUnder(ahu, 'AD1');
    const future = await entry(ahu, { approvalStatus: 'APPROVED', qty: 1, ...FUTURE });
    const now = await entry(ahu, { approvalStatus: 'APPROVED', qty: 1 });
    expect(await task(future)).toMatchObject({ total: 1, computedStatus: 'PENDING' });

    const fNew = await filterUnder(ahu, 'AD2', { installedAt: new Date() });
    await filterUnder(ahu, 'AD3', { micron: '5', installedAt: new Date() });
    expect(await task(future)).toMatchObject({ total: 2, remaining: 2 });
    expect([...(await task(future)).toReplaceFilterIds].sort()).toEqual([f1, fNew].sort());
    expect(await task(now)).toMatchObject({ total: 2, remaining: 2, computedStatus: 'DUE' });
    // The uploaded Qty stays the approved record; the page shows today's beside it.
    expect(await webRow(future)).toMatchObject({ qty: 1, currentQty: 2 });
  });

  it('a filter waiting for approval does not count until it is approved, then joins an open row', async () => {
    const ahu = await newAhu('APPR');
    await filterUnder(ahu, 'AP1');
    const e = await entry(ahu, { approvalStatus: 'APPROVED', qty: 1 });
    const pending = await filterUnder(ahu, 'AP2', { installedAt: new Date() });
    await prisma.assetInstance.update({ where: { id: pending }, data: { approvalStatus: 'PENDING_REVIEW' } });
    expect(await task(e)).toMatchObject({ total: 1 });
    expect((await authPost(app, `${R}/entries/${e}/execute`, tok.rpl, { oldFilterId: pending })).json().message).toContain('has not been approved');
    await prisma.assetInstance.update({ where: { id: pending }, data: { approvalStatus: 'APPROVED', approvedAt: new Date() } });
    expect(await task(e)).toMatchObject({ total: 2 });
  });

  it('an overdue row takes no new filter: it is not counted, not blocked from cleaning, and refused for the row', async () => {
    const ahu = await newAhu('ODADD');
    const f1 = await filterUnder(ahu, 'OD1');
    const e = await entry(ahu, { approvalStatus: 'APPROVED', qty: 1, ...OVERDUE });
    const fNew = await filterUnder(ahu, 'OD2', { installedAt: new Date() });
    expect(await task(e)).toMatchObject({ total: 1, remaining: 1, computedStatus: 'MISSED', toReplaceFilterIds: [f1] });
    expect(await isFilterBlockedForCleaning(f1)).toBe(true);
    expect(await isFilterBlockedForCleaning(fNew)).toBe(false);
    const refused = await authPost(app, `${R}/entries/${e}/execute`, tok.rpl, { oldFilterId: fNew });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: 'FILTER_NOT_IN_TASK' });
    expect(refused.json().message).toContain("after this task's window closed");
  });

  it('a filter MOVED into the AHU after an overdue row closed is not one of its filters either', async () => {
    const ahu = await newAhu('ODMOVE');
    const other = await newAhu('ODMOVE-SRC');
    await filterUnder(ahu, 'OM1');
    const moved = await filterUnder(other, 'OM2');
    const e = await entry(ahu, { approvalStatus: 'APPROVED', qty: 1, ...OVERDUE });
    // How the Filters page moves one: a new AHU → filter CONTAINS row, written now.
    await prisma.$transaction([
      prisma.assetInstance.update({ where: { id: moved }, data: { parentId: ahu } }),
      prisma.assetRelationship.create({ data: { sourceAssetId: ahu, targetAssetId: moved, relationshipType: 'CONTAINS' } }),
      prisma.assetRelationship.create({ data: { sourceAssetId: moved, targetAssetId: ahu, relationshipType: 'CONTAINED_IN' } }),
    ]);
    expect(await task(e)).toMatchObject({ total: 1 });
    expect(await isFilterBlockedForCleaning(moved)).toBe(false);
  });

  it('an overdue row loses a retired or deleted filter (Qty −1) and completes once the rest are replaced', async () => {
    const ahu = await newAhu('ODRET');
    const f1 = await filterUnder(ahu, 'OR1');
    const f2 = await filterUnder(ahu, 'OR2');
    const f3 = await filterUnder(ahu, 'OR3');
    const e = await entry(ahu, { approvalStatus: 'APPROVED', qty: 3, ...OVERDUE });
    const r1 = await exec(e, f1);
    expect(r1.statusCode, r1.body).toBe(200);
    filterIds.push(r1.json().newFilterId);
    expect(await task(e)).toMatchObject({ total: 3, remaining: 2, computedStatus: 'MISSED' });
    await prisma.assetInstance.update({ where: { id: f2 }, data: { status: 'Retired' } });
    expect(await task(e)).toMatchObject({ total: 2, remaining: 1, toReplaceFilterIds: [f3] });
    await prisma.assetInstance.update({ where: { id: f3 }, data: { isActive: false } });
    expect(await task(e)).toMatchObject({ total: 1, remaining: 0, computedStatus: 'COMPLETED' });
    expect(await isFilterBlockedForCleaning(r1.json().newFilterId)).toBe(false);
  });

  it('a filter replaced for an overdue row keeps its place: Qty unchanged, the replacement counts', async () => {
    const ahu = await newAhu('ODREP');
    const f1 = await filterUnder(ahu, 'OP1');
    const f2 = await filterUnder(ahu, 'OP2');
    const e = await entry(ahu, { approvalStatus: 'APPROVED', qty: 2, ...OVERDUE });
    const r = await exec(e, f1);
    expect(r.json()).toMatchObject({ total: 2, replaced: 1, qtyRemaining: 1, status: 'IN_PROGRESS' });
    filterIds.push(r.json().newFilterId);
    const t = await task(e);
    expect(t).toMatchObject({ total: 2, replaced: 1, remaining: 1, computedStatus: 'MISSED', toReplaceFilterIds: [f2] });
    expect(t.replacedNewFilterIds).toEqual([r.json().newFilterId]);
    expect(await isFilterBlockedForCleaning(r.json().newFilterId)).toBe(false);
    expect(await isFilterBlockedForCleaning(f2)).toBe(true);
  });

  it('a completed row is frozen: a filter added afterwards does not reopen it', async () => {
    const ahu = await newAhu('FROZEN');
    const f1 = await filterUnder(ahu, 'DN1');
    const e = await entry(ahu, { approvalStatus: 'APPROVED', qty: 1 });
    const r = await exec(e, f1);
    expect(r.json()).toMatchObject({ status: 'COMPLETED' });
    filterIds.push(r.json().newFilterId);
    // AFTER the completion, strictly: `new Date()` here could fall in the same millisecond as the
    // replacement (performed_at is read back at ms precision), and a filter that joined AT the
    // completion moment counts as a member by design (settleMembers: joinedAt <= t). That tie
    // made this test flaky (2026-12-12 run); the rule itself is not what is under test here.
    const done = await prisma.replacementExecution.findFirstOrThrow({ where: { entryId: e }, select: { performedAt: true } });
    await filterUnder(ahu, 'DN2', { installedAt: new Date(done.performedAt.getTime() + 1) });
    expect(await task(e)).toMatchObject({ total: 1, replaced: 1, remaining: 0, computedStatus: 'COMPLETED', toReplaceFilterIds: [] });
    // Also without the stored status: completion is the moment its filters were done.
    await prisma.replacementScheduleEntry.update({ where: { id: e }, data: { status: 'IN_PROGRESS' } });
    expect(await task(e)).toMatchObject({ total: 1, computedStatus: 'COMPLETED' });
    expect((await exec(e, (await task(e)).memberFilterIds[0])).json().error).toBe('ALREADY_COMPLETE');
  });
});

// 2026-10-24: a replacement QNN is tagged for the REPLACEMENT workflow's next role.
// generateQnn used to read PM's roles for every QNN, so a replacement workflow
// naming its own approver tagged its QNNs for PM's approver instead.
describe('QNN routing follows the replacement workflow, not PM', () => {
  it('a review QNN is tagged for the replacement approval role', async () => {
    const ownApprover = `RS_APR_${S}`.slice(0, 20);
    await setApproval({ ...WF_ON, approvalRole: ownApprover });
    try {
      const id = await entry(hier!.ahuId);
      const res = await authPost(app, `${R}/entries/review`, tok.rev, { entryIds: [id], action: 'approve', remarks: 'checked' }, PW);
      expect(res.statusCode).toBe(200);
      const [qnn] = res.json().qnns;
      const note = await prisma.notification.findFirst({ where: { type: 'PM_SCHEDULE_QNN', metadata: { path: ['qnn'], equals: qnn } } });
      expect(note).toMatchObject({ forRole: ownApprover });
    } finally {
      await setApproval(WF_ON);
    }
  });
});
