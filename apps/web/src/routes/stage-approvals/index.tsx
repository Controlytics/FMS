import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import useSWR from 'swr';
import { apiClient } from '@/lib/api-client';
import { useToast } from '@/hooks/use-toast';
import { useReauth } from '@/hooks/use-reauth';
import { useDatetimeFormat } from '@/hooks/use-datetime-format';
import { useRoleColors } from '@/hooks/use-role-colors';
import { useCan } from '@/hooks/use-can';
import { ReauthDialog } from '@/components/reauth-dialog';
import { prettyStage, detailRows, type StageApprovalSummary } from '@/lib/stage-approval';
import { ALL_ROWS } from '@/lib/page-size';
import { inPieces } from '@digilog/shared';
import { StageApprovalDetailsCard } from '@/components/stage-approval-details';
import { SuperAdminRecordEditDialog, SuperAdminEditButton, useIsSuperAdmin, userOptions, type EditFieldSpec } from '@/components/super-admin-record-edit';
import { SuperAdminCycleEditDialog } from '@/components/super-admin-cycle-edit';
import { PageHeader } from '@/components/ui/page-header';
import { RemarksField, isRemarkValid } from '@/components/ui/remarks-field';
import { Pagination } from '@/components/ui/pagination';
import { usePageSize } from '@/hooks/use-pagination-config';

const APPROVAL_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'SUPERSEDED'];
/** Sentinel for the decided-by picker: "" means keep, this means clear. */
const CLEAR = '__clear__';

/**
 * The stage events the cycle editor should show for one approval — the steps
 * whose times / performers / readings the details card is built from. A reject
 * row (WASH_OUT -> WASH_IN with kind STAGE_INTERLOCK_*) is a decision, not a
 * wash, so it is left out.
 */
export function eventsForApproval(stageKey: string, events: any[]): any[] {
  const wanted = stageKey === 'WASH_OUT' ? ['WASH_IN', 'WASH_OUT'] : stageKey === 'DRY_OUT' ? ['DRY_IN', 'DRY_OUT'] : [];
  return (events ?? []).filter((e) =>
    e?.eventType === 'STATE_TRANSITION'
    && wanted.includes(e?.toState)
    && !(typeof e?.attributes?.kind === 'string' && e.attributes.kind.startsWith('STAGE_INTERLOCK_')));
}

const STATUS_CHIP: Record<string, string> = {
  PENDING: 'bg-amber-50 text-amber-700 border-amber-200',
  APPROVED: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  REJECTED: 'bg-rose-50 text-rose-700 border-rose-200',
  // Closed without a decision — neutral slate, not a pass/fail colour.
  SUPERSEDED: 'bg-slate-100 text-slate-600 border-slate-300',
};
const STATUS_LABEL: Record<string, string> = {
  PENDING: 'Pending', APPROVED: 'Approved', REJECTED: 'Rejected', SUPERSEDED: 'Closed (not decided)',
};

interface StageApprovalsPageProps {
  /**
   * Tablet only. The /m wrapper renders THIS page for its Stage Approvals tab
   * (one implementation — a separate tablet copy drifted from the web page).
   * The wrapper owns the Android back button, the page owns its dialogs, so the
   * page publishes a "close my topmost dialog" function here. It returns true
   * when it closed something (or a signed request is in flight and back must
   * not abandon it), false when there was nothing open.
   */
  overlayBackRef?: MutableRefObject<(() => boolean) | null>;
}

/** The most rows one page of the All tab may ask for (the API's LIST_ANSWER_ROW_CAP). */
const ALL_LIST_MAX_PAGE = 5_000;

export function StageApprovalsPage({ overlayBackRef }: StageApprovalsPageProps = {}) {
  const { toast } = useToast();
  const reauth = useReauth();
  const { formatDateTime } = useDatetimeFormat();
  // Phase 5C: button gating via useCan(). Both approve and reject share the
  // STAGE_APPROVAL_DECIDE backend permission (separate tree nodes for audit
  // granularity). A STAGE_APPROVAL_VIEW-only user previously saw Approve/Reject
  // buttons that 403'd on submit — they are now hidden (UNGATED → gated correction).
  const can = useCan();
  const [tab, setTab] = useState<'queue' | 'all'>('queue');

  // ── SUPER_ADMIN edit (2026-09-05, operator request) ──────────────────────
  // Two existing dialogs, no new editor: the approval RECORD (who/when/status/
  // remarks) through PUT /api/super-admin/filter-data/stage-approvals/:id, and
  // the stage DETAILS (the cycle + the wash / dry events the card is derived
  // from) through the cycle editor and the console's audited cycle/event PUTs.
  const isSuperAdmin = useIsSuperAdmin();
  const { data: usersData } = useSWR<any>(isSuperAdmin ? `/api/users?page=1&limit=${ALL_ROWS}` : null);
  const users: any[] = usersData?.data ?? [];
  const { data: rolesData } = useSWR<Array<{ name: string; displayName?: string }>>(isSuperAdmin ? '/api/roles' : null);
  // Display names for the "another <role> must sign off" line (any reader; /active is open).
  const { roleLabels } = useRoleColors();
  const roles = Array.isArray(rolesData) ? rolesData : [];
  const [saEditRow, setSaEditRow] = useState<StageApprovalSummary | null>(null);
  const [cycleEdit, setCycleEdit] = useState<{ cycle: any; events: any[]; title: string } | null>(null);
  const [cycleEditLoading, setCycleEditLoading] = useState<string | null>(null);
  // Per-row "Details" expander — the stage details are useful on the archive
  // rows too, which have no decision dialog to show them in.
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const toggleExpanded = (id: string) =>
    setExpanded((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const openCycleEdit = async (r: StageApprovalSummary) => {
    if (!r.cycleId) { toast.error('No cycle', 'This approval is not bound to a cleaning cycle.'); return; }
    setCycleEditLoading(r.id);
    try {
      const cycle = await apiClient.get<any>(`/api/filters/cycles/${r.cycleId}`);
      setCycleEdit({
        cycle,
        events: eventsForApproval(r.stageKey, cycle?.events ?? []),
        title: `Edit ${prettyStage(r.stageKey)} stage details - ${r.detailsSnapshot?.filterName ?? r.filterId}`,
      });
    } catch (e: any) {
      toast.error('Failed', e?.message ?? 'Could not load the cleaning cycle');
    } finally {
      setCycleEditLoading(null);
    }
  };

  const approvalFields: EditFieldSpec[] = [
    { key: 'status', label: 'Status', type: 'select', required: true, options: APPROVAL_STATUSES.map((v) => ({ value: v, label: STATUS_LABEL[v] ?? v })),
      help: 'APPROVED / REJECTED need a decided-by and decided-at; PENDING must have neither. Changing the status here does NOT run the approve / reject side effects (no event, no filter move, no notification).' },
    { key: 'approverRole', label: 'Approver role', type: 'select', required: true,
      options: roles.map((x) => ({ value: x.name, label: x.displayName ? `${x.displayName} (${x.name})` : x.name })) },
    { key: 'requestedBy', label: 'Requested by (performer)', type: 'select', options: userOptions(users),
      emptyOption: saEditRow ? `-- keep current (${saEditRow.requestedByName}) --` : '-- keep current --' },
    { key: 'requestedAt', label: 'Requested at', type: 'datetime', required: true },
    { key: 'decidedBy', label: 'Decided by', type: 'select',
      options: [{ value: CLEAR, label: '(clear - no decider)' }, ...userOptions(users)],
      emptyOption: saEditRow?.decidedByName ? `-- keep current (${saEditRow.decidedByName}) --` : '-- keep current (none) --' },
    { key: 'decidedAt', label: 'Decided at', type: 'datetime' },
    { key: 'decisionRemarks', label: 'Decision remarks', type: 'textarea' },
  ];

  const saveApproval = async (changed: Record<string, any>, reason: string, pw?: string) => {
    if (!saEditRow) return;
    const body: Record<string, any> = { ...changed, _changeReason: reason };
    if (body.decidedBy === CLEAR) body.decidedBy = '';
    // A blanked datetime arrives as '' from the dialog; the server reads '' as clear.
    const url = `/api/super-admin/filter-data/stage-approvals/${saEditRow.id}`;
    return pw ? apiClient.putWithReauth(url, body, pw) : apiClient.put(url, body);
  };

  const { data: queueData, error: queueError, mutate: mutateQueue } = useSWR<{ data: StageApprovalSummary[] }>('/api/stage-approvals/queue', { refreshInterval: 30000 });
  // 2026-10-17 load test (operator decision): the "All" tab asked for every
  // approval ever made (1.0 M rows after a year → 39 s, then failure). It shows
  // every PENDING row plus the last 30 days; the key is fixed per mount. Paged
  // since 2026-12-03 (I-1): 30 days alone was 84,080 approvals on the one-year
  // copy and failed (500). The server answers EVERY pending row pinned
  // (`pending`, any age) plus one page of the decided rows, newest first,
  // with a "10,000+" total — pending rows are never pushed onto a later page.
  const [allSince] = useState(() => new Date(Date.now() - 30 * 86_400_000).toISOString());
  const [allPage, setAllPage] = useState(1);
  const [pickedPageSize, setAllPageSize] = usePageSize();
  const allLimit = Math.min(pickedPageSize, ALL_LIST_MAX_PAGE);
  const { data: allData, error: allError, mutate: mutateAll } = useSWR<{ data: StageApprovalSummary[]; pending?: StageApprovalSummary[]; total?: number; totalCapped?: boolean }>(
    `/api/stage-approvals?from=${encodeURIComponent(allSince)}&page=${allPage}&limit=${allLimit}`,
  );

  const queue = queueData?.data ?? [];
  const all = allData?.data ?? [];
  const allPinnedPending = allData?.pending ?? [];

  // Single-item decision dialog.
  const [dlg, setDlg] = useState<{ item: StageApprovalSummary; action: 'approve' | 'reject' } | null>(null);
  // Bulk decision dialog (acts on the current selection within the queue).
  const [bulkDlg, setBulkDlg] = useState<'approve' | 'reject' | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [remarks, setRemarks] = useState('');
  const [busy, setBusy] = useState(false);
  // Stash for per-item failures collected during a bulk run, read back in onSuccess.
  const bulkFailures = useRef<{ name: string; msg: string }[]>([]);

  const refresh = () => { mutateQueue(); mutateAll(); };
  const openDlg = (item: StageApprovalSummary, action: 'approve' | 'reject') => { setDlg({ item, action }); setRemarks(''); };

  const switchTab = (t: 'queue' | 'all') => { setTab(t); setSelected(new Set()); };

  const toggleOne = (id: string) =>
    setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  // Rows this reader performed themselves are un-actionable under segregation of
  // duties (server flag — see StageApprovalSummary.selfRequested). They stay in
  // the queue for a different approver, but must never enter a selection: a bulk
  // run including one burns the signature and returns that item as failed.
  const decidable = queue.filter((q) => !q.selfRequested);
  const allSelected = decidable.length > 0 && decidable.every((q) => selected.has(q.id));
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(decidable.map((q) => q.id)));
  const openBulk = (action: 'approve' | 'reject') => { setBulkDlg(action); setRemarks(''); };

  const submit = () => {
    if (!dlg) return;
    const { item, action } = dlg;
    // An approval says why too, not only a rejection (D03-13, 2026-10-22). The
    // button waits for it (2026-12-01: no toast-only check); this is the backstop.
    if (!isRemarkValid(remarks)) return;
    const url = `/api/stage-approvals/${item.id}/${action}`;
    const body: Record<string, unknown> = { remarks: remarks.trim() };
    const reauthAction = action === 'approve' ? 'APPROVE_CLEANING_STAGE' : 'REJECT_CLEANING_STAGE';

    setBusy(true);
    reauth.execute(reauthAction, async (pw?: string) => {
      if (pw) await apiClient.postWithReauth(url, body, pw);
      else await apiClient.post(url, body);
    }, {
      onSuccess: () => {
        toast.success('Done', action === 'approve' ? 'Cleaning stage approved' : 'Cleaning stage rejected');
        setDlg(null); setBusy(false); refresh();
      },
      onError: (e: any) => { toast.error('Failed', e?.message ?? 'Action failed'); setBusy(false); },
      // A dismissed password prompt is not a failure (2026-10-21, D-OPS-8).
      onCancel: () => setBusy(false),
    });
  };

  const submitBulk = () => {
    if (!bulkDlg) return;
    const action = bulkDlg;
    const ids = decidable.filter((q) => selected.has(q.id)).map((q) => q.id);
    if (ids.length === 0) { setBulkDlg(null); return; }
    // Backend caps the batch at 200 — give a clear message instead of a raw 400.
    if (ids.length > 200) { toast.error('Too many selected', 'Approve/reject at most 200 at a time.'); return; }
    if (!isRemarkValid(remarks)) return; // the button waits for it (2026-12-01)
    const cleanRemarks = remarks.trim();
    const reauthAction = action === 'approve' ? 'APPROVE_CLEANING_STAGE' : 'REJECT_CLEANING_STAGE';

    setBusy(true);
    bulkFailures.current = [];
    // One password signs the whole batch. The callback may run TWICE: first with
    // pw=undefined (the always-on reauth gate 401s the WHOLE request before any
    // decision is made, and the REAUTH error re-throws to pop the dialog), then
    // with pw set. Idempotent: the passwordless pass acts on nothing, so the
    // password-bearing retry can't double-apply. When NOT ONE selected item can be
    // decided (another role's, the user's own stage, already decided …) the server
    // answers the per-item failures at once, with no password asked (AZ-07,
    // 2026-12-10), and the same failure message below is shown.
    reauth.execute(reauthAction, async (pw?: string) => {
      // ONE /bulk-decide request signs + processes the whole selection instead of
      // N sequential POSTs. Per-item failures come back in results[]; REAUTH errors
      // propagate (not caught) so useReauth opens/keeps the password dialog.
      const url = '/api/stage-approvals/bulk-decide';
      type BulkResp = { results: { id: string; status: string; error?: { message?: string } }[] };
      // SEC-15 (2026-12-14): at most 5,000 ids per request; a longer selection goes in pieces, all under this one password.
      const results: BulkResp['results'] = [];
      for (const piece of inPieces(ids)) {
        const body: Record<string, unknown> = { ids: piece, action, remarks: cleanRemarks };
        const resp = pw
          ? await apiClient.postWithReauth<BulkResp>(url, body, pw)
          : await apiClient.post<BulkResp>(url, body);
        results.push(...(resp?.results ?? []));
      }
      bulkFailures.current = results
        .filter((r) => r.status === 'failed')
        .map((r) => {
          const item = queue.find((q) => q.id === r.id);
          return { name: item?.detailsSnapshot?.filterName ?? item?.filterId ?? r.id, msg: r.error?.message ?? 'Failed' };
        });
    }, {
      onSuccess: () => {
        const failed = bulkFailures.current.length;
        const ok = ids.length - failed;
        const verb = action === 'approve' ? 'approved' : 'rejected';
        if (failed === 0) {
          toast.success('Done', `${ok} stage${ok === 1 ? '' : 's'} ${verb}`);
        } else if (ok === 0) {
          toast.error('Failed', `None ${verb}: ${bulkFailures.current.map((f) => f.name).join(', ')}`);
        } else {
          toast.error('Partially done', `${ok} ${verb}, ${failed} failed: ${bulkFailures.current.map((f) => f.name).join(', ')}`);
        }
        setBulkDlg(null); setBusy(false); setSelected(new Set()); refresh();
      },
      onError: (e: any) => { toast.error('Failed', e?.message ?? 'Action failed'); setBusy(false); },
      onCancel: () => setBusy(false),
    });
  };

  // A plain render function, NOT an inline component: an inline `const Row =
  // () => …` gets a new identity on every page render, so React unmounted and
  // remounted every row (427 on the All tab) on each state change — including
  // the per-row Details toggle added 2026-09-05, which made a single click
  // rebuild the whole list and drop focus.
  const renderRow = (r: StageApprovalSummary, inQueue: boolean) => (
    <div key={r.id}>
    <div className={`grid ${inQueue ? 'grid-cols-[auto_1.6fr_1fr_1fr_auto]' : 'grid-cols-[1.6fr_1fr_1fr_auto]'} items-center gap-3 px-4 py-3 hover:bg-slate-50/50`}>
      {inQueue && (
        <input type="checkbox" checked={selected.has(r.id)} onChange={() => toggleOne(r.id)}
          disabled={r.selfRequested}
          aria-label={`Select ${r.detailsSnapshot?.filterName ?? r.filterId}`}
          className="w-4 h-4 accent-teal-600 [@media(pointer:coarse)]:w-6 [@media(pointer:coarse)]:h-6 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40" />
      )}
      <div>
        <div className="text-[14px] font-medium text-slate-800">{r.detailsSnapshot?.filterName ?? r.filterId}</div>
        <div className="text-[11px] text-slate-400">
          {prettyStage(r.stageKey)} · {[r.detailsSnapshot?.block, r.detailsSnapshot?.ahu].filter(Boolean).join(' / ') || '—'}
        </div>
      </div>
      <div className="text-[12px] text-slate-600">
        <div>By: <span className="font-mono">{r.requestedByName}</span></div>
        <div className="text-[11px] text-slate-400">{formatDateTime(r.requestedAt)}</div>
        {r.decidedByName && <div>{r.status === 'APPROVED' ? 'Approved' : 'Rejected'}: <span className="font-mono">{r.decidedByName}</span></div>}
      </div>
      <div>
        <span className={`inline-block text-[11px] font-semibold px-2 py-0.5 rounded-full border ${STATUS_CHIP[r.status] ?? 'bg-slate-100 text-slate-500 border-slate-200'}`}>
          {inQueue ? 'Verify now' : (STATUS_LABEL[r.status] ?? r.status)}
        </span>
        {/* The decision's remarks on APPROVED rows too (2026-12-01), not only rejected ones. */}
        {(r.status === 'REJECTED' || r.status === 'APPROVED') && r.decisionRemarks && (
          <div className={`text-[11px] mt-1 break-words ${r.status === 'REJECTED' ? 'text-rose-500' : 'text-slate-500'}`} data-testid="stage-decision-remarks">{r.decisionRemarks}</div>
        )}
      </div>
      <div className="flex items-center gap-2 justify-end">
        <button onClick={() => toggleExpanded(r.id)} aria-expanded={expanded.has(r.id)}
          className="px-2.5 py-1.5 rounded-lg text-[12px] [@media(pointer:coarse)]:min-h-10 font-semibold text-slate-600 border border-slate-200 hover:bg-slate-50">
          {expanded.has(r.id) ? 'Hide details' : 'Details'}
        </button>
        {isSuperAdmin && <SuperAdminEditButton onClick={() => setSaEditRow(r)} title="Edit approval record (Super Admin)" />}
        {inQueue ? (
          r.selfRequested ? (
            // Segregation of duties: this reader performed the stage, so both
            // endpoints would 403 AFTER the password was accepted. Say why
            // instead of offering a button that can only fail.
            <span className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1 text-right">
              You performed this stage — another {roleLabels[r.approverRole] || r.approverRole} must sign off.
            </span>
          ) : (
          <>
            {can('stage_approvals.approve') && (
              <button onClick={() => openDlg(r, 'approve')} className="px-3 py-1.5 rounded-lg text-[12px] [@media(pointer:coarse)]:min-h-10 font-semibold text-white bg-emerald-600 hover:bg-emerald-700">Verify & Approve</button>
            )}
            {can('stage_approvals.reject') && (
              <button onClick={() => openDlg(r, 'reject')} className="px-3 py-1.5 rounded-lg text-[12px] [@media(pointer:coarse)]:min-h-10 font-semibold text-rose-600 border border-rose-200 hover:bg-rose-50">Reject</button>
            )}
          </>
          )
        ) : null}
      </div>
    </div>
    {expanded.has(r.id) && (
      <div className="px-4 pb-4 pt-1 space-y-2 bg-slate-50/40">
        {/* Which filter this is, before what the stage recorded (OQ TS-07 15.3); the decision dialog shows the same rows. */}
        {r.detailsSnapshot && (
          <div className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-100" data-testid="stage-filter-details">
            {detailRows(r.detailsSnapshot).map((row) => (
              <div key={row.label} className="flex items-center justify-between gap-3 px-3 py-1.5">
                <span className="text-[11px] text-slate-500 shrink-0">{row.label}</span>
                <span className="text-[13px] font-medium text-slate-700 text-right break-words">{row.value}</span>
              </div>
            ))}
          </div>
        )}
        <StageApprovalDetailsCard stageKey={r.stageKey} details={r.stageDetails}
          decision={{ status: r.status, decidedByName: r.decidedByName, decidedAt: r.decidedAt, decisionRemarks: r.decisionRemarks }}
          onEdit={isSuperAdmin ? () => { if (cycleEditLoading !== r.id) void openCycleEdit(r); } : undefined} />
      </div>
    )}
    </div>
  );

  const list = tab === 'queue' ? queue : [...allPinnedPending, ...all];
  // A failed read is an error with Retry, never "Nothing awaiting your approval."
  // (2026-10-21, D-OPS-6; the PM pages' M79 pattern). Only while there is no
  // data to show: a failed background refresh keeps the last good list.
  const listError: any = tab === 'queue' ? (queueData ? null : queueError) : (allData ? null : allError);
  const reloadList = () => (tab === 'queue' ? mutateQueue() : mutateAll());
  const bulkCount = decidable.filter((q) => selected.has(q.id)).length;

  // Re-published every render so the function always sees current state.
  if (overlayBackRef) {
    overlayBackRef.current = () => {
      if (reauth.isOpen) { reauth.cancel(); setBusy(false); return true; }
      if (busy) return true;
      // The two SUPER_ADMIN editors close through their own controls (they hold
      // unsaved input); back is swallowed rather than dropping out to Home.
      if (saEditRow || cycleEdit) return true;
      if (dlg) { setDlg(null); return true; }
      if (bulkDlg) { setBulkDlg(null); return true; }
      return false;
    };
  }
  useEffect(() => () => { if (overlayBackRef) overlayBackRef.current = null; }, [overlayBackRef]);

  return (
    <div className="p-6 max-w-5xl mx-auto">
      <PageHeader
        className="mb-5"
        title="Stage Approvals"
        subtitle="Cleaning stages (Wash Out / Dry Out) paused at the QA interlock. Verify the filter details, then approve to release the operator or reject to send it back for re-cleaning. Your password is your signature."
      />

      <div className="flex items-center gap-2 mb-4">
        <button onClick={() => switchTab('queue')} className={`px-4 py-2 rounded-lg text-sm font-semibold [@media(pointer:coarse)]:min-h-11 ${tab === 'queue' ? 'text-white bg-brand-600' : 'text-slate-600 bg-slate-100'}`}>
          To Action {queue.length > 0 && <span className="ml-1 px-1.5 rounded-full bg-white/30 text-[11px]">{queue.length}</span>}
        </button>
        <button onClick={() => switchTab('all')} className={`px-4 py-2 rounded-lg text-sm font-semibold [@media(pointer:coarse)]:min-h-11 ${tab === 'all' ? 'text-white bg-brand-600' : 'text-slate-600 bg-slate-100'}`}>All</button>
      </div>

      {/* Bulk selection toolbar — queue tab only (only PENDING items are actionable). */}
      {tab === 'queue' && decidable.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 mb-3">
          <label className="flex items-center gap-2 text-[13px] text-slate-600 cursor-pointer select-none">
            <input type="checkbox" checked={allSelected}
              ref={(el) => { if (el) el.indeterminate = bulkCount > 0 && !allSelected; }}
              onChange={toggleAll} className="w-4 h-4 accent-teal-600 [@media(pointer:coarse)]:w-6 [@media(pointer:coarse)]:h-6 cursor-pointer" />
            {bulkCount > 0 ? `${bulkCount} selected` : 'Select all'}
          </label>
          {bulkCount > 0 && (
            <div className="flex items-center gap-2 sm:ml-auto">
              {can('stage_approvals.approve') && (
                <button onClick={() => openBulk('approve')} className="px-3 py-1.5 rounded-lg text-[12px] [@media(pointer:coarse)]:min-h-10 font-semibold text-white bg-emerald-600 hover:bg-emerald-700">Approve Selected ({bulkCount})</button>
              )}
              {can('stage_approvals.reject') && (
                <button onClick={() => openBulk('reject')} className="px-3 py-1.5 rounded-lg text-[12px] [@media(pointer:coarse)]:min-h-10 font-semibold text-rose-600 border border-rose-200 hover:bg-rose-50">Reject Selected ({bulkCount})</button>
              )}
              <button onClick={() => setSelected(new Set())} className="px-3 py-1.5 rounded-lg text-[12px] [@media(pointer:coarse)]:min-h-10 font-semibold text-slate-500 hover:bg-slate-100">Clear</button>
            </div>
          )}
        </div>
      )}

      <div className="border border-slate-200 rounded-xl bg-white overflow-hidden divide-y divide-slate-100">
        {listError ? (
          <div role="alert" className="py-10 px-6 text-center space-y-2">
            <p className="text-[14px] font-semibold text-red-700">
              {listError?.status === 403 ? 'You do not have permission to view stage approvals' : 'Could not load the stage approvals'}
            </p>
            <p className="text-[13px] text-slate-500">{listError?.message || 'The server did not answer.'}</p>
            {listError?.status !== 403 && (
              <button onClick={() => reloadList()} className="mt-1 px-4 py-2 rounded-lg text-[13px] font-semibold text-white bg-brand-600 hover:bg-brand-700 [@media(pointer:coarse)]:min-h-11">Retry</button>
            )}
          </div>
        ) : list.length === 0 ? (
          <div className="text-sm text-slate-400 py-12 text-center">{tab === 'queue' ? 'Nothing awaiting your approval.' : 'No stage approvals yet.'}</div>
        ) : (
          list.map((r) => renderRow(r, tab === 'queue'))
        )}
      </div>
      {tab === 'all' && !listError && (allData?.total ?? 0) > 0 && (
        <Pagination
          className="mt-2"
          page={allPage}
          pageSize={allLimit}
          totalItems={allData?.total ?? 0}
          totalCapped={!!allData?.totalCapped}
          pageRows={all.length}
          onPageChange={setAllPage}
          onPageSizeChange={(size) => { setAllPageSize(size); setAllPage(1); }}
        />
      )}

      {/* Verify + decide dialog (single) */}
      {dlg && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => !busy && setDlg(null)}>
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md max-h-[90vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
            <div className="px-6 py-4 rounded-t-2xl text-white shrink-0" style={{ background: 'linear-gradient(to right, var(--theme-gradient-from), var(--theme-gradient-to))' }}>
              <h3 className="font-bold">{dlg.action === 'approve' ? 'Verify & approve stage' : 'Reject stage'}</h3>
              <p className="text-white/80 text-[12px] mt-0.5">{prettyStage(dlg.item.stageKey)} — {dlg.item.detailsSnapshot?.filterName ?? dlg.item.filterId}</p>
            </div>
            <div className="p-6 space-y-4 overflow-y-auto">
              {/* Frozen detail snapshot the approver verifies */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/60 divide-y divide-slate-100">
                {detailRows(dlg.item.detailsSnapshot).map((row) => (
                  <div key={row.label} className="flex items-center justify-between px-3 py-1.5">
                    <span className="text-xs text-slate-500">{row.label}</span>
                    <span className="text-[13px] font-medium text-slate-700">{row.value}</span>
                  </div>
                ))}
              </div>
              {/* What the stage actually recorded (server-derived from the cycle events). */}
              <StageApprovalDetailsCard stageKey={dlg.item.stageKey} details={dlg.item.stageDetails} />
              {dlg.action === 'reject' && (
                <p className="text-[12px] text-rose-600 bg-rose-50 border border-rose-100 rounded-lg px-3 py-2">
                  Rejecting sends this filter back to <b>{prettyStage(dlg.item.rejectToStateKey)}</b> for re-cleaning.
                </p>
              )}
              <RemarksField value={remarks} onChange={setRemarks} label="Remarks" rows={3} danger={dlg.action === 'reject'}
                placeholder={dlg.action === 'reject' ? 'Reason for rejection (required)' : 'What was checked (required)'}
                testId="stage-decision-remarks" className="" />
            </div>
            <div className="px-6 py-4 bg-slate-50 rounded-b-2xl flex justify-end gap-2 shrink-0">
              <button onClick={() => setDlg(null)} disabled={busy} className="px-4 py-2 rounded-lg text-sm font-semibold [@media(pointer:coarse)]:min-h-11 text-slate-600 hover:bg-slate-100">Cancel</button>
              <button onClick={submit} disabled={busy || !isRemarkValid(remarks)}
                className={`px-4 py-2 rounded-lg text-sm font-semibold [@media(pointer:coarse)]:min-h-11 text-white disabled:opacity-50 ${dlg.action === 'reject' ? 'bg-rose-600 hover:bg-rose-700' : 'bg-emerald-600 hover:bg-emerald-700'}`}>
                {busy ? 'Working…' : (dlg.action === 'reject' ? 'Reject' : 'Approve')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk decide dialog */}
      {bulkDlg && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => !busy && setBulkDlg(null)}>
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md" onClick={(e) => e.stopPropagation()}>
            <div className="px-6 py-4 rounded-t-2xl text-white" style={{ background: 'linear-gradient(to right, var(--theme-gradient-from), var(--theme-gradient-to))' }}>
              <h3 className="font-bold">{bulkDlg === 'approve' ? `Approve ${bulkCount} stage${bulkCount === 1 ? '' : 's'}` : `Reject ${bulkCount} stage${bulkCount === 1 ? '' : 's'}`}</h3>
              <p className="text-white/80 text-[12px] mt-0.5">Your password signs all {bulkCount} {bulkCount === 1 ? 'approval' : 'approvals'} below.</p>
            </div>
            <div className="p-6 space-y-4">
              {/* List of the filters being acted on so the approver can verify scope. */}
              <div className="rounded-xl border border-slate-200 bg-slate-50/60 divide-y divide-slate-100 max-h-48 overflow-auto">
                {decidable.filter((q) => selected.has(q.id)).map((q) => (
                  <div key={q.id} className="flex items-center justify-between px-3 py-1.5 gap-2">
                    <span className="text-[13px] font-medium text-slate-700 truncate">{q.detailsSnapshot?.filterName ?? q.filterId}</span>
                    <span className="text-[11px] text-slate-400 whitespace-nowrap">{prettyStage(q.stageKey)}</span>
                  </div>
                ))}
              </div>
              {bulkDlg === 'reject' && (
                <p className="text-[12px] text-rose-600 bg-rose-50 border border-rose-100 rounded-lg px-3 py-2">
                  Each filter is sent back to its prior cleaning stage (Wash Out → Wash In, Dry Out → Dry In) for re-cleaning. The same reason applies to all selected filters.
                </p>
              )}
              <RemarksField value={remarks} onChange={setRemarks} label="Remarks" rows={3} danger={bulkDlg === 'reject'}
                placeholder={bulkDlg === 'reject' ? 'Reason for rejection (required, applies to all)' : 'What was checked (required, applies to all)'}
                testId="stage-bulk-remarks" className="" />
            </div>
            <div className="px-6 py-4 bg-slate-50 rounded-b-2xl flex justify-end gap-2">
              <button onClick={() => setBulkDlg(null)} disabled={busy} className="px-4 py-2 rounded-lg text-sm font-semibold [@media(pointer:coarse)]:min-h-11 text-slate-600 hover:bg-slate-100">Cancel</button>
              <button onClick={submitBulk} disabled={busy || !isRemarkValid(remarks)}
                className={`px-4 py-2 rounded-lg text-sm font-semibold [@media(pointer:coarse)]:min-h-11 text-white disabled:opacity-50 ${bulkDlg === 'reject' ? 'bg-rose-600 hover:bg-rose-700' : 'bg-emerald-600 hover:bg-emerald-700'}`}>
                {busy ? 'Working…' : (bulkDlg === 'reject' ? `Reject ${bulkCount}` : `Approve ${bulkCount}`)}
              </button>
            </div>
          </div>
        </div>
      )}

      {saEditRow && (
        <SuperAdminRecordEditDialog
          open
          title={`Edit stage approval - ${saEditRow.detailsSnapshot?.filterName ?? saEditRow.filterId}`}
          subtitle={`${prettyStage(saEditRow.stageKey)} · attempt ${saEditRow.attemptSeq} · Super Admin edit, written to the database and recorded in the audit trail`}
          fields={approvalFields}
          initial={{
            status: saEditRow.status, approverRole: saEditRow.approverRole, requestedBy: '', requestedAt: saEditRow.requestedAt,
            decidedBy: '', decidedAt: saEditRow.decidedAt ?? '', decisionRemarks: saEditRow.decisionRemarks ?? '',
          }}
          onSave={saveApproval}
          onSaved={() => { toast.success('Stage approval updated', 'Recorded in the audit trail'); refresh(); }}
          onClose={() => setSaEditRow(null)}
        />
      )}
      {cycleEdit && (
        <SuperAdminCycleEditDialog cycle={cycleEdit.cycle} events={cycleEdit.events} title={cycleEdit.title}
          onClose={() => setCycleEdit(null)} onSaved={() => { toast.success('Stage details updated', 'Recorded in the audit trail'); refresh(); }} />
      )}

      <ReauthDialog open={reauth.isOpen} password={reauth.password} error={reauth.error} isVerifying={reauth.isVerifying}
        onPasswordChange={reauth.setPassword} onConfirm={reauth.confirm} onCancel={() => { reauth.cancel(); setBusy(false); }} />
    </div>
  );
}
