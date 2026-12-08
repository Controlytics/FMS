/**
 * Services page API (2026-12-04, operator: "Services ... show the services status
 * running or not and add start or stop option"). SUPER_ADMIN only, page and API.
 *
 *   GET  /api/services                      the API process, the database, the 5 background
 *                                           jobs and the start-up checks (fast: no Windows call)
 *   GET  /api/services/windows              the two Windows services + the FMS scheduled tasks
 *                                           (one PowerShell call, a few seconds)
 *   POST /api/services/windows/:key/restart RESTART_SERVICE  api | database (Restart only:
 *                                           a Stop would switch off the page it was pressed on)
 *   POST /api/services/jobs/:id/{stop,start,run}   STOP_/START_/RUN_SCHEDULED_JOB
 *   POST /api/services/tasks/:key/{stop,start,run} the same three rows, for a Windows task
 *
 * Every POST: reason (min 5) + the password of the signed-in Super Admin, ALWAYS
 * (enforceReauthAlways; validated BEFORE the signature, D03-09), and its audit row
 * in the same transaction as the change. A Windows change runs inside that
 * transaction after the audit row, so a refused command leaves no row; a restart
 * is triggered there too (the restart task waits 3 s before it stops anything,
 * so the row commits first).
 */
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { prisma } from '../../lib/prisma.js';
import { auditLog } from '../../lib/audit.js';
import { AppError } from '../../lib/errors.js';
import { enforceReauthAlways } from '../../lib/reauth-check.js';
import { requireRemark, remarkSchemaProp } from '../../lib/remarks.js';
import { getLogger } from '../../lib/logger.js';
import {
  BACKGROUND_JOB_DEFS, backgroundJobStatuses, readStoppedJobs, writeStoppedJobs, runJob, isJobRunning,
  type BackgroundJobId, type StoppedJobs,
} from '../../lib/background-jobs.js';
import {
  FMS_SERVICES, FMS_TASKS, FMS_RESTART_TASKS, taskDescription, queryWindowsCached, forgetWindowsState,
  runScheduledTask, setScheduledTaskEnabled, serviceState, taskState, type FmsServiceKey, type FmsTaskKey,
} from './windows-control.js';

const log = getLogger('services', 'services');
const JOB_IDS = BACKGROUND_JOB_DEFS.map((d) => d.id);
const TASK_KEYS = Object.keys(FMS_TASKS) as FmsTaskKey[];
const SERVICE_KEYS = Object.keys(FMS_SERVICES) as FmsServiceKey[];
/** Jobs whose "Run now" is between its signature and the start of the run. */
const manualRunClaims = new Set<string>();

// No `required`: a missing reason gets the same 400 REMARKS_REQUIRED (and the
// same message) as a short one, from requireRemark — one rule.
const reasonBody = {
  type: 'object',
  properties: { reason: remarkSchemaProp('Why (min 5 characters). Goes into the audit row.'), _currentPassword: { type: 'string' } },
} as const;

function actorFields(req: FastifyRequest) {
  return {
    userId: req.user.username,
    userName: req.user.username,
    userRole: req.user.role,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
    sessionId: req.user.sessionId,
  };
}

function readReason(req: FastifyRequest): string {
  return requireRemark((req.body as { reason?: unknown })?.reason, { kind: 'changeReason', label: 'A reason' });
}

async function databaseInfo(): Promise<{ connected: boolean; version: string | null; startedAt: string | null }> {
  try {
    const rows = await prisma.$queryRaw<{ v: string; t: Date }[]>`SELECT current_setting('server_version') AS v, pg_postmaster_start_time() AS t`;
    return { connected: true, version: rows[0]?.v ?? null, startedAt: rows[0]?.t ? new Date(rows[0].t).toISOString() : null };
  } catch (e) {
    log.warn({ err: e }, 'Services page: database not answering');
    return { connected: false, version: null, startedAt: null };
  }
}

const servicesRoutes: FastifyPluginAsync = async (app) => {
  const SA = { preHandler: [app.requireRole('SUPER_ADMIN')] };

  app.get('/', {
    ...SA,
    schema: { tags: ['Services'], summary: 'The API process, the database, the background jobs and the start-up checks (SUPER_ADMIN)' },
  }, async () => {
    const [database, jobs] = await Promise.all([databaseInfo(), backgroundJobStatuses().catch(() => null)]);
    if (!jobs) throw new AppError(503, 'DATABASE_UNAVAILABLE', 'The database is not answering, so the background jobs cannot be read.');
    return {
      checkedAt: new Date().toISOString(),
      api: {
        pid: process.pid,
        startedAt: new Date(Date.now() - process.uptime() * 1000).toISOString(),
        nodeVersion: process.version,
      },
      database,
      jobs: jobs.jobs,
      startupSteps: jobs.startupSteps,
    };
  });

  app.get('/windows', {
    ...SA,
    schema: { tags: ['Services'], summary: 'The FMS Windows services and scheduled tasks (SUPER_ADMIN; takes a few seconds)' },
  }, async () => {
    const w = await queryWindowsCached();
    return {
      checkedAt: new Date().toISOString(),
      platformSupported: w.platformSupported,
      error: w.error,
      services: SERVICE_KEYS.map((key) => ({
        key,
        name: FMS_SERVICES[key].name,
        label: FMS_SERVICES[key].label,
        ...serviceState(w, FMS_SERVICES[key].name),
        restartAvailable: taskState(w, FMS_RESTART_TASKS[key]).installed,
      })),
      tasks: TASK_KEYS.map((key) => ({
        key,
        name: FMS_TASKS[key].name,
        label: FMS_TASKS[key].label,
        description: taskDescription(key),
        stopWarning: FMS_TASKS[key].stopWarning,
        ...taskState(w, FMS_TASKS[key].name),
      })),
    };
  });

  // ── Restart the API or the database ─────────────────────────────────────
  app.post('/windows/:key/restart', {
    ...SA,
    schema: {
      tags: ['Services'],
      summary: 'Restart the FMS API or the FMS Database (always signed)',
      params: { type: 'object', required: ['key'], properties: { key: { type: 'string', enum: SERVICE_KEYS } } },
      body: reasonBody,
    },
  }, async (req, reply) => {
    const key = (req.params as { key: FmsServiceKey }).key;
    const reason = readReason(req);
    forgetWindowsState();
    const w = await queryWindowsCached();
    const svc = serviceState(w, FMS_SERVICES[key].name);
    if (!svc.installed || !taskState(w, FMS_RESTART_TASKS[key]).installed) {
      throw new AppError(409, 'SERVICE_CONTROL_UNAVAILABLE',
        `${FMS_SERVICES[key].label} is not installed as a Windows service on this computer, or its restart task is missing. Restart is available on an installed FMS server only.`);
    }
    const { ok } = await enforceReauthAlways('RESTART_SERVICE', req, reply);
    if (!ok) return;
    await prisma.$transaction(async (tx) => {
      await auditLog({
        ...actorFields(req),
        action: 'SERVICE_RESTART_REQUESTED',
        targetType: 'service',
        targetId: key,
        beforeValue: { name: FMS_SERVICES[key].label, service: FMS_SERVICES[key].name, state: svc.state },
        afterValue: { name: FMS_SERVICES[key].label, service: FMS_SERVICES[key].name, restartTask: FMS_RESTART_TASKS[key] },
        reason,
        signatureMeaning: `Restart ${FMS_SERVICES[key].label}`,
      }, tx);
      // Inside the transaction: a refused trigger rolls the row back. The task
      // waits 3 s before it stops anything, so this commit lands first.
      await runScheduledTask(FMS_RESTART_TASKS[key]);
    });
    forgetWindowsState();
    log.warn({ service: FMS_SERVICES[key].name, by: req.user.username }, `Restart of ${FMS_SERVICES[key].name} requested from the Services page`);
    return reply.code(202).send({ restarting: key, message: `${FMS_SERVICES[key].label} restarts in a few seconds. The page reconnects by itself.` });
  });

  // ── Background jobs (inside the API) ────────────────────────────────────
  const jobParams = { type: 'object', required: ['id'], properties: { id: { type: 'string', enum: JOB_IDS } } } as const;
  const jobDef = (id: BackgroundJobId) => BACKGROUND_JOB_DEFS.find((d) => d.id === id)!;

  for (const op of ['stop', 'start'] as const) {
    app.post(`/jobs/:id/${op}`, {
      ...SA,
      schema: { tags: ['Services'], summary: `${op === 'stop' ? 'Stop' : 'Start'} a background job (always signed)`, params: jobParams, body: reasonBody },
    }, async (req, reply) => {
      const id = (req.params as { id: BackgroundJobId }).id;
      const reason = readReason(req);
      const current = await readStoppedJobs();
      if (op === 'stop' && current[id]) throw new AppError(409, 'JOB_ALREADY_STOPPED', `${jobDef(id).label} is already stopped.`);
      if (op === 'start' && !current[id]) throw new AppError(409, 'JOB_NOT_STOPPED', `${jobDef(id).label} is not stopped.`);
      // The action names stay inline: the always-reauth guard test reads them here.
      const { ok } = await enforceReauthAlways(op === 'stop' ? 'STOP_SCHEDULED_JOB' : 'START_SCHEDULED_JOB', req, reply);
      if (!ok) return;
      await prisma.$transaction(async (tx) => {
        // Re-read inside the transaction: the switch and its row agree even if two
        // Super Admins press at once (the second one finds nothing to change).
        const now = await readStoppedJobs(tx);
        if (op === 'stop' && now[id]) throw new AppError(409, 'JOB_ALREADY_STOPPED', `${jobDef(id).label} is already stopped.`);
        if (op === 'start' && !now[id]) throw new AppError(409, 'JOB_NOT_STOPPED', `${jobDef(id).label} is not stopped.`);
        const next: StoppedJobs = { ...now };
        if (op === 'stop') next[id] = { at: new Date().toISOString(), by: req.user.username, reason };
        else delete next[id];
        await writeStoppedJobs(tx, next, req.user.username);
        await auditLog({
          ...actorFields(req),
          action: op === 'stop' ? 'SCHEDULED_JOB_STOPPED' : 'SCHEDULED_JOB_STARTED',
          targetType: 'background-job',
          targetId: id,
          beforeValue: { name: jobDef(id).label, stopped: !!now[id] },
          afterValue: { name: jobDef(id).label, stopped: op === 'stop' },
          reason,
          signatureMeaning: `${op === 'stop' ? 'Stop' : 'Start'} background job "${jobDef(id).label}"`,
        }, tx);
      });
      log.warn({ job: id, by: req.user.username }, `${id} ${op === 'stop' ? 'STOPPED' : 'started again'} from the Services page`);
      return { id, stopped: op === 'stop' };
    });
  }

  app.post('/jobs/:id/run', {
    ...SA,
    schema: { tags: ['Services'], summary: 'Run a background job now (always signed; runs once even when stopped)', params: jobParams, body: reasonBody },
  }, async (req, reply) => {
    const id = (req.params as { id: BackgroundJobId }).id;
    const reason = readReason(req);
    const status = (await backgroundJobStatuses()).jobs.find((j) => j.id === id)!;
    if (!status.available) throw new AppError(409, 'JOB_UNAVAILABLE', `${jobDef(id).label} cannot run on this server: ${status.unavailableReason}.`);
    if (status.running) throw new AppError(409, 'JOB_ALREADY_RUNNING', `${jobDef(id).label} is running now. Wait for it to finish.`);
    const { ok } = await enforceReauthAlways('RUN_SCHEDULED_JOB', req, reply);
    if (!ok) return;
    // Claimed from here to the start of the run, so two presses at once cannot
    // both write "run now" for a single run (the check-and-add is one JS tick).
    if (manualRunClaims.has(id) || isJobRunning(id)) {
      throw new AppError(409, 'JOB_ALREADY_RUNNING', `${jobDef(id).label} is running now. Wait for it to finish.`);
    }
    manualRunClaims.add(id);
    try {
      await prisma.$transaction(async (tx) => {
        await auditLog({
          ...actorFields(req),
          action: 'SCHEDULED_JOB_RUN_REQUESTED',
          targetType: 'background-job',
          targetId: id,
          afterValue: { name: jobDef(id).label, stopped: !!status.stopped },
          reason,
          signatureMeaning: `Run background job "${jobDef(id).label}" now`,
        }, tx);
      });
      // Not awaited: a long run must not hold the request. runJob marks the job
      // running before it returns its promise, and never throws (a failure is in
      // its state + the services log).
      void runJob(id, 'manual');
    } finally {
      manualRunClaims.delete(id);
    }
    return reply.code(202).send({ id, started: true });
  });

  // ── Windows scheduled tasks ─────────────────────────────────────────────
  const taskParams = { type: 'object', required: ['key'], properties: { key: { type: 'string', enum: TASK_KEYS } } } as const;
  const opText = { stop: 'Stop', start: 'Start', run: 'Run now' } as const;
  for (const op of ['stop', 'start', 'run'] as const) {
    app.post(`/tasks/:key/${op}`, {
      ...SA,
      schema: { tags: ['Services'], summary: `${opText[op]}: a Windows scheduled task of FMS (always signed)`, params: taskParams, body: reasonBody },
    }, async (req, reply) => {
      const key = (req.params as { key: FmsTaskKey }).key;
      const task = FMS_TASKS[key];
      const reason = readReason(req);
      forgetWindowsState();
      const w = await queryWindowsCached();
      const st = taskState(w, task.name);
      if (!st.installed) {
        throw new AppError(409, 'SERVICE_CONTROL_UNAVAILABLE', `The scheduled task "${task.name}" is not on this computer. It is created by FMS Setup on an installed server.`);
      }
      const disabled = st.state === 'Disabled';
      if (op === 'stop' && disabled) throw new AppError(409, 'JOB_ALREADY_STOPPED', `${task.label} is already stopped.`);
      if (op === 'start' && !disabled) throw new AppError(409, 'JOB_NOT_STOPPED', `${task.label} is not stopped.`);
      if (op === 'run' && disabled) throw new AppError(409, 'JOB_STOPPED', `${task.label} is stopped. Start it first, then run it.`);
      if (op === 'run' && st.state === 'Running') throw new AppError(409, 'JOB_ALREADY_RUNNING', `${task.label} is running now. Wait for it to finish.`);
      const { ok } = await enforceReauthAlways(op === 'stop' ? 'STOP_SCHEDULED_JOB' : op === 'start' ? 'START_SCHEDULED_JOB' : 'RUN_SCHEDULED_JOB', req, reply);
      if (!ok) return;
      await prisma.$transaction(async (tx) => {
        await auditLog({
          ...actorFields(req),
          action: op === 'stop' ? 'SCHEDULED_JOB_STOPPED' : op === 'start' ? 'SCHEDULED_JOB_STARTED' : 'SCHEDULED_JOB_RUN_REQUESTED',
          targetType: 'scheduled-task',
          targetId: key,
          beforeValue: { name: task.label, task: task.name, state: st.state },
          afterValue: { name: task.label, task: task.name, ...(op === 'run' ? {} : { stopped: op === 'stop' }) },
          reason,
          signatureMeaning: `${opText[op]}: Windows scheduled task "${task.label}"`,
        }, tx);
        // After the row, inside the transaction: refused by Windows = no row.
        if (op === 'run') await runScheduledTask(task.name);
        else await setScheduledTaskEnabled(task.name, op === 'start');
      });
      forgetWindowsState();
      log.warn({ task: task.name, op, by: req.user.username }, `${task.name}: ${opText[op]} from the Services page`);
      return op === 'run' ? reply.code(202).send({ key, started: true }) : { key, stopped: op === 'stop' };
    });
  }
};

export default servicesRoutes;
