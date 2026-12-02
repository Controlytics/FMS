/**
 * A DATE column shows its own calendar day in every configured zone (2026-12-02,
 * known limit "DATE columns west of UTC").
 *
 * A PM planned date is stored as a DATE and arrives as UTC midnight. Formatted
 * as an instant in a configured zone west of UTC it read as the evening BEFORE
 * (America/New_York: 10 March → 09/03/2026). The process zone does not matter
 * (the formatters name their zone); the CONFIGURED one does, so each case runs
 * with three configured zones and two process zones.
 */
import { describe, it, expect, vi, beforeEach, afterAll, beforeAll } from 'vitest';

vi.mock('../prisma.js', () => ({ prisma: { systemConfig: { findUnique: vi.fn() } } }));

import { prisma } from '../prisma.js';
import { formatDateWith } from '../format-datetime.js';
import { formatDateColumnWith, formatConfiguredDateColumn } from '../format-date-column.js';
import { qnnDay } from '../../modules/pm-schedules/qnn-message.js';
import { pinTimeZone } from './pin-time-zone.js';

const findUnique = (prisma as any).systemConfig.findUnique as ReturnType<typeof vi.fn>;
const cfg = (timezone: string, dateFormat = 'DD/MM/YYYY') => ({ dateFormat, timeFormat: '24-hour', timezone });
const MARCH_10 = new Date(Date.UTC(2026, 2, 10)); // how Prisma hands over DATE 2026-03-10
const ZONES = ['America/New_York', 'UTC', 'Asia/Kolkata', 'Pacific/Kiritimati', 'Pacific/Pago_Pago'];

for (const processZone of ['America/New_York', 'Asia/Kolkata']) {
  describe(`process zone ${processZone}`, () => {
    let restore: () => void;
    beforeAll(() => { restore = pinTimeZone(processZone); });
    afterAll(() => restore());
    beforeEach(() => findUnique.mockReset());

    it('formatDateColumnWith: the stored day in every configured zone and format', () => {
      for (const tz of ZONES) {
        expect(formatDateColumnWith(cfg(tz), MARCH_10), tz).toBe('10/03/2026');
        expect(formatDateColumnWith(cfg(tz, 'MM/DD/YYYY'), MARCH_10), tz).toBe('03/10/2026');
        expect(formatDateColumnWith(cfg(tz, 'YYYY-MM-DD'), MARCH_10), tz).toBe('2026-03-10');
        expect(formatDateColumnWith(cfg(tz, 'DD-MMM-YYYY'), MARCH_10), tz).toBe('10-Mar-2026');
        expect(formatDateColumnWith(cfg(tz, 'MMM DD, YYYY'), MARCH_10), tz).toBe('Mar 10, 2026');
        expect(formatDateColumnWith(cfg(tz), '2026-03-10'), `${tz} bare`).toBe('10/03/2026');
      }
      // The bug it fixes: the instant formatter reads UTC midnight in the zone.
      expect(formatDateWith(cfg('America/New_York'), MARCH_10)).toBe('09/03/2026');
      expect(formatDateColumnWith(cfg('UTC'), null)).toBe('');
      expect(formatDateColumnWith(cfg('UTC'), 'not a date')).toBe('');
    });

    it('formatConfiguredDateColumn and the QNN day read the stored config and keep the day', async () => {
      findUnique.mockResolvedValue({ configValue: cfg('America/New_York') });
      expect(await formatConfiguredDateColumn(MARCH_10)).toBe('10/03/2026');
      expect(await qnnDay(MARCH_10)).toBe('10/03/2026');
      expect(await qnnDay('2026-03-10')).toBe('10/03/2026');
      findUnique.mockResolvedValue({ configValue: cfg('Asia/Kolkata', 'DD-MMM-YYYY') });
      expect(await qnnDay(MARCH_10)).toBe('10-Mar-2026');
      findUnique.mockResolvedValue(null); // no row: the defaults (DD/MM/YYYY, Asia/Kolkata)
      expect(await formatConfiguredDateColumn(MARCH_10)).toBe('10/03/2026');
    });
  });
}
