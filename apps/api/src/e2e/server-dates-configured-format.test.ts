/**
 * 2026-12-01 (operator: "whatever date and time format is configured should come
 * everywhere"): text the SERVER writes for a person names its dates in
 * Config → Date & Time, never ISO and never a JavaScript default string.
 *
 * One assertion per kind, through the real routes, in DD-MMM-YYYY / 12-hour —
 * neither ISO nor the default (DD/MM/YYYY), so each one proves the config was
 * read. Kinds locked in their own suites, under the same rule:
 *   - PM_VISIT_OVERLAP (guard)          pm-workflow-qnn.test.ts
 *   - upload skipped-row reasons        pm-schedules-upload.test.ts
 *   - PM_ENTRY_HAS_EVIDENCE             pm-schedules-crud-routes.test.ts
 *   - deviation "Moved from … to …"     pm-deviation-rescheduled.test.ts
 *   - ALREADY_REPLACED_FOR_TASK         replacement-schedule workflow-tasks.coverage.test.ts
 * (The deployment check's "Locked until <date>" left the list 2026-12-02: a lock
 * never expires now, so that message carries no date.)
 *
 * Config rows are served in-process (pm-fixtures.ts installConfigOverrides): the
 * real `datetime` row of the test database is never written.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import ExcelJS from 'exceljs';
import { buildApp } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import pmScheduleRoutes from '../modules/pm-schedules/routes.js';
import { dispatchNotification } from '../modules/notification-delivery/notification-dispatcher.js';
import {
  PmFixture, installConfigOverrides, defaultPmConfig, type ConfigOverrides,
} from '../modules/pm-schedules/__tests__/pm-fixtures.js';

const fx = new PmFixture('SDF');
const YEAR = 2093;
const DT = { dateFormat: 'DD-MMM-YYYY', timeFormat: '12-hour', timezone: 'Asia/Kolkata' };
const REASON = 'configured format check';

let app: FastifyInstance;
let cfg: ConfigOverrides;
let ahuId = '';
let ahuName = '';
let token = '';

const call = (method: 'GET' | 'POST', url: string, payload?: unknown) =>
  app.inject({
    method, url: `/api/pm-schedules${url}`,
    headers: { authorization: `Bearer ${token}` },
    ...(payload !== undefined ? { payload: payload as any } : {}),
  });

beforeAll(async () => {
  app = await buildApp([{ plugin: pmScheduleRoutes, prefix: '/api/pm-schedules' }]);
  const notifyRole = await fx.role('NOTE', ['DASHBOARD_VIEW']);
  cfg = installConfigOverrides({ ...defaultPmConfig(notifyRole), datetime: DT });
  const sa = await fx.user('sa', 'SUPER_ADMIN');
  token = await fx.login(app, sa.username);
  const block = await fx.instance('BLOCK', 'BLOCK');
  ahuId = await fx.instance('AHU', 'A1', { parentId: block });
  ahuName = `${fx.tag}-A1`;
}, 120_000);

afterAll(async () => {
  cfg?.passthrough('datetime');
  await fx.cleanup(app);
}, 120_000);

describe('server text follows Config → Date & Time (DD-MMM-YYYY, 12-hour)', () => {
  it('a QNN message names the visit date', async () => {
    const res = await call('POST', '/visits', { entityId: ahuId, plannedDate: `${YEAR}-03-05`, toleranceDays: 2, reason: REASON });
    expect(res.statusCode, res.body).toBe(201);
    const qnn = await prisma.qualityNotification.findFirst({ where: { pmScheduleEntryId: res.json().entry.id } });
    expect(qnn!.message).toBe(`PM visit for ${ahuName} on 05-Mar-${YEAR} added. Approved at once (Super Admin).`);
  });

  it('PM_VISIT_EXISTS and PM_VISIT_OVERLAP name their dates and windows', async () => {
    const same = await call('POST', '/visits', { entityId: ahuId, plannedDate: `${YEAR}-03-05`, toleranceDays: 2, reason: REASON });
    expect([same.statusCode, same.json().error]).toEqual([409, 'PM_VISIT_EXISTS']);
    expect(same.json().message).toBe(`${ahuName} already has a visit on 05-Mar-${YEAR} in the ${YEAR} schedule. Open that visit to change it instead.`);

    // 7 Mar ±1 → 6..8 Mar touches 5 Mar ±2 → 3..7 Mar.
    const overlap = await call('POST', '/visits', { entityId: ahuId, plannedDate: `${YEAR}-03-07`, toleranceDays: 1, reason: REASON });
    expect([overlap.statusCode, overlap.json().error]).toEqual([409, 'PM_VISIT_OVERLAP']);
    expect(overlap.json().message).toBe(
      `This visit cannot be scheduled here. The visit on 07-Mar-${YEAR} (± 1 day: 06-Mar-${YEAR} to 08-Mar-${YEAR}) `
      + `overlaps the visit on 05-Mar-${YEAR} (± 2 days: 03-Mar-${YEAR} to 07-Mar-${YEAR}). `
      + `One cleaning between 06-Mar-${YEAR} and 07-Mar-${YEAR} would satisfy both visits. `
      + "Choose a date whose window does not touch another visit's window.",
    );
  });

  it('the PM .xlsx export writes its date and date-time cells in the configured format', async () => {
    const res = await call('GET', `/entries/export.xlsx?year=${YEAR}`);
    expect(res.statusCode).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(res.rawPayload as any);
    const ws = wb.getWorksheet(`PM Schedule ${YEAR}`)!;
    const header = (ws.getRow(1).values as any[]).slice(1) as string[];
    const row = ws.getRow(2);
    const cell = (name: string) => String(row.getCell(header.indexOf(name) + 1).value ?? '');
    expect(cell('AHU')).toBe(ahuName);
    expect([cell('Planned Date'), cell('Window Start'), cell('Window End')]).toEqual([`05-Mar-${YEAR}`, `03-Mar-${YEAR}`, `07-Mar-${YEAR}`]);
    // An instant: the configured date, then the 12-hour time.
    expect(cell('Approved At')).toMatch(/^\d{2}-[A-Z][a-z]{2}-\d{4} \d{2}:\d{2} (AM|PM)$/);
  });

  it('a notification timestamp variable (e-mail / SMS / in-app) is rewritten in the configured format', async () => {
    const variables: Record<string, string> = { timestamp: '2093-03-05T04:30:00.000Z' };
    // A rule id that does not exist: the dispatcher normalises the variables, finds no rule, sends nothing.
    await dispatchNotification({ eventType: 'USER_LOGIN', context: {}, variables, forceRuleId: '00000000-0000-4000-8000-0000000000aa' });
    expect(variables.timestamp).toBe('05-Mar-2093 10:00 AM'); // 04:30 UTC = 10:00 IST
  });
});
