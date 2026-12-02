/**
 * e2e — a deviation's DATE columns through the Super Admin edit
 * (PUT /api/super-admin/data/deviations/:id), 2026-12-02.
 *
 * scheduled_date / window_start / window_end are `@db.Date` (calendar days).
 * The Deviations page now sends a bare yyyy-mm-dd for them (before: an instant
 * built in the configured zone, which saved the PREVIOUS day in India). This
 * proves the server end: `new Date('yyyy-mm-dd')` is UTC midnight, and Prisma
 * stores that as the same DATE whatever the server's zone. Asserted on the
 * column's own text (`::text`), not on a JS Date.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import superAdminRoutes from '../modules/super-admin/routes.js';
import { pinTimeZone } from '../lib/__tests__/pin-time-zone.js';
import { runSuffix, createUser, login, deleteUsers, cleanupAll } from './support/owned-fixtures.js';

const SUF = runSuffix();
const SA = `cv_devdate_sa_${SUF}`.toLowerCase();
const SA_PW = 'CovDevDate@2026x';
const REASON = 'coverage: deviation DATE columns';

let app: FastifyInstance;
let saToken = '';
let saId = '';
const deviationIds: string[] = [];

beforeAll(async () => {
  app = await buildApp([{ prefix: '/api/super-admin', plugin: superAdminRoutes }]);
  saId = await createUser(SA, 'SUPER_ADMIN', SA_PW, 'Deviation Date SA');
  saToken = await login(app, SA, SA_PW);
}, 120_000);

afterAll(async () => {
  try {
    await cleanupAll([
      ['deviations', () => prisma.deviation.deleteMany({ where: { id: { in: deviationIds } } })],
      ['users', () => deleteUsers([saId])],
    ]);
  } finally {
    await app?.close();
  }
}, 120_000);

const put = (id: string, payload: Record<string, unknown>) =>
  app.inject({
    method: 'PUT', url: `/api/super-admin/data/deviations/${id}`,
    headers: { authorization: `Bearer ${saToken}`, 'x-reauth-password': SA_PW },
    payload: { _changeReason: REASON, ...payload },
  });

async function columns(id: string) {
  const [row] = await prisma.$queryRaw<Array<{ scheduled: string; ws: string | null; we: string }>>`
    SELECT scheduled_date::text AS scheduled, window_start::text AS ws, window_end::text AS we
      FROM deviations WHERE id = ${id}::uuid`;
  return row;
}

for (const tz of ['Asia/Kolkata', 'America/New_York']) {
  describe(`server zone ${tz}`, () => {
    let restore: () => void = () => {};
    beforeAll(() => { restore = pinTimeZone(tz); });
    afterAll(() => restore());

    it('a bare yyyy-mm-dd is stored as exactly that day in all three DATE columns', async () => {
      const dv = await prisma.deviation.create({
        data: {
          pmScheduleEntryId: randomUUID(), ahuId: randomUUID(), ahuName: `ZZDEVDATE-${SUF}`,
          scheduledDate: new Date('2026-03-10'), windowStart: new Date('2026-03-08'), windowEnd: new Date('2026-03-12'), overdueDaysAtOpen: 1,
        },
      });
      deviationIds.push(dv.id);
      expect(await columns(dv.id)).toEqual({ scheduled: '2026-03-10', ws: '2026-03-08', we: '2026-03-12' });

      const res = await put(dv.id, { scheduledDate: '2026-03-11', windowStart: '2026-03-01', windowEnd: '2026-03-31' });
      expect(res.statusCode).toBe(200);
      expect(await columns(dv.id)).toEqual({ scheduled: '2026-03-11', ws: '2026-03-01', we: '2026-03-31' });

      // Year and month edges: no day is lost to a zone offset.
      expect((await put(dv.id, { scheduledDate: '2027-01-01', windowStart: '2026-12-31', windowEnd: '2027-01-02' })).statusCode).toBe(200);
      expect(await columns(dv.id)).toEqual({ scheduled: '2027-01-01', ws: '2026-12-31', we: '2027-01-02' });

      // An edit that leaves the days out leaves them alone.
      expect((await put(dv.id, { closureReason: 'note only' })).statusCode).toBe(200);
      expect(await columns(dv.id)).toEqual({ scheduled: '2027-01-01', ws: '2026-12-31', we: '2027-01-02' });

      // An optional day cleared with '' is NULL.
      expect((await put(dv.id, { windowStart: '' })).statusCode).toBe(200);
      expect((await columns(dv.id)).ws).toBeNull();
    });
  });
}
