/**
 * Text <-> value for the app's own date / time boxes (components/ui/date-input.tsx,
 * operator 2026-12-01: "whatever format is configured, that format should come in
 * all pages"). A native <input type="date | datetime-local | time"> shows the
 * DEVICE's format, which the Date & Time configuration cannot reach.
 *
 * The VALUE contract stays the native one, so call sites and lib/datetime-input.ts
 * are unchanged:
 *   date      'yyyy-mm-dd'
 *   datetime  'yyyy-mm-ddThh:mm'   (wall clock, no zone)
 *   time      'hh:mm'              (24-hour)
 * Only the TEXT follows the configuration: dateFormat (order, separator, month
 * name) and timeFormat (12-hour with AM/PM, or 24-hour), the same strings
 * hooks/use-datetime-format.ts renders.
 *
 * Parsing accepts the configured format, plus the value form itself
 * (yyyy-mm-dd, yyyy-mm-ddThh:mm) so a pasted ISO value works in every format.
 */
export type DateInputMode = 'date' | 'datetime' | 'time';

export interface DateInputFormat {
  dateFormat: string;
  timeFormat: string;
}

export const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

const pad = (n: number) => String(n).padStart(2, '0');

export interface DayParts { y: number; m: number; d: number }
export interface TimeParts { h: number; mi: number }

/** Days in a month (m is 1-12). */
export function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function validDay(y: number, m: number, d: number): DayParts | null {
  if (!Number.isInteger(y) || y < 1000 || y > 9999) return null;
  if (!Number.isInteger(m) || m < 1 || m > 12) return null;
  if (!Number.isInteger(d) || d < 1 || d > daysInMonth(y, m)) return null;
  return { y, m, d };
}

function validTime(h: number, mi: number): TimeParts | null {
  if (!Number.isInteger(h) || h < 0 || h > 23) return null;
  if (!Number.isInteger(mi) || mi < 0 || mi > 59) return null;
  return { h, mi };
}

export const dayKey = (p: DayParts): string => `${p.y}-${pad(p.m)}-${pad(p.d)}`;
export const timeKey = (t: TimeParts): string => `${pad(t.h)}:${pad(t.mi)}`;

/** 'yyyy-mm-dd' (or the date half of a datetime value) -> parts, or null. */
export function parseDayKey(value: string | null | undefined): DayParts | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value ?? '');
  return m ? validDay(+m[1], +m[2], +m[3]) : null;
}

/** 'hh:mm' (or the time half of a datetime value) -> parts, or null. */
export function parseTimeKey(value: string | null | undefined): TimeParts | null {
  const m = /(?:^|T)(\d{2}):(\d{2})/.exec(value ?? '');
  return m ? validTime(+m[1], +m[2]) : null;
}

function monthFromName(name: string): number {
  const i = MONTHS_SHORT.findIndex((n) => n.toLowerCase() === name.slice(0, 3).toLowerCase());
  return i < 0 ? 0 : i + 1;
}

/** A day in the configured format, e.g. '05/09/2026', 'Sep 05, 2026'. */
export function formatDay(p: DayParts, dateFormat: string): string {
  const d = pad(p.d);
  const m = pad(p.m);
  const mmm = MONTHS_SHORT[p.m - 1];
  switch (dateFormat) {
    case 'MM/DD/YYYY': return `${m}/${d}/${p.y}`;
    case 'YYYY-MM-DD': return `${p.y}-${m}-${d}`;
    case 'DD-MMM-YYYY': return `${d}-${mmm}-${p.y}`;
    case 'MMM DD, YYYY': return `${mmm} ${d}, ${p.y}`;
    case 'DD/MM/YYYY':
    default: return `${d}/${m}/${p.y}`;
  }
}

/** A time in the configured clock: '09:05 PM' (12-hour) or '21:05' (24-hour). */
export function formatClock(t: TimeParts, timeFormat: string): string {
  if (timeFormat !== '12-hour') return timeKey(t);
  const h12 = t.h % 12 === 0 ? 12 : t.h % 12;
  return `${pad(h12)}:${pad(t.mi)} ${t.h < 12 ? 'AM' : 'PM'}`;
}

/** The pattern shown as the placeholder and in the error message. */
export function formatPattern(mode: DateInputMode, f: DateInputFormat): string {
  const date = f.dateFormat || 'DD/MM/YYYY';
  const time = f.timeFormat === '12-hour' ? 'hh:mm AM' : 'HH:mm';
  return mode === 'date' ? date : mode === 'time' ? time : `${date} ${time}`;
}

/** Parse a typed day in the configured format (or 'yyyy-mm-dd'). */
export function parseDayText(text: string, dateFormat: string): DayParts | null {
  const s = text.trim();
  // The value form is accepted in every format.
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return validDay(+m[1], +m[2], +m[3]);
  switch (dateFormat) {
    case 'MM/DD/YYYY':
      m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
      return m ? validDay(+m[3], +m[1], +m[2]) : null;
    case 'YYYY-MM-DD':
      m = /^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})$/.exec(s);
      return m ? validDay(+m[1], +m[2], +m[3]) : null;
    case 'DD-MMM-YYYY':
      m = /^(\d{1,2})[\s/.-]+([A-Za-z]{3,})[\s/.,-]+(\d{4})$/.exec(s);
      return m ? validDay(+m[3], monthFromName(m[2]), +m[1]) : null;
    case 'MMM DD, YYYY':
      m = /^([A-Za-z]{3,})[\s/.-]+(\d{1,2})[\s/.,-]+(\d{4})$/.exec(s);
      return m ? validDay(+m[3], monthFromName(m[1]), +m[2]) : null;
    case 'DD/MM/YYYY':
    default:
      m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
      return m ? validDay(+m[3], +m[2], +m[1]) : null;
  }
}

/**
 * Parse a typed time. 12-hour needs AM / PM for hours 1-12 (an ambiguous '10:30'
 * is not guessed); 13-23 and 00 are unambiguous either way. 24-hour also takes
 * AM / PM when typed.
 */
export function parseClockText(text: string, timeFormat: string): TimeParts | null {
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*([AaPp])?\.?\s*[Mm]?\.?$/.exec(text.trim());
  if (!m) return null;
  let h = +m[1];
  const mi = +m[2];
  const ap = m[3]?.toUpperCase();
  if (ap) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (ap === 'P' ? 12 : 0);
  } else if (timeFormat === '12-hour' && h >= 1 && h <= 12) {
    return null;
  }
  return validTime(h, mi);
}

/**
 * Whether a string is a VALUE of this mode: 'yyyy-mm-dd', 'yyyy-mm-ddThh:mm[:ss]'
 * (no zone) or 'hh:mm[:ss]'. Strict, like the native input: a stored instant
 * ('2026-12-01T08:00:00.000Z', '+05:30') is NOT a wall clock and shows blank. Read
 * leniently it would print the UTC clock as local time on a §11 record; a blank
 * box at least shows the caller forgot lib/datetime-input.ts.
 */
export function isValueForm(value: string | null | undefined, mode: DateInputMode): boolean {
  if (!value) return false;
  if (mode === 'date') return /^\d{4}-\d{2}-\d{2}$/.test(value);
  if (mode === 'time') return /^\d{2}:\d{2}(:\d{2})?$/.test(value);
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(value);
}

/** value -> text in the configured format ('' for an empty or unreadable value). */
export function valueToText(value: string | null | undefined, mode: DateInputMode, f: DateInputFormat): string {
  if (!value || !isValueForm(value, mode)) return '';
  if (mode === 'time') {
    const t = parseTimeKey(value);
    return t ? formatClock(t, f.timeFormat) : '';
  }
  const day = parseDayKey(value);
  if (!day) return '';
  if (mode === 'date') return formatDay(day, f.dateFormat);
  const t = parseTimeKey(value);
  return t ? `${formatDay(day, f.dateFormat)} ${formatClock(t, f.timeFormat)}` : formatDay(day, f.dateFormat);
}

export type ParseResult = { ok: true; value: string } | { ok: false };

/** Typed text -> value. '' (blank) is a valid, empty value. */
export function textToValue(text: string, mode: DateInputMode, f: DateInputFormat): ParseResult {
  const s = text.trim();
  if (!s) return { ok: true, value: '' };
  if (mode === 'time') {
    const t = parseClockText(s, f.timeFormat) ?? (/^\d{2}:\d{2}$/.test(s) && f.timeFormat !== '12-hour' ? parseTimeKey(s) : null);
    return t ? { ok: true, value: timeKey(t) } : { ok: false };
  }
  if (mode === 'date') {
    const d = parseDayText(s, f.dateFormat);
    return d ? { ok: true, value: dayKey(d) } : { ok: false };
  }
  // datetime: the value form first ('2026-07-15T09:30', seconds tolerated).
  const iso = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/.exec(s);
  if (iso) {
    const d = validDay(+iso[1], +iso[2], +iso[3]);
    const t = validTime(+iso[4], +iso[5]);
    return d && t ? { ok: true, value: `${dayKey(d)}T${timeKey(t)}` } : { ok: false };
  }
  // '<date> <time>': split before the last h:mm (with its optional AM / PM).
  const split = /^(.*?)[\s,]+(\d{1,2}:\d{2}(?::\d{2})?\s*(?:[AaPp]\.?\s*[Mm]?\.?)?)$/.exec(s);
  if (!split) return { ok: false };
  const d = parseDayText(split[1], f.dateFormat);
  const t = parseClockText(split[2], f.timeFormat);
  return d && t ? { ok: true, value: `${dayKey(d)}T${timeKey(t)}` } : { ok: false };
}

/**
 * Whether a value lies inside [min, max]. Values, min and max are all in the
 * value form, which orders correctly as plain strings; a date-only bound on a
 * datetime value compares by its day.
 */
export function rangeProblem(value: string, min?: string, max?: string): 'min' | 'max' | null {
  if (!value) return null;
  if (min && value < min && !(value.length > min.length && value.startsWith(min))) return 'min';
  if (max && value > max && !(value.length > max.length && value.startsWith(max))) return 'max';
  return null;
}
