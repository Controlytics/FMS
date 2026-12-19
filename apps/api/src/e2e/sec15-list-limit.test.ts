/**
 * SEC-15 (security audit 2026-12-10; operator "Limit to 5,000 per request", 2026-12-14; DECISIONS #71).
 *
 * A list of more than 5,000 items in any request body is refused with 400 TOO_MANY_ITEMS BEFORE validation, the
 * permission check and the signature: the right password rides on every request and is never checked (no REAUTH_*
 * row), nothing is written. Exactly 5,000 passes the limit; a report sent for review (its whole table, operator
 * 2026-12-14) is not limited. The tablet's batch scan (bulk-operate) is limited too since WAPT-43 (operator
 * 2026-12-19, DECISIONS #103; it was exempt from 2026-12-14).
 * Before the fix every one of these lists was accepted at any length. Real harness app; own Super Admin.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { prisma } from '../lib/prisma.js';
import { buildApp, internalErrors } from './test-helper.js';
import pmScheduleRoutes from '../modules/pm-schedules/routes.js';
import replacementScheduleRoutes from '../modules/replacement-schedule/routes.js';
import stageApprovalRoutes from '../modules/stage-approvals/routes.js';
import filterOperationsRoutes from '../modules/filter-operations/routes.js';
import reportReviewRoutes from '../modules/report-reviews/routes.js';
import { SliceOwner, runTag, PASSWORD, type Caller } from '../modules/assets/__tests__/slice-support.js';

const own = new SliceOwner(runTag('SEC15'));
let app: FastifyInstance;
let sa: { id: string; call: Caller };

const uuids = (n: number) => Array.from({ length: n }, () => randomUUID());

beforeAll(async () => {
  app = await buildApp([
    { plugin: pmScheduleRoutes, prefix: '/api/pm-schedules' },
    { plugin: replacementScheduleRoutes, prefix: '/api/replacement-schedules' },
    { plugin: stageApprovalRoutes, prefix: '/api/stage-approvals' },
    { plugin: filterOperationsRoutes, prefix: '/api/filters' },
    { plugin: reportReviewRoutes, prefix: '/api/report-reviews' },
  ]);
  sa = await own.user(app, 'sa', 'SUPER_ADMIN');
}, 60_000);

afterAll(async () => {
  await own.cleanup();
  await app?.close();
}, 60_000);

describe('SEC-15: at most 5,000 items in a request list', () => {
  it('every bulk route answers 400 TOO_MANY_ITEMS for 5,001 items, before the signature, writing nothing', async () => {
    internalErrors.length = 0;
    const auditBefore = await prisma.auditTrail.count({ where: { userId: sa.id } });
    const ids = uuids(5001);

    const sends: Array<[string, string, Record<string, unknown>, string]> = [
      ['POST', '/api/users/bulk-delete', { userIds: ids, reason: 'clean-up of leavers' }, 'userIds'],
      ['POST', '/api/audit/bulk-delete', { ids, reason: 'test records' }, 'ids'],
      ['POST', '/api/audit/bulk-redact', { ids, reason: 'personal data' }, 'ids'],
      ['POST', '/api/notifications/bulk-delete', { ids, reason: 'old notices' }, 'ids'],
      ['PUT', '/api/notifications/bulk-read', { ids }, 'ids'],
      ['POST', '/api/stage-approvals/bulk-decide', { ids, action: 'approve', remarks: 'checked' }, 'ids'],
      ['POST', '/api/pm-schedules/entries/approve', { entryIds: ids, comment: 'approved' }, 'entryIds'],
      ['POST', '/api/replacement-schedules/entries/review', { entryIds: ids, action: 'approve', remarks: 'reviewed' }, 'entryIds'],
      ['POST', '/api/assets/instances/approve', { filterIds: ids, remarks: 'approved' }, 'filterIds'],
    ];
    for (const [method, url, body, field] of sends) {
      const res = await sa.call(method as 'POST', url, { body, pw: PASSWORD });
      expect(res.status, url).toBe(400);
      expect(res.body, url).toEqual({
        error: 'TOO_MANY_ITEMS',
        message: `"${field}" has 5,001 items. At most 5,000 are accepted in one request: send the rest in another.`,
        details: { field, items: 5001, max: 5000 },
      });
    }

    // The right password rode on every request and was never checked.
    expect(await prisma.auditTrail.count({ where: { userId: sa.id, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } } })).toBe(0);
    expect(await prisma.auditTrail.count({ where: { userId: sa.id } })).toBe(auditBefore);
    expect(internalErrors).toEqual([]);
  }, 120_000);

  it('a list nested inside the body counts too, and names its place', async () => {
    const res = await sa.call('PUT', '/api/notifications/bulk-read', { body: { ids: [], extra: { inner: [{ list: uuids(5001) }] } } });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: 'TOO_MANY_ITEMS', details: { field: 'extra.inner[0].list', items: 5001 } });
  });

  it('exactly 5,000 items pass the limit (the route then answers as before)', async () => {
    const res = await sa.call('PUT', '/api/notifications/bulk-read', { body: { ids: uuids(5000) } });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true, count: 0 });
  }, 60_000);

  it("WAPT-43: the tablet's batch scan has the same limit: 5,001 items refused before the signature, 5,000 reach its own validation", async () => {
    const auditBefore = await prisma.auditTrail.count({ where: { userId: sa.id } });
    const over = await sa.call('POST', '/api/filters/bulk-operate', { body: { items: Array.from({ length: 5001 }, () => ({})) }, pw: PASSWORD });
    expect(over.status).toBe(400);
    expect(over.body).toEqual({
      error: 'TOO_MANY_ITEMS',
      message: '"items" has 5,001 items. At most 5,000 are accepted in one request: send the rest in another.',
      details: { field: 'items', items: 5001, max: 5000 },
    });
    expect(await prisma.auditTrail.count({ where: { userId: sa.id } })).toBe(auditBefore); // no REAUTH row, nothing written

    const atLimit = await sa.call('POST', '/api/filters/bulk-operate', { body: { items: Array.from({ length: 5000 }, () => ({})) } });
    expect(atLimit.status).toBe(400); // its own schema refuses the empty items
    expect(atLimit.body?.error).not.toBe('TOO_MANY_ITEMS');
  }, 60_000);

  it('a report sent for review is not limited (operator 2026-12-14): a 5,001-row table reaches its own checks', async () => {
    const reviewsBefore = await prisma.reportReview.count();
    const dataSnapshot = {
      title: 'Audit Trail', orientation: 'landscape',
      sections: [{ head: ['Time', 'User', 'Action'], body: Array.from({ length: 5001 }, (_, i) => [`t${i}`, 'opr1', 'LOGIN']) }],
    };
    // No assignee: the route's own first check (D03-09, before the signature) answers, so the request passed the
    // list limit and nothing was written.
    const res = await sa.call('POST', '/api/report-reviews', { body: { reportType: 'audit-trail', title: 'Audit Trail', dataSnapshot } });
    expect(res.status).toBe(400);
    expect(res.body?.error).toBe('ASSIGNEE_REQUIRED');
    // The same table anywhere else is still counted.
    const other = await sa.call('PUT', '/api/notifications/bulk-read', { body: { ids: [], dataSnapshot } });
    expect(other.body).toMatchObject({ error: 'TOO_MANY_ITEMS', details: { field: 'dataSnapshot.sections[0].body', items: 5001 } });
    expect(await prisma.reportReview.count()).toBe(reviewsBefore);
  }, 60_000);
});
