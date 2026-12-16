/**
 * PM schedules — schedule CRUD, settings mirrors, template download and the
 * per-AHU filter-set config, through the real routes.
 *
 * Real Fastify + auth + RBAC + re-auth gate + Prisma on digilog_test_db. The
 * suite owns its SUPER_ADMIN, throwaway roles/users and BLOCK → AREA → AHU →
 * FILTER hierarchy, and removes them in afterAll. The five PM config rows are
 * served from an in-process override (see pm-fixtures.ts) so nothing shared in
 * `system_config` is written.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';

// DB-12: the delete checks the schedule's history twice - before the signature (shared client)
// and again inside the transaction with the visits locked. `blind.preCheck` hides the first, as if
// the history were written between the two, to prove the second refuses on its own.
const blind = vi.hoisted(() => ({ preCheck: false }));
vi.mock('../lib/history-links.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/history-links.js')>();
  const { prisma: client } = await import('../lib/prisma.js');
  return {
    ...actual,
    assertNoHistoryLinks: async (...args: Parameters<typeof actual.assertNoHistoryLinks>) =>
      blind.preCheck && (args[3] === undefined || args[3] === client) ? undefined : actual.assertNoHistoryLinks(...args),
  };
});

import { buildApp } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import pmScheduleRoutes from '../modules/pm-schedules/routes.js';
import { sweepOverdueDeviations } from '../modules/pm-schedules/pm-deviations.js';
import pmExecutionRoutes from '../modules/pm-schedules/execution-routes.js';
import {
  PmFixture, installConfigOverrides, defaultPmConfig, utcDay, iso, DAY, type ConfigOverrides,
} from '../modules/pm-schedules/__tests__/pm-fixtures.js';

const fx = new PmFixture('PMC');
const YEAR = 2093;

let app: FastifyInstance;
let cfg: ConfigOverrides;
let sa: { id: string; username: string };
const tok: Record<string, string> = {};
const users: Record<string, { id: string; username: string }> = {};
let blockId: string, areaId: string, ahuId: string, ahu2Id: string, ahuFreshId: string;
let notifyRole: string;

const H = (k: string, pw?: string) => ({
  authorization: `Bearer ${tok[k]}`,
  ...(pw ? { 'x-reauth-password': pw } : {}),
});
const inject = (method: string, url: string, k: string, payload?: unknown, pw?: string) =>
  app.inject({ method: method as any, url, headers: H(k, pw), ...(payload !== undefined ? { payload: payload as any } : {}) });

async function latestAudit(action: string, targetId: string) {
  return prisma.auditTrail.findFirst({ where: { action, targetId }, orderBy: { chainPosition: 'desc' } });
}

/** REAUTH rows this user wrote since `since` (a refusal before the gate writes none, D03-09). */
const reauthRows = (username: string, since: Date) => prisma.auditTrail.count({
  where: { userId: username, timestamp: { gte: since }, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } },
});

beforeAll(async () => {
  app = await buildApp([
    { plugin: pmScheduleRoutes, prefix: '/api/pm-schedules' },
    { plugin: pmExecutionRoutes, prefix: '/api/pm-executions' },
  ]);
  notifyRole = await fx.role('NOTE', ['DASHBOARD_VIEW']);
  cfg = installConfigOverrides(defaultPmConfig(notifyRole));

  sa = await fx.user('sa', 'SUPER_ADMIN');
  const roles = {
    read: await fx.role('READ', ['PM_READ']),
    none: await fx.role('NONE', ['DASHBOARD_VIEW']),
    tmpl: await fx.role('TMPL', ['PM_DOWNLOAD_TEMPLATE']),
    del: await fx.role('DEL', ['PM_READ', 'PM_DELETE']),
    upd: await fx.role('UPD', ['PM_READ', 'PM_UPDATE']),
    cre: await fx.role('CRE', ['PM_READ', 'PM_CREATE']),
    // WAPT-02 (2026-12-16): the AHU Filter Set page's own permissions (no shipped role holds them).
    fsv: await fx.role('FSV', ['AHU_FILTER_SET_VIEW']),
    fsu: await fx.role('FSU', ['AHU_FILTER_SET_VIEW', 'AHU_FILTER_SET_UPDATE']),
  };
  for (const [k, role] of Object.entries(roles)) {
    const u = await fx.user(k, role);
    users[k] = u;
    tok[k] = await fx.login(app, u.username);
  }
  tok.sa = await fx.login(app, sa.username);

  blockId = await fx.instance('BLOCK', 'BLOCK');
  areaId = await fx.instance('AREA', 'AREA', { parentId: blockId });
  ahuId = await fx.instance('AHU', 'AHU-1', { parentId: areaId, customAttributes: { keepMe: 'yes' } });
  ahu2Id = await fx.instance('AHU', 'AHU-2', { parentId: blockId });
  ahuFreshId = await fx.instance('AHU', 'AHU-FRESH', { parentId: blockId });
  await fx.filter('F-A', ahuId, { filterSet: 'SET_A' });
  await fx.filter('F-B', ahuId, { filterSet: 'SET_B' });
  await fx.filter('F-N', ahuId, { filterSet: null });
  await fx.filter('F-RET', ahuId, { filterSet: 'SET_A', status: 'Retired' }); // retired: never counted
}, 120_000);

afterAll(async () => {
  await fx.cleanup(app);
}, 120_000);

beforeEach(() => {
  // Each test starts from the default config; tests that need more set it.
  const d = defaultPmConfig(notifyRole);
  for (const [k, v] of Object.entries(d)) cfg.set(k, v);
});

describe('module switch', () => {
  it('every service route answers 404 PM_DISABLED when the module is off', async () => {
    cfg.set('pm-schedule-settings', { enabled: false });
    for (const url of [`/api/pm-schedules/${ahuId}`, '/api/pm-schedules/entries', '/api/pm-schedules/ahu-configs', '/api/pm-schedules/due', `/api/pm-schedules/${ahuId}/history`]) {
      const res = await inject('GET', url, 'sa');
      expect(res.statusCode, url).toBe(404);
      expect(res.json()).toMatchObject({ error: 'PM_DISABLED' });
    }
    const create = await inject('POST', '/api/pm-schedules', 'sa', { reason: 'annual plan',
      entityId: ahu2Id, year: YEAR, entries: [{ month: 1, plannedDate: `${YEAR}-01-10` }],
    });
    expect(create.statusCode).toBe(404);
    expect(await prisma.pmSchedule.count({ where: { entityId: ahu2Id } })).toBe(0);
  });

  it('a missing settings row also means disabled (no implicit enable in the service guard)', async () => {
    cfg.missing('pm-schedule-settings');
    const res = await inject('GET', '/api/pm-schedules/entries', 'sa');
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toBe('PM_DISABLED');
  });
});

describe('GET /settings (PM_READ mirror of the enabled flag)', () => {
  it('reports the flat stored flag', async () => {
    cfg.set('pm-schedule-settings', { enabled: true });
    expect((await inject('GET', '/api/pm-schedules/settings', 'read')).json()).toEqual({ enabled: true });
    cfg.set('pm-schedule-settings', { enabled: false });
    expect((await inject('GET', '/api/pm-schedules/settings', 'read')).json()).toEqual({ enabled: false });
  });

  it('reads the legacy {value:{enabled}} wrapper too (no current writer produces it)', async () => {
    cfg.set('pm-schedule-settings', { value: { enabled: false } });
    expect((await inject('GET', '/api/pm-schedules/settings', 'read')).json()).toEqual({ enabled: false });
  });

  // (The absent-row case is deliberately not pinned here: /settings answers
  // enabled:true while the service guard and the config def default answer
  // disabled — reported as a defect, not encoded as expected.)
  it('only a literal true counts as on', async () => {
    cfg.set('pm-schedule-settings', { enabled: 'yes' });
    expect((await inject('GET', '/api/pm-schedules/settings', 'read')).json()).toEqual({ enabled: false });
  });

  it('is refused to a role without PM_READ', async () => {
    const res = await inject('GET', '/api/pm-schedules/settings', 'none');
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ error: 'FORBIDDEN', requiredPermission: 'PM_READ' });
  });
});

describe('GET /workflow-config', () => {
  it('normalises the stored roles (legacy single string, list with blanks/dupes, padded names)', async () => {
    cfg.set('pm-schedule-approval', { workflowEnabled: true, uploadRole: ['SUPERVISOR', ' ', 'SUPERVISOR', 'SHIFTOFFICER'], reviewRole: ' MANAGER ', approvalRole: 'QA' });
    expect((await inject('GET', '/api/pm-schedules/workflow-config', 'read')).json()).toEqual({
      workflowEnabled: true, uploadRole: ['SUPERVISOR', 'SHIFTOFFICER'], reviewRole: 'MANAGER', approvalRole: 'QA',
    });
    cfg.set('pm-schedule-approval', { workflowEnabled: 'true', uploadRole: 'SUPERVISOR' });
    expect((await inject('GET', '/api/pm-schedules/workflow-config', 'read')).json()).toEqual({
      workflowEnabled: false, uploadRole: ['SUPERVISOR'], reviewRole: '', approvalRole: '',
    });
  });

  it('defaults to workflow OFF with no roles when the row is absent', async () => {
    cfg.missing('pm-schedule-approval');
    expect((await inject('GET', '/api/pm-schedules/workflow-config', 'read')).json()).toEqual({
      workflowEnabled: false, uploadRole: [], reviewRole: '', approvalRole: '',
    });
  });
});

describe('GET /template.csv', () => {
  it('serves the CSV header with download headers to PM_READ or PM_DOWNLOAD_TEMPLATE holders', async () => {
    for (const k of ['sa', 'read', 'tmpl']) {
      const res = await inject('GET', '/api/pm-schedules/template.csv', k);
      expect(res.statusCode, k).toBe(200);
      expect(res.headers['content-type']).toMatch(/^text\/csv/);
      expect(res.headers['content-disposition']).toBe('attachment; filename="pm-schedule-template.csv"');
      expect(res.body).toBe('ahu_name,scheduled_date,tolerance_days\n');
    }
  });

  it('is refused to a role holding neither permission', async () => {
    const res = await inject('GET', '/api/pm-schedules/template.csv', 'none');
    expect(res.statusCode).toBe(403);
    expect(res.json().requiredPermissions).toEqual(['PM_READ', 'PM_DOWNLOAD_TEMPLATE']);
  });
});

describe('POST / — create a schedule', () => {
  const body = () => ({
    reason: 'annual plan', // required since 2026-12-01
    entityId: ahu2Id, year: YEAR,
    entries: [
      { month: 3, plannedDate: `${YEAR}-03-10`, toleranceDays: 5, notes: 'first visit' },
      { month: 1, plannedDate: `${YEAR}-01-10` }, // no tolerance → 0
    ],
  });

  it('refuses a role without PM_CREATE before any write', async () => {
    const res = await inject('POST', '/api/pm-schedules', 'read', body());
    expect(res.statusCode).toBe(403);
    expect(res.json().requiredPermission).toBe('PM_CREATE');
    expect(await prisma.pmSchedule.count({ where: { entityId: ahu2Id, year: YEAR } })).toBe(0);
  });

  it('rejects a schema-invalid body with 400', async () => {
    const bad = await inject('POST', '/api/pm-schedules', 'sa', { reason: 'annual plan', entityId: ahu2Id, year: YEAR, entries: [{ month: 13, plannedDate: `${YEAR}-01-01` }] });
    expect(bad.statusCode).toBe(400);
    const missing = await inject('POST', '/api/pm-schedules', 'sa', { reason: 'annual plan', entityId: ahu2Id, year: YEAR });
    expect(missing.statusCode).toBe(400);
    const notUuid = await inject('POST', '/api/pm-schedules', 'sa', { reason: 'annual plan', entityId: 'nope', year: YEAR, entries: [] });
    expect(notUuid.statusCode).toBe(400);
  });

  it('refuses overlapping visits with 409 PM_VISIT_OVERLAP and writes nothing', async () => {
    const res = await inject('POST', '/api/pm-schedules', 'sa', { reason: 'annual plan',
      entityId: ahu2Id, year: YEAR,
      entries: [
        { month: 3, plannedDate: `${YEAR}-03-10`, toleranceDays: 15 },
        { month: 4, plannedDate: `${YEAR}-04-05`, toleranceDays: 20 }, // 16–25 Mar overlap
      ],
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('PM_VISIT_OVERLAP');
    expect(res.json().message).toContain(`The ${YEAR} schedule`);
    expect(await prisma.pmSchedule.count({ where: { entityId: ahu2Id, year: YEAR } })).toBe(0);
  });

  it('requires the password when CREATE_PM_SCHEDULE re-auth is configured for the role', async () => {
    cfg.set('action-reauth', { CREATE_PM_SCHEDULE: ['SUPER_ADMIN'] });
    const res = await inject('POST', '/api/pm-schedules', 'sa', body());
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ error: 'REAUTH_REQUIRED', action: 'CREATE_PM_SCHEDULE' });
    expect(await prisma.pmSchedule.count({ where: { entityId: ahu2Id, year: YEAR } })).toBe(0);
  });

  it('a wrong password is refused and audited as REAUTH_FAILED', async () => {
    cfg.set('action-reauth', { CREATE_PM_SCHEDULE: ['SUPER_ADMIN'] });
    const res = await inject('POST', '/api/pm-schedules', 'sa', body(), 'Wrong@Password1');
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('REAUTH_FAILED');
    const row = await prisma.auditTrail.findFirst({ where: { action: 'REAUTH_FAILED', targetId: sa.id }, orderBy: { chainPosition: 'desc' } });
    expect((row?.afterValue as any)?.reauthAction).toBe('CREATE_PM_SCHEDULE');
    await prisma.user.update({ where: { id: sa.id }, data: { failedLoginAttempts: 0 } });
    expect(await prisma.pmSchedule.count({ where: { entityId: ahu2Id, year: YEAR } })).toBe(0);
  });

  it('creates the schedule + windows, audits CREATED and links the audit row to its signature', async () => {
    cfg.set('action-reauth', { CREATE_PM_SCHEDULE: ['SUPER_ADMIN'] });
    const res = await inject('POST', '/api/pm-schedules', 'sa', body(), fx.password);
    expect(res.statusCode).toBe(201);
    const created = res.json();
    expect(created).toMatchObject({ entityId: ahu2Id, year: YEAR, status: 'ACTIVE', version: 1, createdBy: sa.id });
    // ordered by month
    expect(created.entries.map((e: any) => e.month)).toEqual([1, 3]);

    const rows = await prisma.pmScheduleEntry.findMany({ where: { scheduleId: created.id }, orderBy: { plannedDate: 'asc' } });
    expect(rows.map((r) => [iso(r.plannedDate), r.toleranceDays, iso(r.windowStart), iso(r.windowEnd), r.notes])).toEqual([
      [`${YEAR}-01-10`, 0, `${YEAR}-01-10`, `${YEAR}-01-10`, null],
      [`${YEAR}-03-10`, 5, `${YEAR}-03-05`, `${YEAR}-03-15`, 'first visit'],
    ]);
    // The entries enter the workflow like uploaded rows (D-OPS-10, pm-submission.ts):
    // workflow OFF + SUPER_ADMIN → approved directly, submitter and approver recorded.
    // (They used to take the column default, PENDING with no submitter, whatever the
    // workflow said — see pm-schedules-visits.test.ts for workflow ON.)
    expect(rows.every((r) => r.approvalStatus === 'APPROVED' && r.submittedBy === sa.id && r.approvedBy === sa.id)).toBe(true);

    const audit = await latestAudit('CREATED', created.id);
    expect(audit).toMatchObject({ userId: sa.username, userRole: 'SUPER_ADMIN', targetType: 'pm_schedule' });
    // A Super Admin's own schedule records that it skipped the approval step (2026-10-24).
    expect(audit?.afterValue).toEqual({ entityId: ahu2Id, year: YEAR, entryCount: 2, superAdminExemptGates: ['PM_REVIEW'] });
    expect(audit?.reason).toBe('annual plan'); // the typed reason (2026-12-01)
    const signature = await prisma.auditTrail.findUnique({ where: { id: audit!.signatureAuditId! } });
    expect(signature?.action).toBe('REAUTH_SUCCESS');
  });

  it('a second ACTIVE schedule for the same AHU/year is a 409 CONFLICT', async () => {
    const res = await inject('POST', '/api/pm-schedules', 'sa', body());
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'CONFLICT' });
    expect(res.json().message).toContain(String(YEAR));
    expect(await prisma.pmSchedule.count({ where: { entityId: ahu2Id, year: YEAR } })).toBe(1);
  });
});

describe('GET /:entityId and /:entityId/history', () => {
  it('returns the ACTIVE schedule for the requested year with each entry\'s latest execution', async () => {
    const res = await inject('GET', `/api/pm-schedules/${ahu2Id}?year=${YEAR}`, 'read');
    expect(res.statusCode).toBe(200);
    const s = res.json();
    expect(s).toMatchObject({ entityId: ahu2Id, year: YEAR, status: 'ACTIVE' });
    expect(s.entries).toHaveLength(2);
    expect(s.entries.every((e: any) => e.execution === null)).toBe(true);
  });

  it('defaults to the current year, where this AHU has no schedule', async () => {
    const res = await inject('GET', `/api/pm-schedules/${ahu2Id}`, 'read');
    expect(res.statusCode).toBe(200);
    // Only "no schedule" is asserted. The exact body is NOT pinned: the service
    // returns null but the object response schema serialises it as {}, which the
    // detail page reads as a schedule — reported as a defect.
    expect(res.json()?.id).toBeUndefined();
    expect(res.json()?.entries).toBeUndefined();
  });

  it('rejects a non-uuid entity id', async () => {
    expect((await inject('GET', '/api/pm-schedules/not-a-uuid', 'read')).statusCode).toBe(400);
  });

  it('lists every version, newest first', async () => {
    const res = await inject('GET', `/api/pm-schedules/${ahu2Id}/history`, 'read');
    expect(res.statusCode).toBe(200);
    const rows = res.json();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ year: YEAR, version: 1, status: 'ACTIVE' });
    expect(Object.keys(rows[0]).sort()).toEqual(['createdAt', 'id', 'status', 'version', 'year']);
  });
});

describe('PUT /:id — new version (archive + recreate)', () => {
  let scheduleId: string;
  let approvedEntryId: string;
  let executionId: string;
  const year = YEAR + 1;

  beforeAll(async () => {
    const s = await fx.schedule(ahuId, year, sa.id, [
      { plannedDate: new Date(`${year}-02-10`), toleranceDays: 3, approvalStatus: 'APPROVED',
        extra: { approvedBy: sa.id, approvedByName: 'qa-signer', approvedAt: new Date(), submittedByName: 'uploader', skipReason: null } },
      { plannedDate: new Date(`${year}-05-10`), toleranceDays: 3, approvalStatus: 'PENDING' },
    ]);
    scheduleId = s.scheduleId;
    approvedEntryId = s.entryIds[0];
    executionId = (await prisma.pmExecution.create({
      data: { scheduleEntryId: approvedEntryId, entityId: ahuId, status: 'COMPLETED', startedAt: new Date(), performedBy: sa.id },
    })).id;
  });

  it('refuses a role without PM_UPDATE', async () => {
    const res = await inject('PUT', `/api/pm-schedules/${scheduleId}`, 'read', { reason: 'new version', entries: [{ month: 2, plannedDate: `${year}-02-10` }] });
    expect(res.statusCode).toBe(403);
    expect(res.json().requiredPermission).toBe('PM_UPDATE');
  });

  it('an empty entry list fails schema validation (minItems) before the handler', async () => {
    const res = await inject('PUT', `/api/pm-schedules/${scheduleId}`, 'sa', { reason: 'new version', entries: [] });
    expect(res.statusCode).toBe(400);
    expect((await prisma.pmSchedule.findUnique({ where: { id: scheduleId } }))?.status).toBe('ACTIVE');
  });

  it('404s for an unknown schedule', async () => {
    const res = await inject('PUT', '/api/pm-schedules/00000000-0000-4000-8000-000000000000', 'sa', { entries: [{ month: 2, plannedDate: `${year}-02-10` }] });
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toBe('NOT_FOUND');
  });

  it('refuses to drop a visit that carries evidence (approval / execution) — 409, nothing archived', async () => {
    // 2026-12-01: the refusal names the visits in the configured Date/Time format (it was ISO).
    cfg.set('datetime', { dateFormat: 'DD-MMM-YYYY', timeFormat: '24-hour', timezone: 'Asia/Kolkata' });
    let res: Awaited<ReturnType<typeof inject>>;
    try {
      res = await inject('PUT', `/api/pm-schedules/${scheduleId}`, 'sa', { reason: 'new version', entries: [{ month: 5, plannedDate: `${year}-05-10`, toleranceDays: 3 }] });
    } finally {
      cfg.passthrough('datetime');
    }
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('PM_ENTRY_HAS_EVIDENCE');
    expect(res.json().message).toContain(`10-Feb-${year}`);
    expect(res.json().message).not.toContain(`${year}-02-10`);
    expect((await prisma.pmSchedule.findUnique({ where: { id: scheduleId } }))?.status).toBe('ACTIVE');
  });

  it('refuses an overlapping replacement set — 409 PM_VISIT_OVERLAP, nothing archived', async () => {
    const res = await inject('PUT', `/api/pm-schedules/${scheduleId}`, 'sa', { reason: 'new version',
      entries: [
        { month: 2, plannedDate: `${year}-02-10`, toleranceDays: 3 },
        { month: 2, plannedDate: `${year}-02-14`, toleranceDays: 3 },
      ],
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('PM_VISIT_OVERLAP');
    expect((await prisma.pmSchedule.findUnique({ where: { id: scheduleId } }))?.status).toBe('ACTIVE');
  });

  // AZ-02 (security audit 2026-12-10): a PM_UPDATE holder (the Shift Officer's
  // shape) used this route to give an APPROVED visit another tolerance and it
  // stayed APPROVED, with an audit row that named only the version. A date already
  // on the schedule must now arrive exactly as stored, whatever its status; the
  // refusal comes before the signature (the password is sent, no REAUTH row).
  it('AZ-02: changing a visit already on the schedule (approved or pending) is 409 before the signature; nothing changes', async () => {
    cfg.set('action-reauth', { UPDATE_PM_SCHEDULE: [fx.roleName('UPD')] });
    const before = await prisma.pmScheduleEntry.findMany({ where: { scheduleId }, orderBy: { plannedDate: 'asc' } });
    const since = new Date();
    for (const entries of [
      [{ month: 2, plannedDate: `${year}-02-10`, toleranceDays: 5 }, { month: 5, plannedDate: `${year}-05-10`, toleranceDays: 3 }], // approved: tolerance
      [{ month: 2, plannedDate: `${year}-02-10` }, { month: 5, plannedDate: `${year}-05-10`, toleranceDays: 3 }],                    // approved: tolerance left out (= 0)
      [{ month: 2, plannedDate: `${year}-02-10`, toleranceDays: 3, notes: 'moved' }, { month: 5, plannedDate: `${year}-05-10`, toleranceDays: 3 }], // approved: notes
      [{ month: 3, plannedDate: `${year}-02-10`, toleranceDays: 3 }, { month: 5, plannedDate: `${year}-05-10`, toleranceDays: 3 }], // approved: month label
      [{ month: 2, plannedDate: `${year}-02-10`, toleranceDays: 3 }, { month: 5, plannedDate: `${year}-05-10`, toleranceDays: 1 }], // pending: tolerance
    ]) {
      const res = await inject('PUT', `/api/pm-schedules/${scheduleId}`, 'upd', { reason: 'new version', entries }, fx.password);
      expect(res.statusCode, JSON.stringify(entries)).toBe(409);
      expect(res.json().error).toBe('PM_VISIT_CHANGE_NOT_ALLOWED');
      expect(res.json().message).toMatch(/Edit an approved visit, Resubmit a rejected one, or Modify one awaiting review/);
    }
    expect(await reauthRows(users.upd.username, since)).toBe(0);
    expect((await prisma.pmSchedule.findUniqueOrThrow({ where: { id: scheduleId } })).status).toBe('ACTIVE');
    expect(await prisma.pmScheduleEntry.findMany({ where: { scheduleId }, orderBy: { plannedDate: 'asc' } })).toEqual(before);
    expect(await prisma.pmSchedule.count({ where: { entityId: ahuId, year } })).toBe(1);
  });

  it('archives v1, creates v2, carries the approved visit forward and re-points its execution', async () => {
    cfg.set('action-reauth', { UPDATE_PM_SCHEDULE: [fx.roleName('UPD')] });
    const res = await inject('PUT', `/api/pm-schedules/${scheduleId}`, 'upd', { reason: 'new version',
      entries: [
        { month: 2, plannedDate: `${year}-02-10`, toleranceDays: 3 },  // same date as the approved visit
        { month: 8, plannedDate: `${year}-08-10`, toleranceDays: 4, notes: 'new' }, // the PENDING May visit is dropped (no evidence)
      ],
    }, fx.password);
    expect(res.statusCode).toBe(200);
    const v2 = res.json();
    expect(v2).toMatchObject({ entityId: ahuId, year, version: 2, status: 'ACTIVE' });

    expect((await prisma.pmSchedule.findUnique({ where: { id: scheduleId } }))?.status).toBe('ARCHIVED');
    const entries = await prisma.pmScheduleEntry.findMany({ where: { scheduleId: v2.id }, orderBy: { plannedDate: 'asc' } });
    expect(entries.map((e) => iso(e.plannedDate))).toEqual([`${year}-02-10`, `${year}-08-10`]);
    // Carried forward: approval + attribution.
    expect(entries[0]).toMatchObject({ approvalStatus: 'APPROVED', approvedBy: sa.id, approvedByName: 'qa-signer', submittedByName: 'uploader' });
    // A brand-new visit is a new submission (2026-12-10): workflow OFF → PENDING, with
    // its submitter recorded (it used to take the column default, no submitter).
    expect(entries[1]).toMatchObject({
      approvalStatus: 'PENDING', approvedBy: null, notes: 'new', toleranceDays: 4,
      submittedBy: users.upd.id, submittedByName: users.upd.username,
    });
    expect(iso(entries[1].windowStart)).toBe(`${year}-08-06`);
    // Execution evidence follows the visit to the new version.
    expect((await prisma.pmExecution.findUnique({ where: { id: executionId } }))?.scheduleEntryId).toBe(entries[0].id);

    const audit = await latestAudit('UPDATED', v2.id);
    expect(audit).toMatchObject({ userId: users.upd.username, userRole: fx.roleName('UPD'), targetType: 'pm_schedule' });
    // What changed, visit by visit (2026-12-10; it held only the versions).
    expect(audit?.beforeValue).toEqual({ version: 1, removed: [{ plannedDate: `${year}-05-10`, toleranceDays: 3, approvalStatus: 'PENDING' }] });
    expect(audit?.afterValue).toEqual({ version: 2, added: [{ plannedDate: `${year}-08-10`, toleranceDays: 4, approvalStatus: 'PENDING' }], unchanged: 1, moved: { deviations: [], executions: 1, cleaningCycles: 0 } });
    expect(audit?.reason).toBe('new version'); // the typed reason (2026-12-01)
    expect(audit?.signatureAuditId).toBeTruthy();

    const history = (await inject('GET', `/api/pm-schedules/${ahuId}/history`, 'read')).json();
    expect(history.filter((h: any) => h.year === year).map((h: any) => [h.version, h.status])).toEqual([[2, 'ACTIVE'], [1, 'ARCHIVED']]);
  });

  it('a further version: a visit sent with another tolerance is refused unsigned; sent exactly, re-auth is asked and it is carried', async () => {
    const v2 = await prisma.pmSchedule.findFirstOrThrow({ where: { entityId: ahuId, year, status: 'ACTIVE' } });
    cfg.set('action-reauth', { UPDATE_PM_SCHEDULE: ['SUPER_ADMIN'] });
    // The approved Feb visit (tolerance 3) sent without a tolerance used to be
    // saved with a zero-day window and stay APPROVED (AZ-02). Refused before the
    // signature, for a Super Admin too.
    let since = new Date();
    const changed = await inject('PUT', `/api/pm-schedules/${v2.id}`, 'sa', {
      reason: 'new version', entries: [{ month: 2, plannedDate: `${year}-02-10` }, { month: 8, plannedDate: `${year}-08-10`, toleranceDays: 4, notes: 'new' }],
    }, fx.password);
    expect(changed.statusCode).toBe(409);
    expect(changed.json().error).toBe('PM_VISIT_CHANGE_NOT_ALLOWED');
    expect(await reauthRows(sa.username, since)).toBe(0);
    expect((await prisma.pmSchedule.findUniqueOrThrow({ where: { id: v2.id } })).status).toBe('ACTIVE');

    const body = { reason: 'new version', entries: [{ month: 2, plannedDate: `${year}-02-10`, toleranceDays: 3 }, { month: 8, plannedDate: `${year}-08-10`, toleranceDays: 4, notes: 'new' }] };
    const refused = await inject('PUT', `/api/pm-schedules/${v2.id}`, 'sa', body);
    expect(refused.statusCode).toBe(401);
    expect(refused.json().error).toBe('REAUTH_REQUIRED');
    expect((await prisma.pmSchedule.findUniqueOrThrow({ where: { id: v2.id } })).status).toBe('ACTIVE');

    const res = await inject('PUT', `/api/pm-schedules/${v2.id}`, 'sa', body, fx.password);
    expect(res.statusCode).toBe(200);
    expect(res.json().version).toBe(3);
    const feb = (await prisma.pmScheduleEntry.findMany({ where: { scheduleId: res.json().id }, orderBy: { plannedDate: 'asc' } }))[0];
    expect([feb.toleranceDays, iso(feb.windowStart), iso(feb.windowEnd), feb.approvalStatus]).toEqual([3, `${year}-02-07`, `${year}-02-13`, 'APPROVED']);
    expect((await prisma.pmExecution.findUniqueOrThrow({ where: { id: executionId } })).scheduleEntryId).toBe(feb.id);

    // v2 is archived now: a version made from it is refused before the signature
    // (it used to create a second version 3 → a 500 on the unique key).
    since = new Date();
    const stale = await inject('PUT', `/api/pm-schedules/${v2.id}`, 'sa', body, fx.password);
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error).toBe('PM_SCHEDULE_NOT_ACTIVE');
    expect(await reauthRows(sa.username, since)).toBe(0);
    expect(await prisma.pmSchedule.count({ where: { entityId: ahuId, year } })).toBe(3);
  });

  it('a new date is a new submission: the upload role is checked first, and with the workflow ON it waits for review', async () => {
    const v3 = await prisma.pmSchedule.findFirstOrThrow({ where: { entityId: ahuId, year, status: 'ACTIVE' }, include: { entries: { orderBy: { plannedDate: 'asc' } } } });
    const keep = v3.entries.map((e) => ({ month: e.month, plannedDate: iso(e.plannedDate), toleranceDays: e.toleranceDays, ...(e.notes ? { notes: e.notes } : {}) }));
    const body = { reason: 'October visit added', entries: [...keep, { month: 10, plannedDate: `${year}-10-10`, toleranceDays: 2 }] };
    cfg.set('action-reauth', { UPDATE_PM_SCHEDULE: [fx.roleName('UPD')] });

    // Upload is another role's step: 403 before the signature, nothing changes.
    cfg.set('pm-schedule-approval', { workflowEnabled: true, uploadRole: fx.roleName('CRE'), reviewRole: '', approvalRole: '' });
    const since = new Date();
    const notUploader = await inject('PUT', `/api/pm-schedules/${v3.id}`, 'upd', body, fx.password);
    expect(notUploader.statusCode).toBe(403);
    expect(notUploader.json().error).toBe('FORBIDDEN_ROLE');
    expect(await reauthRows(users.upd.username, since)).toBe(0);
    expect((await prisma.pmSchedule.findUniqueOrThrow({ where: { id: v3.id } })).status).toBe('ACTIVE');

    cfg.set('pm-schedule-approval', { workflowEnabled: true, uploadRole: fx.roleName('UPD'), reviewRole: '', approvalRole: '' });
    const res = await inject('PUT', `/api/pm-schedules/${v3.id}`, 'upd', body, fx.password);
    expect(res.statusCode, res.body).toBe(200);
    const entries = await prisma.pmScheduleEntry.findMany({ where: { scheduleId: res.json().id }, orderBy: { plannedDate: 'asc' } });
    expect(entries.map((e) => [iso(e.plannedDate), e.approvalStatus])).toEqual([
      [`${year}-02-10`, 'APPROVED'], [`${year}-08-10`, 'PENDING'], [`${year}-10-10`, 'PENDING_REVIEW'],
    ]);
    expect(entries[2]).toMatchObject({ submittedBy: users.upd.id, submittedByName: users.upd.username, approvedBy: null });
    const audit = await latestAudit('UPDATED', res.json().id);
    expect(audit?.afterValue).toEqual({ version: 4, added: [{ plannedDate: `${year}-10-10`, toleranceDays: 2, approvalStatus: 'PENDING_REVIEW' }], unchanged: 2, moved: { deviations: [], executions: 1, cleaningCycles: 0 } });
  });
});

describe('PUT /:id — what names a carried visit follows it to the new version', () => {
  // 2026-12-10: only the executions were re-pointed. A deviation is found by its
  // visit's id (the sweep, My Tasks, the missed-PM gate), so one left on the
  // archived row made the next sweep open a SECOND deviation for the same visit.
  it('an overdue approved visit keeps its one deviation and its cycle link; the sweep opens no second deviation', async () => {
    const day = (n: number) => utcDay(n);
    const ahu = await fx.instance('AHU', 'AHU-DEV', { parentId: blockId });
    const flt = await fx.filter('F-DEV', ahu, { filterSet: 'SET_A' });
    const visit = day(-10);
    const s = await fx.schedule(ahu, visit.getUTCFullYear(), sa.id, [{ plannedDate: visit, toleranceDays: 2, approvalStatus: 'APPROVED' }]);
    const dev = await prisma.deviation.create({
      data: {
        pmScheduleEntryId: s.entryIds[0], ahuId: ahu, ahuName: 'AHU-DEV', filterIds: [flt], filterCount: 1,
        scheduledDate: visit, windowStart: day(-12), windowEnd: day(-8), overdueDaysAtOpen: 1, status: 'OPEN',
      },
    });
    const cycleId = await fx.cycle(flt, sa.id, { status: 'COMPLETED', reason: 'BD', startedAt: day(-9), completedAt: day(-9) });
    await prisma.cleaningCycle.update({ where: { id: cycleId }, data: { pmScheduleEntryId: s.entryIds[0] } });

    const res = await inject('PUT', `/api/pm-schedules/${s.scheduleId}`, 'sa', {
      reason: 'one more visit',
      entries: [
        { month: visit.getUTCMonth() + 1, plannedDate: iso(visit), toleranceDays: 2 },
        { month: day(15).getUTCMonth() + 1, plannedDate: iso(day(15)), toleranceDays: 2 },
      ],
    }, fx.password);
    expect(res.statusCode, res.body).toBe(200);
    const carried = (await prisma.pmScheduleEntry.findMany({ where: { scheduleId: res.json().id }, orderBy: { plannedDate: 'asc' } }))[0];
    expect(iso(carried.plannedDate)).toBe(iso(visit));
    expect((await prisma.deviation.findUniqueOrThrow({ where: { id: dev.id } })).pmScheduleEntryId).toBe(carried.id);
    expect((await prisma.cleaningCycle.findUniqueOrThrow({ where: { id: cycleId } })).pmScheduleEntryId).toBe(carried.id);
    // The move is named on the schedule's audit row (a deviation's link is part of the record).
    const audit = await latestAudit('UPDATED', res.json().id);
    expect((audit?.afterValue as any)?.moved).toEqual({ deviations: [dev.deviationNumber], executions: 0, cleaningCycles: 1 });

    // The sweep the daily job and the Services page's Run now run (no API run command since 2026-12-14, AZ-10).
    await sweepOverdueDeviations();
    const devs = await prisma.deviation.findMany({ where: { ahuId: ahu } });
    expect(devs.map((d) => [d.id, d.pmScheduleEntryId])).toEqual([[dev.id, carried.id]]);
  });
});

describe('DELETE /:id', () => {
  let scheduleId: string;
  let entryId: string;
  const year = YEAR + 2;

  beforeAll(async () => {
    const s = await fx.schedule(ahu2Id, year, sa.id, [{ plannedDate: new Date(`${year}-04-04`), toleranceDays: 2 }]);
    scheduleId = s.scheduleId;
    entryId = s.entryIds[0];
  });

  it('is SUPER_ADMIN-only — PM_DELETE alone does not open it', async () => {
    const res = await inject('DELETE', `/api/pm-schedules/${scheduleId}`, 'del');
    expect(res.statusCode).toBe(403);
    expect(await prisma.pmSchedule.count({ where: { id: scheduleId } })).toBe(1);
  });

  it('refuses while an execution is IN_PROGRESS', async () => {
    const ex = await prisma.pmExecution.create({ data: { scheduleEntryId: entryId, entityId: ahu2Id, status: 'IN_PROGRESS', startedAt: new Date() } });
    const res = await inject('DELETE', `/api/pm-schedules/${scheduleId}`, 'sa');
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: 'VALIDATION_ERROR' });
    expect(res.json().message).toMatch(/in progress/);
    await prisma.pmExecution.update({ where: { id: ex.id }, data: { status: 'COMPLETED' } });
  });

  it('DB-12 (operator 2026-12-12, "Refuse them"): refused while a visit has an execution record, before the signature', async () => {
    // Until 2026-12-12 the delete took the visit's execution records with it (the record that
    // the PM was performed). Now any execution record, whatever its status, keeps the schedule.
    cfg.set('action-reauth', { DELETE_PM_SCHEDULE: ['SUPER_ADMIN'] });
    const res = await inject('DELETE', `/api/pm-schedules/${scheduleId}?reason=duplicate%20schedule`, 'sa');
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'HAS_HISTORY', blockers: { pmExecutions: 1 } });
    expect(res.json().message).toMatch(new RegExp(`^The ${year} PM schedule of ".+" cannot be deleted — its visits still have 1 PM execution record\\.`));
    expect(await prisma.pmSchedule.count({ where: { id: scheduleId } })).toBe(1);
    expect(await prisma.pmScheduleEntry.count({ where: { id: entryId } })).toBe(1);
    expect(await prisma.pmExecution.count({ where: { scheduleEntryId: entryId } })).toBe(1);
  });

  it('DB-12: caught again inside the signed transaction (visits locked) when the first check missed it', async () => {
    cfg.set('action-reauth', { DELETE_PM_SCHEDULE: ['SUPER_ADMIN'] });
    const since = new Date(Date.now() - 1000);
    const signedBefore = await reauthRows(sa.username, since);
    blind.preCheck = true;
    try {
      const res = await inject('DELETE', `/api/pm-schedules/${scheduleId}?reason=duplicate%20schedule`, 'sa', undefined, fx.password);
      expect(res.statusCode, res.body).toBe(409);
      expect(res.json()).toMatchObject({ error: 'HAS_HISTORY', blockers: { pmExecutions: 1 } });
    } finally {
      blind.preCheck = false;
    }
    // The signature happened (the first check saw nothing); the delete did not.
    expect(await reauthRows(sa.username, since)).toBe(signedBefore + 1);
    expect(await prisma.pmSchedule.count({ where: { id: scheduleId } })).toBe(1);
    expect(await prisma.pmScheduleEntry.count({ where: { id: entryId } })).toBe(1);
    expect(await prisma.pmExecution.count({ where: { scheduleEntryId: entryId } })).toBe(1);
    expect(await latestAudit('DELETED', scheduleId)).toBeNull();
  });

  it('with no history: deletes the schedule and its entries, and audits DELETED', async () => {
    await prisma.pmExecution.deleteMany({ where: { scheduleEntryId: entryId } });
    // AZ-10 (operator 2026-12-14, DECISIONS #77): ALWAYS signed (OD-01 list), whatever the policy row says. The row
    // here names nobody, and the delete still asks the Super Admin's password.
    cfg.set('action-reauth', { DELETE_PM_SCHEDULE: [] });
    // A delete says why (2026-12-01): `?reason=` (or a body `reason`).
    const unsigned = await inject('DELETE', `/api/pm-schedules/${scheduleId}?reason=duplicate%20schedule`, 'sa');
    expect(unsigned.statusCode).toBe(401);
    expect(unsigned.json()).toMatchObject({ error: 'REAUTH_REQUIRED', action: 'DELETE_PM_SCHEDULE' });
    expect(await prisma.pmSchedule.count({ where: { id: scheduleId } })).toBe(1);
    const res = await inject('DELETE', `/api/pm-schedules/${scheduleId}?reason=duplicate%20schedule`, 'sa', undefined, fx.password);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ success: true });
    expect(await prisma.pmSchedule.count({ where: { id: scheduleId } })).toBe(0);
    expect(await prisma.pmScheduleEntry.count({ where: { id: entryId } })).toBe(0);
    expect(await prisma.pmExecution.count({ where: { scheduleEntryId: entryId } })).toBe(0);
    const audit = await latestAudit('DELETED', scheduleId);
    expect(audit?.beforeValue).toEqual({ entityId: ahu2Id, year, version: 1 });
    expect(audit?.reason).toBe('duplicate schedule');
  });

  it('404s for an unknown schedule', async () => {
    const res = await inject('DELETE', `/api/pm-schedules/${scheduleId}`, 'sa');
    expect(res.statusCode).toBe(404);
  });
});

describe('AHU filter-set config', () => {
  const row = async (id: string) => {
    const res = await inject('GET', '/api/pm-schedules/ahu-configs', 'fsv');
    expect(res.statusCode).toBe(200);
    return res.json().ahus.find((a: any) => a.ahuId === id);
  };
  const put = (id: string, k: string, mode: string, pw?: string) =>
    inject('PUT', `/api/pm-schedules/ahu-configs/${id}`, k, { mode }, pw);

  it('lists each active AHU with its mode, per-set counts (retired excluded) and schedule flag', async () => {
    expect(await row(ahuId)).toEqual({
      ahuId, ahuName: `${fx.tag}-AHU-1`, mode: 'BOTH',
      setACount: 1, setBCount: 1, noSetCount: 1, totalFilters: 3, hasActiveSchedule: true,
    });
    expect(await row(ahuFreshId)).toMatchObject({ mode: 'BOTH', totalFilters: 0, hasActiveSchedule: false });
  });

  // WAPT-02 (operator 2026-12-16, DECISIONS #84): the page and its change follow their OWN permissions. PM_READ /
  // PM_UPDATE (every PM role; the Shift Officer switched an AHU's PM duty off with them) no longer open it.
  it('the list needs AHU_FILTER_SET_VIEW or _UPDATE: PM_READ / PM_UPDATE alone are refused', async () => {
    for (const k of ['read', 'upd']) {
      const res = await inject('GET', '/api/pm-schedules/ahu-configs', k);
      expect(res.statusCode, k).toBe(403);
    }
    expect((await inject('GET', '/api/pm-schedules/ahu-configs', 'fsu')).statusCode).toBe(200);
  });

  it('refuses PUT without AHU_FILTER_SET_UPDATE (PM_UPDATE and View included), and an unknown mode at the schema', async () => {
    for (const k of ['read', 'upd', 'fsv']) {
      const forbidden = await put(ahuId, k, 'SET_A', fx.password);
      expect(forbidden.statusCode, k).toBe(403);
      expect(forbidden.json().requiredPermission, k).toBe('AHU_FILTER_SET_UPDATE');
    }
    expect((await put(ahuId, 'sa', 'SET_C')).statusCode).toBe(400);
    expect((await row(ahuId)).mode).toBe('BOTH');
  });

  it('404s for an unknown AHU, and for an asset that is not an active AHU, before the signature', async () => {
    const since = new Date();
    const unknown = await put('00000000-0000-4000-8000-000000000000', 'sa', 'SET_A');
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().error).toBe('NOT_FOUND');
    // A block or area id took a pmFilterSetMode (and an audit row naming it an AHU) until 2026-12-16.
    for (const id of [blockId, areaId]) {
      const res = await put(id, 'fsu', 'DISABLED', fx.password);
      expect(res.statusCode, id).toBe(404);
      const attrs = (await prisma.assetInstance.findUnique({ where: { id } }))?.customAttributes as any;
      expect(attrs?.pmFilterSetMode).toBeUndefined();
    }
    expect(await reauthRows(users.fsu.username, since)).toBe(0);
  });

  it('the password is asked EVERY time (always-on UPDATE_AHU_FILTER_SET), Super Admin included, whatever the policy says', async () => {
    cfg.set('action-reauth', {});
    for (const k of ['fsu', 'sa']) {
      const res = await put(ahuId, k, 'SET_A');
      expect(res.statusCode, k).toBe(401);
      expect(res.json().error, k).toBe('REAUTH_REQUIRED');
    }
    // The shared config-page row no longer reaches this change.
    cfg.set('action-reauth', { UPDATE_CONFIG_PAGE: [] });
    expect((await put(ahuId, 'fsu', 'SET_A')).statusCode).toBe(401);
    expect((await row(ahuId)).mode).toBe('BOTH');
  });

  it('sets the mode, preserves the other customAttributes keys and audits the before/after, signed', async () => {
    const res = await put(ahuId, 'fsu', 'SET_B', fx.password);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ahuId, ahuName: `${fx.tag}-AHU-1`, mode: 'SET_B' });
    const attrs = (await prisma.assetInstance.findUnique({ where: { id: ahuId } }))?.customAttributes as any;
    expect(attrs).toEqual({ keepMe: 'yes', pmFilterSetMode: 'SET_B' });
    const audit = await latestAudit('AHU_PM_FILTER_SET_MODE_UPDATED', ahuId);
    expect(audit?.beforeValue).toEqual({ pmFilterSetMode: 'BOTH' });
    expect(audit?.afterValue).toEqual({ pmFilterSetMode: 'SET_B', ahuName: `${fx.tag}-AHU-1` });
    expect(audit).toMatchObject({ userId: users.fsu.username, userRole: fx.roleName('FSU') });
    expect(audit?.signatureAuditId).toBeTruthy();
    expect((await row(ahuId)).mode).toBe('SET_B');

    // Back to DISABLED and then BOTH: the before value tracks the stored mode.
    expect((await put(ahuId, 'sa', 'DISABLED', fx.password)).statusCode).toBe(200);
    expect((await row(ahuId)).mode).toBe('DISABLED');
    expect((await put(ahuId, 'sa', 'BOTH', fx.password)).statusCode).toBe(200);
    expect((await latestAudit('AHU_PM_FILTER_SET_MODE_UPDATED', ahuId))?.beforeValue).toEqual({ pmFilterSetMode: 'DISABLED' });
  });

  it('an unrecognised stored mode reads back as BOTH', async () => {
    await prisma.assetInstance.update({ where: { id: ahuFreshId }, data: { customAttributes: { pmFilterSetMode: 'LEGACY' } } });
    expect((await row(ahuFreshId)).mode).toBe('BOTH');
  });
});

describe('POST /api/pm-executions — start a PM task', () => {
  let approvedEntry: string;
  let pendingEntry: string;
  const today = utcDay(0);

  beforeAll(async () => {
    const s = await fx.schedule(ahuFreshId, today.getUTCFullYear() + 10, sa.id, [
      { plannedDate: today, toleranceDays: 2, approvalStatus: 'APPROVED' },
      { plannedDate: new Date(today.getTime() + 60 * DAY), toleranceDays: 2, approvalStatus: 'PENDING' },
    ]);
    [approvedEntry, pendingEntry] = s.entryIds;
  });

  it('requires PM_EXECUTE', async () => {
    const res = await inject('POST', '/api/pm-executions', 'read', { scheduleEntryId: approvedEntry, entityId: ahuFreshId });
    expect(res.statusCode).toBe(403);
    expect(res.json().requiredPermission).toBe('PM_EXECUTE');
  });

  it('404s an unknown entry and refuses an entry that is not APPROVED', async () => {
    const missing = await inject('POST', '/api/pm-executions', 'sa', { scheduleEntryId: '00000000-0000-4000-8000-000000000000', entityId: ahuFreshId });
    expect(missing.statusCode).toBe(404);
    const pending = await inject('POST', '/api/pm-executions', 'sa', { scheduleEntryId: pendingEntry, entityId: ahuFreshId });
    expect(pending.statusCode).toBe(409);
    expect(pending.json().error).toBe('ENTRY_NOT_APPROVED');
  });

  it('starts an execution against the entry\'s own AHU (never the body\'s), and audits PM_STARTED', async () => {
    cfg.set('action-reauth', { START_PM_TASK: ['SUPER_ADMIN'] });
    // Starting a PM task says why (2026-12-01).
    expect((await inject('POST', '/api/pm-executions', 'sa', { scheduleEntryId: approvedEntry, entityId: ahuId, reason: 'monthly PM due' })).statusCode).toBe(401);
    const res = await inject('POST', '/api/pm-executions', 'sa', { scheduleEntryId: approvedEntry, entityId: ahuId, filterSet: 'SET_A', reason: '  monthly PM due  ' }, fx.password);
    expect(res.statusCode).toBe(201);
    const ex = res.json();
    expect(ex).toMatchObject({ scheduleEntryId: approvedEntry, entityId: ahuFreshId, status: 'IN_PROGRESS', performedBy: sa.id, filterSet: 'SET_A' });
    // `today` sits inside its own window — but the window's end is UTC midnight
    // today + 2 days, so this is robust to the run time of day.
    expect(ex.isWithinWindow).toBe(true);
    const audit = await latestAudit('PM_STARTED', ex.id);
    expect(audit?.afterValue).toMatchObject({ entityId: ahuFreshId, isWithinWindow: true, filterSet: 'SET_A' });
    expect(audit?.reason).toBe('monthly PM due');
    expect(ex.notes).toBe('monthly PM due');

    const again = await inject('POST', '/api/pm-executions', 'sa', { scheduleEntryId: approvedEntry, entityId: ahuFreshId, reason: 'monthly PM due' }, fx.password);
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe('CONFLICT');
  });
});
