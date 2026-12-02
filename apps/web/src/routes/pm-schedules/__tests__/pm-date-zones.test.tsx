/**
 * PM Schedules: planned / window dates (DATE columns) show their own day in
 * every zone, on the list and the detail page (2026-12-02, known limit "DATE
 * columns west of UTC").
 *
 * They arrive as "yyyy-mm-ddT00:00:00.000Z". Read as instants in a configured
 * zone west of UTC they named the day before, and the list's month range read
 * the day the same way: a visit on the 1st showed on the last day of the month
 * before and dropped out of "this month". Each case pins the browser zone AND
 * configures the same zone; the format is DD-MMM-YYYY (not the first-paint
 * default), so the waits pass only once the configuration is in force.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, cleanup, configure } from '@testing-library/react';
import { renderPage, clearGlobalSwrCache } from '@/test-utils/page-harness';
import { usePageTestLifecycle } from '../../filter-management/__tests__/fm-test-kit';
import { PmScheduleListPage } from '../index';
import { pmApi, entry, Y, MM, SA } from './pm-kit';

usePageTestLifecycle();
configure({ asyncUtilTimeout: 4000 });
vi.setConfig({ testTimeout: 30000 });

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

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(MM) - 1];
const midnight = (d: number) => `${Y}-${MM}-${String(d).padStart(2, '0')}T00:00:00.000Z`;

describe('PM Schedules list — DATE columns in every zone', () => {
  for (const zone of ['America/New_York', 'Asia/Kolkata', 'UTC']) {
    it(`a visit on the 1st is listed in this month, on the 1st (${zone})`, async () => {
      pinZone(zone);
      clearGlobalSwrCache();
      const api = pmApi({
        entries: [
          entry('first', { plannedDate: midnight(1), toleranceDays: 0, windowStart: midnight(1), windowEnd: midnight(1) }),
          entry('mid', { ahuName: 'AHU-02', ahuId: 'ahu-2', plannedDate: midnight(15), toleranceDays: 2, windowStart: midnight(13), windowEnd: midnight(17) }),
        ],
        extra: [{ path: '/api/config/datetime/current', body: { dateFormat: 'DD-MMM-YYYY', timeFormat: '24-hour', timezone: zone } }],
      });
      renderPage(<PmScheduleListPage />, { user: SA, api });
      expect((await screen.findAllByText(`01-${MON}-${Y}`)).length).toBeGreaterThan(0);
      expect(screen.getAllByText(`15-${MON}-${Y}`).length).toBeGreaterThan(0);
      expect(document.body.textContent).toContain(`13-${MON}-${Y} — 17-${MON}-${Y}`);
      expect(document.body.textContent).not.toContain(`14-${MON}-${Y}`);
      cleanup();
    });
  }
});
