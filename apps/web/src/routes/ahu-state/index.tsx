/**
 * AHU ON / OFF (operator 2026-12-01, tasks/AHU-ONOFF-AND-FCR-PLAN.md).
 *
 * One role REQUESTS an AHU (or many) to go ON or OFF; a user of the switch role
 * receives the request, opens it and SWITCHES the AHU as asked (or rejects it).
 * There is no approval step (operator 2026-12-05: "i dont need like approve").
 * While an AHU is ON, no activity on its filters is allowed (the server refuses
 * with AHU_RUNNING).
 *
 *  - AHUs tab: Block -> Area -> AHU dropdowns, each AHU's state (ON / OFF, last
 *    changed by / at) and any request waiting to be switched; single or bulk select, then
 *    "Request ON" / "Request OFF" with mandatory remarks (re-auth REQUEST_AHU_STATE).
 *  - Requests tab (the history too): status filter (Waiting / Done / Rejected /
 *    All), a time period, "Switch ON" / "Switch OFF" (as the request asks) or
 *    Reject, single and bulk, with mandatory remarks (re-auth APPROVE_ /
 *    REJECT_AHU_STATE, keys kept; switch roles only), PDF / Excel export. The
 *    stored status of a switched request stays APPROVED; it reads "Done".
 *  - `?tab=requests` (or `initialTab`, the tablet) opens on the Requests tab: a
 *    request notification opens it there.
 *
 * Who may act: the page permission (useCan on the tree node) AND the role set on
 * Config -> Role Assignments (`ahu-state-approval`); empty = Super Admin only.
 * Nobody switches or rejects their own request (the server refuses it too).
 *
 * The Block / Area dropdowns are built from GET /api/ahu-state/ahus itself, so
 * the page needs AHU_STATE_VIEW only, never the hierarchy's ASSET_VIEW.
 */
import { useMemo, useRef, useState } from 'react';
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
import {
  RequestStatusChip, RemarksActionDialog, workflowRoleAllows, requestStatusLabel, isOwnRequest, rowsOf, uniqueOptions,
  LabeledSelect, TabBar, StatusFilter, refusalText, requestsQuery, useRequestHistoryExport, CHECKBOX_CLS, EXPORT_BUTTON_CLS, LIST_LIMIT_MAX,
  usePublishBack, type OverlayBackRef,
} from '@/components/request-workflow';

// ── API shapes (plan "API contracts") ───────────────────────────────────────
export type RunningState = 'ON' | 'OFF';
export interface AhuStateRow {
  id: string;
  name: string;
  areaId: string | null;
  areaName: string | null;
  blockId: string | null;
  blockName: string | null;
  runningState: RunningState;
  changedAt: string | null;
  changedByName: string | null;
  pendingRequest: { id: string; targetState: RunningState; requestedByName: string | null; requestedAt: string } | null;
}
export interface AhuStateRequest {
  id: string;
  batchId?: string | null;
  ahuId: string;
  ahuName?: string | null;
  blockName?: string | null;
  areaName?: string | null;
  targetState: RunningState;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  requestedBy?: string | null;
  requestedByName?: string | null;
  requestRemarks?: string | null;
  requestedAt: string;
  decidedByName?: string | null;
  decisionRemarks?: string | null;
  decidedAt?: string | null;
  superAdminExempt?: boolean;
}

/** A request's status in this page's words: the stored APPROVED reads "Done" (no approval step since 2026-12-05). */
const AHU_REQUEST_STATUS_LABEL: Record<string, string> = { PENDING: 'Waiting', APPROVED: 'Done', REJECTED: 'Rejected' };
export function ahuRequestStatusLabel(status: string | null | undefined): string {
  return (status && AHU_REQUEST_STATUS_LABEL[status]) || requestStatusLabel(status);
}

/** `lib/notification-links.ts` AHU_REQUESTS_PATH opens the Requests tab. */
export type AhuStateTab = 'ahus' | 'requests';

/** The server's report-export name (shared REPORT_EXPORT_ACTIONS -> EXPORT_AHU_STATE_REQUESTS). */
const REPORT_NAME: ReportExportName = 'AHU State Requests';
const REPORT_KEY = 'ahu-state-requests';
const LIST_BASE = '/api/ahu-state/requests';
export const AHU_REQUEST_REPORT_COLS = [
  'sNo', 'ahu', 'location', 'requestedState', 'status', 'requestedBy', 'requestedAt', 'requestRemarks', 'decidedBy', 'decidedAt', 'decisionRemarks',
] as const;

const locationOf = (r: { blockName?: string | null; areaName?: string | null }) =>
  [r.blockName, r.areaName].filter(Boolean).join(' / ');

/** One export row per request, in AHU_REQUEST_REPORT_COLS order; remarks in full. */
export function ahuRequestReportRows(items: AhuStateRequest[], formatDateTime: (s: string) => string): string[][] {
  return items.map((r, i) => [
    String(i + 1),
    r.ahuName ?? '-',
    locationOf(r) || '-',
    r.targetState,
    ahuRequestStatusLabel(r.status),
    r.requestedByName ?? '-',
    r.requestedAt ? formatDateTime(r.requestedAt) : '-',
    r.requestRemarks?.trim() || '-',
    r.decidedByName ?? '-',
    r.decidedAt ? formatDateTime(r.decidedAt) : '-',
    r.decisionRemarks?.trim() || '-',
  ]);
}

export function StateChip({ state }: { state: RunningState }) {
  return state === 'ON' ? (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-bold text-emerald-700">
      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> ON
    </span>
  ) : (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 text-xs font-bold text-slate-600">
      <span className="h-1.5 w-1.5 rounded-full bg-slate-400" /> OFF
    </span>
  );
}

type Reauth = ReturnType<typeof useReauth>;
type Toast = ReturnType<typeof useToast>['toast'];
type Me = { id?: string; username?: string } | null | undefined;

/** Every SWR key this page reads, refreshed after a request or a decision. */
const refreshAll = () => globalMutate((key) => typeof key === 'string' && key.startsWith('/api/ahu-state/'));

export interface AhuStatePageProps {
  /** Tablet only: the /m wrapper's Android-back hook (see usePublishBack). */
  overlayBackRef?: OverlayBackRef;
  /** The tab to open on (the tablet's notification); the web reads `?tab=requests`. */
  initialTab?: AhuStateTab;
}

/** `?tab=requests` in the address → the Requests tab (read once, at mount). */
function tabFromAddress(): AhuStateTab {
  if (typeof window === 'undefined') return 'ahus';
  return new URLSearchParams(window.location.search).get('tab') === 'requests' ? 'requests' : 'ahus';
}

export function AhuStatePage({ overlayBackRef, initialTab }: AhuStatePageProps = {}) {
  const { user } = useAuth();
  const can = useCan();
  const reauth = useReauth();
  const { toast } = useToast();
  const { formatDateTime, formatInputDate } = useDatetimeFormat();
  const { data: cfg } = useSWR<{ requestRoles?: string[]; approveRoles?: string[] }>('/api/config/ahu-state-approval/current');
  const canRequest = can('ahu_state.request') && workflowRoleAllows(user?.role, cfg?.requestRoles);
  const canSwitch = can('ahu_state.approve') && workflowRoleAllows(user?.role, cfg?.approveRoles);
  const [tab, setTab] = useState<AhuStateTab>(() => initialTab ?? tabFromAddress());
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
        title="AHU"
        subtitle="Request an AHU ON or OFF; the user who receives the request switches it. While an AHU is ON, its filters cannot be worked on."
        icon={<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M5.636 5.636a9 9 0 1012.728 0M12 3v9" />}
      />
      <TabBar label="AHU views" value={tab} onChange={setTab} tabs={[['ahus', 'AHUs'], ['requests', 'Requests']]} />
      {tab === 'ahus'
        ? <AhusView backRef={viewBack} canRequest={canRequest} isSuperAdmin={user?.role === 'SUPER_ADMIN'} reauth={reauth} toast={toast} formatDateTime={formatDateTime} />
        : <RequestsView backRef={viewBack} canSwitch={canSwitch} me={user} reauth={reauth} toast={toast} formatDateTime={formatDateTime} formatInputDate={formatInputDate} />}
    </div>
  );
}

// ── AHUs ────────────────────────────────────────────────────────────────────
function AhusView({ backRef, canRequest, isSuperAdmin, reauth, toast, formatDateTime }: {
  backRef: OverlayBackRef; canRequest: boolean; isSuperAdmin: boolean; reauth: Reauth; toast: Toast; formatDateTime: (s: string) => string;
}) {
  const { data, error, isLoading } = useSWR('/api/ahu-state/ahus');
  const rows = useMemo(() => rowsOf<AhuStateRow>(data), [data]);
  const [blockId, setBlockId] = useState('');
  const [areaId, setAreaId] = useState('');
  const [ahuId, setAhuId] = useState('');
  const [stateFilter, setStateFilter] = useState<'' | RunningState>('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<RunningState | null>(null);
  const [busy, setBusy] = useState(false);
  // A signed request in flight is never abandoned by back.
  usePublishBack(backRef, () => { if (busy) return true; if (dialog) { setDialog(null); return true; } return false; });

  const blocks = useMemo(() => uniqueOptions(rows.map((r) => [r.blockId, r.blockName])), [rows]);
  const areas = useMemo(() => uniqueOptions(rows.filter((r) => !blockId || r.blockId === blockId).map((r) => [r.areaId, r.areaName])), [rows, blockId]);
  const inScope = useMemo(() => rows.filter((r) => (!blockId || r.blockId === blockId) && (!areaId || r.areaId === areaId)), [rows, blockId, areaId]);
  const ahuOptions = useMemo(() => uniqueOptions(inScope.map((r) => [r.id, r.name])), [inScope]);
  const visible = useMemo(() => inScope.filter((r) => (!ahuId || r.id === ahuId) && (!stateFilter || r.runningState === stateFilter)), [inScope, ahuId, stateFilter]);

  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allVisibleSelected = visible.length > 0 && visible.every((r) => selected.has(r.id));
  const toggleAll = () => setSelected((s) => {
    const n = new Set(s);
    if (allVisibleSelected) visible.forEach((r) => n.delete(r.id)); else visible.forEach((r) => n.add(r.id));
    return n;
  });

  // Selection survives a dropdown change on purpose (bulk across areas); the
  // dialog always lists exactly what will be sent.
  const chosen = rows.filter((r) => selected.has(r.id));
  const eligible = (target: RunningState) => chosen.filter((r) => r.runningState !== target && !r.pendingRequest);
  const skipped = (target: RunningState) => chosen.filter((r) => r.runningState === target || r.pendingRequest);

  const submit = (target: RunningState, remarks: string) => {
    const ids = eligible(target).map((r) => r.id);
    if (ids.length === 0) return;
    setBusy(true);
    const body = { ahuIds: ids, targetState: target, remarks };
    type Sent = { appliedAtOnce?: boolean; requests?: Array<{ status?: string }> };
    reauth.execute('REQUEST_AHU_STATE', async (password?: string) => {
      const res = password
        ? await api.postWithReauth<Sent>('/api/ahu-state/requests', body, password)
        : await api.post<Sent>('/api/ahu-state/requests', body);
      // A Super Admin's own request is applied at once (plan, "SA own work not
      // held"): say what the server DID, never what a request usually does.
      const applied = res?.appliedAtOnce ?? ((res?.requests ?? []).length > 0 && (res?.requests ?? []).every((r) => r.status === 'APPROVED'));
      const what = `${ids.length} AHU${ids.length === 1 ? '' : 's'}`;
      if (applied) toast.success('Applied', `${what} switched ${target} at once (Super Admin's own request).`);
      else toast.success('Request sent', `${what} requested ${target}. The AHU switches when the request is carried out.`);
    }, {
      onSuccess: () => {
        setBusy(false);
        setDialog(null);
        setSelected(new Set());
        void refreshAll();
      },
      onError: (e: unknown) => { setBusy(false); toast.error('Request refused', refusalText(e, 'The request was not sent.')); },
      onCancel: () => setBusy(false),
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <LabeledSelect id="ahu-block" label="Block" value={blockId} onChange={(v) => { setBlockId(v); setAreaId(''); setAhuId(''); }} options={blocks} allLabel="All blocks" />
        <LabeledSelect id="ahu-area" label="Area" value={areaId} onChange={(v) => { setAreaId(v); setAhuId(''); }} options={areas} allLabel="All areas" />
        <LabeledSelect id="ahu-ahu" label="AHU" value={ahuId} onChange={setAhuId} options={ahuOptions} allLabel="All AHUs" />
        <LabeledSelect id="ahu-state-filter" label="State" value={stateFilter} onChange={(v) => setStateFilter(v as '' | RunningState)} options={[['ON', 'ON'], ['OFF', 'OFF']]} allLabel="All states" />
        {canRequest && (
          <div className="flex w-full flex-wrap items-center gap-2 sm:ml-auto sm:w-auto">
            {selected.size > 0 && <span className="text-[13px] text-slate-500">{selected.size} selected</span>}
            <Button variant="success" disabled={selected.size === 0} onClick={() => setDialog('ON')}>Request ON</Button>
            <Button variant="outline" disabled={selected.size === 0} onClick={() => setDialog('OFF')}>Request OFF</Button>
          </div>
        )}
      </div>

      {error && !data ? (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {(error as { status?: number })?.status === 403 ? 'You do not have permission to view AHU states.' : ((error as { message?: string })?.message || 'Could not load the AHUs.')}
        </p>
      ) : isLoading ? (
        <p className="py-10 text-center text-sm text-slate-400">Loading AHUs…</p>
      ) : visible.length === 0 ? (
        <p className="py-10 text-center text-sm text-slate-400">No AHUs match this selection.</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs">
          <table className="w-full text-sm">
            <thead className="bg-slate-50">
              <tr>
                {canRequest && (
                  <th className="w-12 px-4 py-2 text-left">
                    <input type="checkbox" className={CHECKBOX_CLS} aria-label="Select all AHUs shown" checked={allVisibleSelected} onChange={toggleAll} />
                  </th>
                )}
                <th className="px-4 py-2 text-left text-xs font-semibold text-slate-600">AHU</th>
                <th className="px-4 py-2 text-left text-xs font-semibold text-slate-600">State</th>
                <th className="px-4 py-2 text-left text-xs font-semibold text-slate-600">Last changed</th>
                <th className="px-4 py-2 text-left text-xs font-semibold text-slate-600">Request waiting</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((r) => (
                <tr key={r.id} className={selected.has(r.id) ? 'bg-brand-50/40' : 'hover:bg-slate-50'}>
                  {canRequest && (
                    <td className="px-4 py-2.5">
                      <input type="checkbox" className={CHECKBOX_CLS} aria-label={`Select ${r.name}`} checked={selected.has(r.id)} onChange={() => toggle(r.id)} />
                    </td>
                  )}
                  <td className="px-4 py-2.5">
                    <div className="font-semibold text-slate-800">{r.name}</div>
                    {locationOf(r) && <div className="text-[11px] text-slate-400">{locationOf(r)}</div>}
                  </td>
                  <td className="px-4 py-2.5"><StateChip state={r.runningState} /></td>
                  <td className="px-4 py-2.5 text-[13px] text-slate-600">
                    {r.changedAt
                      ? <>{formatDateTime(r.changedAt)}{r.changedByName && <div className="text-[11px] text-slate-400">by {r.changedByName}</div>}</>
                      : <span className="text-slate-400">Never changed</span>}
                  </td>
                  <td className="px-4 py-2.5 text-[13px]">
                    {r.pendingRequest ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <RequestStatusChip status="PENDING" labelOverride={`Waiting: ${r.pendingRequest.targetState}`} />
                        <span className="text-[11px] text-slate-500">
                          {r.pendingRequest.requestedByName ?? ''}{r.pendingRequest.requestedAt ? ` · ${formatDateTime(r.pendingRequest.requestedAt)}` : ''}
                        </span>
                      </div>
                    ) : <span className="text-slate-400">None</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {dialog && (
        <RemarksActionDialog
          open
          title={`Request ${dialog}`}
          confirmLabel={`Request ${dialog}`}
          confirmVariant={dialog === 'ON' ? 'success' : 'default'}
          busy={busy}
          confirmDisabled={eligible(dialog).length === 0}
          onConfirm={(remarks) => submit(dialog, remarks)}
          onClose={() => setDialog(null)}
        >
          {eligible(dialog).length > 0 ? (
            <>
              <p>
                {eligible(dialog).length === 1 ? 'This AHU changes' : `These ${eligible(dialog).length} AHUs change`} to <strong>{dialog}</strong> {isSuperAdmin ? 'at once: your own request is switched without waiting for anyone.' : 'when the user who receives the request switches it.'}
              </p>
              <ul className="max-h-40 list-disc overflow-y-auto pl-5" aria-label="AHUs to request">
                {eligible(dialog).map((r) => <li key={r.id}>{r.name}</li>)}
              </ul>
            </>
          ) : (
            <p>None of the selected AHUs can be requested {dialog}.</p>
          )}
          {skipped(dialog).length > 0 && (
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-800">
              Left out: {skipped(dialog).map((r) => `${r.name} (${r.pendingRequest ? 'a request is already waiting' : `already ${dialog}`})`).join('; ')}.
            </p>
          )}
        </RemarksActionDialog>
      )}
    </div>
  );
}

// ── Requests (and their history) ────────────────────────────────────────────
const STATUS_OPTIONS = [['PENDING', 'Waiting'], ['APPROVED', 'Done'], ['REJECTED', 'Rejected'], ['', 'All']] as const;

function RequestsView({ backRef, canSwitch, me, reauth, toast, formatDateTime, formatInputDate }: {
  backRef: OverlayBackRef; canSwitch: boolean; me: Me; reauth: Reauth; toast: Toast; formatDateTime: (s: string) => string; formatInputDate: (d: string) => string;
}) {
  const exportLimit = useExportLimit();
  const { labelsFor } = useReportLabels();
  const reportL = labelsFor(REPORT_KEY);
  const [status, setStatus] = useState<string>('PENDING');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  const [pickedPageSize, setPageSize] = usePageSize();
  // A configured page size above the list's maximum would be refused (400).
  const pageSize = Math.min(pickedPageSize, LIST_LIMIT_MAX);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [decision, setDecision] = useState<{ action: 'SWITCH' | 'REJECT'; ids: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  usePublishBack(backRef, () => { if (busy) return true; if (decision) { setDecision(null); return true; } return false; });

  const { data, error, isLoading } = useSWR<{ items?: AhuStateRequest[]; total?: number }>(requestsQuery(LIST_BASE, { status, from, to, page, limit: pageSize }));
  const items = useMemo(() => rowsOf<AhuStateRequest>(data), [data]);
  const total = data?.total ?? items.length;

  const decidable = (r: AhuStateRequest) => canSwitch && r.status === 'PENDING' && !isOwnRequest(r.requestedBy, me);
  const shownDecidable = items.filter(decidable);
  const allSelected = shownDecidable.length > 0 && shownDecidable.every((r) => selected.has(r.id));
  const reset = () => { setPage(1); setSelected(new Set()); };

  const decide = (action: 'SWITCH' | 'REJECT', ids: string[], remarks: string) => {
    setBusy(true);
    const body = { requestIds: ids, action, remarks };
    // Partial success (CLEANING's decide): each request is decided on its own; one
    // the server could not decide comes back in `skipped` with its reason.
    type Decided = { processed?: number; skipped?: Array<{ id: string; ahuName?: string; code?: string; message?: string }> };
    // Re-auth keys kept (stored policy rows): APPROVE_AHU_STATE is labelled "Switch AHU ON / OFF on a Request".
    reauth.execute(action === 'SWITCH' ? 'APPROVE_AHU_STATE' : 'REJECT_AHU_STATE', async (password?: string) => {
      const res = password
        ? await api.postWithReauth<Decided>('/api/ahu-state/requests/decide', body, password)
        : await api.post<Decided>('/api/ahu-state/requests/decide', body);
      const skipped = res?.skipped ?? [];
      const done = res?.processed ?? ids.length - skipped.length;
      if (done > 0) {
        toast.success(action === 'SWITCH' ? 'Switched' : 'Rejected',
          action === 'SWITCH'
            ? `${done} AHU${done === 1 ? '' : 's'} switched as requested.`
            : `${done} request${done === 1 ? '' : 's'} rejected. Nothing was changed.`);
      }
      if (skipped.length > 0) {
        toast.warning(`${skipped.length} not done`, skipped.map((s) => `${s.ahuName ?? s.id}: ${s.message ?? s.code ?? 'refused'}`).join('; '));
      }
    }, {
      onSuccess: () => {
        setBusy(false);
        setDecision(null);
        setSelected(new Set());
        void refreshAll();
      },
      onError: (e: unknown) => { setBusy(false); toast.error(action === 'SWITCH' ? 'Not switched' : 'Not rejected', refusalText(e, 'Nothing was changed.')); },
      onCancel: () => setBusy(false),
    });
  };

  const statusText = status ? ahuRequestStatusLabel(status) : 'All';
  const period = from || to ? `${from ? formatInputDate(from) : 'Start'} to ${to ? formatInputDate(to) : 'Now'}` : 'All Time';
  const { exporting, exportPdf, exportExcel } = useRequestHistoryExport<AhuStateRequest>({
    reportName: REPORT_NAME,
    reportKey: 'ahu-state-requests',
    fileBase: 'ahu-state-requests',
    sheetName: 'AHU State Requests',
    title: reportL.title,
    subtitle: (n) => reportL.subtitle || `Status: ${statusText}  |  Period: ${period}  |  Total: ${n} request(s)`,
    head: AHU_REQUEST_REPORT_COLS.map((k) => reportL.columns[k]),
    toRows: (all) => ahuRequestReportRows(all, formatDateTime),
    columnStyles: { 0: { halign: 'center', cellWidth: 10 }, 7: { cellWidth: 45 }, 10: { cellWidth: 45 } },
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
          {canSwitch && selected.size > 0 && (
            <>
              <Button variant="success" onClick={() => setDecision({ action: 'SWITCH', ids: [...selected] })}>Switch selected ({selected.size})</Button>
              <Button variant="destructive" onClick={() => setDecision({ action: 'REJECT', ids: [...selected] })}>Reject ({selected.size})</Button>
            </>
          )}
          {total > 0 && <ExportMenu surface="ahu-state" onExportPdf={exportPdf} onExportExcel={exportExcel} busy={exporting} className={EXPORT_BUTTON_CLS} />}
        </div>
      </div>

      {error && !data ? (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {(error as { status?: number })?.status === 403 ? 'You do not have permission to view AHU requests.' : ((error as { message?: string })?.message || 'Could not load the requests.')}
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
                {canSwitch && (
                  <th className="w-12 px-4 py-2 text-left">
                    <input type="checkbox" className={CHECKBOX_CLS} aria-label="Select all requests you can switch or reject" disabled={shownDecidable.length === 0}
                      checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(shownDecidable.map((r) => r.id)))} />
                  </th>
                )}
                <th className="px-4 py-2 text-left text-xs font-semibold text-slate-600">AHU</th>
                <th className="px-4 py-2 text-left text-xs font-semibold text-slate-600">Requested</th>
                <th className="px-4 py-2 text-left text-xs font-semibold text-slate-600">Status</th>
                <th className="px-4 py-2 text-left text-xs font-semibold text-slate-600">Requested by</th>
                <th className="px-4 py-2 text-left text-xs font-semibold text-slate-600">Remarks</th>
                <th className="px-4 py-2 text-left text-xs font-semibold text-slate-600">Switched / rejected by</th>
                {canSwitch && <th className="px-4 py-2 text-right text-xs font-semibold text-slate-600">Action</th>}
              </tr>
            </thead>
            <tbody>
              {items.map((r) => (
                <tr key={r.id} className={selected.has(r.id) ? 'bg-brand-50/40' : 'hover:bg-slate-50'}>
                  {canSwitch && (
                    <td className="px-4 py-2.5 align-top">
                      {decidable(r) && (
                        <input type="checkbox" className={CHECKBOX_CLS} aria-label={`Select the request for ${r.ahuName ?? 'this AHU'}`} checked={selected.has(r.id)}
                          onChange={() => setSelected((s) => { const n = new Set(s); if (n.has(r.id)) n.delete(r.id); else n.add(r.id); return n; })} />
                      )}
                    </td>
                  )}
                  <td className="px-4 py-2.5 align-top">
                    <div className="font-semibold text-slate-800">{r.ahuName ?? '-'}</div>
                    {locationOf(r) && <div className="text-[11px] text-slate-400">{locationOf(r)}</div>}
                  </td>
                  <td className="px-4 py-2.5 align-top"><StateChip state={r.targetState} /></td>
                  <td className="px-4 py-2.5 align-top">
                    <RequestStatusChip status={r.status} labelOverride={ahuRequestStatusLabel(r.status)} />
                    {r.superAdminExempt && <div className="mt-1 text-[11px] text-slate-400">Switched at once (Super Admin)</div>}
                  </td>
                  <td className="px-4 py-2.5 align-top text-[13px] text-slate-600">
                    {r.requestedByName ?? '-'}
                    <div className="text-[11px] text-slate-400">{r.requestedAt ? formatDateTime(r.requestedAt) : ''}</div>
                  </td>
                  <td className="min-w-[12rem] max-w-sm px-4 py-2.5 align-top text-[13px] text-slate-700 whitespace-pre-wrap break-words">{r.requestRemarks || '-'}</td>
                  <td className="min-w-[12rem] max-w-sm px-4 py-2.5 align-top text-[13px] text-slate-600">
                    {r.decidedByName ? (
                      <>
                        <div>{r.decidedByName}{r.decidedAt ? <span className="text-[11px] text-slate-400"> · {formatDateTime(r.decidedAt)}</span> : null}</div>
                        {r.decisionRemarks && <div className="whitespace-pre-wrap break-words text-slate-700">{r.decisionRemarks}</div>}
                      </>
                    ) : <span className="text-slate-400">Not done yet</span>}
                  </td>
                  {canSwitch && (
                    <td className="px-4 py-2.5 text-right align-top">
                      {decidable(r) ? (
                        <div className="flex justify-end gap-1.5">
                          <Button size="sm" variant={r.targetState === 'ON' ? 'success' : 'default'} onClick={() => setDecision({ action: 'SWITCH', ids: [r.id] })}>Switch {r.targetState}</Button>
                          <Button size="sm" variant="destructive" onClick={() => setDecision({ action: 'REJECT', ids: [r.id] })}>Reject</Button>
                        </div>
                      ) : r.status === 'PENDING' && isOwnRequest(r.requestedBy, me) ? (
                        <span className="text-[11px] text-slate-500">Your request. Another user switches it.</span>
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
          title={decision.action === 'SWITCH' ? switchTitle(decisionItems) : `Reject ${decision.ids.length} request${decision.ids.length === 1 ? '' : 's'}`}
          remarksLabel={decision.action === 'SWITCH' ? 'Remarks' : 'Rejection reason'}
          confirmLabel={decision.action === 'SWITCH' ? switchLabel(decisionItems) : 'Reject'}
          confirmVariant={decision.action === 'SWITCH' ? 'success' : 'destructive'}
          busy={busy}
          onConfirm={(remarks) => decide(decision.action, decision.ids, remarks)}
          onClose={() => setDecision(null)}
        >
          <p>{decision.action === 'SWITCH' ? 'Each AHU switches to the requested state now.' : 'Rejecting changes nothing.'}</p>
          <ul className="max-h-40 list-disc overflow-y-auto pl-5" aria-label={decision.action === 'SWITCH' ? 'AHUs to switch' : 'Requests to reject'}>
            {decisionItems.map((r) => <li key={r.id}>{r.ahuName ?? r.ahuId}: {decision.action === 'SWITCH' ? `switch ${r.targetState}` : r.targetState} (requested by {r.requestedByName ?? '-'})</li>)}
          </ul>
        </RemarksActionDialog>
      )}
    </div>
  );
}

/** "Switch ON" / "Switch OFF" when every chosen request asks the same; "Switch" for a mix. */
function switchLabel(items: AhuStateRequest[]): string {
  const states = new Set(items.map((r) => r.targetState));
  return states.size === 1 ? `Switch ${[...states][0]}` : 'Switch';
}
function switchTitle(items: AhuStateRequest[]): string {
  return `${switchLabel(items)}: ${items.length} AHU${items.length === 1 ? '' : 's'}`;
}

export default AhuStatePage;
