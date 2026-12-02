/**
 * The range the Audit Trail opens on (2026-12-02, F-02).
 *
 * With no range, a search scanned the whole trail: 37 s for no match and
 * 62-100 s for a common term at one year of data (7.4 M rows), holding database
 * connections all the while. The page now opens on the last
 * `AUDIT_DEFAULT_RANGE_DAYS` days; the user can widen the dates or clear them
 * (Clear All = all time, as before). The search rules on the server are
 * unchanged.
 *
 * The window is exactly the one the server accepts for searching names INSIDE
 * the records (`VALUE_SEARCH_MAX_DAYS`, apps/api/src/modules/audit/routes.ts):
 * it runs that search only when `(endDate ?? now) - startDate <= 31 days`, in
 * milliseconds, on the instants it receives. The page sends instants (the From
 * box's local time as ISO) and leaves To empty (= now), so:
 *   - From = local midnight 30 days before today, To = (empty) now: the span is
 *     30 days + the time elapsed today, under 31 days all day;
 *   - a clock change inside the window makes one local day 25 h long; From then
 *     moves one day later, so the span still fits (never more than 31 days).
 * Locked against the server's own constant and rule by
 * `routes/audit/__tests__/default-range.test.ts`.
 */
export const AUDIT_DEFAULT_RANGE_DAYS = 31;

const DAY_MS = 86_400_000;
const pad = (n: number) => String(n).padStart(2, '0');
/** A Date's LOCAL calendar day as `yyyy-mm-dd`. */
const localDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Local midnight that starts the default window (see above). */
export function auditDefaultStart(now: Date = new Date()): Date {
  // The latest instant of today the window must still cover.
  const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
  let start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (AUDIT_DEFAULT_RANGE_DAYS - 1));
  while (endOfToday.getTime() - start.getTime() > AUDIT_DEFAULT_RANGE_DAYS * DAY_MS) {
    start = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1);
  }
  return start;
}

/** The Audit Trail page's From box value (`yyyy-mm-ddThh:mm`, local); To stays empty. */
export function auditDefaultFromDateTime(now: Date = new Date()): string {
  return `${localDay(auditDefaultStart(now))}T00:00`;
}

/** The same start as a bare local day, for a page whose range boxes hold days (Filter Data Management). */
export function auditDefaultFromDay(now: Date = new Date()): string {
  return localDay(auditDefaultStart(now));
}
