import { useState, useMemo, Fragment } from 'react';
import useSWR, { mutate } from 'swr';
import { useReplacementFiltersEnabled } from '@/hooks/use-replacement-filters-enabled';
import { useAuth } from '@/hooks/use-auth';
import { useToast } from '@/hooks/use-toast';
import { useDatetimeFormat } from '@/hooks/use-datetime-format';
// scheduleDate is a DATE column: its own calendar day in every zone (2026-12-02;
// formatDate read it as an instant, a day early west of UTC). Times stay on formatDate.
import { useDateColumnFormat } from '@/lib/date-column';
import { DateInput } from '@/components/ui/date-input';
import { useReauth } from '@/hooks/use-reauth';
import { inPieces } from '@digilog/shared';
import { DecisionRemarksDialog } from '@/components/decision-remarks-dialog';
import { ReauthDialog } from '@/components/reauth-dialog';
import { apiClient, apiErrorFromResponse } from '@/lib/api-client';
import { createReport } from '@/lib/pdf-report';
import { requireExportReauth, isReauthCancelled } from '@/lib/report-export-log';
import { downloadReportFile } from '@/lib/report-copy';
import { useExportLimit } from '@/hooks/use-export-limit';
import { ExportMenu } from '@/components/ExportMenu';
import { SendForReviewButton } from '@/components/SendForReviewButton';
import { UploadValidationResult } from '@/components/upload-validation-result';
import { Pagination } from '@/components/ui/pagination';
import { apiUrl } from '@/lib/url-utils';
import { downloadName } from '@/lib/download-name';
import { PageHeader } from '@/components/ui/page-header';
import { usePageSize } from '@/hooks/use-pagination-config';
import { RemarksField, isRemarkValid } from '@/components/ui/remarks-field';
import { useApprovedRecordEditMode, canEditApprovedRecord, ApprovedRecordEditConfirm, EditedAfterApprovalNote } from '@/components/approved-record-edit';
import { LoadError, loadFailure } from '@/components/ui/load-error';
import { NewReplacementDialog } from './components/new-replacement-dialog';

// Show "NA" when a value wasn't entered (null/empty/whitespace) or was a stray
// "[object Object]" from a non-text spreadsheet cell.
const naText = (v: unknown): string => {
  const s = (v ?? '').toString().trim();
  return !s || s === '[object Object]' ? 'NA' : s;
};

// Filters belonging to one AHU — rendered inside an expanded Replacement
// Schedule row (gated per-role by SUPER_ADMIN). Lazy-fetched on expand.
//
// The last column is each filter's REPLACEMENT status for the AHU's approved
// schedule rows (operator 2026-10-24: it showed the cleaning stage, "To Be
// Cleaned", which says nothing about replacement). A filter is Completed for a
// row when the row's `replacements` (server: creditedFiltersByEntry) holds it.
// A filter gets a line only for the rows it belongs to (`memberFilterIds`: the
// row's micron, kept in step with the AHU — 2026-10-26), so a 15 µm filter is
// not listed as Pending on the 1 µm row.
function AhuFiltersRow({ ahuId, identMap, entries }: { ahuId: string; identMap: Map<string, string[]>; entries: any[] }) {
  const { formatDate } = useDatetimeFormat();
  const { formatDateColumn } = useDateColumnFormat();
  const { data, error, isLoading, mutate: reload } = useSWR<any>(ahuId ? `/api/hierarchy/filters?ahuId=${ahuId}` : null);
  const failed = loadFailure(error, data);
  const filters: any[] = data?.data ?? [];
  const tasks = entries.filter((e) => e.approvalStatus === 'APPROVED');
  // Older API (no memberFilterIds): every row of the AHU, as before.
  const rowsOf = (filterId: string) => tasks.filter((t) => !Array.isArray(t.memberFilterIds) || t.memberFilterIds.includes(filterId));
  const replacementOf = (task: any, filterId: string) =>
    (task.replacements ?? []).find((r: any) => r.filterId === filterId) as { performedAt: string; performedByName?: string | null } | undefined;
  // A failed read is an error with Retry, never "No filters under this AHU" (2026-12-02, F-07).
  if (failed) return <LoadError compact error={failed} onRetry={() => reload()} what="this AHU's filters" />;
  if (isLoading) return <div className="px-8 py-3 text-[12px] text-slate-400">Loading filters…</div>;
  if (filters.length === 0) return <div className="px-8 py-3 text-[12px] text-slate-400">No filters under this AHU.</div>;
  return (
    <div className="px-8 py-3 bg-slate-50/70">
      <table className="w-full text-[12px]">
        <thead>
          <tr className="[&>th]:text-left [&>th]:px-2 [&>th]:py-1 [&>th]:text-[11px] [&>th]:font-semibold [&>th]:text-slate-500">
            <th>Filter</th><th>RFID</th><th>Micron</th><th>Filter Dimensions</th><th>Replacement</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {filters.map((f) => {
            const attrs = f.attributes ?? {};
            const rfid = (identMap.get(f.id) ?? []).join(', ');
            const rows = rowsOf(f.id);
            return (
              <tr key={f.id} className="[&>td]:px-2 [&>td]:py-1 text-slate-600">
                <td className="font-medium text-slate-800">{f.name}{f.filterSet ? <span className="ml-1.5 text-[11px] font-semibold text-indigo-500">Set {String(f.filterSet).replace('SET_', '')}</span> : null}</td>
                <td className="font-mono text-slate-500">{rfid || '—'}</td>
                <td>{naText(attrs.micronSize)}</td>
                <td>{naText(attrs.filterSize)}</td>
                <td>
                  {rows.length === 0 ? (
                    <span className="text-slate-400">No approved replacement</span>
                  ) : rows.map((task) => {
                    const done = replacementOf(task, f.id);
                    return (
                      <div key={task.id} className="flex items-center gap-1.5 py-0.5 whitespace-nowrap">
                        {rows.length > 1 && (
                          <span className="text-slate-500">Micron {naText(task.filterMicron)} · {formatDateColumn(task.scheduleDate)}:</span>
                        )}
                        {done ? (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full border text-[11px] font-medium bg-green-50 text-green-700 border-green-200"
                            title={done.performedByName ? `Replaced by ${done.performedByName}` : undefined}>
                            Completed · {formatDate(done.performedAt)}
                          </span>
                        ) : (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full border text-[11px] font-medium bg-amber-50 text-amber-700 border-amber-200">Pending</span>
                        )}
                      </div>
                    );
                  })}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// Group rows by AHU → Micron for the merged (rowspan) table layout. Sorts a
// copy by AHU → Micron → Filter Dimensions → date, then tags each row with its
// first-of-group flags + span counts. Used by both the schedule table and the
// upload preview so they render identically.
const byAhuMicronDim = (a: any, b: any) =>
  String(a.ahuName ?? '').localeCompare(String(b.ahuName ?? ''))
  || String(a.filterMicron ?? '').localeCompare(String(b.filterMicron ?? ''), undefined, { numeric: true })
  || String(a.filterSize ?? '').localeCompare(String(b.filterSize ?? ''), undefined, { numeric: true })
  || String(a.scheduleDate ?? '').localeCompare(String(b.scheduleDate ?? ''));

function buildMergeGroups(list: any[]) {
  let ahuOrdinal = 0; // running 1-based AHU number (merged S.No, one per AHU)
  return list.map((e: any, i: number) => {
    const prev = list[i - 1];
    const firstOfAhu = i === 0 || prev.ahuName !== e.ahuName;
    const lastOfAhu = i === list.length - 1 || list[i + 1].ahuName !== e.ahuName;
    const firstOfMicron = firstOfAhu || prev.filterMicron !== e.filterMicron;
    if (firstOfAhu) ahuOrdinal++;
    let ahuSpan = 0;
    if (firstOfAhu) for (let j = i; j < list.length && list[j].ahuName === e.ahuName; j++) ahuSpan++;
    let micronSpan = 0;
    if (firstOfMicron) for (let j = i; j < list.length && list[j].ahuName === e.ahuName && list[j].filterMicron === e.filterMicron; j++) micronSpan++;
    return { e, firstOfAhu, lastOfAhu, firstOfMicron, ahuSpan, micronSpan, ahuOrdinal };
  });
}

/**
 * The remarks of one schedule row, split the way they were given (2026-12-01):
 * the reviewer's, the approver's, and a rejection's (stored in approvalRemarks at
 * either step, so never shown as an approval), plus each replacement carried out
 * against the row with its remarks (ReplacementExecution.remarks, shown nowhere
 * before). The server Excel splits them the same way (replacement-schedule/export.ts).
 */
export function replacementRemarkCells(e: any, formatDate: (d: string) => string) {
  const rejected = e.approvalStatus === 'REJECTED';
  const stage = e.rejectionStage === 'REVIEW' ? 'review' : e.rejectionStage === 'APPROVAL' ? 'approval' : null;
  const executions: Array<{ oldFilterName?: string | null; performedByName?: string | null; performedAt?: string; remarks?: string | null }> = Array.isArray(e.executions) ? e.executions : [];
  return {
    review: (e.reviewRemarks ?? '').trim(),
    approval: rejected ? '' : (e.approvalRemarks ?? '').trim(),
    rejection: rejected ? (e.approvalRemarks ?? '').trim() : '',
    rejectionLabel: rejected ? `Rejected${stage ? ` at ${stage}` : ''}` : '',
    executions: executions.map((x) => {
      const who = [x.performedByName, x.performedAt ? formatDate(x.performedAt) : null].filter(Boolean).join(', ');
      return `${x.oldFilterName ?? 'Filter'}${who ? ` (${who})` : ''}: ${(x.remarks ?? '').trim() || '-'}`;
    }),
  };
}

// Status chip colours (execution lifecycle)
const STATUS_CHIP: Record<string, string> = {
  PENDING: 'bg-slate-100 text-slate-500 border-slate-200',
  DUE: 'bg-amber-50 text-amber-700 border-amber-200',
  IN_PROGRESS: 'bg-blue-50 text-blue-700 border-blue-200',
  COMPLETED: 'bg-green-50 text-green-700 border-green-200',
  MISSED: 'bg-rose-50 text-rose-700 border-rose-200',
};

// Approval-workflow chip colours + labels.
const APPROVAL_CHIP: Record<string, { label: string; cls: string }> = {
  PENDING_REVIEW: { label: 'To Review', cls: 'bg-sky-50 text-sky-700 border-sky-200' },
  PENDING_APPROVAL: { label: 'To Approve', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  APPROVED: { label: 'Approved', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  REJECTED: { label: 'Rejected', cls: 'bg-rose-50 text-rose-700 border-rose-200' },
  PENDING: { label: 'Pending', cls: 'bg-slate-100 text-slate-500 border-slate-200' },
};

/** A reviewer / approver cell: the name, the time under it; "--" when nobody has signed yet (2026-12-03, D6). */
function SignedBy({ name, at, formatDateTime }: { name?: string | null; at?: string | null; formatDateTime: (v: string) => string }) {
  if (!name) return <span className="text-xs text-slate-300">--</span>;
  return (
    <div className="leading-tight">
      <div className="text-xs font-medium text-slate-700">{name}</div>
      {at && <div className="text-[11px] text-slate-400">{formatDateTime(at)}</div>}
    </div>
  );
}

export function ReplacementSchedulePage() {
  const { user } = useAuth();
  const { toast } = useToast();
  const exportLimit = useExportLimit();
  const { formatDate, formatDateTime } = useDatetimeFormat();
  const { formatDateColumn } = useDateColumnFormat();
  const isSuperAdmin = user?.role === 'SUPER_ADMIN';
  const perms = user?.permissions ?? [];
  const canUpload = isSuperAdmin || perms.includes('REPLACEMENT_SCHEDULE_UPLOAD');
  const canReview = isSuperAdmin || perms.includes('REPLACEMENT_SCHEDULE_REVIEW');
  const canApprove = isSuperAdmin || perms.includes('REPLACEMENT_SCHEDULE_APPROVE');
  const reauth = useReauth();
  const [busy, setBusy] = useState(false);
  const [rejectFor, setRejectFor] = useState<{ ids: string[]; stage: 'review' | 'approval' } | null>(null);
  // A review or an approval asks for remarks first (D03-13, 2026-10-22).
  const [decideFor, setDecideFor] = useState<{ ids: string[]; step: 'review' | 'approve' } | null>(null);
  // Bulk selection (2026-10-08) — entry ids, across pages.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [rejectRemarks, setRejectRemarks] = useState('');
  // Resubmit a REJECTED entry (2026-12-01: the API had it, the page did not).
  const [resubmitFor, setResubmitFor] = useState<any | null>(null);
  // 2026-12-07 (#58): the same dialog edits an APPROVED row (PUT /entries/:id/edit, EDIT_REPLACEMENT_ENTRY)
  // when the approved-record-edit setting allows it; under REAPPROVE the user confirms "already approved" first.
  const [rsIsEdit, setRsIsEdit] = useState(false);
  const [confirmEditRow, setConfirmEditRow] = useState<any | null>(null);
  const approvedEditMode = useApprovedRecordEditMode();
  const [rsDate, setRsDate] = useState('');
  const [rsTolerance, setRsTolerance] = useState('');
  const [rsQty, setRsQty] = useState('');
  const [rsReason, setRsReason] = useState('');
  // New Schedule (2026-12-25): one row without a file.
  const [newOpen, setNewOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = usePageSize();

  const { data, error: loadError, isLoading, mutate: reloadSchedules } = useSWR('/api/replacement-schedules', { refreshInterval: 30000 });
  // A failed read is an error with Retry, never "No replacement schedule yet" (2026-12-02, F-07).
  const schedulesFailed = loadFailure(loadError, data);
  const schedules = (data?.data ?? []) as any[];
  // Flatten ALL uploads into one combined list (no per-file separation).
  const allEntries = schedules
    .flatMap((s: any) => (s.entries ?? []).map((e: any) => ({ ...e, _uploadedByName: s.uploadedByName, _createdAt: s.createdAt })))
    // Grouped order: AHU → Micron → Filter Dimensions → date, so the merged
    // AHU / Micron cells below are built from contiguous rows.
    .sort((a: any, b: any) =>
      String(a.ahuName ?? '').localeCompare(String(b.ahuName ?? ''))
      || String(a.filterMicron ?? '').localeCompare(String(b.filterMicron ?? ''), undefined, { numeric: true })
      || String(a.filterSize ?? '').localeCompare(String(b.filterSize ?? ''), undefined, { numeric: true })
      || new Date(a.scheduleDate).getTime() - new Date(b.scheduleDate).getTime());
  const totalPages = Math.max(1, Math.ceil(allEntries.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageEntries = allEntries.slice((safePage - 1) * pageSize, safePage * pageSize);

  // Per-page merge metadata (AHU / Micron rowspans). pageEntries is already
  // sorted in AHU → Micron → dimensions order, so buildMergeGroups just tags it.
  const groupedRows = buildMergeGroups(pageEntries);

  // ─── Bulk selection (2026-10-08) ───
  // A row is selectable when the viewer can take ITS next step. Entries the
  // viewer uploaded — or, at approval, reviewed — are excluded: the server's
  // separation check (SELF_APPROVAL_FORBIDDEN) refuses the whole batch if one
  // is included.
  const me = user?.username ?? null;
  const isReviewable = (e: any) => canReview && e.approvalStatus === 'PENDING_REVIEW' && e.submittedByName !== me;
  const isApprovable = (e: any) => canApprove && (e.approvalStatus === 'PENDING_APPROVAL' || e.approvalStatus === 'PENDING')
    && e.submittedByName !== me && e.reviewedByName !== me;
  const isSelectable = (e: any) => isReviewable(e) || isApprovable(e);
  const selectableEntries = allEntries.filter(isSelectable);
  const allSelectableSelected = selectableEntries.length > 0 && selectableEntries.every((e: any) => selected.has(e.id));
  const toggleSelect = (id: string) => setSelected(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const toggleSelectAll = () => setSelected(allSelectableSelected ? new Set() : new Set(selectableEntries.map((e: any) => e.id)));
  const selectedForReview = allEntries.filter((e: any) => selected.has(e.id) && isReviewable(e)).map((e: any) => e.id as string);
  const selectedForApproval = allEntries.filter((e: any) => selected.has(e.id) && isApprovable(e)).map((e: any) => e.id as string);
  const showSelectColumn = canReview || canApprove;
  const plural = (n: number) => `${n} entr${n === 1 ? 'y' : 'ies'}`;
  const done = (title: string, msg: string) => { toast.success(title, msg); setSelected(new Set()); mutate('/api/replacement-schedules'); setBusy(false); };
  const onActionError = (e: any) => { toast.error('Error', e?.message ?? 'Failed'); setBusy(false); };
  // A dismissed password prompt is not a failure: re-enable the buttons, say nothing.
  const onActionCancel = () => setBusy(false);

  // SEC-15 (2026-12-14): send `ids` in pieces of at most 5,000 (the server's limit per request) and add up what each
  // piece processed; a piece whose answer carries no count counts as all its ids, as one request always did.
  const sendInPieces = async (ids: string[], send: (piece: string[]) => Promise<unknown>): Promise<number> => {
    let total = 0;
    for (const piece of inPieces(ids)) {
      const res: any = await send(piece);
      total += typeof res?.processed === 'number' ? res.processed : piece.length;
    }
    return total;
  };

  // ─── Workflow actions (reuse the PM workflow config; reauth-gated) ───
  // Each takes a LIST of entry ids — one row or a bulk selection, one signature.
  const reviewApprove = (ids: string[], remarks: string) => {
    setBusy(true);
    let processed = ids.length;
    reauth.execute('REVIEW_REPLACEMENT_SCHEDULE', async (pw?: string) => {
      // SEC-15: at most 5,000 ids per request; a longer selection goes in pieces under this one password.
      processed = await sendInPieces(ids, (piece) => {
        const body = { entryIds: piece, action: 'approve' as const, remarks };
        return pw ? apiClient.postWithReauth('/api/replacement-schedules/entries/review', body, pw) : apiClient.post('/api/replacement-schedules/entries/review', body);
      });
    }, { onSuccess: () => { setDecideFor(null); done('Reviewed', `${plural(processed)} sent for approval`); }, onError: onActionError, onCancel: onActionCancel });
  };
  const approve = (ids: string[], remarks: string) => {
    setBusy(true);
    let processed = ids.length;
    reauth.execute('APPROVE_REPLACEMENT_SCHEDULE', async (pw?: string) => {
      processed = await sendInPieces(ids, (piece) => {
        const body = { entryIds: piece, comment: remarks };
        return pw ? apiClient.postWithReauth('/api/replacement-schedules/entries/approve', body, pw) : apiClient.post('/api/replacement-schedules/entries/approve', body);
      });
    }, { onSuccess: () => { setDecideFor(null); done('Approved', `${plural(processed)} approved`); }, onError: onActionError, onCancel: onActionCancel });
  };
  const submitReject = () => {
    if (!rejectFor || !isRemarkValid(rejectRemarks)) return;
    const { ids, stage } = rejectFor;
    setBusy(true);
    let processed = ids.length;
    const action = stage === 'review' ? 'REVIEW_REPLACEMENT_SCHEDULE' : 'REJECT_REPLACEMENT_SCHEDULE';
    reauth.execute(action, async (pw?: string) => {
      const url = stage === 'review' ? '/api/replacement-schedules/entries/review' : '/api/replacement-schedules/entries/reject';
      processed = await sendInPieces(ids, (piece) => {
        const body = stage === 'review' ? { entryIds: piece, action: 'reject' as const, remarks: rejectRemarks.trim() } : { entryIds: piece, remarks: rejectRemarks.trim() };
        return pw ? apiClient.postWithReauth(url, body, pw) : apiClient.post(url, body);
      });
    }, { onSuccess: () => { setRejectFor(null); done('Rejected', `${plural(processed)} rejected`); }, onError: onActionError, onCancel: onActionCancel });
  };

  // ─── Resubmit a rejected entry (POST /entries/:id/resubmit) ───
  // Pre-filled from the row. The date is sent as yyyy-mm-dd: the server reads
  // `${scheduleDate}T00:00:00Z`, and the column is a DATE stored at UTC midnight,
  // so slice(0, 10) of the stored value is the row's own day. Qty is the UPLOADED
  // qty, never currentQty (the live "Qty follows the AHU" count): the server writes
  // the uploaded column, and today's count would quietly replace the approved one.
  const openResubmit = (e: any, isEdit = false) => {
    setRsIsEdit(isEdit);
    setResubmitFor(e);
    setRsDate(String(e.scheduleDate ?? '').slice(0, 10));
    setRsTolerance(String(e.toleranceDays ?? 0));
    setRsQty(String(e.qty ?? 1));
    setRsReason('');
  };
  const wholeNumberIn = (v: string, min: number, max: number) => /^\d+$/.test(v.trim()) && Number(v) >= min && Number(v) <= max;
  const rsDateOk = /^\d{4}-\d{2}-\d{2}$/.test(rsDate);
  // Same bounds as the route's body schema (toleranceDays 0..365, qty >= 1);
  // qty is also capped at the column's Int range, which the schema does not check.
  const rsToleranceOk = wholeNumberIn(rsTolerance, 0, 365);
  const rsQtyOk = wholeNumberIn(rsQty, 1, 2_147_483_647);
  const resubmitReady = !!resubmitFor && rsDateOk && rsToleranceOk && rsQtyOk && isRemarkValid(rsReason);
  const submitResubmit = () => {
    if (!resubmitFor || !resubmitReady) return;
    const url = `/api/replacement-schedules/entries/${resubmitFor.id}/${rsIsEdit ? 'edit' : 'resubmit'}`;
    // Captured before execute: the callback can run twice (prompt, then retry).
    const body = { scheduleDate: rsDate, toleranceDays: Number(rsTolerance), qty: Number(rsQty), reason: rsReason.trim() };
    setBusy(true);
    let status: string | undefined;
    // The route signs this with RESUBMIT_REPLACEMENT_ENTRY (replacement-schedule/routes.ts; own row since 2026-12-03).
    reauth.execute(rsIsEdit ? 'EDIT_REPLACEMENT_ENTRY' : 'RESUBMIT_REPLACEMENT_ENTRY', async (pw?: string) => {
      const res: any = rsIsEdit
        ? (pw ? await apiClient.putWithReauth(url, body, pw) : await apiClient.put(url, body))
        : (pw ? await apiClient.postWithReauth(url, body, pw) : await apiClient.post(url, body));
      status = res?.approvalStatus;
    }, {
      // A Super Admin's own change, DIRECT, or the workflow off: stays / comes back APPROVED.
      onSuccess: () => {
        setResubmitFor(null);
        if (rsIsEdit) done('Saved', status === 'APPROVED' ? 'The row was updated.' : 'The row was sent for review. It is not in force until it is approved again.');
        else done('Re-submitted', status === 'APPROVED' ? 'Entry approved' : 'Entry sent for review');
      },
      onError: onActionError, onCancel: onActionCancel,
    });
  };

  const exportExcel = async () => {
    setExporting(true);
    try {
      if (allEntries.length > exportLimit.maxRecords) { toast.error('Export too large', exportLimit.tooLargeMessage(allEntries.length)); return; }
      // One signature covers the audit write AND the server-side workbook GET
      // (same EXPORT_REPLACEMENT_SCHEDULE row; password in x-reauth-password).
      const signed = await requireExportReauth(reauth, { reportType: 'Replacement Schedule', format: 'Excel', recordCount: allEntries.length, filters: {} /* the whole schedule: this page has no filters */ }, toast.warning);
      const res = await fetch(apiUrl('/api/replacement-schedules/export.xlsx'), {
        headers: { Authorization: `Bearer ${sessionStorage.getItem('access_token')}`, ...(signed.password ? { 'x-reauth-password': signed.password } : {}) },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      // The user's file + the server's copy of the same bytes (2026-12-08).
      await downloadReportFile(await res.blob(), 'replacement-schedule.xlsx', signed);
    } catch (e: any) { if (!isReauthCancelled(e)) toast.error('Export failed', e?.message ?? 'Could not download'); } finally { setExporting(false); }
  };
  const buildReplacementReport = async () => {
    const all = schedules.flatMap((s: any) => (s.entries ?? []));
    if (all.length === 0) { toast.error('Nothing to export', 'No replacement entries'); return null; }
    if (all.length > exportLimit.maxRecords) { toast.error('Export too large', exportLimit.tooLargeMessage(all.length)); return null; }
    const report = await createReport({ reportKey: 'replacement-schedule', title: 'Replacement Schedule', subtitle: `Total: ${all.length} entr${all.length === 1 ? 'y' : 'ies'}`, orientation: 'landscape', formatDateTime });
    // Remarks columns (2026-12-01: the PDF carried none): review, approval or
    // rejection, and the remarks of each replacement done against the row.
    report.addTable({
      head: ['S.No', 'AHU', 'Micron', 'Filter Dimensions', 'Qty', 'Date', 'Status', 'Uploaded By', 'Reviewed By', 'Approved By', 'Review Remarks', 'Approval / Rejection Remarks', 'Execution Remarks'],
      body: all.map((e: any, i: number) => {
        const r = replacementRemarkCells(e, formatDate);
        return [String(e.slNo ?? i + 1), e.ahuName ?? '-', naText(e.filterMicron), naText(e.filterSize), String(e.currentQty ?? e.qty), e.scheduleDate ? formatDateColumn(e.scheduleDate) : '-', (APPROVAL_CHIP[e.approvalStatus]?.label ?? e.approvalStatus ?? '-'), e.submittedByName ?? '-', e.reviewedByName ?? '-', e.approvedByName ?? '-',
          r.review || '-', r.rejection ? `${r.rejectionLabel}: ${r.rejection}` : (r.approval || '-'), r.executions.join('\n') || '-'];
      }),
      columnStyles: { 0: { halign: 'center', cellWidth: 12 }, 10: { cellWidth: 30 }, 11: { cellWidth: 30 }, 12: { cellWidth: 40 } },
    });
    return report;
  };

  const exportPdf = async () => {
    setExporting(true);
    try {
      const report = await buildReplacementReport();
      if (!report) return;
      const signed = await requireExportReauth(reauth, { reportType: 'Replacement Schedule', format: 'PDF', recordCount: schedules.flatMap((s: any) => (s.entries ?? [])).length, filters: {} /* the whole schedule: this page has no filters */ }, toast.warning);
      await report.save(`${downloadName('replacement-schedule')}.pdf`, signed);
    } catch (e: any) { if (!isReauthCancelled(e)) toast.error('Export failed', e?.message ?? 'Could not generate PDF'); } finally { setExporting(false); }
  };

  const buildReplacementSnapshot = async () => { const report = await buildReplacementReport(); return report ? report.getSnapshot() : null; };

  // Upload dialog state
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<'select' | 'preview' | 'uploading' | 'results'>('select');
  const [file, setFile] = useState<File | null>(null);
  const [rows, setRows] = useState<any[]>([]);
  const [results, setResults] = useState<any[]>([]);
  const [error, setError] = useState('');
  const [created, setCreated] = useState(0);
  const [failed, setFailed] = useState(0);
  // The upload says why (2026-12-01): sent as the multipart field `reason`.
  const [uploadReason, setUploadReason] = useState('');

  // Per-role "show AHU filters" feature (SUPER_ADMIN configurable).
  const filtersEnabled = useReplacementFiltersEnabled();
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const toggleExpand = (id: string) => setExpanded((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const { data: identsData } = useSWR<any>(filtersEnabled ? '/api/assets/identifiers' : null);
  const identMap = useMemo(() => {
    const m = new Map<string, string[]>();
    const list: any[] = identsData?.data ?? (Array.isArray(identsData) ? identsData : []);
    for (const it of list) {
      if (it.identifierType !== 'RFID') continue;
      const arr = m.get(it.assetId) ?? [];
      arr.push(it.identifierValue);
      m.set(it.assetId, arr);
    }
    return m;
  }, [identsData]);

  const resetDialog = () => {
    setStep('select'); setFile(null); setRows([]); setResults([]); setError(''); setCreated(0); setFailed(0); setUploadReason('');
  };
  const openDialog = () => { resetDialog(); setOpen(true); };
  const closeDialog = () => setOpen(false);

  const token = () => sessionStorage.getItem('access_token');

  const downloadTemplate = async () => {
    try {
      const res = await fetch(apiUrl('/api/replacement-schedules/template.xlsx'), { headers: { Authorization: `Bearer ${token()}` } });
      if (!res.ok) { toast.error('Download failed', res.status === 401 ? 'Session expired.' : `HTTP ${res.status}`); return; }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = 'replacement-schedule-template.xlsx'; a.style.display = 'none';
      document.body.appendChild(a); a.click(); document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (e: any) { toast.error('Download failed', e?.message ?? 'Network error'); }
  };

  const onFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    setFile(f); setError(''); setResults([]);
    try {
      const fd = new FormData(); fd.append('file', f);
      const res = await fetch(apiUrl('/api/replacement-schedules/validate'), { method: 'POST', headers: { Authorization: `Bearer ${token()}` }, body: fd });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setError(d.message || `Could not read file (HTTP ${res.status})`); return; }
      setRows(d.rows || []); setResults(d.results || []); setStep('preview');
    } catch (e: any) { setError(e?.message || 'Failed to read the file'); }
  };

  // R-01 (QA 2026-10-19): the server gates this POST on UPLOAD_REPLACEMENT_SCHEDULE
  // (replacement-schedule/routes.ts), but the page sent the file with no password
  // path, so an enabled re-auth row ended as a bare 401 in the dialog. Same
  // pattern as the PM upload: reauth.execute opens the prompt when the row is on
  // for this role, the password rides in x-reauth-password (a multipart body
  // cannot carry _currentPassword), and a REAUTH_* refusal is re-thrown with its
  // code so the hook can re-prompt.
  const submit = () => {
    if (!file || !isRemarkValid(uploadReason)) return;
    // Read once, here: the execute callback can run twice (password retry).
    const reason = uploadReason.trim();
    setStep('uploading');
    reauth.execute('UPLOAD_REPLACEMENT_SCHEDULE', async (password?: string) => {
      const fd = new FormData(); fd.append('reason', reason); fd.append('file', file);
      const headers: Record<string, string> = { Authorization: `Bearer ${token()}` };
      if (password) headers['x-reauth-password'] = password;
      const res = await fetch(apiUrl('/api/replacement-schedules'), { method: 'POST', headers, body: fd });
      const d = await res.json().catch(() => ({}));
      if (!res.ok && !Array.isArray(d.results)) {
        // One error shape (lib/api-client): the code on `.error` is what lets
        // the re-auth hook re-prompt on REAUTH_FAILED / REAUTH_REQUIRED.
        throw apiErrorFromResponse(res.status, d, `Upload failed (HTTP ${res.status})`);
      }
      setResults(d.results || []); setCreated(d.created || 0); setFailed(d.failed || 0); setStep('results');
      if ((d.created || 0) > 0) { mutate('/api/replacement-schedules'); toast.success('Schedule uploaded', `${d.created} entr${d.created === 1 ? 'y' : 'ies'} created`); }
    }, {
      onError: (e: any) => { setError(e?.message || 'Network error'); setStep('preview'); },
      onCancel: () => setStep('preview'),
    });
  };

  const errorRows = results.filter((r: any) => r.status === 'error');
  // Already on the schedule (same AHU, micron and date): left out, not an error (2026-12-03).
  const skippedRows = results.filter((r: any) => r.status === 'skipped');
  // The rows the file would add: every row but the skipped ones (a file with row errors adds nothing at all).
  const newRowCount = Math.max(0, rows.length - skippedRows.length);
  // Upload preview, grouped/merged the same way as the saved schedule table.
  // Its Schedule Date is the cell AS TYPED: a yyyy-mm-dd is shown as that day in
  // the configured format (2026-12-02); anything else is shown as typed, since the
  // upload refuses it ("must be a valid date (YYYY-MM-DD)") — reading "10/03/2026"
  // as a date would show the operator a day they did not type.
  const previewGroups = buildMergeGroups([...rows].sort(byAhuMicronDim));

  return (
    <div className="py-6 space-y-6 -mx-3 sm:-mx-4 lg:-mx-6 px-3 sm:px-4">
      {/* Header */}
      <PageHeader
        title="Replacement Schedule"
        subtitle={<>{allEntries.length} scheduled replacement(s)</>}
        actions={<>
          <ExportMenu surface="replacement" onExportPdf={exportPdf} onExportExcel={exportExcel} busy={exporting}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold border border-slate-200 text-slate-700 bg-white hover:bg-slate-50 shadow-sm transition-all disabled:opacity-50" />
          <SendForReviewButton buildSnapshot={buildReplacementSnapshot}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold border border-slate-200 text-slate-700 bg-white hover:bg-slate-50 shadow-sm transition-all" />
          {/* The template is for uploading: only a role that can upload is offered it (2026-12-03). */}
          {canUpload && (
            <button onClick={downloadTemplate}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold border border-slate-200 text-slate-700 bg-white hover:bg-slate-50 shadow-sm transition-all">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M7 10l5 5 5-5M12 15V3" /></svg>
              Download Template
            </button>
          )}
          {canUpload && (
            <button onClick={openDialog}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-white bg-brand-600 hover:bg-brand-700 rounded-lg text-xs font-semibold shadow-xs transition-colors">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" /></svg>
              Upload Schedule
            </button>
          )}
          {canUpload && (
            <button onClick={() => setNewOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-white bg-brand-600 hover:bg-brand-700 rounded-lg text-xs font-semibold shadow-xs transition-colors">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" /></svg>
              New Schedule
            </button>
          )}
        </>}
      />

      {/* List */}
      {schedulesFailed ? (
        <div className="bg-white border border-slate-200 rounded-xl">
          <LoadError error={schedulesFailed} onRetry={() => reloadSchedules()} what="the replacement schedule" />
        </div>
      ) : isLoading ? (
        <div className="bg-white border border-slate-200 rounded-xl p-16 text-center text-sm text-slate-400">Loading…</div>
      ) : allEntries.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-16 text-center">
          <p className="text-slate-600 font-medium mb-1">No replacement schedule yet</p>
          <p className="text-sm text-slate-400">{canUpload ? 'Upload a schedule template to get started.' : 'No schedule has been uploaded.'}</p>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-sm">
          {showSelectColumn && selected.size > 0 && (selectedForReview.length > 0 || selectedForApproval.length > 0) && (
            <div className="px-4 py-2.5 border-b border-slate-200 flex items-center gap-2 flex-wrap" style={{ backgroundColor: 'var(--theme-primary-light)' }}>
              <span className="text-sm font-medium" style={{ color: 'var(--theme-primary-dark)' }}>{plural(selectedForReview.length + selectedForApproval.length)} selected</span>
              <div className="ml-auto flex items-center gap-2 flex-wrap justify-end">
                {selectedForReview.length > 0 && (
                  <>
                    <button onClick={() => setDecideFor({ ids: selectedForReview, step: 'review' })} disabled={busy} className="px-3 py-1.5 bg-sky-600 text-white text-xs font-semibold rounded-lg hover:bg-sky-700 disabled:opacity-50">Review selected ({selectedForReview.length})</button>
                    <button onClick={() => { setRejectFor({ ids: selectedForReview, stage: 'review' }); setRejectRemarks(''); }} disabled={busy} className="px-3 py-1.5 bg-white text-red-700 border border-red-300 text-xs font-semibold rounded-lg hover:bg-red-50 disabled:opacity-50">Reject at review ({selectedForReview.length})</button>
                  </>
                )}
                {selectedForApproval.length > 0 && (
                  <>
                    <button onClick={() => setDecideFor({ ids: selectedForApproval, step: 'approve' })} disabled={busy} className="px-3 py-1.5 bg-emerald-600 text-white text-xs font-semibold rounded-lg hover:bg-emerald-700 disabled:opacity-50">Approve selected ({selectedForApproval.length})</button>
                    <button onClick={() => { setRejectFor({ ids: selectedForApproval, stage: 'approval' }); setRejectRemarks(''); }} disabled={busy} className="px-3 py-1.5 bg-red-600 text-white text-xs font-semibold rounded-lg hover:bg-red-700 disabled:opacity-50">Reject ({selectedForApproval.length})</button>
                  </>
                )}
                <button onClick={() => setSelected(new Set())} className="px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-800">Clear</button>
              </div>
            </div>
          )}
          <div className="px-4 py-3 border-b border-slate-100 bg-slate-50/60 flex items-center justify-between">
            <div className="text-sm font-semibold text-slate-700">Replacement Schedule <span className="text-slate-400 font-normal">· {allEntries.length} entr{allEntries.length === 1 ? 'y' : 'ies'}</span></div>
            {schedules[0] && <div className="text-[11px] text-slate-400">{schedules[0].entries?.length === 1 && schedules[0].fileName === null ? 'last row added by' : 'last upload by'} {schedules[0].uploadedByName ?? '—'} · {formatDate(schedules[0].createdAt)}</div>}
          </div>
          <div className="overflow-auto max-h-[calc(100vh-22rem)]">
            <table className="w-full border-collapse">
              <thead className="sticky top-0 z-10">
                <tr className="bg-slate-50 [&>th]:bg-slate-100 [&>th]:border [&>th]:border-slate-300 [&>th]:whitespace-nowrap [&>th]:text-left [&>th]:px-3 [&>th]:py-2 [&>th]:text-[11px] [&>th]:font-semibold [&>th]:text-slate-600">
                  {showSelectColumn && (
                    <th className="w-10 text-center">
                      <input type="checkbox" checked={allSelectableSelected} onChange={toggleSelectAll} disabled={selectableEntries.length === 0}
                        title="Select every entry waiting on your step" className="w-4 h-4 accent-cyan-600 cursor-pointer disabled:opacity-40" />
                    </th>
                  )}
                  <th className="w-12 text-center">S.No</th>
                  <th>AHU Name</th>
                  <th className="text-center">Filter Micron</th>
                  <th>Filter Dimensions</th>
                  <th className="text-center">Qty</th>
                  <th>Schedule Date</th>
                  <th className="text-center">Tolerance Days</th>
                  <th>Status</th>
                  <th>Approval</th>
                  {/* Who reviewed / approved the row, and when (2026-12-03, D6): only the export showed it. */}
                  <th>Reviewed by</th>
                  <th>Approved by</th>
                  {/* Review / approval / rejection and execution remarks (2026-12-01). */}
                  <th>Remarks</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {groupedRows.map(({ e, firstOfAhu, lastOfAhu, firstOfMicron, ahuSpan, micronSpan, ahuOrdinal }: any) => (
                  <Fragment key={e.id}>
                  <tr className={`[&>td]:border [&>td]:border-slate-200 [&>td]:whitespace-nowrap [&>td]:px-3 [&>td]:py-2 [&>td]:text-sm ${selected.has(e.id) ? 'bg-[var(--theme-primary-light)]' : 'hover:bg-slate-50/40'}`}>
                    {showSelectColumn && (
                      <td className="text-center">
                        {isSelectable(e) && (
                          <input type="checkbox" checked={selected.has(e.id)} onChange={() => toggleSelect(e.id)} className="w-4 h-4 accent-cyan-600 cursor-pointer" />
                        )}
                      </td>
                    )}
                    {firstOfAhu && (
                      <td rowSpan={ahuSpan} className="text-center text-slate-500 font-medium align-top bg-slate-50/50">{ahuOrdinal}</td>
                    )}
                    {firstOfAhu && (
                      <td rowSpan={ahuSpan} className="font-medium text-slate-800 max-w-[200px] align-top bg-slate-50/50 border-l-2 border-teal-100" title={e.ahuName}>
                        {filtersEnabled && e.ahuId ? (
                          <button onClick={() => toggleExpand(e.ahuId)} className="inline-flex items-center gap-1.5 hover:text-teal-600 transition-colors max-w-full">
                            <svg className={`w-3.5 h-3.5 text-slate-400 shrink-0 transition-transform ${expanded.has(e.ahuId) ? 'rotate-90' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" /></svg>
                            <span className="truncate">{e.ahuName}</span>
                          </button>
                        ) : <span className="truncate block">{e.ahuName}</span>}
                      </td>
                    )}
                    {firstOfMicron && (
                      <td rowSpan={micronSpan} className="text-center text-slate-700 font-medium align-top bg-slate-50/30">{naText(e.filterMicron)}</td>
                    )}
                    <td className="text-slate-600 max-w-[160px] truncate" title={naText(e.filterSize)}>{naText(e.filterSize)}</td>
                    <td className="text-center text-slate-700">
                      {e.currentQty ?? e.qty}
                      {/* On the same line, so the row keeps the height of its merged AHU / micron cells. */}
                      {e.currentQty != null && e.currentQty !== e.qty && (
                        <span className="ml-1 text-[11px] text-slate-400" title="Qty follows the AHU: approved filters of this micron added later join the row, removed ones leave it.">(uploaded {e.qty})</span>
                      )}
                    </td>
                    <td className="text-slate-600">{formatDateColumn(e.scheduleDate)}</td>
                    <td className="text-center text-slate-600">{e.toleranceDays}</td>
                    <td><span className={`text-[11px] px-2.5 py-1 rounded-full border font-medium ${STATUS_CHIP[e.computedStatus] ?? STATUS_CHIP.PENDING}`}>{(e.computedStatus ?? 'PENDING').replace(/_/g, ' ')}</span></td>
                    <td><span className={`text-[11px] px-2.5 py-1 rounded-full border font-medium ${(APPROVAL_CHIP[e.approvalStatus] ?? APPROVAL_CHIP.APPROVED).cls}`}>{(APPROVAL_CHIP[e.approvalStatus] ?? APPROVAL_CHIP.APPROVED).label}</span>
                      {e.editedAfterApproval && e.approvalStatus !== 'APPROVED' && <EditedAfterApprovalNote by={e.submittedByName} className="mt-1" />}</td>
                    <td data-testid="replacement-reviewed-by"><SignedBy name={e.reviewedByName} at={e.reviewedAt} formatDateTime={formatDateTime} /></td>
                    <td data-testid="replacement-approved-by"><SignedBy name={e.approvedByName} at={e.approvedAt} formatDateTime={formatDateTime} /></td>
                    {(() => {
                      const r = replacementRemarkCells(e, formatDate);
                      const empty = !r.review && !r.approval && !r.rejection && r.executions.length === 0;
                      return (
                        <td className="!whitespace-normal min-w-[12rem] max-w-[22rem] text-[11px] leading-snug text-slate-600" data-testid="replacement-remarks">
                          {empty && <span className="text-slate-300">--</span>}
                          {r.review && <div><span className="font-semibold text-slate-500">Review:</span> {r.review}</div>}
                          {r.approval && <div><span className="font-semibold text-slate-500">Approval:</span> {r.approval}</div>}
                          {r.rejection && <div className="text-rose-600"><span className="font-semibold">{r.rejectionLabel}:</span> {r.rejection}</div>}
                          {r.executions.map((x, i) => <div key={i}><span className="font-semibold text-slate-500">Replaced:</span> {x}</div>)}
                        </td>
                      );
                    })()}
                    <td className="text-right">
                      <div className="inline-flex items-center gap-1.5 justify-end">
                        {/* The row offers a step only to someone the server lets take it (2026-12-03):
                            not the uploader at review, not the uploader or reviewer at approval
                            (SELF_APPROVAL_FORBIDDEN) - the same rule as the bulk selection and PM. */}
                        {canReview && e.approvalStatus === 'PENDING_REVIEW' && !isReviewable(e) && (
                          <span className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1 text-right">
                            You submitted this — another reviewer must review it
                          </span>
                        )}
                        {isReviewable(e) && (
                          <>
                            <button onClick={() => setDecideFor({ ids: [e.id], step: 'review' })} disabled={busy} className="px-2.5 py-1 bg-sky-500 text-white text-[11px] font-semibold rounded-md hover:bg-sky-600 disabled:opacity-50">Review ✓</button>
                            <button onClick={() => { setRejectFor({ ids: [e.id], stage: 'review' }); setRejectRemarks(''); }} disabled={busy} className="px-2.5 py-1 bg-red-500 text-white text-[11px] font-semibold rounded-md hover:bg-red-600 disabled:opacity-50">Reject</button>
                          </>
                        )}
                        {canApprove && (e.approvalStatus === 'PENDING_APPROVAL' || e.approvalStatus === 'PENDING') && !isApprovable(e) && (
                          <span className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1 text-right">
                            You submitted or reviewed this — another approver must approve it
                          </span>
                        )}
                        {isApprovable(e) && (
                          <>
                            <button onClick={() => setDecideFor({ ids: [e.id], step: 'approve' })} disabled={busy} className="px-2.5 py-1 bg-emerald-500 text-white text-[11px] font-semibold rounded-md hover:bg-emerald-600 disabled:opacity-50">Approve</button>
                            <button onClick={() => { setRejectFor({ ids: [e.id], stage: 'approval' }); setRejectRemarks(''); }} disabled={busy} className="px-2.5 py-1 bg-red-500 text-white text-[11px] font-semibold rounded-md hover:bg-red-600 disabled:opacity-50">Reject</button>
                          </>
                        )}
                        {/* Same permission the route requires (replacement_schedule.upload). */}
                        {/* 2026-12-07 (#58): an APPROVED row with no filter replaced against it yet (the server's rule:
                            qtyReplaced 0 and no execution), when the setting allows it. */}
                        {canUpload && canEditApprovedRecord(approvedEditMode) && e.approvalStatus === 'APPROVED' && !(e.qtyReplaced > 0) && !(e.executions?.length) && (
                          <button onClick={() => (approvedEditMode === 'REAPPROVE' && !isSuperAdmin ? setConfirmEditRow(e) : openResubmit(e, true))} disabled={busy}
                            className="px-2.5 py-1 bg-white border border-slate-200 text-slate-600 text-[11px] font-semibold rounded-md hover:bg-slate-50 disabled:opacity-50">Edit</button>
                        )}
                        {canUpload && e.approvalStatus === 'REJECTED' && (
                          <button onClick={() => openResubmit(e)} disabled={busy} className="px-2.5 py-1 bg-brand-600 text-white text-[11px] font-semibold rounded-md hover:bg-brand-700 disabled:opacity-50">Resubmit</button>
                        )}
                      </div>
                    </td>
                  </tr>
                  {filtersEnabled && lastOfAhu && expanded.has(e.ahuId) && e.ahuId && (
                    <tr>
                      <td colSpan={showSelectColumn ? 14 : 13} className="p-0">
                        <AhuFiltersRow ahuId={e.ahuId} identMap={identMap} entries={allEntries.filter((x: any) => x.ahuId === e.ahuId)} />
                      </td>
                    </tr>
                  )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination className="border-t border-slate-100 bg-slate-50/60" page={safePage} pageSize={pageSize} totalItems={allEntries.length} onPageChange={setPage} onPageSizeChange={setPageSize} />
        </div>
      )}

      {/* Upload dialog */}
      {open && (
        <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center z-[55] p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-2xl max-h-[85vh] overflow-hidden flex flex-col shadow-2xl">
            <div className="px-6 py-4 shrink-0 flex items-center justify-between" style={{ background: 'linear-gradient(to right, var(--theme-gradient-from), var(--theme-gradient-to))' }}>
              <div>
                <h2 className="text-lg font-bold text-white">Upload Replacement Schedule</h2>
                <p className="text-white/70 text-sm">Excel (.xlsx) with the template columns</p>
              </div>
              <button type="button" onClick={closeDialog} aria-label="Close upload dialog" className="text-white/80 hover:text-white">
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
              </button>
            </div>
            <div className="p-6 space-y-4 overflow-y-auto flex-1">
              {error && <div className="rounded-lg bg-red-50 border border-red-200 p-3 text-sm text-red-700">{error}</div>}

              {step === 'select' && (
                <div className="space-y-3">
                  <label className="block">
                    <span className="block text-sm font-medium text-slate-700 mb-1">Schedule file (.xlsx)</span>
                    <input type="file" accept=".xlsx" onChange={onFileSelect} className="block w-full text-sm text-slate-600 file:mr-3 file:py-2 file:px-4 file:rounded-lg file:border-0 file:bg-cyan-50 file:text-cyan-700 file:font-semibold hover:file:bg-cyan-100" />
                  </label>
                </div>
              )}

              {step === 'preview' && (
                <div className="space-y-3">
                  <div className="text-sm text-slate-600">
                    {errorRows.length > 0
                      ? <span className="text-rose-700 font-medium">{errorRows.length} error(s) found — fix and re-upload (nothing is saved until all rows are valid).</span>
                      : rows.length === 0
                        ? <span className="text-amber-700 font-medium">The file has no schedule rows — nothing to upload.</span>
                        : newRowCount === 0
                          ? <span className="text-amber-700 font-medium">Every row is already on the schedule — nothing to upload.</span>
                          : <span className="text-green-700 font-medium">{newRowCount} row(s) ready — no errors.</span>}
                  </div>
                  <div className="border border-slate-200 rounded-lg overflow-auto max-h-[40vh]">
                    <table className="w-full text-[12px] border-collapse">
                      <thead className="sticky top-0 bg-slate-50"><tr className="[&>th]:bg-slate-100 [&>th]:border [&>th]:border-slate-300 [&>th]:px-2 [&>th]:py-1.5 [&>th]:text-left [&>th]:font-semibold [&>th]:text-slate-600 [&>th]:whitespace-nowrap">
                        <th className="text-center">S.No</th><th>AHU Name</th><th className="text-center">Filter Micron</th><th>Filter Dimensions</th><th>Qty</th><th>Schedule Date</th><th className="text-center">Tolerance Days</th>
                      </tr></thead>
                      <tbody>
                        {previewGroups.map(({ e: r, firstOfAhu, firstOfMicron, ahuSpan, micronSpan, ahuOrdinal }: any, i: number) => (
                          <tr key={i} className="[&>td]:border [&>td]:border-slate-200 [&>td]:px-2 [&>td]:py-1.5 [&>td]:whitespace-nowrap">
                            {firstOfAhu && <td rowSpan={ahuSpan} className="text-center text-slate-500 font-medium align-top bg-slate-50/50">{ahuOrdinal}</td>}
                            {firstOfAhu && <td rowSpan={ahuSpan} className="font-medium text-slate-800 align-top bg-slate-50/50 border-l-2 border-teal-100">{r.ahuName}</td>}
                            {firstOfMicron && <td rowSpan={micronSpan} className="text-center text-slate-700 font-medium align-top bg-slate-50/30">{r.filterMicron}</td>}
                            <td>{r.filterSize}</td><td>{r.qty}</td><td>{/^\d{4}-\d{2}-\d{2}$/.test(String(r.scheduleDate ?? '')) ? formatDateColumn(r.scheduleDate) : r.scheduleDate}</td><td className="text-center">{r.toleranceDays}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {skippedRows.length > 0 && (
                    <div data-testid="replacement-upload-skipped" className="border border-amber-200 rounded-lg bg-amber-50/60 p-2 max-h-[20vh] overflow-auto text-[12px] text-amber-800 space-y-0.5">
                      <div className="font-semibold">{skippedRows.length} row(s) already scheduled — they will be skipped and left unchanged:</div>
                      {skippedRows.map((sr: any, i: number) => <div key={i}>Row {sr.row}: {sr.error}</div>)}
                    </div>
                  )}
                  {errorRows.length > 0 && (
                    <div className="border border-rose-200 rounded-lg bg-rose-50/50 p-2 max-h-[20vh] overflow-auto text-[12px] text-rose-700 space-y-0.5">
                      {errorRows.map((er: any, i: number) => <div key={i}>Row {er.row}{er.column ? ` · ${er.column}` : ''}: {er.error}</div>)}
                    </div>
                  )}
                  {/* Shown whether or not rows are in error: Upload waits for BOTH rules,
                      each on its own (2026-12-01). */}
                  <RemarksField value={uploadReason} onChange={setUploadReason} label="Reason for this upload"
                    placeholder="e.g. Annual filter replacement plan (required, recorded in the audit trail)" testId="replacement-upload-reason" />
                </div>
              )}

              {step === 'uploading' && <div className="text-center py-8 text-sm text-slate-500">Uploading…</div>}

              {step === 'results' && (
                <UploadValidationResult
                  importedCount={created}
                  importedLabel="Created"
                  errors={(results ?? []).filter((r: any) => r.status === 'error').map((r: any) => ({ row: r.row, reason: r.error ?? 'Failed', column: r.column, value: r.value }))}
                  skipped={(results ?? []).filter((r: any) => r.status === 'skipped').map((r: any) => ({ row: r.row, reason: r.error ?? 'Already scheduled' }))}
                />
              )}
            </div>
            <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex items-center gap-3">
              <button onClick={closeDialog} className="flex-1 px-4 py-2 border border-slate-300 rounded-lg text-sm font-medium text-slate-600 hover:bg-slate-100">{step === 'results' ? 'Close' : 'Cancel'}</button>
              {step === 'preview' && (
                <button onClick={submit} disabled={errorRows.length > 0 || newRowCount === 0 || !isRemarkValid(uploadReason)}
                  className="flex-1 px-4 py-2 rounded-lg text-sm font-medium text-white bg-brand-600 hover:bg-brand-700 disabled:opacity-50 disabled:cursor-not-allowed">
                  Upload {newRowCount} row(s)
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Review / approve: remarks first (D03-13) */}
      {decideFor && (
        <DecisionRemarksDialog
          title={`${decideFor.step === 'review' ? 'Review' : 'Approve'} ${decideFor.ids.length === 1 ? 'Entry' : `${decideFor.ids.length} Entries`}`}
          confirmLabel={decideFor.step === 'review' ? 'Send for approval' : 'Approve'}
          busy={busy}
          onCancel={() => setDecideFor(null)}
          onConfirm={(remarks) => (decideFor.step === 'review' ? reviewApprove : approve)(decideFor.ids, remarks)} />
      )}

      {/* Reject dialog (review or approval stage) */}
      {rejectFor && (
        <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center z-[56] p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-md p-5 shadow-2xl">
            <h3 className="text-lg font-bold text-slate-800 mb-1">Reject {rejectFor.ids.length === 1 ? 'Entry' : `${rejectFor.ids.length} Entries`}</h3>
            <RemarksField value={rejectRemarks} onChange={setRejectRemarks} label="Remarks" rows={3} autoFocus danger
              placeholder="Reason for rejection…" testId="replacement-reject-remarks" className="" />
            <div className="flex gap-2 mt-3">
              <button onClick={() => setRejectFor(null)} className="flex-1 py-2 bg-slate-100 text-slate-600 rounded-lg text-sm font-medium hover:bg-slate-200">Cancel</button>
              <button onClick={submitReject} disabled={busy || !isRemarkValid(rejectRemarks)}
                className="flex-1 py-2 bg-red-500 text-white rounded-lg text-sm font-semibold hover:bg-red-600 disabled:opacity-50">Reject</button>
            </div>
          </div>
        </div>
      )}

      <ApprovedRecordEditConfirm open={!!confirmEditRow} what="This replacement schedule row"
        outOfService="Until then it is not on the tablet's Replacement Tasks and no replacement counts for it"
        onContinue={() => { if (confirmEditRow) openResubmit(confirmEditRow, true); setConfirmEditRow(null); }}
        onCancel={() => setConfirmEditRow(null)} />
      {/* Resubmit a rejected entry: corrected date / tolerance / qty + a reason. A
          dialog, not the PM page's inline row edit: this table merges the AHU and
          micron cells across rows. */}
      {resubmitFor && (() => {
        const r = replacementRemarkCells(resubmitFor, formatDate);
        const field = (ok: boolean) => `w-full px-3 py-2 border rounded-lg text-[13px] focus:ring-3 focus:outline-none ${ok ? 'border-slate-200 focus:ring-brand-600/15 focus:border-brand-600' : 'border-red-200 focus:ring-red-500/30 focus:border-red-400'}`;
        return (
          <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center z-[56] p-4">
            <div role="dialog" aria-modal="true" aria-labelledby="replacement-resubmit-title" className="bg-white border border-slate-200 rounded-2xl w-full max-w-md p-5 shadow-2xl">
              <h3 id="replacement-resubmit-title" className="text-lg font-bold text-slate-800 mb-1">{rsIsEdit ? 'Edit Approved Entry' : 'Resubmit Entry'}</h3>
              <p className="text-xs text-slate-500 mb-3">{resubmitFor.ahuName ?? '-'} · Micron {naText(resubmitFor.filterMicron)} · {naText(resubmitFor.filterSize)}</p>
              {r.rejection && (
                <div className="rounded-lg bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-700 mb-3" data-testid="replacement-resubmit-rejection">
                  <span className="font-semibold">{r.rejectionLabel}:</span> {r.rejection}
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <label className="block">
                  <span className="block text-xs font-bold text-slate-500 mb-1.5">Schedule date <span className="text-red-500">*</span></span>
                  {/* The configured date format (2026-12-01), not the device's; the value stays yyyy-mm-dd. */}
                  <DateInput value={rsDate} onChange={setRsDate} aria-label="Schedule date" aria-invalid={!rsDateOk} className={field(rsDateOk)} containerClassName="w-full" />
                </label>
                <label className="block">
                  <span className="block text-xs font-bold text-slate-500 mb-1.5">Tolerance days <span className="text-red-500">*</span></span>
                  <input type="number" min={0} max={365} step={1} value={rsTolerance} onChange={ev => setRsTolerance(ev.target.value)} aria-invalid={!rsToleranceOk} className={field(rsToleranceOk)} />
                </label>
                <label className="block">
                  <span className="block text-xs font-bold text-slate-500 mb-1.5">Qty <span className="text-red-500">*</span></span>
                  <input type="number" min={1} step={1} value={rsQty} onChange={ev => setRsQty(ev.target.value)} aria-invalid={!rsQtyOk} className={field(rsQtyOk)} />
                </label>
              </div>
              {(!rsDateOk || !rsToleranceOk || !rsQtyOk) && (
                <div className="mt-1.5 text-[11px] text-red-500 space-y-0.5" data-testid="replacement-resubmit-field-errors">
                  {!rsDateOk && <p>Pick a schedule date.</p>}
                  {!rsToleranceOk && <p>Tolerance must be a whole number from 0 to 365.</p>}
                  {!rsQtyOk && <p>Qty must be a whole number, 1 or more.</p>}
                </div>
              )}
              <RemarksField value={rsReason} onChange={setRsReason} label="Reason" rows={2}
                placeholder="What was corrected (required, recorded in the audit trail)" testId="replacement-resubmit-reason" />
              <div className="flex gap-2 mt-3">
                <button onClick={() => setResubmitFor(null)} className="flex-1 py-2 bg-slate-100 text-slate-600 rounded-lg text-sm font-medium hover:bg-slate-200">Cancel</button>
                <button onClick={submitResubmit} disabled={busy || !resubmitReady}
                  className="flex-1 py-2 bg-brand-600 text-white rounded-lg text-sm font-semibold hover:bg-brand-700 disabled:opacity-50 disabled:cursor-not-allowed">{rsIsEdit ? 'Save' : 'Save & resubmit'}</button>
              </div>
            </div>
          </div>
        );
      })()}

      {newOpen && (
        <NewReplacementDialog reauth={reauth} onClose={() => setNewOpen(false)}
          onAdded={(message) => { setNewOpen(false); done('Replacement added', message); }} />
      )}

      <ReauthDialog open={reauth.isOpen} password={reauth.password} error={reauth.error} isVerifying={reauth.isVerifying}
        onPasswordChange={reauth.setPassword}
        onConfirm={reauth.confirm}
        onCancel={() => { reauth.cancel(); setBusy(false); }}
        actionLabel={reauth.pendingActionLabel ?? 'Replacement Schedule Action'} />
    </div>
  );
}
