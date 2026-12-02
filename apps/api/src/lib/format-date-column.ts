/**
 * A `@db.Date` value as display text (2026-12-02, known limit "DATE columns
 * west of UTC").
 *
 * A DATE column (a PM visit's planned date and window, a deviation's scheduled
 * date and window, a replacement row's schedule date) is a CALENDAR DAY, not an
 * instant: Prisma hands it over as UTC midnight of that day. The configured-zone
 * formatters (format-datetime.ts) read their value as an instant in the
 * configured timezone, which is right for a timestamp and wrong for a day: UTC
 * midnight of 10 March is still 10 March in India (05:30) but 9 March in New
 * York (19:00 the evening before), so every planned date showed a day early
 * west of UTC.
 *
 * So a DATE value is formatted in the configured FORMAT on its own UTC calendar
 * day, whatever the configured zone. Use these for DATE columns, and for any
 * value built the same way (`new Date(Date.UTC(y, m, d))`, or a bare
 * `yyyy-mm-dd`, which JS reads as UTC midnight). Never for a timestamp: that
 * still goes through formatDateWith / formatConfiguredDate, in the configured
 * zone. The browser twin is apps/web/src/lib/date-column.ts; change one, change
 * the other.
 */
import { getDatetimeConfig, formatDateWith } from './format-datetime.js';

type DatetimeConfig = Awaited<ReturnType<typeof getDatetimeConfig>>;

/** Synchronous, for callers that format many values with one config read. */
export function formatDateColumnWith(cfg: DatetimeConfig, value: Date | string | null | undefined): string {
  return formatDateWith({ ...cfg, timezone: 'UTC' }, value);
}

/** One DATE value in the configured format (reads the config). */
export async function formatConfiguredDateColumn(value: Date | string | null | undefined): Promise<string> {
  return formatDateColumnWith(await getDatetimeConfig(), value);
}
