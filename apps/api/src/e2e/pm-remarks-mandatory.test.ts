/**
 * Remarks / reason mandatory on the PM writes (operator 2026-12-01, plan
 * tasks/REMARKS-MANDATORY-PLAN.md, D2): resubmit, edit an approved visit,
 * reviewer change, add a visit, delete a schedule, start a PM task, acknowledge
 * an overdue task and the upload each take a `reason`; the review / approve /
 * reject decisions keep their remarks and gain a 2000-character cap.
 *
 * For every one:
 *   - missing, blank, spaces-only and too-short (< 3 once trimmed) → 400
 *     REMARKS_REQUIRED, and NO REAUTH_* row: the reason is checked before the
 *     signature (D03-09). The policy-driven gates are switched on for this
 *     file's own role and the RIGHT password is sent, so a gate that ran first
 *     would have written REAUTH_SUCCESS;
 *   - a valid reason is stored trimmed, verbatim, in the audit row's `reason`.
 *
 * Owns its roles, users, AHUs and schedules (PmFixture); PM config served
 * in-process (installConfigOverrides).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import pmScheduleRoutes from '../modules/pm-schedules/routes.js';
import pmExecutionRoutes from '../modules/pm-schedules/execution-routes.js';
import {
  PmFixture, installConfigOverrides, defaultPmConfig, multipartBody, utcDay, iso, DAY, type ConfigOverrides,
} from '../modules/pm-schedules/__tests__/pm-fixtures.js';

const fx = new PmFixture('PRM');
const YEAR = 2093;

let app: FastifyInstance;
let cfg: ConfigOverrides;
let OPS: string;
const u: Record<string, { id: string; username: string }> = {};
const tok: Record<string, string> = {};
let ahuId = '';
let ahuName = '';
let scheduleId = '';

/** Bad reasons: missing, empty, spaces only, too short once trimmed. */
const BAD: Array<[string, unknown]> = [['missing', undefined], ['empty', ''], ['spaces', '     '], ['two characters', '  ab  ']];
const TOO_LONG = 'x'.repeat(2001);

const call = (method: string, url: string, k: string, payload?: unknown, pw?: string) =>
  app.inject({
    method: method as any, url,
    headers: { authorization: `Bearer ${tok[k]}`, ...(pw ? { 'x-reauth-password': pw } : {}) },
    ...(payload !== undefined ? { payload: payload as any } : {}),
  });
const signatures = (username: string, since: Date) => prisma.auditTrail.count({
  where: { userId: username, timestamp: { gte: since }, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } },
});
const lastAudit = (action: string, targetId: string) =>
  prisma.auditTrail.findFirst({ where: { action, targetId }, orderBy: { chainPosition: 'desc' } });
/** `reason` set (when not undefined) on a body. */
const withReason = (body: Record<string, unknown>, reason: unknown) => (reason === undefined ? body : { ...body, reason });

/** Every bad reason is refused 400 REMARKS_REQUIRED before the signature; nothing changes. */
async function refusedBeforeSigning(k: string, send: (reason: unknown) => Promise<{ statusCode: number; json: () => any; body: string }>, bad: Array<[string, unknown]> = BAD) {
  for (const [label, reason] of bad) {
    const since = new Date();
    const res = await send(reason);
    expect(res.statusCode, `${label}: ${res.body}`).toBe(400);
    expect(res.json().error, label).toBe('REMARKS_REQUIRED');
    expect(await signatures(u[k].username, since), label).toBe(0);
  }
}

let dayCursor = 0;
/** A fresh entry, two weeks after the last, so no two windows overlap. */
async function entry(status: string, extra: Record<string, unknown> = {}) {
  const planned = new Date(Date.UTC(YEAR, 0, 10) + (dayCursor++) * 14 * DAY);
  return prisma.pmScheduleEntry.create({
    data: {
      scheduleId, month: planned.getUTCMonth() + 1, plannedDate: planned, toleranceDays: 1,
      windowStart: new Date(planned.getTime() - DAY), windowEnd: new Date(planned.getTime() + DAY),
      approvalStatus: status as any, ...extra,
    },
  });
}
/** A free date for a moved visit: far from every other entry. */
const freeDate = () => iso(new Date(Date.UTC(YEAR, 0, 10) + (dayCursor++) * 14 * DAY));

beforeAll(async () => {
  app = await buildApp([
    { plugin: pmScheduleRoutes, prefix: '/api/pm-schedules' },
    { plugin: pmExecutionRoutes, prefix: '/api/pm-executions' },
  ]);
  const note = await fx.role('NOTE', ['DASHBOARD_VIEW']);
  OPS = await fx.role('OPS', [
    'PM_READ', 'PM_RESUBMIT', 'PM_EDIT_ENTRY', 'PM_REVIEW', 'PM_APPROVE', 'PM_CREATE', 'PM_UPDATE', 'PM_EXECUTE', 'PM_UPLOAD',
  ]);
  cfg = installConfigOverrides(defaultPmConfig(note));
  for (const [k, role] of [['ops', OPS], ['ops2', OPS], ['sa', 'SUPER_ADMIN']] as const) {
    u[k] = await fx.user(k, role);
    tok[k] = await fx.login(app, u[k].username);
  }
  const block = await fx.instance('BLOCK', 'BLOCK');
  ahuId = await fx.instance('AHU', 'AHU', { parentId: block });
  ahuName = `${fx.tag}-AHU`;
  scheduleId = (await fx.schedule(ahuId, YEAR, u.sa.id, [])).scheduleId;
}, 120_000);

afterAll(async () => {
  await fx.cleanup(app);
}, 120_000);

beforeEach(() => {
  // Workflow OFF; this file's role is the review / approval / upload role.
  cfg.set('pm-schedule-approval', { workflowEnabled: false, uploadRole: '', reviewRole: OPS, approvalRole: OPS });
  // Every policy-driven gate on for this file's role (and DELETE for SUPER_ADMIN).
  cfg.set('action-reauth', {
    RESUBMIT_PM_ENTRY: [OPS], EDIT_PM_SCHEDULE: [OPS], REVIEW_PM_SCHEDULE: [OPS], APPROVE_PM_SCHEDULE: [OPS],
    REJECT_PM_SCHEDULE: [OPS], CREATE_PM_SCHEDULE: [OPS], START_PM_TASK: [OPS], UPLOAD_PM_SCHEDULES: [OPS],
    UPDATE_PM_SCHEDULE: [OPS], DELETE_PM_SCHEDULE: ['SUPER_ADMIN'],
  });
});

describe('resubmit a rejected visit', () => {
  it('refuses a missing / blank / short reason before the signature; a valid one is the audit reason', async () => {
    const e = await entry('REJECTED');
    const date = freeDate();
    await refusedBeforeSigning('ops', (reason) =>
      call('POST', `/api/pm-schedules/entries/${e.id}/resubmit`, 'ops', withReason({ plannedDate: date }, reason), fx.password));
    expect((await prisma.pmScheduleEntry.findUniqueOrThrow({ where: { id: e.id } })).approvalStatus).toBe('REJECTED');

    const res = await call('POST', `/api/pm-schedules/entries/${e.id}/resubmit`, 'ops', { plannedDate: date, reason: '  corrected to the shutdown week  ' }, fx.password);
    expect(res.statusCode, res.body).toBe(200);
    expect((await lastAudit('PM_SCHEDULE_RESUBMITTED', e.id))?.reason).toBe('corrected to the shutdown week');
  });
});

describe('edit an approved visit', () => {
  it('refuses a bad reason before the signature; a valid one is the audit reason', async () => {
    const e = await entry('APPROVED');
    const date = freeDate();
    await refusedBeforeSigning('ops', (reason) =>
      call('PUT', `/api/pm-schedules/entries/${e.id}/edit`, 'ops', withReason({ plannedDate: date }, reason), fx.password));
    expect((await prisma.pmScheduleEntry.findUniqueOrThrow({ where: { id: e.id } })).pendingPlannedDate).toBeNull();

    const res = await call('PUT', `/api/pm-schedules/entries/${e.id}/edit`, 'ops', { plannedDate: date, reason: 'plant shutdown moved' }, fx.password);
    expect(res.statusCode, res.body).toBe(200);
    // 2026-12-07 (#58): an approved visit's edit is audited APPROVED_RECORD_CHANGED (it was PM_SCHEDULE_EDIT_REQUESTED).
    expect((await lastAudit('APPROVED_RECORD_CHANGED', e.id))?.reason).toBe('plant shutdown moved');
  });
});

describe('reviewer change (review-edit)', () => {
  it('refuses a bad reason BEFORE the signature (the route used to sign first); a valid one is the audit reason', async () => {
    const e = await entry('PENDING_REVIEW', { submittedBy: u.ops2.id });
    const date = freeDate();
    await refusedBeforeSigning('ops', (reason) =>
      call('PUT', `/api/pm-schedules/entries/${e.id}/review-edit`, 'ops', withReason({ plannedDate: date }, reason), fx.password));
    // The other refusals run before the signature too: an unknown entry is 404, unsigned.
    const since = new Date();
    const missing = await call('PUT', '/api/pm-schedules/entries/00000000-0000-4000-8000-0000000000ee/review-edit', 'ops', { plannedDate: date, reason: 'moved by review' }, fx.password);
    expect(missing.statusCode).toBe(404);
    expect(await signatures(u.ops.username, since)).toBe(0);

    const res = await call('PUT', `/api/pm-schedules/entries/${e.id}/review-edit`, 'ops', { plannedDate: date, reason: ' moved by review ' }, fx.password);
    expect(res.statusCode, res.body).toBe(200);
    expect((await lastAudit('PM_SCHEDULE_REVIEW_MODIFIED', e.id))?.reason).toBe('moved by review');
  });
});

describe('add a visit (POST /visits)', () => {
  it('refuses a bad reason before the signature and adds nothing; a valid one is the audit reason', async () => {
    const date = freeDate();
    await refusedBeforeSigning('ops', (reason) =>
      call('POST', '/api/pm-schedules/visits', 'ops', withReason({ entityId: ahuId, plannedDate: date, toleranceDays: 1 }, reason), fx.password));
    expect(await prisma.pmScheduleEntry.count({ where: { scheduleId, plannedDate: new Date(`${date}T00:00:00Z`) } })).toBe(0);

    const res = await call('POST', '/api/pm-schedules/visits', 'ops', { entityId: ahuId, plannedDate: date, toleranceDays: 1, reason: 'extra visit after the leak' }, fx.password);
    expect(res.statusCode, res.body).toBe(201);
    expect((await lastAudit('CREATED', res.json().entry.id))?.reason).toBe('extra visit after the leak');
  });
});

// Every door that creates visits asks why (2026-12-01, lead decision): POST /
// and PUT /:id too, like the upload and /visits.
describe('create a schedule (POST /) and a new version (PUT /:id)', () => {
  it('both refuse a bad reason before the signature; a valid one is the audit reason', async () => {
    const crt = await fx.instance('AHU', 'CRT', { parentId: null });
    const entries = [{ month: 2, plannedDate: `${YEAR}-02-02`, toleranceDays: 1 }];
    await refusedBeforeSigning('ops', (reason) =>
      call('POST', '/api/pm-schedules', 'ops', withReason({ entityId: crt, year: YEAR, entries }, reason), fx.password));
    expect(await prisma.pmSchedule.count({ where: { entityId: crt } })).toBe(0);
    const created = await call('POST', '/api/pm-schedules', 'ops', { entityId: crt, year: YEAR, entries, reason: '  first plan for this AHU  ' }, fx.password);
    expect(created.statusCode, created.body).toBe(201);
    expect((await lastAudit('CREATED', created.json().id))?.reason).toBe('first plan for this AHU');

    const id = created.json().id;
    const next = [...entries, { month: 9, plannedDate: `${YEAR}-09-09`, toleranceDays: 1 }];
    await refusedBeforeSigning('ops', (reason) =>
      call('PUT', `/api/pm-schedules/${id}`, 'ops', withReason({ entries: next }, reason), fx.password));
    expect((await prisma.pmSchedule.findUniqueOrThrow({ where: { id } })).status).toBe('ACTIVE');
    const updated = await call('PUT', `/api/pm-schedules/${id}`, 'ops', { entries: next, reason: 'September visit added' }, fx.password);
    expect(updated.statusCode, updated.body).toBe(200);
    expect((await lastAudit('UPDATED', updated.json().id))?.reason).toBe('September visit added');
  });
});

describe('delete a schedule (SUPER_ADMIN)', () => {
  // A deletion's reason is a change reason (>= 5, lead decision 2026-12-01), like
  // every other delete: four characters are refused too.
  const BAD_DELETE: Array<[string, unknown]> = [...BAD, ['four characters', '  abcd  ']];
  it('refuses a bad reason before the signature; ?reason= and a body reason both work; the reason is the audit reason', async () => {
    const other = await fx.instance('AHU', 'DEL', { parentId: null });
    const s = (await fx.schedule(other, YEAR, u.sa.id, [{ plannedDate: new Date(Date.UTC(YEAR, 5, 5)), toleranceDays: 1 }])).scheduleId;
    await refusedBeforeSigning('sa', (reason) =>
      call('DELETE', `/api/pm-schedules/${s}${reason === undefined ? '' : `?reason=${encodeURIComponent(String(reason))}`}`, 'sa', undefined, fx.password), BAD_DELETE);
    await refusedBeforeSigning('sa', (reason) =>
      call('DELETE', `/api/pm-schedules/${s}`, 'sa', withReason({}, reason), fx.password), BAD_DELETE);
    expect(await prisma.pmSchedule.count({ where: { id: s } })).toBe(1);

    const res = await call('DELETE', `/api/pm-schedules/${s}`, 'sa', { reason: '  duplicate of the 2093 plan  ' }, fx.password);
    expect(res.statusCode, res.body).toBe(200);
    expect((await lastAudit('DELETED', s))?.reason).toBe('duplicate of the 2093 plan');

    const s2 = (await fx.schedule(other, YEAR, u.sa.id, [])).scheduleId;
    const byQuery = await call('DELETE', `/api/pm-schedules/${s2}?reason=${encodeURIComponent('created by mistake')}`, 'sa', undefined, fx.password);
    expect(byQuery.statusCode, byQuery.body).toBe(200);
    expect((await lastAudit('DELETED', s2))?.reason).toBe('created by mistake');
  });
});

describe('start a PM task (POST /api/pm-executions)', () => {
  it('refuses a bad reason before the signature; a valid one is stored on the execution and in the audit reason', async () => {
    const today = utcDay(0);
    const s = (await fx.schedule(await fx.instance('AHU', 'EXE', { parentId: null }), today.getUTCFullYear() + 20, u.sa.id, [
      { plannedDate: today, toleranceDays: 2, approvalStatus: 'APPROVED' },
    ]));
    const entryId = s.entryIds[0];
    await refusedBeforeSigning('ops', (reason) =>
      call('POST', '/api/pm-executions', 'ops', withReason({ scheduleEntryId: entryId, entityId: ahuId }, reason), fx.password));
    expect(await prisma.pmExecution.count({ where: { scheduleEntryId: entryId } })).toBe(0);

    const res = await call('POST', '/api/pm-executions', 'ops', { scheduleEntryId: entryId, entityId: ahuId, reason: ' monthly PM is due ' }, fx.password);
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().notes).toBe('monthly PM is due');
    expect((await lastAudit('PM_STARTED', res.json().id))?.reason).toBe('monthly PM is due');
  });
});

describe('acknowledge an overdue task (always-on signature)', () => {
  it('refuses a bad reason before the password is checked; the typed reason leads the audit reason', async () => {
    const e = await entry('APPROVED');
    const dev = await prisma.deviation.create({
      data: {
        pmScheduleEntryId: e.id, ahuId, ahuName, scheduledDate: e.plannedDate, windowStart: e.windowStart,
        windowEnd: e.windowEnd, overdueDaysAtOpen: 4,
      },
    });
    await refusedBeforeSigning('ops', (reason) =>
      call('POST', `/api/pm-schedules/deviations/${dev.id}/acknowledge`, 'ops', withReason({}, reason), fx.password));
    // A body-less request is refused the same way (schema allows a null body).
    const since = new Date();
    const bare = await call('POST', `/api/pm-schedules/deviations/${dev.id}/acknowledge`, 'ops', undefined, fx.password);
    expect([bare.statusCode, bare.json().error]).toEqual([400, 'REMARKS_REQUIRED']);
    expect(await signatures(u.ops.username, since)).toBe(0);
    expect((await prisma.deviation.findUniqueOrThrow({ where: { id: dev.id } })).status).toBe('OPEN');

    const res = await call('POST', `/api/pm-schedules/deviations/${dev.id}/acknowledge`, 'ops', { reason: ' shutdown overran ' }, fx.password);
    expect(res.statusCode, res.body).toBe(200);
    const a = await lastAudit('ACKNOWLEDGE_PM_OVERDUE', dev.id);
    expect(a?.reason).toBe(`shutdown overran — Acknowledged overdue cleaning for ${ahuName} (overdue by 4 day(s)) — password re-verified before completion`);
  });
});

describe('upload (multipart `reason` field, before the file)', () => {
  const csv = (date: string) => ({ name: 'pm.csv', content: Buffer.from(`ahu_name,scheduled_date,tolerance_days\n${ahuName},${date},1\n`, 'utf8') });
  const upload = (fields: Record<string, string>, date: string, pw = fx.password) => {
    const { payload, contentType } = multipartBody(csv(date), fields);
    return app.inject({
      method: 'POST', url: '/api/pm-schedules/upload',
      headers: { authorization: `Bearer ${tok.ops}`, 'content-type': contentType, 'x-reauth-password': pw },
      payload,
    });
  };

  it('refuses a bad reason before the signature and imports nothing; a valid one is the audit reason', async () => {
    const date = freeDate();
    await refusedBeforeSigning('ops', (reason) => upload(reason === undefined ? {} : { reason: String(reason) }, date));
    // Over the cap: refused too (a multipart field has no schema; the rule answers).
    const since = new Date();
    const long = await upload({ reason: TOO_LONG }, date);
    expect([long.statusCode, long.json().error]).toEqual([400, 'REMARKS_TOO_LONG']);
    expect(await signatures(u.ops.username, since)).toBe(0);
    expect(await prisma.pmScheduleEntry.count({ where: { scheduleId, plannedDate: new Date(`${date}T00:00:00Z`) } })).toBe(0);

    const res = await upload({ reason: '  annual plan 2093  ' }, date);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ imported: 1, skipped: 0 });
    const a = await prisma.auditTrail.findFirst({ where: { action: 'PM_SCHEDULE_IMPORTED', userId: u.ops.username }, orderBy: { chainPosition: 'desc' } });
    expect(a?.reason).toBe('annual plan 2093');
  });
});

describe('decisions: remarks capped at 2000, and the audit reason', () => {
  it('2001 characters of remarks are refused at the schema, before the signature', async () => {
    const e = await entry('PENDING_REVIEW', { submittedBy: u.ops2.id });
    for (const [url, body] of [
      ['/api/pm-schedules/entries/review', { entryIds: [e.id], action: 'approve', remarks: TOO_LONG }],
      ['/api/pm-schedules/entries/approve', { entryIds: [e.id], comment: TOO_LONG }],
      ['/api/pm-schedules/entries/reject', { entryIds: [e.id], remarks: TOO_LONG }],
      [`/api/pm-schedules/entries/${e.id}/resubmit`, { plannedDate: freeDate(), reason: TOO_LONG }],
    ] as const) {
      const since = new Date();
      const res = await call('POST', url, 'ops', body, fx.password);
      expect(res.statusCode, url).toBe(400);
      expect(await signatures(u.ops.username, since), url).toBe(0);
    }
  });

  it('review, approve and reject write the typed remarks (trimmed) to the audit reason', async () => {
    const r = await entry('PENDING_REVIEW', { submittedBy: u.ops2.id });
    const rev = await call('POST', '/api/pm-schedules/entries/review', 'ops', { entryIds: [r.id], action: 'approve', remarks: '  dates checked  ' }, fx.password);
    expect(rev.statusCode, rev.body).toBe(200);
    expect((await lastAudit('PM_SCHEDULE_REVIEWED', r.id))?.reason).toBe('dates checked');

    const a = await entry('PENDING', { submittedBy: u.ops2.id });
    const apr = await call('POST', '/api/pm-schedules/entries/approve', 'ops', { entryIds: [a.id], comment: ' released for Q1 ' }, fx.password);
    expect(apr.statusCode, apr.body).toBe(200);
    expect((await lastAudit('PM_SCHEDULE_APPROVED', a.id))?.reason).toBe('released for Q1');
    // The approval QNN quotes the remarks (2026-12-01).
    const q = await prisma.qualityNotification.findFirst({ where: { pmScheduleEntryId: a.id, action: 'APPROVE' } });
    expect(q?.message).toMatch(/ approved\. Remarks: released for Q1\.$/);

    const j = await entry('PENDING', { submittedBy: u.ops2.id });
    const rej = await call('POST', '/api/pm-schedules/entries/reject', 'ops', { entryIds: [j.id], remarks: ' wrong month ' }, fx.password);
    expect(rej.statusCode, rej.body).toBe(200);
    expect((await lastAudit('PM_SCHEDULE_REJECTED', j.id))?.reason).toBe('wrong month');
  });

  it('a 1500-character rejection is recorded whole on the entry and in the audit row; the QNN text is clipped to its column', async () => {
    const j = await entry('PENDING', { submittedBy: u.ops2.id });
    const long = `long reason ${'y'.repeat(1488)}`;
    const rej = await call('POST', '/api/pm-schedules/entries/reject', 'ops', { entryIds: [j.id], remarks: long }, fx.password);
    expect(rej.statusCode, rej.body).toBe(200);
    expect((await prisma.pmScheduleEntry.findUniqueOrThrow({ where: { id: j.id } })).approvalRemarks).toBe(long);
    expect((await lastAudit('PM_SCHEDULE_REJECTED', j.id))?.reason).toBe(long);
    const q = await prisma.qualityNotification.findFirst({ where: { pmScheduleEntryId: j.id, action: 'REJECT' } });
    expect(q?.message?.length).toBe(1000);
    expect(q?.message?.endsWith('…')).toBe(true);
  });
});

describe('the entry list carries the "Not Performed" fields', () => {
  it('skippedAt / skippedByName / skipReason are returned', async () => {
    const e = await entry('APPROVED', { skippedAt: new Date(), skippedBy: u.ops.id, skippedByName: u.ops.username, skipReason: 'AHU decommissioned for repair' });
    const res = await call('GET', `/api/pm-schedules/entries?year=${YEAR}&limit=500`, 'ops');
    expect(res.statusCode).toBe(200);
    const row = res.json().data.find((x: any) => x.id === e.id);
    expect(row).toMatchObject({ skippedByName: u.ops.username, skipReason: 'AHU decommissioned for repair' });
    expect(row.skippedAt).toBeTruthy();
  });
});
