import { useState } from 'react';
import useSWR from 'swr';
import { readableQnnMessage, qnnActionLabel } from '@/lib/qnn-message';
import { useDatetimeFormat } from '../../hooks/use-datetime-format';
import { createReport } from '../../lib/pdf-report';
import { exportToExcel } from '@/lib/excel-export';
import { requireExportReauth, isReauthCancelled } from '@/lib/report-export-log';
import { useExportLimit } from '@/hooks/use-export-limit';
import { ExportMenu } from '@/components/ExportMenu';
import { SendForReviewButton } from '@/components/SendForReviewButton';
import { api } from '../../lib/api-client';
import { ReportPageWrapper } from '@/components/report-page-wrapper';
import { useReportLabels } from '../../hooks/use-report-labels';
import { useToast } from '@/hooks/use-toast';
import { useReauth } from '@/hooks/use-reauth';
import { ReauthPrompt } from '@/components/reauth-prompt';
import { DateRangeFilter } from '@/components/ui/date-range-filter';
import { PageHeader } from '@/components/ui/page-header';
import { Pagination } from '@/components/ui/pagination';
import { usePaginationDefaults } from '@/hooks/use-pagination-config';
import { downloadName } from '@/lib/download-name';
import { LoadError, loadFailure } from '@/components/ui/load-error';
import { readAllForExport, pinOpenEnd } from '@/lib/paged-export';
import { ALL_ROWS } from '@/lib/page-size';
import { SuperAdminRecordEditDialog, SuperAdminEditButton, useIsSuperAdmin, userOptions, type EditFieldSpec } from '@/components/super-admin-record-edit';

const QNN_COLS = ['sNo', 'qnn', 'action', 'ahu', 'message', 'by', 'dateTime'];

type QnnRow = {
  id: string;
  qnn: string;
  action: string;
  ahuName: string | null;
  message: string | null;
  performedBy?: string | null;
  performedByName: string | null;
  createdAt: string;
};
const QNN_ACTIONS = ['UPLOAD', 'REVIEW', 'APPROVE', 'REJECT', 'RESUBMIT'];
type Resp = { data: QnnRow[]; total: number; page: number; limit: number; totalPages: number };


export function QualityNotificationsPage() {
  const { formatDateTime, formatDate, formatInputDate } = useDatetimeFormat();
  const { toast } = useToast();

  // Report exports are re-auth gated per report (Config → Action Re-auth → Reports), 2026-09-24.

  const reauth = useReauth();
  const exportLimit = useExportLimit();
  const { labelsFor } = useReportLabels();
  const L = labelsFor('quality-notifications');
  const headLabels = QNN_COLS.map((k) => L.columns[k]);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  // 2026-09-02: page size now comes from the app-wide Pagination Settings
  // config, like every other paged list, instead of a hard-coded 50.
  const { options: paginationOptions, defaultLimit } = usePaginationDefaults();
  // FOLLOWS the configured default until the operator picks a size: seeding state
  // from defaultLimit captured the pre-load fallback (20) on a cold load (2026-10-21, D6).
  const [perPageChoice, setPerPageChoice] = useState<number | null>(null);
  const perPage = perPageChoice ?? defaultLimit;
  const [downloading, setDownloading] = useState(false);
  const { data: vis } = useSWR<{ visible: boolean }>('/api/pm-schedules/qnn/visible');

  const reset = (fn: (v: string) => void) => (v: string) => { fn(v); setPage(1); };

  const buildQs = (limit: number, pg: number, toValue: string = to) => {
    const qs = new URLSearchParams();
    if (from) qs.set('from', from);
    if (toValue) qs.set('to', toValue); // bare: the API reads it as the whole local day (d195f84)
    qs.set('page', String(pg));
    qs.set('limit', String(limit));
    return qs.toString();
  };

  const { data, error, isLoading, mutate: refetch } = useSWR<Resp>(`/api/pm-schedules/qnn?${buildQs(perPage, page)}`);
  // A failed read is an error with Retry, never "No Quality Notifications" (2026-12-02, F-07).
  const failed = loadFailure(error, data);
  const rows = data?.data ?? [];
  const total = data?.total ?? 0;

  // SUPER_ADMIN edit of any column (2026-09-05).
  const isSuperAdmin = useIsSuperAdmin();
  const [editRow, setEditRow] = useState<QnnRow | null>(null);
  const { data: usersData } = useSWR<any>(isSuperAdmin ? `/api/users?page=1&limit=${ALL_ROWS}` : null);
  const qnnFields: EditFieldSpec[] = [
    { key: 'qnn', label: 'QNN', type: 'text', required: true, help: 'Must stay unique.' },
    { key: 'action', label: 'Action', type: 'select', required: true, options: (v) => (QNN_ACTIONS.includes(v.action) || !v.action ? QNN_ACTIONS : [v.action, ...QNN_ACTIONS]).map(a => ({ value: a, label: a })) },
    { key: 'ahuName', label: 'AHU', type: 'text' },
    { key: 'message', label: 'Message', type: 'textarea' },
    { key: 'performedBy', label: 'By', type: 'select', options: userOptions((usersData as any)?.data ?? [], 'id'), emptyOption: '-- nobody --' },
    { key: 'createdAt', label: 'Date & time', type: 'datetime', required: true },
  ];
  const saveQnn = async (changed: Record<string, any>, reason: string, password?: string) => {
    if (!editRow) return;
    const body: Record<string, any> = { ...changed, _changeReason: reason };
    const url = `/api/super-admin/data/quality-notifications/${editRow.id}`;
    return password ? api.putWithReauth<any>(url, body, password) : api.put<any>(url, body);
  };

  /**
   * Every matching notification, read in full (2026-12-02, F-21, lib/paged-export.ts): the
   * export read ONE page of 500 and printed the server's full total on it.
   * Refused on page 1's exact total when over the export limit; null = refused
   * (the toast is already shown).
   */
  const buildExport = async (): Promise<{ body: string[][]; period: string; total: number } | null> => {
    const pinnedTo = pinOpenEnd(to, from);
    const read = await readAllForExport<QnnRow>(
      (pg, size) => api.get<Resp>(`/api/pm-schedules/qnn?${buildQs(size, pg, pinnedTo)}`),
      exportLimit.maxRecords,
    );
    if (read.tooLarge) { toast.error('Export too large', exportLimit.tooLargeMessage(read.total)); return null; }
    // The From/To boxes hold whole DAYS (the query bounds them as local days):
    // shown as days in the configured format (formatInputDate). formatDateTime
    // on a bare day printed "05:30 AM" (UTC midnight) and a 23:59 nobody chose.
    const period = from || to
      ? `${from ? formatInputDate(from) : 'Start'} to ${to ? formatInputDate(to) : 'Now'}`
      : 'All Time';
    const body = read.rows.map((r, i) => [
      // The same plain-language text the table shows (lib/qnn-message.ts).
      String(i + 1), r.qnn, qnnActionLabel(r.action), r.ahuName ?? '-', readableQnnMessage(r.message, formatDate) || '-',
      r.performedByName ?? '-', formatDateTime(r.createdAt),
    ]);
    return { body, period, total: body.length };
  };

  const buildQnnReport = async () => {
    const r = await buildExport();
    if (!r) return null;
    const report = await createReport({ reportKey: 'quality-notifications',
      title: L.title,
      subtitle: L.subtitle || `Period: ${r.period}  |  Total: ${r.total} notification(s)`,
      // 2026-09-02 (operator request): matched to the RFID Track Record report —
      // A4 portrait at 9pt. The shared builder already gives every report the
      // thicker grid, unsplit rows, bold Printed By and centred page number.
      orientation: 'portrait',
      formatDateTime,
    });
    // Portrait gives 181mm of usable width; 7 columns spend 35mm of it on
    // horizontal padding. The six fixed-content columns below were sized to
    // their own longest value at 9pt, and the remainder went to Message, which
    // is free text and the right column to absorb the wrapping.
    report.addTable({
      head: headLabels,
      body: r.body,
      fontSize: 9,
      columnStyles: {
        0: { halign: 'center', cellWidth: 13 },  // S.No
        1: { cellWidth: 34 },                    // QNN — "QN-2026-000131"
        2: { cellWidth: 22 },                    // Action — APPROVE / REVIEW
        3: { cellWidth: 20 },                    // AHU
        // 39, not 40: these seven columns totalled 181mm against the 180mm a
        // portrait page actually gives (addTable passes no `margin`, so
        // autoTable's default applies and 181 reports "0.78 units width could
        // not fit page"). The millimetre comes off the free-text column, which
        // wraps anyway. 2026-09-03.
        4: { cellWidth: 39 },                    // Message — free text, wraps
        5: { cellWidth: 20 },                    // By
        6: { cellWidth: 32 },                    // Date & Time — "8/10/2026 17:43"
      },
    });
    return { report, count: r.body.length };
  };

  // C-05: requireExportReauth re-throws a dismissed password prompt as
  // REAUTH_CANCELLED. Uncaught, a cancel became an unhandled rejection, and a
  // real export failure surfaced only in the console. Cancel = no export, silent.
  const reportExportError = (e: unknown) => {
    if (isReauthCancelled(e)) return;
    toast.error('Export failed', (e as any)?.message ?? 'The export could not be completed.');
  };

  const exportPdf = async () => {
    setDownloading(true);
    try {
      const built = await buildQnnReport();
      if (!built) return;
      const signed = await requireExportReauth(reauth, { reportType: 'Quality Notifications', format: 'PDF', recordCount: built.count, filters: { From: from, To: to } }, toast.warning);
      await built.report.save(`${downloadName('quality-notifications')}.pdf`, signed);
    } catch (e) { reportExportError(e); } finally { setDownloading(false); }
  };

  const buildQnnSnapshot = async () => { const b = await buildQnnReport(); return b ? b.report.getSnapshot() : null; };

  const exportExcel = async () => {
    setDownloading(true);
    try {
      const r = await buildExport();
      if (!r) return;
      const signed = await requireExportReauth(reauth, { reportType: 'Quality Notifications', format: 'Excel', recordCount: r.body.length, filters: { From: from, To: to } }, toast.warning);
      // The local-time stamp the PDF uses (lib/download-name.ts), not the UTC day.
      await exportToExcel({ filename: downloadName('quality-notifications'), sheetName: 'QNN', head: headLabels, rows: r.body, copy: signed });
    } catch (e) { reportExportError(e); } finally { setDownloading(false); }
  };

  const inputCls = 'px-3 py-2 border border-slate-200 rounded-lg text-sm text-slate-700 bg-white focus:ring-3 focus:ring-brand-600/15 focus:border-brand-600';

  if (vis && !vis.visible) {
    return (
      <div className="flex items-center justify-center py-20 text-center">
        <div className="max-w-sm space-y-2">
          <h2 className="text-lg font-semibold text-slate-800">Access Denied</h2>
          <p className="text-sm text-slate-500">You don't have permission to view Quality Notifications.</p>
        </div>
      </div>
    );
  }

  // 2026-09-02 (operator request): report FOOTER dropped — its identity line
  // (logo + company + application name) and its record-count / "Page X of Y"
  // row both sat directly above this page's own pagination, which states the
  // same numbers. Matches the Audit Trail page. On-screen chrome only; exports
  // build their own.
  return (
    <ReportPageWrapper title={L.title} totalRecords={total} page={page} totalPages={data?.totalPages ?? 1} hideFooter>
      <ReauthPrompt reauth={reauth} actionLabel="Export report" />
      <div className="flex flex-col h-full">
        <div className="px-6 py-4 border-b border-slate-200 bg-white shrink-0">
          <PageHeader
            title={L.title}
            subtitle={L.subtitle || 'Quality Notifications (QNN) for PM schedules, replacement schedules and filters'}
            actions={total > 0 && (
                <>
                  <ExportMenu surface="qnn" onExportPdf={exportPdf} onExportExcel={exportExcel} busy={downloading}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-semibold text-white bg-cyan-600 hover:bg-cyan-700 transition-colors disabled:opacity-50" />
                  <SendForReviewButton buildSnapshot={buildQnnSnapshot}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-semibold text-slate-700 border border-slate-200 bg-white hover:bg-slate-50" />
                </>
            )}
          />
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <DateRangeFilter
              size="sm"
              from={from}
              to={to}
              onFromChange={reset(setFrom)}
              onToChange={reset(setTo)}
              fromAriaLabel="Quality notifications from date"
              toAriaLabel="Quality notifications to date"
            />
          </div>
        </div>
  
        <div className="flex-1 overflow-auto px-6 py-4">
          {failed ? (
            <LoadError error={failed} onRetry={() => refetch()} what="the quality notifications" />
          ) : isLoading ? (
            <div className="text-center text-slate-400 py-12">Loading…</div>
          ) : rows.length === 0 ? (
            <div className="text-center text-slate-400 py-12">No Quality Notifications found for these filters.</div>
          ) : (
            <table className="w-full text-sm">
              <thead className="sticky top-0 z-10 bg-slate-50">
                <tr>
                  {headLabels.map((h, i) => (
                    <th key={i} className="h-10 text-left px-4 text-xs font-semibold text-slate-600 whitespace-nowrap bg-slate-50">{h}</th>
                  ))}
                  {isSuperAdmin && <th className="h-10 text-right px-4 text-xs font-semibold text-slate-600 whitespace-nowrap bg-slate-50">Edit</th>}
                </tr>
              </thead>
              <tbody className="bg-white">
                {rows.map((r, idx) => (
                  <tr key={r.id} className="hover:bg-slate-50 transition-colors">
                    <td className="px-4 py-2.5 text-[13px] text-slate-400 font-medium text-center tabular-nums">{(page - 1) * perPage + idx + 1}</td>
                    <td className="px-4 py-2.5 text-[13px] font-semibold text-slate-800 font-mono whitespace-nowrap">{r.qnn}</td>
                    <td className="px-4 py-2.5 text-[13px] text-slate-700 whitespace-nowrap">{qnnActionLabel(r.action)}</td>
                    <td className="px-4 py-2.5 text-[13px] text-slate-600">{r.ahuName ?? <span className="text-slate-300">—</span>}</td>
                    <td className="px-4 py-2.5 text-[13px] text-slate-700 max-w-[420px] leading-snug">{r.message ? readableQnnMessage(r.message, formatDate) : <span className="text-slate-300">—</span>}</td>
                    <td className="px-4 py-2.5 text-[13px] text-slate-600 whitespace-nowrap">{r.performedByName ?? <span className="text-slate-300">—</span>}</td>
                    <td className="px-4 py-2.5 text-[13px] text-slate-600 whitespace-nowrap tabular-nums">{formatDateTime(r.createdAt)}</td>
                    {isSuperAdmin && <td className="px-4 py-2.5 text-right"><SuperAdminEditButton onClick={() => setEditRow(r)} /></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {/* 2026-09-02: was a hand-rolled Previous/Next bar — no page numbers, no
            rows-per-page, and a fixed page size of 50. Replaced with the shared
            control, whose own docblock calls it the "canonical app-wide
            pagination control. ONE style everywhere"; this page had drifted from
            it. Same component and props the Audit Trail page uses. */}
        {editRow && (
          <SuperAdminRecordEditDialog
            open
            title={`Edit ${editRow.qnn}`}
            fields={qnnFields}
            initial={{ qnn: editRow.qnn, action: editRow.action, ahuName: editRow.ahuName ?? '', message: editRow.message ?? '', performedBy: editRow.performedBy ?? '', createdAt: editRow.createdAt }}
            onSave={saveQnn}
            onSaved={() => { toast.success('Quality notification updated', 'Recorded in the audit trail'); refetch(); }}
            onClose={() => setEditRow(null)}
          />
        )}

        {total > 0 && (
          <div className="px-6 py-3 border-t border-slate-200 bg-white shrink-0">
            <Pagination
              page={page}
              pageSize={perPage}
              totalItems={total}
              onPageChange={setPage}
              onPageSizeChange={setPerPageChoice}
              pageSizeOptions={paginationOptions}
            />
          </div>
        )}
      </div>
    </ReportPageWrapper>
  );
}
