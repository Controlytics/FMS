/** Replacement Schedule export → .xlsx with the upload/review/approve trail. */
import ExcelJS from 'exceljs';
import { prisma } from '../../lib/prisma.js';
import { neutralizeRow } from '../../lib/spreadsheet-safe.js';
import { getDatetimeConfig, formatDateTimeWith } from '../../lib/format-datetime.js';
import { formatDateColumnWith } from '../../lib/format-date-column.js';
import { evaluateEntries, EXECUTION_SELECT, withExecutionFilterNames } from './service.js';
import { pmRemarkColumns } from '../pm-schedules/pm-export.js';

const STATUS_LABEL: Record<string, string> = {
  PENDING: 'Pending', PENDING_REVIEW: 'To Review', PENDING_APPROVAL: 'To Approve',
  APPROVED: 'Approved', REJECTED: 'Rejected',
};

export async function exportEntriesXlsx(): Promise<Buffer> {
  // Dates in the configured format + timezone (Config → Date & Time), not raw
  // UTC ISO — the sheet must read like the page it was exported from.
  const dtCfg = await getDatetimeConfig();
  // Schedule date and window are DATE columns: their own calendar day in every
  // zone (2026-12-02; read as instants they were a day early west of UTC). The
  // review / approval / execution times are instants (fmtDT).
  const fmt = (d: Date | null | undefined) => formatDateColumnWith(dtCfg, d);
  const fmtDT = (d: Date | null | undefined) => formatDateTimeWith(dtCfg, d);
  const entries = await prisma.replacementScheduleEntry.findMany({
    include: { schedule: true, executions: { orderBy: { performedAt: 'asc' }, select: EXECUTION_SELECT } },
    orderBy: [{ scheduleDate: 'asc' }, { slNo: 'asc' }],
  });
  // Execution remarks (2026-12-01): each replacement done against the row, named
  // by the filter it replaced — "AHU-1/F03 (operator1, 02/12/2026): reason".
  const named = await withExecutionFilterNames(entries.flatMap((e) => e.executions));
  const namedById = new Map(named.map((x) => [x.id, x]));
  const executionRemarks = (e: (typeof entries)[number]) => e.executions
    .map((x) => {
      const n = namedById.get(x.id);
      const who = [x.performedByName, fmtDT(x.performedAt)].filter(Boolean).join(', ');
      return `${n?.oldFilterName ?? 'Filter'}${who ? ` (${who})` : ''}: ${x.remarks?.trim() || '-'}`;
    })
    .join('\n');
  // Qty / Replaced are the row's values today (the task rule, evaluateEntries):
  // the page shows the same. The uploaded Qty stays beside it as the record.
  const progress = await evaluateEntries(entries);

  const wb = new ExcelJS.Workbook();
  wb.creator = 'DigiLog';
  const ws = wb.addWorksheet('Replacement Schedule');
  ws.columns = [
    { header: 'S.No', key: 'sno', width: 6 },
    { header: 'AHU', key: 'ahu', width: 24 },
    { header: 'Micron', key: 'micron', width: 12 },
    { header: 'Filter Dimensions', key: 'size', width: 18 },
    { header: 'Qty', key: 'qty', width: 6 },
    { header: 'Uploaded Qty', key: 'uploadedQty', width: 12 },
    { header: 'Replaced', key: 'replaced', width: 9 },
    { header: 'Schedule Date', key: 'date', width: 14 },
    { header: 'Tolerance (days)', key: 'tol', width: 14 },
    { header: 'Window Start', key: 'ws', width: 14 },
    { header: 'Window End', key: 'we', width: 14 },
    { header: 'Status', key: 'status', width: 12 },
    { header: 'Uploaded By', key: 'uploadedBy', width: 20 },
    { header: 'Reviewed By', key: 'reviewedBy', width: 20 },
    { header: 'Reviewed At', key: 'reviewedAt', width: 18 },
    { header: 'Approved By', key: 'approvedBy', width: 20 },
    { header: 'Approved At', key: 'approvedAt', width: 18 },
    { header: 'Rejected By', key: 'rejectedBy', width: 20 },
    { header: 'Reject Stage', key: 'rejStage', width: 12 },
    // Separate columns (2026-12-01): one "Remarks" column hid the review remarks
    // behind the approval remarks, and the execution remarks were not exported.
    { header: 'Review Remarks', key: 'reviewRemarks', width: 40 },
    { header: 'Approval Remarks', key: 'approvalRemarks', width: 40 },
    { header: 'Rejection Remarks', key: 'rejectionRemarks', width: 40 },
    { header: 'Execution Remarks', key: 'executionRemarks', width: 60 },
  ];
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
  ws.views = [{ state: 'frozen', ySplit: 1 }];

  entries.forEach((e: any, i: number) => {
    ws.addRow(neutralizeRow({
      sno: e.slNo ?? i + 1,
      ahu: e.ahuName ?? '',
      micron: e.filterMicron ?? '',
      size: e.filterSize ?? '',
      qty: progress.get(e.id)?.currentQty ?? e.qty,
      uploadedQty: e.qty,
      replaced: progress.get(e.id)?.replacedFilterIds.length ?? 0,
      date: fmt(e.scheduleDate),
      tol: e.toleranceDays,
      ws: fmt(e.windowStart),
      we: fmt(e.windowEnd),
      status: STATUS_LABEL[e.approvalStatus] ?? e.approvalStatus,
      uploadedBy: e.submittedByName ?? e.schedule?.uploadedByName ?? '',
      reviewedBy: e.reviewedByName ?? '',
      reviewedAt: fmtDT(e.reviewedAt),
      approvedBy: e.approvedByName ?? '',
      approvedAt: fmtDT(e.approvedAt),
      rejectedBy: e.rejectedByName ?? '',
      rejStage: e.rejectionStage ?? '',
      ...pmRemarkColumns(e),
      executionRemarks: executionRemarks(e),
    }));
  });
  // The execution remarks are one line per replacement.
  ws.getColumn('executionRemarks').alignment = { wrapText: true, vertical: 'top' };

  return Buffer.from(await wb.xlsx.writeBuffer());
}
