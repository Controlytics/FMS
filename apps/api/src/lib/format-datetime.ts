/**
 * Server-side date/time formatter that honours the admin "Date/Time Format"
 * config (system_config key `datetime`: dateFormat / timeFormat / timezone).
 *
 * Mirrors the frontend `useDatetimeFormat` hook so a value rendered in a
 * notification message (built server-side at emit time) matches what the UI
 * shows everywhere else. Default timezone is Asia/Kolkata (IST), NOT UTC.
 */
import { prisma } from './prisma.js';

interface DatetimeConfig {
  dateFormat: string;
  timeFormat: string;
  timezone: string;
}

// Matches datetime.def.ts defaults (stored config wins; this is only the
// fallback when the row is missing).
const DEFAULT_CONFIG: DatetimeConfig = {
  dateFormat: 'DD/MM/YYYY',
  timeFormat: '12-hour',
  timezone: 'Asia/Kolkata',
};

// A fixed table, never ICU's `month: 'short'`: en-GB prints "Sept" on ICU 72+
// (Node 24) but "Sep" on older WebViews, so the server PDF and the tablet could
// disagree (2026-10-21). Kept identical to apps/web use-datetime-format.
const MONTHS_3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * One Intl.DateTimeFormat per (locale, options), reused (indexing review I-6, 2026-12-03).
 *
 * `toLocaleDateString(locale, { timeZone })` and `new Intl.DateTimeFormat(...)` build a formatter on EVERY call:
 * 0.13-0.44 ms each (MEASURED, Node 24), so the PM schedule export (2,163 rows, ~8 dates a row) spent 1.8 s
 * formatting and 9 ms in the database. A cached formatter gives the same text (`toLocale*String` is specified as
 * `new Intl.DateTimeFormat(locale, options).format(date)` with the same defaults; locked against the old calls by
 * lib/__tests__/format-datetime-cache.test.ts). An invalid zone throws from the constructor and is never cached,
 * so the callers' UTC fallback is unchanged. The key set is tiny: a few formats x the configured zone (+ UTC).
 */
const formatterCache = new Map<string, Intl.DateTimeFormat>();
function formatter(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(options)}`;
  let f = formatterCache.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(locale, options);
    formatterCache.set(key, f);
  }
  return f;
}

/** Day / month / year as numbers, in the configured zone. */
function zonedParts(date: Date, timezone: string): { day: number; month: number; year: number } {
  const parts = formatter('en-US', { timeZone: timezone, day: 'numeric', month: 'numeric', year: 'numeric' }).formatToParts(date);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return { day: get('day'), month: get('month'), year: get('year') };
}

function formatDateValue(date: Date, dateFormat: string, timezone: string): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  // = date.toLocaleDateString('en-GB', { timeZone }): with no date field given, both default to numeric
  // year / month / day.
  const enGbDate = () => formatter('en-GB', { timeZone: timezone, year: 'numeric', month: 'numeric', day: 'numeric' }).format(date);
  switch (dateFormat) {
    case 'DD/MM/YYYY':
      return enGbDate();
    case 'MM/DD/YYYY': {
      // Zero-padded like every other numeric format (en-US alone prints 6/15/2026).
      const { day, month, year } = zonedParts(date, timezone);
      return `${pad(month)}/${pad(day)}/${year}`;
    }
    case 'YYYY-MM-DD': {
      const y = formatter('en-US', { year: 'numeric', timeZone: timezone }).format(date);
      const m = formatter('en-US', { month: '2-digit', timeZone: timezone }).format(date);
      const d = formatter('en-US', { day: '2-digit', timeZone: timezone }).format(date);
      return `${y}-${m}-${d}`;
    }
    case 'DD-MMM-YYYY': {
      const { day, month, year } = zonedParts(date, timezone);
      return `${pad(day)}-${MONTHS_3[month - 1]}-${year}`;
    }
    case 'MMM DD, YYYY': {
      // DD: zero-padded ("Sep 05, 2026"); en-US alone prints "Sep 5, 2026".
      const { day, month, year } = zonedParts(date, timezone);
      return `${MONTHS_3[month - 1]} ${pad(day)}, ${year}`;
    }
    default:
      return enGbDate();
  }
}

function formatTimeValue(date: Date, timeFormat: string, timezone: string): string {
  if (timeFormat === '12-hour') {
    return formatter('en-US', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: timezone }).format(date);
  }
  return formatter('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: timezone }).format(date);
}

/** Read the stored datetime config (flat shape), falling back to defaults. */
export async function getDatetimeConfig(): Promise<DatetimeConfig> {
  try {
    const row = await prisma.systemConfig.findUnique({ where: { configKey: 'datetime' } });
    const v = (row?.configValue as Partial<DatetimeConfig> | null) ?? {};
    return {
      dateFormat: v.dateFormat || DEFAULT_CONFIG.dateFormat,
      timeFormat: v.timeFormat || DEFAULT_CONFIG.timeFormat,
      timezone: v.timezone || DEFAULT_CONFIG.timezone,
    };
  } catch {
    return DEFAULT_CONFIG;
  }
}

/**
 * Synchronous variants for callers that format MANY values (Excel exports,
 * import result lists): read the config once with getDatetimeConfig(), then
 * format each row without a DB round-trip. Same output as the async pair.
 */
export function formatDateWith(cfg: DatetimeConfig, value: Date | string | null | undefined): string {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (isNaN(date.getTime())) return '';
  try { return formatDateValue(date, cfg.dateFormat, cfg.timezone); }
  catch { return formatDateValue(date, cfg.dateFormat, 'UTC'); }
}

export function formatDateTimeWith(cfg: DatetimeConfig, value: Date | string | null | undefined): string {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (isNaN(date.getTime())) return '';
  try { return `${formatDateValue(date, cfg.dateFormat, cfg.timezone)} ${formatTimeValue(date, cfg.timeFormat, cfg.timezone)}`; }
  catch { return `${formatDateValue(date, cfg.dateFormat, 'UTC')} ${formatTimeValue(date, cfg.timeFormat, 'UTC')}`; }
}

/** "DD/MM/YYYY hh:mm AM" in the configured timezone (IST by default). */
export async function formatConfiguredDateTime(value: Date | string): Promise<string> {
  const date = value instanceof Date ? value : new Date(value);
  if (isNaN(date.getTime())) return '';
  const cfg = await getDatetimeConfig();
  try {
    return `${formatDateValue(date, cfg.dateFormat, cfg.timezone)} ${formatTimeValue(date, cfg.timeFormat, cfg.timezone)}`;
  } catch {
    // Invalid timezone string → fall back to UTC rather than throwing.
    return `${formatDateValue(date, cfg.dateFormat, 'UTC')} ${formatTimeValue(date, cfg.timeFormat, 'UTC')}`;
  }
}

/** Date only ("DD/MM/YYYY") in the configured timezone (IST by default). */
export async function formatConfiguredDate(value: Date | string): Promise<string> {
  const date = value instanceof Date ? value : new Date(value);
  if (isNaN(date.getTime())) return '';
  const cfg = await getDatetimeConfig();
  try {
    return formatDateValue(date, cfg.dateFormat, cfg.timezone);
  } catch {
    return formatDateValue(date, cfg.dateFormat, 'UTC');
  }
}
