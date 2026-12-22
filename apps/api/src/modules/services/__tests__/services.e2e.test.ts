/**
 * Services page API (2026-12-04). Checks, through the real routes:
 *  - SUPER_ADMIN only (page and API);
 *  - every action: reason checked BEFORE the signature (no password asked, no
 *    REAUTH_* row for an invalid request), the password ALWAYS asked (even of a
 *    Super Admin), its audit row in the same transaction, linked to the signature;
 *  - a stopped background job is skipped by its schedule and at start-up, a
 *    "Run now" still runs it once, and the switch survives (it is in the DB);
 *  - Windows actions: run only on an installed service / task; a command Windows
 *    refuses leaves NO audit row (it runs inside the transaction).
 * Windows itself is faked (vi.mock) so this runs on any PC.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../../e2e/test-helper.js';
import { prisma } from '../../../lib/prisma.js';
import { AppError } from '../../../lib/errors.js';
import {
  runSuffix, createUser, createRole, login, deleteUsers, deleteRoles, cleanupAll,
} from '../../../e2e/support/owned-fixtures.js';
import {
  BACKGROUND_JOBS_CONFIG_KEY, registerJob, runJob, resetBackgroundJobsForTests, backgroundJobStatuses,
} from '../../../lib/background-jobs.js';

const win = vi.hoisted(() => ({
  state: null as null | Record<string, unknown>,
  runScheduledTask: vi.fn(async (_name: string) => {}),
  setScheduledTaskEnabled: vi.fn(async (_name: string, _enabled: boolean) => {}),
}));
vi.mock('../windows-control.js', async (orig) => {
  const real = await orig<typeof import('../windows-control.js')>();
  return {
    ...real,
    queryWindowsCached: async () => win.state ?? real.queryWindows({ services: [], tasks: [] }).then((s) => ({ ...s, platformSupported: false })),
    forgetWindowsState: () => {},
    runScheduledTask: win.runScheduledTask,
    setScheduledTaskEnabled: win.setScheduledTaskEnabled,
  };
});
import servicesRoutes from '../routes.js';

const SUF = runSuffix();
const SA = `svc_sa_${SUF}`.toLowerCase();
const SA_PW = 'SvcSa@2026x';
const LOW = `svc_low_${SUF}`.toLowerCase();
const LOW_PW = 'SvcLow@2026x';
const LOW_ROLE = `SVCL_${SUF}`;
const REASON = 'Services page e2e test';
const JOB = 'photo_orphan_sweep';

let app: FastifyInstance;
let saToken = '';
let lowToken = '';
const userIds: string[] = [];
let savedConfig: { configValue: unknown } | null = null;
const since = new Date();

const post = (url: string, body: Record<string, unknown>, password?: string, token = saToken) => app.inject({
  method: 'POST', url, payload: body,
  headers: { authorization: `Bearer ${token}`, ...(password ? { 'x-reauth-password': password } : {}) },
});
const get = (url: string, token = saToken) => app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });
const rowsBy = (action: string) => prisma.auditTrail.findMany({ where: { userId: SA, action, timestamp: { gte: since } }, orderBy: { chainPosition: 'asc' } });
const sigRows = () => prisma.auditTrail.findMany({ where: { userId: SA, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] }, timestamp: { gte: since } } });
const stoppedMap = async () => ((await prisma.systemConfig.findUnique({ where: { configKey: BACKGROUND_JOBS_CONFIG_KEY } }))?.configValue as { stopped?: Record<string, unknown> } | null)?.stopped ?? {};

function installedState(over: { taskState?: string } = {}) {
  const svc = { installed: true, state: 'Running', startMode: 'Auto', pid: 123, startedAt: null };
  const task = { installed: true, state: over.taskState ?? 'Ready', lastRunAt: null, lastResult: 0, nextRunAt: null };
  return {
    platformSupported: true, error: null,
    services: { DigiLogAPI: svc, DigiLogDB: svc },
    tasks: {
      'DigiLog Nightly Backup': task, 'DigiLog Certificate Check': task,
      'DigiLog Restart API': { ...task, state: 'Ready' }, 'DigiLog Restart Database': { ...task, state: 'Ready' },
    },
  };
}

beforeAll(async () => {
  app = await buildApp([{ prefix: '/api/services', plugin: servicesRoutes }]);
  // This suite flips the global switch; put back whatever the test DB held.
  savedConfig = await prisma.systemConfig.findUnique({ where: { configKey: BACKGROUND_JOBS_CONFIG_KEY }, select: { configValue: true } });
  await prisma.systemConfig.deleteMany({ where: { configKey: BACKGROUND_JOBS_CONFIG_KEY } });
  userIds.push(await createUser(SA, 'SUPER_ADMIN', SA_PW));
  await createRole(LOW_ROLE, ['CONFIG_READ', 'CONFIG_UPDATE', 'AUDIT_READ']);
  userIds.push(await createUser(LOW, LOW_ROLE, LOW_PW));
  saToken = await login(app, SA, SA_PW);
  lowToken = await login(app, LOW, LOW_PW);
});

afterAll(async () => {
  resetBackgroundJobsForTests();
  await cleanupAll([
    ['background-jobs switch', async () => {
      await prisma.systemConfig.deleteMany({ where: { configKey: BACKGROUND_JOBS_CONFIG_KEY } });
      if (savedConfig) {
        await prisma.systemConfig.create({ data: { configKey: BACKGROUND_JOBS_CONFIG_KEY, configValue: savedConfig.configValue as object, configType: 'system', updatedBy: 'test-restore' } });
      }
    }],
    ['users', () => deleteUsers(userIds)],
    ['roles', () => deleteRoles([LOW_ROLE])],
    ['app', () => app?.close()],
  ]);
});

beforeEach(() => {
  win.state = null;
  win.runScheduledTask.mockReset().mockImplementation(async () => {});
  win.setScheduledTaskEnabled.mockReset().mockImplementation(async () => {});
});

describe('Services page API', () => {
  it('is SUPER_ADMIN only', async () => {
    for (const r of [
      await get('/api/services', lowToken),
      await get('/api/services/windows', lowToken),
      await post(`/api/services/jobs/${JOB}/stop`, { reason: REASON }, LOW_PW, lowToken),
      await post('/api/services/windows/api/restart', { reason: REASON }, LOW_PW, lowToken),
      await post('/api/services/tasks/nightly-backup/stop', { reason: REASON }, LOW_PW, lowToken),
    ]) expect(r.statusCode).toBe(403);
  });

  it('lists the API process, the database, the 6 jobs and the start-up checks', async () => {
    const r = await get('/api/services');
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b.api.pid).toBe(process.pid);
    expect(b.database.connected).toBe(true);
    expect(b.database.version).toMatch(/^\d+/);
    // 2026-12-11: + history_reference_check (DB-12, security audit LOW decisions).
    // 2026-12-22: + audit_chain_check (WAPT-46, DECISIONS #106).
    expect(b.jobs.map((j: { id: string }) => j.id)).toEqual(['session_sweep', 'password_expiry_check', 'pm_overdue_check', 'log_retention', 'photo_orphan_sweep', 'history_reference_check', 'audit_chain_check']);
    // 2026-12-12: + config_secret_scramble (DB-10, the stored passwords scrambled at start).
    // 2026-12-15: + typed_text_restore (DECISIONS #83, the one-time restore of text saved escaped).
    expect(b.startupSteps.map((s: { id: string }) => s.id)).toEqual(['notification_retry_recovery', 'stage_approval_orphans', 'removed_guest_audit_purge', 'config_secret_scramble', 'typed_text_restore']);
    // nothing registered in this test app: shown, not offered
    expect(b.jobs[0]).toMatchObject({ available: false, stopped: null, nextRunAt: null });
  });

  it('a bad reason is refused before the password is asked (no signature row)', async () => {
    for (const body of [{}, { reason: '' }, { reason: 'abc' }]) {
      const r = await post(`/api/services/jobs/${JOB}/stop`, body, SA_PW);
      expect(r.statusCode).toBe(400);
      expect(r.json().error).toBe('REMARKS_REQUIRED');
    }
    expect(await sigRows()).toHaveLength(0);
    expect(await stoppedMap()).toEqual({});
  });

  it('Stop asks the Super Admin\'s password, every time', async () => {
    const r = await post(`/api/services/jobs/${JOB}/stop`, { reason: REASON });
    expect(r.statusCode).toBe(401);
    expect(r.json().error).toBe('REAUTH_REQUIRED');
    const wrong = await post(`/api/services/jobs/${JOB}/stop`, { reason: REASON }, 'Wrong@Pass9');
    expect(wrong.statusCode).toBe(401);
    expect(await stoppedMap()).toEqual({});
    expect(await rowsBy('SCHEDULED_JOB_STOPPED')).toHaveLength(0);
  });

  it('Stop: switch + audit row in one transaction, signed; then schedule and start-up skip it, Run now still runs it', async () => {
    const r = await post(`/api/services/jobs/${JOB}/stop`, { reason: REASON }, SA_PW);
    expect(r.statusCode).toBe(200);
    const map = await stoppedMap();
    expect(map[JOB]).toMatchObject({ by: SA, reason: REASON });
    const [row, ...more] = await rowsBy('SCHEDULED_JOB_STOPPED');
    expect(more).toHaveLength(0);
    expect(row).toMatchObject({ targetType: 'background-job', targetId: JOB, reason: REASON });
    expect(row.signatureAuditId).toBeTruthy();
    const sig = await prisma.auditTrail.findUnique({ where: { id: row.signatureAuditId! } });
    expect(sig?.action).toBe('REAUTH_SUCCESS');

    // Pressed again: refused before the password (nothing to stop).
    const again = await post(`/api/services/jobs/${JOB}/stop`, { reason: REASON });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe('JOB_ALREADY_STOPPED');

    const fn = vi.fn(async () => 'ran');
    registerJob(JOB, fn);
    expect(await runJob(JOB, 'schedule')).toBe('skipped-stopped');
    expect(await runJob(JOB, 'start-up')).toBe('skipped-stopped');
    expect(fn).not.toHaveBeenCalled();
    const st = (await backgroundJobStatuses()).jobs.find((j) => j.id === JOB)!;
    expect(st).toMatchObject({ lastResult: 'SKIPPED_STOPPED', stopped: { by: SA } });

    // Run now: a stopped job still runs once.
    const run = await post(`/api/services/jobs/${JOB}/run`, { reason: REASON }, SA_PW);
    expect(run.statusCode).toBe(202);
    await vi.waitFor(() => expect(fn).toHaveBeenCalledTimes(1));
    await vi.waitFor(async () => expect((await backgroundJobStatuses()).jobs.find((j) => j.id === JOB)!.lastResult).toBe('OK'));
    expect(await rowsBy('SCHEDULED_JOB_RUN_REQUESTED')).toHaveLength(1);
  });

  it('Start: switch removed + audit row; the schedule runs it again', async () => {
    const r = await post(`/api/services/jobs/${JOB}/start`, { reason: REASON }, SA_PW);
    expect(r.statusCode).toBe(200);
    expect(await stoppedMap()).toEqual({});
    expect(await rowsBy('SCHEDULED_JOB_STARTED')).toHaveLength(1);
    const again = await post(`/api/services/jobs/${JOB}/start`, { reason: REASON });
    expect(again.json().error).toBe('JOB_NOT_STOPPED');

    const fn = vi.fn(async () => {});
    registerJob(JOB, fn);
    expect(await runJob(JOB, 'schedule')).toBe('done');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('a failing job shows only a safe message, never the raw error text', async () => {
    registerJob(JOB, async () => { throw new Error('connect ECONNREFUSED C:\\secret\\path'); });
    await runJob(JOB, 'schedule');
    let st = (await backgroundJobStatuses()).jobs.find((j) => j.id === JOB)!;
    expect(st.lastResult).toBe('FAILED');
    expect(st.lastError).not.toContain('secret');
    registerJob(JOB, async () => { throw new AppError(409, 'X', 'A readable refusal'); });
    await runJob(JOB, 'schedule');
    st = (await backgroundJobStatuses()).jobs.find((j) => j.id === JOB)!;
    expect(st.lastError).toBe('A readable refusal');
  });

  it('one run at a time: a tick that finds the job running is skipped', async () => {
    let release!: () => void;
    const fn = vi.fn(() => new Promise<void>((res) => { release = res; }));
    registerJob(JOB, fn);
    const first = runJob(JOB, 'schedule');
    await vi.waitFor(() => expect(fn).toHaveBeenCalledTimes(1));
    expect(await runJob(JOB, 'schedule')).toBe('already-running');
    const busy = await post(`/api/services/jobs/${JOB}/run`, { reason: REASON }, SA_PW);
    expect(busy.statusCode).toBe(409);
    expect(busy.json().error).toBe('JOB_ALREADY_RUNNING');
    release();
    expect(await first).toBe('done');
  });

  it('Run now on a job this server does not run is refused before the password', async () => {
    resetBackgroundJobsForTests();
    registerJob('log_retention', async () => {}, 'File logging is off on this server');
    const r = await post('/api/services/jobs/log_retention/run', { reason: REASON });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe('JOB_UNAVAILABLE');
  });

  it('Restart: not offered where FMS is not installed as a service (before the password)', async () => {
    const r = await post('/api/services/windows/api/restart', { reason: REASON });
    expect(r.statusCode).toBe(409);
    expect(r.json().error).toBe('SERVICE_CONTROL_UNAVAILABLE');
    const w = await get('/api/services/windows');
    expect(w.statusCode).toBe(200);
    expect(w.json().services.map((s: { key: string; installed: boolean; restartAvailable: boolean }) => [s.key, s.installed, s.restartAvailable]))
      .toEqual([['api', false, false], ['database', false, false]]);
  });

  it('Restart on an installed server: audit row, then the restart task (refused = no row)', async () => {
    win.state = installedState();
    const before = (await rowsBy('SERVICE_RESTART_REQUESTED')).length;
    win.runScheduledTask.mockImplementationOnce(async () => { throw new AppError(502, 'WINDOWS_COMMAND_FAILED', 'Windows refused to start "DigiLog Restart Database": Access is denied.'); });
    const refused = await post('/api/services/windows/database/restart', { reason: REASON }, SA_PW);
    expect(refused.statusCode).toBe(502);
    expect(await rowsBy('SERVICE_RESTART_REQUESTED')).toHaveLength(before);

    const ok = await post('/api/services/windows/database/restart', { reason: REASON }, SA_PW);
    expect(ok.statusCode).toBe(202);
    expect(win.runScheduledTask).toHaveBeenLastCalledWith('DigiLog Restart Database');
    const rows = await rowsBy('SERVICE_RESTART_REQUESTED');
    expect(rows).toHaveLength(before + 1);
    expect(rows[rows.length - 1]).toMatchObject({ targetType: 'service', targetId: 'database', reason: REASON });
    expect(rows[rows.length - 1].signatureAuditId).toBeTruthy();
  });

  it('Windows task: Stop disables it, Start enables it, Run now needs it started', async () => {
    win.state = installedState();
    const stop = await post('/api/services/tasks/nightly-backup/stop', { reason: REASON }, SA_PW);
    expect(stop.statusCode).toBe(200);
    expect(win.setScheduledTaskEnabled).toHaveBeenLastCalledWith('DigiLog Nightly Backup', false);

    win.state = installedState({ taskState: 'Disabled' });
    const run = await post('/api/services/tasks/nightly-backup/run', { reason: REASON });
    expect(run.statusCode).toBe(409);
    expect(run.json().error).toBe('JOB_STOPPED');
    const start = await post('/api/services/tasks/nightly-backup/start', { reason: REASON }, SA_PW);
    expect(start.statusCode).toBe(200);
    expect(win.setScheduledTaskEnabled).toHaveBeenLastCalledWith('DigiLog Nightly Backup', true);

    win.state = installedState();
    const runOk = await post('/api/services/tasks/certificate-check/run', { reason: REASON }, SA_PW);
    expect(runOk.statusCode).toBe(202);
    expect(win.runScheduledTask).toHaveBeenLastCalledWith('DigiLog Certificate Check');
    const rows = await prisma.auditTrail.findMany({ where: { userId: SA, targetType: 'scheduled-task', timestamp: { gte: since } }, orderBy: { chainPosition: 'asc' } });
    expect(rows.map((r) => [r.action, r.targetId])).toEqual([
      ['SCHEDULED_JOB_STOPPED', 'nightly-backup'], ['SCHEDULED_JOB_STARTED', 'nightly-backup'], ['SCHEDULED_JOB_RUN_REQUESTED', 'certificate-check'],
    ]);
  });

  it('an unknown job / task / service is refused by the schema', async () => {
    for (const url of ['/api/services/jobs/rm_rf/stop', '/api/services/tasks/other/run', '/api/services/windows/Spooler/restart']) {
      const r = await post(url, { reason: REASON }, SA_PW);
      expect(r.statusCode, url).toBe(400);
    }
  });
});
