/**
 * SEC-05 (security audit 2026-12-10; operator "Fix, 50 MB limit", 2026-12-14; DECISIONS #68).
 *
 * Every Excel upload route refuses a file that unpacks past 50 MB: 413 FILE_TOO_LARGE_UNPACKED, BEFORE the
 * signature (the right password is sent and is never even checked: no REAUTH_* row), nothing written and no
 * internal error. The file is 60 KB on the wire and 60 MB unpacked. Before the fix the filter upload took the
 * password and then unpacked all of it after the signature, and the PM / replacement uploads unpacked all of it.
 * Real harness app (production 5 MB multipart limit); own Super Admin, re-auth switched on for it by this file.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { prisma } from '../lib/prisma.js';
import { buildApp, internalErrors } from './test-helper.js';
import pmScheduleRoutes from '../modules/pm-schedules/routes.js';
import replacementScheduleRoutes from '../modules/replacement-schedule/routes.js';
import { SliceOwner, runTag, PASSWORD, type Caller } from '../modules/assets/__tests__/slice-support.js';
import { zipBomb } from '../lib/__tests__/zip-fixture.js';
import { XLSX_TOO_LARGE_MESSAGE } from '../lib/xlsx-guard.js';

const own = new SliceOwner(runTag('SEC5'));
let app: FastifyInstance;
let sa: { id: string; call: Caller };

function multipart(file: Buffer, fileName: string, fields: Record<string, string> = {}) {
  const b = `----sec05${randomUUID().replace(/-/g, '')}`;
  const chunks: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) chunks.push(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  chunks.push(
    Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet\r\n\r\n`),
    file, Buffer.from('\r\n'), Buffer.from(`--${b}--\r\n`),
  );
  return { body: Buffer.concat(chunks), headers: { 'content-type': `multipart/form-data; boundary=${b}` } };
}

beforeAll(async () => {
  app = await buildApp([
    { plugin: pmScheduleRoutes, prefix: '/api/pm-schedules' },
    { plugin: replacementScheduleRoutes, prefix: '/api/replacement-schedules' },
  ]);
  sa = await own.user(app, 'sa', 'SUPER_ADMIN');
  await own.reauth(['BULK_UPLOAD_FILTERS', 'CREATE_ASSET', 'UPLOAD_PM_SCHEDULES', 'UPLOAD_REPLACEMENT_SCHEDULE'], 'SUPER_ADMIN');
}, 60_000);

afterAll(async () => {
  await own.cleanup();
  await app?.close();
}, 60_000);

describe('SEC-05: an Excel upload that unpacks past 50 MB', () => {
  it('every upload route answers 413 FILE_TOO_LARGE_UNPACKED before the signature and writes nothing', async () => {
    const bomb = zipBomb(60);
    expect(bomb.length).toBeLessThan(200 * 1024);
    internalErrors.length = 0;
    const auditBefore = await prisma.auditTrail.count({ where: { userId: sa.id } });
    const schedulesBefore = await prisma.replacementSchedule.count();

    const sends: Array<[string, ReturnType<typeof multipart>]> = [
      ['/api/assets/instances/bulk-upload-filters', multipart(bomb, 'filters.xlsx', { ahuId: randomUUID() })],
      ['/api/assets/instances/bulk-upload-filters/validate', multipart(bomb, 'filters.xlsx', { ahuId: randomUUID() })],
      ['/api/pm-schedules/upload', multipart(bomb, 'pm.xlsx', { reason: 'annual PM plan' })],
      ['/api/replacement-schedules/validate', multipart(bomb, 'schedule.xlsx')],
      ['/api/replacement-schedules', multipart(bomb, 'schedule.xlsx', { reason: 'replacement plan' })],
    ];
    for (const [url, mp] of sends) {
      const res = await sa.call('POST', url, { ...mp, pw: PASSWORD });
      expect(res.status, url).toBe(413);
      expect(res.body, url).toEqual({ error: 'FILE_TOO_LARGE_UNPACKED', message: XLSX_TOO_LARGE_MESSAGE });
    }

    // The right password rode on every request and was never checked: no signature, no row of any kind.
    expect(await prisma.auditTrail.count({ where: { userId: sa.id, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } } })).toBe(0);
    expect(await prisma.auditTrail.count({ where: { userId: sa.id } })).toBe(auditBefore);
    expect(await prisma.replacementSchedule.count()).toBe(schedulesBefore);
    expect(internalErrors).toEqual([]);
  }, 60_000);
});
