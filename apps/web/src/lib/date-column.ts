/**
 * A `@db.Date` value as display text — the browser twin of the API's
 * lib/format-date-column.ts (2026-12-02, known limit "DATE columns west of UTC");
 * change one, change the other.
 *
 * A DATE column (a PM visit's planned date and window, a deviation's scheduled
 * date and window, a replacement row's schedule date) is a CALENDAR DAY and
 * arrives as "yyyy-mm-ddT00:00:00.000Z". `useDatetimeFormat().formatDate` reads
 * any value as an instant in the configured zone, which is right for a timestamp
 * and wrong for a day: UTC midnight of 10 March is 9 March in New York, so every
 * planned date showed a day early west of UTC. A DATE value is shown in the
 * configured FORMAT on its own calendar day, whatever the configured zone.
 *
 * Never for a timestamp (createdAt, approvedAt, a cleaning's completion): those
 * stay on formatDate / formatDateTime. A date box's bare yyyy-mm-dd keeps
 * formatInputDate. Window PHASE (open / closed) is lib/pm-window.ts.
 */
import { formatDateValue, stripYear, useDatetimeFormat } from '@/hooks/use-datetime-format';

/** The calendar day a DATE value names, in `dateFormat`. '' for an empty or invalid value. */
export function formatDateColumn(value: string | Date | null | undefined, dateFormat: string): string {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  // UTC: the day the value was stored as (a bare yyyy-mm-dd also parses as UTC midnight).
  return formatDateValue(date, dateFormat, 'UTC');
}

/**
 * The `yyyy-mm-dd` day a DATE value names (to compare with a date box or a
 * From/To filter). '' for an empty or invalid value. Never read a DATE value's
 * day in the configured zone (isoToDateInput): west of UTC that is the day before.
 */
export function dateColumnDay(value: string | Date | null | undefined): string {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString().slice(0, 10);
}

/** Day + month only, in the configured order (stripYear), for a DATE value. */
export function formatDateColumnDayMonth(value: string | Date | null | undefined, dateFormat: string): string {
  const full = formatDateColumn(value, dateFormat);
  return full ? stripYear(full, dateFormat) : '';
}

/** The two formatters bound to the configured date format. */
export function useDateColumnFormat() {
  const { config } = useDatetimeFormat();
  return {
    formatDateColumn: (value: string | Date | null | undefined) => formatDateColumn(value, config.dateFormat),
    formatDateColumnDayMonth: (value: string | Date | null | undefined) => formatDateColumnDayMonth(value, config.dateFormat),
  };
}
