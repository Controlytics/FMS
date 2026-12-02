/**
 * Replacement Schedule: the Schedule Date (a DATE column) shows its own day in
 * every zone (2026-12-02, known limit "DATE columns west of UTC").
 *
 * scheduleDate arrives as "yyyy-mm-ddT00:00:00.000Z". formatDate read it as an
 * instant in the configured zone, so with America/New_York every row showed the
 * day before (1 March → 28/02). Each case pins the browser zone AND configures
 * the same zone; the configured format is DD-MMM-YYYY (not the first-paint
 * default), so the waits pass only once the configuration is in force.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { screen, cleanup } from '@testing-library/react';
import { mockApi, renderPage, clearGlobalSwrCache } from '@/test-utils/page-harness';
import { baseRoutes, usePageTestLifecycle, SA } from './fm-test-kit';

vi.mock('@/lib/pdf-report', () => ({ createReport: vi.fn(async () => ({ addTable: vi.fn(), save: vi.fn(), getSnapshot: vi.fn() })) }));
import { ReplacementSchedulePage } from '../replacement-schedule';

usePageTestLifecycle();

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

const ENTRIES = [
  { id: 'd1', slNo: 1, ahuName: 'AHU-Z', ahuId: 'az', filterMicron: '10', filterSize: '610x610', qty: 2, scheduleDate: '2026-03-01T00:00:00.000Z', toleranceDays: 0, computedStatus: 'PENDING', approvalStatus: 'APPROVED', submittedByName: 'uploader' },
  { id: 'd2', slNo: 2, ahuName: 'AHU-Z', ahuId: 'az', filterMicron: '5', filterSize: '305x610', qty: 1, scheduleDate: '2026-03-10T00:00:00.000Z', toleranceDays: 2, computedStatus: 'PENDING', approvalStatus: 'APPROVED', submittedByName: 'uploader' },
];

describe('Replacement Schedule — DATE columns in every zone', () => {
  for (const zone of ['America/New_York', 'Asia/Kolkata', 'UTC']) {
    it(`shows each row's stored day (${zone})`, async () => {
      pinZone(zone);
      clearGlobalSwrCache();
      const api = mockApi([
        { path: '/api/config/datetime/current', body: { dateFormat: 'DD-MMM-YYYY', timeFormat: '24-hour', timezone: zone } },
        { path: '/api/replacement-schedules', body: { data: [{ id: 's1', uploadedByName: 'uploader', createdAt: '2026-02-20T10:00:00Z', entries: ENTRIES }] } },
        { path: '/api/config/replacement-schedule-filters/current', body: { enabled: false } },
        { path: '/api/assets/identifiers', body: { data: [] } },
        ...baseRoutes(),
      ]);
      renderPage(<ReplacementSchedulePage />, { user: SA, api });
      expect(await screen.findByText('01-Mar-2026')).toBeInTheDocument();
      expect(screen.getByText('10-Mar-2026')).toBeInTheDocument();
      expect(screen.queryByText('28-Feb-2026')).toBeNull();
      expect(screen.queryByText('09-Mar-2026')).toBeNull();
      cleanup();
    });
  }
});
