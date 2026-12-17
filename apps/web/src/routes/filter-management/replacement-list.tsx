import { useMemo, useState } from 'react';
import useSWR, { mutate } from 'swr';
import { useDatetimeFormat } from '@/hooks/use-datetime-format';
import { api } from '@/lib/api-client';
import { ALL_ROWS } from '@/lib/page-size';
import { SuperAdminRecordEditDialog, SuperAdminEditButton, userOptions, type EditFieldSpec } from '@/components/super-admin-record-edit';
import { useAuth } from '@/hooks/use-auth';
import { useCan } from '@/hooks/use-can';
import { useToast } from '@/hooks/use-toast';
import { useReauth } from '@/hooks/use-reauth';
import { ReauthPrompt } from '@/components/reauth-prompt';
import { Pagination } from '@/components/ui/pagination';
import { BlockAhuFilter, useBlockAhuScope } from '@/components/block-ahu-filter';
import { createReport } from '@/lib/pdf-report';
import { exportToExcel } from '@/lib/excel-export';
import { manualRecordNote, withManualNote } from '@/lib/manual-record';
import { requireExportReauth, isReauthCancelled } from '@/lib/report-export-log';
import { useExportLimit } from '@/hooks/use-export-limit';
import { useReportLabels } from '@/hooks/use-report-labels';
import { ReplacementSchedulePage } from './replacement-schedule';
import { downloadName } from '@/lib/download-name';
import { ExportMenu } from '@/components/ExportMenu';
import { PageHeader } from '@/components/ui/page-header';
import { StatCard } from '@/components/ui/stat-card';
import { Input } from '@/components/ui/input';
import { LoadError, loadFailure } from '@/components/ui/load-error';
import { usePageSize } from '@/hooks/use-pagination-config';

/** PDF + Excel columns, in order (report-labels 'replacement-list' keys; headers from Config -> Report Labels). */
export const REPLACEMENT_REPORT_COLS = ['sNo', 'ahu', 'oldFilter', 'newFilter', 'replacedOn', 'performedBy', 'remarks'] as const;

/**
 * One export row per replacement, in REPLACEMENT_REPORT_COLS order. The AHU /
 * Block the screen shows is in the export too (2026-12-01), and the remarks are
 * printed in full.
 */
export function replacementReportRows(rows: any[], formatDate: (d: string) => string): string[][] {
  return rows.map((r: any, i: number) => [
    String(i + 1),
    r.ahuName ? `${r.ahuName}${r.blockName ? ` / ${r.blockName}` : ''}` : '-',
    r.oldFilterName ?? '-',
    r.newFilterName ?? '-',
    r.replacedAt ? formatDate(r.replacedAt) : '-',
    // LOG-08: a record keyed in or changed by hand says so, inside this cell (no new column).
    withManualNote(r.performedBy, r.manualRecord) ?? '-',
    r.remarks?.trim() ? r.remarks.trim() : '-',
  ]);
}

export function ReplacementListPage() {
  const { formatDate, formatDateTime } = useDatetimeFormat();
  const { toast } = useToast();

  // Report exports are re-auth gated per report (Config → Action Re-auth → Reports), 2026-09-24.

  const reauth = useReauth();
  const exportLimit = useExportLimit();
  const { user } = useAuth();
  const perms = user?.permissions ?? [];
  const isSuperAdmin = user?.role === 'SUPER_ADMIN';
  const can = useCan();
  // Show the Schedule tab only to users who can see/manage the schedule.
  // Left as prefix-based check (out of scope for Phase 5C — no single node covers this).
  const canSchedule = isSuperAdmin || perms.some(p => p.startsWith('REPLACEMENT_SCHEDULE_'));
  // The List tab has its own View permission (2026-10-01). A role that reaches
  // this page through the schedule toggles alone gets the Schedule tab only —
  // and the list feed is not requested for it.
  const canList = can('replacement.view');
  // The tab FOLLOWS the permissions until the operator picks one. Seeding state
  // from `canList` captured it before /api/auth/me resolved (no cached user =
  // false), so a cold load stuck every role on the Schedule tab (2026-10-21).
  const [chosenView, setView] = useState<'list' | 'schedule' | null>(null);
  const view = chosenView ?? (canList ? 'list' : 'schedule');
  // Nothing is rendered (or fetched) for a tab until we know who is asking.
  const userKnown = !!user;
  const { data, error, isLoading, mutate: reload } = useSWR(canList ? '/api/filters/replacements' : null, { refreshInterval: 30000 });
  // A failed read is an error with Retry, never "0 Total Replacements" / "No
  // replacements yet" (2026-12-02, F-07).
  const failed = loadFailure(error, data);

  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = usePageSize();
  // Block → AHU cascade. Rows carry server-resolved blockId/ahuId (the audit row
  // itself holds only the two filter ids) — see resolveAhuScopes in
  // filter-operations.service.ts.
  const scope = useBlockAhuScope();

  // SUPER_ADMIN edit (2026-09-05). A replacement record IS a FILTER_REPLACED
  // audit row: editing rewrites that row (Verify Chain checks it against the
  // record of the edit, WAPT-10). Old/new filters are dropdowns over every filter the
  // system knows - active ones from the hierarchy plus the retired list, since
  // the old filter of a replacement is normally retired.
  const [editRow, setEditRow] = useState<any>(null);
  const { data: usersData } = useSWR<any>(isSuperAdmin ? `/api/users?page=1&limit=${ALL_ROWS}` : null);
  const { data: activeFilters } = useSWR<any>(isSuperAdmin ? `/api/hierarchy/filters?limit=${ALL_ROWS}` : null);
  const { data: retiredFilters } = useSWR<any>(isSuperAdmin ? '/api/filters/retirements' : null);
  const filterOpts = useMemo(() => {
    const opts: Array<{ value: string; label: string }> = [];
    for (const f of ((activeFilters as any)?.data ?? [])) opts.push({ value: f.id, label: f.name });
    for (const f of (Array.isArray(retiredFilters) ? retiredFilters : [])) opts.push({ value: f.id, label: `${f.name} (retired)` });
    return opts.sort((a, b) => a.label.localeCompare(b.label));
  }, [activeFilters, retiredFilters]);
  const filterNameOf = (id: string) => (filterOpts.find(o => o.value === id)?.label ?? '').replace(/ \(retired\)$/, '');
  const replacementFields: EditFieldSpec[] = [
    { key: 'oldFilterId', label: 'Old filter', type: 'select', options: filterOpts, emptyOption: '-- keep current --' },
    { key: 'newFilterId', label: 'New filter', type: 'select', options: filterOpts, emptyOption: '-- keep current --' },
    { key: 'replacedAt', label: 'Replaced on', type: 'datetime' },
    { key: 'performedBy', label: 'Performed by', type: 'select', options: userOptions((usersData as any)?.data ?? [], 'username'), emptyOption: '-- keep current --' },
    { key: 'remarks', label: 'Remarks', type: 'textarea' },
  ];
  const saveReplacement = async (changed: Record<string, any>, reason: string, password?: string) => {
    const body: Record<string, any> = { ...changed, _changeReason: reason };
    for (const k of ['oldFilterId', 'newFilterId', 'performedBy']) if (body[k] === '') delete body[k];
    // The audit row stores the names beside the ids; keep both in step.
    if (body.oldFilterId) body.oldFilterName = filterNameOf(body.oldFilterId);
    if (body.newFilterId) body.newFilterName = filterNameOf(body.newFilterId);
    const url = `/api/super-admin/filter-data/replacements/${editRow.id}`;
    return password ? api.putWithReauth<any>(url, body, password) : api.put<any>(url, body);
  };

  const replacements = useMemo(() => {
    if (!Array.isArray(data)) return [];
    return data;
  }, [data]);

  // Stat tiles follow the Block / AHU scope but deliberately IGNORE the text
  // search — same rule as the tablet Status tiles (2026-07-17): a tile that
  // stays site-wide while the list is cascade-scoped is the bug that fix
  // removed, but folding the free-text search in would make the totals jump on
  // every keystroke.
  const scoped = useMemo(() => replacements.filter((r: any) => scope.matches(r)), [replacements, scope]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return scoped;
    return scoped.filter((r: any) => {
      return (r.oldFilterName ?? '').toLowerCase().includes(q) ||
        (r.newFilterName ?? '').toLowerCase().includes(q) ||
        (r.performedBy ?? '').toLowerCase().includes(q) ||
        (r.remarks ?? '').toLowerCase().includes(q) ||
        (r.ahuName ?? '').toLowerCase().includes(q) ||
        (r.blockName ?? '').toLowerCase().includes(q);
    });
  }, [scoped, search]);

  const stats = useMemo(() => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startOfWeek = startOfToday - 6 * 24 * 60 * 60 * 1000;
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    let today = 0, week = 0, month = 0;
    for (const r of scoped) {
      const t = r.replacedAt ? new Date(r.replacedAt).getTime() : 0;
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
  // report-labels config (key 'replacement-list'); both formats share one
  // head/rows builder so they never drift, and cover the full filtered set. ───
  const { labelsFor } = useReportLabels();
  const reportL = labelsFor('replacement-list');
  const reportHead = REPLACEMENT_REPORT_COLS.map(k => reportL.columns[k]);
  const reportSubtitle = reportL.subtitle || `Total: ${filtered.length} replacement${filtered.length === 1 ? '' : 's'}${scope.scopeLabel ? ` — ${scope.scopeLabel}` : ''}${search.trim() ? ` (filtered by "${search.trim()}")` : ''}`;
  // Phase 5C: replacement_list.export gate = ['REPLACEMENT_LIST_EXPORT'] — SAME as old isSuperAdmin||REPLACEMENT_LIST_EXPORT.
  const canExport = can('replacement_list.export');

  const [exporting, setExporting] = useState(false);
  const reportRows = (): string[][] => replacementReportRows(filtered, formatDate);

  const downloadReport = async () => {
    if (filtered.length === 0) { toast.error('Nothing to export', 'No replacements to include'); return; }
    if (filtered.length > exportLimit.maxRecords) { toast.error('Export too large', exportLimit.tooLargeMessage(filtered.length)); return; }
    setExporting(true);
    try {
      const report = await createReport({
        reportKey: 'replacement-list',
        title: reportL.title,
        subtitle: reportSubtitle,
        orientation: 'landscape',
        // The footer reads "Printed Date & Time": the time too (2026-12-01).
        formatDateTime,
      });
      // Remarks gets the room: it is printed in full.
      report.addTable({ head: reportHead, body: reportRows(), columnStyles: { 0: { halign: 'center', cellWidth: 14 }, 6: { cellWidth: 75 } } });
      const signed = await requireExportReauth(reauth, { reportType: 'Replacement List', format: 'PDF', recordCount: filtered.length, search: search.trim() || undefined, filters: { ...scope.exportFilters, Search: search.trim() } }, toast.warning);
      await report.save(`${downloadName('replacement-list')}.pdf`, signed);
    } catch (e: any) {
      // A dismissed password prompt means "no export", not a failure (C-05).
      if (isReauthCancelled(e)) return;
      toast.error('Export failed', e?.message ?? 'Could not generate the PDF report');
    } finally {
      setExporting(false);
    }
  };

  const downloadExcel = async () => {
    if (filtered.length === 0) { toast.error('Nothing to export', 'No replacements to include'); return; }
    if (filtered.length > exportLimit.maxRecords) { toast.error('Export too large', exportLimit.tooLargeMessage(filtered.length)); return; }
    try {
      const signed = await requireExportReauth(reauth, { reportType: 'Replacement List', format: 'Excel', recordCount: filtered.length, search: search.trim() || undefined, filters: { ...scope.exportFilters, Search: search.trim() } }, toast.warning);
      await exportToExcel({ filename: 'replacement-list', sheetName: 'Replacements', head: reportHead, rows: reportRows(), copy: signed });
    } catch (e: any) {
      // A dismissed password prompt means "no export", not a failure (C-05).
      if (isReauthCancelled(e)) return;
      toast.error('Export failed', e?.message ?? 'Could not generate the Excel file');
    }
  };

  return (
    <div>
      <ReauthPrompt reauth={reauth} actionLabel="Export report" />
      {/* ─── List | Schedule toggle ─── */}
      <div className="px-6 pt-6">
        <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 shadow-sm">
          {canList && (
            <button onClick={() => setView('list')}
              className={`px-4 py-1.5 rounded-lg text-sm font-semibold transition-colors ${view === 'list' ? 'bg-cyan-600 text-white shadow-sm' : 'text-slate-500 hover:bg-slate-100'}`}>
              Replacement List
            </button>
          )}
          {canSchedule && (
            <button onClick={() => setView('schedule')}
              className={`px-4 py-1.5 rounded-lg text-sm font-semibold transition-colors ${view === 'schedule' ? 'bg-cyan-600 text-white shadow-sm' : 'text-slate-500 hover:bg-slate-100'}`}>
              Replacement Schedule
            </button>
          )}
        </div>
      </div>

      {!userKnown ? null : view === 'schedule' || !canList ? <ReplacementSchedulePage /> : (
      <div className="p-6 space-y-6">
      {/* ─── Header ─── */}
      <PageHeader
        title="Replacement List"
        subtitle="History of filters swapped out and replaced with new assets"
        icon={<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />}
      />

      {/* ─── Stat Cards ─── */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <StatCard label="Total Replacements" value={failed ? '—' : stats.total} icon={
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
        } />
        <StatCard label="This Month" value={failed ? '—' : stats.month} iconBg="bg-amber-50" iconColor="text-amber-600" icon={
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
        } />
        <StatCard label="This Week" value={failed ? '—' : stats.week} iconBg="bg-brand-50" iconColor="text-brand-700" icon={
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
        } />
        <StatCard label="Today" value={failed ? '—' : stats.today} iconBg="bg-emerald-50" iconColor="text-emerald-600" icon={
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
            placeholder="Search by filter, AHU, block, performer, or remarks..."
            className="h-auto py-2.5 pl-10"
          />
        </div>
        <BlockAhuFilter scope={scope} onChange={() => setPage(1)} />
        {/* OQ-16: rendered through ExportMenu so the role-wise Export Options
            matrix ("PDF only", "Excel only", "None") applies here as on every
            other report page. The page-level can() check still gates it. */}
        {canExport && filtered.length > 0 && (
        <div className="ml-auto shrink-0">
          <ExportMenu surface="replacement-list" onExportPdf={downloadReport} onExportExcel={downloadExcel} busy={exporting}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-brand-600 text-white text-sm font-semibold hover:bg-brand-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors shadow-sm" />
        </div>
        )}
      </div>

      {/* ─── Table / States ─── */}
      {failed ? (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs">
          <LoadError error={failed} onRetry={() => reload()} what="the replacement list" />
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
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
              </svg>
            </div>
            <p className="text-slate-700 font-semibold">{search || scope.isActive ? 'No matching replacements' : 'No replacements yet'}</p>
            <p className="text-sm text-slate-400 mt-1">
              {search || scope.isActive ? 'Try a different search term or widen the Block / AHU selection' : 'Filter replacements will appear here'}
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
                  <th className="text-left h-10 px-4 text-xs font-semibold text-slate-600 whitespace-nowrap">Old Filter ID</th>
                  <th className="text-left h-10 px-4 text-xs font-semibold text-slate-600 whitespace-nowrap">New Filter ID</th>
                  <th className="text-left h-10 px-4 text-xs font-semibold text-slate-600 whitespace-nowrap">Replaced On</th>
                  <th className="text-left h-10 px-4 text-xs font-semibold text-slate-600 whitespace-nowrap">Performed By</th>
                  <th className="text-left h-10 px-4 text-xs font-semibold text-slate-600 whitespace-nowrap">Remarks</th>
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
                      <span className="inline-flex items-center gap-1.5 text-sm px-3 py-1.5 rounded-lg bg-rose-50 text-rose-700 border border-rose-100 font-semibold whitespace-nowrap">
                        <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
                        {r.oldFilterName ?? '—'}
                      </span>
                    </td>
                    <td className="px-4 py-2.5">
                      <span className="inline-flex items-center gap-1.5 text-sm px-3 py-1.5 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-100 font-semibold whitespace-nowrap">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                        {r.newFilterName ?? '—'}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-sm text-slate-600">
                      {r.replacedAt ? formatDate(r.replacedAt) : '—'}
                    </td>
                    <td className="px-4 py-2.5">
                      {r.performedBy ? (
                        <div className="flex items-center gap-2">
                          <div className="w-7 h-7 rounded-full bg-brand-50 flex items-center justify-center text-xs font-bold text-brand-700 shrink-0">
                            {getInitials(r.performedBy)}
                          </div>
                          <span className="text-sm text-slate-700 font-medium">
                            {r.performedBy}
                            {/* LOG-08: keyed in or changed by hand (never who did it). */}
                            {manualRecordNote(r.manualRecord) && (
                              <span className="block whitespace-nowrap text-[11px] font-medium text-amber-700" data-testid="manual-record-note">{manualRecordNote(r.manualRecord)}</span>
                            )}
                          </span>
                        </div>
                      ) : <span className="text-xs text-slate-300">—</span>}
                    </td>
                    {/* In full, wrapped (2026-12-01): truncate + title was hover-only,
                        and a tablet has no hover. */}
                    <td className="px-4 py-2.5 text-sm text-slate-500 min-w-[12rem] max-w-md">
                      {r.remarks?.trim()
                        ? <span className="block whitespace-pre-wrap break-words">{r.remarks}</span>
                        : <span className="text-slate-300">—</span>}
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
          title={`Edit replacement - ${editRow.oldFilterName ?? ''} → ${editRow.newFilterName ?? ''}`}
          chainWarning
          fields={replacementFields}
          initial={{ oldFilterId: editRow.oldFilterId ?? '', newFilterId: editRow.newFilterId ?? '', replacedAt: editRow.replacedAt ?? '', performedBy: editRow.performedBy ?? '', remarks: editRow.remarks ?? '' }}
          onSave={saveReplacement}
          onSaved={() => { toast.success('Replacement record updated', 'Recorded in the audit trail'); mutate('/api/filters/replacements'); }}
          onClose={() => setEditRow(null)}
        />
      )}
      </div>
      )}
    </div>
  );
}

// ─── Local Helpers ────────────────────────────────────────

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).slice(0, 2);
  return parts.map(p => p[0]?.toUpperCase() ?? '').join('') || '?';
}
