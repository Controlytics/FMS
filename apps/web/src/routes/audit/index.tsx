import { useState, useMemo, useEffect, useRef } from 'react';
import useSWR from 'swr';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/ui/page-header';
import { useAuth } from '@/hooks/use-auth';
import { useCan } from '@/hooks/use-can';
import { useDatetimeFormat } from '@/hooks/use-datetime-format';
import { usePaginationDefaults, useReportPageSize } from '@/hooks/use-pagination-config';
import { useRoleColors } from '@/hooks/use-role-colors';
import { apiClient, api } from '@/lib/api-client';
import { resolveBulkTargets } from '@/lib/resolve-bulk-targets';
import { useReauth } from '@/hooks/use-reauth';
import { useToast } from '@/hooks/use-toast';
import { ReauthDialog } from '@/components/reauth-dialog';
import { getDefaultTemplates } from '@digilog/shared';
import { ReportPageWrapper } from '@/components/report-page-wrapper';
import { ACTION_COLORS, getAuditStatus, getAuditSummary, canRedactRecord, auditExportRow, AUDIT_EXPORT_COLS, auditDateFormatter } from './audit-helpers';
import { AuditFilters } from './components/audit-filters';
import { AuditTable } from './components/audit-table';
import { AuditDetailModal } from './components/audit-detail-modal';
import { Pagination, formatListTotal } from '@/components/ui/pagination';
import { AuditDeleteDialog } from './components/audit-delete-dialog';
import { createReport } from '../../lib/pdf-report';
import { exportToExcel } from '@/lib/excel-export';
import { requireExportReauth, isReauthCancelled, type ExportSignature } from '@/lib/report-export-log';
import { useExportLimit } from '@/hooks/use-export-limit';
import { ExportMenu } from '@/components/ExportMenu';
import { SendForReviewButton } from '@/components/SendForReviewButton';
import { useReportLabels } from '../../hooks/use-report-labels';
import { downloadName } from '@/lib/download-name';
import { ALL_ROWS } from '@/lib/page-size';
import { SuperAdminRecordEditDialog, useIsSuperAdmin, userOptions, type EditFieldSpec } from '@/components/super-admin-record-edit';
import { LoadError, loadFailure } from '@/components/ui/load-error';
import { auditDefaultFromDateTime, AUDIT_DEFAULT_RANGE_DAYS } from './default-range';
import { pinOpenEnd } from '@/lib/paged-export';
import { useDateColumnFormat } from '@/lib/date-column';


export function AuditTrailPage() {
  const { user } = useAuth();
  const can = useCan();
  const reauth = useReauth();
  const { toast } = useToast();
  const exportLimit = useExportLimit();
  const { formatDate, formatTime, formatDateTime } = useDatetimeFormat();
  // Dates inside a record's old -> new values, in the configured format (2026-12-01).
  // A calendar day (bare or UTC midnight) on its own day, west of UTC too (A14).
  const { formatDateColumn } = useDateColumnFormat();
  const auditValueFormat = auditDateFormatter(formatDateColumn, formatDateTime);
  const { options: paginationOptions } = usePaginationDefaults();
  const { labelsFor } = useReportLabels();
  const auditL = labelsFor('audit-trail');
  const auditHead = AUDIT_EXPORT_COLS.map((k) => auditL.columns[k]);
  // audit.export gate: ['AUDIT_EXPORT'] → SUPER_ADMIN || AUDIT_EXPORT (same as prior check).
  const canExport = can('audit.export');
  // Destructive affordances. Redact (audit.redact) preserves the hash chain and is
  // SUPER_ADMIN-only (gate []). Hard-delete (audit.delete) physically removes the row
  // and is SUPER_ADMIN-only too since 2026-12-22 (gate [], WAPT-47, DECISIONS #107;
  // it was a grantable toggle); Verify Chain checks the deletion against its record
  // (WAPT-10). Either
  // one unlocks the SELECTION column + the destructive row buttons. Reading a record
  // (the Details column + detail dialog) is NOT gated on these — the route already
  // requires AUDIT_READ, and gating reads on destroy rights locked inspectors out.
  const canRedact = can('audit.redact');
  const canHardDelete = can('audit.delete');
  const canDestroy = canRedact || canHardDelete;
  // SUPER_ADMIN row edit (2026-09-05): PUT /api/audit/:id - the August console
  // endpoint (UPDATE_AUDIT_RECORD re-auth, reason, meta-audit row first). It
  // rewrites an audit row, so the hash chain breaks from it onward; checksum
  // fields are never editable and meta-audit / redacted rows are refused.
  const isSuperAdmin = useIsSuperAdmin();
  const [editRecord, setEditRecord] = useState<any>(null);
  const { data: usersData } = useSWR<any>(isSuperAdmin ? `/api/users?page=1&limit=${ALL_ROWS}` : null);
  const { data: rolesData } = useSWR<any>(isSuperAdmin ? '/api/roles/active' : null);
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useReportPageSize();

  // Fetch configurable audit text templates (cached for 5 min)
  const { data: templatesData } = useSWR<Record<string, string>>('/api/config/audit-templates/current', {
    revalidateOnMount: true, dedupingInterval: 5000,
    revalidateOnFocus: false,
  });
  const templates = useMemo(() => templatesData ?? getDefaultTemplates(), [templatesData]);

  // Fetch roles for dynamic colors
  const { roleColors: ROLE_COLORS } = useRoleColors();
  const [search, setSearch] = useState('');
  // Audit M70 (2026-09-04): the raw input used to be in the SWR key, so every
  // keystroke fired a full-text query against the (large) audit table. Same
  // 300 ms debounce as users/list.tsx.
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    searchDebounceRef.current = setTimeout(() => setDebouncedSearch(search), 300);
    return () => clearTimeout(searchDebounceRef.current);
  }, [search]);
  // F-02 (2026-12-02): the page opens on the last 31 days, not all time. A
  // search over the whole trail took 37-100 s at one year of data and held
  // database connections throughout. The user widens or clears the dates (Clear
  // All = all time). Computed ONCE (lazy initial state) so the SWR key does not
  // move with the clock. To stays empty (= now): see default-range.ts for why
  // this window is exactly the one the server searches names inside.
  const [defaultFrom] = useState(() => auditDefaultFromDateTime());
  const [fromDateTime, setFromDateTime] = useState(defaultFrom);
  const [toDateTime, setToDateTime] = useState('');
  const isDefaultRange = fromDateTime === defaultFrom && !toDateTime;
  const [selectedRecord, setSelectedRecord] = useState<any>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [showHardDeleteConfirm, setShowHardDeleteConfirm] = useState(false);
  // One row's Redact / Delete opens the same confirm dialog as the bulk actions;
  // the reason is typed there (window.prompt dropped a short reason silently).
  const [singleAction, setSingleAction] = useState<{ id: string; mode: 'redact' | 'delete' } | null>(null);
  const [singleBusy, setSingleBusy] = useState(false);
  const [hardDeleting, setHardDeleting] = useState(false);
  const [sortBy, setSortBy] = useState<'timestamp' | 'action' | 'userId' | 'userRole'>('timestamp');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');

  const toggleSort = (field: typeof sortBy) => {
    if (sortBy === field) {
      setSortOrder(prev => prev === 'asc' ? 'desc' : 'asc');
    } else {
      setSortBy(field);
      setSortOrder(field === 'timestamp' ? 'desc' : 'asc');
    }
    setPage(1);
  };

  const params = new URLSearchParams({ page: String(page), limit: String(perPage), sortBy, sortOrder });
  if (debouncedSearch) params.set('search', debouncedSearch);

  // Use combined datetime values for API — convert local time to UTC ISO string
  if (fromDateTime) {
    params.set('startDate', new Date(fromDateTime).toISOString());
  }
  if (toDateTime) {
    params.set('endDate', new Date(toDateTime).toISOString());
  }

  const { data, error, isLoading, mutate } = useSWR(`/api/audit?${params}`);
  // A failed read is an error with Retry, never "No audit records found"
  // (2026-12-02, F-07): reading "no records" when the read failed is a false record.
  const failed = loadFailure(error, data);

  // Clear selection whenever the rendered rows change. sortBy/sortOrder/perPage
  // are deps too: they are all in the query above, so each one swaps the rows on
  // screen. They were missing, and `toggleSort` only calls setPage(1) — a no-op
  // when already on page 1 — so a re-sort left the selection pointing at rows the
  // operator could no longer see, aimed at an irreversible, hash-chain-breaking
  // bulk delete.
  useEffect(() => {
    setSelectedIds(new Set());
  }, [page, debouncedSearch, fromDateTime, toDateTime, sortBy, sortOrder, perPage]);

  // Second, independent guard: resolve every bulk action against the rows
  // actually rendered. Clearing on change fixes the known paths; intersecting
  // makes "we only ever destroy what you can see" true by construction, and the
  // toolbar count + the dialogs read from this same value, so the number the
  // operator confirms is exactly the number that dies.
  const visibleRecords: any[] = data?.data ?? [];
  const selectedRecords = useMemo(
    () => resolveBulkTargets(selectedIds, visibleRecords),
    [selectedIds, visibleRecords],
  );
  const selectedTargetIds = useMemo(() => selectedRecords.map((r) => r.id), [selectedRecords]);
  // A bulk REDACT sends only what the API would redact: it refuses the whole
  // request if one row records an earlier change to the audit trail (409
  // META_AUDIT_IMMUTABLE) and silently skips rows already redacted. Filtering
  // here keeps the confirmed count equal to what is redacted; the rest are named
  // as left out. Hard delete still acts on the whole selection.
  const redactTargetIds = useMemo(() => selectedRecords.filter(canRedactRecord).map((r) => r.id), [selectedRecords]);
  const notRedactableCount = selectedRecords.length - redactTargetIds.length;

  const toggleSelect = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (!data?.data) return;
    const allIds = data.data.map((r: any) => r.id as string);
    const allSelected = allIds.every((id: string) => selectedIds.has(id));
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(allIds));
    }
  };

  const isAllSelected = data?.data?.length > 0 && data.data.every((r: any) => selectedIds.has(r.id));
  // Counted from the resolved targets, not the raw Set — see selectedRecords above.
  const selectedCount = selectedRecords.length;
  const isSomeSelected = selectedCount > 0;

  // Delta-audit 2026-05-20 §C1 / May 16 §1.2: audit DELETE replaced with REDACT.
  // REDACT preserves checksum + chain link, NULLs the payload, stamps redactedAt/By.
  // Per 21 CFR §11.10(e) the chain MUST remain intact — physical deletion broke it.
  // Operator must supply a reason (>= 5 chars), typed in AuditDeleteDialog.
  const redactSingleAudit = (id: string, reason: string) => {
    setSingleBusy(true);
    reauth.execute(
      'REDACT_AUDIT_RECORD',
      async (password?: string) => {
        const body = { reason };
        if (password) await api.postWithReauth(`/api/audit/${id}/redact`, body, password);
        else await apiClient.post(`/api/audit/${id}/redact`, body);
      },
      {
        onSuccess: () => {
          setSelectedIds(prev => {
            const next = new Set(prev);
            next.delete(id);
            return next;
          });
          setSingleAction(null);
          setSingleBusy(false);
          mutate();
        },
        // A failed §11 redaction must never pass silently — the operator has to
        // know the payload is still there.
        onError: (err: any) => {
          toast.error('Redaction Failed', err?.message ?? 'The audit record was not redacted.');
          setSingleBusy(false);
        },
        // A dismissed password prompt is not a failure: nothing was sent (D2,
        // 2026-10-22). Without onCancel, useReauth routes the cancel into onError.
        onCancel: () => setSingleBusy(false),
      },
    );
  };

  const bulkRedactAudit = (reason: string) => {
    if (redactTargetIds.length === 0) return;
    setDeleting(true);
    reauth.execute(
      'BULK_REDACT_AUDIT_RECORDS',
      async (password?: string) => {
        const body = { ids: redactTargetIds, reason };
        if (password) await api.postWithReauth('/api/audit/bulk-redact', body, password);
        else await apiClient.post('/api/audit/bulk-redact', body);
      },
      {
        onSuccess: () => {
          setSelectedIds(new Set());
          setShowDeleteConfirm(false);
          mutate();
          setDeleting(false);
        },
        onError: (err: any) => {
          toast.error('Bulk Redaction Failed', err?.message ?? 'No audit records were redacted.');
          setDeleting(false);
        },
        onCancel: () => setDeleting(false),
      },
    );
  };

  // PHYSICAL hard-delete (audit.delete, Super Admin only, WAPT-47). Unlike redact,
  // this removes the row. Its record keeps a full copy: verify-chain accepts the gap
  // against it (WAPT-10).
  // Requires a reason (>= 5 chars, typed in AuditDeleteDialog) + reauth (DELETE_AUDIT_RECORD).
  const hardDeleteSingleAudit = (id: string, reason: string) => {
    setSingleBusy(true);
    reauth.execute(
      'DELETE_AUDIT_RECORD',
      async (password?: string) => {
        const body = { reason };
        if (password) await api.deleteWithReauth(`/api/audit/${id}`, password, body);
        else await apiClient.delete(`/api/audit/${id}`, body);
      },
      {
        onSuccess: () => {
          setSelectedIds(prev => {
            const next = new Set(prev);
            next.delete(id);
            return next;
          });
          setSingleAction(null);
          setSingleBusy(false);
          mutate();
        },
        onError: (err: any) => {
          toast.error('Delete Failed', err?.message ?? 'The audit record was not deleted.');
          setSingleBusy(false);
        },
        onCancel: () => setSingleBusy(false),
      },
    );
  };

  const bulkHardDeleteAudit = (reason: string) => {
    if (selectedTargetIds.length === 0) return;
    setHardDeleting(true);
    reauth.execute(
      'BULK_DELETE_AUDIT_RECORDS',
      async (password?: string) => {
        const body = { ids: selectedTargetIds, reason };
        if (password) await api.postWithReauth('/api/audit/bulk-delete', body, password);
        else await apiClient.post('/api/audit/bulk-delete', body);
      },
      {
        onSuccess: () => {
          setSelectedIds(new Set());
          setShowHardDeleteConfirm(false);
          mutate();
          setHardDeleting(false);
        },
        onError: (err: any) => {
          toast.error('Bulk Delete Failed', err?.message ?? 'No audit records were deleted.');
          setHardDeleting(false);
        },
        onCancel: () => setHardDeleting(false),
      },
    );
  };

  const clearFilters = () => {
    setSearch('');
    setFromDateTime('');
    setToDateTime('');
    setPage(1);
  };

  const hasFilters = search || fromDateTime || toDateTime;
  const [downloading, setDownloading] = useState(false);

  // Format datetime for display using global config
  const formatDateTimeDisplay = (datetime: string) => {
    if (!datetime) return '';
    return formatDateTime(datetime);
  };

  const currentPeriod = (): string =>
    fromDateTime || toDateTime
      ? `${fromDateTime ? formatDateTime(fromDateTime) : 'Start'} to ${toDateTime ? formatDateTime(toDateTime) : 'Now'}`
      : 'All Time';

  // The export is what an inspector actually receives, so a redacted record must
  // announce itself here too — not only on screen (auditExportRow leads the
  // description with the note). The description is no longer cut to 80
  // characters, and the row's reason column is its own column (2026-12-01).
  const mapAuditRows = (records: any[]): string[][] =>
    records.map((r: any) => auditExportRow(r, templates, formatDateTime));
  // Timestamp 30 | Description 62 | Reason 48 of the 267mm landscape width; the
  // five short columns share the rest and wrap.
  const auditColumnStyles = { 0: { cellWidth: 30 }, 5: { cellWidth: 62 }, 6: { cellWidth: 48 } };

  // Fetch ALL records matching the active filters (not just the visible page).
  // The list API caps each request at 200, so page through until exhausted.
  // `exactTotal`: the list's own total stops at 10,000 ("10,000+", 2026-10-22);
  // an export needs the real size. With `maxRecords` it stops on the first
  // page's exact total when that is over the limit (the caller refuses), rather
  // than fetching every page first.
  const fetchAllFilteredRecords = async (maxRecords?: number): Promise<{ records: any[]; total: number }> => {
    const all: any[] = [];
    const LIMIT = 200;
    let pageN = 1;
    const startIso = fromDateTime ? new Date(fromDateTime).toISOString() : '';
    // An open-ended range is pinned to the moment the export started (2026-12-02):
    // the trail is written to all the time, newest first, so a row added while
    // the export pages pushed every later page down one and printed a row twice.
    // The API reads an ISO instant exactly (rangeEndOrThrow); `server` adds an id
    // tie-break to the sort for rows that share a timestamp.
    const endIso = toDateTime ? new Date(toDateTime).toISOString() : pinOpenEnd('', startIso);
    for (;;) {
      const qs = new URLSearchParams({ page: String(pageN), limit: String(LIMIT), sortBy, sortOrder, exactTotal: 'true' });
      if (debouncedSearch) qs.set('search', debouncedSearch);
      if (startIso) qs.set('startDate', startIso);
      if (endIso) qs.set('endDate', endIso);
      const res = await apiClient.get<{ data?: any[]; total?: number }>(`/api/audit?${qs}`);
      const rows = res?.data ?? [];
      all.push(...rows);
      const total = res?.total ?? all.length;
      if (maxRecords !== undefined && total > maxRecords) return { records: [], total };
      if (rows.length === 0 || all.length >= total || pageN > 500) break;
      pageN++;
    }
    return { records: all, total: all.length };
  };

  // Record the export as an auditable event BEFORE the file is saved. Throws on
  // failure so the caller can block the download (fail-closed, 21 CFR §11).
  // EXPORT_AUDIT_TRAIL is a configurable re-auth row (2026-09-24): when on for
  // this role, the password is asked here and the audit write is the signed act.
  // Returns the signature: the saved file's server copy rides on it (2026-12-08).
  const logExport = (format: 'PDF' | 'Excel', recordCount: number): Promise<ExportSignature> =>
    requireExportReauth(reauth, {
      reportType: 'Audit Trail', format, recordCount,
      period: currentPeriod(),
      search: debouncedSearch || undefined,
      startDate: fromDateTime ? new Date(fromDateTime).toISOString() : undefined,
      endDate: toDateTime ? new Date(toDateTime).toISOString() : undefined,
      filters: { Search: debouncedSearch, From: fromDateTime, To: toDateTime },
    }, toast.warning, { strict: true });

  const exportPdf = async () => {
    setDownloading(true);
    try {
      const { records, total } = await fetchAllFilteredRecords(exportLimit.maxRecords);
      if (total > exportLimit.maxRecords) {
        toast.error('Export too large', exportLimit.tooLargeMessage(total));
        return;
      }
      if (records.length === 0) { toast.error('Nothing to export', 'No audit records match the current filters.'); return; }
      const report = await createReport({ reportKey: 'audit-trail',
        title: auditL.title,
        subtitle: auditL.subtitle || `Period: ${currentPeriod()}${search ? `  |  Search: "${search}"` : ''}  |  Total: ${records.length} record(s)  |  21 CFR Part 11 Compliant`,
        orientation: 'landscape',
        formatDateTime,
      });
      report.addTable({ head: auditHead, body: mapAuditRows(records), columnStyles: auditColumnStyles });
      // Fail-closed: if the export can't be recorded, cancel the download.
      let signed: ExportSignature;
      try {
        signed = await logExport('PDF', records.length);
      } catch (e: any) {
        if (isReauthCancelled(e)) return; // C-05: cancelled password prompt — no export, no error
        toast.error('Export blocked', `Could not record this download in the audit trail: ${e?.message ?? 'unknown error'}. Download cancelled.`);
        return;
      }
      await report.save(`${downloadName('audit-trail')}.pdf`, signed);
    } catch (e: any) {
      toast.error('Export failed', e?.message ?? 'Could not export the audit trail. Please try again.');
    } finally { setDownloading(false); }
  };

  // Snapshot for the review workflow — same build over all filtered records,
  // captured instead of saved (no export-log; nothing is downloaded here).
  const buildAuditSnapshot = async () => {
    const { records } = await fetchAllFilteredRecords();
    if (records.length === 0) return null;
    const report = await createReport({ reportKey: 'audit-trail',
      title: auditL.title,
      subtitle: auditL.subtitle || `Period: ${currentPeriod()}${search ? `  |  Search: "${search}"` : ''}  |  Total: ${records.length} record(s)  |  21 CFR Part 11 Compliant`,
      orientation: 'landscape',
      formatDateTime,
    });
    report.addTable({ head: auditHead, body: mapAuditRows(records), columnStyles: auditColumnStyles });
    return report.getSnapshot();
  };

  const exportExcel = async () => {
    setDownloading(true);
    try {
      const { records, total } = await fetchAllFilteredRecords(exportLimit.maxRecords);
      if (total > exportLimit.maxRecords) {
        toast.error('Export too large', exportLimit.tooLargeMessage(total));
        return;
      }
      if (records.length === 0) { toast.error('Nothing to export', 'No audit records match the current filters.'); return; }
      // Fail-closed: if the export can't be recorded, cancel the download.
      let signed: ExportSignature;
      try {
        signed = await logExport('Excel', records.length);
      } catch (e: any) {
        if (isReauthCancelled(e)) return; // C-05: cancelled password prompt — no export, no error
        toast.error('Export blocked', `Could not record this download in the audit trail: ${e?.message ?? 'unknown error'}. Download cancelled.`);
        return;
      }
      // The local-time stamp the PDF already uses (lib/download-name.ts): the UTC
      // date stamped files exported 00:00-05:30 IST with the previous day.
      await exportToExcel({ filename: downloadName('audit-trail'), sheetName: 'Audit Trail', head: auditHead, rows: mapAuditRows(records), copy: signed });
    } catch (e: any) {
      toast.error('Export failed', e?.message ?? 'Could not export the audit trail. Please try again.');
    } finally { setDownloading(false); }
  };

  return (
    <div className="space-y-6 animate-fade-in">
      {/* Header */}
      <PageHeader
        title={auditL.title}
        subtitle="21 CFR Part 11 Compliant Activity Log"
        icon={<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />}
        actions={
          <>
            {data && (
              <div className="mr-2 text-right">
                <p className="text-2xl font-semibold leading-tight text-slate-900 tabular-nums">{formatListTotal(data.total, data.totalCapped)}</p>
                <p className="text-xs text-slate-500">Total Records</p>
              </div>
            )}
            {canExport && (data?.data?.length ?? 0) > 0 && (
              <>
                <ExportMenu surface="audit" onExportPdf={exportPdf} onExportExcel={exportExcel} busy={downloading}
                  className="flex items-center gap-2 px-4 py-2 bg-white border border-slate-200 rounded-lg text-sm text-slate-700 hover:bg-slate-50 hover:border-slate-300 transition-colors disabled:opacity-40" />
                <SendForReviewButton buildSnapshot={buildAuditSnapshot} />
              </>
            )}
          </>
        }
      />

      {/* Filters Card */}
      <AuditFilters
        search={search}
        setSearch={setSearch}
        fromDateTime={fromDateTime}
        setFromDateTime={setFromDateTime}
        toDateTime={toDateTime}
        setToDateTime={setToDateTime}
        setPage={setPage}
        formatDateTimeDisplay={formatDateTimeDisplay}
        hasFilters={hasFilters}
        clearFilters={clearFilters}
        valueSearch={data?.valueSearch}
        valueSearchMaxDays={data?.valueSearchMaxDays}
        defaultRangeDays={isDefaultRange ? AUDIT_DEFAULT_RANGE_DAYS : undefined}
      />

      {/* Destructive Selection Toolbar. Redact (audit.redact, SA-only) preserves the
          hash chain; Delete Permanently (audit.delete, SA-only since WAPT-47) physically
          removes rows, checked against its record. Shown when the user can do EITHER. */}
      {canDestroy && isSomeSelected && (
        <div className="bg-white rounded-xl border border-red-200 shadow-xs p-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-lg bg-red-100">
              <svg className="w-4 h-4 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            </div>
            <span className="text-sm font-semibold text-slate-700">{selectedCount} audit record{selectedCount > 1 ? 's' : ''} selected</span>
            <button onClick={() => setSelectedIds(new Set())} className="text-xs text-slate-500 hover:text-slate-700 underline">
              Clear Selection
            </button>
          </div>
          <div className="flex items-center gap-2">
            {canRedact && notRedactableCount > 0 && (
              <span className="text-xs text-slate-500">
                {redactTargetIds.length === 0 ? 'None of these can be redacted' : `${notRedactableCount} can't be redacted`}
                {' '}(already redacted, or a record of an earlier audit-trail change)
              </span>
            )}
            {canRedact && (
              <Button variant="outline" size="sm" onClick={() => setShowDeleteConfirm(true)} disabled={redactTargetIds.length === 0} className="gap-1.5 text-amber-700 border-amber-200 hover:bg-amber-50">
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21" />
                </svg>
                Redact Selected
              </Button>
            )}
            {canHardDelete && (
              <Button variant="outline" size="sm" onClick={() => setShowHardDeleteConfirm(true)} className="gap-1.5 text-red-700 border-red-200 hover:bg-red-50">
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                </svg>
                Delete Permanently
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Table Card */}
      {/* 2026-09-02 (operator request): the on-screen report FOOTER is dropped
          here — both its identity line (logo + company + application name) and
          its record-count / "Page X of Y" row. The identity is already stated by
          the report HEADER directly above the table, and the counts were sitting
          immediately above this page's own Pagination control, which shows the
          same numbers. The footer is on-screen chrome only; PDF/Excel exports
          build their own and are unaffected. */}
      <ReportPageWrapper
        title={auditL.title}
        totalRecords={data?.total ?? 0}
        page={page}
        totalPages={data?.totalPages ?? 1}
        hideFooter
      >
        {failed ? (
          <div className="rounded-xl border border-slate-200 bg-white">
            <LoadError error={failed} onRetry={() => mutate()} what="the audit trail" />
          </div>
        ) : (
        <AuditTable
          data={data}
          isLoading={isLoading}
          canDestroy={canDestroy}
          canRedact={canRedact}
          canHardDelete={canHardDelete}
          onHardDeleteRecord={(id: string) => setSingleAction({ id, mode: 'delete' })}
          selectedIds={selectedIds}
          toggleSelect={toggleSelect}
          toggleSelectAll={toggleSelectAll}
          isAllSelected={isAllSelected}
          sortBy={sortBy}
          sortOrder={sortOrder}
          toggleSort={toggleSort}
          formatDate={formatDate}
          formatTime={formatTime}
          formatValue={auditValueFormat}
          getAuditSummary={getAuditSummary}
          getAuditStatus={getAuditStatus}
          templates={templates}
          ACTION_COLORS={ACTION_COLORS}
          onViewRecord={setSelectedRecord}
          onDeleteRecord={(id: string) => setSingleAction({ id, mode: 'redact' })}
          canEdit={isSuperAdmin}
          onEditRecord={setEditRecord}
        />
        )}
      </ReportPageWrapper>

      {editRecord && (() => {
        const actionOptions = Object.keys(templates ?? {}).sort();
        const auditFields: EditFieldSpec[] = [
          { key: 'timestamp', label: 'Date & time', type: 'datetime', required: true },
          { key: 'action', label: 'Action', type: 'select', required: true, options: (v) => (actionOptions.includes(v.action) || !v.action ? actionOptions : [v.action, ...actionOptions]).map(a => ({ value: a, label: a.replace(/_/g, ' ') })) },
          { key: 'userName', label: 'User', type: 'select', options: userOptions((usersData as any)?.data ?? [], 'username'), emptyOption: '-- keep current --' },
          { key: 'userRole', label: 'Role', type: 'select', options: (Array.isArray(rolesData) ? rolesData : []).map((r: any) => ({ value: r.name, label: r.displayName ?? r.name })), emptyOption: '-- keep current --' },
          { key: 'targetType', label: 'Target type', type: 'text' },
          { key: 'targetId', label: 'Target id', type: 'text' },
          { key: 'signatureMeaning', label: 'Signature meaning', type: 'textarea' },
        ];
        return (
          <SuperAdminRecordEditDialog
            open
            title={`Edit audit record - ${String(editRecord.action ?? '').replace(/_/g, ' ')}`}
            subtitle="Super Admin edit - the before/after payloads and checksums are not editable here; use Redact to mask a payload"
            chainWarning
            reauthAction="UPDATE_AUDIT_RECORD"
            fields={auditFields}
            initial={{
              timestamp: editRecord.timestamp, action: editRecord.action ?? '', userName: editRecord.userName ?? '', userRole: editRecord.userRole ?? '',
              targetType: editRecord.targetType ?? '', targetId: editRecord.targetId ?? '', signatureMeaning: editRecord.signatureMeaning ?? '',
            }}
            onSave={async (changed, reason, password) => {
              const body: Record<string, any> = { ...changed, reason };
              for (const k of ['userName', 'userRole']) if (body[k] === '') delete body[k];
              const url = `/api/audit/${editRecord.id}`;
              return password ? api.putWithReauth<any>(url, body, password) : api.put<any>(url, body);
            }}
            onSaved={() => { toast.success('Audit record updated', 'The original values were preserved in a new audit record; the hash chain is broken from this row onward'); mutate(); }}
            onClose={() => setEditRecord(null)}
          />
        );
      })()}

      {/* Pagination */}
      {data && data.total > 0 && (
        <div className="bg-white rounded-xl border border-slate-200">
          <Pagination
            page={page}
            pageSize={perPage}
            totalItems={data.total}
            totalCapped={data.totalCapped}
            pageRows={data.data?.length ?? 0}
            onPageChange={setPage}
            onPageSizeChange={setPerPage}
            pageSizeOptions={paginationOptions}
          />
        </div>
      )}

      {/* Detail Dialog */}
      <AuditDetailModal
        selectedRecord={selectedRecord}
        onClose={() => setSelectedRecord(null)}
        formatDateTime={formatDateTime}
        formatValue={auditValueFormat}
        getAuditSummary={getAuditSummary}
        getAuditStatus={getAuditStatus}
        templates={templates}
        ACTION_COLORS={ACTION_COLORS}
        ROLE_COLORS={ROLE_COLORS}
      />

      {/* Bulk Redact Confirmation Dialog (chain-preserving) */}
      <AuditDeleteDialog
        open={showDeleteConfirm}
        selectedCount={redactTargetIds.length}
        excludedCount={notRedactableCount}
        deleting={deleting}
        onClose={() => setShowDeleteConfirm(false)}
        onConfirm={bulkRedactAudit}
        mode="redact"
      />

      {/* Bulk Hard-Delete Confirmation Dialog (physical; the record keeps a full copy of each row) */}
      <AuditDeleteDialog
        open={showHardDeleteConfirm}
        selectedCount={selectedCount}
        deleting={hardDeleting}
        onClose={() => setShowHardDeleteConfirm(false)}
        onConfirm={bulkHardDeleteAudit}
        mode="delete"
      />

      {/* One row's Redact / Delete Permanently — same dialog, same reason rule */}
      <AuditDeleteDialog
        open={singleAction !== null}
        selectedCount={1}
        deleting={singleBusy}
        onClose={() => { if (!singleBusy) setSingleAction(null); }}
        onConfirm={(reason) => {
          if (!singleAction) return;
          if (singleAction.mode === 'delete') hardDeleteSingleAudit(singleAction.id, reason);
          else redactSingleAudit(singleAction.id, reason);
        }}
        mode={singleAction?.mode ?? 'redact'}
      />

      <ReauthDialog
        open={reauth.isOpen}
        password={reauth.password}
        error={reauth.error}
        isVerifying={reauth.isVerifying}
        onPasswordChange={reauth.setPassword}
        onConfirm={reauth.confirm}
        onCancel={() => { reauth.cancel(); setDeleting(false); setHardDeleting(false); setSingleBusy(false); }}
        actionLabel={reauth.pendingActionLabel ?? 'Audit Trail action'}
      />
    </div>
  );
}
