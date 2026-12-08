/**
 * Pieces shared by the request -> approve pages (AHU ON / OFF and FCR, operator
 * 2026-12-01, tasks/AHU-ONOFF-AND-FCR-PLAN.md): the status chip, the remarks
 * dialog every request and decision goes through, the "who may request /
 * approve" rule, the page's selects / tabs, and the history export.
 *
 * Remarks are mandatory everywhere (THE remarks rule, @digilog/shared remarks.ts):
 * the confirm button stays disabled until RemarksField's rule is met, never a
 * toast-only check.
 */
import { useEffect, useState, type MutableRefObject, type ReactNode } from 'react';
import type { ReportExportName } from '@digilog/shared';
import { Dialog, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { RemarksField, isRemarkValid } from '@/components/ui/remarks-field';
import { api } from '@/lib/api-client';
import { createReport } from '@/lib/pdf-report';
import { exportToExcel } from '@/lib/excel-export';
import { downloadName } from '@/lib/download-name';
import { requireExportReauth, isReauthCancelled, type ReportExportFilters } from '@/lib/report-export-log';
import type { useReauth } from '@/hooks/use-reauth';
import type { useToast } from '@/hooks/use-toast';
import type { ExportLimit } from '@/hooks/use-export-limit';

export type RequestStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'COMPLETED';

/** Semantic colours: amber = waiting, emerald = approved / done, red = refused. */
export const REQUEST_STATUS: Record<RequestStatus, { label: string; cls: string; dot: string }> = {
  PENDING: { label: 'Under review', cls: 'bg-amber-50 text-amber-700 border-amber-200', dot: 'bg-amber-500' },
  APPROVED: { label: 'Approved', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200', dot: 'bg-emerald-500' },
  REJECTED: { label: 'Rejected', cls: 'bg-red-50 text-red-700 border-red-200', dot: 'bg-red-500' },
  COMPLETED: { label: 'Completed', cls: 'bg-emerald-50 text-emerald-800 border-emerald-300', dot: 'bg-emerald-700' },
};

export function requestStatusLabel(status: string | null | undefined): string {
  return REQUEST_STATUS[status as RequestStatus]?.label ?? (status || '-');
}

export function RequestStatusChip({ status, labelOverride }: { status: string; labelOverride?: string }) {
  const sc = REQUEST_STATUS[status as RequestStatus];
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold whitespace-nowrap ${sc?.cls ?? 'bg-slate-50 text-slate-600 border-slate-200'}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${sc?.dot ?? 'bg-slate-400'}`} />
      {labelOverride ?? sc?.label ?? status}
    </span>
  );
}

/**
 * Who may request / approve: the page permission (useCan on the tree node) AND
 * the role configured on Config -> Role Assignments. An empty role list means
 * Super Admin only; a Super Admin always may.
 */
export function workflowRoleAllows(role: string | null | undefined, configured: string[] | null | undefined): boolean {
  if (role === 'SUPER_ADMIN') return true;
  if (!role || !Array.isArray(configured) || configured.length === 0) return false;
  return configured.includes(role);
}

/** Who raised a request is the signed-in user (the server refuses deciding it too). */
export function isOwnRequest(requestedBy: string | null | undefined, user: { id?: string; username?: string } | null | undefined): boolean {
  if (!requestedBy || !user) return false;
  return requestedBy === user.id || requestedBy === user.username;
}

export interface RemarksActionDialogProps {
  open: boolean;
  title: string;
  /** What the action covers (the selected AHUs / filters / requests). */
  children?: ReactNode;
  remarksLabel?: string;
  confirmLabel: string;
  confirmVariant?: 'default' | 'destructive' | 'success';
  busy?: boolean;
  /** Extra condition on the confirm button (e.g. nothing eligible selected). */
  confirmDisabled?: boolean;
  onConfirm: (remarks: string) => void;
  onClose: () => void;
}

/** The dialog every request and decision goes through: what it covers + mandatory remarks. */
export function RemarksActionDialog({
  open, title, children, remarksLabel = 'Remarks', confirmLabel, confirmVariant = 'default', busy, confirmDisabled, onConfirm, onClose,
}: RemarksActionDialogProps) {
  const [remarks, setRemarks] = useState('');
  useEffect(() => { if (open) setRemarks(''); }, [open]);
  const ok = isRemarkValid(remarks, 'remark');
  return (
    <Dialog open={open} onClose={busy ? () => {} : onClose} className="max-w-xl">
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
      </DialogHeader>
      <div className="space-y-3 text-sm text-slate-700">{children}</div>
      <RemarksField
        value={remarks}
        onChange={setRemarks}
        label={remarksLabel}
        kind="remark"
        rows={3}
        autoFocus
        testId="workflow-remarks"
      />
      <DialogFooter>
        <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button
          variant={confirmVariant}
          disabled={!ok || busy || confirmDisabled}
          onClick={() => onConfirm(remarks.trim())}
        >
          {busy ? 'Working…' : confirmLabel}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

// ── page furniture ──────────────────────────────────────────────────────────
/** Checkbox sized for the tablet (44px rule needs a bigger box under coarse pointers). */
export const CHECKBOX_CLS = 'h-4 w-4 rounded border-slate-300 text-brand-700 focus:ring-brand-600/15 [@media(pointer:coarse)]:h-6 [@media(pointer:coarse)]:w-6';

/** An array body, or the `items` / `data` of a list envelope. */
export function rowsOf<T>(d: unknown): T[] {
  if (Array.isArray(d)) return d as T[];
  const o = d as { items?: T[]; data?: T[] } | null | undefined;
  return o?.items ?? o?.data ?? [];
}

/** Distinct [id, name] pairs, sorted by name; rows without an id are dropped. */
export function uniqueOptions(pairs: Array<[string | null | undefined, string | null | undefined]>): Array<[string, string]> {
  const m = new Map<string, string>();
  for (const [id, name] of pairs) if (id && !m.has(id)) m.set(id, name ?? id);
  return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1], undefined, { numeric: true }));
}

export function LabeledSelect({ id, label, value, onChange, options, allLabel, disabled }: {
  id: string; label: string; value: string; onChange: (v: string) => void; options: Array<[string, string]>; allLabel: string; disabled?: boolean;
}) {
  return (
    <div className="min-w-[9rem] flex-1 sm:flex-none">
      <label htmlFor={id} className="mb-1 block text-xs font-semibold text-slate-500">{label}</label>
      <Select id={id} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} className="h-10 text-[13px] [@media(pointer:coarse)]:h-11">
        <option value="">{allLabel}</option>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </Select>
    </div>
  );
}

export function TabBar<K extends string>({ tabs, value, onChange, label }: {
  tabs: ReadonlyArray<readonly [K, string]>; value: K; onChange: (k: K) => void; label: string;
}) {
  return (
    <div role="tablist" aria-label={label} className="inline-flex rounded-xl border border-slate-200 bg-white p-1 shadow-xs">
      {tabs.map(([k, text]) => (
        <button
          key={k}
          type="button"
          role="tab"
          aria-selected={value === k}
          onClick={() => onChange(k)}
          className={`h-9 rounded-lg px-4 text-sm font-semibold transition-colors [@media(pointer:coarse)]:h-11 ${value === k ? 'bg-brand-600 text-white shadow-xs' : 'text-slate-500 hover:bg-slate-100'}`}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

/** A one-of-N button group: the status filter of a requests list ('' = every status), or a mode switch. */
export function StatusFilter({ options, value, onChange, label = 'Request status' }: {
  options: ReadonlyArray<readonly [string, string]>; value: string; onChange: (v: string) => void; label?: string;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1">
      {options.map(([k, text]) => (
        <button key={k || 'ALL'} type="button" aria-pressed={value === k} onClick={() => onChange(k)}
          className={`h-8 rounded-lg px-3 text-[13px] font-semibold [@media(pointer:coarse)]:h-11 ${value === k ? 'bg-white text-brand-700 shadow-xs' : 'text-slate-500 hover:text-slate-700'}`}>
          {text}
        </button>
      ))}
    </div>
  );
}

type Named = string | { name?: string | null; filterName?: string | null; ahuName?: string | null } | null | undefined;
type RefusalDetails = { ahus?: Named[]; filters?: Named[]; open?: Named[] };
const nameOf = (x: Named) => (typeof x === 'string' ? x : x?.name ?? x?.filterName ?? x?.ahuName ?? null);

/**
 * A refusal's message plus the names the server lists in `details` (`ahus`,
 * `filters`, FCR_ALREADY_OPEN's `open`). api-client carries a response's
 * `details` as `connectionInfo` (apiErrorFromResponse); a raw body (a re-auth
 * path) still has `details`.
 */
export function refusalText(e: unknown, fallback: string): string {
  const err = e as { message?: string; details?: RefusalDetails; connectionInfo?: RefusalDetails } | null;
  const d = err?.details ?? err?.connectionInfo;
  const message = err?.message || fallback;
  // A name the message already carries is not repeated (FCR_ALREADY_OPEN names
  // them in both places).
  const named = [...new Set([...(d?.ahus ?? []), ...(d?.filters ?? []), ...(d?.open ?? [])].map(nameOf).filter((n): n is string => !!n))]
    .filter((n) => !message.includes(n));
  return `${message}${named.length ? ` (${named.join(', ')})` : ''}`;
}

/** The largest `limit` the request lists accept (fcr: 1–500, SCHEDULES 2026-12-01). */
export const LIST_LIMIT_MAX = 500;

/** Query string of a requests list: status, period, page. */
export function requestsQuery(base: string, o: { status?: string; from?: string; to?: string; page: number; limit: number }): string {
  const q = new URLSearchParams({ page: String(o.page), limit: String(o.limit) });
  if (o.status) q.set('status', o.status);
  if (o.from) q.set('from', o.from);
  if (o.to) q.set('to', o.to);
  return `${base}?${q}`;
}

/**
 * Every row of a requests list for an export, page by page. Follows the
 * server's own `total`, so a server that caps `limit` still yields every row;
 * refuses (null) above the configured export limit instead of truncating.
 */
export async function loadAllRequests<T>(
  base: string,
  filters: { status?: string; from?: string; to?: string },
  maxRecords: number,
): Promise<{ rows: T[]; tooMany: number | null }> {
  const pageSize = LIST_LIMIT_MAX;
  const rows: T[] = [];
  for (let page = 1; page <= 10000; page++) {
    const res = await api.get<{ items?: T[]; data?: T[]; total?: number }>(requestsQuery(base, { ...filters, page, limit: pageSize }));
    const got = rowsOf<T>(res);
    const total = typeof res?.total === 'number' ? res.total : null;
    if (total !== null && total > maxRecords) return { rows: [], tooMany: total };
    rows.push(...got);
    if (rows.length > maxRecords) return { rows: [], tooMany: rows.length };
    if (got.length === 0 || total === null || rows.length >= total) break;
  }
  return { rows, tooMany: null };
}

export interface RequestHistoryExportOptions<T> {
  reportName: ReportExportName;
  reportKey: string;
  fileBase: string;
  sheetName: string;
  title: string;
  /** Subtitle when the report has no configured one. */
  subtitle: (count: number) => string;
  head: string[];
  toRows: (items: T[]) => string[][];
  columnStyles?: Record<number, unknown>;
  listBase: string;
  filters: { status?: string; from?: string; to?: string };
  period: string;
  exportFilters: ReportExportFilters;
  exportLimit: ExportLimit;
  reauth: ReturnType<typeof useReauth>;
  toast: ReturnType<typeof useToast>['toast'];
  formatDateTime: (s: string) => string;
}

/**
 * PDF / Excel of a request history: loads every matching row, builds the file,
 * then signs (the report-export audit row) and only then saves it, so a build
 * failure leaves no audit row and a refused signature leaves no file.
 */
export function useRequestHistoryExport<T>(o: RequestHistoryExportOptions<T>) {
  const [exporting, setExporting] = useState(false);
  const load = async (): Promise<T[] | null> => {
    const { rows, tooMany } = await loadAllRequests<T>(o.listBase, o.filters, o.exportLimit.maxRecords);
    if (tooMany !== null) { o.toast.error('Export too large', o.exportLimit.tooLargeMessage(tooMany)); return null; }
    if (rows.length === 0) { o.toast.error('Nothing to export', 'No requests match this selection.'); return null; }
    return rows;
  };
  const sign = (format: 'PDF' | 'Excel', count: number) => requireExportReauth(
    o.reauth,
    { reportType: o.reportName, format, recordCount: count, period: o.period, startDate: o.filters.from, endDate: o.filters.to, filters: o.exportFilters },
    o.toast.warning,
  );
  const run = async (format: 'PDF' | 'Excel') => {
    setExporting(true);
    try {
      const all = await load();
      if (!all) return;
      const body = o.toRows(all);
      if (format === 'PDF') {
        const report = await createReport({ reportKey: o.reportKey, title: o.title, subtitle: o.subtitle(all.length), orientation: 'landscape', formatDateTime: o.formatDateTime });
        report.addTable({ head: o.head, body, columnStyles: o.columnStyles as Record<number, any> | undefined });
        const signed = await sign('PDF', all.length);
        await report.save(`${downloadName(o.fileBase)}.pdf`, signed);
      } else {
        const signed = await sign('Excel', all.length);
        await exportToExcel({ filename: downloadName(o.fileBase), sheetName: o.sheetName, head: o.head, rows: body, copy: signed });
      }
    } catch (e: any) {
      if (!isReauthCancelled(e)) o.toast.error('Export failed', e?.message ?? `Could not generate the ${format === 'PDF' ? 'PDF' : 'Excel file'}.`);
    } finally {
      setExporting(false);
    }
  };
  return { exporting, exportPdf: () => run('PDF'), exportExcel: () => run('Excel') };
}

export const EXPORT_BUTTON_CLS = 'inline-flex h-10 items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 [@media(pointer:coarse)]:h-11';

/**
 * Android back on the tablet (the /m wrapper renders these pages as they are,
 * like Stage Approvals): the wrapper owns the back button, the page owns its
 * dialogs. A page publishes "close my topmost overlay" here; it returns true
 * when it closed something (or a signed request is in flight and back must not
 * abandon it), false when nothing was open and the wrapper may go Home.
 */
export type OverlayBackRef = MutableRefObject<(() => boolean) | null>;

/**
 * Publishes `close` into `ref` after every render (so it always sees current
 * state) and clears it on unmount. Done in effects, not during render: React
 * runs the unmount cleanups of a commit before its new effects, so a tab switch
 * cannot have the old view's cleanup wipe the new view's function.
 */
export function usePublishBack(ref: OverlayBackRef | null | undefined, close: () => boolean): void {
  useEffect(() => { if (ref) ref.current = close; });
  useEffect(() => () => { if (ref) ref.current = null; }, [ref]);
}
