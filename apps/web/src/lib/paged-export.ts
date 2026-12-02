/**
 * Read EVERY row of a server-paged list for an export (2026-12-02, F-21).
 *
 * The RFID Track Record and Quality Notifications exports asked for one page of
 * 500 and printed `Total: <server total>` on it: a 2,000-row selection produced
 * a 500-row file that claimed 2,000. The export limit was also compared with the
 * 500 rows read, never the real total, so an oversized export was not refused.
 *
 * The rule:
 *   - a first, small read gives the exact `total`. Above the configured export
 *     limit (Config -> Export Limits, `useExportLimit`) the export is refused
 *     right there, before any row past the first page is fetched;
 *   - otherwise ONE more read asks for all `total` rows at once (both lists
 *     accept any limit, operator decision 2026-09-04). Not page after page:
 *     LIMIT/OFFSET pages over a sort key with ties (the QNN list orders by
 *     `createdAt` only, and one upload writes its QNNs in one transaction, one
 *     `now()`) can repeat a row on two pages and skip another;
 *   - the caller pins an open-ended range to the moment the export starts
 *     (`pinOpenEnd`), so rows written between the two reads are not counted in.
 * A server that sends no total is paged until a short page (no endpoint that
 * uses this does; it is the safe fallback, and the limit still applies).
 */
export const EXPORT_READ_PAGE_SIZE = 200;

export interface ExportPage<T> {
  data?: T[];
  total?: number;
}

export type PagedExportRead<T> =
  /** More rows match than the export limit allows: refused, nothing else was read. */
  | { tooLarge: true; total: number }
  | { tooLarge: false; rows: T[]; total: number };

export async function readAllForExport<T>(
  fetchPage: (page: number, pageSize: number) => Promise<ExportPage<T> | null | undefined>,
  maxRecords: number,
  pageSize = EXPORT_READ_PAGE_SIZE,
): Promise<PagedExportRead<T>> {
  const first = await fetchPage(1, pageSize);
  const firstRows = first?.data ?? [];
  if (typeof first?.total === 'number') {
    const total = first.total;
    if (total > maxRecords) return { tooLarge: true, total };
    // Everything already arrived (or the server sent a short page: it has no more).
    if (firstRows.length >= total || firstRows.length < pageSize) return { tooLarge: false, rows: firstRows, total };
    const all = await fetchPage(1, total);
    return { tooLarge: false, rows: all?.data ?? [], total };
  }
  // No total: count what arrives, page by page, and stop at the limit.
  const rows: T[] = [...firstRows];
  if (rows.length > maxRecords) return { tooLarge: true, total: rows.length };
  for (let page = 2, batch = firstRows; batch.length === pageSize && batch.length > 0; page++) {
    batch = (await fetchPage(page, pageSize))?.data ?? [];
    rows.push(...batch);
    if (rows.length > maxRecords) return { tooLarge: true, total: rows.length };
  }
  return { tooLarge: false, rows, total: rows.length };
}

/**
 * The `to` an export sends: the page's own value, or, when the range is open at
 * the end, the instant the export started (an ISO instant the API reads exactly).
 * Left open when `from` starts after that instant: pinning would send an
 * inverted range, which the API refuses (400 INVALID_DATE_RANGE), and a range
 * that starts in the future has no rows to shift anyway.
 */
export function pinOpenEnd(to: string, from = '', now: Date = new Date()): string {
  if (to) return to;
  if (from) {
    const start = new Date(/^\d{4}-\d{2}-\d{2}$/.test(from) ? `${from}T00:00:00.000` : from);
    if (!Number.isNaN(start.getTime()) && start.getTime() > now.getTime()) return '';
  }
  return now.toISOString();
}
