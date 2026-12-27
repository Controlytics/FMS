import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import useSWR, { mutate } from 'swr';
import { apiClient, api } from '../../lib/api-client';
import { useReauth } from '@/hooks/use-reauth';
import { ReauthDialog } from '@/components/reauth-dialog';
import { useDatetimeFormat } from '../../hooks/use-datetime-format';
import { useCan } from '@/hooks/use-can';
import { RejectionDetails } from './index';
import { PageHeader } from '@/components/ui/page-header';
import { DecisionRemarksDialog } from '@/components/decision-remarks-dialog';
import { pmVisitChip } from '@/lib/pm-window';
import { formatDateColumn } from '@/lib/date-column';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function PmScheduleDetailPage() {
  const { formatDateTime, config: datetimeConfig } = useDatetimeFormat();
  // planned / window are DATE columns: their own calendar day in every zone
  // (2026-12-02; formatDate read them as instants, a day early west of UTC).
  const dateFormat = datetimeConfig.dateFormat;
  const formatDay = (value: string | null | undefined) => formatDateColumn(value, dateFormat);
  const { entityId } = useParams<{ entityId: string }>();
  // Start PM follows the server's gate (POST /api/pm-executions requires
  // PM_EXECUTE; the pm.execute tree node gates on exactly that, SUPER_ADMIN
  // bypasses). It used to show to every reader and 403 after the password
  // (2026-10-21, D-OPS-1).
  const can = useCan();
  const canStartPm = can('pm.execute');
  const [year, setYear] = useState(new Date().getFullYear());
  // M79: `error` is read so a failed fetch is not reported as "No PM schedule
  // exists". The server answers 200 + null when there genuinely is none.
  const { data: schedule, error: loadError, isLoading, mutate: reload } = useSWR(entityId ? `/api/pm-schedules/${entityId}?year=${year}` : null);
  const [starting, setStarting] = useState<string | null>(null);

  // Which visits overlap the one before them, and which months hold more than
  // one visit. Both derive from the same sorted pass.
  //
  // The rule is duplicated from the server's pm-separation.ts on purpose: this
  // is a read-only badge over data the server already accepted (rows scheduled
  // before the rule was enforced are grandfathered), so it must not depend on
  // the API returning a validation verdict it has no reason to compute.
  const { overlapNotes, monthIsAmbiguous } = useMemo(() => {
    const notes = new Map<string, string>();
    const monthCounts = new Map<number, number>();
    const rows = [...((schedule as any)?.entries ?? [])]
      .map((e: any) => ({ ...e, _d: new Date(e.plannedDate).getTime() }))
      .sort((a, b) => a._d - b._d);

    for (const r of rows) monthCounts.set(r.month, (monthCounts.get(r.month) ?? 0) + 1);

    for (let i = 1; i < rows.length; i++) {
      const prev = rows[i - 1];
      const cur = rows[i];
      // Same comparison as the server: next.windowStart <= prev.windowEnd.
      if (new Date(cur.windowStart).getTime() <= new Date(prev.windowEnd).getTime()) {
        notes.set(cur.id, formatDateColumn(prev.plannedDate, dateFormat));
      }
    }
    return {
      overlapNotes: notes,
      monthIsAmbiguous: new Set([...monthCounts.entries()].filter(([, n]) => n > 1).map(([m]) => m)),
    };
  }, [schedule, dateFormat]);

  const [error, setError] = useState<string | null>(null);
  const reauth = useReauth();
  // Start PM asks WHY first (2026-12-01: every reason is mandatory; the server
  // refuses a missing / short one before the signature). The visit it is for.
  const [startFor, setStartFor] = useState<{ id: string; label: string } | null>(null);

  // Audit 2026-05-09 fix: starting a PM creates the immutable PmExecution
  // row — comparable to start-cycle which IS reauth-gated. Backend mirror
  // in execution-routes.ts.
  const startPm = (entryId: string, reason: string) => {
    setStarting(entryId);
    // The reason is captured here, before execute: its callback can run twice.
    const body = { scheduleEntryId: entryId, entityId, reason };
    reauth.execute(
      'START_PM_TASK',
      async (password?: string) => {
        if (password) await api.postWithReauth('/api/pm-executions', body, password);
        else await apiClient.post('/api/pm-executions', body);
      },
      {
        onSuccess: () => { mutate(`/api/pm-schedules/${entityId}?year=${year}`); setStarting(null); setStartFor(null); },
        onError: (e: any) => { setError(e.message || 'Failed to start PM'); setStarting(null); setStartFor(null); },
        // A dismissed password prompt is not an error (D-OPS-8): back to the reason dialog.
        onCancel: () => setStarting(null),
      },
    );
  };

  if (isLoading) return <div className="flex justify-center py-24"><div className="w-8 h-8 border-2 border-cyan-500 border-t-transparent rounded-full animate-spin" /></div>;

  return (
    <div className="p-6 space-y-6">
      {error && (
        <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg text-sm flex items-center justify-between">
          <span>{error}</span>
          <button onClick={() => setError(null)} aria-label="Dismiss error" className="text-red-600 hover:text-red-600 ml-4">&times;</button>
        </div>
      )}

      <PageHeader
        title="PM Schedule"
        actions={<div className="flex items-center gap-3">
          <button onClick={() => setYear(y => y - 1)} aria-label="Previous year" className="px-3 py-1.5 bg-slate-100 text-slate-600 rounded-lg">←</button>
          <span className="text-lg font-semibold text-slate-800">{year}</span>
          <button onClick={() => setYear(y => y + 1)} aria-label="Next year" className="px-3 py-1.5 bg-slate-100 text-slate-600 rounded-lg">→</button>
        </div>}
      />

      {!schedule && loadError ? (
        <div role="alert" className="bg-white border border-red-200 rounded-xl p-8 text-center space-y-2">
          <p className="text-[14px] font-semibold text-red-700">
            {(loadError as any)?.status === 403 ? 'You do not have permission to view this PM schedule' : `Could not load the PM schedule for ${year}`}
          </p>
          <p className="text-[13px] text-slate-500">{(loadError as any)?.message || 'The server did not answer.'}</p>
          <div className="flex items-center justify-center gap-2 pt-2">
            {(loadError as any)?.status !== 403 && (
              <button onClick={() => reload()} className="px-4 py-2 rounded-lg text-[13px] font-semibold text-white bg-brand-600 hover:bg-brand-700">Retry</button>
            )}
            <Link to="/pm-schedules" className="px-4 py-2 rounded-lg text-[13px] font-semibold text-slate-700 border border-slate-300 bg-white hover:bg-slate-50">Back to PM Schedules</Link>
          </div>
        </div>
      ) : !schedule ? (
        <div className="bg-white border border-slate-200 rounded-xl p-8 text-center">
          <p className="text-slate-500">No PM schedule exists for {year}.</p>
          {/* OQ-08: was "routed to QA for approval"; review/approval roles are configurable. */}
          <p className="text-xs text-slate-400 mt-2">Schedules are created by uploading a CSV/XLSX from the PM Schedules list (entries then go through the PM approval workflow).</p>
          <Link
            to="/pm-schedules"
            className="inline-flex items-center gap-2 mt-4 px-4 py-2 bg-cyan-600 text-white rounded-lg hover:bg-cyan-500 transition-colors"
          >
            Go to PM Schedules
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M14 5l7 7m0 0l-7 7m7-7H3" />
            </svg>
          </Link>
        </div>
      ) : (
        <>
          <div className="flex items-center gap-4 text-sm text-slate-500">
            <span>Version: <span className="text-slate-700">v{schedule.version}</span></span>
            <span className={`px-2 py-0.5 text-xs rounded-full ${schedule.status === 'ACTIVE' ? 'bg-green-50 text-green-700' : 'bg-slate-100 text-slate-500'}`}>{schedule.status}</span>
          </div>

          {overlapNotes.size > 0 && (
            <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-[13px] text-amber-800">
              <strong>{overlapNotes.size} visit{overlapNotes.size === 1 ? '' : 's'} overlap the previous visit's tolerance window.</strong>{' '}
              A single cleaning inside the overlap would satisfy both, so the second PM would
              effectively never happen. These were scheduled before the rule was enforced and
              still work — edit the dates when convenient. New uploads and edits are refused.
            </div>
          )}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {(schedule.entries ?? []).map((entry: any) => {
              const exec = entry.execution;
              const chip = pmVisitChip(entry);
              const isNotPerformed = chip === 'Not Performed';
              const isCompleted = chip === 'Completed';
              const isInProgress = chip === 'In Progress';
              const isOverdue = chip === 'Overdue';
              const isDue = chip === 'Due';

              return (
                <div key={entry.id} className={`bg-white border rounded-xl p-4 ${isOverdue ? 'border-red-600' : isDue ? 'border-amber-600' : isCompleted ? 'border-green-600' : isInProgress ? 'border-blue-600' : 'border-slate-200'}`}>
                  <div className="flex items-center justify-between mb-3">
                    {/* An AHU can be visited twice in one month, so the month
                        name alone no longer identifies a card — show the day
                        beside it whenever the month is not unique. */}
                    <span className="text-lg font-semibold text-slate-800">
                      {MONTHS[entry.month - 1]}
                      {monthIsAmbiguous.has(entry.month) && (
                        <span className="ml-1.5 text-sm font-medium text-slate-400">
                          {new Date(entry.plannedDate).getUTCDate()}
                        </span>
                      )}
                    </span>
                    {isNotPerformed && <span className="px-2 py-0.5 text-xs bg-amber-50 text-amber-800 rounded-full">Not Performed</span>}
                    {isCompleted && <span className="px-2 py-0.5 text-xs bg-green-50 text-green-700 rounded-full">Completed</span>}
                    {isInProgress && <span className="px-2 py-0.5 text-xs bg-blue-50 text-blue-700 rounded-full">In Progress</span>}
                    {isOverdue && <span className="px-2 py-0.5 text-xs bg-red-50 text-red-700 rounded-full">Overdue</span>}
                    {isDue && <span className="px-2 py-0.5 text-xs bg-amber-50 text-amber-700 rounded-full">Due</span>}
                  </div>
                  {overlapNotes.has(entry.id) && (
                    <div className="mb-2 rounded-lg border border-amber-200 bg-amber-50 px-2 py-1.5 text-[11px] font-medium text-amber-700"
                         title="One cleaning in the overlap would satisfy both visits.">
                      Overlaps the {overlapNotes.get(entry.id)} visit
                    </div>
                  )}
                  <div className="text-sm text-slate-500 space-y-1">
                    <div>Planned: <span className="text-slate-600">{formatDay(entry.plannedDate)}</span></div>
                    <div>Window: <span className="text-slate-600">{formatDay(entry.windowStart)} - {formatDay(entry.windowEnd)}</span></div>
                    <div>Tolerance: <span className="text-slate-600">{entry.toleranceDays} days</span></div>
                  </div>
                  {/* OQ-10: a rejected visit says who rejected it, when, at which step and why. */}
                  {entry.approvalStatus === 'REJECTED' && (
                    <div className="mt-2 pt-2 border-t border-red-100">
                      <span className="px-2 py-0.5 text-xs bg-red-50 text-red-700 rounded-full">Rejected</span>
                      <RejectionDetails entry={entry} formatDateTime={formatDateTime} />
                    </div>
                  )}
                  {exec && (
                    <div className="mt-2 pt-2 border-t border-slate-200 text-sm text-slate-500">
                      {exec.startedAt && <div>Started: {formatDateTime(exec.startedAt)}</div>}
                      {exec.completedAt && <div>Done: {formatDateTime(exec.completedAt)}</div>}
                      {exec.isWithinWindow === false && <span className="text-xs text-amber-600">Out of window</span>}
                    </div>
                  )}
                  {canStartPm && (isDue || isOverdue) && (
                    <button onClick={() => setStartFor({ id: entry.id, label: formatDay(entry.plannedDate) })} disabled={starting === entry.id}
                      className="mt-3 w-full py-2 bg-cyan-600 text-white rounded-lg text-sm hover:bg-cyan-500 disabled:opacity-50">
                      {starting === entry.id ? 'Starting...' : 'Start PM'}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}

      {startFor && (
        <DecisionRemarksDialog
          title="Start PM"
          description={`PM visit planned for ${startFor.label}.`}
          label="Reason"
          placeholder="Why is this PM task being started? (recorded in the audit trail)"
          confirmLabel={starting === startFor.id ? 'Starting...' : 'Confirm & start'}
          busy={starting === startFor.id}
          onCancel={() => setStartFor(null)}
          onConfirm={(reason) => startPm(startFor.id, reason)} />
      )}

      <ReauthDialog
        open={reauth.isOpen}
        password={reauth.password}
        error={reauth.error}
        isVerifying={reauth.isVerifying}
        onPasswordChange={reauth.setPassword}
        onConfirm={reauth.confirm}
        onCancel={() => { reauth.cancel(); setStarting(null); }}
        actionLabel={reauth.pendingActionLabel ?? 'Start PM Task'}
      />
    </div>
  );
}
