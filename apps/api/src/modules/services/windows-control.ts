/**
 * Windows side of the Services page (2026-12-04): the two FMS Windows services
 * and the FMS scheduled tasks — their state, and the few actions the page may
 * take on them.
 *
 * Security (the API runs as LocalSystem on an installed server):
 *  - Every name is a CONSTANT below. A request picks one by its key, which the
 *    route schema restricts to these keys; no text from a request ever reaches a
 *    command line.
 *  - execFile, never a shell. PowerShell gets its script as -EncodedCommand.
 *  - The API never stops or restarts a service itself (it would kill the process
 *    doing it). A restart runs the on-demand task "DigiLog Restart API" /
 *    "DigiLog Restart Database" (scripts/register-service-tasks.ps1), which
 *    Windows runs outside this process and which waits 3 s before it starts.
 *
 * On a computer without these services / tasks (the dev PC) everything reads
 * "not installed" and every action answers 409 SERVICE_CONTROL_UNAVAILABLE.
 */
import { execFile } from 'node:child_process';
import { AppError } from '../../lib/errors.js';

export const FMS_SERVICES = {
  api: { name: 'DigiLogAPI', label: 'FMS API (web + tablet server)' },
  database: { name: 'DigiLogDB', label: 'FMS Database (PostgreSQL)' },
} as const;
export type FmsServiceKey = keyof typeof FMS_SERVICES;

export const FMS_TASKS = {
  'nightly-backup': {
    name: 'DigiLog Nightly Backup',
    label: 'Nightly database backup',
    // {folder} = BACKUP_DIR (taskDescription): C:\ProgramData\DigiLog\backups, 14 days (approved OQ TS-01 12.12,
    // DECISIONS #72; D:\FMS-backups and 7 days 2026-12-08..14).
    description: 'Backs the database up to {folder} every night and keeps the backups of the newest 14 days (the oldest day is deleted when the 15th is made). The result of the last run is in {folder}\\LAST-BACKUP-STATUS.txt. When a second backup folder is set (Configuration > Second Backup Copy), each backup is also copied there and checked.',
    stopWarning: 'While stopped, NO automatic backup is taken. Records added from now on cannot be restored if the server fails.',
  },
  'certificate-check': {
    name: 'DigiLog Certificate Check',
    label: 'Certificate check',
    description: 'At start-up and when a network connects: keeps the FMS\'s own HTTPS certificate covering the network the server is on. Does nothing with a company certificate.',
    stopWarning: 'While stopped, moving the server to another network range is not handled by itself: tablets may refuse the server until "Apply server addresses" is run by hand.',
  },
} as const;
export type FmsTaskKey = keyof typeof FMS_TASKS;

/**
 * The backups folder the nightly task writes to: BACKUP_DIR from digilog.env (the
 * API reads the same file), else the data root's backups folder.
 */
export function backupFolder(): string {
  return process.env.BACKUP_DIR?.trim() || 'C:\\ProgramData\\DigiLog\\backups';
}

/** A task's description as the Services page shows it, with the real folder in it. */
export function taskDescription(key: FmsTaskKey): string {
  return FMS_TASKS[key].description.split('{folder}').join(backupFolder());
}

/**
 * The on-demand task behind restoring a backup over 100 MB from the Backup page (2026-12-17, DECISIONS #91;
 * modules/backup/large-restore.ts). Registered by scripts/register-restart-tasks.ps1; not shown on the Services page.
 */
export const FMS_RESTORE_TASK = 'DigiLog Restore Database';

/** On-demand helper tasks that restart a service from outside the API process. */
export const FMS_RESTART_TASKS: Record<FmsServiceKey, string> = {
  api: 'DigiLog Restart API',
  database: 'DigiLog Restart Database',
};

export interface WindowsServiceState {
  installed: boolean;
  /** Win32_Service.State, e.g. Running, Stopped, Start Pending. */
  state: string | null;
  /** Auto, Manual, Disabled. */
  startMode: string | null;
  pid: number | null;
  startedAt: string | null;
}

export interface ScheduledTaskState {
  installed: boolean;
  /** Ready, Running, Disabled, Queued. */
  state: string | null;
  lastRunAt: string | null;
  /** 0 = the last run succeeded; anything else is Windows' result code. */
  lastResult: number | null;
  nextRunAt: string | null;
}

export interface WindowsState {
  platformSupported: boolean;
  services: Record<string, WindowsServiceState>;
  tasks: Record<string, ScheduledTaskState>;
  /** Set when Windows could not be asked (PowerShell failed / timed out). */
  error: string | null;
}

const NOT_INSTALLED_SERVICE: WindowsServiceState = { installed: false, state: null, startMode: null, pid: null, startedAt: null };
const NOT_INSTALLED_TASK: ScheduledTaskState = { installed: false, state: null, lastRunAt: null, lastResult: null, nextRunAt: null };

/** The state of one service / task; one Windows did not report reads "not installed". */
export function serviceState(w: WindowsState, name: string): WindowsServiceState {
  return w.services[name] ?? { ...NOT_INSTALLED_SERVICE };
}
export function taskState(w: WindowsState, name: string): ScheduledTaskState {
  return w.tasks[name] ?? { ...NOT_INSTALLED_TASK };
}

function psQuote(s: string): string {
  // The names are constants; quoting keeps the script valid if one ever holds a quote.
  return `'${s.replace(/'/g, "''")}'`;
}

/** The fixed query script. Exported for the test that checks it names only constants. */
export function buildQueryScript(serviceNames: readonly string[], taskNames: readonly string[]): string {
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    'function Iso($d) { if ($d -and $d.Year -gt 2000) { $d.ToUniversalTime().ToString(\'o\') } else { $null } }',
    `$svc = @(${serviceNames.map(psQuote).join(',')}) | ForEach-Object {`,
    '  $n = $_; $s = Get-CimInstance -ClassName Win32_Service -Filter "Name=\'$n\'"',
    '  if ($s) {',
    '    $p = $null; if ($s.ProcessId) { $p = Get-Process -Id $s.ProcessId }',
    '    [pscustomobject]@{ name = $n; installed = $true; state = "$($s.State)"; startMode = "$($s.StartMode)"; pid = [int]$s.ProcessId; startedAt = $(if ($p) { Iso $p.StartTime } else { $null }) }',
    '  } else { [pscustomobject]@{ name = $n; installed = $false } }',
    '}',
    `$tsk = @(${taskNames.map(psQuote).join(',')}) | ForEach-Object {`,
    '  $n = $_; $t = Get-ScheduledTask -TaskName $n',
    '  if ($t) {',
    '    $i = $t | Get-ScheduledTaskInfo',
    '    [pscustomobject]@{ name = $n; installed = $true; state = "$($t.State)"; lastRunAt = (Iso $i.LastRunTime); lastResult = $(if ($i) { [long]$i.LastTaskResult } else { $null }); nextRunAt = (Iso $i.NextRunTime) }',
    '  } else { [pscustomobject]@{ name = $n; installed = $false } }',
    '}',
    '[pscustomobject]@{ services = @($svc); tasks = @($tsk) } | ConvertTo-Json -Depth 4 -Compress',
  ].join('\n');
}

function run(file: string, args: string[], timeoutMs: number): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : -1) : 0;
      resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
    });
  });
}

function firstLine(text: string): string {
  return text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)[0]?.slice(0, 200) ?? '';
}

export interface WindowsNames { services: readonly string[]; tasks: readonly string[] }

export const DEFAULT_NAMES: WindowsNames = {
  services: Object.values(FMS_SERVICES).map((s) => s.name),
  tasks: [...Object.values(FMS_TASKS).map((t) => t.name), ...Object.values(FMS_RESTART_TASKS)],
};

/** Asks Windows for the state of the named services and tasks (one PowerShell call). */
export async function queryWindows(names: WindowsNames = DEFAULT_NAMES): Promise<WindowsState> {
  const services: Record<string, WindowsServiceState> = {};
  const tasks: Record<string, ScheduledTaskState> = {};
  for (const n of names.services) services[n] = { ...NOT_INSTALLED_SERVICE };
  for (const n of names.tasks) tasks[n] = { ...NOT_INSTALLED_TASK };
  if (process.platform !== 'win32') return { platformSupported: false, services, tasks, error: null };

  const encoded = Buffer.from(buildQueryScript(names.services, names.tasks), 'utf16le').toString('base64');
  const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], 30_000);
  const json = r.stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('{')).pop();
  if (r.code !== 0 || !json) {
    return { platformSupported: true, services, tasks, error: `Windows could not be asked (PowerShell exit ${r.code}${r.stderr ? `: ${firstLine(r.stderr)}` : ''}).` };
  }
  let parsed: { services?: unknown; tasks?: unknown };
  try { parsed = JSON.parse(json); } catch {
    return { platformSupported: true, services, tasks, error: 'Windows answered something that is not JSON.' };
  }
  const asArray = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v : v && typeof v === 'object' ? [v] : []) as Record<string, unknown>[];
  const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  for (const s of asArray(parsed.services)) {
    const n = String(s.name ?? '');
    if (!(n in services) || s.installed !== true) continue;
    services[n] = { installed: true, state: str(s.state), startMode: str(s.startMode), pid: num(s.pid) || null, startedAt: str(s.startedAt) };
  }
  for (const t of asArray(parsed.tasks)) {
    const n = String(t.name ?? '');
    if (!(n in tasks) || t.installed !== true) continue;
    tasks[n] = { installed: true, state: str(t.state), lastRunAt: str(t.lastRunAt), lastResult: num(t.lastResult), nextRunAt: str(t.nextRunAt) };
  }
  return { platformSupported: true, services, tasks, error: null };
}

async function schtasks(args: string[], what: string): Promise<void> {
  if (process.platform !== 'win32') throw new AppError(409, 'SERVICE_CONTROL_UNAVAILABLE', 'Windows services can be controlled only on a Windows server.');
  const r = await run('schtasks.exe', args, 30_000);
  if (r.code !== 0) {
    throw new AppError(502, 'WINDOWS_COMMAND_FAILED', `Windows refused to ${what}: ${firstLine(r.stderr) || firstLine(r.stdout) || `exit code ${r.code}`}`);
  }
}

/** Starts a scheduled task now (it runs outside this process). */
export function runScheduledTask(taskName: string): Promise<void> {
  return schtasks(['/Run', '/TN', taskName], `start "${taskName}"`);
}

/** Enables (Start) or disables (Stop) a scheduled task. */
export function setScheduledTaskEnabled(taskName: string, enabled: boolean): Promise<void> {
  return schtasks(['/Change', '/TN', taskName, enabled ? '/ENABLE' : '/DISABLE'], `${enabled ? 'enable' : 'disable'} "${taskName}"`);
}

// A few seconds' cache: the page polls, and each read costs a PowerShell start.
let cached: { at: number; value: WindowsState } | null = null;
let inFlight: Promise<WindowsState> | null = null;
const CACHE_MS = 4_000;

export async function queryWindowsCached(): Promise<WindowsState> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value;
  if (!inFlight) {
    inFlight = queryWindows().then((v) => { cached = { at: Date.now(), value: v }; return v; }).finally(() => { inFlight = null; });
  }
  return inFlight;
}

export function forgetWindowsState(): void { cached = null; }
