/**
 * SEC-20 (security audit 2026-12-10, DECISIONS #74): the session length is read through ONE rule
 * (`lib/session-length.ts`) at sign-in, at token refresh and on every request, and a save of the
 * `session` setting applies at once.
 *
 * Before: a non-number stored in the row (a direct database edit, an old backup; the save itself
 * checks 1-24) made EVERY sign-in fail with a 500, Super Admin included; 0 ended each session the
 * moment it began; and the request hook kept its own 1-minute cache that a save did not clear.
 *
 * The `session` row of the test database is put back exactly as it was in afterAll.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { Prisma } from '@prisma/client';
import { buildApp } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import { invalidateSessionLengthCache } from '../lib/session-length.js';
import { runSuffix, createUser, login, deleteUsers, cleanupAll } from './support/owned-fixtures.js';

const SUF = runSuffix();
const SA = `sec20_sa_${SUF}`.toLowerCase();
const SA_PW = 'Sec20Sa@2026x';

let app: FastifyInstance;
const userIds: string[] = [];
let original: { configValue: Prisma.JsonValue } | null = null;

const HOUR = 3_600_000;

/** Write the row directly, as a database edit or an old backup would (no save, so no cache clear). */
async function storeDirect(value: Record<string, unknown>) {
  await prisma.systemConfig.upsert({
    where: { configKey: 'session' },
    update: { configValue: value as Prisma.InputJsonValue },
    create: { configKey: 'session', configValue: value as Prisma.InputJsonValue, configType: 'system' } as any,
  });
  invalidateSessionLengthCache(); // the direct edit is seen at the next read, as after a minute in the field
}

async function signIn() {
  return app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: SA, password: SA_PW, force: true } });
}

async function sessionHoursLeft(token: string): Promise<number> {
  const { sessionId } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
  const s = await prisma.session.findUniqueOrThrow({ where: { id: sessionId } });
  return (s.expiresAt.getTime() - Date.now()) / HOUR;
}

beforeAll(async () => {
  app = await buildApp();
  original = await prisma.systemConfig.findUnique({ where: { configKey: 'session' }, select: { configValue: true } });
  userIds.push(await createUser(SA, 'SUPER_ADMIN', SA_PW));
});

afterAll(async () => {
  await cleanupAll([
    ['session config', async () => {
      if (original) {
        await prisma.systemConfig.update({ where: { configKey: 'session' }, data: { configValue: original.configValue as Prisma.InputJsonValue } });
      } else {
        await prisma.systemConfig.deleteMany({ where: { configKey: 'session' } });
      }
      invalidateSessionLengthCache();
    }],
    ['users', () => deleteUsers(userIds)],
    ['app', () => app?.close()],
  ]);
});

describe('SEC-20: one session-length rule', () => {
  it('a non-number in the row: sign-in still works, and the session runs 8 hours', async () => {
    await storeDirect({ sessionDurationHours: 'abc' });
    const res = await signIn();
    expect(res.statusCode, res.body).toBe(200);
    const hours = await sessionHoursLeft(res.json().token);
    expect(hours).toBeGreaterThan(7.9);
    expect(hours).toBeLessThanOrEqual(8);
  });

  it('0 in the row: the session does not end the moment it begins (8 hours)', async () => {
    await storeDirect({ sessionDurationHours: 0 });
    const res = await signIn();
    expect(res.statusCode, res.body).toBe(200);
    const token = res.json().token;
    expect(await sessionHoursLeft(token)).toBeGreaterThan(7.9);
    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { authorization: `Bearer ${token}` } });
    expect(me.statusCode, me.body).toBe(200);
  });

  it('a valid stored length is used at sign-in', async () => {
    await storeDirect({ sessionDurationHours: 3 });
    const res = await signIn();
    expect(res.statusCode, res.body).toBe(200);
    const hours = await sessionHoursLeft(res.json().token);
    expect(hours).toBeGreaterThan(2.9);
    expect(hours).toBeLessThanOrEqual(3);
  });

  it('a save through the settings route applies to the very next refresh (the cache is cleared)', async () => {
    await storeDirect({ sessionDurationHours: 8, autoLogoutEnabled: true, idleTimeoutMinutes: 15 });
    const token = await login(app, SA, SA_PW);
    const auth = { authorization: `Bearer ${token}` };

    const before = await app.inject({ method: 'POST', url: '/api/auth/refresh', headers: auth });
    expect(before.statusCode, before.body).toBe(200);
    expect(before.json().expiresIn).toBe('8h'); // read and cached

    const save = await app.inject({
      method: 'PUT', url: '/api/config/session',
      headers: { ...auth, 'x-reauth-password': SA_PW },
      payload: { sessionDurationHours: 5, autoLogoutEnabled: true, idleTimeoutMinutes: 15, _currentPassword: SA_PW },
    });
    expect(save.statusCode, save.body).toBe(200);

    const after = await app.inject({ method: 'POST', url: '/api/auth/refresh', headers: auth });
    expect(after.statusCode, after.body).toBe(200);
    expect(after.json().expiresIn).toBe('5h');
  });

  it('a save applies to the next request\'s sliding expiry too (the request hook kept a stale copy for a minute)', async () => {
    await storeDirect({ sessionDurationHours: 8, autoLogoutEnabled: true, idleTimeoutMinutes: 15 });
    const a = await login(app, SA, SA_PW);
    const me = (token: string) => app.inject({ method: 'GET', url: '/api/auth/me', headers: { authorization: `Bearer ${token}` } });
    expect((await me(a)).statusCode).toBe(200); // the hook renews the expiry: reads 8 and keeps it

    const save = await app.inject({
      method: 'PUT', url: '/api/config/session',
      headers: { authorization: `Bearer ${a}`, 'x-reauth-password': SA_PW },
      payload: { sessionDurationHours: 5, autoLogoutEnabled: true, idleTimeoutMinutes: 15, _currentPassword: SA_PW },
    });
    expect(save.statusCode, save.body).toBe(200);

    const b = await login(app, SA, SA_PW); // a new session: its first request renews its expiry
    expect((await me(b)).statusCode).toBe(200);
    const hours = await sessionHoursLeft(b);
    expect(hours).toBeGreaterThan(4.9);
    expect(hours).toBeLessThanOrEqual(5);
  });
});
