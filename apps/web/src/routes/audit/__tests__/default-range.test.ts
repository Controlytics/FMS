/**
 * The Audit Trail's opening range (2026-12-02, F-02) against the SERVER's own
 * rule for searching names inside the records.
 *
 * apps/api/src/modules/audit/routes.ts (read as text here, the style of
 * src/__tests__/always-reauth-actions.test.ts) runs the value search only when
 *   spanMs = (lte ?? now) - gte  <=  VALUE_SEARCH_MAX_DAYS * 86_400_000
 * on the instants it receives. The page sends From as an ISO instant and no To.
 * If the server's constant or rule changes, this test fails first.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  AUDIT_DEFAULT_RANGE_DAYS, auditDefaultStart, auditDefaultFromDateTime, auditDefaultFromDay,
} from '../default-range';

const routesTs = readFileSync(resolve(__dirname, '../../../../../api/src/modules/audit/routes.ts'), 'utf8');

/** The server's rule, as written in routes.ts (asserted below to still read so). */
function serverSearchesNames(startIso: string, endIso: string | undefined, serverNow: Date, maxDays: number): boolean {
  const gte = new Date(startIso);
  const lte = endIso ? new Date(endIso) : undefined;
  const spanMs = (lte ?? serverNow).getTime() - gte.getTime();
  return spanMs <= maxDays * 86_400_000;
}

// Zone pinning with an exact restore (`delete process.env.TZ` does not reset
// Node's zone; same trap as apps/api/src/lib/__tests__/pin-time-zone.ts).
const zoneNow = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
let restoreZone: (() => void) | null = null;
function pinZone(tz: string) {
  if (restoreZone) throw new Error('pinZone twice in one test: the restore would put back the wrong zone');
  const prevEnv = process.env.TZ;
  const prevZone = zoneNow();
  process.env.TZ = tz;
  restoreZone = () => {
    if (prevEnv === undefined) delete process.env.TZ; else process.env.TZ = prevEnv;
    if (zoneNow() !== prevZone) process.env.TZ = prevZone;
  };
}
afterEach(() => { restoreZone?.(); restoreZone = null; });

describe('server contract (read from apps/api/src/modules/audit/routes.ts)', () => {
  it('the page opens on exactly VALUE_SEARCH_MAX_DAYS days', () => {
    const m = routesTs.match(/export const VALUE_SEARCH_MAX_DAYS = (\d+);/);
    expect(m, 'VALUE_SEARCH_MAX_DAYS not found in audit/routes.ts').toBeTruthy();
    expect(AUDIT_DEFAULT_RANGE_DAYS).toBe(Number(m![1]));
  });

  it('the server still measures the span in ms from gte to lte-or-now', () => {
    expect(routesTs).toContain('const spanMs = range?.gte ? (range.lte ?? new Date()).getTime() - range.gte.getTime() : Infinity;');
    expect(routesTs).toContain("valueSearch = spanMs <= VALUE_SEARCH_MAX_DAYS * 86_400_000 ? 'applied' : 'skipped';");
  });
});

describe('auditDefaultStart', () => {
  // [zone, a "today"]: plain zones, and windows that cross a clock change
  // (New York falls back 1 Nov 2026 and springs forward 8 Mar 2026; London falls
  // back 25 Oct 2026).
  const cases: Array<[string, string]> = [
    ['Asia/Kolkata', '2026-12-02'],
    ['UTC', '2026-12-02'],
    ['America/New_York', '2026-11-20'], // window holds the 25-hour day
    ['America/New_York', '2026-03-20'], // window holds the 23-hour day
    ['Europe/London', '2026-11-10'],
    ['Pacific/Auckland', '2026-04-20'], // southern hemisphere: falls back 5 Apr 2026
  ];

  it.each(cases)('%s, today %s: the server searches names inside the records at every moment of today', (tz, today) => {
    pinZone(tz);
    const [y, mo, d] = today.split('-').map(Number);
    const moments = [
      new Date(y, mo - 1, d, 0, 0, 0, 0),
      new Date(y, mo - 1, d, 12, 0, 0, 0),
      new Date(y, mo - 1, d, 23, 59, 59, 999),
    ];
    for (const now of moments) {
      const start = auditDefaultStart(now);
      // local midnight
      expect([start.getHours(), start.getMinutes(), start.getSeconds(), start.getMilliseconds()]).toEqual([0, 0, 0, 0]);
      // the page sends the From box's local time as ISO, and no To
      const fromIso = new Date(auditDefaultFromDateTime(now)).toISOString();
      expect(fromIso).toBe(start.toISOString());
      expect(serverSearchesNames(fromIso, undefined, now, AUDIT_DEFAULT_RANGE_DAYS)).toBe(true);
    }
  });

  it.each(cases)('%s, today %s: the window is the widest that still fits (a day earlier would not)', (tz, today) => {
    pinZone(tz);
    const [y, mo, d] = today.split('-').map(Number);
    const endOfToday = new Date(y, mo - 1, d, 23, 59, 59, 999);
    const start = auditDefaultStart(endOfToday);
    const dayEarlier = new Date(start.getFullYear(), start.getMonth(), start.getDate() - 1);
    expect(serverSearchesNames(dayEarlier.toISOString(), undefined, endOfToday, AUDIT_DEFAULT_RANGE_DAYS)).toBe(false);
  });

  it('with no clock change it is 30 calendar days before today (31 days counting today)', () => {
    pinZone('Asia/Kolkata');
    expect(auditDefaultFromDateTime(new Date(2026, 11, 2, 9, 30))).toBe('2026-11-02T00:00');
    expect(auditDefaultFromDay(new Date(2026, 11, 2, 9, 30))).toBe('2026-11-02');
    // across a month and a year end
    expect(auditDefaultFromDay(new Date(2026, 0, 15, 23, 0))).toBe('2025-12-16');
    expect(auditDefaultFromDay(new Date(2026, 2, 1, 0, 0))).toBe('2026-01-30');
  });

  it('a 25-hour day inside the window moves the start one day later', () => {
    pinZone('America/New_York');
    expect(auditDefaultFromDay(new Date(2026, 10, 20, 12, 0))).toBe('2026-10-22'); // not 10-21
    expect(auditDefaultFromDay(new Date(2026, 2, 20, 12, 0))).toBe('2026-02-18'); // 23-hour day: the usual 30
  });

  it('the bare-day form (Filter Data Management) widens to the same instant the console sends', () => {
    pinZone('Asia/Kolkata');
    const now = new Date(2026, 11, 2, 15, 0);
    const day = auditDefaultFromDay(now);
    expect(new Date(`${day}T00:00:00.000`).toISOString()).toBe(auditDefaultStart(now).toISOString());
    expect(serverSearchesNames(new Date(`${day}T00:00:00.000`).toISOString(), undefined, now, AUDIT_DEFAULT_RANGE_DAYS)).toBe(true);
  });
});
