/**
 * A DATE column shows its own calendar day in every zone (2026-12-02, known
 * limit "DATE columns west of UTC"). The browser twin of the API's
 * lib/__tests__/format-date-column.test.ts.
 *
 * A PM planned date arrives as "yyyy-mm-ddT00:00:00.000Z". formatDate reads it
 * as an instant in the configured zone, so in America/New_York 10 March showed
 * as 9 March. formatDateColumn / dateColumnDay never depend on a zone: neither
 * the configured one (they take only the format) nor the browser's (pinned here).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { formatDateColumn, formatDateColumnDayMonth, dateColumnDay } from '../date-column';
import { formatDateValue } from '@/hooks/use-datetime-format';

const zoneNow = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
let restoreZone: (() => void) | null = null;
function pinZone(tz: string) {
  const prevEnv = process.env.TZ;
  const prevZone = zoneNow();
  process.env.TZ = tz;
  restoreZone = () => {
    if (prevEnv === undefined) delete process.env.TZ; else process.env.TZ = prevEnv;
    if (zoneNow() !== prevZone) process.env.TZ = prevZone;
  };
}
afterEach(() => { restoreZone?.(); restoreZone = null; });

const MARCH_10 = '2026-03-10T00:00:00.000Z';

describe('formatDateColumn', () => {
  for (const browserZone of ['America/New_York', 'Asia/Kolkata', 'UTC']) {
    it(`keeps the stored day in every format (browser zone ${browserZone})`, () => {
      pinZone(browserZone);
      expect(formatDateColumn(MARCH_10, 'DD/MM/YYYY')).toBe('10/03/2026');
      expect(formatDateColumn(MARCH_10, 'MM/DD/YYYY')).toBe('03/10/2026');
      expect(formatDateColumn(MARCH_10, 'YYYY-MM-DD')).toBe('2026-03-10');
      expect(formatDateColumn(MARCH_10, 'DD-MMM-YYYY')).toBe('10-Mar-2026');
      expect(formatDateColumn(MARCH_10, 'MMM DD, YYYY')).toBe('Mar 10, 2026');
      expect(formatDateColumn(new Date(MARCH_10), 'DD/MM/YYYY')).toBe('10/03/2026');
      expect(formatDateColumn('2026-03-10', 'DD/MM/YYYY')).toBe('10/03/2026'); // a bare day
      expect(formatDateColumnDayMonth(MARCH_10, 'DD/MM/YYYY')).toBe('10/03');
      expect(formatDateColumnDayMonth(MARCH_10, 'MMM DD, YYYY')).toBe('Mar 10');
      expect(dateColumnDay(MARCH_10)).toBe('2026-03-10');
      expect(dateColumnDay('2026-03-01T00:00:00.000Z')).toBe('2026-03-01');
    });
  }

  it('the bug it fixes: the instant formatter in a configured zone west of UTC names the day before', () => {
    expect(formatDateValue(new Date(MARCH_10), 'DD/MM/YYYY', 'America/New_York')).toBe('09/03/2026');
    expect(formatDateColumn(MARCH_10, 'DD/MM/YYYY')).toBe('10/03/2026');
  });

  it('empty or invalid values read as empty', () => {
    for (const v of [null, undefined, '', 'not a date']) {
      expect(formatDateColumn(v, 'DD/MM/YYYY')).toBe('');
      expect(formatDateColumnDayMonth(v, 'DD/MM/YYYY')).toBe('');
      expect(dateColumnDay(v)).toBe('');
    }
  });
});
