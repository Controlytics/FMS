/**
 * The cached formatters (indexing review I-6, 2026-12-03) print EXACTLY what the per-call
 * `toLocale*String` / `new Intl.DateTimeFormat` code printed before. `legacy*` below is a verbatim copy of the
 * pre-change lib/format-datetime.ts formatting; every configured date format x both time formats x zones east,
 * west and on UTC (incl. half-hour / 45-minute offsets and DST changes) x dates over 12 years must agree.
 */
import { describe, it, expect } from 'vitest';
import { formatDateWith, formatDateTimeWith } from '../format-datetime.js';
import { formatDateColumnWith } from '../format-date-column.js';

const MONTHS_3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function legacyZonedParts(date: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: timezone, day: 'numeric', month: 'numeric', year: 'numeric' }).formatToParts(date);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return { day: get('day'), month: get('month'), year: get('year') };
}
function legacyDate(date: Date, dateFormat: string, timezone: string): string {
  const opts: Intl.DateTimeFormatOptions = { timeZone: timezone };
  const pad = (n: number) => String(n).padStart(2, '0');
  switch (dateFormat) {
    case 'DD/MM/YYYY': return date.toLocaleDateString('en-GB', { ...opts });
    case 'MM/DD/YYYY': { const { day, month, year } = legacyZonedParts(date, timezone); return `${pad(month)}/${pad(day)}/${year}`; }
    case 'YYYY-MM-DD': {
      const y = date.toLocaleString('en-US', { year: 'numeric', timeZone: timezone });
      const m = date.toLocaleString('en-US', { month: '2-digit', timeZone: timezone });
      const d = date.toLocaleString('en-US', { day: '2-digit', timeZone: timezone });
      return `${y}-${m}-${d}`;
    }
    case 'DD-MMM-YYYY': { const { day, month, year } = legacyZonedParts(date, timezone); return `${pad(day)}-${MONTHS_3[month - 1]}-${year}`; }
    case 'MMM DD, YYYY': { const { day, month, year } = legacyZonedParts(date, timezone); return `${MONTHS_3[month - 1]} ${pad(day)}, ${year}`; }
    default: return date.toLocaleDateString('en-GB', { ...opts });
  }
}
function legacyTime(date: Date, timeFormat: string, timezone: string): string {
  if (timeFormat === '12-hour') return date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: timezone });
  return date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: timezone });
}

const DATE_FORMATS = ['DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD', 'DD-MMM-YYYY', 'MMM DD, YYYY', 'SOMETHING-ELSE'];
const TIME_FORMATS = ['12-hour', '24-hour'];
const ZONES = ['Asia/Kolkata', 'UTC', 'America/New_York', 'Europe/London', 'Asia/Kathmandu', 'Pacific/Chatham', 'Australia/Lord_Howe'];

/** Deterministic spread over 2020-2031, plus midnight / DST edges. */
function sampleDates(): Date[] {
  const out: Date[] = [];
  let x = 12345;
  for (let i = 0; i < 400; i++) {
    x = (x * 1103515245 + 12345) % 2147483648;
    out.push(new Date(Date.UTC(2020, 0, 1) + (x % (12 * 365 * 86_400_000))));
  }
  for (const iso of ['2026-03-08T06:59:59Z', '2026-03-08T07:00:00Z', '2026-10-25T00:59:59Z', '2026-10-25T01:00:00Z',
    '2026-12-31T18:29:59Z', '2026-12-31T18:30:00Z', '2026-02-28T23:59:59.999Z', '2028-02-29T12:00:00Z', '2026-01-01T00:00:00Z']) out.push(new Date(iso));
  return out;
}

describe('format-datetime: cached formatters print exactly what the per-call code printed', () => {
  const dates = sampleDates();
  for (const timezone of ZONES) {
    it(`every date format x time format, ${timezone}`, () => {
      for (const dateFormat of DATE_FORMATS) {
        for (const timeFormat of TIME_FORMATS) {
          const cfg = { dateFormat, timeFormat, timezone };
          for (const d of dates) {
            expect(formatDateWith(cfg, d)).toBe(legacyDate(d, dateFormat, timezone));
            expect(formatDateTimeWith(cfg, d)).toBe(`${legacyDate(d, dateFormat, timezone)} ${legacyTime(d, timeFormat, timezone)}`);
          }
        }
      }
    });
  }

  it('a DATE column prints its own UTC day, as before', () => {
    for (const dateFormat of DATE_FORMATS) {
      const cfg = { dateFormat, timeFormat: '24-hour', timezone: 'America/New_York' };
      const day = new Date(Date.UTC(2026, 2, 10));
      expect(formatDateColumnWith(cfg, day)).toBe(legacyDate(day, dateFormat, 'UTC'));
    }
  });

  it('an invalid zone still falls back to UTC (a failed formatter is never cached)', () => {
    const d = new Date('2026-07-01T20:15:00Z');
    for (let i = 0; i < 2; i++) {
      expect(formatDateTimeWith({ dateFormat: 'DD/MM/YYYY', timeFormat: '24-hour', timezone: 'Not/AZone' }, d))
        .toBe(`${legacyDate(d, 'DD/MM/YYYY', 'UTC')} ${legacyTime(d, '24-hour', 'UTC')}`);
    }
  });

  it('empty / invalid values still print an empty string', () => {
    const cfg = { dateFormat: 'DD/MM/YYYY', timeFormat: '12-hour', timezone: 'Asia/Kolkata' };
    expect(formatDateWith(cfg, null)).toBe('');
    expect(formatDateTimeWith(cfg, 'not a date')).toBe('');
  });

  it('is fast: 17,000 dated rows format in well under a second (was 2-7.5 s)', () => {
    const cfg = { dateFormat: 'YYYY-MM-DD', timeFormat: '24-hour', timezone: 'Asia/Kolkata' };
    const d = new Date('2026-07-01T09:15:00Z');
    const t0 = performance.now();
    for (let i = 0; i < 17_000; i++) formatDateTimeWith(cfg, d);
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});
