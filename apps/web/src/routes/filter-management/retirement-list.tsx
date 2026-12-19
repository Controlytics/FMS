import { useMemo, useState } from 'react';
import useSWR, { mutate } from 'swr';
import { useDatetimeFormat } from '@/hooks/use-datetime-format';
import { api } from '@/lib/api-client';
import { ALL_ROWS } from '@/lib/page-size';
import { SuperAdminRecordEditDialog, SuperAdminEditButton, useIsSuperAdmin, userOptions, type EditFieldSpec } from '@/components/super-admin-record-edit';
import { useToast } from '@/hooks/use-toast';
import { useReauth } from '@/hooks/use-reauth';
import { ReauthPrompt } from '@/components/reauth-prompt';
import { useCan } from '@/hooks/use-can';
import { Pagination } from '@/components/ui/pagination';
import { BlockAhuFilter, useBlockAhuScope } from '@/components/block-ahu-filter';
import { createReport } from '@/lib/pdf-report';
import { exportToExcel } from '@/lib/excel-export';
import { requireExportReauth, isReauthCancelled } from '@/lib/report-export-log';
import { useExportLimit } from '@/hooks/use-export-limit';
import { useReportLabels } from '@/hooks/use-report-labels';
import { downloadName } from '@/lib/download-name';
import { manualRecordNote, withManualNote, isHiddenRetirement } from '@/lib/manual-record';
import { ExportMenu } from '@/components/ExportMenu';
import { PageHeader } from '@/components/ui/page-header';
import { StatCard } from '@/components/ui/stat-card';
import { LoadError, loadFailure } from '@/components/ui/load-error';
import { Input } from '@/components/ui/input';
import { usePageSize } from '@/hooks/use-pagination-config';

/**
 * Retired vs Replaced, from the row's `terminationReason` (2026-12-01). A
 * replaced filter is retired too (its successor took its place), and the page
 * used to print "Retired" for both. A row without the field reads Retired.
 */
export function retirementStatus(r: { terminationReason?: string | null }): 'Retired' | 'Replaced' {
  return r?.terminationReason === 'REPLACED' ? 'Replaced' : 'Retired';
}

/** Who retired / replaced the filter: the performer's name, else the login id. */
export function retiredByLabel(r: { retiredByName?: string | null; retiredBy?: string | null }): string {
  return r?.retiredByName || r?.retiredBy || '-';
}

/** PDF + Excel columns, in order (report-labels 'retirement-list' keys; headers from Config -> Report Labels). */
export const RETIREMENT_REPORT_COLS = ['sNo', 'ahu', 'filter', 'set', 'retiredOn', 'retiredBy', 'status', 'remarks'] as const;

const setLabel = (s: string | null | undefined) => s === 'SET_A' ? 'Set A' : s === 'SET_B' ? 'Set B' : (s ?? '-');

/** One export row per retirement, in RETIREMENT_REPORT_COLS order. Remarks in full. */
export function retirementReportRows(rows: any[], formatDate: (d: string) => string): string[][] {
  return rows.map((r: any, i: number) => [
    String(i + 1),
    r.ahuName ? `${r.ahuName}${r.blockName ? ` / ${r.blockName}` : ''}` : '-',
    r.name ?? '-',
    setLabel(r.filterSet),
    (r.retiredAt ?? r.updatedAt) ? formatDate(r.retiredAt ?? r.updatedAt) : '-',
    // LOG-08: a record keyed in or changed by hand says so, inside this cell (no new column).
    withManualNote(retiredByLabel(r), r.manualRecord) ?? '-',
    retirementStatus(r),
    r.remarks?.trim() ? r.remarks.trim() : '-',
  ]);
}

export function RetirementListPage() {
  const { formatDate, formatDateTime } = useDatetimeFormat();
  const { toast } = useToast();

  // Report exports are re-auth gated per report (Config → Action Re-auth → Reports), 2026-09-24.

  const reauth = useReauth();
  const exportLimit = useExportLimit();
  const can = useCan();
  const { data, error, isLoading, mutate: reload } = useSWR('/api/filters/retirements', { refreshInterval: 30000 });
  // A failed read is an error with Retry, never "0 Total Retired" / "No retired
  // filters yet" (2026-12-02, F-07).
  const failed = loadFailure(error, data);

  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = usePageSize();
  // Block → AHU cascade. Rows carry server-resolved blockId/ahuId: retire()
  // nulls the filter's parentId, so the browser cannot derive the AHU — see
  // resolveAhuScopes in filter-operations.service.ts.
  const scope = useBlockAhuScope();

  // SUPER_ADMIN edit (2026-09-05). Name / Set live on the filter; the date,
  // performer and remarks live on its FILTER_RETIRED audit row, so changing
  // those rewrites that row (Verify Chain checks it against the record of the edit, WAPT-10).
  const isSuperAdmin = useIsSuperAdmin();
  const [editRow, setEditRow] = useState<any>(null);
  const { data: usersData } = useSWR<any>(isSuperAdmin ? `/api/users?page=1&limit=${ALL_ROWS}` : null);
  const retirementFields: EditFieldSpec[] = [
    { key: 'name', label: 'Filter', type: 'text', required: true },
    { key: 'filterSet', label: 'Set', type: 'select', options: [{ value: 'SET_A', label: 'Set A' }, { value: 'SET_B', label: 'Set B' }], emptyOption: 'No set' },
    { key: 'retiredAt', label: 'Retired on', type: 'datetime' },
    { key: 'retiredBy', label: 'Retired by', type: 'select', options: userOptions((usersData as any)?.data ?? [], 'username'), emptyOption: '-- keep current --' },
    { key: 'remarks', label: 'Remarks', type: 'textarea' },
  ];
  const saveRetirement = async (changed: Record<string, any>, reason: string, password?: string) => {
    const body: Record<string, any> = { ...changed, _changeReason: reason };
    if (body.retiredBy === '') delete body.retiredBy;
    const url = `/api/super-admin/filter-data/retirements/${editRow.id}`;
    return password ? api.putWithReauth<any>(url, body, password) : api.put<any>(url, body);
  };

  // WAPT-37 follow-up (#98): a filter the Super Admin retired comes without its record for other roles; not listed.
  const retirements = useMemo(() => {
    if (!Array.isArray(data)) return [];
    return data.filter((r: any) => !isHiddenRetirement(r));
  }, [data]);

  // Rows within the selected Block / AHU. Drives BOTH the stat tiles and the
  // list, so the two cannot disagree (the tablet Status-tile bug, 2026-07-17).
  const scoped = useMemo(() => retirements.filter((r: any) => scope.matches(r)), [retirements, scope]);

  // Filtered list driven by search
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return scoped;
    return scoped.filter((r: any) =>
      (r.name ?? '').toLowerCase().includes(q) ||
      (r.filterSet ?? '').toLowerCase().includes(q) ||
      (r.ahuName ?? '').toLowerCase().includes(q) ||
      (r.blockName ?? '').toLowerCase().includes(q) ||
      (r.retiredBy ?? '').toLowerCase().includes(q) ||
      (r.retiredByName ?? '').toLowerCase().includes(q) ||
      retirementStatus(r).toLowerCase().includes(q) ||
      (r.remarks ?? '').toLowerCase().includes(q)
    );
  }, [scoped, search]);

  // Stats follow the Block / AHU scope but NOT the text search, so the operator
  // sees the real picture for what they selected without the totals jumping on
  // every keystroke.
  const stats = useMemo(() => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startOfWeek = startOfToday - 6 * 24 * 60 * 60 * 1000;
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    let today = 0, week = 0, month = 0;
    for (const r of scoped) {
      const t = r.updatedAt ? new Date(r.updatedAt).getTime() : 0;
      if (!t) continue;
      if (t >= startOfToday) today++;
      if (t >= startOfWeek) week++;
      if (t >= startOfMonth) month++;
    }
    return { total: scoped.length, today, week, month };
  }, [scoped]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageItems = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);

  // ─── Reports (PDF + Excel). Column headers + title come from the admin
  // report-labels config (key 'retirement-list'); both formats share one
  // head/rows builder so they never drift, and cover the full filtered set. ───
  const { labelsFor } = useReportLabels();
  const reportL = labelsFor('retirement-list');
  const reportHead = RETIREMENT_REPORT_COLS.map(k => reportL.columns[k]);
  const reportSubtitle = reportL.subtitle || `Total: ${filtered.length} retired filter${filtered.length === 1 ? '' : 's'}${scope.scopeLabel ? ` — ${scope.scopeLabel}` : ''}${search.trim() ? ` (filtered by "${search.trim()}")` : ''}`;
  // Phase 5C: retirement_list.export gate = ['RETIREMENT_LIST_EXPORT'] — SAME as old isSuperAdmin||RETIREMENT_LIST_EXPORT.
  const canExport = can('retirement_list.export');

  const [exporting, setExporting] = useState(false);
  const reportRows = (): string[][] => retirementReportRows(filtered, formatDate);

  const downloadReport = async () => {
    if (filtered.length === 0) { toast.error('Nothing to export', 'No retirements to include'); return; }
    if (filtered.length > exportLimit.maxRecords) { toast.error('Export too large', exportLimit.tooLargeMessage(filtered.length)); return; }
    setExporting(true);
    try {
      const report = await createReport({
        reportKey: 'retirement-list',
        title: reportL.title,
        subtitle: reportSubtitle,
        orientation: 'landscape',
        // The footer reads "Printed Date & Time": the time too (2026-12-01).
        formatDateTime,
      });
      report.addTable({ head: reportHead, body: reportRows(), columnStyles: { 0: { halign: 'center', cellWidth: 14 }, 7: { cellWidth: 70 } } }); // Remarks gets the room: it is printed in full
      const signed = await requireExportReauth(reauth, { reportType: 'Retirement List', format: 'PDF', recordCount: filtered.length, search: search.trim() || undefined, filters: { ...scope.exportFilters, Search: search.trim() } }, toast.warning);
      await report.save(`${downloadName('retirement-list')}.pdf`, signed);
    } catch (e: any) {
      // A dismissed password prompt means "no export", not a failure (C-05).
      if (isReauthCancelled(e)) return;
      toast.error('Export failed', e?.message ?? 'Could not generate the PDF report');
    } finally {
      setExporting(false);
    }
  };

  const downloadExcel = async () => {
    if (filtered.length === 0) { toast.error('Nothing to export', 'No retirements to include'); return; }
    if (filtered.length > exportLimit.maxRecords) { toast.error('Export too large', exportLimit.tooLargeMessage(filtered.length)); return; }
    try {
      const signed = await requireExportReauth(reauth, { reportType: 'Retirement List', format: 'Excel', recordCount: filtered.length, search: search.trim() || undefined, filters: { ...scope.exportFilters, Search: search.trim() } }, toast.warning);
      await exportToExcel({ filename: 'retirement-list', sheetName: 'Retirements', head: reportHead, rows: reportRows(), copy: signed });
    } catch (e: any) {
      // A dismissed password prompt means "no export", not a failure (C-05).
      if (isReauthCancelled(e)) return;
      toast.error('Export failed', e?.message ?? 'Could not generate the Excel file');
    }
  };

  return (
    <div className="p-6 space-y-6">
      <ReauthPrompt reauth={reauth} actionLabel="Export report" />
      {/* ─── Header ─── */}
      <PageHeader
        title="Retirement List"
        subtitle="Filters that have been permanently retired and removed from service"
        icon={<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" />}
      />

      {/* ─── Stat Cards ─── */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <StatCard label="Total Retired" value={failed ? '—' : stats.total} icon={
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" />
        } />
        <StatCard label="This Month" value={failed ? '—' : stats.month} iconBg="bg-amber-50" iconColor="text-amber-600" icon={
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
        } />
        <StatCard label="This Week" value={failed ? '—' : stats.week} iconBg="bg-brand-50" iconColor="text-brand-700" icon={
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
        } />
        <StatCard label="Today" value={failed ? '—' : stats.today} iconBg="bg-rose-50" iconColor="text-rose-600" icon={
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
        } />
      </div>

      {/* ─── Search + Block / AHU scope ─── */}
      <div className="flex flex-wrap items-end gap-3">
        <div className="relative flex-1 min-w-[220px] max-w-md">
          <svg className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
          </svg>
          <Input
            type="text"
            value={search}
            onChange={e => { setSearch(e.target.value); setPage(1); }}
            placeholder="Search filter, AHU, block, set, retired by, or remarks..."
            className="h-auto py-2.5 pl-10"
          />
        </div>
        <BlockAhuFilter scope={scope} onChange={() => setPage(1)} />
        {/* OQ-16: rendered through ExportMenu so the role-wise Export Options
            matrix ("PDF only", "Excel only", "None") applies here as on every
            other report page. The page-level can() check still gates it. */}
        {canExport && filtered.length > 0 && (
        <div className="ml-auto shrink-0">
          <ExportMenu surface="retirement-list" onExportPdf={downloadReport} onExportExcel={downloadExcel} busy={exporting}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-brand-600 text-white text-sm font-semibold hover:bg-brand-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors shadow-sm" />
        </div>
        )}
      </div>

      {/* ─── Table / States ─── */}
      {failed ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs">
          <LoadError error={failed} onRetry={() => reload()} what="the retirement list" />
        </div>
      ) : isLoading ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs">
          <div className="p-4 space-y-3">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="h-12 bg-slate-100 rounded-xl animate-pulse" />
            ))}
          </div>
        </div>
      ) : filtered.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs">
          <div className="p-16 text-center">
            <div className="w-16 h-16 mx-auto mb-4 rounded-2xl bg-brand-50 flex items-center justify-center">
              <svg className="w-8 h-8 text-brand-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" />
              </svg>
            </div>
            <p className="text-slate-700 font-semibold">{search || scope.isActive ? 'No matching retirements' : 'No retired filters yet'}</p>
            <p className="text-sm text-slate-400 mt-1">
              {search || scope.isActive ? 'Try a different search term or widen the Block / AHU selection' : 'Filters that get retired will appear here'}
            </p>
          </div>
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-slate-50">
                <tr>
                  <th className="text-left h-10 px-4 text-xs font-semibold text-slate-600 whitespace-nowrap w-16">S.No</th>
                  <th className="text-left h-10 px-4 text-xs font-semibold text-slate-600 whitespace-nowrap">AHU / Block</th>
                  <th className="text-left h-10 px-4 text-xs font-semibold text-slate-600 whitespace-nowrap">Filter</th>
                  <th className="text-left h-10 px-4 text-xs font-semibold text-slate-600 whitespace-nowrap">Set</th>
                  <th className="text-left h-10 px-4 text-xs font-semibold text-slate-600 whitespace-nowrap">Retired On</th>
                  <th className="text-left h-10 px-4 text-xs font-semibold text-slate-600 whitespace-nowrap">Retired By</th>
                  <th className="text-left h-10 px-4 text-xs font-semibold text-slate-600 whitespace-nowrap">Remarks</th>
                  <th className="text-left h-10 px-4 text-xs font-semibold text-slate-600 whitespace-nowrap">Status</th>
                  {isSuperAdmin && <th className="text-right h-10 px-4 text-xs font-semibold text-slate-600 whitespace-nowrap">Edit</th>}
                </tr>
              </thead>
              <tbody>
                {pageItems.map((r: any, idx: number) => (
                  <tr key={r.id} className="hover:bg-slate-50 transition-colors">
                    <td className="px-4 py-2.5 text-sm text-slate-400 font-medium">
                      {(safePage - 1) * pageSize + idx + 1}
                    </td>
                    <td className="px-4 py-2.5">
                      {r.ahuName ? (
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-slate-700 truncate">{r.ahuName}</div>
                          {r.blockName && <div className="text-[11px] text-slate-400 truncate">{r.blockName}</div>}
                        </div>
                      ) : <span className="text-xs text-slate-300">—</span>}
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-3">
                        <div className="w-9 h-9 rounded-lg bg-slate-100 flex items-center justify-center shrink-0">
                          <svg className="w-4 h-4 text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" />
                          </svg>
                        </div>
                        <span className="text-sm font-semibold text-slate-800">{r.name ?? '-'}</span>
                      </div>
                    </td>
                    <td className="px-4 py-2.5">
                      {r.filterSet ? (
                        <span className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-lg font-semibold bg-cyan-50 text-cyan-700 border border-cyan-100">
                          <span className="w-1.5 h-1.5 rounded-full bg-cyan-500" />
                          {r.filterSet === 'SET_A' ? 'Set A' : r.filterSet === 'SET_B' ? 'Set B' : r.filterSet}
                        </span>
                      ) : <span className="text-xs text-slate-300">—</span>}
                    </td>
                    <td className="px-4 py-2.5 text-sm text-slate-600">{(r.retiredAt ?? r.updatedAt) ? formatDate(r.retiredAt ?? r.updatedAt) : '—'}</td>
                    {/* Was hover-only (the Remarks tooltip); a tablet has no hover. */}
                    <td className="px-4 py-2.5 text-sm text-slate-700 whitespace-nowrap" data-testid="retired-by">
                      {retiredByLabel(r)}
                      {/* LOG-08: keyed in or changed by hand (never who did it). */}
                      {manualRecordNote(r.manualRecord) && (
                        <div className="text-[11px] font-medium text-amber-700" data-testid="manual-record-note">{manualRecordNote(r.manualRecord)}</div>
                      )}
                    </td>
                    {/* In full, wrapped: a truncated remark with a title was unreachable on a tablet. */}
                    <td className="px-4 py-2.5 text-sm text-slate-600 min-w-[12rem] max-w-md">
                      {r.remarks
                        ? <span className="block whitespace-pre-wrap break-words">{r.remarks}</span>
                        : <span className="text-slate-300">—</span>}
                    </td>
                    <td className="px-4 py-2.5">
                      {/* Retired vs Replaced from terminationReason (2026-12-01); it read
                          "Retired" for every row. Purple = REPLACED, as everywhere. */}
                      {retirementStatus(r) === 'Replaced' ? (
                        <span className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full font-semibold bg-purple-50 text-purple-700 border border-purple-100">
                          <span className="w-1.5 h-1.5 rounded-full bg-purple-500" />
                          Replaced
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full font-semibold bg-rose-50 text-rose-700 border border-rose-100">
                          <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
                          Retired
                        </span>
                      )}
                    </td>
                    {isSuperAdmin && (
                      <td className="px-4 py-2.5 text-right">
                        <SuperAdminEditButton onClick={() => setEditRow(r)} />
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination className="border-t border-slate-200 bg-slate-50/50" page={safePage} pageSize={pageSize} totalItems={filtered.length} onPageChange={setPage} onPageSizeChange={setPageSize} />
        </div>
      )}
      {editRow && (
        <SuperAdminRecordEditDialog
          open
          title={`Edit retirement - ${editRow.name}`}
          chainWarning
          fields={retirementFields}
          initial={{ name: editRow.name ?? '', filterSet: editRow.filterSet ?? '', retiredAt: editRow.retiredAt ?? editRow.updatedAt ?? '', retiredBy: editRow.retiredBy ?? '', remarks: editRow.remarks ?? '' }}
          onSave={saveRetirement}
          onSaved={() => { toast.success('Retirement record updated', 'Recorded in the audit trail'); mutate('/api/filters/retirements'); mutate('/api/hierarchy/tree'); }}
          onClose={() => setEditRow(null)}
        />
      )}
    </div>
  );
}
