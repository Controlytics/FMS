/**
 * FCR — Filter Cleaning Request (operator 2026-12-01, tasks/AHU-ONOFF-AND-FCR-PLAN.md).
 *
 * One role REQUESTS cleaning of AHUs (all their filters) or single filters. Since
 * 2026-12-05 (operator: "for fcr also same process", no step between the request
 * and the work) the request is OPEN at once: each item is a task in My Tasks,
 * done when every covered filter has a completed FCR-reason cleaning, and the
 * receiving roles are notified (the notification opens the Requests tab). The
 * stored status of an open request is APPROVED (acknowledged 2026-12-03 ..
 * 2026-12-04, approved before).
 *
 *  - Request tab: Block -> Area -> AHU -> Filter dropdowns; select AHUs or
 *    filters (single or bulk), then "Request cleaning" with mandatory remarks
 *    (re-auth REQUEST_FCR). An AHU's own filters are covered by the AHU, so they
 *    cannot be selected beside it; a filter that already has an open FCR is left
 *    out and named in the dialog.
 *  - Requests tab (the history too, opens on All): per request its status (Open /
 *    Done / Rejected) and its cleaning (done / total filters); each open item has
 *    Clean (web: Filter Operations with the reason FCR, fcrCleanPath; the tablet
 *    passes onCleanItem); a status filter and a time period; Reject, single and
 *    bulk, with mandatory remarks (re-auth REJECT_FCR) while the cleaning has not
 *    started (the server refuses after: FCR_CLEANING_STARTED); PDF / Excel export.
 *    A request still waiting from before 2026-12-05 (PENDING) is opened with
 *    "Open for cleaning" (the old acknowledge, re-auth APPROVE_FCR).
 *  - `?tab=requests` (or `initialTab`, the tablet) opens on the Requests tab: a
 *    request notification lands there.
 *
 * Who may act: the page permission (useCan on the tree node) AND the role set on
 * Config -> Role Assignments (`fcr-approval`); empty = Super Admin only.
 *
 * The dropdowns come from GET /api/fcr/scope (FCR_VIEW), never the hierarchy's
 * ASSET_VIEW, so a requester with the FCR permissions alone sees them.
 */
import { useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import useSWR, { mutate as globalMutate } from 'swr';
import type { ReportExportName } from '@digilog/shared';
import { useAuth } from '@/hooks/use-auth';
import { useCan } from '@/hooks/use-can';
import { useToast } from '@/hooks/use-toast';
import { useReauth } from '@/hooks/use-reauth';
import { useDatetimeFormat } from '@/hooks/use-datetime-format';
import { useExportLimit } from '@/hooks/use-export-limit';
import { useReportLabels } from '@/hooks/use-report-labels';
import { usePageSize } from '@/hooks/use-pagination-config';
import { api } from '@/lib/api-client';
import { ReauthPrompt } from '@/components/reauth-prompt';
import { PageHeader } from '@/components/ui/page-header';
import { Button } from '@/components/ui/button';
import { Pagination } from '@/components/ui/pagination';
import { DateRangeFilter } from '@/components/ui/date-range-filter';
import { ExportMenu } from '@/components/ExportMenu';
import { fcrCleanPath, type FcrTask } from '@/components/fcr-task-card';
import {
  RequestStatusChip, RemarksActionDialog, workflowRoleAllows, requestStatusLabel, isOwnRequest, rowsOf, uniqueOptions,
  LabeledSelect, TabBar, StatusFilter, refusalText, requestsQuery, useRequestHistoryExport, CHECKBOX_CLS, EXPORT_BUTTON_CLS, LIST_LIMIT_MAX,
  usePublishBack, type OverlayBackRef,
} from '@/components/request-workflow';

// ── API shapes (modules/fcr as built by SCHEDULES, 2026-12-01) ──────────────
export interface FcrScopeAhu {
  id: string;
  name: string;
  areaId: string | null;
  areaName: string | null;
  blockId: string | null;
  blockName: string | null;
  runningState?: 'ON' | 'OFF';
  /** The AHU already has an open AHU item (open and not done, or waiting from before 2026-12-05). */
  openFcr?: boolean;
}
export interface FcrScopeFilter {
  id: string;
  name: string;
  ahuId: string | null;
  /** Already covered by an open, not-done FCR item (a waiting AHU item from before 2026-12-05 marks all its filters). */
  openFcr?: boolean;
}
export interface FcrProgress { done: number; total: number }
export interface FcrItem {
  id: string;
  type?: 'FILTER' | 'AHU';
  itemType?: 'FILTER' | 'AHU';
  filterId?: string | null;
  filterName?: string | null;
  ahuId?: string | null;
  ahuName?: string | null;
  areaId?: string | null;
  areaName?: string | null;
  blockId?: string | null;
  blockName?: string | null;
  coveredFilterIds?: string[];
  completedAt?: string | null;
  /** FILTERS cleaned of the filters this item covers; total 0 while a request from before 2026-12-05 waits. */
  progress?: FcrProgress | null;
  /** An FCR cleaning for this item is running now. */
  cleaningRunning?: boolean;
  filters?: Array<{ filterId: string; filterName?: string | null; done?: boolean; cleanedAt?: string | null; retired?: boolean }>;
}
export interface FcrRequest {
  id: string;
  requestNumber?: string | null;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'COMPLETED';
  requestedBy?: string | null;
  requestedByName?: string | null;
  requestRemarks?: string | null;
  requestedAt: string;
  decidedBy?: string | null;
  decidedByName?: string | null;
  decisionRemarks?: string | null;
  decidedAt?: string | null;
  completedAt?: string | null;
  superAdminExempt?: boolean;
  /** When it opened for cleaning: its request time (acknowledgement time before 2026-12-05); null while waiting or rejected. */
  openedAt?: string | null;
  /** An open request whose cleaning has started (running, or a filter done): it can no longer be rejected. */
  cleaningStarted?: boolean;
  /** ITEMS done of the request's items. */
  progress?: FcrProgress | null;
  items?: FcrItem[];
}

/** The server's report-export name (shared REPORT_EXPORT_ACTIONS -> EXPORT_FCR_REQUESTS). */
const REPORT_NAME: ReportExportName = 'FCR Requests';
const REPORT_KEY = 'fcr-requests';
const LIST_BASE = '/api/fcr/requests';
export const FCR_REQUEST_REPORT_COLS = [
  'sNo', 'requestNumber', 'items', 'progress', 'status', 'requestedBy', 'requestedAt', 'requestRemarks', 'decidedBy', 'decidedAt', 'decisionRemarks',
] as const;

const itemType = (i: FcrItem) => i.type ?? i.itemType ?? (i.filterId ? 'FILTER' : 'AHU');

/** "AHU-01 (whole AHU)" / "F-0001 (AHU-01)": what one item covers, in words. */
export function fcrItemLabel(i: FcrItem): string {
  if (itemType(i) === 'AHU') return `${i.ahuName ?? i.ahuId ?? 'AHU'} (whole AHU)`;
  const f = i.filterName ?? i.filterId ?? 'Filter';
  return i.ahuName ? `${f} (${i.ahuName})` : f;
}

/**
 * A request's progress, once it is open (what it covers is frozen then): FILTERS
 * cleaned of the filters covered (the sum of its items), and ITEMS done of its
 * items (the request's own `progress`). Null while a request from before
 * 2026-12-05 waits, or after a rejection.
 */
export function fcrProgress(r: FcrRequest): { filters: FcrProgress | null; items: FcrProgress | null } | null {
  if (r.status !== 'APPROVED' && r.status !== 'COMPLETED') return null;
  const withProgress = (r.items ?? []).filter((i) => i.progress);
  const filters = withProgress.length > 0
    ? withProgress.reduce((acc, i) => ({ done: acc.done + (i.progress!.done ?? 0), total: acc.total + (i.progress!.total ?? 0) }), { done: 0, total: 0 })
    : null;
  const items = r.progress ?? null;
  return filters || items ? { filters, items } : null;
}

/** "2 / 5 filters, 1 / 2 items" (items only when the request has more than one). */
export function fcrProgressText(r: FcrRequest): string {
  const p = fcrProgress(r);
  if (!p) return '-';
  const parts: string[] = [];
  if (p.filters) parts.push(`${p.filters.done} / ${p.filters.total} filters`);
  if (p.items && (!p.filters || p.items.total > 1)) parts.push(`${p.items.done} / ${p.items.total} items`);
  return parts.join(', ') || '-';
}

/** The day the acknowledgement step ended (operator 2026-12-05): a request raised before it may still wait. */
const WAITING_LABEL = 'Waiting (raised before 5 Dec 2026)';

/**
 * A request's status in words. APPROVED is the stored code of an OPEN request
 * (cleaning to do, in My Tasks); PENDING only a request from before 2026-12-05
 * that is still waiting for the acknowledgement it was raised under.
 */
export function fcrStatusLabel(status: string | null | undefined): string {
  if (status === 'APPROVED') return 'Open';
  if (status === 'COMPLETED') return 'Done';
  if (status === 'REJECTED') return 'Rejected';
  if (status === 'PENDING') return WAITING_LABEL;
  return status || '-';
}

/** Is the cleaning done? Only an open request has cleaning to do. */
export function fcrCleaningLabel(r: FcrRequest): string {
  const p = fcrProgressText(r);
  if (r.status === 'COMPLETED') return p === '-' ? 'Done' : `Done, ${p}`;
  if (r.status === 'APPROVED') return p === '-' ? 'Not done' : `Not done, ${p}`;
  if (r.status === 'PENDING') return 'Not started (waiting)';
  return '-';
}

/** One item of a request as a My Tasks task: what the Clean action opens (web path / tablet screen). */
export function fcrTaskOf(r: FcrRequest, i: FcrItem): FcrTask {
  return {
    id: i.id, itemType: itemType(i), filterId: i.filterId ?? null, filterName: i.filterName ?? null,
    ahuId: i.ahuId ?? null, ahuName: i.ahuName ?? null, areaId: i.areaId ?? null, areaName: i.areaName ?? null,
    blockId: i.blockId ?? null, blockName: i.blockName ?? null,
    requestId: r.id, requestNumber: r.requestNumber ?? '', requestedByName: r.requestedByName ?? null,
    requestedAt: r.requestedAt, requestRemarks: r.requestRemarks ?? null,
    approvedByName: r.decidedByName ?? null, approvedAt: r.decidedAt ?? null,
    completedAt: i.completedAt ?? null,
    status: i.completedAt ? 'done' : 'open',
    progress: { done: i.progress?.done ?? 0, total: i.progress?.total ?? 0 },
    filters: (i.filters ?? []).map((f) => ({ filterId: f.filterId, filterName: f.filterName ?? f.filterId, done: !!f.done, cleanedAt: f.cleanedAt ?? null, retired: f.retired })),
  };
}

/** An item of an OPEN request with filters still to clean: it offers Clean. */
export const fcrItemCleanable = (r: Pick<FcrRequest, 'status'>, i: FcrItem) =>
  r.status === 'APPROVED' && !i.completedAt && !!i.progress && i.progress.total > i.progress.done;

/** One export row per request, in FCR_REQUEST_REPORT_COLS order; every item named, remarks in full. */
export function fcrRequestReportRows(items: FcrRequest[], formatDateTime: (s: string) => string): string[][] {
  return items.map((r, i) => [
    String(i + 1),
    r.requestNumber ?? '-',
    (r.items ?? []).map(fcrItemLabel).join('; ') || '-',
    fcrCleaningLabel(r),
    fcrStatusLabel(r.status),
    r.requestedByName ?? '-',
    r.requestedAt ? formatDateTime(r.requestedAt) : '-',
    r.requestRemarks?.trim() || '-',
    r.decidedByName ?? '-',
    r.decidedAt ? formatDateTime(r.decidedAt) : '-',
    r.decisionRemarks?.trim() || '-',
  ]);
}

/**
 * What a Request-cleaning click sends: every selected AHU that has filters and
 * no open AHU request, and every selected filter that is neither covered by a
 * selected AHU nor already in an open FCR. The rest is returned so the dialog
 * can name it (the server would refuse it: FCR_AHU_EMPTY / FCR_ALREADY_OPEN).
 */
export function buildFcrItems(
  ahuIds: Iterable<string>,
  filterIds: Iterable<string>,
  filters: FcrScopeFilter[],
  ahus: FcrScopeAhu[],
): {
  items: Array<{ type: 'AHU'; ahuId: string } | { type: 'FILTER'; filterId: string }>;
  ahus: FcrScopeAhu[];
  filters: FcrScopeFilter[];
  coveredByAhu: FcrScopeFilter[];
  alreadyOpen: FcrScopeFilter[];
  ahusAlreadyOpen: FcrScopeAhu[];
  ahusEmpty: FcrScopeAhu[];
} {
  const ahuById = new Map(ahus.map((a) => [a.id, a]));
  const filterById = new Map(filters.map((f) => [f.id, f]));
  const counted = new Set(filters.map((f) => f.ahuId).filter(Boolean));
  const picked = [...new Set(ahuIds)].map((id) => ahuById.get(id)).filter((a): a is FcrScopeAhu => !!a);
  const ahusAlreadyOpen = picked.filter((a) => a.openFcr);
  const ahusEmpty = picked.filter((a) => !a.openFcr && !counted.has(a.id));
  const chosenAhus = picked.filter((a) => !a.openFcr && counted.has(a.id));
  // A filter is covered by any AHU the operator picked, even one left out:
  // asking for it separately would still duplicate that AHU's open request.
  const ahuSet = new Set(picked.map((a) => a.id));
  const chosenFilters: FcrScopeFilter[] = [];
  const coveredByAhu: FcrScopeFilter[] = [];
  const alreadyOpen: FcrScopeFilter[] = [];
  for (const id of filterIds) {
    const f = filterById.get(id);
    if (!f) continue;
    if (f.ahuId && ahuSet.has(f.ahuId)) coveredByAhu.push(f);
    else if (f.openFcr) alreadyOpen.push(f);
    else chosenFilters.push(f);
  }
  return {
    items: [
      ...chosenAhus.map((a) => ({ type: 'AHU' as const, ahuId: a.id })),
      ...chosenFilters.map((f) => ({ type: 'FILTER' as const, filterId: f.id })),
    ],
    ahus: chosenAhus,
    filters: chosenFilters,
    coveredByAhu,
    alreadyOpen,
    ahusAlreadyOpen,
    ahusEmpty,
  };
}

/** What the dialog names as not sent, and why. */
function leftOut(plan: ReturnType<typeof buildFcrItems>): string[] {
  return [
    ...plan.ahusAlreadyOpen.map((a) => `${a.name} (already in an open FCR)`),
    ...plan.ahusEmpty.map((a) => `${a.name} (no filters)`),
    ...plan.coveredByAhu.map((f) => `${f.name} (covered by its AHU)`),
    ...plan.alreadyOpen.map((f) => `${f.name} (already in an open FCR)`),
  ];
}

type Reauth = ReturnType<typeof useReauth>;
type Toast = ReturnType<typeof useToast>['toast'];
type Me = { id?: string; username?: string } | null | undefined;

/** Every SWR key this page reads, refreshed after a request or a decision. */
const refreshAll = () => globalMutate((key) => typeof key === 'string' && key.startsWith('/api/fcr/'));

export type FcrTab = 'request' | 'requests';

export interface FcrPageProps {
  /** Tablet only: the /m wrapper's Android-back hook (see usePublishBack). */
  overlayBackRef?: OverlayBackRef;
  /** The tab to open on (the tablet's notification); the web reads `?tab=requests`. */
  initialTab?: FcrTab;
  /**
   * Tablet only: clean one open item on the tablet's operations screen (the
   * wrapper's cleanFcrTask, as My Tasks does). The web opens Filter Operations
   * (fcrCleanPath).
   */
  onCleanItem?: (task: FcrTask) => void;
}

/** `?tab=requests` in the address → the Requests tab (read once, at mount). */
function tabFromAddress(): FcrTab {
  if (typeof window === 'undefined') return 'request';
  return new URLSearchParams(window.location.search).get('tab') === 'requests' ? 'requests' : 'request';
}

export function FcrPage({ overlayBackRef, initialTab, onCleanItem }: FcrPageProps = {}) {
  const { user } = useAuth();
  const can = useCan();
  const navigate = useNavigate();
  const reauth = useReauth();
  const { toast } = useToast();
  const { formatDateTime, formatInputDate } = useDatetimeFormat();
  const { data: cfg } = useSWR<{ requestRoles?: string[]; approveRoles?: string[] }>('/api/config/fcr-approval/current');
  const canRequest = can('fcr.request') && workflowRoleAllows(user?.role, cfg?.requestRoles);
  // The receiving roles: notified, and may reject a request before its cleaning starts.
  const canReject = can('fcr.approve') && workflowRoleAllows(user?.role, cfg?.approveRoles);
  // Cleaning is My Tasks' rule (FILTER_OPERATE), not the FCR role's.
  const canClean = can('filters.operate');
  const cleanItem = onCleanItem ?? ((t: FcrTask) => navigate(fcrCleanPath(t)));
  const [tab, setTab] = useState<FcrTab>(() => initialTab ?? tabFromAddress());
  // Tablet: Android back closes the password prompt, then the open view's dialog.
  const viewBack = useRef<(() => boolean) | null>(null);
  usePublishBack(overlayBackRef, () => {
    if (reauth.isOpen) { reauth.cancel(); return true; }
    return viewBack.current?.() ?? false;
  });

  return (
    <div className="space-y-5 p-4 sm:p-6">
      <ReauthPrompt reauth={reauth} actionLabel="Confirm" />
      <PageHeader
        title="FCR"
        subtitle="Filter Cleaning Requests: request cleaning of AHUs or filters. The cleaning goes to My Tasks at once."
        icon={<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />}
      />
      <TabBar label="FCR views" value={tab} onChange={setTab} tabs={[['request', 'Request cleaning'], ['requests', 'Requests']]} />
      {tab === 'request'
        ? <RequestView backRef={viewBack} canRequest={canRequest} reauth={reauth} toast={toast} />
        : <RequestsView backRef={viewBack} canReject={canReject} canClean={canClean} onClean={cleanItem} me={user} reauth={reauth} toast={toast} formatDateTime={formatDateTime} formatInputDate={formatInputDate} />}
    </div>
  );
}

// ── Request cleaning ────────────────────────────────────────────────────────
function RequestView({ backRef, canRequest, reauth, toast }: { backRef: OverlayBackRef; canRequest: boolean; reauth: Reauth; toast: Toast }) {
  const { data, error, isLoading } = useSWR<{ ahus?: FcrScopeAhu[]; filters?: FcrScopeFilter[] }>('/api/fcr/scope');
  const ahus = useMemo(() => data?.ahus ?? [], [data]);
  const filters = useMemo(() => data?.filters ?? [], [data]);
  const ahuById = useMemo(() => new Map(ahus.map((a) => [a.id, a])), [ahus]);
  const filterCount = useMemo(() => {
    const m = new Map<string, number>();
    for (const f of filters) if (f.ahuId) m.set(f.ahuId, (m.get(f.ahuId) ?? 0) + 1);
    return m;
  }, [filters]);

  const [mode, setMode] = useState<'AHU' | 'FILTER'>('AHU');
  const [blockId, setBlockId] = useState('');
  const [areaId, setAreaId] = useState('');
  const [ahuId, setAhuId] = useState('');
  const [filterId, setFilterId] = useState('');
  const [selAhus, setSelAhus] = useState<Set<string>>(new Set());
  const [selFilters, setSelFilters] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // A signed request in flight is never abandoned by back.
  usePublishBack(backRef, () => { if (busy) return true; if (open) { setOpen(false); return true; } return false; });

  const blocks = useMemo(() => uniqueOptions(ahus.map((a) => [a.blockId, a.blockName])), [ahus]);
  const areas = useMemo(() => uniqueOptions(ahus.filter((a) => !blockId || a.blockId === blockId).map((a) => [a.areaId, a.areaName])), [ahus, blockId]);
  const ahusInScope = useMemo(() => ahus.filter((a) => (!blockId || a.blockId === blockId) && (!areaId || a.areaId === areaId)), [ahus, blockId, areaId]);
  const ahuOptions = useMemo(() => uniqueOptions(ahusInScope.map((a) => [a.id, a.name])), [ahusInScope]);
  const visibleAhus = useMemo(() => ahusInScope.filter((a) => !ahuId || a.id === ahuId), [ahusInScope, ahuId]);
  const visibleAhuIds = useMemo(() => new Set(visibleAhus.map((a) => a.id)), [visibleAhus]);
  const filtersInScope = useMemo(() => filters.filter((f) => !!f.ahuId && visibleAhuIds.has(f.ahuId)), [filters, visibleAhuIds]);
  const filterOptions = useMemo(() => uniqueOptions(filtersInScope.map((f) => [f.id, f.name])), [filtersInScope]);
  const visibleFilters = useMemo(() => filtersInScope.filter((f) => !filterId || f.id === filterId), [filtersInScope, filterId]);

  const toggleIn = (set: (fn: (s: Set<string>) => Set<string>) => void, id: string) =>
    set((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  // A filter beside its own AHU would ask for the same cleaning twice.
  const filterBlocked = (f: FcrScopeFilter) => (f.ahuId && selAhus.has(f.ahuId) ? 'covered' : f.openFcr ? 'open' : null);
  // The server refuses these before the signature (FCR_ALREADY_OPEN / FCR_AHU_EMPTY).
  const ahuBlocked = (a: FcrScopeAhu) => (a.openFcr ? 'open' : (filterCount.get(a.id) ?? 0) === 0 ? 'empty' : null);

  const selectableAhus = visibleAhus.filter((a) => !ahuBlocked(a));
  const allAhusSelected = selectableAhus.length > 0 && selectableAhus.every((a) => selAhus.has(a.id));
  const selectableFilters = visibleFilters.filter((f) => !filterBlocked(f));
  const allFiltersSelected = selectableFilters.length > 0 && selectableFilters.every((f) => selFilters.has(f.id));
  const toggleAllAhus = () => setSelAhus((s) => {
    const n = new Set(s);
    if (allAhusSelected) selectableAhus.forEach((a) => n.delete(a.id)); else selectableAhus.forEach((a) => n.add(a.id));
    return n;
  });
  const toggleAllFilters = () => setSelFilters((s) => {
    const n = new Set(s);
    if (allFiltersSelected) selectableFilters.forEach((f) => n.delete(f.id)); else selectableFilters.forEach((f) => n.add(f.id));
    return n;
  });

  const plan = useMemo(() => buildFcrItems(selAhus, selFilters, filters, ahus), [selAhus, selFilters, filters, ahus]);
  const selectedCount = selAhus.size + selFilters.size;

  const submit = (remarks: string) => {
    if (plan.items.length === 0) return;
    setBusy(true);
    const body = { items: plan.items, remarks };
    type Sent = { requestNumber?: string; status?: string };
    reauth.execute('REQUEST_FCR', async (password?: string) => {
      const res = password
        ? await api.postWithReauth<Sent>('/api/fcr/requests', body, password)
        : await api.post<Sent>('/api/fcr/requests', body);
      // Say what the server DID: since 2026-12-05 a request is open at once.
      const n = plan.items.length;
      toast.success(
        res?.requestNumber ? `${res.requestNumber} sent` : 'Request sent',
        res?.status === 'APPROVED'
          ? `${n} item${n === 1 ? '' : 's'} requested. The cleaning is in My Tasks now.`
          : `${n} item${n === 1 ? '' : 's'} requested.`,
      );
    }, {
      onSuccess: () => {
        setBusy(false);
        setOpen(false);
        setSelAhus(new Set());
        setSelFilters(new Set());
        void refreshAll();
      },
      onError: (e: unknown) => { setBusy(false); toast.error('Request refused', refusalText(e, 'The request was not sent.')); },
      onCancel: () => setBusy(false),
    });
  };

  if (error && !data) {
    return (
      <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
        {(error as { status?: number })?.status === 403 ? 'You do not have permission to view the AHUs and filters for FCR.' : ((error as { message?: string })?.message || 'Could not load the AHUs and filters.')}
      </p>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <LabeledSelect id="fcr-block" label="Block" value={blockId} onChange={(v) => { setBlockId(v); setAreaId(''); setAhuId(''); setFilterId(''); }} options={blocks} allLabel="All blocks" />
        <LabeledSelect id="fcr-area" label="Area" value={areaId} onChange={(v) => { setAreaId(v); setAhuId(''); setFilterId(''); }} options={areas} allLabel="All areas" />
        <LabeledSelect id="fcr-ahu" label="AHU" value={ahuId} onChange={(v) => { setAhuId(v); setFilterId(''); }} options={ahuOptions} allLabel="All AHUs" />
        <LabeledSelect id="fcr-filter" label="Filter" value={filterId} onChange={(v) => { setFilterId(v); if (v) setMode('FILTER'); }} options={filterOptions} allLabel="All filters" />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-slate-500">Select</span>
          <StatusFilter label="Select AHUs or filters" options={[['AHU', 'AHUs'], ['FILTER', 'Filters']]} value={mode} onChange={(v) => setMode(v as 'AHU' | 'FILTER')} />
        </div>
        {canRequest && (
          <div className="flex w-full flex-wrap items-center gap-2 sm:ml-auto sm:w-auto">
            {selectedCount > 0 && (
              <span className="text-[13px] text-slate-500">
                {selAhus.size} AHU{selAhus.size === 1 ? '' : 's'}, {selFilters.size} filter{selFilters.size === 1 ? '' : 's'} selected
              </span>
            )}
            {selectedCount > 0 && <Button variant="ghost" onClick={() => { setSelAhus(new Set()); setSelFilters(new Set()); }}>Clear</Button>}
            <Button disabled={selectedCount === 0} onClick={() => setOpen(true)}>Request cleaning</Button>
          </div>
        )}
      </div>

      {isLoading ? (
        <p className="py-10 text-center text-sm text-slate-400">Loading AHUs and filters…</p>
      ) : mode === 'AHU' ? (
        visibleAhus.length === 0 ? <p className="py-10 text-center text-sm text-slate-400">No AHUs match this selection.</p> : (
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs">
            <table className="w-full text-sm">
              <thead className="bg-slate-50">
                <tr>
                  {canRequest && (
                    <th className="w-12 px-4 py-2 text-left">
                      <input type="checkbox" className={CHECKBOX_CLS} aria-label="Select all AHUs shown" checked={allAhusSelected} onChange={toggleAllAhus} />
                    </th>
                  )}
                  <th className="px-4 py-2 text-left text-xs font-semibold text-slate-600">AHU</th>
                  <th className="px-4 py-2 text-left text-xs font-semibold text-slate-600">Location</th>
                  <th className="px-4 py-2 text-left text-xs font-semibold text-slate-600">Filters</th>
                </tr>
              </thead>
              <tbody>
                {visibleAhus.map((a) => {
                  const blocked = ahuBlocked(a);
                  return (
                    <tr key={a.id} className={selAhus.has(a.id) ? 'bg-brand-50/40' : 'hover:bg-slate-50'}>
                      {canRequest && (
                        <td className="px-4 py-2.5">
                          <input type="checkbox" className={CHECKBOX_CLS} aria-label={`Select ${a.name}`} disabled={!!blocked && !selAhus.has(a.id)}
                            checked={selAhus.has(a.id)} onChange={() => toggleIn(setSelAhus, a.id)} />
                        </td>
                      )}
                      <td className="px-4 py-2.5">
                        <span className="font-semibold text-slate-800">{a.name}</span>
                        {blocked === 'open' && <span className="ml-2 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-700">Requested</span>}
                        {blocked === 'empty' && <span className="ml-2 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-600">No filters</span>}
                        {a.runningState === 'ON' && (
                          <span className="ml-2 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700" title="The AHU must be switched OFF before its filters can be cleaned">AHU ON</span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-[13px] text-slate-500">{[a.blockName, a.areaName].filter(Boolean).join(' / ') || '-'}</td>
                      <td className="px-4 py-2.5 text-[13px] text-slate-600">{filterCount.get(a.id) ?? 0}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      ) : visibleFilters.length === 0 ? <p className="py-10 text-center text-sm text-slate-400">No filters match this selection.</p> : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs">
          <table className="w-full text-sm">
            <thead className="bg-slate-50">
              <tr>
                {canRequest && (
                  <th className="w-12 px-4 py-2 text-left">
                    <input type="checkbox" className={CHECKBOX_CLS} aria-label="Select all filters shown" disabled={selectableFilters.length === 0} checked={allFiltersSelected} onChange={toggleAllFilters} />
                  </th>
                )}
                <th className="px-4 py-2 text-left text-xs font-semibold text-slate-600">Filter</th>
                <th className="px-4 py-2 text-left text-xs font-semibold text-slate-600">AHU</th>
                <th className="px-4 py-2 text-left text-xs font-semibold text-slate-600">Location</th>
              </tr>
            </thead>
            <tbody>
              {visibleFilters.map((f) => {
                const ahu = f.ahuId ? ahuById.get(f.ahuId) : undefined;
                const blocked = filterBlocked(f);
                return (
                  <tr key={f.id} className={selFilters.has(f.id) ? 'bg-brand-50/40' : 'hover:bg-slate-50'}>
                    {canRequest && (
                      <td className="px-4 py-2.5">
                        <input type="checkbox" className={CHECKBOX_CLS} aria-label={`Select ${f.name}`} disabled={!!blocked && !selFilters.has(f.id)}
                          checked={selFilters.has(f.id)} onChange={() => toggleIn(setSelFilters, f.id)} />
                      </td>
                    )}
                    <td className="px-4 py-2.5">
                      <span className="font-semibold text-slate-800">{f.name}</span>
                      {blocked === 'open' && <span className="ml-2 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-700">Requested</span>}
                      {blocked === 'covered' && <span className="ml-2 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-600">Covered by its AHU</span>}
                    </td>
                    <td className="px-4 py-2.5 text-[13px] text-slate-600">{ahu?.name ?? '-'}</td>
                    <td className="px-4 py-2.5 text-[13px] text-slate-500">{ahu ? [ahu.blockName, ahu.areaName].filter(Boolean).join(' / ') || '-' : '-'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {open && (
        <RemarksActionDialog
          open
          title="Request filter cleaning"
          confirmLabel="Request cleaning"
          busy={busy}
          confirmDisabled={plan.items.length === 0}
          onConfirm={submit}
          onClose={() => setOpen(false)}
        >
          {plan.items.length > 0 ? (
            <>
              <p>The cleaning goes to My Tasks at once, and the receiving roles are notified.</p>
              <ul className="max-h-48 list-disc overflow-y-auto pl-5" aria-label="Items to request">
                {plan.ahus.map((a) => <li key={`a-${a.id}`}>{a.name}: whole AHU ({filterCount.get(a.id) ?? 0} filter{filterCount.get(a.id) === 1 ? '' : 's'})</li>)}
                {plan.filters.map((f) => <li key={`f-${f.id}`}>{f.name}{f.ahuId && ahuById.get(f.ahuId) ? ` (${ahuById.get(f.ahuId)!.name})` : ''}</li>)}
              </ul>
            </>
          ) : (
            <p>Nothing selected can be requested.</p>
          )}
          {leftOut(plan).length > 0 && (
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-800">
              Left out: {leftOut(plan).join('; ')}.
            </p>
          )}
        </RemarksActionDialog>
      )}
    </div>
  );
}

// ── Requests (and their history) ────────────────────────────────────────────
// The list opens on All, so old requests show (operator 2026-12-03). APPROVED = open
// (since 2026-12-05 every request is open at once). A request still waiting from
// before that day shows under All.
const STATUS_OPTIONS = [
  ['', 'All'], ['APPROVED', 'Open'], ['COMPLETED', 'Cleaning done'], ['REJECTED', 'Rejected'],
] as const;

/** The request's status chip: Open (amber, cleaning to do), Done, Rejected, Waiting. */
function StatusCell({ r }: { r: FcrRequest }) {
  const chip = r.status === 'APPROVED' ? 'PENDING' : r.status === 'PENDING' ? 'WAITING' : r.status;
  return <RequestStatusChip status={chip} labelOverride={fcrStatusLabel(r.status)} />;
}

function ItemLine({ i, r, onClean }: { i: FcrItem; r: FcrRequest; onClean?: (i: FcrItem) => void }) {
  const open = r.status === 'APPROVED' || r.status === 'COMPLETED';
  const label = fcrItemLabel(i);
  return (
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
      <span>{label}</span>
      {open && i.progress && i.progress.total > 0 && !i.completedAt && (
        <span className="text-[11px] text-slate-500">{i.progress.done} / {i.progress.total}</span>
      )}
      {i.completedAt ? <span className="text-[11px] font-semibold text-emerald-700">done</span> : null}
      {r.status === 'APPROVED' && !i.completedAt && i.cleaningRunning && <span className="text-[11px] font-semibold text-amber-700">cleaning in progress</span>}
      {onClean && fcrItemCleanable(r, i) && (
        <Button size="sm" variant="outline" onClick={() => onClean(i)} aria-label={`Clean ${label}`}>Clean</Button>
      )}
    </div>
  );
}

function ItemsCell({ r, onClean }: { r: FcrRequest; onClean?: (i: FcrItem) => void }) {
  const items = r.items ?? [];
  if (items.length === 0) return <span className="text-slate-400">-</span>;
  return (
    <div className="space-y-1">
      {items.slice(0, 3).map((i) => <ItemLine key={i.id} i={i} r={r} onClean={onClean} />)}
      {items.length > 3 && (
        <details>
          <summary className="cursor-pointer text-[12px] font-semibold text-brand-700 [@media(pointer:coarse)]:py-2">Show all {items.length}</summary>
          <div className="space-y-1">{items.slice(3).map((i) => <ItemLine key={i.id} i={i} r={r} onClean={onClean} />)}</div>
        </details>
      )}
    </div>
  );
}

function ProgressCell({ r }: { r: FcrRequest }) {
  const p = fcrProgress(r);
  if (!p) return <span className="text-slate-400">-</span>;
  // The bar follows the filters cleaned; items done when the request has several.
  const bar = p.filters ?? p.items!;
  const pct = bar.total > 0 ? Math.round((bar.done / bar.total) * 100) : 0;
  const unit = p.filters ? 'filters' : 'items';
  return (
    <div className="min-w-[7rem]">
      <div className="text-[13px] font-semibold text-slate-700">{bar.done} / {bar.total} {unit}</div>
      <div className="mt-1 h-1.5 w-full rounded-full bg-slate-100" role="progressbar" aria-valuemin={0} aria-valuemax={bar.total} aria-valuenow={bar.done}
        aria-label={`${bar.done} / ${bar.total} ${unit} cleaned`}>
        <div className="h-1.5 rounded-full bg-emerald-500" style={{ width: `${pct}%` }} />
      </div>
      {p.filters && p.items && p.items.total > 1 && (
        <div className="mt-1 text-[11px] text-slate-500">{p.items.done} of {p.items.total} items done</div>
      )}
    </div>
  );
}

/** Is the cleaning done: Done / Not done with filters cleaned; nothing to clean while a request from before 2026-12-05 waits, or after a rejection. */
function CleaningCell({ r, formatDateTime }: { r: FcrRequest; formatDateTime: (s: string) => string }) {
  if (r.status === 'REJECTED') return <span className="text-slate-400">-</span>;
  if (r.status === 'PENDING') return <span className="text-[12px] text-slate-500">Not started (waiting)</span>;
  const done = r.status === 'COMPLETED';
  return (
    <div className="space-y-1.5">
      <RequestStatusChip status={done ? 'COMPLETED' : 'PENDING'} labelOverride={done ? 'Done' : 'Not done'} />
      <ProgressCell r={r} />
      {done && r.completedAt && <div className="text-[11px] text-slate-400">{formatDateTime(r.completedAt)}</div>}
    </div>
  );
}

function RequestsView({ backRef, canReject, canClean, onClean, me, reauth, toast, formatDateTime, formatInputDate }: {
  backRef: OverlayBackRef; canReject: boolean; canClean: boolean; onClean: (task: FcrTask) => void;
  me: Me; reauth: Reauth; toast: Toast; formatDateTime: (s: string) => string; formatInputDate: (d: string) => string;
}) {
  const exportLimit = useExportLimit();
  const { labelsFor } = useReportLabels();
  const reportL = labelsFor(REPORT_KEY);
  const [status, setStatus] = useState<string>('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  const [pickedPageSize, setPageSize] = usePageSize();
  // A configured page size above the list's maximum would be refused (400).
  const pageSize = Math.min(pickedPageSize, LIST_LIMIT_MAX);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [decision, setDecision] = useState<{ action: 'ACKNOWLEDGE' | 'REJECT'; ids: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  usePublishBack(backRef, () => { if (busy) return true; if (decision) { setDecision(null); return true; } return false; });

  const { data, error, isLoading } = useSWR<{ items?: FcrRequest[]; total?: number }>(requestsQuery(LIST_BASE, { status, from, to, page, limit: pageSize }));
  const items = useMemo(() => rowsOf<FcrRequest>(data), [data]);
  const total = data?.total ?? items.length;

  // The requester may reject their own request too (operator 2026-12-03). An open
  // request only until its cleaning starts (the server refuses after:
  // FCR_CLEANING_STARTED); one still waiting from before 2026-12-05 any time.
  const decidable = (r: FcrRequest) => canReject && (r.status === 'PENDING' || (r.status === 'APPROVED' && !r.cleaningStarted));
  const shownDecidable = items.filter(decidable);
  const allSelected = shownDecidable.length > 0 && shownDecidable.every((r) => selected.has(r.id));
  const reset = () => { setPage(1); setSelected(new Set()); };

  const decide = (action: 'ACKNOWLEDGE' | 'REJECT', ids: string[], remarks: string) => {
    setBusy(true);
    const body = { requestIds: ids, action, remarks };
    type Decided = { processed?: number; skipped?: Array<{ requestNumber?: string; reason?: string }> };
    // ACKNOWLEDGE opens a request waiting from before 2026-12-05; APPROVE_FCR is
    // its re-auth row (the key predates the word).
    reauth.execute(action === 'REJECT' ? 'REJECT_FCR' : 'APPROVE_FCR', async (password?: string) => {
      const res = password
        ? await api.postWithReauth<Decided>('/api/fcr/requests/decide', body, password)
        : await api.post<Decided>('/api/fcr/requests/decide', body);
      // The server's own count: a request that changed at the same moment is skipped.
      const done = res?.processed ?? ids.length;
      const skipped = res?.skipped ?? [];
      const note = skipped.length
        ? ` Not changed: ${skipped.map((s) => `${s.requestNumber ?? '-'}${s.reason ? ` (${s.reason})` : ''}`).join(', ')}`
        : '';
      toast.success(action === 'ACKNOWLEDGE' ? 'Opened for cleaning' : 'Rejected',
        `${done} request${done === 1 ? '' : 's'} ${action === 'ACKNOWLEDGE' ? 'opened. The cleaning is now in My Tasks.' : 'rejected. Their cleaning is no longer in My Tasks.'}${note}`);
    }, {
      onSuccess: () => {
        setBusy(false);
        setDecision(null);
        setSelected(new Set());
        void refreshAll();
      },
      onError: (e: unknown) => {
        setBusy(false);
        toast.error(action === 'ACKNOWLEDGE' ? 'Not opened' : 'Rejection refused', refusalText(e, 'Nothing was changed.'));
        // A refusal (e.g. the cleaning started meanwhile) means the list is out of date.
        void refreshAll();
      },
      onCancel: () => setBusy(false),
    });
  };

  const statusText = STATUS_OPTIONS.find(([v]) => v === status)?.[1] ?? (status ? requestStatusLabel(status) : 'All');
  const period = from || to ? `${from ? formatInputDate(from) : 'Start'} to ${to ? formatInputDate(to) : 'Now'}` : 'All Time';
  const { exporting, exportPdf, exportExcel } = useRequestHistoryExport<FcrRequest>({
    reportName: REPORT_NAME,
    reportKey: 'fcr-requests',
    fileBase: 'fcr-requests',
    sheetName: 'FCR Requests',
    title: reportL.title,
    subtitle: (n) => reportL.subtitle || `Status: ${statusText}  |  Period: ${period}  |  Total: ${n} request(s)`,
    head: FCR_REQUEST_REPORT_COLS.map((k) => reportL.columns[k]),
    toRows: (all) => fcrRequestReportRows(all, formatDateTime),
    columnStyles: { 0: { halign: 'center', cellWidth: 10 }, 2: { cellWidth: 50 }, 7: { cellWidth: 40 }, 10: { cellWidth: 40 } },
    listBase: LIST_BASE,
    filters: { status, from, to },
    period,
    exportFilters: { Status: statusText, From: from ? formatInputDate(from) : '', To: to ? formatInputDate(to) : '' },
    exportLimit, reauth, toast, formatDateTime,
  });

  const decisionItems = decision ? items.filter((r) => decision.ids.includes(r.id)) : [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <StatusFilter options={STATUS_OPTIONS} value={status} onChange={(v) => { setStatus(v); reset(); }} />
        <DateRangeFilter label="Time period" from={from} to={to}
          onFromChange={(v) => { setFrom(v); reset(); }} onToChange={(v) => { setTo(v); reset(); }}
          fromAriaLabel="Requests from date" toAriaLabel="Requests to date" />
        <div className="flex w-full flex-wrap items-center gap-2 sm:ml-auto sm:w-auto">
          {canReject && selected.size > 0 && (
            <Button variant="destructive" onClick={() => setDecision({ action: 'REJECT', ids: [...selected] })}>Reject ({selected.size})</Button>
          )}
          {total > 0 && <ExportMenu surface="fcr" onExportPdf={exportPdf} onExportExcel={exportExcel} busy={exporting} className={EXPORT_BUTTON_CLS} />}
        </div>
      </div>

      {error && !data ? (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {(error as { status?: number })?.status === 403 ? 'You do not have permission to view FCR requests.' : ((error as { message?: string })?.message || 'Could not load the requests.')}
        </p>
      ) : isLoading ? (
        <p className="py-10 text-center text-sm text-slate-400">Loading requests…</p>
      ) : items.length === 0 ? (
        <p className="py-10 text-center text-sm text-slate-400">No requests match this selection.</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs">
          <table className="w-full text-sm">
            <thead className="bg-slate-50">
              <tr>
                {canReject && (
                  <th className="w-12 px-4 py-2 text-left">
                    <input type="checkbox" className={CHECKBOX_CLS} aria-label="Select all requests you can reject" disabled={shownDecidable.length === 0}
                      checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(shownDecidable.map((r) => r.id)))} />
                  </th>
                )}
                <th className="px-4 py-2 text-left text-xs font-semibold text-slate-600">FCR no.</th>
                <th className="px-4 py-2 text-left text-xs font-semibold text-slate-600">AHUs / filters</th>
                <th className="px-4 py-2 text-left text-xs font-semibold text-slate-600">Status</th>
                <th className="px-4 py-2 text-left text-xs font-semibold text-slate-600">Cleaning</th>
                <th className="px-4 py-2 text-left text-xs font-semibold text-slate-600">Requested by</th>
                <th className="px-4 py-2 text-left text-xs font-semibold text-slate-600">Remarks</th>
                <th className="px-4 py-2 text-left text-xs font-semibold text-slate-600">Decision</th>
                {canReject && <th className="px-4 py-2 text-right text-xs font-semibold text-slate-600">Action</th>}
              </tr>
            </thead>
            <tbody>
              {items.map((r) => (
                <tr key={r.id} className={selected.has(r.id) ? 'bg-brand-50/40' : 'hover:bg-slate-50'}>
                  {canReject && (
                    <td className="px-4 py-2.5 align-top">
                      {decidable(r) && (
                        <input type="checkbox" className={CHECKBOX_CLS} aria-label={`Select ${r.requestNumber ?? 'this request'}`} checked={selected.has(r.id)}
                          onChange={() => setSelected((s) => { const n = new Set(s); if (n.has(r.id)) n.delete(r.id); else n.add(r.id); return n; })} />
                      )}
                    </td>
                  )}
                  <td className="px-4 py-2.5 align-top font-mono text-[13px] font-semibold text-slate-800 whitespace-nowrap">{r.requestNumber ?? '-'}</td>
                  <td className="min-w-[14rem] px-4 py-2.5 align-top text-[13px] text-slate-700">
                    <ItemsCell r={r} onClean={canClean ? (i) => onClean(fcrTaskOf(r, i)) : undefined} />
                  </td>
                  <td className="px-4 py-2.5 align-top" data-testid="fcr-status">
                    <StatusCell r={r} />
                    {r.superAdminExempt && <div className="mt-1 text-[11px] text-slate-400">Acknowledged at once (Super Admin)</div>}
                  </td>
                  <td className="px-4 py-2.5 align-top" data-testid="fcr-cleaning"><CleaningCell r={r} formatDateTime={formatDateTime} /></td>
                  <td className="px-4 py-2.5 align-top text-[13px] text-slate-600">
                    {r.requestedByName ?? '-'}
                    <div className="text-[11px] text-slate-400">{r.requestedAt ? formatDateTime(r.requestedAt) : ''}</div>
                  </td>
                  <td className="min-w-[12rem] max-w-sm px-4 py-2.5 align-top text-[13px] text-slate-700 whitespace-pre-wrap break-words">{r.requestRemarks || '-'}</td>
                  <td className="min-w-[12rem] max-w-sm px-4 py-2.5 align-top text-[13px] text-slate-600" data-testid="fcr-decision">
                    {r.decidedByName ? (
                      <>
                        {/* Only a rejection decides a request since 2026-12-05; an older open one was acknowledged. */}
                        <div>{r.status === 'REJECTED' ? 'Rejected' : 'Acknowledged'} by {r.decidedByName}{r.decidedAt ? <span className="text-[11px] text-slate-400"> · {formatDateTime(r.decidedAt)}</span> : null}</div>
                        {r.decisionRemarks && <div className="whitespace-pre-wrap break-words text-slate-700">{r.decisionRemarks}</div>}
                      </>
                    ) : <span className="text-slate-400">-</span>}
                  </td>
                  {canReject && (
                    <td className="px-4 py-2.5 text-right align-top">
                      {decidable(r) ? (
                        <>
                          <div className="flex justify-end gap-1.5">
                            {r.status === 'PENDING' && (
                              <Button size="sm" variant="success" onClick={() => setDecision({ action: 'ACKNOWLEDGE', ids: [r.id] })}>Open for cleaning</Button>
                            )}
                            <Button size="sm" variant="destructive" onClick={() => setDecision({ action: 'REJECT', ids: [r.id] })}>Reject</Button>
                          </div>
                          {isOwnRequest(r.requestedBy, me) && <div className="mt-1 text-[11px] text-slate-500">Your request</div>}
                        </>
                      ) : r.status === 'APPROVED' && r.cleaningStarted ? (
                        <span className="text-[11px] text-slate-500">Cleaning started</span>
                      ) : null}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          <Pagination className="border-t border-slate-200 bg-slate-50/50" page={page} pageSize={pageSize} totalItems={total}
            onPageChange={(p) => { setPage(p); setSelected(new Set()); }} onPageSizeChange={(s) => { setPageSize(s); reset(); }} />
        </div>
      )}

      {decision && (
        <RemarksActionDialog
          open
          title={decision.action === 'ACKNOWLEDGE'
            ? `Open ${decision.ids.length} request${decision.ids.length === 1 ? '' : 's'} for cleaning`
            : `Reject ${decision.ids.length} request${decision.ids.length === 1 ? '' : 's'}`}
          remarksLabel={decision.action === 'ACKNOWLEDGE' ? 'Remarks' : 'Rejection reason'}
          confirmLabel={decision.action === 'ACKNOWLEDGE' ? 'Open for cleaning' : 'Reject'}
          confirmVariant={decision.action === 'ACKNOWLEDGE' ? 'success' : 'destructive'}
          busy={busy}
          onConfirm={(remarks) => decide(decision.action, decision.ids, remarks)}
          onClose={() => setDecision(null)}
        >
          <p>{decision.action === 'ACKNOWLEDGE'
            ? 'Raised before 5 Dec 2026, this request was waiting to be acknowledged. Opening it fixes the filters each AHU covers now and puts the cleaning in My Tasks.'
            : 'Rejecting closes the request: its cleaning leaves My Tasks. A request whose cleaning has started cannot be rejected.'}</p>
          <ul className="max-h-48 list-disc overflow-y-auto pl-5" aria-label={decision.action === 'ACKNOWLEDGE' ? 'Requests to open' : 'Requests to reject'}>
            {decisionItems.map((r) => (
              <li key={r.id}>{r.requestNumber ?? r.id}: {(r.items ?? []).map(fcrItemLabel).join('; ') || '-'} (requested by {r.requestedByName ?? '-'})</li>
            ))}
          </ul>
        </RemarksActionDialog>
      )}
    </div>
  );
}

export default FcrPage;
