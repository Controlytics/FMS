/**
 * One FCR (Filter Cleaning Request) cleaning task, as My Tasks shows it — web
 * (routes/my-tasks) and tablet (mobile-wrapper) render THIS component, never a
 * copy (the 2026-10-01 rule: a second copy drifts).
 *
 * A task is one item of an OPEN request (open the moment it is raised since
 * 2026-12-05; acknowledged before): a FILTER, or an AHU whose covered filters
 * were frozen when the request opened. It shows per-filter progress (done / to
 * clean) and is done when every covered filter has an FCR-reason cleaning after
 * the request opened (server rule, modules/fcr/fcr-cycle.ts). The Clean action is
 * the caller's (web: fcrCleanPath; tablet: its own operations screen).
 */
import { useState } from 'react';
import { useDatetimeFormat } from '@/hooks/use-datetime-format';

export interface FcrTaskFilter {
  filterId: string;
  filterName: string;
  done: boolean;
  cleanedAt: string | null;
  /**
   * The place's filter was retired or deleted without a replacement after the
   * request opened: the place dropped out — not required, not counted ("Qty
   * follows the AHU", assets/filter-slots.ts).
   */
  retired?: boolean;
  /** This filter replaced the one covered when the request opened and inherited its place. */
  replacedFromId?: string | null;
  replacedFromName?: string | null;
}

export interface FcrTask {
  id: string;
  itemType: 'FILTER' | 'AHU';
  filterId: string | null;
  filterName: string | null;
  ahuId: string | null;
  ahuName: string | null;
  areaId: string | null;
  areaName: string | null;
  blockId: string | null;
  blockName: string | null;
  requestId: string;
  requestNumber: string;
  requestedByName: string | null;
  /** When it was requested; since 2026-12-05 also when it opened (no acknowledgement). */
  requestedAt?: string | null;
  requestRemarks: string | null;
  /**
   * Who acknowledged the request, and when: only a request from before
   * 2026-12-05 has these (approvedBy* is the older name of the same).
   */
  acknowledgedByName?: string | null;
  acknowledgedAt?: string | null;
  approvedByName: string | null;
  approvedAt: string | null;
  decisionRemarks?: string | null;
  completedAt: string | null;
  status: 'open' | 'done';
  progress: { done: number; total: number };
  filters: FcrTaskFilter[];
}

/** The task's title: the filter for a FILTER item, the AHU for an AHU item. */
export const fcrTaskTitle = (t: Pick<FcrTask, 'itemType' | 'filterName' | 'ahuName'>) =>
  (t.itemType === 'FILTER' ? (t.filterName ?? 'Filter') : (t.ahuName ?? 'AHU'));

/**
 * Where the WEB cleans an FCR task (D3): Filter Operations on its AHU (and the
 * filter, for a filter task) with the reason FCR chosen. The one builder: My
 * Tasks and the FCR page's Requests list both use it (the tablet opens its own
 * operations screen instead).
 */
export function fcrCleanPath(t: { ahuId?: string | null; itemType?: string | null; filterId?: string | null }): string {
  const qs = new URLSearchParams();
  if (t.ahuId) qs.set('ahuId', t.ahuId);
  if (t.itemType === 'FILTER' && t.filterId) qs.set('filterId', t.filterId);
  qs.set('reason', 'FCR');
  return `/filters?${qs.toString()}`;
}

export function FcrTaskCard({ task, onClean, canClean = true, defaultExpanded = false }: {
  task: FcrTask;
  /** Start cleaning this task (reason FCR). Omitted = no Clean button. */
  onClean?: (task: FcrTask) => void;
  /** FILTER_OPERATE (or Super Admin): without it the card says "View only". */
  canClean?: boolean;
  defaultExpanded?: boolean;
}) {
  const { formatDate, formatDateTime } = useDatetimeFormat();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const done = task.status === 'done';
  const pct = task.progress.total > 0 ? Math.round((task.progress.done / task.progress.total) * 100) : 0;
  const title = fcrTaskTitle(task);
  const detailsId = `fcr-task-${task.id}-filters`;

  return (
    <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-sm" data-testid="fcr-task-card" data-status={task.status}>
      <div className={`h-1.5 ${done ? 'bg-emerald-500' : 'bg-brand-600'}`} />
      <div className="p-4 sm:p-5">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div className="min-w-0 flex-1">
            {(task.blockName || task.areaName || (task.itemType === 'FILTER' && task.ahuName)) && (
              <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-400 mb-0.5 flex-wrap">
                {task.blockName && <span className="text-brand-700">{task.blockName}</span>}
                {task.blockName && task.areaName && <span className="text-slate-300">/</span>}
                {task.areaName && <span>{task.areaName}</span>}
                {task.itemType === 'FILTER' && task.ahuName && (<><span className="text-slate-300">/</span><span>{task.ahuName}</span></>)}
              </div>
            )}
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-base font-bold text-slate-800 break-words">{title}</h3>
              <span className="text-[11px] px-2 py-0.5 rounded-full border font-semibold bg-slate-50 text-slate-600 border-slate-200">
                {task.itemType === 'AHU' ? 'AHU task' : 'Filter task'}
              </span>
              <span className={`inline-flex items-center gap-1.5 text-xs px-2.5 py-0.5 rounded-full font-semibold border ${done
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                : 'bg-amber-50 text-amber-700 border-amber-200'}`} data-testid="fcr-task-status">
                <span className={`w-1.5 h-1.5 rounded-full ${done ? 'bg-emerald-500' : 'bg-amber-500'}`} />
                {done ? 'Done' : 'Open'}
              </span>
            </div>
            <div className="text-xs text-slate-500 mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-mono text-slate-600">{task.requestNumber}</span>
              {(task.acknowledgedAt ?? task.approvedAt) ? (
                <span>Acknowledged{(task.acknowledgedByName ?? task.approvedByName) ? ` by ${task.acknowledgedByName ?? task.approvedByName}` : ''} on {formatDate((task.acknowledgedAt ?? task.approvedAt)!)}</span>
              ) : task.requestedAt ? (
                <span>Requested on {formatDate(task.requestedAt)}</span>
              ) : null}
              <span data-testid="fcr-task-progress">{task.progress.done} of {task.progress.total} filter{task.progress.total === 1 ? '' : 's'} cleaned</span>
              {done && task.completedAt && <span>Completed {formatDateTime(task.completedAt)}</span>}
            </div>
            {task.requestRemarks && (
              <p className="mt-1.5 text-[12px] text-slate-600 break-words">
                <span className="font-semibold text-slate-500">Reason: </span>{task.requestRemarks}
                {task.requestedByName && <span className="text-slate-400"> · requested by {task.requestedByName}</span>}
              </p>
            )}
            {task.progress.total > 0 && (
              <div className="mt-2.5 h-1.5 bg-slate-100 rounded-full overflow-hidden max-w-md" aria-hidden="true">
                <div className={`h-full ${done ? 'bg-emerald-500' : 'bg-brand-600'}`} style={{ width: `${pct}%` }} />
              </div>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              aria-expanded={expanded}
              aria-controls={detailsId}
              aria-label={expanded ? `Hide filters of ${title}` : `Show filters of ${title}`}
              className="w-9 h-9 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:h-11 rounded-xl bg-slate-100 text-slate-500 hover:bg-slate-200 flex items-center justify-center"
            >
              <svg className={`w-4 h-4 transition-transform ${expanded ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
              </svg>
            </button>
            {done ? (
              <span className="inline-flex items-center gap-2 px-4 py-2.5 bg-emerald-50 border border-emerald-200 text-emerald-700 rounded-xl text-sm font-semibold">
                Completed
              </span>
            ) : !onClean ? null : !canClean ? (
              <span className="text-xs text-slate-400 italic">View only</span>
            ) : (
              <button
                type="button"
                onClick={() => onClean(task)}
                className="inline-flex items-center gap-2 px-4 py-2.5 [@media(pointer:coarse)]:py-3 text-white rounded-lg bg-brand-600 hover:bg-brand-700 text-sm font-semibold shadow-xs"
              >
                Clean
              </button>
            )}
          </div>
        </div>

        {expanded && (
          <div id={detailsId} className="mt-4 pt-4 border-t border-slate-100">
            {task.filters.length === 0 ? (
              <p className="text-xs text-slate-400 italic">No filters on this task.</p>
            ) : (
              <ul className="flex flex-wrap gap-2" aria-label={`Filters of ${title}`}>
                {task.filters.map((f) => (
                  <li
                    key={f.filterId}
                    className={`inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg border font-semibold ${f.retired
                      ? 'bg-slate-50 text-slate-500 border-slate-200'
                      : f.done
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-100'
                        : 'bg-amber-50 text-amber-700 border-amber-100'}`}
                    title={f.retired ? 'Retired or deleted without a replacement: not required' : f.cleanedAt ? `Cleaned ${formatDateTime(f.cleanedAt)}` : 'Not cleaned yet'}
                    data-testid="fcr-task-filter"
                  >
                    <span className={`w-1.5 h-1.5 rounded-full ${f.retired ? 'bg-slate-400' : f.done ? 'bg-emerald-500' : 'bg-amber-500'}`} />
                    {f.filterName}
                    {f.replacedFromName && <span className="font-normal">(replaced {f.replacedFromName})</span>}
                    <span className="text-[11px] opacity-70">· {f.retired ? 'Retired — not required' : f.done ? 'Done' : 'To clean'}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
