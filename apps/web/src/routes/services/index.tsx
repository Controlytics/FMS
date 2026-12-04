/**
 * Services (2026-12-04, Super Admin only; operator: "Services ... show the
 * services status running or not and add start or stop option").
 *
 * What runs on this FMS server, in four parts:
 *  - Server: the FMS API and the FMS Database (Windows services) — Restart only
 *    (a Stop would switch off the page it was pressed on);
 *  - Background jobs inside the API (session clean-up, password expiry, PM
 *    overdue, log clean-up, photo clean-up) — Stop / Start / Run now;
 *  - Windows scheduled tasks of FMS (nightly backup, certificate check) —
 *    Stop / Start / Run now;
 *  - Start-up checks (run once when the API starts) — status only.
 * Every action asks for a reason and the Super Admin's password (always), and is
 * written to the audit trail. A red banner stays while anything is stopped.
 */
import { useState } from 'react';
import useSWR from 'swr';
import { PageHeader } from '@/components/ui/page-header';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { RemarksField, isRemarkValid } from '@/components/ui/remarks-field';
import { LoadError, StaleDataNotice } from '@/components/ui/load-error';
import { ReauthPrompt } from '@/components/reauth-prompt';
import { useReauth } from '@/hooks/use-reauth';
import { useToast } from '@/hooks/use-toast';
import { useDatetimeFormat } from '@/hooks/use-datetime-format';
import { apiClient } from '@/lib/api-client';

type RunResult = 'OK' | 'FAILED' | 'SKIPPED_STOPPED';
interface RunState {
  running: boolean;
  lastStartedAt: string | null;
  lastFinishedAt: string | null;
  lastResult: RunResult | null;
  lastError: string | null;
  lastDurationMs: number | null;
  lastTrigger: 'schedule' | 'start-up' | 'manual' | null;
}
export interface JobStatus extends RunState {
  id: string;
  label: string;
  description: string;
  scheduleText: string;
  stopWarning: string;
  available: boolean;
  unavailableReason: string | null;
  stopped: { at: string; by: string; reason: string } | null;
  nextRunAt: string | null;
}
interface StepStatus extends RunState { id: string; label: string; description: string }
export interface ServicesData {
  checkedAt: string;
  api: { pid: number; startedAt: string; nodeVersion: string };
  database: { connected: boolean; version: string | null; startedAt: string | null };
  jobs: JobStatus[];
  startupSteps: StepStatus[];
}
interface WinService {
  key: 'api' | 'database'; name: string; label: string;
  installed: boolean; state: string | null; startMode: string | null; pid: number | null; startedAt: string | null;
  restartAvailable: boolean;
}
export interface WinTask {
  key: string; name: string; label: string; description: string; stopWarning: string;
  installed: boolean; state: string | null; lastRunAt: string | null; lastResult: number | null; nextRunAt: string | null;
}
export interface WindowsData {
  checkedAt: string; platformSupported: boolean; error: string | null;
  services: WinService[]; tasks: WinTask[];
}

type Op = 'stop' | 'start' | 'run' | 'restart';
interface PendingAction {
  op: Op;
  url: string;
  action: 'STOP_SCHEDULED_JOB' | 'START_SCHEDULED_JOB' | 'RUN_SCHEDULED_JOB' | 'RESTART_SERVICE';
  title: string;
  what: string;
  warning?: string;
}

const OP_TEXT: Record<Op, string> = { stop: 'Stop', start: 'Start', run: 'Run now', restart: 'Restart' };
const OP_ACTION: Record<Op, PendingAction['action']> = {
  stop: 'STOP_SCHEDULED_JOB', start: 'START_SCHEDULED_JOB', run: 'RUN_SCHEDULED_JOB', restart: 'RESTART_SERVICE',
};

/** Windows Task Scheduler result codes an operator meets; others shown in hex. */
export function taskResultText(code: number | null): string {
  if (code === null) return '';
  const known: Record<number, string> = {
    0: 'Succeeded', 0x41300: 'Ready', 0x41301: 'Running now', 0x41302: 'Disabled',
    0x41303: 'Has not run yet', 0x41306: 'Ended by a user',
  };
  return known[code] ?? `Failed (code 0x${(code >>> 0).toString(16).toUpperCase()})`;
}

export function durationText(ms: number | null): string {
  if (ms === null) return '';
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.round(ms / 60_000)} min`;
}

function StatusDot({ tone }: { tone: 'green' | 'red' | 'amber' | 'slate' | 'blue' }) {
  const cls = { green: 'bg-emerald-500', red: 'bg-red-500', amber: 'bg-amber-500', slate: 'bg-slate-300', blue: 'bg-sky-500' }[tone];
  return <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${cls}`} aria-hidden="true" />;
}

function jobStatus(j: JobStatus): { text: string; tone: 'green' | 'red' | 'amber' | 'slate' | 'blue' } {
  if (j.running) return { text: 'Running now', tone: 'blue' };
  if (j.stopped) return { text: 'Stopped', tone: 'red' };
  if (!j.available) return { text: 'Not on this server', tone: 'slate' };
  return { text: 'Scheduled', tone: 'green' };
}

function taskStatus(t: WinTask): { text: string; tone: 'green' | 'red' | 'amber' | 'slate' | 'blue' } {
  if (!t.installed) return { text: 'Not installed', tone: 'slate' };
  if (t.state === 'Disabled') return { text: 'Stopped', tone: 'red' };
  if (t.state === 'Running') return { text: 'Running now', tone: 'blue' };
  return { text: 'Scheduled', tone: 'green' };
}

function resultBadge(r: RunResult | null, error: string | null, running = false) {
  // A first run still in progress has no result yet: say so, never "not run".
  if (running) return <span className="text-sky-700">Running…</span>;
  if (!r) return <span className="text-slate-400">Not run since the API started</span>;
  if (r === 'OK') return <Badge variant="success">Completed</Badge>;
  if (r === 'SKIPPED_STOPPED') return <Badge variant="warning">Skipped (stopped)</Badge>;
  return <span className="inline-flex flex-col gap-0.5"><Badge variant="destructive" className="w-fit">Failed</Badge>{error && <span className="text-[12px] text-red-700">{error}</span>}</span>;
}

const TRIGGER_TEXT = { schedule: 'on schedule', 'start-up': 'at start-up', manual: 'run now' } as const;

export function ServicesPage() {
  const { toast } = useToast();
  const reauth = useReauth();
  const { formatDateTime } = useDatetimeFormat();
  // Every second while a job runs, so its result shows as soon as it ends; the global
  // 5 s dedupe would otherwise swallow the poll after an action's refresh (up to ~10 s).
  const core = useSWR<ServicesData>('/api/services', {
    refreshInterval: (d) => (d && (d.jobs.some((j) => j.running) || d.startupSteps.some((s) => s.running)) ? 1000 : 5000),
    dedupingInterval: 500,
  });
  const win = useSWR<WindowsData>('/api/services/windows', { refreshInterval: 15000 });
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const at = (v: string | null) => (v ? formatDateTime(v) : '');

  const open = (p: Omit<PendingAction, 'action'>) => { setReason(''); setPending({ ...p, action: OP_ACTION[p.op] }); };
  const close = () => { if (!busy) setPending(null); };

  const confirm = () => {
    if (!pending || !isRemarkValid(reason, 'changeReason')) return;
    const p = pending;
    const body = { reason: reason.trim() };
    setBusy(true);
    reauth.execute(p.action, async (password?: string) => {
      if (password) await apiClient.postWithReauth(p.url, body, password);
      else await apiClient.post(p.url, body);
    }, {
      onSuccess: () => {
        setBusy(false);
        setPending(null);
        toast.successToast(`${OP_TEXT[p.op]}: ${p.what}`, p.op === 'restart'
          ? 'It restarts in a few seconds. This page reconnects by itself.'
          : 'Done, and recorded in the audit trail.');
        void core.mutate();
        void win.mutate();
      },
      onError: (err) => {
        setBusy(false);
        toast.error(`${OP_TEXT[p.op]} refused`, (err as Error)?.message || 'The server refused the request.');
      },
      onCancel: () => setBusy(false),
    });
  };

  if (!core.data && core.error) {
    return <div className="space-y-6"><Header /><LoadError error={core.error} onRetry={() => core.mutate()} what="the services" /></div>;
  }

  const jobs = core.data?.jobs ?? [];
  const tasks = win.data?.tasks ?? [];
  const stoppedJobs = jobs.filter((j) => j.stopped);
  const stoppedTasks = tasks.filter((t) => t.installed && t.state === 'Disabled');
  const winServices = win.data?.services ?? [];
  const winSvc = (key: 'api' | 'database') => winServices.find((s) => s.key === key);

  return (
    <div className="space-y-6">
      <Header />

      {(stoppedJobs.length > 0 || stoppedTasks.length > 0) && (
        <div role="alert" data-testid="stopped-banner" className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-[13px] text-red-800">
          <p className="font-semibold">
            {stoppedJobs.length + stoppedTasks.length === 1 ? 'One job is stopped' : `${stoppedJobs.length + stoppedTasks.length} jobs are stopped`} on this server
          </p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">
            {stoppedJobs.map((j) => <li key={j.id}><span className="font-medium">{j.label}</span>: {j.stopWarning}</li>)}
            {stoppedTasks.map((t) => <li key={t.key}><span className="font-medium">{t.label}</span>: {t.stopWarning}</li>)}
          </ul>
        </div>
      )}

      {core.error && core.data && <StaleDataNotice error={core.error} onRetry={() => core.mutate()} what="the services (the API may be restarting)" />}

      {/* ── Server ─────────────────────────────────────────────────────── */}
      <section className="space-y-3">
        <h2 className="text-[15px] font-semibold text-slate-900">Server</h2>
        <div className="grid gap-4 md:grid-cols-2">
          <ServerCard
            title="FMS API (web + tablet server)"
            ok={!!core.data}
            okText="Running"
            lines={core.data ? [
              `Running since ${at(core.data.api.startedAt)}`,
              `Process ${core.data.api.pid} · Node.js ${core.data.api.nodeVersion}`,
            ] : ['Checking…']}
            win={winSvc('api')}
            winLoading={!win.data && !win.error}
            onRestart={() => open({ op: 'restart', url: '/api/services/windows/api/restart', title: 'Restart the FMS API', what: 'FMS API',
              warning: 'Everyone using FMS (web and tablets) loses the connection for about 10-30 seconds. Unsaved work in an open form is lost; tablets keep queued offline work.' })}
          />
          <ServerCard
            title="FMS Database (PostgreSQL)"
            ok={!!core.data?.database.connected}
            okText="Connected"
            badText={core.data ? 'Not answering' : undefined}
            lines={core.data ? (core.data.database.connected ? [
              `Running since ${at(core.data.database.startedAt)}`,
              `PostgreSQL ${core.data.database.version ?? ''}`,
            ] : ['The API cannot reach the database.']) : ['Checking…']}
            win={winSvc('database')}
            winLoading={!win.data && !win.error}
            onRestart={() => open({ op: 'restart', url: '/api/services/windows/database/restart', title: 'Restart the FMS Database', what: 'FMS Database',
              warning: 'The FMS API is stopped first and started again after the database: everyone loses the connection for about 30-60 seconds.' })}
          />
        </div>
        {win.data?.error && <p className="text-[13px] text-amber-700">{win.data.error}</p>}
        {win.error && !win.data && <LoadError compact error={win.error} onRetry={() => win.mutate()} what="the Windows services" />}
      </section>

      {/* ── Background jobs ────────────────────────────────────────────── */}
      <section className="space-y-3">
        <div>
          <h2 className="text-[15px] font-semibold text-slate-900">Background jobs</h2>
          <p className="text-[13px] text-slate-500">Run inside the FMS API on a timer. A stopped job stays stopped after a restart, until it is started here.</p>
        </div>
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full min-w-[860px] text-[13px]">
            <thead className="bg-slate-50 text-left text-[12px] font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-2.5">Job</th>
                <th className="px-4 py-2.5">Runs</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">Last run</th>
                <th className="px-4 py-2.5">Next run</th>
                <th className="px-4 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {!core.data && <tr><td colSpan={6} className="px-4 py-6 text-center text-slate-400">Loading…</td></tr>}
              {jobs.map((j) => {
                const st = jobStatus(j);
                return (
                  <tr key={j.id} data-testid={`job-${j.id}`} className="align-top">
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900">{j.label}</div>
                      <div className="mt-0.5 max-w-sm text-[12px] text-slate-500">{j.description}</div>
                    </td>
                    <td className="px-4 py-3 text-slate-700">{j.scheduleText}</td>
                    <td className="px-4 py-3">
                      <span className="inline-flex items-center gap-2 font-medium text-slate-800"><StatusDot tone={st.tone} />{st.text}</span>
                      {j.stopped && <div className="mt-1 max-w-xs text-[12px] text-red-700">By {j.stopped.by}, {at(j.stopped.at)}: “{j.stopped.reason}”</div>}
                      {!j.available && j.unavailableReason && <div className="mt-1 text-[12px] text-slate-500">{j.unavailableReason}</div>}
                    </td>
                    <td className="px-4 py-3">
                      {resultBadge(j.lastResult, j.lastError, j.running)}
                      {j.lastStartedAt && <div className="mt-1 text-[12px] text-slate-500">{at(j.lastStartedAt)}{j.lastTrigger ? ` · ${TRIGGER_TEXT[j.lastTrigger]}` : ''}{j.lastResult === 'OK' || j.lastResult === 'FAILED' ? ` · ${durationText(j.lastDurationMs)}` : ''}</div>}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-slate-700">{j.nextRunAt ? at(j.nextRunAt) : <span className="text-slate-400">—</span>}</td>
                    <td className="px-4 py-3">
                      <div className="flex justify-end gap-2 whitespace-nowrap">
                        {j.stopped
                          ? <Button size="sm" variant="success" onClick={() => open({ op: 'start', url: `/api/services/jobs/${j.id}/start`, title: `Start: ${j.label}`, what: j.label })}>Start</Button>
                          : <Button size="sm" variant="outline" className="text-red-700" disabled={!j.available} onClick={() => open({ op: 'stop', url: `/api/services/jobs/${j.id}/stop`, title: `Stop: ${j.label}`, what: j.label, warning: j.stopWarning })}>Stop</Button>}
                        <Button size="sm" variant="outline" disabled={!j.available || j.running}
                          title={j.running ? 'Running now' : undefined}
                          onClick={() => open({ op: 'run', url: `/api/services/jobs/${j.id}/run`, title: `Run now: ${j.label}`, what: j.label, warning: j.stopped ? 'This job is stopped. Run now runs it once; it stays stopped until you start it again.' : undefined })}>Run now</Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* ── Windows scheduled tasks ────────────────────────────────────── */}
      <section className="space-y-3">
        <div>
          <h2 className="text-[15px] font-semibold text-slate-900">Windows scheduled tasks</h2>
          <p className="text-[13px] text-slate-500">Run by Windows, outside the FMS API. Created by FMS Setup.</p>
        </div>
        {win.data && !win.data.platformSupported && <p className="text-[13px] text-slate-500">Not available: this server is not running on Windows.</p>}
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full min-w-[860px] text-[13px]">
            <thead className="bg-slate-50 text-left text-[12px] font-semibold text-slate-600">
              <tr>
                <th className="px-4 py-2.5">Task</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">Last run</th>
                <th className="px-4 py-2.5">Next run</th>
                <th className="px-4 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {!win.data && <tr><td colSpan={5} className="px-4 py-6 text-center text-slate-400">{win.error ? 'Could not ask Windows.' : 'Asking Windows… (a few seconds)'}</td></tr>}
              {tasks.map((t) => {
                const st = taskStatus(t);
                const stopped = t.installed && t.state === 'Disabled';
                return (
                  <tr key={t.key} data-testid={`task-${t.key}`} className="align-top">
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-900">{t.label}</div>
                      <div className="mt-0.5 max-w-md text-[12px] text-slate-500">{t.description}</div>
                    </td>
                    <td className="px-4 py-3"><span className="inline-flex items-center gap-2 font-medium text-slate-800"><StatusDot tone={st.tone} />{st.text}</span></td>
                    <td className="px-4 py-3">
                      {t.lastRunAt ? <>
                        {t.lastResult === 0 ? <Badge variant="success">{taskResultText(t.lastResult)}</Badge>
                          : <span className={t.lastResult !== null && t.lastResult >= 0x41300 && t.lastResult <= 0x41306 ? 'text-slate-700' : 'text-red-700'}>{taskResultText(t.lastResult)}</span>}
                        <div className="mt-1 text-[12px] text-slate-500">{at(t.lastRunAt)}</div>
                      </> : <span className="text-slate-400">{t.installed ? 'Has not run yet' : '—'}</span>}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-slate-700">{t.nextRunAt && !stopped ? at(t.nextRunAt) : <span className="text-slate-400">—</span>}</td>
                    <td className="px-4 py-3">
                      <div className="flex justify-end gap-2 whitespace-nowrap">
                        {stopped
                          ? <Button size="sm" variant="success" onClick={() => open({ op: 'start', url: `/api/services/tasks/${t.key}/start`, title: `Start: ${t.label}`, what: t.label })}>Start</Button>
                          : <Button size="sm" variant="outline" className="text-red-700" disabled={!t.installed} onClick={() => open({ op: 'stop', url: `/api/services/tasks/${t.key}/stop`, title: `Stop: ${t.label}`, what: t.label, warning: t.stopWarning })}>Stop</Button>}
                        <Button size="sm" variant="outline" disabled={!t.installed || stopped || t.state === 'Running'}
                          title={stopped ? 'Start it first' : undefined}
                          onClick={() => open({ op: 'run', url: `/api/services/tasks/${t.key}/run`, title: `Run now: ${t.label}`, what: t.label })}>Run now</Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* ── Start-up checks ────────────────────────────────────────────── */}
      <section className="space-y-3">
        <div>
          <h2 className="text-[15px] font-semibold text-slate-900">Start-up checks</h2>
          <p className="text-[13px] text-slate-500">Run once each time the FMS API starts. Nothing to switch.</p>
        </div>
        <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
          {(core.data?.startupSteps ?? []).map((s) => (
            <div key={s.id} data-testid={`step-${s.id}`} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3 text-[13px]">
              <div className="min-w-0 flex-1">
                <div className="font-medium text-slate-900">{s.label}</div>
                <div className="mt-0.5 text-[12px] text-slate-500">{s.description}</div>
              </div>
              <div className="text-right">
                {resultBadge(s.lastResult, s.lastError, s.running)}
                {s.lastStartedAt && <div className="mt-1 text-[12px] text-slate-500">{at(s.lastStartedAt)} · {durationText(s.lastDurationMs)}</div>}
              </div>
            </div>
          ))}
        </div>
      </section>

      <Dialog open={!!pending} onClose={close}>
        {pending && <>
          <DialogHeader>
            <DialogTitle>{pending.title}</DialogTitle>
            <p className="mt-1 text-[13px] text-slate-500">You will be asked for your password. The action and your reason go into the audit trail.</p>
          </DialogHeader>
          {pending.warning && (
            <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-800">{pending.warning}</div>
          )}
          <RemarksField label="Reason" kind="changeReason" value={reason} onChange={setReason} autoFocus rows={3} testId="services-reason" />
          <DialogFooter>
            <Button variant="outline" onClick={close} disabled={busy}>Cancel</Button>
            <Button variant={pending.op === 'stop' || pending.op === 'restart' ? 'destructive' : 'default'}
              disabled={busy || !isRemarkValid(reason, 'changeReason')} onClick={confirm} data-testid="services-confirm">
              {busy ? 'Working…' : OP_TEXT[pending.op]}
            </Button>
          </DialogFooter>
        </>}
      </Dialog>
      <ReauthPrompt reauth={reauth} />
    </div>
  );
}

function Header() {
  return (
    <PageHeader
      title="Services"
      subtitle="What runs on this FMS server. Every Restart, Stop, Start or Run now asks for a reason and your password, and is recorded in the audit trail."
      icon={<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M5.25 14.25h13.5m-13.5 0a3 3 0 01-3-3m3 3a3 3 0 100 6h13.5a3 3 0 100-6m-16.5-3a3 3 0 013-3h13.5a3 3 0 013 3m-19.5 0a4.5 4.5 0 01.9-2.7L5.737 5.1a3.375 3.375 0 012.7-1.35h7.126c1.062 0 2.062.5 2.7 1.35l2.587 3.45a4.5 4.5 0 01.9 2.7m0 0a3 3 0 01-3 3m0 3h.008v.008h-.008v-.008zm0-6h.008v.008h-.008v-.008zm-3 6h.008v.008h-.008v-.008zm0-6h.008v.008h-.008v-.008z" />}
    />
  );
}

function ServerCard({ title, ok, okText, badText, lines, win, winLoading, onRestart }: {
  title: string; ok: boolean; okText: string; badText?: string; lines: string[];
  win: WinService | undefined; winLoading: boolean; onRestart: () => void;
}) {
  const canRestart = !!win?.installed && win.restartAvailable;
  return (
    <div className="flex flex-col rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[14px] font-semibold text-slate-900">{title}</div>
          <div className="mt-1 inline-flex items-center gap-2 text-[13px] font-medium text-slate-800">
            <StatusDot tone={ok ? 'green' : badText ? 'red' : 'slate'} />{ok ? okText : badText ?? 'Checking…'}
          </div>
        </div>
        <Button size="sm" variant="outline" className="text-red-700" disabled={!canRestart} onClick={onRestart}
          title={canRestart ? undefined : 'Available on an installed FMS server only'}>Restart</Button>
      </div>
      <ul className="mt-3 space-y-0.5 text-[12px] text-slate-500">
        {lines.map((l) => <li key={l}>{l}</li>)}
        <li>
          {winLoading ? 'Windows service: asking Windows…'
            : !win ? 'Windows service: unknown'
            : win.installed ? `Windows service ${win.name}: ${win.state ?? 'unknown'}${win.startMode ? ` (start: ${win.startMode})` : ''}`
            : `Not installed as a Windows service on this computer (${win.name}).`}
        </li>
      </ul>
    </div>
  );
}
