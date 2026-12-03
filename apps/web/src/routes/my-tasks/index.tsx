import { useEffect, useId, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import useSWR, { mutate } from 'swr';
import { useCan } from '@/hooks/use-can';
import { useAuth } from '@/hooks/use-auth';
import { FcrTaskCard, fcrTaskTitle, type FcrTask } from '@/components/fcr-task-card';
import { usePageSize } from '@/hooks/use-pagination-config';
import { useDatetimeFormat } from '@/hooks/use-datetime-format';
import { Pagination } from '@/components/ui/pagination';
import { DateRangeFilter } from '@/components/ui/date-range-filter';
import { PageHeader } from '@/components/ui/page-header';
import { StatCard } from '@/components/ui/stat-card';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { LoadError, loadFailure, refreshFailure, StaleDataNotice } from '@/components/ui/load-error';
import { isTaskTerminal, needsOverdueAck } from './task-rules';
import { OverdueAckDialog } from './overdue-ack-dialog';
import { useDateColumnFormat } from '@/lib/date-column';

interface FilterRow {
  filterId: string;
  filterName: string;
  status: 'pending' | 'cleaned_in_window' | 'in_progress' | 'skipped';
  lastCycleCompletedAt: string | null;
}

interface DeviationContext {
  deviationId: string;
  deviationNumber: string;
  status: 'OPEN' | 'ACKNOWLEDGED' | 'CLOSED';
  overdueDays: number;
  acknowledged: boolean;
  acknowledgedByName: string | null;
}

interface TaskRow {
  entryId: string;
  ahuId: string;
  ahuName: string;
  areaId: string | null;
  areaName: string | null;
  blockId: string | null;
  blockName: string | null;
  plannedDate: string;
  toleranceDays: number;
  windowStart: string;
  windowEnd: string;
  totalFilters: number;
  cleanedCount: number;
  overallStatus: 'pending' | 'in_progress' | 'complete' | 'overdue' | 'not_performed';
  // Present only when overallStatus is 'not_performed' — the visit was written
  // off with a reason at the start of a later cleaning.
  skippedAt?: string | null;
  skippedByName?: string | null;
  skipReason?: string | null;
  filters: FilterRow[];
  deviation?: DeviationContext | null;
}

interface DueResponse {
  tasks: TaskRow[];
  overdue: TaskRow[];
  settings: { showOverdueSeparately: boolean };
}

interface HierarchyNode {
  id: string;
  name: string;
  blockId?: string; // present on areas — links the area to its block
}

const STATUS_META: Record<TaskRow['overallStatus'], { label: string; bg: string; text: string; dot: string; border: string }> = {
  pending:     { label: 'Pending',     bg: 'bg-amber-50',    text: 'text-amber-700',    dot: 'bg-amber-500',    border: 'border-amber-200' },
  in_progress: { label: 'In Progress', bg: 'bg-cyan-50',     text: 'text-cyan-700',     dot: 'bg-cyan-500',     border: 'border-cyan-200' },
  complete:    { label: 'Completed',   bg: 'bg-emerald-50',  text: 'text-emerald-700',  dot: 'bg-emerald-500',  border: 'border-emerald-200' },
  overdue:     { label: 'Overdue',     bg: 'bg-rose-50',     text: 'text-rose-700',     dot: 'bg-rose-500',     border: 'border-rose-200' },
  // Written off with a reason at the start of a later cleaning. Amber, not
  // emerald: the visit is finished business but it did NOT happen, and a green
  // "Completed" badge on a PM nobody performed is a false record.
  not_performed: { label: 'Not Performed', bg: 'bg-amber-50', text: 'text-amber-800', dot: 'bg-amber-600', border: 'border-amber-300' },
};

const FILTER_STATUS_META: Record<FilterRow['status'], { label: string; cls: string; dot: string }> = {
  pending:           { label: 'Pending',  cls: 'bg-amber-50 text-amber-700 border-amber-100',   dot: 'bg-amber-500' },
  in_progress:       { label: 'Cleaning', cls: 'bg-cyan-50 text-cyan-700 border-cyan-100',       dot: 'bg-cyan-500' },
  skipped:           { label: 'Not Done', cls: 'bg-amber-50 text-amber-800 border-amber-200',     dot: 'bg-amber-600' },
  cleaned_in_window: { label: 'Done',     cls: 'bg-emerald-50 text-emerald-700 border-emerald-100', dot: 'bg-emerald-500' },
};

export function MyTasksPage() {
  const navigate = useNavigate();
  const can = useCan();
  const { user, isLoading: userLoading } = useAuth();
  const { formatDate, formatDateTime } = useDatetimeFormat();
  // Two kinds of task (2026-12-01): PM visits for PM roles, and approved filter
  // cleaning requests (FCR) for every role that can clean filters, Super Admin
  // included (operator decision D4). Each list is read only by a role that may
  // see it, so an FCR-only operator never calls the PM feed (it would 403).
  const isSuperAdmin = user?.role === 'SUPER_ADMIN';
  const perms = user?.permissions ?? [];
  const showPm = isSuperAdmin || ['PM_READ', 'PM_EXECUTE', 'PM_APPROVE'].some((p) => perms.includes(p));
  const showFcr = can('filters.operate');
  // Time-period filter (My Tasks). Empty = default "due now + overdue" view.
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const rangeQs = (() => {
    const qs = new URLSearchParams();
    if (from) qs.set('from', from);
    if (to) qs.set('to', to);
    const s = qs.toString();
    return s ? `?${s}` : '';
  })();
  const dueKey = `/api/pm-schedules/due${rangeQs}`;
  const { data, error, isLoading: pmLoading, mutate: reloadPm } = useSWR<DueResponse>(showPm ? dueKey : null, { refreshInterval: 30000 });
  const fcrKey = `/api/fcr/tasks${rangeQs}`;
  const { data: fcrData, error: fcrError, isLoading: fcrLoading, mutate: reloadFcr } = useSWR<{ tasks: FcrTask[] }>(showFcr ? fcrKey : null, { refreshInterval: 30000 });
  // Until the signed-in user is known neither list can be chosen: that is loading, not "nothing due".
  const isLoading = (!user && userLoading) || pmLoading || fcrLoading;
  // A failed read (nothing loaded) is an error with Retry, never "0 Due Now" /
  // "Nothing due right now" (2026-12-02, F-07). PM switched off is configuration,
  // not a failure: it keeps its own notice below.
  const pmDisabled = !!error && (((error as any).code ?? (error as any).response?.data?.error) === 'PM_DISABLED'
    || /pm scheduling module is not enabled/i.test(String((error as any).message ?? '')));
  const pmFailed = pmDisabled ? undefined : loadFailure(error, data);
  const fcrFailed = loadFailure(fcrError, fcrData);
  // A failed 30 s refresh keeps the tasks already shown (they are real) and says
  // they may be out of date: the banner used to show on ANY error, and dropping
  // it for "error with no data" alone would let a dead poll go quiet.
  const pmStale = pmDisabled ? undefined : refreshFailure(error, data);
  const fcrStale = refreshFailure(fcrError, fcrData);
  /** A stat tile's value: a dash, never a 0, when the PM read failed. */
  const tile = (n: number) => (pmFailed ? '—' : n);
  // Block / Area dropdowns list ALL active blocks/areas (not just those with a
  // due task), so the operator always sees the full set. /areas carries blockId
  // for the cascade. Tasks are still filtered by id against these. They need
  // ASSET_VIEW, which a PM role holds; an FCR-only operator gets the blocks and
  // areas of its own tasks instead of a 403.
  const { data: blocksData } = useSWR<{ data: HierarchyNode[] }>(showPm ? '/api/hierarchy/blocks' : null);
  const { data: areasData } = useSWR<{ data: HierarchyNode[] }>(showPm ? '/api/hierarchy/areas' : null);
  const fcrTasks = fcrData?.tasks ?? [];
  const allBlocks = useMemo<HierarchyNode[]>(() => {
    if (blocksData?.data) return blocksData.data;
    const m = new Map<string, HierarchyNode>();
    for (const t of fcrTasks) if (t.blockId && t.blockName) m.set(t.blockId, { id: t.blockId, name: t.blockName });
    return [...m.values()];
  }, [blocksData, fcrTasks]);
  const allAreas = useMemo<HierarchyNode[]>(() => {
    if (areasData?.data) return areasData.data;
    const m = new Map<string, HierarchyNode>();
    for (const t of fcrTasks) if (t.areaId && t.areaName) m.set(t.areaId, { id: t.areaId, name: t.areaName, blockId: t.blockId ?? undefined });
    return [...m.values()];
  }, [areasData, fcrTasks]);

  const [search, setSearch] = useState('');
  const [blockFilter, setBlockFilter] = useState(''); // block id
  const [areaFilter, setAreaFilter] = useState('');   // area id
  const [statusFilter, setStatusFilter] = useState<'' | TaskRow['overallStatus']>('');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  // Overdue acknowledge (password) dialog — shared with the tablet (OQ-06).
  const [ackTask, setAckTask] = useState<TaskRow | null>(null);

  const tasks = data?.tasks ?? [];
  const overdueTasks = data?.overdue ?? [];

  // Dropdown options: ALL active blocks; areas narrow to the selected block via
  // their blockId so the two dropdowns stay coherent. {value:id, label:name}.
  const blockOptions = useMemo(
    () => [...allBlocks].sort((a, b) => a.name.localeCompare(b.name)).map(b => ({ value: b.id, label: b.name })),
    [allBlocks],
  );
  const areaOptions = useMemo(
    () => allAreas
      .filter(a => !blockFilter || a.blockId === blockFilter)
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(a => ({ value: a.id, label: a.name })),
    [allAreas, blockFilter],
  );

  const applyFilters = (rows: TaskRow[]) => {
    const q = search.trim().toLowerCase();
    return rows.filter(t => {
      if (q && !(t.ahuName.toLowerCase().includes(q)
        || (t.blockName ?? '').toLowerCase().includes(q)
        || (t.areaName ?? '').toLowerCase().includes(q))) return false;
      if (blockFilter && t.blockId !== blockFilter) return false;
      if (areaFilter && t.areaId !== areaFilter) return false;
      if (statusFilter && t.overallStatus !== statusFilter) return false;
      return true;
    });
  };

  const filteredTasks = useMemo(() => applyFilters(tasks), [tasks, search, blockFilter, areaFilter, statusFilter]);
  const filteredOverdue = useMemo(() => applyFilters(overdueTasks), [overdueTasks, search, blockFilter, areaFilter, statusFilter]);
  // FCR tasks take the same search / block / area filters. Their status is open
  // or done: "Completed" shows the done ones, Pending / In Progress the open ones,
  // and the PM-only statuses (Overdue, Not Performed) none.
  const filteredFcr = useMemo(() => {
    const q = search.trim().toLowerCase();
    return fcrTasks.filter((t) => {
      if (q && ![fcrTaskTitle(t), t.ahuName ?? '', t.blockName ?? '', t.areaName ?? '', t.requestNumber].some((v) => v.toLowerCase().includes(q))) return false;
      if (blockFilter && t.blockId !== blockFilter) return false;
      if (areaFilter && t.areaId !== areaFilter) return false;
      if (statusFilter === 'complete') return t.status === 'done';
      if (statusFilter === 'pending' || statusFilter === 'in_progress') return t.status === 'open';
      if (statusFilter) return false;
      return true;
    });
  }, [fcrTasks, search, blockFilter, areaFilter, statusFilter]);
  const fcrOpenCount = fcrTasks.filter((t) => t.status === 'open').length;

  // Pagination — each list keeps its own page index (they render stacked, not tabbed),
  // but share a single rows-per-page selector. Reset both to page 1 when filters change.
  // The configured page size until the operator picks one (Config → Pagination).
  const [pageSize, setPageSize] = usePageSize();
  const [tasksPage, setTasksPage] = useState(1);
  const [overduePage, setOverduePage] = useState(1);
  useEffect(() => { setTasksPage(1); setOverduePage(1); }, [search, blockFilter, areaFilter, statusFilter, from, to]);
  const tasksTotalPages = Math.max(1, Math.ceil(filteredTasks.length / pageSize));
  const safeTasksPage = Math.min(tasksPage, tasksTotalPages);
  const pagedTasks = filteredTasks.slice((safeTasksPage - 1) * pageSize, safeTasksPage * pageSize);
  const overdueTotalPages = Math.max(1, Math.ceil(filteredOverdue.length / pageSize));
  const safeOverduePage = Math.min(overduePage, overdueTotalPages);
  const pagedOverdue = filteredOverdue.slice((safeOverduePage - 1) * pageSize, safeOverduePage * pageSize);

  const hasActiveFilters = !!(search || blockFilter || areaFilter || statusFilter || from || to);
  const clearFilters = () => { setSearch(''); setBlockFilter(''); setAreaFilter(''); setStatusFilter(''); setFrom(''); setTo(''); };

  // Stats are computed from the full dataset (not the search-filtered view)
  const stats = useMemo(() => {
    const now = Date.now();
    const startOfToday = new Date(new Date().setHours(0, 0, 0, 0)).getTime();
    const startOfWeek = startOfToday - 6 * 24 * 60 * 60 * 1000;
    let dueToday = 0, dueThisWeek = 0, completed = 0, notPerformed = 0;
    for (const t of tasks) {
      const planned = new Date(t.plannedDate).getTime();
      if (planned >= startOfToday && planned < startOfToday + 24 * 60 * 60 * 1000) dueToday++;
      if (planned >= startOfWeek && planned <= now + 3 * 24 * 60 * 60 * 1000) dueThisWeek++;
      if (t.overallStatus === 'complete') completed++;
      // 'not_performed' is deliberately NOT counted here — the Completed tile
      // would otherwise include PMs that never happened.
      else if (t.overallStatus === 'not_performed') notPerformed++;
    }
    return { dueToday, dueThisWeek, completed, notPerformed, overdue: overdueTasks.length };
  }, [tasks, overdueTasks]);

  const toggleExpand = (entryId: string) => {
    setExpanded(prev => {
      const next = new Set(prev);
      if (next.has(entryId)) next.delete(entryId);
      else next.add(entryId);
      return next;
    });
  };

  const goToOps = (task: TaskRow) => {
    navigate(`/filters?ahuId=${encodeURIComponent(task.ahuId)}`);
  };
  // An FCR task is cleaned with the FCR reason (D3): the operations page opens on
  // the AHU (and the filter, for a filter task) with that reason chosen.
  const cleanFcr = (t: FcrTask) => {
    const qs = new URLSearchParams();
    if (t.ahuId) qs.set('ahuId', t.ahuId);
    if (t.itemType === 'FILTER' && t.filterId) qs.set('filterId', t.filterId);
    qs.set('reason', 'FCR');
    navigate(`/filters?${qs.toString()}`);
  };

  const onPerform = (task: TaskRow) => {
    // Overdue + a still-unacknowledged deviation → require password confirmation
    // before letting the operator proceed to cleaning. Otherwise go straight.
    // The rule lives in task-rules.ts, shared with the tablet task list.
    if (needsOverdueAck(task)) {
      setAckTask(task);
      return;
    }
    goToOps(task);
  };

  return (
    <div className="p-6 space-y-6">
      {/* ─── Header ─── */}
      <PageHeader
        title="My Tasks"
        subtitle="AHUs due for cleaning per PM schedules, and acknowledged filter cleaning requests (FCR) — pick a period and status, or leave blank for what's due now"
        icon={<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />}
      />

      {/* ─── Stat Cards (PM visits) ─── */}
      {showPm && (
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <StatCard label="Due Now" value={tile(tasks.length)} icon={
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
        } />
        <StatCard label="Due Today" value={tile(stats.dueToday)} iconBg="bg-amber-50" iconColor="text-amber-600" icon={
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
        } />
        <StatCard label="Completed" value={tile(stats.completed)} iconBg="bg-emerald-50" iconColor="text-emerald-600" icon={
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
        } />
        <StatCard label="Overdue" value={tile(stats.overdue)} iconBg="bg-rose-50" iconColor="text-rose-600" icon={
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
        } />
      </div>
      )}

      {/* ─── Filter toolbar ─── */}
      <div className="bg-white border border-slate-200 rounded-xl shadow-xs p-4">
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex flex-col gap-1 flex-1 min-w-[220px]">
            <label htmlFor="my-tasks-search" className="text-xs font-semibold text-slate-500">Search</label>
            <div className="relative">
              <svg className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
              </svg>
              <Input
                id="my-tasks-search"
                type="text"
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="AHU, block or area…"
                className="h-11 pl-10"
              />
            </div>
          </div>

          <FilterSelect label="Block" value={blockFilter} options={blockOptions} allLabel="All blocks"
            onChange={(v) => { setBlockFilter(v); setAreaFilter(''); }} />
          <FilterSelect label="Area" value={areaFilter} options={areaOptions} allLabel="All areas"
            onChange={setAreaFilter} />

          <DateRangeFilter
            label="Date range"
            size="lg"
            from={from}
            to={to}
            onFromChange={setFrom}
            onToChange={setTo}
            fromAriaLabel="Tasks from date"
            toAriaLabel="Tasks to date"
          />

          <div className="flex flex-col gap-1 min-w-[150px]">
            <label htmlFor="my-tasks-status" className="text-xs font-semibold text-slate-500">Status</label>
            <Select id="my-tasks-status" className="h-11" value={statusFilter} onChange={e => setStatusFilter(e.target.value as any)}>
              <option value="">All</option>
              <option value="pending">Pending</option>
              <option value="overdue">Overdue</option>
              <option value="complete">Completed</option>
              <option value="not_performed">Not Performed</option>
              <option value="in_progress">In Progress</option>
            </Select>
          </div>

          {hasActiveFilters && (
            <button onClick={clearFilters}
              className="h-11 px-4 rounded-lg text-sm font-semibold text-slate-500 border border-slate-200 hover:bg-slate-50 transition-colors">
              Clear
            </button>
          )}
        </div>
        <div className="mt-3 text-xs text-slate-400">
          Showing <span className="font-semibold text-slate-600">{filteredTasks.length + filteredOverdue.length + filteredFcr.length}</span>
          {' '}of {tasks.length + overdueTasks.length + fcrTasks.length} task{tasks.length + overdueTasks.length + fcrTasks.length === 1 ? '' : 's'}
          {hasActiveFilters && <span className="text-cyan-600"> · filtered</span>}
          {(pmFailed || fcrFailed) && <span className="text-rose-600"> · some tasks could not be loaded</span>}
        </div>
      </div>

      {/* ─── Error ─── */}
      {pmDisabled && (
        <div className="bg-amber-50 border border-amber-200 text-amber-800 rounded-xl p-4 text-sm">
          Preventive Maintenance scheduling is disabled. Enable it in Configuration → PM Schedule Settings to start receiving tasks.
        </div>
      )}

      {pmFailed && (
        <div className="bg-white border border-rose-200 rounded-xl">
          <LoadError compact error={pmFailed} onRetry={() => reloadPm()} what="the PM tasks" />
        </div>
      )}

      {fcrFailed && (
        <div className="bg-white border border-rose-200 rounded-xl">
          <LoadError compact error={fcrFailed} onRetry={() => reloadFcr()} what="the filter cleaning request tasks" />
        </div>
      )}

      {pmStale && <StaleDataNotice error={pmStale} onRetry={() => reloadPm()} what="the PM tasks" />}
      {fcrStale && <StaleDataNotice error={fcrStale} onRetry={() => reloadFcr()} what="the filter cleaning request tasks" />}

      {/* ─── Loading skeleton ─── */}
      {isLoading && !data && !fcrData && (
        <div className="space-y-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="bg-white border border-slate-200 rounded-2xl h-28 animate-pulse" />
          ))}
        </div>
      )}

      {/* ─── Main tasks list ─── */}
      {/* Never beside a failed read: "Nothing due" is a claim about data that did not load. */}
      {!isLoading && !pmFailed && !fcrFailed && filteredTasks.length === 0 && filteredOverdue.length === 0 && filteredFcr.length === 0 && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs">
          <div className="p-16 text-center">
            <div className="w-16 h-16 mx-auto mb-4 rounded-2xl bg-brand-50 flex items-center justify-center">
              <svg className="w-8 h-8 text-brand-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M5 13l4 4L19 7" />
              </svg>
            </div>
            <p className="text-slate-700 font-semibold">{hasActiveFilters ? 'No matching tasks' : 'Nothing due right now'}</p>
            <p className="text-sm text-slate-400 mt-1">
              {hasActiveFilters
                ? 'Try adjusting or clearing the filters'
                : 'Tasks will appear here when today falls inside a scheduled tolerance window'}
            </p>
          </div>
        </div>
      )}

      {filteredTasks.length > 0 && (
        <div className="space-y-3">
          {pagedTasks.map(task => (
            <TaskCard
              key={task.entryId}
              task={task}
              expanded={expanded.has(task.entryId)}
              onToggle={() => toggleExpand(task.entryId)}
              onPerform={() => onPerform(task)}
              canPerform={can('my_tasks.perform')}
              formatDate={formatDate}
              formatDateTime={formatDateTime}
            />
          ))}
          <div className="bg-white border border-slate-200 rounded-2xl shadow-sm">
            <Pagination
              page={safeTasksPage}
              pageSize={pageSize}
              totalItems={filteredTasks.length}
              onPageChange={setTasksPage}
              onPageSizeChange={setPageSize}
            />
          </div>
        </div>
      )}

      {/* ─── Overdue section ─── */}
      {filteredOverdue.length > 0 && (
        <div className="space-y-3">
          <div className="flex items-center gap-2 mt-8">
            <svg className="w-5 h-5 text-rose-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
            <h2 className="text-base font-bold text-slate-800">Overdue</h2>
            <span className="text-xs text-slate-500">
              ({filteredOverdue.length} AHU{filteredOverdue.length === 1 ? '' : 's'} past window without completion)
            </span>
          </div>
          {pagedOverdue.map(task => (
            <TaskCard
              key={task.entryId}
              task={task}
              expanded={expanded.has(task.entryId)}
              onToggle={() => toggleExpand(task.entryId)}
              onPerform={() => onPerform(task)}
              canPerform={can('my_tasks.perform')}
              formatDate={formatDate}
              formatDateTime={formatDateTime}
            />
          ))}
          <div className="bg-white border border-slate-200 rounded-2xl shadow-sm">
            <Pagination
              page={safeOverduePage}
              pageSize={pageSize}
              totalItems={filteredOverdue.length}
              onPageChange={setOverduePage}
              onPageSizeChange={setPageSize}
            />
          </div>
        </div>
      )}

      {/* ─── FCR: acknowledged filter cleaning requests (2026-12-01; acknowledge since 12-03) ─── */}
      {showFcr && filteredFcr.length > 0 && (
        <section className="space-y-3" aria-labelledby="my-tasks-fcr-heading" data-testid="my-tasks-fcr">
          <div className="flex items-center gap-2 mt-8 flex-wrap">
            <h2 id="my-tasks-fcr-heading" className="text-base font-bold text-slate-800">Filter cleaning requests (FCR)</h2>
            <span className="text-xs text-slate-500">
              ({fcrOpenCount} open · {fcrTasks.length - fcrOpenCount} done; clean with the FCR reason)
            </span>
          </div>
          {filteredFcr.map((t) => (
            <FcrTaskCard key={t.id} task={t} onClean={cleanFcr} canClean={can('filters.operate')} />
          ))}
        </section>
      )}

      {/* ─── Overdue acknowledge (password) dialog ─── */}
      {ackTask && ackTask.deviation && (
        <OverdueAckDialog
          task={{ ahuName: ackTask.ahuName, totalFilters: ackTask.totalFilters, deviation: ackTask.deviation }}
          // Phase 5C: Confirm gated on my_tasks.acknowledge (gate: PM_READ).
          canConfirm={can('my_tasks.acknowledge')}
          onCancel={() => setAckTask(null)}
          onAcknowledged={async () => {
            await mutate(dueKey);
            const task = ackTask;
            setAckTask(null);
            goToOps(task);
          }}
        />
      )}
    </div>
  );
}

// ─── Task Card ───────────────────────────────────────────

export function TaskCard({ task, expanded, onToggle, onPerform, canPerform = true, formatDate, formatDateTime }: {
  task: TaskRow;
  expanded: boolean;
  onToggle: () => void;
  onPerform: () => void;
  /** Audit 2026-09-24 (web F4): Perform needs PM_EXECUTE — hidden for view-only roles instead of a 403 after the password. */
  canPerform?: boolean;
  formatDate: (d: string | Date) => string;
  formatDateTime: (d: string | Date) => string;
}) {
  const meta = STATUS_META[task.overallStatus];
  // planned date + window are DATE columns: their own calendar day, never the
  // configured zone's reading of UTC midnight (a day early west of UTC; A14).
  const { formatDateColumn } = useDateColumnFormat();
  const progressPct = task.totalFilters > 0 ? Math.round((task.cleanedCount / task.totalFilters) * 100) : 0;

  return (
    <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-sm hover:shadow-md transition-shadow">
      <div className={`h-1.5 bg-gradient-to-r ${
        task.overallStatus === 'overdue' ? 'from-rose-400 to-rose-500'
        : task.overallStatus === 'complete' ? 'from-emerald-400 to-emerald-500'
        : 'from-teal-400 to-cyan-500'
      }`} />
      <div className="p-5">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div className="flex items-start gap-3 min-w-0 flex-1">
            <div className="w-11 h-11 rounded-xl bg-slate-100 flex items-center justify-center shrink-0">
              <svg className="w-5 h-5 text-slate-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 7h16M4 12h16m-7 5h7" />
              </svg>
            </div>
            <div className="min-w-0 flex-1">
              {(task.blockName || task.areaName) && (
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-400 mb-0.5 truncate">
                  {task.blockName && <span className="text-cyan-600">{task.blockName}</span>}
                  {task.blockName && task.areaName && <span className="text-slate-300">/</span>}
                  {task.areaName && <span>{task.areaName}</span>}
                </div>
              )}
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-base font-bold text-slate-800 truncate">{task.ahuName}</h3>
                <span className={`inline-flex items-center gap-1.5 text-xs px-2.5 py-0.5 rounded-full font-semibold ${meta.bg} ${meta.text} border ${meta.border}`}>
                  <span className={`w-1.5 h-1.5 rounded-full ${meta.dot}`} />
                  {meta.label}
                </span>
                {task.deviation && task.deviation.status !== 'CLOSED' && task.overallStatus !== 'complete' && (
                  <span className="inline-flex items-center gap-1 text-xs px-2.5 py-0.5 rounded-full font-semibold bg-rose-50 text-rose-700 border border-rose-200"
                    title={`Deviation ${task.deviation.deviationNumber}`}>
                    Overdue by {task.deviation.overdueDays} day{task.deviation.overdueDays === 1 ? '' : 's'}
                  </span>
                )}
                {task.deviation?.acknowledged && (
                  <span className="inline-flex items-center gap-1 text-xs px-2.5 py-0.5 rounded-full font-semibold bg-amber-50 text-amber-700 border border-amber-200"
                    title={task.deviation.acknowledgedByName ? `Acknowledged by ${task.deviation.acknowledgedByName}` : 'Acknowledged'}>
                    <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                    Acknowledged
                  </span>
                )}
              </div>
              <div className="text-xs text-slate-500 mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>Scheduled: <strong className="text-slate-700">{formatDateColumn(task.plannedDate)}</strong></span>
                <span>·</span>
                <span>Window: {formatDateColumn(task.windowStart)} → {formatDateColumn(task.windowEnd)}</span>
                <span>·</span>
                <span>{task.cleanedCount}/{task.totalFilters} cleaned</span>
              </div>
              {/* The reason is the whole value of a written-off task: an auditor
                  asking "why was the April PM not done?" reads it here. */}
              {task.overallStatus === 'not_performed' && task.skipReason && (
                <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-900">
                  <span className="font-semibold">Not performed — </span>
                  {task.skipReason}
                  {task.skippedByName && (
                    <span className="text-amber-700">
                      {' '}· recorded by {task.skippedByName}
                      {task.skippedAt ? ` on ${formatDate(task.skippedAt)}` : ''}
                    </span>
                  )}
                </div>
              )}
              {task.totalFilters > 0 && (
                <div className="mt-2.5 h-1.5 bg-slate-100 rounded-full overflow-hidden max-w-md">
                  <div
                    className="h-full transition-all"
                    style={{ width: `${progressPct}%`, backgroundImage: 'linear-gradient(to right, var(--theme-gradient-from), var(--theme-gradient-to))' }}
                  />
                </div>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={onToggle}
              className="w-9 h-9 rounded-xl bg-slate-100 text-slate-500 hover:bg-slate-200 flex items-center justify-center transition-colors"
              aria-label={expanded ? 'Collapse' : 'Expand'}
            >
              <svg className={`w-4 h-4 transition-transform ${expanded ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
              </svg>
            </button>
            {task.overallStatus === 'complete' ? (
              <div className="inline-flex items-center gap-2 px-4 py-2.5 bg-emerald-50 border border-emerald-200 text-emerald-700 rounded-xl text-sm font-semibold">
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
                </svg>
                Completed
              </div>
            ) : isTaskTerminal(task.overallStatus) ? (
              // OQ-13: a written-off visit is TERMINAL. Offering Perform here
              // invited a cleaning "for" a visit already recorded as not done.
              <div className="inline-flex items-center gap-2 px-4 py-2.5 bg-amber-50 border border-amber-300 text-amber-800 rounded-xl text-sm font-semibold">
                Not performed
              </div>
            ) : !canPerform ? (
              <span className="text-xs text-slate-400 italic">View only</span>
            ) : (
              <button
                onClick={onPerform}
                className="inline-flex items-center gap-2 px-4 py-2.5 text-white rounded-lg bg-brand-600 hover:bg-brand-700 text-sm font-semibold shadow-xs transition-colors"
              >
                Perform
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M14 5l7 7m0 0l-7 7m7-7H3" />
                </svg>
              </button>
            )}
          </div>
        </div>

        {expanded && (
          <div className="mt-5 pt-5 border-t border-slate-100">
            {task.filters.length === 0 ? (
              <p className="text-xs text-slate-400 italic">This AHU has no active child filters.</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {task.filters.map(f => {
                  const fMeta = FILTER_STATUS_META[f.status];
                  return (
                    <span
                      key={f.filterId}
                      className={`inline-flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg border font-semibold ${fMeta.cls}`}
                      title={f.lastCycleCompletedAt ? `Last cycle: ${formatDateTime(f.lastCycleCompletedAt)}` : 'No cycles yet'}
                    >
                      <span className={`w-1.5 h-1.5 rounded-full ${fMeta.dot}`} />
                      {f.filterName}
                      <span className="text-[11px] opacity-70">· {fMeta.label}</span>
                    </span>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Filter dropdown helper ──────────────────────────────

function FilterSelect({ label, value, options, allLabel, onChange }: {
  label: string; value: string; options: { value: string; label: string }[]; allLabel: string; onChange: (v: string) => void;
}) {
  // The label names the select (3d): it used to sit beside it unassociated.
  const id = useId();
  return (
    <div className="flex flex-col gap-1 min-w-[160px]">
      <label htmlFor={id} className="text-xs font-semibold text-slate-500">{label}</label>
      <Select id={id} className="h-11" value={value} onChange={e => onChange(e.target.value)}>
        <option value="">{allLabel}</option>
        {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </Select>
    </div>
  );
}
