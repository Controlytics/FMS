import React, { useRef, useState, useMemo } from 'react';
import { ALL_ROWS } from '@/lib/page-size';
import { inPieces } from '@digilog/shared';
import useSWR, { mutate as globalMutate } from 'swr';
import { Link } from 'react-router-dom';
import { apiClient, apiErrorFromResponse } from '../../lib/api-client';
import { useAuth } from '../../hooks/use-auth';
import { useRoleColors } from '@/hooks/use-role-colors';
import { useCan } from '../../hooks/use-can';
import { useReauth } from '../../hooks/use-reauth';
import { ReauthDialog } from '../../components/reauth-dialog';
import { DecisionRemarksDialog } from '../../components/decision-remarks-dialog';
import { useToast } from '@/hooks/use-toast';
import { useDatetimeFormat } from '../../hooks/use-datetime-format';
import { formatDateColumn, dateColumnDay } from '@/lib/date-column';
import { usePaginationConfig, usePageSize } from '@/hooks/use-pagination-config';
import { usePmFiltersEnabled } from '../../hooks/use-pm-filters-enabled';
import { Pagination } from '@/components/ui/pagination';
import { createReport } from '../../lib/pdf-report';
import { ExportMenu } from '@/components/ExportMenu';
import { SendForReviewButton } from '@/components/SendForReviewButton';
import { UploadValidationResult } from '@/components/upload-validation-result';
import { requireExportReauth, isReauthCancelled } from '@/lib/report-export-log';
import { downloadReportFile } from '@/lib/report-copy';
import { useExportLimit } from '@/hooks/use-export-limit';
import { startOfDayIso } from '@/lib/datetime-input';
import { apiUrl } from '@/lib/url-utils';
import { DateRangeFilter } from '@/components/ui/date-range-filter';
import { downloadName } from '@/lib/download-name';
import { yearSpan } from '@/lib/report-range';
import { PageHeader } from '@/components/ui/page-header';
import { Input } from '@/components/ui/input';
import { DateInput } from '@/components/ui/date-input';
import { Select } from '@/components/ui/select';
import { RemarksField, isRemarkValid } from '@/components/ui/remarks-field';
import { useApprovedRecordEditMode, canEditApprovedRecord, ApprovedRecordEditConfirm, EditedAfterApprovalNote } from '@/components/approved-record-edit';

interface UploadResult {
  imported: number;
  skipped: number;
  details: {
    imported: Array<{ row: number; ahuName: string; plannedDate: string; scheduleId: string; entryId: string }>;
    skipped: Array<{ row: number; reason: string; data?: any }>;
  };
}

interface ScheduleEntry {
  id: string; scheduleId: string; ahuId: string; ahuName: string;
  month: number; plannedDate: string; toleranceDays: number;
  windowStart: string; windowEnd: string;
  approvalStatus: 'PENDING' | 'PENDING_REVIEW' | 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED';
  approvalRemarks: string | null;
  approvedByName: string | null; approvedAt: string | null;
  submittedByName: string | null;
  reviewedByName?: string | null; reviewedAt?: string | null; reviewRemarks?: string | null;
  rejectedByName?: string | null; rejectedAt?: string | null; rejectionStage?: string | null;
  pendingPlannedDate: string | null; pendingToleranceDays: number | null;
  /** 2026-12-07 (#58): an approved visit edited under approved-record-edit = REAPPROVE, waiting again. */
  editedAfterApproval?: boolean;
  /** Written off as "Not Performed" at a cleaning start (missed-PM gate). */
  skippedAt?: string | null; skippedByName?: string | null; skipReason?: string | null;
}

/**
 * The remarks of one entry, split the way they were given (2026-12-01): ONE
 * "Remarks" cell showed the approval remarks and hid the review remarks. A
 * rejection's reason is stored in approvalRemarks at either step, so it is shown
 * as a rejection, never as an approval. Shared by the table and the PDF; the
 * server Excel splits them the same way (pm-export.ts pmRemarkColumns).
 */
export function pmRemarkCells(e: Pick<ScheduleEntry, 'approvalStatus' | 'reviewRemarks' | 'approvalRemarks' | 'rejectionStage' | 'skipReason' | 'skippedByName'>) {
  const rejected = e.approvalStatus === 'REJECTED';
  const stage = e.rejectionStage ? (REJECTION_STAGE[e.rejectionStage] ?? e.rejectionStage.toLowerCase()) : null;
  return {
    review: e.reviewRemarks?.trim() || '',
    approval: rejected ? '' : (e.approvalRemarks?.trim() || ''),
    rejection: rejected ? (e.approvalRemarks?.trim() || '') : '',
    rejectionLabel: rejected ? `Rejected${stage ? ` at ${stage}` : ''}` : '',
    notPerformed: e.skipReason?.trim() ? `${e.skipReason.trim()}${e.skippedByName ? ` (${e.skippedByName})` : ''}` : '',
  };
}

interface PastDateEntry { ahuName: string; scheduledDate: string }

const STATUS_CFG: Record<string, { label: string; bg: string; text: string; border: string; dot: string }> = {
  PENDING:  { label: 'Pending',  bg: 'bg-amber-50',   text: 'text-amber-700',   border: 'border-amber-200',   dot: 'bg-amber-400 animate-pulse' },
  PENDING_REVIEW:   { label: 'To Review',   bg: 'bg-sky-50',    text: 'text-sky-700',    border: 'border-sky-200',    dot: 'bg-sky-400 animate-pulse' },
  PENDING_APPROVAL: { label: 'To Approve',  bg: 'bg-amber-50',  text: 'text-amber-700',  border: 'border-amber-200',  dot: 'bg-amber-400 animate-pulse' },
  APPROVED: { label: 'Approved', bg: 'bg-emerald-50',  text: 'text-emerald-700',  border: 'border-emerald-200',  dot: 'bg-emerald-400' },
  REJECTED: { label: 'Rejected', bg: 'bg-red-50',      text: 'text-red-700',      border: 'border-red-200',      dot: 'bg-red-400' },
};

type PmWorkflowConfig = { workflowEnabled: boolean; reviewRole: string; approvalRole: string };

/**
 * OQ-08 / OQ-09: where a submitted, re-submitted or edited entry goes next, said
 * the way the SERVER routes it (pm-approval.ts / pm-import.ts): workflow ON puts
 * it in PENDING_REVIEW for the configured review role; workflow OFF puts it in
 * PENDING for a PM_APPROVE holder. The copy used to say "QA approval" in every
 * case, from the old single-step flow - wrong whenever review is a Manager step.
 * `wf` undefined = the workflow config could not be read; say nothing specific.
 */
/**
 * Rejecting a DATE CHANGE to an approved visit (pendingPlannedDate set) discards
 * only the change; the visit stays approved on its current date (operator
 * decision 2026-10-21). Say which happened instead of "N entries rejected".
 */
export function rejectToastText(ids: string[], entries: Array<{ id: string; pendingPlannedDate: string | null }>): string {
  const changes = ids.filter((id) => entries.find((e) => e.id === id)?.pendingPlannedDate).length;
  const plain = ids.length - changes;
  if (changes === 0) return `${plain} entry(s) rejected`;
  const kept = `${changes} date change(s) rejected; those visits stay approved on their current date.`;
  return plain === 0 ? kept : `${plain} entry(s) rejected. ${kept}`;
}

/**
 * The configured workflow role as people read it: "Manager", "Shift Officer", never the
 * key ("MANAGER", "SHIFTOFFICER"). `labels` = role key -> display name (`useRoleColors`);
 * the key is kept only when the roles list could not be read.
 */
function workflowRoleName(key: string | undefined, labels?: Record<string, string>): string {
  const k = key?.trim();
  if (!k) return '';
  return labels?.[k] || k;
}

export function pmSubmissionText(wf: PmWorkflowConfig | undefined, isSuperAdmin = false, labels?: Record<string, string>): { title: string; phrase: string } {
  // A Super Admin's own re-submission / change is not held (2026-10-24, server
  // pm-submission.ts): it is approved at once, whatever the workflow says.
  if (isSuperAdmin) return { title: 'Approved', phrase: 'approved at once (a Super Admin change needs no review)' };
  if (!wf) return { title: 'Submitted', phrase: 'submitted to the PM approval workflow' };
  if (wf.workflowEnabled) {
    const role = workflowRoleName(wf.reviewRole, labels);
    return { title: 'Sent for review', phrase: `sent for review${role ? ` by ${role}` : ''}` };
  }
  return { title: 'Sent for approval', phrase: 'sent for approval' };
}

/** OQ-08: what happens to uploaded rows - same server rules as above. */
export function pmUploadHint(wf: PmWorkflowConfig | undefined, isSuperAdmin: boolean, labels?: Record<string, string>): string {
  // pm-submission.ts: a SUPER_ADMIN upload is approved directly, workflow on or off (2026-10-24).
  if (isSuperAdmin) return 'entries you upload are approved directly';
  if (!wf) return 'entries go through the PM approval workflow';
  if (wf.workflowEnabled) {
    const role = workflowRoleName(wf.reviewRole, labels);
    const approver = workflowRoleName(wf.approvalRole, labels);
    return `entries go to review${role ? ` by ${role}` : ''}, then approval${approver ? ` by ${approver}` : ''}`;
  }
  return 'entries go to Pending for approval';
}

/**
 * D03-04: the upload result's label names the step the imported rows wait for,
 * by the same server rules as pmUploadHint. It said "Pending QA" whatever the
 * workflow, while the same dialog said entries go to review first.
 */
export function pmImportedLabel(wf: PmWorkflowConfig | undefined, isSuperAdmin: boolean, labels?: Record<string, string>): string {
  if (isSuperAdmin) return 'Imported (approved)'; // approved directly, workflow on or off (2026-10-24)
  if (!wf) return 'Imported';
  if (wf.workflowEnabled) {
    const role = workflowRoleName(wf.reviewRole, labels);
    return `Imported (pending review${role ? ` by ${role}` : ''})`;
  }
  return 'Imported (pending approval)';
}

const REJECTION_STAGE: Record<string, string> = { REVIEW: 'review', APPROVAL: 'approval' };

/** OQ-10: who rejected a PM entry, when, at which step, and why. */
export function RejectionDetails({ entry, formatDateTime }: {
  entry: { approvalRemarks?: string | null; rejectedByName?: string | null; rejectedAt?: string | null; rejectionStage?: string | null };
  formatDateTime: (iso: string) => string;
}) {
  const stage = entry.rejectionStage ? REJECTION_STAGE[entry.rejectionStage] ?? entry.rejectionStage.toLowerCase() : null;
  return (
    <div className="mt-1.5 max-w-[18rem] space-y-0.5 text-[11px] leading-snug text-red-700">
      <div>
        Rejected{stage ? ` at ${stage}` : ''}{entry.rejectedByName ? ` by ${entry.rejectedByName}` : ''}
        {entry.rejectedAt ? ` on ${formatDateTime(entry.rejectedAt)}` : ''}
      </div>
      <div className="break-words text-red-600">
        <span className="font-semibold">Remarks:</span> {entry.approvalRemarks?.trim() || 'none recorded'}
      </div>
    </div>
  );
}

function parseCsvText(text: string): Array<Record<string, string>> {
  const lines = text.split(/\r?\n/).filter(l => l.trim() && !l.trim().startsWith('#'));
  if (lines.length < 2) return [];
  const headers = lines[0].split(',').map(h => h.trim());
  return lines.slice(1).map(line => {
    const vals = line.split(',');
    const obj: Record<string, string> = {};
    headers.forEach((h, i) => { obj[h] = (vals[i] ?? '').trim(); });
    return obj;
  });
}

function findPastDates(rows: Array<Record<string, string>>): PastDateEntry[] {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const past: PastDateEntry[] = [];
  for (const row of rows) {
    const ahuName = (row.ahu_name ?? row.ahuName ?? row.AHU ?? row['AHU Name'] ?? '').trim();
    const rawDate = (row.scheduled_date ?? row.scheduledDate ?? row.date ?? row['Scheduled Date'] ?? '').trim();
    if (!ahuName || !rawDate) continue;
    const isoMatch = rawDate.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
    const dmyMatch = !isoMatch ? rawDate.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/) : null;
    let d: Date | null = null;
    if (isoMatch) d = new Date(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]));
    else if (dmyMatch) d = new Date(Number(dmyMatch[3]), Number(dmyMatch[2]) - 1, Number(dmyMatch[1]));
    if (d && d < today) past.push({ ahuName, scheduledDate: rawDate });
  }
  return past;
}

export function PmScheduleListPage() {
  const { user } = useAuth();
  const { roleLabels } = useRoleColors();
  const { toast } = useToast();
  const exportLimit = useExportLimit();
  const { formatDate, formatDateTime, config: datetimeConfig } = useDatetimeFormat();
  const datetimeTz = datetimeConfig.timezone;
  // Planned / pending / window dates are DATE columns: their own calendar day in
  // every zone (2026-12-02; formatDate read them as instants, a day early west
  // of UTC). formatDate stays for the date-box days below.
  const formatDay = (value: string | null | undefined) => formatDateColumn(value, datetimeConfig.dateFormat);
  // A <input type=date> value is a bare YYYY-MM-DD; show it back to the user in
  // the configured date format, not the wire format.
  const showInputDate = (d: string) => (d ? formatDate(startOfDayIso(d, datetimeTz)) || d : d);
  const [exporting, setExporting] = useState(false);
  const reauth = useReauth();
  // Runtime-facing PM settings; the admin /api/config/dynamic/pm-schedule-settings
  // endpoint is SUPER_ADMIN-gated and 401s for operators/admins, so the page can't
  // read its own gating flag. Mirrors the cleaning-reasons / field-options dual-
  // endpoint pattern. Audit finding F-2 (High) — 2026-05-29.
  const { data: pmConfig } = useSWR('/api/pm-schedules/settings');

  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [result, setResult] = useState<UploadResult | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [pastDateWarning, setPastDateWarning] = useState<PastDateEntry[] | null>(null);
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  // The upload says why (2026-12-01): asked BEFORE a file is chosen, because
  // choosing / dropping a file uploads it at once. Sent as the multipart field
  // `reason`, ahead of the file part (the server reads the fields before it).
  const [uploadReason, setUploadReason] = useState('');
  const uploadReasonOk = isRemarkValid(uploadReason);

  // Permission flags
  // Phase 5C: simple per-action gates resolve from the PERMISSION_TREE via useCan(<node>)
  // (node gates narrowed to the per-action UI perm). isSuperAdmin/perms are RETAINED below
  // because the review/approve flags use config-driven workflow-ROLE logic that useCan cannot
  // express (gate on role === configured approver/reviewer role, not a static permission).
  const isSuperAdmin = user?.role === 'SUPER_ADMIN';
  const perms = user?.permissions ?? [];
  const can = useCan();
  const canDownload = can('pm.download_template');
  const canUpload = can('pm.upload');
  const canEditEntry = can('pm.edit_entry');
  const canResubmit = can('pm.resubmit');
  // 3-step workflow config. When the workflow is ON, the backend gates review/approve
  // strictly by the configured ROLE (assertPmRole), so the FE must too — otherwise a
  // user with the PM_APPROVE permission but not the approver role sees an Approve
  // button that 403s. When OFF (legacy single-step), fall back to the permissions.
  const { data: wfConfig, error: wfError, mutate: reloadWf } = useSWR<PmWorkflowConfig>('/api/pm-schedules/workflow-config');
  // M79: until the workflow config is KNOWN, nobody gets Review / Approve. A
  // failed fetch used to fall back to `workflowEnabled: false` and silently
  // switch the buttons to the legacy permission rules - offering an Approve the
  // server (assertPmRole) then refuses, or a single-step approval of an entry
  // that is really waiting on review. Hidden while loading too (brief).
  const wfKnown = !!wfConfig;
  const workflowOn = wfConfig?.workflowEnabled ?? false;
  const isApprover = wfKnown && (isSuperAdmin || (workflowOn ? user?.role === wfConfig?.approvalRole : perms.includes('PM_APPROVE')));
  const canReview = wfKnown && (isSuperAdmin || (workflowOn ? user?.role === wfConfig?.reviewRole : perms.includes('PM_REVIEW')));
  const submission = pmSubmissionText(wfConfig, isSuperAdmin, roleLabels);
  // Audit 2026-05-09 fix: PM schedule DELETE was an orphan endpoint
  // (BE supports it with reauth, no FE caller). Surface a delete button
  // per AHU group; backend pm-schedule-crud.ts:138 returns 409 if any
  // execution is IN_PROGRESS, which surfaces as a clean toast.
  // PM schedule delete is SUPER_ADMIN-only (pm.delete gate is [] post-Phase-3 M4) — useCan SA-bypass.
  const canDeleteSchedule = can('pm.delete');
  // Audit 2026-05-09 fix: BE supports POST /api/pm-schedules with reauth
  // (CREATE_PM_SCHEDULE) but the only path was bulk CSV upload — operators
  // wanting one-off schedules had to hand-build a CSV.
  const canCreateSchedule = can('pm.create');

  // Table state
  const [statusFilter, setStatusFilter] = useState('ALL');
  const now = new Date();
  const [dateFrom, setDateFrom] = useState(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`);
  const [dateTo, setDateTo] = useState(() => {
    const end = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    return `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, '0')}-${String(end.getDate()).padStart(2, '0')}`;
  });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [rejectDialog, setRejectDialog] = useState<string[] | null>(null);
  // A review or an approval asks for remarks first (D03-13, 2026-10-22).
  const [decideFor, setDecideFor] = useState<{ ids: string[]; step: 'review' | 'approve' } | null>(null);
  const [rejectRemarks, setRejectRemarks] = useState('');
  const [rejectStage, setRejectStage] = useState<'review' | 'approval'>('approval');
  const [processing, setProcessing] = useState(false);
  const [deleteScheduleConfirm, setDeleteScheduleConfirm] = useState<{ scheduleId: string; ahuName: string } | null>(null);
  const [deletingSchedule, setDeletingSchedule] = useState(false);
  const [deleteReason, setDeleteReason] = useState(''); // required since 2026-12-01
  // New Schedule = ADD ONE VISIT (D-OPS-10, operator decision 2026-10-22). The
  // operator picks an AHU, a date and a tolerance; POST /visits adds that visit
  // (creating the year's schedule when the AHU has none) and never touches an
  // existing visit. It used to offer to "overwrite" the AHU's first visit
  // (entries[0]) whenever a schedule existed - wrong for an AHU visited many
  // times a year. An existing visit is changed with the row's Edit, not here.
  const [createDialog, setCreateDialog] = useState(false);
  const [createForm, setCreateForm] = useState({
    ahuId: '',
    plannedDate: '',
    toleranceDays: 7,
    reason: '', // why the visit is added (required since 2026-12-01)
  });
  const [creatingSchedule, setCreatingSchedule] = useState(false);

  // Pagination
  const paginationOptions = usePaginationConfig();
  const [page, setPage] = useState(1);
  // The configured first option until the operator picks one (D6, 2026-10-21).
  const [perPage, setPerPage] = usePageSize();

  // Expandable AHU rows — show/hide filters. Gated per-role by the dedicated
  // "PM Schedule — AHU Filters" matrix (separate from the Replacement Schedule
  // one), fail-closed: hidden unless SUPER_ADMIN enabled this role.
  const ahuFiltersEnabled = usePmFiltersEnabled();
  const [expandedAhus, setExpandedAhus] = useState<Set<string>>(new Set());
  const toggleAhuExpand = (ahuId: string) => {
    setExpandedAhus(prev => { const n = new Set(prev); if (n.has(ahuId)) n.delete(ahuId); else n.add(ahuId); return n; });
  };

  // Inline edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDate, setEditDate] = useState('');
  const [editTolerance, setEditTolerance] = useState('');
  // A resubmit / edit / reviewer change says why (2026-12-01): one box under the
  // row's Save, cleared whenever an edit is opened.
  const [editReason, setEditReason] = useState('');
  const openEdit = (id: string, date: string, tolerance: number) => {
    setEditingId(id); setEditDate(date.slice(0, 10)); setEditTolerance(String(tolerance)); setEditReason('');
  };
  // Editing an APPROVED visit (2026-12-07, #58): hidden when the setting is NOT_EDITABLE; under REAPPROVE
  // the user first confirms "already approved" (a Super Admin's own change goes live, so no confirm).
  const approvedEditMode = useApprovedRecordEditMode();
  const [confirmEdit, setConfirmEdit] = useState<{ id: string; date: string; tolerance: number } | null>(null);
  const startApprovedEdit = (id: string, date: string, tolerance: number) => {
    if (approvedEditMode === 'REAPPROVE' && !isSuperAdmin) setConfirmEdit({ id, date, tolerance });
    else openEdit(id, date, tolerance);
  };

  // Data fetching — filter by date range. The endpoint is per year; which years
  // to fetch and the bounds to filter to are one rule in lib/report-range.ts
  // (cross-year ranges, the UTC-parse hazard, an emptied end — D-OPS-4). The
  // whole range cannot be cleared (clearable={false} below): "no date filter"
  // has no bounded meaning for a per-year endpoint; with both ends emptied by
  // hand the page shows the current year.
  const nowYear = now.getFullYear();
  const { years, from: effectiveFrom, to: effectiveTo } = useMemo(
    () => yearSpan(dateFrom, dateTo, nowYear),
    [dateFrom, dateTo, nowYear],
  );

  // ALL_ROWS so the whole year's entries load. Every status is fetched and the
  // status tab only narrows the TABLE (D03-04): the tiles and tab counts were
  // computed from the tab-filtered list, so on Approved an approver saw
  // Pending 0 and no To Approve tab while an entry waited for them.
  const entriesUrls = useMemo(
    () => years.map(y => `/api/pm-schedules/entries?year=${y}&limit=${ALL_ROWS}`),
    [years],
  );
  const entriesKey = entriesUrls.length ? (['pm-entries', ...entriesUrls] as const) : null;
  const { data: entriesData, error: entriesError, isLoading, mutate: reloadEntries } = useSWR(
    entriesKey,
    async ([, ...urls]: readonly string[]) => {
      const pages = await Promise.all(urls.map(u => apiClient.get<{ data: ScheduleEntry[] }>(u)));
      return { data: pages.flatMap(p => p?.data ?? []) };
    },
    { refreshInterval: 15000 },
  );
  // Client-side filter entries to the selected date range. plannedDate is a DATE
  // column (UTC midnight of its day), so its day key is that calendar day in
  // every zone (2026-12-02): reading it in the configured zone (isoToDateInput)
  // put a 1 March visit on 28 February west of UTC and dropped it at a range edge.
  const allEntries: ScheduleEntry[] = entriesData?.data ?? [];
  // Every status in the date range: what the tiles and tab counts read.
  const rangeEntries = allEntries.filter(e => {
    const d = dateColumnDay(e.plannedDate);
    if (!d) return true;
    return d >= effectiveFrom && d <= effectiveTo;
  });
  // The table: the selected status tab over the range.
  const entries = statusFilter === 'ALL' ? rangeEntries : rangeEntries.filter(e => e.approvalStatus === statusFilter);
  const { data: countsData } = useSWR('/api/pm-schedules/entries/pending-counts');
  const pendingCount = countsData?.pending ?? 0;
  const rejectedCount = countsData?.rejected ?? 0;

  const refreshAll = () => {
    if (entriesKey) globalMutate(entriesKey);
    globalMutate('/api/pm-schedules/entries/pending-counts');
  };

  // PM disabled check moved below all hooks (was here before; the early return
  // skipped the useSWR + useMemo hooks defined further down → React error #300).

  const handleDownloadTemplate = async () => {
    try {
      // apiUrl(): the same base every raw fetch uses (D-OPS-11) - window.__API_BASE__
      // alone misses a base that came from the baked VITE_API_URL.
      const res = await fetch(apiUrl('/api/pm-schedules/template.csv'), {
        headers: { Authorization: `Bearer ${sessionStorage.getItem('access_token') ?? ''}` },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = 'pm-schedule-template.csv';
      document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url);
    } catch (e: any) {
      // A toast, not uploadError: that renders only inside the upload dialog,
      // which is usually closed when Template is clicked (D-OPS-5).
      toast.error('Template download failed', e?.message || 'unknown error');
    }
  };

  // ─── Schedule export (PDF + Excel) with the upload/review/approve trail ───
  const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  // Label for the selected span — a cross-year range must not be titled (or
  // filenamed) with just its first year.
  const yearLabel = years.length > 1 ? `${years[0]}-${years[years.length - 1]}` : String(years[0]);

  // Fetch ALL entries across EVERY year in the range (all statuses), paging
  // past the 200 cap. The endpoint is per-year, so the span is fetched year by
  // year — exporting only `fromYear`'s entries dropped the rest in silence.
  const fetchAllEntries = async (): Promise<any[]> => {
    const all: any[] = [];
    for (const y of years) {
      let p = 1;
      while (p <= 100) {
        const res: any = await apiClient.get(`/api/pm-schedules/entries?year=${y}&page=${p}&limit=${ALL_ROWS}`);
        const batch: any[] = res?.data ?? [];
        all.push(...batch);
        const total: number = res?.total ?? batch.length;
        if (batch.length === 0 || p * ALL_ROWS >= total) break;
        p++;
      }
    }
    return all;
  };

  const buildPmReport = async () => {
    const all = await fetchAllEntries();
    if (all.length === 0) { toast.error('Nothing to export', `No PM schedule entries for ${yearLabel}`); return null; }
    if (all.length > exportLimit.maxRecords) { toast.error('Export too large', exportLimit.tooLargeMessage(all.length)); return null; }
    const report = await createReport({ reportKey: 'pm-schedule',
      title: `PM Schedule ${yearLabel}`,
      subtitle: `Total: ${all.length} entr${all.length === 1 ? 'y' : 'ies'}`,
      orientation: 'landscape',
      formatDateTime,
    });
    // Review and approval remarks in their own columns (2026-12-01: one
    // "Remarks" column showed the approval remarks and hid the review remarks),
    // a rejection named as one, and the reason a visit was written off.
    report.addTable({
      head: ['S.No', 'AHU', 'Month', 'Planned', 'Tol', 'Status', 'Uploaded By', 'Reviewed By', 'Approved By', 'Review Remarks', 'Approval / Rejection Remarks', 'Not Performed - Reason'],
      body: all.map((e, i) => {
        const r = pmRemarkCells(e);
        return [
          String(i + 1), e.ahuName ?? '-', MONTH_ABBR[(e.month ?? 1) - 1] ?? String(e.month),
          e.plannedDate ? formatDay(e.plannedDate) : '-', String(e.toleranceDays ?? '-'),
          STATUS_CFG[e.approvalStatus]?.label ?? e.approvalStatus,
          e.submittedByName ?? '-', e.reviewedByName ?? '-', e.approvedByName ?? '-',
          r.review || '-',
          r.rejection ? `${r.rejectionLabel}: ${r.rejection}` : (r.approval || '-'),
          r.notPerformed || '-',
        ];
      }),
      columnStyles: { 0: { halign: 'center', cellWidth: 12 }, 9: { cellWidth: 38 }, 10: { cellWidth: 38 }, 11: { cellWidth: 32 } },
    });
    return { report, count: all.length };
  };

  const exportPdf = async () => {
    setExporting(true);
    try {
      const built = await buildPmReport();
      if (!built) return;
      const signed = await requireExportReauth(reauth, { reportType: 'PM Schedule', format: 'PDF', recordCount: built.count, filters: { Year: yearLabel } }, toast.warning);
      await built.report.save(`${downloadName('pm-schedule', String(yearLabel))}.pdf`, signed);
    } catch (e: any) {
      if (isReauthCancelled(e)) return; // operator dismissed the password dialog — no export
      toast.error('Export failed', e?.message ?? 'Could not generate PDF');
    } finally { setExporting(false); }
  };

  const buildPmSnapshot = async () => { const built = await buildPmReport(); return built ? built.report.getSnapshot() : null; };

  const exportExcel = async () => {
    setExporting(true);
    try {
      if (allEntries.length > exportLimit.maxRecords) { toast.error('Export too large', exportLimit.tooLargeMessage(allEntries.length)); return; }
      // One signature covers the audit write AND the server-side workbook GET
      // (same EXPORT_PM_SCHEDULE row; the password rides in x-reauth-password).
      const signed = await requireExportReauth(reauth, { reportType: 'PM Schedule', format: 'Excel', recordCount: allEntries.length, filters: { Year: yearLabel } }, toast.warning);
      // The server builds one workbook per year, so a cross-year range
      // downloads one file per year. Exporting only `fromYear` would drop the
      // rest without saying so. Each file is kept on the server as a part of
      // this one signed export (2026-12-08).
      for (const [i, y] of years.entries()) {
        const res = await fetch(apiUrl(`/api/pm-schedules/entries/export.xlsx?year=${y}`), {
          headers: {
            Authorization: `Bearer ${sessionStorage.getItem('access_token') ?? ''}`,
            ...(signed.password ? { 'x-reauth-password': signed.password } : {}),
          },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        await downloadReportFile(await res.blob(), `pm-schedule-${y}.xlsx`, signed, i + 1);
      }
    } catch (e: any) {
      if (isReauthCancelled(e)) return; // operator dismissed the password dialog — no export
      toast.error('Export failed', e?.message ?? 'Could not download Excel');
    } finally { setExporting(false); }
  };

  // Audit 2026-05-09 fix: bulk upload was a high-trust mutation with no
  // password challenge. SUPER_ADMIN uploads auto-approve every row
  // (pm-import.ts:133). Reauth gate matches the BE-side enforceReauth
  // added on the same commit.
  const uploadFile = (file: File) => {
    // Read once, here: the execute callback can run twice (password retry).
    const reason = uploadReason.trim();
    if (!isRemarkValid(reason)) return; // the drop zone is disabled until it is
    setUploading(true); setUploadError(''); setResult(null);
    reauth.execute(
      'UPLOAD_PM_SCHEDULES',
      async (password?: string) => {
        // The reason BEFORE the file: the server reads only the fields that precede it.
        const form = new FormData(); form.append('reason', reason); form.append('file', file);
        const token = sessionStorage.getItem('access_token') ?? '';
        const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
        if (password) headers['x-reauth-password'] = password;
        const res = await fetch(apiUrl('/api/pm-schedules/upload'), { method: 'POST', headers, body: form });
        const body = await res.json().catch(() => null);
        if (!res.ok) {
          // Throw with the server's structured error so reauth.execute can
          // re-prompt on REAUTH_REQUIRED / REAUTH_FAILED, otherwise treat as
          // a real upload failure.
          // One error shape (lib/api-client): `.error` carries the code the hook reads.
          throw apiErrorFromResponse(res.status, body, `Upload failed (HTTP ${res.status})`);
        }

        // Auto-widen the date range + force statusFilter=ALL so the freshly
        // uploaded entries are actually visible in the table below. Without
        // this, operators see "Imported: N" but the table is
        // empty because (a) the page defaults to the CURRENT MONTH only,
        // (b) the year filter derives from dateFrom (so a 2027 upload is
        // invisible from a 2026 view), and (c) non-superadmin uploads are
        // PENDING but the operator may have an APPROVED tab selected.
        const uploaded = (body as UploadResult)?.details?.imported ?? [];
        if (uploaded.length > 0) {
          const dates = uploaded.map(r => r.plannedDate).sort();
          const uploadedMin = dates[0];
          const uploadedMax = dates[dates.length - 1];
          if (uploadedMin < effectiveFrom) setDateFrom(uploadedMin);
          if (uploadedMax > effectiveTo) setDateTo(uploadedMax);
          if (statusFilter !== 'ALL') setStatusFilter('ALL');
        }

        setResult(body as UploadResult);
      },
      {
        onSuccess: () => { refreshAll(); setUploading(false); },
        onError: (e: any) => { setUploadError(e?.message ?? 'Upload failed'); setUploading(false); },
        onCancel: () => setUploading(false),
      },
    );
  };

  const handleFile = async (file: File) => {
    setUploadError(''); setResult(null);
    if (file.name.endsWith('.csv')) {
      try {
        const text = await file.text();
        const rows = parseCsvText(text);
        const past = findPastDates(rows);
        if (past.length > 0) { setPastDateWarning(past); setPendingFile(file); return; }
      } catch { /* let server handle */ }
    }
    uploadFile(file);
  };

  // One upload at a time (2026-10-22): a file dropped while the first one's
  // password prompt was open replaced it, so the operator signed for one file
  // and another was uploaded. preventDefault still runs, or the browser would
  // open the dropped file in place of the app.
  const onDrop = (e: React.DragEvent) => { e.preventDefault(); setDragActive(false); if (uploading || !uploadReasonOk) return; const f = e.dataTransfer.files?.[0]; if (f) handleFile(f); };

  // ─── Approval actions ───

  const handleApprove = (ids: string[], remarks: string) => {
    setProcessing(true);
    reauth.execute('APPROVE_PM_SCHEDULE', async (password?: string) => {
      // SEC-15: at most 5,000 ids per request; a longer selection goes in pieces under this one password.
      for (const piece of inPieces(ids)) {
        const body = { entryIds: piece, comment: remarks };
        if (password) await apiClient.postWithReauth('/api/pm-schedules/entries/approve', body, password);
        else await apiClient.post('/api/pm-schedules/entries/approve', body);
      }
    }, {
      onSuccess: () => { toast.success('Approved', `${ids.length} entry(s) approved`); setDecideFor(null); setSelected(new Set()); refreshAll(); setProcessing(false); },
      onError: (e: any) => { toast.error('Error', e?.message ?? 'Failed'); setProcessing(false); },
      onCancel: () => setProcessing(false),
    });
  };

  // A-01 Wave 3 / Phase 3 (2026-05-29): migrated off /api/assets/instances +
  // /api/assets/templates to /api/hierarchy/* (typed-table reads). The
  // hierarchy endpoint already returns only AHU-kind rows, so no template
  // detection / heuristic / Set-membership filtering is needed in this file.
  // `instances` is still fetched (legacy asset list) because the per-AHU
  // filter-name lookup further down (around line ~449) walks instance
  // parentId chains. That lookup is part of the deferred filter-list.tsx /
  // filter-operations.tsx migration; once those land we can drop this call.
  const { data: instancesData } = useSWR('/api/assets/instances');
  const instances = (instancesData?.data ?? []) as any[];

  const { data: ahuListData } = useSWR('/api/hierarchy/ahus');
  const ahuList = (ahuListData?.data ?? []) as Array<{ id: string; name: string }>;

  // Review step (3-step workflow): send a reviewed entry on to approval.
  const handleReviewApprove = (ids: string[], remarks: string) => {
    setProcessing(true);
    reauth.execute('REVIEW_PM_SCHEDULE', async (password?: string) => {
      for (const piece of inPieces(ids)) { // SEC-15: pieces of at most 5,000
        const body = { entryIds: piece, action: 'approve' as const, remarks };
        if (password) await apiClient.postWithReauth('/api/pm-schedules/entries/review', body, password);
        else await apiClient.post('/api/pm-schedules/entries/review', body);
      }
    }, {
      onSuccess: () => { toast.success('Reviewed', `${ids.length} entry(s) sent for approval`); setDecideFor(null); setSelected(new Set()); refreshAll(); setProcessing(false); },
      onError: (e: any) => { toast.error('Error', e?.message ?? 'Failed'); setProcessing(false); },
      onCancel: () => setProcessing(false),
    });
  };

  // Reject opener — stage 'review' rejects at the review step, 'approval' at approval.
  const handleReject = (ids: string[], stage: 'review' | 'approval' = 'approval') => {
    setRejectDialog(ids); setRejectRemarks(''); setRejectStage(stage);
  };

  const submitReject = () => {
    if (!rejectDialog || !isRemarkValid(rejectRemarks)) return;
    const ids = rejectDialog;
    const stage = rejectStage;
    setProcessing(true);
    const reauthAction = stage === 'review' ? 'REVIEW_PM_SCHEDULE' : 'REJECT_PM_SCHEDULE';
    reauth.execute(reauthAction, async (password?: string) => {
      const url = stage === 'review' ? '/api/pm-schedules/entries/review' : '/api/pm-schedules/entries/reject';
      for (const piece of inPieces(ids)) { // SEC-15: pieces of at most 5,000
        const body = stage === 'review'
          ? { entryIds: piece, action: 'reject' as const, remarks: rejectRemarks.trim() }
          : { entryIds: piece, remarks: rejectRemarks.trim() };
        if (password) await apiClient.postWithReauth(url, body, password);
        else await apiClient.post(url, body);
      }
    }, {
      onSuccess: () => { toast.success('Rejected', rejectToastText(ids, entries)); setRejectDialog(null); setSelected(new Set()); refreshAll(); setProcessing(false); },
      onError: (e: any) => { toast.error('Error', e?.message ?? 'Failed'); setProcessing(false); },
      onCancel: () => setProcessing(false),
    });
  };

  const resetCreate = () => {
    setCreateDialog(false);
    setCreatingSchedule(false);
    setCreateForm({ ahuId: '', plannedDate: '', toleranceDays: 7, reason: '' });
  };

  // Where the server put the new visit, in the words of the workflow it entered.
  const visitStatusPhrase = (status: string | undefined) => {
    if (status === 'APPROVED') return 'approved';
    if (status === 'PENDING_REVIEW') {
      const role = workflowRoleName(wfConfig?.reviewRole, roleLabels);
      return `pending review${role ? ` by ${role}` : ''}`;
    }
    return 'pending approval';
  };

  // POST /visits (re-auth CREATE_PM_SCHEDULE). A date already scheduled
  // (409 PM_VISIT_EXISTS) or one whose window overlaps another visit
  // (409 PM_VISIT_OVERLAP) is refused by the server and reported as is.
  const submitCreateSchedule = () => {
    if (!createForm.ahuId || !createForm.plannedDate || !isRemarkValid(createForm.reason)) return;
    const body = { entityId: createForm.ahuId, plannedDate: createForm.plannedDate, toleranceDays: createForm.toleranceDays, reason: createForm.reason.trim() };
    const ahuName = ahuInstances.find((a: any) => a.id === createForm.ahuId)?.name ?? 'the AHU';
    type AddedVisit = { entry?: { approvalStatus?: string } };
    let added: AddedVisit | undefined;
    setCreatingSchedule(true);
    reauth.execute(
      'CREATE_PM_SCHEDULE',
      async (password?: string) => {
        added = password
          ? await apiClient.postWithReauth<AddedVisit>('/api/pm-schedules/visits', body, password)
          : await apiClient.post<AddedVisit>('/api/pm-schedules/visits', body);
      },
      {
        onSuccess: () => {
          toast.success('Visit added', `Visit on ${showInputDate(createForm.plannedDate)} added to ${ahuName} — ${visitStatusPhrase(added?.entry?.approvalStatus)}.`);
          resetCreate();
          refreshAll();
        },
        onError: (e: any) => {
          toast.error('Error', e?.message ?? 'Failed to add the visit');
          setCreatingSchedule(false);
        },
        onCancel: () => setCreatingSchedule(false),
      },
    );
  };

  // AHU dropdown source for the create-schedule dialog. Reads from
  // /api/hierarchy/ahus directly (typed-table endpoint, A-01 Wave 5
  // migration). Returned shape is { id, name, ... } per ahu — no kind
  // filtering needed (endpoint only returns AHU-kind rows by design).
  const ahuInstances = useMemo(() => ahuList, [ahuList]);

  // Audit 2026-05-09 fix: PM schedule DELETE was an orphan endpoint —
  // BE supports it with reauth (DELETE_PM_SCHEDULE), no FE caller. The
  // service refuses it while an execution is IN_PROGRESS (400, deliberate
  // soft-lock) and, since DB-12 (2026-12-12), while any visit still has history
  // (409 HAS_HISTORY: an execution record, a cleaning cycle or a deviation),
  // before the password is asked; its message is shown as sent.
  const submitDeleteSchedule = () => {
    if (!deleteScheduleConfirm || !isRemarkValid(deleteReason, 'changeReason')) return;
    const { scheduleId, ahuName } = deleteScheduleConfirm;
    // A deletion says why (2026-12-01): the audit row's reason.
    const body = { reason: deleteReason.trim() };
    setDeletingSchedule(true);
    reauth.execute(
      'DELETE_PM_SCHEDULE',
      async (password?: string) => {
        if (password) await apiClient.deleteWithReauth(`/api/pm-schedules/${scheduleId}`, password, body);
        else await apiClient.delete(`/api/pm-schedules/${scheduleId}`, body);
      },
      {
        onSuccess: () => {
          toast.success('Deleted', `Schedule for "${ahuName}" deleted`);
          setDeleteScheduleConfirm(null); setDeleteReason(''); setDeletingSchedule(false); refreshAll();
        },
        onError: (e: any) => {
          const msg = e?.code === 'IN_PROGRESS' || /in progress/i.test(e?.message ?? '')
            ? `Cannot delete — "${ahuName}" has a PM execution in progress. Wait for it to complete.`
            : (e?.message ?? 'Failed to delete schedule');
          toast.error('Error', msg);
          setDeletingSchedule(false);
        },
        onCancel: () => setDeletingSchedule(false),
      },
    );
  };

  // Audit 2026-05-09 fix: resubmit flips REJECTED → PENDING. Approve and
  // reject already reauth — gate this for parity so all three lifecycle
  // transitions on a PM entry are challengeable.
  // The body of a resubmit / edit / reviewer change, with its reason (required
  // since 2026-12-01). Built once per click: the execute callback can run twice.
  const editBody = () => ({
    plannedDate: editDate,
    ...(editTolerance ? { toleranceDays: Number(editTolerance) } : {}),
    reason: editReason.trim(),
  });

  const handleResubmit = (id: string) => {
    if (!editDate || !isRemarkValid(editReason)) return;
    setProcessing(true);
    const body = editBody();
    reauth.execute(
      'RESUBMIT_PM_ENTRY',
      async (password?: string) => {
        if (password) await apiClient.postWithReauth(`/api/pm-schedules/entries/${id}/resubmit`, body, password);
        else await apiClient.post(`/api/pm-schedules/entries/${id}/resubmit`, body);
      },
      {
        onSuccess: () => {
          toast.success('Re-submitted', `Entry ${submission.phrase}.`);
          setEditingId(null); refreshAll(); setProcessing(false);
        },
        onError: (e: any) => { toast.error('Error', e?.message ?? 'Failed'); setProcessing(false); },
        onCancel: () => setProcessing(false),
      },
    );
  };

  const handleEdit = async (id: string) => {
    if (!editDate || !isRemarkValid(editReason)) return;
    setProcessing(true);
    const body = editBody();
    reauth.execute('EDIT_PM_SCHEDULE', async (password?: string) => {
      if (password) await apiClient.putWithReauth(`/api/pm-schedules/entries/${id}/edit`, body, password);
      else await apiClient.put(`/api/pm-schedules/entries/${id}/edit`, body);
    }, {
      onSuccess: () => {
        // 2026-12-07 (#58): DIRECT, or a Super Admin's own change, is live at once; under REAPPROVE the visit
        // itself goes back for review / approval and is not in force until approved again.
        if (isSuperAdmin || approvedEditMode === 'DIRECT') toast.success('Edit applied', 'The new date is in force now.');
        else toast.success('Edit Submitted', `The visit was ${submission.phrase}. It is not in force until it is approved again.`);
        setEditingId(null); refreshAll(); setProcessing(false);
      },
      onError: (e: any) => { toast.error('Error', e?.message ?? 'Failed'); setProcessing(false); },
      onCancel: () => setProcessing(false),
    });
  };

  // Reviewer modifies a PENDING_REVIEW entry in place (stays in review).
  const handleReviewEdit = async (id: string) => {
    if (!editDate || !isRemarkValid(editReason)) return;
    setProcessing(true);
    const body = editBody();
    reauth.execute('REVIEW_PM_SCHEDULE', async (password?: string) => {
      if (password) await apiClient.putWithReauth(`/api/pm-schedules/entries/${id}/review-edit`, body, password);
      else await apiClient.put(`/api/pm-schedules/entries/${id}/review-edit`, body);
    }, {
      onSuccess: () => { toast.success('Modified', 'Schedule updated (still awaiting review approval)'); setEditingId(null); refreshAll(); setProcessing(false); },
      onError: (e: any) => { toast.error('Error', e?.message ?? 'Failed'); setProcessing(false); },
      onCancel: () => setProcessing(false),
    });
  };

  const toggleSelect = (id: string) => {
    setSelected(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  };
  // Bulk selection (2026-10-08). A row is selectable when the viewer can take
  // ITS next step: Review for PENDING_REVIEW (reviewer), Approve/Reject for
  // PENDING_APPROVAL (approver). The legacy PENDING status follows the same
  // split as the per-row buttons. Entries the viewer uploaded — or, at approval,
  // reviewed — are not selectable: the server's separation check
  // (SELF_APPROVAL_FORBIDDEN) refuses the WHOLE batch if one is included.
  const me = user?.username ?? null;
  // The SAME predicates gate the per-row Review / Approve / Reject / Modify
  // buttons (2026-10-21, D-OPS-2): the buttons used to check only role +
  // status, so an uploader was offered a Review the server refuses after the
  // password. `awaits*` = the entry is at the viewer's step at all.
  const awaitsReview = (e: ScheduleEntry) =>
    canReview && (e.approvalStatus === 'PENDING_REVIEW' || (workflowOn && e.approvalStatus === 'PENDING'));
  const awaitsApproval = (e: ScheduleEntry) =>
    isApprover && (e.approvalStatus === 'PENDING_APPROVAL' || (!workflowOn && e.approvalStatus === 'PENDING'));
  const isReviewable = (e: ScheduleEntry) => awaitsReview(e) && e.submittedByName !== me;
  const isApprovable = (e: ScheduleEntry) =>
    awaitsApproval(e) && e.submittedByName !== me && e.reviewedByName !== me;
  const isSelectable = (e: ScheduleEntry) => isReviewable(e) || isApprovable(e);
  const selectableEntries = entries.filter(isSelectable);
  const allPendingSelected = selectableEntries.length > 0 && selectableEntries.every(e => selected.has(e.id));
  const toggleSelectAll = () => {
    if (allPendingSelected) setSelected(new Set());
    else setSelected(new Set(selectableEntries.map(e => e.id)));
  };
  // The ticked rows, split by the step they are waiting on.
  const selectedForReview = entries.filter(e => selected.has(e.id) && isReviewable(e)).map(e => e.id);
  const selectedForApproval = entries.filter(e => selected.has(e.id) && isApprovable(e)).map(e => e.id);
  const showSelectColumn = canReview || isApprover;

  // (instancesData fetched earlier — used by both the AHU-dropdown create
  // dialog and the filter-name lookup below.)

  // Paginate entries first, then group by AHU
  const totalEntries = entries.length;
  const paginatedEntries = useMemo(() => {
    const start = (page - 1) * perPage;
    return entries.slice(start, start + perPage);
  }, [entries, page, perPage]);

  // PM disabled check — must run AFTER all hooks above to avoid React error #300
  // ("rendered fewer hooks than expected") when the config arrives async and
  // the page short-circuits on the second render.
  if (pmConfig && !(pmConfig as any).enabled) {
    return (
      <div className="p-6">
        <div className="bg-white border border-slate-200 rounded-2xl p-16 text-center shadow-sm">
          <h2 className="text-xl font-semibold text-slate-700 mb-2">PM Module Disabled</h2>
          <p className="text-slate-500">Enable Preventive Maintenance scheduling in Configuration settings.</p>
        </div>
      </div>
    );
  }

  // Group paginated entries by AHU for display
  const groupedEntries: Array<{ ahuName: string; ahuId: string; entries: ScheduleEntry[]; filterNames: string[] }> = [];
  const ahuMap = new Map<string, ScheduleEntry[]>();
  for (const e of paginatedEntries) {
    if (!ahuMap.has(e.ahuId)) ahuMap.set(e.ahuId, []);
    ahuMap.get(e.ahuId)!.push(e);
  }
  for (const [ahuId, ahuEntries] of ahuMap) {
    const filterNames = instances
      .filter((inst: any) => inst.parentId === ahuId)
      .map((inst: any) => inst.name);
    groupedEntries.push({ ahuId, ahuName: ahuEntries[0].ahuName, entries: ahuEntries, filterNames });
  }

  // Summary stats + tab counts: the whole range, whichever tab is selected (D03-04).
  const statusCount = (s: string) => rangeEntries.filter(e => e.approvalStatus === s).length;
  const rangeTotal = rangeEntries.length;
  const approvedCount = statusCount('APPROVED');
  const pendingInView = statusCount('PENDING') + statusCount('PENDING_REVIEW') + statusCount('PENDING_APPROVAL');
  const rejectedInView = statusCount('REJECTED');
  const colCount = (showSelectColumn ? 1 : 0) + 10;

  return (
    <div className="p-6 space-y-6">
      {/* ─── Header ─── */}
      <PageHeader
        title="PM Schedules"
        subtitle="Preventive maintenance cleaning schedules"
        icon={<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />}
        actions={<>
          {canDownload && (
            <button onClick={handleDownloadTemplate} className="inline-flex items-center gap-2 px-4 py-2.5 bg-white border border-slate-200 text-slate-600 rounded-xl text-sm font-medium hover:bg-slate-50 hover:border-slate-300 transition-all">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
              Template
            </button>
          )}
          <ExportMenu surface="pm" onExportPdf={exportPdf} onExportExcel={exportExcel} busy={exporting}
            className="inline-flex items-center gap-2 px-4 py-2.5 bg-white border border-slate-200 text-slate-600 rounded-xl text-sm font-medium hover:bg-slate-50 hover:border-slate-300 transition-all disabled:opacity-50" />
          <SendForReviewButton buildSnapshot={buildPmSnapshot}
            className="inline-flex items-center gap-2 px-4 py-2.5 bg-white border border-slate-200 text-slate-600 rounded-xl text-sm font-medium hover:bg-slate-50 hover:border-slate-300 transition-all" />
          {canCreateSchedule && (
            <button onClick={() => setCreateDialog(true)}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 transition-colors">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" /></svg>
              New Schedule
            </button>
          )}
          {canUpload && (
            <button onClick={() => { setUploadOpen(true); setResult(null); setUploadError(''); setUploadReason(''); }} className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold text-white bg-brand-600 hover:bg-brand-700 shadow-xs transition-colors">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 16a4 4 0 01-.88-7.9A5.001 5.001 0 0115.9 6a5 5 0 01.1 10H7zM9 15l3-3m0 0l3 3m-3-3v6" /></svg>
              Upload Schedule
            </button>
          )}
        </>}
      />

      {/* ─── Summary Cards ─── */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3">
          <p className="text-xs font-semibold text-slate-500">Total</p>
          <p className="text-2xl font-bold text-slate-800 mt-0.5">{rangeTotal}</p>
        </div>
        <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3">
          <p className="text-xs font-semibold text-emerald-500">Approved</p>
          <p className="text-2xl font-bold text-emerald-700 mt-0.5">{approvedCount}</p>
        </div>
        <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3">
          <p className="text-xs font-semibold text-amber-500">Pending</p>
          <p className="text-2xl font-bold text-amber-700 mt-0.5">{pendingInView}</p>
        </div>
        <div className="bg-red-50 border border-red-200 rounded-xl px-4 py-3">
          <p className="text-xs font-semibold text-red-400">Rejected</p>
          <p className="text-2xl font-bold text-red-600 mt-0.5">{rejectedInView}</p>
        </div>
      </div>

      {/* ─── Filters Bar ─── */}
      <div className="bg-white border border-slate-200 rounded-xl px-5 py-3.5 flex items-center gap-5 flex-wrap">
        {/* Date range. Each end keeps its own reset (selection + page) — the
            control never fires the sibling's handler, so this stays correct. */}
        <DateRangeFilter
          from={dateFrom}
          to={dateTo}
          onFromChange={v => { setDateFrom(v); setSelected(new Set()); setPage(1); }}
          onToChange={v => { setDateTo(v); setSelected(new Set()); setPage(1); }}
          fromAriaLabel="PM schedule from date"
          toAriaLabel="PM schedule to date"
          clearable={false}
        />
        {/* Separator */}
        <div className="h-6 w-px bg-slate-200" />
        {/* Status tabs */}
        <div className="flex items-center gap-1.5">
          {['ALL', 'PENDING_REVIEW', 'PENDING_APPROVAL', 'PENDING', 'APPROVED', 'REJECTED'].map(s => {
            const count = s === 'ALL' ? rangeTotal : statusCount(s);
            // Hide the legacy "Pending" tab and empty review/approval tabs to
            // reduce clutter (kept visible when it's the active filter).
            if (s !== 'ALL' && s !== 'APPROVED' && s !== 'REJECTED' && count === 0 && statusFilter !== s) return null;
            return (
              <button key={s} onClick={() => { setStatusFilter(s); setSelected(new Set()); setPage(1); }}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all ${statusFilter === s
                  ? 'text-white shadow-sm'
                  : 'bg-slate-50 text-slate-500 hover:bg-slate-100 border border-slate-200'}`}
                style={statusFilter === s ? { backgroundColor: 'var(--theme-primary)', color: '#fff' } : undefined}>
                {s === 'ALL' ? 'All' : STATUS_CFG[s]?.label ?? s}
                {count > 0 && <span className={`ml-1.5 text-[11px] ${statusFilter === s ? 'opacity-70' : 'text-slate-400'}`}>({count})</span>}
              </button>
            );
          })}
        </div>
      </div>

      {/* ─── Bulk Actions — reviewer and/or approver (2026-10-08) ─── */}
      {showSelectColumn && selected.size > 0 && (
        <div className="flex items-center gap-3 px-5 py-3 rounded-xl border" style={{ backgroundColor: 'var(--theme-primary-light)', borderColor: 'var(--theme-primary)' }}>
          <div className="w-8 h-8 rounded-full flex items-center justify-center" style={{ backgroundColor: 'var(--theme-primary-light)' }}>
            <span className="text-sm font-bold" style={{ color: 'var(--theme-primary-dark)' }}>{selected.size}</span>
          </div>
          <span className="text-sm font-medium" style={{ color: 'var(--theme-primary-dark)' }}>entries selected</span>
          <div className="ml-auto flex items-center gap-2 flex-wrap justify-end">
            {selectedForReview.length > 0 && (
              <>
                <button onClick={() => setDecideFor({ ids: selectedForReview, step: 'review' })} disabled={processing}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-amber-600 text-white text-xs font-semibold rounded-lg hover:bg-amber-700 disabled:opacity-50 shadow-sm transition-all">
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" /></svg>
                  Review selected ({selectedForReview.length})
                </button>
                <button onClick={() => handleReject(selectedForReview, 'review')} disabled={processing}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-white text-red-700 border border-red-300 text-xs font-semibold rounded-lg hover:bg-red-50 disabled:opacity-50 transition-all">
                  Reject at review ({selectedForReview.length})
                </button>
              </>
            )}
            {selectedForApproval.length > 0 && (
              <>
                <button onClick={() => setDecideFor({ ids: selectedForApproval, step: 'approve' })} disabled={processing}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-emerald-600 text-white text-xs font-semibold rounded-lg hover:bg-emerald-700 disabled:opacity-50 shadow-sm transition-all">
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" /></svg>
                  Approve selected ({selectedForApproval.length})
                </button>
                <button onClick={() => handleReject(selectedForApproval, 'approval')} disabled={processing}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-red-600 text-white text-xs font-semibold rounded-lg hover:bg-red-700 disabled:opacity-50 shadow-sm transition-all">
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                  Reject ({selectedForApproval.length})
                </button>
              </>
            )}
            <button onClick={() => setSelected(new Set())} className="px-3 py-2 text-xs font-medium text-slate-500 hover:text-slate-700 rounded-lg hover:bg-white/50 transition-all">Clear</button>
          </div>
        </div>
      )}

      {wfError && !wfConfig && (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-[13px] text-red-700">
          <span>Could not load the PM approval workflow settings, so Review and Approve are hidden until they load.</span>
          <button onClick={() => reloadWf()} className="shrink-0 px-3 py-1 rounded-lg text-[12px] font-semibold text-white bg-brand-600 hover:bg-brand-700">Retry</button>
        </div>
      )}

      {/* ─── Table ─── */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs">
        {/* M79: a failed load used to read "No schedule entries found". */}
        {entriesError && !entriesData ? (
          <div role="alert" className="flex flex-col items-center justify-center py-16 gap-2 text-center px-6">
            <span className="text-[14px] font-semibold text-red-700">Could not load PM schedule entries</span>
            <span className="text-[13px] text-slate-500 max-w-md">{(entriesError as any)?.message || 'The server did not answer.'}</span>
            <button onClick={() => reloadEntries()} className="mt-2 px-4 py-2 rounded-lg text-[13px] font-semibold text-white bg-brand-600 hover:bg-brand-700">Retry</button>
          </div>
        ) : isLoading ? (
          <div className="flex flex-col items-center justify-center py-20 gap-3">
            <div className="w-8 h-8 border-2 border-t-transparent rounded-full animate-spin" style={{ borderColor: 'var(--theme-primary)', borderTopColor: 'transparent' }} />
            <p className="text-sm text-slate-400">Loading schedules...</p>
          </div>
        ) : entries.length === 0 ? (
          <div className="py-20 text-center">
            <svg className="w-12 h-12 text-slate-300 mx-auto mb-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
            </svg>
            <p className="text-slate-500 font-medium">No schedule entries found</p>
            <p className="text-xs text-slate-400 mt-1">Upload a CSV to create schedule entries for this period</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50">
                <tr>
                  {showSelectColumn && (
                    <th className="w-10 h-10 px-3">
                      <input type="checkbox" checked={allPendingSelected} onChange={toggleSelectAll} disabled={selectableEntries.length === 0}
                        title="Select every entry waiting on your step" aria-label="Select every entry waiting on your step"
                        className="w-3.5 h-3.5 rounded border-slate-300 cursor-pointer" style={{ accentColor: 'var(--theme-primary)' }} />
                    </th>
                  )}
                  <th className="w-14 h-10 text-center px-2 text-xs font-semibold text-slate-600 whitespace-nowrap">S.No</th>
                  <th className="text-left h-10 px-4 text-xs font-semibold text-slate-600 whitespace-nowrap">AHU</th>
                  <th className="text-left h-10 px-4 text-xs font-semibold text-slate-600 whitespace-nowrap">Scheduled Date</th>
                  <th className="text-left h-10 px-4 text-xs font-semibold text-slate-600 whitespace-nowrap">Tolerance</th>
                  <th className="text-left h-10 px-4 text-xs font-semibold text-slate-600 whitespace-nowrap">Window</th>
                  <th className="text-left h-10 px-4 text-xs font-semibold text-slate-600 whitespace-nowrap">Status</th>
                  {/* Who reviewed the visit, and when (2026-12-03, D6): only the export showed it. */}
                  <th className="text-left h-10 px-4 text-xs font-semibold text-slate-600 whitespace-nowrap">Reviewed By</th>
                  <th className="text-left h-10 px-4 text-xs font-semibold text-slate-600 whitespace-nowrap">Approved By</th>
                  {/* Separate columns (2026-12-01): the review remarks were never shown. */}
                  <th className="text-left h-10 px-4 text-xs font-semibold text-slate-600 whitespace-nowrap">Review remarks</th>
                  <th className="text-left h-10 px-4 text-xs font-semibold text-slate-600 whitespace-nowrap">Approval remarks</th>
                  <th className="text-right h-10 px-4 text-xs font-semibold text-slate-600 whitespace-nowrap">Actions</th>
                </tr>
              </thead>
              <tbody>
                {groupedEntries.map(group => {
                  const isExpanded = expandedAhus.has(group.ahuId);
                  return (
                  <React.Fragment key={group.ahuId}>
                    {group.entries.map((entry, entryIdx) => {
                      const sc = STATUS_CFG[entry.approvalStatus] ?? STATUS_CFG.PENDING;
                      const isEditing = editingId === entry.id;
                      const hasPendingEdit = !!entry.pendingPlannedDate;
                      const globalIdx = paginatedEntries.indexOf(entry);
                      const serialNo = (page - 1) * perPage + globalIdx + 1;

                      return (
                        <tr key={entry.id} className={`transition-colors hover:bg-slate-50 ${entry.approvalStatus === 'PENDING' ? 'bg-amber-50/15' : entry.approvalStatus === 'REJECTED' ? 'bg-red-50/15' : ''}`}>
                          {showSelectColumn && (
                            <td className="w-10 px-3 py-2.5">
                              {isSelectable(entry) && (
                                <input type="checkbox" checked={selected.has(entry.id)} onChange={() => toggleSelect(entry.id)}
                                  aria-label={`Select ${group.ahuName} ${formatDay(entry.plannedDate)}`}
                                  className="w-3.5 h-3.5 rounded border-slate-300 cursor-pointer" style={{ accentColor: 'var(--theme-primary)' }} />
                              )}
                            </td>
                          )}
                          <td className="w-14 text-center px-2 py-2.5 text-sm text-slate-400 font-medium">{serialNo}</td>
                          <td className="px-4 py-2.5">
                            <div className="flex items-center gap-2">
                              {/* M80 / OQ-11 (operator decision: link it): the AHU's
                                  own schedule page - year view, per-visit Start PM. */}
                              <Link to={`/pm-schedules/${group.ahuId}`}
                                className="text-sm font-semibold text-slate-800 whitespace-nowrap hover:text-brand-700 hover:underline underline-offset-2">
                                {group.ahuName}
                              </Link>
                              {ahuFiltersEnabled && group.filterNames.length > 0 && (
                                <button onClick={e => { e.stopPropagation(); toggleAhuExpand(group.ahuId); }}
                                  className="text-[11px] px-1.5 py-0.5 rounded border transition-colors font-medium whitespace-nowrap" style={{ color: 'var(--theme-primary)', backgroundColor: 'var(--theme-primary-light)', borderColor: 'var(--theme-primary)' }}>
                                  {group.filterNames.length} filters {isExpanded ? '▾' : '▸'}
                                </button>
                              )}
                              {/* Audit 2026-05-09 fix: surface DELETE schedule button on the
                                  FIRST entry of each AHU group so operators can retire
                                  schedules without DB intervention. */}
                              {canDeleteSchedule && entryIdx === 0 && entry.scheduleId && (
                                <button
                                  onClick={e => {
                                    e.stopPropagation();
                                    setDeleteScheduleConfirm({ scheduleId: entry.scheduleId, ahuName: group.ahuName });
                                    setDeleteReason('');
                                  }}
                                  aria-label={`Delete schedule for ${group.ahuName}`}
                                  title="Delete this AHU's schedule"
                                  className="ml-auto text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors w-6 h-6 rounded flex items-center justify-center"
                                >
                                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6M1 7h22M9 7V4a2 2 0 012-2h2a2 2 0 012 2v3" />
                                  </svg>
                                </button>
                              )}
                            </div>
                            {/* Inline filter list when expanded — only show on first entry of the group */}
                            {ahuFiltersEnabled && isExpanded && entryIdx === 0 && group.filterNames.length > 0 && (
                              <div className="mt-2 flex flex-wrap gap-1.5">
                                {group.filterNames.map((fn, fi) => (
                                  <span key={fi} className="inline-flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-lg border" style={{ color: 'var(--theme-primary-dark)', backgroundColor: 'var(--theme-primary-light)', borderColor: 'var(--theme-primary)' }}>
                                    <span className="w-4.5 h-4.5 text-[11px] font-bold text-white rounded-full flex items-center justify-center leading-none" style={{ width: 18, height: 18, backgroundColor: 'var(--theme-primary)' }}>{fi + 1}</span>
                                    {fn}
                                  </span>
                                ))}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-2.5">
                            {isEditing ? (
                              // The configured date format, not the device's (2026-12-01); value stays yyyy-mm-dd.
                              <DateInput value={editDate} onChange={setEditDate}
                                aria-label={`Planned date for ${group.ahuName}`}
                                className="h-8" containerClassName="w-44" />
                            ) : (
                              <div>
                                <span className="text-sm font-medium text-slate-700 tabular-nums">{formatDay(entry.plannedDate)}</span>
                                {hasPendingEdit && (
                                  <div className="text-[11px] text-amber-600 font-medium mt-0.5 flex items-center gap-1">
                                    <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                                    Pending: {formatDay(entry.pendingPlannedDate!)}
                                  </div>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-2.5">
                            {isEditing ? (
                              <Input type="number" value={editTolerance} onChange={e => setEditTolerance(e.target.value)}
                                aria-label={`Tolerance days for ${group.ahuName}`}
                                placeholder={String(entry.toleranceDays)} min={0} max={365}
                                className="h-8 w-20" />
                            ) : (
                              <span className="text-sm text-slate-500 font-medium">{entry.toleranceDays} days</span>
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-sm text-slate-400 tabular-nums whitespace-nowrap">
                            {formatDay(entry.windowStart)} — {formatDay(entry.windowEnd)}
                          </td>
                          <td className="px-4 py-2.5">
                            <span className={`inline-flex items-center gap-1.5 whitespace-nowrap text-[11px] px-2.5 py-1 rounded-full border font-semibold ${sc.bg} ${sc.text} ${sc.border}`}>
                              <span className={`w-1.5 h-1.5 rounded-full ${sc.dot}`} />
                              {sc.label}
                            </span>
                            {entry.editedAfterApproval && entry.approvalStatus !== 'APPROVED' && <EditedAfterApprovalNote by={entry.submittedByName} className="mt-1" />}
                            {/* OQ-10: the rejection reason used to appear only in the
                                PDF export. Whoever must fix and re-submit needs it here. */}
                            {entry.approvalStatus === 'REJECTED' && <RejectionDetails entry={entry} formatDateTime={formatDateTime} />}
                            {/* A visit written off at a cleaning start: why, and by whom. */}
                            {entry.skippedAt && (
                              <div className="mt-1.5 max-w-[18rem] text-[11px] leading-snug text-amber-700 break-words">
                                <span className="font-semibold">Not performed:</span> {entry.skipReason?.trim() || 'no reason recorded'}
                                {entry.skippedByName ? ` (${entry.skippedByName}${entry.skippedAt ? `, ${formatDateTime(entry.skippedAt)}` : ''})` : ''}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-2.5" data-testid="pm-reviewed-by">
                            {entry.reviewedByName ? (
                              <div className="leading-tight">
                                <div className="text-xs font-medium text-slate-700">{entry.reviewedByName}</div>
                                {entry.reviewedAt && <div className="text-[11px] text-slate-400">{formatDateTime(entry.reviewedAt)}</div>}
                              </div>
                            ) : (
                              <span className="text-xs text-slate-300">--</span>
                            )}
                          </td>
                          <td className="px-4 py-2.5" data-testid="pm-approved-by">
                            {entry.approvedByName ? (
                              <div className="flex items-start gap-1.5">
                                <div className="w-5 h-5 rounded-full bg-emerald-100 flex items-center justify-center shrink-0">
                                  <svg className="w-3 h-3 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" /></svg>
                                </div>
                                <div className="leading-tight">
                                  <div className="text-xs font-medium text-emerald-700">{entry.approvedByName}</div>
                                  {entry.approvedAt && <div className="text-[11px] text-slate-400">{formatDateTime(entry.approvedAt)}</div>}
                                </div>
                              </div>
                            ) : entry.submittedByName ? (
                              // Not approved yet: who submitted it, labelled as such (2026-12-07; a bare "by X" under
                              // Approved By read as an approval).
                              <span className="text-xs text-slate-400">Submitted by {entry.submittedByName}</span>
                            ) : (
                              <span className="text-xs text-slate-300">--</span>
                            )}
                          </td>
                          {(() => {
                            const r = pmRemarkCells(entry);
                            return (
                              <>
                                <td className="px-4 py-2.5 text-xs text-slate-600 max-w-[16rem] break-words" data-testid="pm-review-remarks">
                                  {r.review || <span className="text-slate-300">--</span>}
                                </td>
                                {/* A rejection's reason is under the Status chip (RejectionDetails), never shown as an approval. */}
                                <td className="px-4 py-2.5 text-xs text-slate-600 max-w-[16rem] break-words" data-testid="pm-approval-remarks">
                                  {r.approval || <span className="text-slate-300">--</span>}
                                </td>
                              </>
                            );
                          })()}
                          <td className="px-4 py-2.5">
                            <div className="flex items-center justify-end gap-1.5">
                              {isEditing ? (
                                <div className="flex flex-col items-stretch gap-1.5 min-w-[15rem]">
                                  {/* A resubmit / edit / reviewer change says why (2026-12-01). */}
                                  <RemarksField value={editReason} onChange={setEditReason} label="Reason" singleLine
                                    placeholder="Why the date changes (required)" className="text-left" testId="pm-edit-reason" />
                                  <div className="flex items-center justify-end gap-1.5">
                                    <button onClick={() => entry.approvalStatus === 'REJECTED' ? handleResubmit(entry.id) : entry.approvalStatus === 'PENDING_REVIEW' ? handleReviewEdit(entry.id) : handleEdit(entry.id)}
                                      disabled={processing || !editDate || !isRemarkValid(editReason)}
                                      className="px-3.5 py-1.5 text-white text-[11px] font-semibold rounded-lg disabled:opacity-50 transition-colors shadow-sm"
                                      style={{ backgroundColor: 'var(--theme-primary)' }}>
                                      Save
                                    </button>
                                    <button onClick={() => setEditingId(null)} className="px-3.5 py-1.5 bg-slate-100 text-slate-600 text-[11px] font-semibold rounded-lg hover:bg-slate-200 transition-colors">
                                      Cancel
                                    </button>
                                  </div>
                                </div>
                              ) : (
                                <>
                                  {awaitsReview(entry) && !isReviewable(entry) && (
                                    <span className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1 text-right">
                                      Submitted by you — another reviewer must review it
                                    </span>
                                  )}
                                  {isReviewable(entry) && (
                                    <>
                                      <button onClick={() => setDecideFor({ ids: [entry.id], step: 'review' })} disabled={processing}
                                        className="whitespace-nowrap px-3 py-1.5 bg-sky-500 text-white text-[11px] font-semibold rounded-lg hover:bg-sky-600 disabled:opacity-50 transition-colors shadow-sm">
                                        Review ✓
                                      </button>
                                      <button onClick={() => handleReject([entry.id], 'review')} disabled={processing}
                                        className="whitespace-nowrap px-3 py-1.5 bg-red-500 text-white text-[11px] font-semibold rounded-lg hover:bg-red-600 disabled:opacity-50 transition-colors shadow-sm">
                                        Reject
                                      </button>
                                      {/* An edit of an approved visit is reviewed as its PROPOSAL (pending*); the server modifies that, not the approved date. */}
                                      <button onClick={() => openEdit(entry.id, entry.pendingPlannedDate ?? entry.plannedDate, entry.pendingToleranceDays ?? entry.toleranceDays)}
                                        className="whitespace-nowrap px-3 py-1.5 bg-white border border-slate-200 text-slate-600 text-[11px] font-semibold rounded-lg hover:bg-slate-50 hover:border-slate-300 transition-all">
                                        Modify
                                      </button>
                                    </>
                                  )}
                                  {awaitsApproval(entry) && !isApprovable(entry) && (
                                    <span className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1 text-right">
                                      You submitted or reviewed this — another approver must approve it
                                    </span>
                                  )}
                                  {isApprovable(entry) && (
                                    <>
                                      <button onClick={() => setDecideFor({ ids: [entry.id], step: 'approve' })} disabled={processing}
                                        className="whitespace-nowrap px-3 py-1.5 bg-emerald-500 text-white text-[11px] font-semibold rounded-lg hover:bg-emerald-600 disabled:opacity-50 transition-colors shadow-sm">
                                        Approve
                                      </button>
                                      <button onClick={() => handleReject([entry.id], 'approval')} disabled={processing}
                                        className="whitespace-nowrap px-3 py-1.5 bg-red-500 text-white text-[11px] font-semibold rounded-lg hover:bg-red-600 disabled:opacity-50 transition-colors shadow-sm">
                                        Reject
                                      </button>
                                    </>
                                  )}
                                  {canEditEntry && canEditApprovedRecord(approvedEditMode) && entry.approvalStatus === 'APPROVED' && !hasPendingEdit && (
                                    <button onClick={() => startApprovedEdit(entry.id, entry.plannedDate, entry.toleranceDays)}
                                      className="whitespace-nowrap px-3 py-1.5 bg-white border border-slate-200 text-slate-600 text-[11px] font-semibold rounded-lg hover:bg-slate-50 hover:border-slate-300 transition-all">
                                      Edit
                                    </button>
                                  )}
                                  {canResubmit && entry.approvalStatus === 'REJECTED' && (
                                    <button onClick={() => openEdit(entry.id, entry.plannedDate, entry.toleranceDays)}
                                      className="whitespace-nowrap px-3 py-1.5 bg-amber-50 border border-amber-200 text-amber-700 text-[11px] font-semibold rounded-lg hover:bg-amber-100 transition-all">
                                      Resubmit
                                    </button>
                                  )}
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {/* ─── Pagination Footer ─── */}
        {totalEntries > 0 && (
          <Pagination
            page={page}
            pageSize={perPage}
            totalItems={totalEntries}
            onPageChange={setPage}
            onPageSizeChange={setPerPage}
            pageSizeOptions={paginationOptions}
            className="border-t border-slate-100"
          />
        )}
      </div>

      {/* ─── Review / approve: remarks first (D03-13) ─── */}
      {decideFor && (
        <DecisionRemarksDialog
          title={`${decideFor.step === 'review' ? 'Review' : 'Approve'} ${decideFor.ids.length === 1 ? 'Entry' : `${decideFor.ids.length} Entries`}`}
          confirmLabel={decideFor.step === 'review' ? 'Send for approval' : 'Approve'}
          busy={processing}
          onCancel={() => setDecideFor(null)}
          onConfirm={(remarks) => (decideFor.step === 'review' ? handleReviewApprove : handleApprove)(decideFor.ids, remarks)} />
      )}

      {/* ─── Reject Dialog ─── */}
      {rejectDialog && (
        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-md shadow-2xl overflow-hidden">
            <div className="h-1.5 bg-gradient-to-r from-red-500 to-rose-500" />
            <div className="p-6">
              <h3 className="text-lg font-bold text-slate-800 mb-1">Reject {rejectDialog.length} Entry(s)</h3>
              <p className="text-xs text-slate-400 mb-4">Provide a reason for rejection. The uploader will see this.</p>
              <RemarksField value={rejectRemarks} onChange={setRejectRemarks} label="Remarks" rows={3} autoFocus danger
                placeholder="Why are these entries being rejected? (required)" testId="pm-reject-remarks" className="" />
              <div className="flex gap-3 mt-4">
                <button onClick={() => setRejectDialog(null)} className="flex-1 py-2.5 bg-slate-100 text-slate-600 rounded-xl text-sm font-medium">Cancel</button>
                <button onClick={submitReject} disabled={processing || !isRemarkValid(rejectRemarks)}
                  className="flex-1 py-2.5 bg-red-600 text-white rounded-xl text-sm font-semibold disabled:opacity-50">
                  {processing ? 'Rejecting...' : 'Reject'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ─── Upload Dialog ─── */}
      {uploadOpen && (
        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-2xl shadow-2xl overflow-hidden">
            <div className="h-1.5" style={{ background: 'linear-gradient(to right, var(--theme-gradient-from), var(--theme-gradient-to))' }} />
            <div className="p-6">
              <div className="flex items-center justify-between mb-5">
                <div>
                  <h3 className="text-lg font-bold text-slate-800">Upload PM Schedule</h3>
                  <p className="text-xs text-slate-400 mt-0.5">CSV or XLSX • max 5 MB • {pmUploadHint(wfConfig, isSuperAdmin, roleLabels)}</p>
                </div>
                <button onClick={() => { setUploadOpen(false); setResult(null); setUploadError(''); }}
                  className="w-9 h-9 rounded-xl bg-slate-100 text-slate-500 hover:bg-slate-200 flex items-center justify-center" aria-label="Close">
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                </button>
              </div>
              {!result && (
                <>
                  {/* The upload says why (2026-12-01). Asked FIRST: choosing a file uploads it at once. */}
                  <RemarksField value={uploadReason} onChange={setUploadReason} label="Reason for this upload" disabled={uploading}
                    placeholder="e.g. Annual PM plan 2027 (required, recorded in the audit trail)" testId="pm-upload-reason" className="mb-3" />
                  {/* A real button (2026-10-22): the zone was a clickable div and the
                      input is display:none, so the keyboard had no way to the file
                      chooser. Enter / Space and the global :focus-visible ring come
                      with the element. Not `disabled` while uploading: a disabled
                      control would stop the drop handlers too, and the browser would
                      then open a dropped file in place of the app. */}
                  <button type="button"
                    onDragOver={e => { e.preventDefault(); setDragActive(true); }} onDragLeave={() => setDragActive(false)} onDrop={onDrop}
                    onClick={() => { if (!uploading && uploadReasonOk) fileInputRef.current?.click(); }}
                    aria-disabled={uploading || !uploadReasonOk || undefined}
                    className={`block w-full border-2 border-dashed rounded-2xl p-10 text-center cursor-pointer transition-all ${dragActive ? 'border-slate-300 bg-slate-50' : 'border-slate-300 bg-slate-50'}`}
                    style={dragActive ? { borderColor: 'var(--theme-primary)', backgroundColor: 'var(--theme-primary-light)' } : undefined}>
                    {uploading ? (
                      <><span className="block w-6 h-6 border-2 border-t-transparent rounded-full animate-spin mx-auto mb-2" style={{ borderColor: 'var(--theme-primary)', borderTopColor: 'transparent' }} /><span className="block text-sm font-semibold text-slate-700">Uploading...</span></>
                    ) : (
                      <><span className="block text-sm font-semibold text-slate-700">{!uploadReasonOk ? 'Give a reason first' : dragActive ? 'Drop the file here' : 'Drag and drop or click to choose'}</span><span className="block text-xs text-slate-400 mt-1">Accepts .csv, .xlsx</span></>
                    )}
                  </button>
                  <input ref={fileInputRef} type="file" accept=".csv,.xlsx" aria-label="Schedule file (.csv or .xlsx)" className="hidden" disabled={!uploadReasonOk} onChange={e => { const f = e.target.files?.[0]; if (f && uploadReasonOk) handleFile(f); }} />
                </>
              )}
              {uploadError && <div className="mt-4 bg-rose-50 border border-rose-200 text-rose-700 rounded-xl p-3 text-sm">{uploadError}</div>}
              {result && (
                <div className="space-y-4">
                  <UploadValidationResult
                    importedCount={result.imported}
                    importedLabel={pmImportedLabel(wfConfig, isSuperAdmin, roleLabels)}
                    errors={result.details.skipped.map(s => ({ row: s.row, reason: s.reason }))}
                  />
                  <div className="flex gap-3 pt-2">
                    <button onClick={() => { setResult(null); setUploadError(''); setUploadReason(''); /* each file states its own reason */ }} className="flex-1 py-2.5 bg-white border border-slate-200 text-slate-700 rounded-xl text-sm font-semibold hover:bg-slate-50">Upload Another</button>
                    <button onClick={() => { setUploadOpen(false); setResult(null); setUploadError(''); }} className="flex-1 py-2.5 rounded-xl text-sm font-semibold text-white bg-brand-600 hover:bg-brand-700 shadow-xs">Done</button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ─── Past-Date Warning ─── */}
      {pastDateWarning && (
        <div className="fixed inset-0 bg-slate-900/50 z-[60] flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-md shadow-2xl overflow-hidden">
            <div className="h-1.5 bg-gradient-to-r from-amber-500 to-orange-500" />
            <div className="p-6">
              <h3 className="text-lg font-bold text-slate-800 mb-1">Past Dates Detected</h3>
              <p className="text-xs text-slate-400 mb-4">These AHUs have dates before today and will appear as overdue.</p>
              <div className="space-y-1.5 max-h-60 overflow-y-auto mb-4">
                {pastDateWarning.map((e, i) => (
                  <div key={i} className="flex items-center justify-between px-3 py-2 bg-amber-50 border border-amber-100 rounded-xl text-sm">
                    <span className="font-semibold text-slate-700">{e.ahuName}</span>
                    <span className="text-amber-700 font-medium tabular-nums">{e.scheduledDate}</span>
                  </div>
                ))}
              </div>
              <div className="flex gap-3">
                <button onClick={() => { setPastDateWarning(null); setPendingFile(null); }} className="flex-1 py-2.5 bg-slate-100 text-slate-600 rounded-xl text-sm font-medium">Cancel</button>
                <button onClick={() => { const f = pendingFile; setPastDateWarning(null); setPendingFile(null); if (f) uploadFile(f); }}
                  className="flex-1 py-2.5 bg-gradient-to-r from-amber-500 to-orange-500 text-white rounded-xl text-sm font-semibold shadow-lg">Proceed Anyway</button>
              </div>
            </div>
          </div>
        </div>
      )}

      <ApprovedRecordEditConfirm open={!!confirmEdit} what="This PM visit"
        outOfService="Until then it is not in My Tasks and no PM cleaning counts for it"
        onContinue={() => { if (confirmEdit) openEdit(confirmEdit.id, confirmEdit.date, confirmEdit.tolerance); setConfirmEdit(null); }}
        onCancel={() => setConfirmEdit(null)} />
      <ReauthDialog open={reauth.isOpen} password={reauth.password} error={reauth.error} isVerifying={reauth.isVerifying}
        onPasswordChange={reauth.setPassword}
        onConfirm={reauth.confirm}
        onCancel={() => { reauth.cancel(); setDeletingSchedule(false); setUploading(false); setProcessing(false); setCreatingSchedule(false); }}
        actionLabel={reauth.pendingActionLabel ?? 'PM Schedule Action'} />

      {/* Audit 2026-05-09 fix: single-PM-schedule create dialog */}
      {createDialog && (
        <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center z-50 p-4"
             onClick={() => !creatingSchedule && setCreateDialog(false)}>
          <div className="bg-white rounded-2xl w-full max-w-md overflow-hidden shadow-2xl"
               onClick={e => e.stopPropagation()}>
            <div className="h-1.5" style={{ background: 'linear-gradient(to right, var(--theme-gradient-from), var(--theme-gradient-to))' }} />
            <div className="px-6 py-5 space-y-4">
              <h2 className="text-base font-bold text-slate-800">New PM Schedule</h2>
              <p className="text-sm text-slate-500 -mt-2">
                Adds one PM visit for the selected AHU on the chosen date, and creates
                the year's schedule if the AHU has none. Existing visits are not changed
                — edit a visit from its row. The new visit goes through the PM approval
                workflow.
              </p>
              <div>
                <label htmlFor="pm-create-ahu" className="block text-xs font-semibold text-slate-600 mb-1">AHU</label>
                <Select id="pm-create-ahu" value={createForm.ahuId}
                        onChange={e => setCreateForm(f => ({ ...f, ahuId: e.target.value }))}>
                  <option value="">Select an AHU…</option>
                  {ahuInstances.map((a: any) => (
                    <option key={a.id} value={a.id}>{a.name}</option>
                  ))}
                </Select>
                {ahuInstances.length === 0 && (
                  <p className="text-xs text-amber-700 mt-1">No AHU instances found. Create an AHU under a Block first.</p>
                )}
              </div>
              <div>
                <label htmlFor="pm-create-date" className="block text-xs font-semibold text-slate-600 mb-1">Date</label>
                {/* The configured date format, not the device's (2026-12-01); value stays yyyy-mm-dd. */}
                <DateInput id="pm-create-date" containerClassName="w-full"
                       value={createForm.plannedDate}
                       onChange={v => setCreateForm(f => ({ ...f, plannedDate: v }))} />
                <p className="text-xs text-slate-400 mt-1">Select the year, month and day for this PM.</p>
              </div>
              <div>
                <label htmlFor="pm-create-tolerance" className="block text-xs font-semibold text-slate-600 mb-1">Tolerance days</label>
                <Input id="pm-create-tolerance" type="number" min={0} max={365}
                       value={createForm.toleranceDays}
                       onChange={e => setCreateForm(f => ({ ...f, toleranceDays: Number(e.target.value) }))} />
                <p className="text-xs text-slate-400 mt-1">Window: planned date ± tolerance days.</p>
              </div>
              <RemarksField value={createForm.reason} onChange={v => setCreateForm(f => ({ ...f, reason: v }))} label="Reason"
                placeholder="Why is this visit added? (required)" testId="pm-create-reason" className="" />
            </div>
            <div className="px-6 py-4 border-t border-slate-100 flex gap-3">
              <button type="button" onClick={() => setCreateDialog(false)} disabled={creatingSchedule}
                      className="flex-1 py-2.5 bg-slate-100 text-slate-600 rounded-xl text-sm font-medium hover:bg-slate-200 transition-colors disabled:opacity-50">
                Cancel
              </button>
              <button type="button" onClick={submitCreateSchedule}
                      disabled={creatingSchedule || !createForm.ahuId || !createForm.plannedDate || !isRemarkValid(createForm.reason)}
                      className="flex-1 py-2.5 rounded-xl text-sm font-semibold text-white bg-brand-600 hover:bg-brand-700 shadow-xs disabled:opacity-50">
                {creatingSchedule ? 'Adding…' : 'Add visit'}
              </button>
            </div>
          </div>
        </div>
      )}

      {deleteScheduleConfirm && (
        <div className="fixed inset-0 bg-slate-900/40 flex items-center justify-center z-50 p-4"
             onClick={() => !deletingSchedule && setDeleteScheduleConfirm(null)}>
          <div className="bg-white rounded-2xl w-full max-w-md overflow-hidden shadow-2xl"
               onClick={e => e.stopPropagation()}>
            <div className="h-1.5 bg-gradient-to-r from-red-400 to-rose-500" />
            <div className="px-6 py-5 space-y-4">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-red-50 flex items-center justify-center text-red-600 shrink-0">
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                  </svg>
                </div>
                <div>
                  <h2 className="text-base font-bold text-slate-800">Delete PM schedule</h2>
                  <p className="text-sm text-slate-600 mt-1">
                    Delete the PM schedule for "{deleteScheduleConfirm.ahuName}"? The schedule and all its visits will be removed. Refused while any visit has a PM execution record, a cleaning cycle or a deviation pointing to it, or while a PM execution is in progress.
                  </p>
                </div>
              </div>
              <RemarksField value={deleteReason} onChange={setDeleteReason} label="Reason" kind="changeReason" danger disabled={deletingSchedule}
                placeholder="Why is this schedule deleted? (required)" testId="pm-delete-reason" className="" />
            </div>
            <div className="px-6 py-4 border-t border-slate-100 flex gap-3">
              <button type="button" onClick={() => setDeleteScheduleConfirm(null)} disabled={deletingSchedule}
                      className="flex-1 py-2.5 bg-slate-100 text-slate-600 rounded-xl text-sm font-medium hover:bg-slate-200 transition-colors disabled:opacity-50">
                Cancel
              </button>
              <button type="button" onClick={submitDeleteSchedule} disabled={deletingSchedule || !isRemarkValid(deleteReason, 'changeReason')}
                      className="flex-1 py-2.5 bg-gradient-to-r from-red-500 to-rose-500 text-white rounded-xl text-sm font-semibold hover:from-red-400 hover:to-rose-400 shadow-lg disabled:opacity-50">
                {deletingSchedule ? 'Deleting...' : 'Delete schedule'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
