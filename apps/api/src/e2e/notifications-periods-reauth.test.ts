/**
 * /api/notifications — the period filters, an unparseable end date, and the
 * re-auth gate on (bulk) delete (coverage campaign 2026-10-21). Complements
 * e2e/notifications.test.ts with a throwaway, NON-admin user, so every list is
 * scoped to that user's own rows and the shared `admin` session is untouched.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import { isVisible } from '../modules/notifications/visibility.js';
import {
  uniq, ensureRole, ensureUser, deleteUsersAndRoles, login, addReauthRole, removeReauthRole,
} from '../modules/notification-delivery/__tests__/cov-fixtures.js';

const TAG = uniq();
const U = `covnp_u_${TAG}`;
const PW = 'CovNotifPer@2026';
const ROLE = `CNP_${TAG}`.slice(0, 20);
const ACTIONS = ['DELETE_NOTIFICATION', 'BULK_DELETE_NOTIFICATIONS'];
const DAY = 24 * 60 * 60 * 1000;

let app: FastifyInstance;
let token = '';
const ids: Record<string, string> = {};

const list = async (qs: string) =>
  (await app.inject({ method: 'GET', url: `/api/notifications?${qs}`, headers: { authorization: `Bearer ${token}` } })).json();
const idsOf = (body: any) => body.data.map((n: any) => n.id).sort();

beforeAll(async () => {
  app = await buildApp();
  await ensureRole(ROLE, ['NOTIFICATION_DELETE']);
  await ensureUser({ username: U, password: PW, role: ROLE });
  token = await login(app, U, PW);
  const mk = async (key: string, ageDays: number) => {
    ids[key] = (await prisma.notification.create({
      data: { type: 'USER_LOGIN', title: `cov ${key}`, message: `cov ${key} ${TAG}`, forUserId: U, createdAt: new Date(Date.now() - ageDays * DAY) },
    })).id;
  };
  await mk('now', 0);
  await mk('d100', 100);   // outside "quarter" (90 d)
  await mk('d800', 800);   // a previous calendar year
  await addReauthRole(ACTIONS, ROLE);
}, 60_000);

afterAll(async () => {
  await removeReauthRole(ACTIONS, ROLE);
  await prisma.notification.deleteMany({ where: { forUserId: U } });
  await deleteUsersAndRoles([U], [ROLE]);
  await app?.close();
}, 60_000);

describe('period / date filters', () => {
  it('week = the last 7 days; month = since the 1st of this month', async () => {
    expect(idsOf(await list('period=week'))).toEqual([ids.now]);
    expect(idsOf(await list('period=month'))).toEqual([ids.now]);
  });

  it('isRead filters on the read flag', async () => {
    await prisma.notification.update({ where: { id: ids.d100 }, data: { isRead: true, readAt: new Date() } });
    try {
      expect(idsOf(await list('isRead=true'))).toEqual([ids.d100]);
      expect(idsOf(await list('isRead=false'))).toEqual([ids.now, ids.d800].sort());
      expect((await list('isRead=false')).unreadCount).toBe(2);
    } finally {
      await prisma.notification.update({ where: { id: ids.d100 }, data: { isRead: false, readAt: null } });
    }
  });

  it('quarter = the last 90 days', async () => {
    expect(idsOf(await list('period=quarter'))).toEqual([ids.now]);
  });

  it('year = since 1 January of the current year', async () => {
    const jan1 = new Date(new Date().getFullYear(), 0, 1).getTime();
    const expected = [ids.now, ...(Date.now() - 100 * DAY >= jan1 ? [ids.d100] : [])].sort();
    expect(idsOf(await list('period=year'))).toEqual(expected);
  });

  it('all = no lower bound', async () => {
    expect(idsOf(await list('period=all'))).toEqual([ids.now, ids.d100, ids.d800].sort());
  });

  it('an end date that is not a date leaves the range open instead of matching nothing', async () => {
    expect(idsOf(await list('endDate=not-a-date'))).toEqual([ids.now, ids.d100, ids.d800].sort());
    const from = new Date(Date.now() - 200 * DAY).toISOString();
    expect(idsOf(await list(`startDate=${from}&endDate=garbage`))).toEqual([ids.now, ids.d100].sort());
  });

  it('rejects an unknown period', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/notifications?period=decade', headers: { authorization: `Bearer ${token}` } });
    expect(res.statusCode).toBe(400);
  });
});

describe('delete re-auth (PA-REAUTH-4)', () => {
  it('single and bulk delete demand the password for a role the policy names, and delete nothing without it', async () => {
    // 2026-12-01: each delete carries its reason (>= 5), so the refusal below is the signature's.
    const one = await app.inject({ method: 'DELETE', url: `/api/notifications/${ids.d800}`, headers: { authorization: `Bearer ${token}` }, payload: { reason: 'Old reminder, no longer valid' } });
    expect(one.statusCode).toBe(401);
    expect(one.json()).toMatchObject({ error: 'REAUTH_REQUIRED', action: 'DELETE_NOTIFICATION' });
    const bulk = await app.inject({
      method: 'POST', url: '/api/notifications/bulk-delete', headers: { authorization: `Bearer ${token}` }, payload: { ids: [ids.d100, ids.d800], reason: 'Old reminders, no longer valid' },
    });
    expect(bulk.statusCode).toBe(401);
    expect(bulk.json()).toMatchObject({ error: 'REAUTH_REQUIRED', action: 'BULK_DELETE_NOTIFICATIONS' });
    expect(await prisma.notification.count({ where: { forUserId: U } })).toBe(3);

    const ok = await app.inject({
      method: 'DELETE', url: `/api/notifications/${ids.d800}`, headers: { authorization: `Bearer ${token}`, 'x-reauth-password': PW },
      payload: { reason: 'Old reminder, no longer valid' },
    });
    expect(ok.statusCode).toBe(200);
    expect(await prisma.notification.findUnique({ where: { id: ids.d800 } })).toBeNull();
  });
});

describe('isVisible', () => {
  it('an addressed row is never visible to a caller with no username', () => {
    expect(isVisible({ type: 'USER_LOGIN', forUserId: 'someone' }, 'OPERATOR', undefined, [])).toBe(false);
    expect(isVisible({ type: 'USER_LOGIN', forUserId: 'someone' }, 'OPERATOR', 'someone', [])).toBe(true);
  });

  // 2026-12-06: a row addressed to a ROLE reaches that role's users (AHU / FCR requests, stage
  // interlock, PM overdue, report review ... all write forRole). Fail closed without a username.
  it('a role-addressed row is visible to that role only, and never without a username', () => {
    const row = { type: 'AHU_STATE_REQUESTED', forRole: 'SHIFTOFFICER', forUserId: null };
    expect(isVisible(row, 'SHIFTOFFICER', 'so1', [])).toBe(true);
    expect(isVisible(row, 'OPERATOR', 'op1', [])).toBe(false);
    expect(isVisible(row, 'SHIFTOFFICER', undefined, [])).toBe(false);
    expect(isVisible({ type: 'SYSTEM_ERROR', forRole: 'SUPER_ADMIN', forUserId: null }, 'SHIFTOFFICER', 'so1', [])).toBe(false);
  });
});

describe('a notice addressed to a role reaches the users of that role (2026-12-06)', () => {
  const U2 = `covnp_v_${TAG}`;
  const ROLE2 = `CNQ_${TAG}`.slice(0, 20);
  let roleNoticeId = '';
  let token2 = '';
  beforeAll(async () => {
    await ensureRole(ROLE2, []);
    await ensureUser({ username: U2, password: PW, role: ROLE2 });
    token2 = await login(app, U2, PW);
    roleNoticeId = (await prisma.notification.create({
      data: { type: 'AHU_STATE_REQUESTED', title: `cov role ${TAG}`, message: `cov role notice ${TAG}`, forRole: ROLE },
    })).id;
  }, 60_000);
  afterAll(async () => {
    await prisma.notification.deleteMany({ where: { forRole: { in: [ROLE, ROLE2] } } });
    await deleteUsersAndRoles([U2], [ROLE2]);
  }, 60_000);

  it('lists it for a user of the role, who can mark it read; a user of another role never sees it', async () => {
    const mine = await list('period=all');
    expect(mine.data.map((n: any) => n.id)).toContain(roleNoticeId);
    const read = await app.inject({ method: 'PUT', url: `/api/notifications/${roleNoticeId}/read`, headers: { authorization: `Bearer ${token}` }, payload: {} });
    expect(read.statusCode).toBe(200);
    const other = (await app.inject({ method: 'GET', url: '/api/notifications?period=all', headers: { authorization: `Bearer ${token2}` } })).json();
    expect(other.data.map((n: any) => n.id)).not.toContain(roleNoticeId);
    const otherRead = await app.inject({ method: 'PUT', url: `/api/notifications/${roleNoticeId}/read`, headers: { authorization: `Bearer ${token2}` }, payload: {} });
    expect(otherRead.statusCode).toBe(404);
  });
});
