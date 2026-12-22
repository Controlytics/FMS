/**
 * The API's background jobs (in-process node-cron) and its start-up checks,
 * with what the Services page shows about each: running now, last run, result,
 * next run, stopped (2026-12-04, operator: "show the services status running or
 * not and add start or stop option").
 *
 * Before this file the jobs were wired inline in app.ts (`runSweep`), and nothing
 * outside the log files knew whether one had run or failed.
 *
 * Rules:
 *  - A job never overlaps itself (the old `runSweep` in-flight guard, kept).
 *  - STOPPED is stored in system_config `background-jobs` and read at every
 *    scheduled or start-up run, never cached: a restart keeps a stopped job
 *    stopped, and a database restore that brings the row back is obeyed at once.
 *    A Super Admin's "Run now" runs a stopped job once, on purpose.
 *  - Run results live in memory (they reset when the API restarts). The services
 *    log (logs/app/services) keeps every run, as before.
 *  - A failure's text reaches the page only when it is an AppError; anything
 *    else (Prisma text embeds the source path) is named by its code only.
 */
import cron, { type ScheduledTask } from 'node-cron';
import { prisma } from './prisma.js';
import { getLogger } from './logger.js';
import { AppError } from './errors.js';
import type { AuditTx } from './audit.js';

export type BackgroundJobId =
  | 'session_sweep'
  | 'password_expiry_check'
  | 'pm_overdue_check'
  | 'log_retention'
  | 'photo_orphan_sweep'
  | 'history_reference_check'
  | 'audit_chain_check';

export type StartupStepId = 'notification_retry_recovery' | 'stage_approval_orphans' | 'removed_guest_audit_purge' | 'config_secret_scramble' | 'typed_text_restore';

export interface BackgroundJobDef {
  id: BackgroundJobId;
  label: string;
  description: string;
  /** node-cron expression, server LOCAL time. */
  schedule: string;
  scheduleText: string;
  /** Also runs once each time the API starts (a PC that is off at night). */
  alsoAtStart: boolean;
  /** What stops happening while the job is stopped (shown before a Stop). */
  stopWarning: string;
}

export const BACKGROUND_JOB_DEFS: readonly BackgroundJobDef[] = [
  {
    id: 'session_sweep',
    label: 'Session clean-up (auto logout)',
    description: 'Ends sessions that are idle longer than the Password Policy allows, or have expired, and records each logout.',
    schedule: '*/5 * * * *',
    scheduleText: 'Every 5 minutes',
    alsoAtStart: false,
    stopWarning: 'While stopped, the server does not end idle sessions. Only the browser\'s own idle timer signs users out; a session left open on a tablet or another browser stays valid until it expires.',
  },
  {
    id: 'password_expiry_check',
    label: 'Password expiry check',
    description: 'Warns users whose password is about to expire and tells them when it has expired.',
    schedule: '0 0 * * *',
    scheduleText: 'Daily at 00:00, and when the API starts',
    alsoAtStart: true,
    stopWarning: 'While stopped, nobody is warned that their password is about to expire. Expired passwords are still refused at sign-in.',
  },
  {
    id: 'pm_overdue_check',
    label: 'PM overdue check',
    description: 'Opens a deviation for each PM visit whose window closed without the cleaning done, and notifies the overdue roles.',
    schedule: '0 3 * * *',
    scheduleText: 'Daily at 03:00, and when the API starts',
    alsoAtStart: true,
    stopWarning: 'While stopped, no deviation is opened for an overdue PM visit and nobody is notified. Visits that close in the meantime are picked up when the job is started again.',
  },
  {
    id: 'log_retention',
    label: 'Log clean-up',
    description: 'Deletes operational log files older than the retention period (7 days by default). Never touches the audit trail.',
    schedule: '5 0 * * *',
    scheduleText: 'Daily at 00:05, and when the API starts',
    alsoAtStart: true,
    stopWarning: 'While stopped, old log files are not deleted and the log folder keeps growing.',
  },
  {
    id: 'photo_orphan_sweep',
    label: 'Photo clean-up',
    description: 'Deletes uploaded profile photos that no user record refers to (older than 24 hours), and large backup uploads that were not restored (older than 24 hours).',
    schedule: '10 0 * * *',
    scheduleText: 'Daily at 00:10',
    alsoAtStart: false,
    stopWarning: 'While stopped, unused photo files are not deleted.',
  },
  {
    // DB-12 (security audit 2026-12-10, operator 2026-12-11): lib/history-reference-check.ts.
    id: 'history_reference_check',
    label: 'History link check',
    description: 'Looks for cleaning, PM, FCR and replacement records that point to a filter, AHU, cleaning cycle or PM visit that no longer exists, and warns the Super Admin. Changes nothing.',
    schedule: '15 0 * * *',
    scheduleText: 'Daily at 00:15, and when the API starts',
    alsoAtStart: true,
    stopWarning: 'While stopped, history that points to a missing record is not looked for. After the API restarts, the dashboard shows no warning until the job runs again.',
  },
  {
    // WAPT-46 (WAPT review 2026-12-15, operator 2026-12-22 "A", DECISIONS #106): lib/nightly-chain-check.ts.
    id: 'audit_chain_check',
    label: 'Audit trail check',
    description: 'Checks the whole audit trail the way Verify Chain does (each record\'s seal, its link to the record before it, and the signature it points to) and warns the Super Admin on the dashboard, with a notification, when the trail is not intact. Changes no record.',
    schedule: '30 2 * * *',
    scheduleText: 'Daily at 02:30, and when the API starts if the last check is more than a day old or the audit trail changed since',
    alsoAtStart: true,
    stopWarning: 'While stopped, nobody is told when a record in the audit trail is changed or removed outside the application. The dashboard keeps showing the last result.',
  },
];

export const STARTUP_STEP_DEFS: readonly { id: StartupStepId; label: string; description: string }[] = [
  {
    id: 'notification_retry_recovery',
    label: 'Unfinished e-mail / SMS retries',
    description: 'Closes as FAILED the notification retries a stopped API left unfinished. They are never re-sent automatically.',
  },
  {
    id: 'stage_approval_orphans',
    label: 'Stage approvals of ended cycles',
    description: 'Closes pending stage approvals whose cleaning cycle has already ended.',
  },
  {
    id: 'removed_guest_audit_purge',
    label: 'Removed guest-request records',
    description: 'One-time clean-up left by the removal of the guest filter cleaning request. Does nothing once done.',
  },
  {
    id: 'config_secret_scramble',
    label: 'Scramble stored passwords',
    description: 'Scrambles the e-mail, SMS and directory passwords still stored as typed (an older install or a restored older backup). Does nothing when there are none.',
  },
  {
    id: 'typed_text_restore',
    label: 'Restore text saved escaped',
    description: 'One-time correction left by the upgrade of 2026-12-15: user names, departments, equipment groups and pending account requests saved with &amp; / &lt; / &gt; get the characters typed back (& < >), with one audit record. Does nothing once done.',
  },
];

export const BACKGROUND_JOBS_CONFIG_KEY = 'background-jobs';

export type RunTrigger = 'schedule' | 'start-up' | 'manual';
export type RunResult = 'OK' | 'FAILED' | 'SKIPPED_STOPPED';

export interface RunState {
  running: boolean;
  lastStartedAt: string | null;
  lastFinishedAt: string | null;
  lastResult: RunResult | null;
  lastError: string | null;
  lastDurationMs: number | null;
  lastTrigger: RunTrigger | null;
}

export interface StoppedInfo { at: string; by: string; reason: string }
export type StoppedJobs = Partial<Record<BackgroundJobId, StoppedInfo>>;

const log = getLogger('cron', 'services');
const fns = new Map<string, () => Promise<unknown>>();
const unavailable = new Map<string, string>();
const tasks = new Map<string, ScheduledTask>();
const states = new Map<string, RunState>();

function emptyState(): RunState {
  return { running: false, lastStartedAt: null, lastFinishedAt: null, lastResult: null, lastError: null, lastDurationMs: null, lastTrigger: null };
}
function stateOf(id: string): RunState {
  let s = states.get(id);
  if (!s) { s = emptyState(); states.set(id, s); }
  return s;
}

/** True while a run of this job / step is in progress. */
export function isJobRunning(id: string): boolean {
  return states.get(id)?.running === true;
}

export function isBackgroundJobId(id: string): id is BackgroundJobId {
  return BACKGROUND_JOB_DEFS.some((d) => d.id === id);
}

/** What the page may show of a failure (see the file header). */
export function describeFailure(e: unknown): string {
  if (e instanceof AppError) return e.message.slice(0, 300);
  const code = (e as { code?: unknown })?.code;
  if (typeof code === 'string' && code) return `Failed (code ${code}). The services log has the details.`;
  return 'Failed. The services log (logs\\app\\services) has the details.';
}

/** The stored STOPPED map. A missing or malformed row = nothing stopped. */
export async function readStoppedJobs(db: AuditTx | typeof prisma = prisma): Promise<StoppedJobs> {
  const row = await db.systemConfig.findUnique({ where: { configKey: BACKGROUND_JOBS_CONFIG_KEY } });
  const v = row?.configValue as { stopped?: unknown } | null | undefined;
  const stopped = v && typeof v === 'object' && v.stopped && typeof v.stopped === 'object' ? (v.stopped as Record<string, unknown>) : {};
  const out: StoppedJobs = {};
  for (const [id, info] of Object.entries(stopped)) {
    if (!isBackgroundJobId(id) || !info || typeof info !== 'object') continue;
    const i = info as Record<string, unknown>;
    out[id] = { at: String(i.at ?? ''), by: String(i.by ?? ''), reason: String(i.reason ?? '') };
  }
  return out;
}

/** Writes the STOPPED map in the caller's transaction (its audit row joins it). */
export async function writeStoppedJobs(tx: AuditTx, stopped: StoppedJobs, updatedBy: string): Promise<void> {
  await tx.systemConfig.upsert({
    where: { configKey: BACKGROUND_JOBS_CONFIG_KEY },
    create: { configKey: BACKGROUND_JOBS_CONFIG_KEY, configValue: { stopped } as object, configType: 'system', requiresReauth: true, updatedBy },
    update: { configValue: { stopped } as object, updatedBy, updatedAt: new Date() },
  });
}

/**
 * Runs one job or start-up step, never two at once. A scheduled or start-up run
 * of a STOPPED job is skipped. Resolves when the run has finished; never throws.
 */
export async function runJob(id: string, trigger: RunTrigger): Promise<'done' | 'already-running' | 'skipped-stopped' | 'unknown'> {
  const fn = fns.get(id);
  if (!fn) return 'unknown';
  const s = stateOf(id);
  if (s.running) {
    log.warn({ job: id }, `${id} still running — skipping this tick`);
    return 'already-running';
  }
  if (trigger !== 'manual' && isBackgroundJobId(id)) {
    let stopped: StoppedJobs = {};
    try { stopped = await readStoppedJobs(); } catch (e) {
      // Cannot read the switch: run (fail open). The job needs the same database
      // and fails visibly if it is down; skipping would hide that.
      log.warn({ job: id, err: e }, `${id}: could not read whether it is stopped — running it`);
    }
    if (stopped[id]) {
      log.info({ job: id, stoppedBy: stopped[id]!.by }, `${id} is stopped — not run (${trigger})`);
      s.lastResult = 'SKIPPED_STOPPED';
      s.lastTrigger = trigger;
      s.lastStartedAt = new Date().toISOString();
      s.lastFinishedAt = s.lastStartedAt;
      s.lastDurationMs = 0;
      s.lastError = null;
      return 'skipped-stopped';
    }
  }
  s.running = true;
  const startedAt = Date.now();
  s.lastStartedAt = new Date(startedAt).toISOString();
  s.lastTrigger = trigger;
  log.info({ job: id, trigger }, `${id} started`);
  try {
    const r = await fn();
    s.lastResult = 'OK';
    s.lastError = null;
    log.info({ job: id, trigger, durationMs: Date.now() - startedAt, result: r }, `${id} completed`);
  } catch (e) {
    s.lastResult = 'FAILED';
    s.lastError = describeFailure(e);
    log.error({ job: id, trigger, durationMs: Date.now() - startedAt, err: e }, `${id} FAILED`);
  } finally {
    s.running = false;
    s.lastFinishedAt = new Date().toISOString();
    s.lastDurationMs = Date.now() - startedAt;
  }
  return 'done';
}

/** Registers what a job / start-up step runs. `unavailableReason` = registered but never scheduled. */
export function registerJob(id: BackgroundJobId | StartupStepId, fn: () => Promise<unknown>, unavailableReason?: string): void {
  fns.set(id, fn);
  if (unavailableReason) unavailable.set(id, unavailableReason);
  else unavailable.delete(id);
  stateOf(id);
}

/** Schedules every registered, available job on its cron expression. */
export function scheduleBackgroundJobs(): void {
  for (const def of BACKGROUND_JOB_DEFS) {
    if (!fns.has(def.id) || unavailable.has(def.id) || tasks.has(def.id)) continue;
    tasks.set(def.id, cron.schedule(def.schedule, () => { void runJob(def.id, 'schedule'); }));
  }
}

/** Shutdown: stop every schedule. */
export async function stopBackgroundJobSchedules(onError: (e: unknown) => void): Promise<void> {
  for (const t of tasks.values()) {
    try { await t.stop(); } catch (e) { onError(e); }
  }
  tasks.clear();
}

export interface BackgroundJobStatus extends RunState {
  id: BackgroundJobId;
  label: string;
  description: string;
  scheduleText: string;
  stopWarning: string;
  /** False when the job is not scheduled on this server (e.g. log clean-up with file logging off). */
  available: boolean;
  unavailableReason: string | null;
  stopped: StoppedInfo | null;
  nextRunAt: string | null;
}

export interface StartupStepStatus extends RunState { id: StartupStepId; label: string; description: string }

export async function backgroundJobStatuses(): Promise<{ jobs: BackgroundJobStatus[]; startupSteps: StartupStepStatus[] }> {
  const stopped = await readStoppedJobs();
  const jobs = BACKGROUND_JOB_DEFS.map((def): BackgroundJobStatus => {
    const task = tasks.get(def.id);
    const reason = unavailable.get(def.id) ?? (fns.has(def.id) ? null : 'Not started on this server');
    const next = task && !stopped[def.id] ? task.getNextRun() : null;
    return {
      id: def.id, label: def.label, description: def.description, scheduleText: def.scheduleText, stopWarning: def.stopWarning,
      available: reason === null,
      unavailableReason: reason,
      stopped: stopped[def.id] ?? null,
      nextRunAt: next ? next.toISOString() : null,
      ...stateOf(def.id),
    };
  });
  const startupSteps = STARTUP_STEP_DEFS.map((def) => ({ ...def, ...stateOf(def.id) }));
  return { jobs, startupSteps };
}

/** Tests only: forget every registration, schedule and result. */
export function resetBackgroundJobsForTests(): void {
  for (const t of tasks.values()) { try { void t.stop(); } catch { /* test reset */ } }
  tasks.clear(); fns.clear(); unavailable.clear(); states.clear();
}
