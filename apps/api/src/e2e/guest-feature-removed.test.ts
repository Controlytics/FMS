/**
 * The "Guest filter cleaning request" feature is removed (operator decision 2026-12-03: remove the entire
 * concept - application, API, database - and delete all its data, its audit records included).
 *
 *   - POST /api/guest/cleaning-request no longer exists: not public any more (401 without a session) and no
 *     route (404 with one);
 *   - its settings ('guest-cleaning-requests') and its notification type (GUEST_CLEANING_REQUEST) are gone
 *     from the database;
 *   - its audit records are deleted ONCE by the start-up step, only when migration 20261203120000 left the
 *     marker, with one chained AUDIT_RECORDS_BULK_DELETED record (who / which / why), the delete protection
 *     switched back on, and the marker removed; without the marker nothing is touched.
 *
 * Real routes, real Prisma, digilog_test_db.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp, authPost, authGet } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import { auditLog } from '../lib/audit.js';
import { runSuffix, createUser, deleteUsers, login, cleanupAll } from './support/owned-fixtures.js';
import {
  purgeRemovedGuestAuditRecords, GUEST_PURGE_MARKER_KEY, REMOVED_GUEST_AUDIT_ACTION, GUEST_PURGE_REASON,
} from '../modules/audit/purge-removed-guest-records.js';

const SUF = runSuffix();
const PW = 'GuestGone@2026xY';
let app: FastifyInstance;
let tok = '';
let userId = '';

const BODY = { name: 'Ravi', employeeId: 'EMP-1', block: 'B', area: 'A', ahu: 'H', filter: 'F' };

beforeAll(async () => {
  app = await buildApp([]);
  const username = `guestgone_${SUF}`.toLowerCase();
  userId = await createUser(username, 'SUPER_ADMIN', PW);
  tok = await login(app, username, PW);
}, 60_000);

afterAll(async () => {
  await cleanupAll([
    ['marker', () => prisma.systemConfig.deleteMany({ where: { configKey: GUEST_PURGE_MARKER_KEY } })],
    ['users', () => deleteUsers([userId])],
    ['app', async () => { await app?.close(); }],
  ]);
}, 60_000);

describe('guest filter cleaning request: removed', () => {
  it('the public endpoint is gone: 401 without a session, 404 with one', async () => {
    const anon = await app.inject({ method: 'POST', url: '/api/guest/cleaning-request', payload: BODY });
    expect(anon.statusCode).toBe(401);
    const signed = await authPost(app, '/api/guest/cleaning-request', tok, BODY);
    expect(signed.statusCode).toBe(404);
  });

  it('its settings and its notification type are gone from the database', async () => {
    expect(await prisma.systemConfig.count({ where: { configKey: 'guest-cleaning-requests' } })).toBe(0);
    const res = await authGet(app, '/api/config/dynamic/guest-cleaning-requests', tok);
    expect(res.statusCode).toBe(404);
    const labels = await prisma.$queryRaw<Array<{ enumlabel: string }>>`
      SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'NotificationType'`;
    expect(labels.length).toBeGreaterThan(0);
    expect(labels.map((l) => l.enumlabel)).not.toContain('GUEST_CLEANING_REQUEST');
  });
});

describe('one-time purge of its audit records', () => {
  it('without the migration marker it touches nothing', async () => {
    await prisma.systemConfig.deleteMany({ where: { configKey: GUEST_PURGE_MARKER_KEY } });
    expect(await purgeRemovedGuestAuditRecords()).toEqual({ deleted: 0, marker: false });
  });

  it('with the marker: deletes them with one chained record of the deletion, re-enables the protection, removes the marker; a second run does nothing', async () => {
    // A record as the removed feature wrote it, and the marker as migration 20261203120000 leaves it.
    const rowId = await auditLog({
      userId: `Ravi (EMP-${SUF})`, userName: 'Ravi', userRole: 'GUEST',
      action: REMOVED_GUEST_AUDIT_ACTION, targetType: 'guest_cleaning_request',
      afterValue: { guestName: 'Ravi', employeeId: `EMP-${SUF}`, filter: 'F' },
      reason: 'test record of the removed feature',
    });
    await prisma.systemConfig.create({
      data: { configKey: GUEST_PURGE_MARKER_KEY, configValue: { reason: 'test' }, configType: 'maintenance' },
    });
    const before = await prisma.auditTrail.count({ where: { action: REMOVED_GUEST_AUDIT_ACTION } });
    expect(before).toBeGreaterThanOrEqual(1);

    const r = await purgeRemovedGuestAuditRecords();
    expect(r).toEqual({ deleted: before, marker: true });

    expect(await prisma.auditTrail.count({ where: { action: REMOVED_GUEST_AUDIT_ACTION } })).toBe(0);
    expect(await prisma.auditTrail.findUnique({ where: { id: rowId } })).toBeNull();
    expect(await prisma.systemConfig.count({ where: { configKey: GUEST_PURGE_MARKER_KEY } })).toBe(0);

    // The deletion itself is on record: chained, by the system, with the reason and every deleted id.
    const meta = await prisma.auditTrail.findFirst({
      where: { action: 'AUDIT_RECORDS_BULK_DELETED', userRole: 'SYSTEM', reason: GUEST_PURGE_REASON },
      orderBy: { chainPosition: 'desc' },
    });
    expect(meta).not.toBeNull();
    expect(meta!.userId).toBe('system');
    const bv = meta!.beforeValue as { recordCount: number; records: Array<{ id: string; action: string }> };
    expect(bv.recordCount).toBe(before);
    expect(bv.records.map((x) => x.id)).toContain(rowId);
    expect(bv.records.every((x) => x.action === REMOVED_GUEST_AUDIT_ACTION)).toBe(true);
    expect(meta!.previousChecksum).toBeTruthy();

    // The delete protection is on again: a plain delete of any audit row is still refused.
    const trig = await prisma.$queryRaw<Array<{ enabled: string }>>`
      SELECT tgenabled::text AS enabled FROM pg_trigger WHERE tgname = 'audit_trail_no_delete'`;
    expect(trig).toEqual([{ enabled: 'O' }]);
    await expect(prisma.auditTrail.delete({ where: { id: meta!.id } })).rejects.toThrow();

    expect(await purgeRemovedGuestAuditRecords()).toEqual({ deleted: 0, marker: false });
  });
});
