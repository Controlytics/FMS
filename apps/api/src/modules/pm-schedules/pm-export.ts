/**
 * PM Schedule export → .xlsx. One row per schedule entry with the full workflow
 * trail (uploaded / reviewed / approved + ids + timestamps) so an inspector can
 * see who did what. PDF export is built client-side via pdf-report.ts.
 */
import ExcelJS from 'exceljs';
import type { RequestContext } from '../../types/context.js';
import { prisma } from '../../lib/prisma.js';
import { checkPmEnabled, pmVisitMonth } from './pm-shared.js';
import { neutralizeRow } from '../../lib/spreadsheet-safe.js';
import { getDatetimeConfig, formatDateTimeWith } from '../../lib/format-datetime.js';
import { formatDateColumnWith } from '../../lib/format-date-column.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const STATUS_LABEL: Record<string, string> = {
  PENDING: 'Pending', PENDING_REVIEW: 'To Review', PENDING_APPROVAL: 'To Approve',
  APPROVED: 'Approved', REJECTED: 'Rejected',
};
/**
 * Which column each stored remark belongs in. `approvalRemarks` holds the
 * APPROVER's comment on an approved entry but the REJECTION reason on a rejected
 * one (a rejection at review writes it there too: pm-approval.ts
 * rejectionUpdate), so it is split by status rather than shown under one name.
 * `reviewRemarks` is the reviewer's own remark. Shared by the replacement export.
 */
export function pmRemarkColumns(e: { approvalStatus: string; reviewRemarks?: string | null; approvalRemarks?: string | null }) {
  const rejected = e.approvalStatus === 'REJECTED';
  return {
    reviewRemarks: e.reviewRemarks ?? '',
    approvalRemarks: rejected ? '' : (e.approvalRemarks ?? ''),
    rejectionRemarks: rejected ? (e.approvalRemarks ?? '') : '',
  };
}

export async function exportEntriesXlsx(_ctx: RequestContext, year: number): Promise<Buffer> {
  await checkPmEnabled();
  // Dates in the configured format + timezone (Config → Date & Time), not raw
  // UTC ISO — the sheet must read like the page it was exported from.
  const dtCfg = await getDatetimeConfig();
  // planned / window are DATE columns: their own calendar day in every zone
  // (2026-12-02); the review / approval / write-off times are instants.
  const fmt = (d: Date | null | undefined) => formatDateColumnWith(dtCfg, d);
  const fmtDT = (d: Date | null | undefined) => formatDateTimeWith(dtCfg, d);

  const entries = await prisma.pmScheduleEntry.findMany({
    where: { schedule: { status: 'ACTIVE', year } },
    include: { schedule: true },
    orderBy: [{ plannedDate: 'asc' }],
  });
  const entityIds = [...new Set(entries.map((e: any) => e.schedule?.entityId).filter(Boolean))] as string[];
  const ahus = entityIds.length > 0
    ? await prisma.assetInstance.findMany({ where: { id: { in: entityIds } }, select: { id: true, name: true } })
    : [];
  const ahuMap = new Map(ahus.map(a => [a.id, a.name]));

  const wb = new ExcelJS.Workbook();
  wb.creator = 'DigiLog';
  const ws = wb.addWorksheet(`PM Schedule ${year}`);
  ws.columns = [
    { header: 'S.No', key: 'sno', width: 6 },
    { header: 'AHU', key: 'ahu', width: 26 },
    { header: 'Month', key: 'month', width: 8 },
    { header: 'Planned Date', key: 'planned', width: 14 },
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
    { header: 'Rejected At', key: 'rejectedAt', width: 18 },
    { header: 'Reject Stage', key: 'rejStage', width: 12 },
    // Separate columns (2026-12-01): one "Remarks" column showed the approval
    // remarks and HID the review remarks whenever both existed.
    { header: 'Review Remarks', key: 'reviewRemarks', width: 40 },
    { header: 'Approval Remarks', key: 'approvalRemarks', width: 40 },
    { header: 'Rejection Remarks', key: 'rejectionRemarks', width: 40 },
    { header: 'Not Performed - Reason', key: 'skipReason', width: 40 },
    { header: 'Not Performed - By', key: 'skippedBy', width: 20 },
    { header: 'Not Performed - At', key: 'skippedAt', width: 18 },
  ];
  ws.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
  ws.views = [{ state: 'frozen', ySplit: 1 }];

  entries.forEach((e: any, i: number) => {
    ws.addRow(neutralizeRow({
      sno: i + 1,
      ahu: ahuMap.get(e.schedule?.entityId) ?? '?',
      month: MONTHS[pmVisitMonth(e.plannedDate) - 1],
      planned: fmt(e.plannedDate),
      tol: e.toleranceDays,
      ws: fmt(e.windowStart),
      we: fmt(e.windowEnd),
      status: STATUS_LABEL[e.approvalStatus] ?? e.approvalStatus,
      uploadedBy: e.submittedByName ?? '',
      reviewedBy: e.reviewedByName ?? '',
      reviewedAt: fmtDT(e.reviewedAt),
      approvedBy: e.approvedByName ?? '',
      approvedAt: fmtDT(e.approvedAt),
      rejectedBy: e.rejectedByName ?? '',
      rejectedAt: fmtDT(e.rejectedAt),
      rejStage: e.rejectionStage ?? '',
      ...pmRemarkColumns(e),
      skipReason: e.skipReason ?? '',
      skippedBy: e.skippedByName ?? '',
      skippedAt: fmtDT(e.skippedAt),
    }));
  });

  return Buffer.from(await wb.xlsx.writeBuffer());
}
