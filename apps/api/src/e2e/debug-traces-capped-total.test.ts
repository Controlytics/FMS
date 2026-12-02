/**
 * Debug Traces list total is capped like the Audit Trail's (2026-12-02, F-14).
 *
 * The page polls GET /api/debug/traces every 10 s and, with no date range, ran
 * an exact COUNT(*) over the whole audit trail on every poll (7.4 M rows at one
 * year). It now counts to LIST_TOTAL_CAP and answers `totalCapped: true` beyond
 * it, the pager offering the next page while pages are full (lib/capped-count.ts).
 *
 * The cap is 10,000 in production; here it is 3 (the helper's own cap argument),
 * the pattern of list-capped-totals.test.ts. Audit rows stay behind by design
 * (audit_trail_no_delete); they are scoped by a fresh targetId.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';

vi.mock('../lib/capped-count.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/capped-count.js')>();
  return { ...actual, cappedCount: (count: (take: number) => Promise<number>) => actual.cappedCount(count, 3) };
});

import { buildApp } from './test-helper.js';
import { auditLog } from '../lib/audit.js';
import debugTraceRoutes from '../modules/debug-traces/routes.js';
import { runSuffix, createRole, createUser, login, deleteUsers, deleteRoles, cleanupAll } from './support/owned-fixtures.js';

const SUF = runSuffix();
const PW = 'CapDebug@2026x';
const USER = `cv_dtcap_${SUF}`.toLowerCase();
const ROLE = `CVDTCAP_${SUF}`;
const target = randomUUID();
let app: FastifyInstance;
let token = '';
const userIds: string[] = [];

beforeAll(async () => {
  app = await buildApp([{ prefix: '/api/debug/traces', plugin: debugTraceRoutes }]);
  await createRole(ROLE, ['READ_DEBUG_TRACE']);
  userIds.push(await createUser(USER, ROLE, PW));
  token = await login(app, USER, PW);
  for (let i = 0; i < 5; i++) {
    await auditLog({ userId: USER, userRole: ROLE, action: 'CONFIG_CHANGED', targetType: 'CAP_TEST', targetId: target, afterValue: { i } } as any);
  }
}, 60_000);

afterAll(async () => {
  try {
    await cleanupAll([['users', () => deleteUsers(userIds)], ['roles', () => deleteRoles([ROLE])]]);
  } finally {
    await app?.close();
  }
}, 60_000);

const get = (url: string) => app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });

describe('GET /api/debug/traces — capped total', () => {
  it('past the cap: total = cap, totalCapped, and one page ahead while pages are full', async () => {
    const p1 = await get(`/api/debug/traces?entityId=${target}&pageSize=2&page=1`);
    expect(p1.statusCode).toBe(200);
    expect(p1.json()).toMatchObject({ total: 3, totalCapped: true, page: 1, limit: 2, totalPages: 2 });
    expect(p1.json().data).toHaveLength(2);

    const p2 = await get(`/api/debug/traces?entityId=${target}&pageSize=2&page=2`);
    expect(p2.json()).toMatchObject({ totalCapped: true, totalPages: 3 }); // a full page 2 offers page 3

    const p3 = await get(`/api/debug/traces?entityId=${target}&pageSize=2&page=3`);
    expect(p3.json().data).toHaveLength(1); // rows past the cap are still served; a short page ends it
    expect(p3.json()).toMatchObject({ totalCapped: true, totalPages: 3 });
  });

  it('under the cap the total is exact and totalCapped is false', async () => {
    const r = await get(`/api/debug/traces?entityId=${randomUUID()}`);
    expect(r.json()).toMatchObject({ data: [], total: 0, totalCapped: false, totalPages: 1 });
  });
});
