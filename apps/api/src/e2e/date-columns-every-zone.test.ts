/**
 * DATE columns show their own calendar day in every zone (2026-12-02, known
 * limit "DATE columns west of UTC") — the server side, PM and replacement.
 *
 * A PM visit's planned date / window and a replacement row's schedule date /
 * window are DATE columns: Prisma hands them over as UTC midnight of the day.
 * Formatted as instants in a configured zone west of UTC they read as the day
 * before (America/New_York: 10 March → 09/03). Each zone below is both the
 * configured zone (what the formatters use) and the process zone (pinned, so a
 * stray `new Date().getDate()` would show up too).
 *
 * Real Prisma on the test DB; the PM and date/time config are served in-process
 * (pm-fixtures installConfigOverrides).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import ExcelJS from 'exceljs';
import { prisma } from '../lib/prisma.js';
import { exportEntriesXlsx as exportPmXlsx } from '../modules/pm-schedules/pm-export.js';
import { exportEntriesXlsx as exportReplacementXlsx } from '../modules/replacement-schedule/export.js';
import { qnnDay } from '../modules/pm-schedules/qnn-message.js';
import { PmFixture, installConfigOverrides, defaultPmConfig, type ConfigOverrides } from '../modules/pm-schedules/__tests__/pm-fixtures.js';
import { pinTimeZone } from '../lib/__tests__/pin-time-zone.js';
import type { RequestContext } from '../types/context.js';

const fx = new PmFixture('PMDZ');
const YEAR = 2031; // a year no other suite schedules, so the PM export holds only ours
const MARCH_10 = new Date(Date.UTC(YEAR, 2, 10));
let cfg: ConfigOverrides;
let ahuName = '';
let replacementScheduleId = '';
let sa: { id: string; username: string };

beforeAll(async () => {
  const note = await fx.role('NOTE', ['DASHBOARD_VIEW']);
  cfg = installConfigOverrides(defaultPmConfig(note));
  sa = await fx.user('sa', 'SUPER_ADMIN');
  const block = await fx.instance('BLOCK', 'BLOCK');
  const ahu = await fx.instance('AHU', 'AHU', { parentId: block });
  ahuName = `${fx.tag}-AHU`;
  await fx.filter('f1', ahu);
  await fx.schedule(ahu, YEAR, sa.id, [{ plannedDate: MARCH_10, toleranceDays: 2 }]);
  const rs = await prisma.replacementSchedule.create({
    data: {
      uploadedBy: sa.id, uploadedByName: sa.username,
      entries: {
        create: [{
          ahuId: ahu, ahuName, filterMicron: '10', qty: 1, scheduleDate: MARCH_10, toleranceDays: 2,
          windowStart: new Date(Date.UTC(YEAR, 2, 8)), windowEnd: new Date(Date.UTC(YEAR, 2, 12)),
        }],
      },
    },
  });
  replacementScheduleId = rs.id;
}, 120_000);

afterAll(async () => {
  if (replacementScheduleId) await prisma.replacementSchedule.deleteMany({ where: { id: replacementScheduleId } });
  await fx.cleanup();
}, 120_000);

async function sheetRow(buf: Buffer, sheet: (wb: ExcelJS.Workbook) => ExcelJS.Worksheet, ahu: string) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as any);
  const ws = sheet(wb);
  const header = (ws.getRow(1).values as any[]).slice(1).map(String);
  for (let i = 2; i <= ws.rowCount; i++) {
    const row = ws.getRow(i);
    if (String(row.getCell(header.indexOf('AHU') + 1).value ?? '') === ahu) {
      return (name: string) => String(row.getCell(header.indexOf(name) + 1).value ?? '');
    }
  }
  throw new Error(`no row for ${ahu}`);
}

const ctx = (): RequestContext => ({ userId: sa.username, userSub: sa.id, userRole: 'SUPER_ADMIN', ipAddress: '127.0.0.1', sessionId: 'pmdz' });

for (const zone of ['America/New_York', 'Asia/Kolkata', 'UTC']) {
  describe(`configured and process zone ${zone}`, () => {
    let restore: () => void;
    beforeAll(() => {
      restore = pinTimeZone(zone);
      cfg.set('datetime', { dateFormat: 'DD/MM/YYYY', timeFormat: '24-hour', timezone: zone });
    });
    afterAll(() => { cfg.passthrough('datetime'); restore(); });

    it('the PM .xlsx export writes the planned date and window on their own days', async () => {
      const cell = await sheetRow(await exportPmXlsx(ctx(), YEAR), (wb) => wb.getWorksheet(`PM Schedule ${YEAR}`)!, ahuName);
      expect([cell('Planned Date'), cell('Window Start'), cell('Window End')]).toEqual([`10/03/${YEAR}`, `08/03/${YEAR}`, `12/03/${YEAR}`]);
    });

    it('the replacement .xlsx export writes the schedule date and window on their own days', async () => {
      const cell = await sheetRow(await exportReplacementXlsx(), (wb) => wb.worksheets[0], ahuName);
      expect([cell('Schedule Date'), cell('Window Start'), cell('Window End')]).toEqual([`10/03/${YEAR}`, `08/03/${YEAR}`, `12/03/${YEAR}`]);
    });

    it('QNN text (PM visits and replacement rows) names the stored day', async () => {
      expect(await qnnDay(MARCH_10)).toBe(`10/03/${YEAR}`);
      expect(await qnnDay(`${YEAR}-03-10`)).toBe(`10/03/${YEAR}`);
    });
  });
}
