/**
 * DECISIONS #109 (operator 2026-12-22): the password-expiry count restarts ONLY when a save LOWERS the period
 * (or turns expiry on). Before, the floor was the policy row's own save time, so ANY save of General & Password
 * Settings (another field, the same value again) restarted every user's count: re-saving the page postponed
 * expiry for ever. Driven through the real save route (PUT /api/config/password-policy, signed) and the real
 * sign-in and per-request checks, against digilog_test_db. The policy and clock rows are put back afterwards.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import { invalidatePasswordPolicyCache } from '../plugins/auth.js';
import { PASSWORD_EXPIRY_CLOCK_KEY } from '../lib/password-expiry.js';
import { snapshotConfig, restoreConfig, type ConfigSnapshot } from '../modules/notification-delivery/__tests__/cov-fixtures.js';
import { runSuffix, createUser, login, deleteUsers, cleanupAll } from './support/owned-fixtures.js';

const SUF = runSuffix();
const SA = `pec_sa_${SUF}`.toLowerCase();
const OP = `pec_op_${SUF}`.toLowerCase();
const SA_PW = 'PecClock@2026x';
const OP_PW = 'PecUser@2026x';
const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY);

let app: FastifyInstance;
let saId = '';
let opId = '';
let token = '';
let policySnap: ConfigSnapshot;
let clockSnap: ConfigSnapshot;

const policyValue = async () =>
  ((await prisma.systemConfig.findUnique({ where: { configKey: 'password-policy' } }))?.configValue ?? {}) as Record<string, unknown>;
const clockStartedAt = async () =>
  ((await prisma.systemConfig.findUnique({ where: { configKey: PASSWORD_EXPIRY_CLOCK_KEY } }))?.configValue as { startedAt?: string } | undefined)?.startedAt ?? null;

/** Put the stored policy and clock where a case needs them (not through the route). */
async function setState(passwordExpiryDays: number, clock: Date | null, policySavedAt?: Date) {
  await prisma.systemConfig.update({
    where: { configKey: 'password-policy' },
    data: { configValue: { ...(await policyValue()), passwordExpiryDays, expiryNotificationDays: 0 } as never },
  });
  if (policySavedAt) {
    await prisma.$executeRaw`UPDATE system_config SET updated_at = ${policySavedAt} WHERE config_key = 'password-policy'`;
  }
  if (clock) {
    const value = { startedAt: clock.toISOString() };
    await prisma.systemConfig.upsert({
      where: { configKey: PASSWORD_EXPIRY_CLOCK_KEY },
      update: { configValue: value },
      create: { configKey: PASSWORD_EXPIRY_CLOCK_KEY, configValue: value, configType: 'security' },
    });
  } else {
    await prisma.systemConfig.deleteMany({ where: { configKey: PASSWORD_EXPIRY_CLOCK_KEY } });
  }
  invalidatePasswordPolicyCache();
}

/** The page's own signed save: the stored policy with `changes` over it. */
async function save(changes: Record<string, unknown>) {
  return app.inject({
    method: 'PUT', url: '/api/config/password-policy',
    headers: { authorization: `Bearer ${token}` },
    payload: { ...(await policyValue()), ...changes, _currentPassword: SA_PW },
  });
}

async function expectSaved(changes: Record<string, unknown>) {
  const res = await save(changes);
  expect(res.statusCode, res.body).toBe(200);
}

beforeAll(async () => {
  policySnap = await snapshotConfig('password-policy');
  clockSnap = await snapshotConfig(PASSWORD_EXPIRY_CLOCK_KEY);
  app = await buildApp();
  saId = await createUser(SA, 'SUPER_ADMIN', SA_PW);
  opId = await createUser(OP, 'OPERATOR', OP_PW);
  // The operator's password was set 3 days ago.
  await prisma.user.update({ where: { id: opId }, data: { passwordChangedAt: daysAgo(3), createdAt: daysAgo(3) } });
  token = await login(app, SA, SA_PW);
}, 60_000);

afterAll(async () => {
  await cleanupAll([
    ['password policy', () => restoreConfig(policySnap)],
    ['expiry clock', () => restoreConfig(clockSnap)],
    ['policy cache', async () => invalidatePasswordPolicyCache()],
    ['users', () => deleteUsers([saId, opId])],
    ['app', () => app?.close()],
  ]);
});

describe('the expiry count restarts only when the period is lowered', () => {
  it('saving ANOTHER setting, the same period again, or a higher one leaves the count where it is', async () => {
    const clock = daysAgo(10);
    await setState(90, clock);
    const minLength = Number((await policyValue()).minLength ?? 8);
    await expectSaved({ minLength: minLength === 8 ? 9 : 8 });
    expect(await clockStartedAt()).toBe(clock.toISOString());
    await expectSaved({ passwordExpiryDays: 90 });
    expect(await clockStartedAt()).toBe(clock.toISOString());
    await expectSaved({ passwordExpiryDays: 120 });
    expect(await clockStartedAt()).toBe(clock.toISOString());
  });

  it('LOWERING the period restarts it at the save (everyone gets the new period from now)', async () => {
    await setState(120, daysAgo(10));
    const before = Date.now();
    await expectSaved({ passwordExpiryDays: 1 });
    const started = new Date((await clockStartedAt())!).getTime();
    expect(started).toBeGreaterThanOrEqual(before - 1000);
    expect(started).toBeLessThanOrEqual(Date.now() + 1000);
  });

  it('turning expiry ON (0 -> 1, OQ TS-01 10.20 on a site with expiry off) restarts it', async () => {
    await setState(0, daysAgo(10));
    const before = Date.now();
    await expectSaved({ passwordExpiryDays: 1 });
    expect(new Date((await clockStartedAt())!).getTime()).toBeGreaterThanOrEqual(before - 1000);
  });

  it('a server not saved since the change (no clock row): an unrelated save keeps the old floor, it does not restart', async () => {
    const lastSave = daysAgo(5);
    await setState(90, null, lastSave);
    const minLength = Number((await policyValue()).minLength ?? 8);
    await expectSaved({ minLength: minLength === 8 ? 9 : 8 });
    expect(new Date((await clockStartedAt())!).getTime()).toBe(lastSave.getTime());
  });

  it('nothing the client sends reaches the clock', async () => {
    const clock = daysAgo(10);
    await setState(90, clock);
    await expectSaved({ startedAt: '2099-01-01T00:00:00.000Z', expiryClock: { startedAt: '2099-01-01T00:00:00.000Z' } });
    expect(await clockStartedAt()).toBe(clock.toISOString());
    expect(await policyValue()).not.toHaveProperty('startedAt');
    expect(await policyValue()).not.toHaveProperty('expiryClock');
    const direct = await app.inject({
      method: 'PUT', url: `/api/config/dynamic/${PASSWORD_EXPIRY_CLOCK_KEY}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { startedAt: '2099-01-01T00:00:00.000Z', _currentPassword: SA_PW },
    });
    expect(direct.statusCode).toBe(404);
    expect(await clockStartedAt()).toBe(clock.toISOString());
  });
});

describe('the reported weakness: re-saving the page no longer postpones a password that is due', () => {
  it('expiry 1 day, count restarted 2 days ago: after an unrelated save the 3-day-old password is still expired', async () => {
    // Signed in while the password was still in force.
    await setState(30, daysAgo(2));
    await prisma.session.updateMany({ where: { userId: opId, isActive: true }, data: { isActive: false, terminationReason: 'test_cleanup' } });
    const opToken = await login(app, OP, OP_PW);
    const ok = await app.inject({ method: 'GET', url: '/api/config/field-ids/current', headers: { authorization: `Bearer ${opToken}` } });
    expect(ok.statusCode, ok.body).toBe(200);

    // Now the period is 1 day (set directly: the count still restarted 2 days ago), then an unrelated save.
    await setState(1, daysAgo(2));
    const minLength = Number((await policyValue()).minLength ?? 8);
    await expectSaved({ minLength: minLength === 8 ? 9 : 8 });
    expect(new Date((await clockStartedAt())!).getTime()).toBeLessThan(daysAgo(1).getTime());

    // The open session: the next request is refused (per-request check, plugins/auth.ts).
    const refused = await app.inject({ method: 'GET', url: '/api/config/field-ids/current', headers: { authorization: `Bearer ${opToken}` } });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error).toBe('PASSWORD_EXPIRED');

    // A new sign-in: sent to change the password, with its PASSWORD_EXPIRED record (sign-in check, auth.service.ts).
    await prisma.user.update({ where: { id: opId }, data: { forcePasswordChange: false } });
    await prisma.session.updateMany({ where: { userId: opId, isActive: true }, data: { isActive: false, terminationReason: 'test_cleanup' } });
    const since = new Date();
    const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: OP, password: OP_PW } });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().user.forcePasswordChange).toBe(true);
    const audit = await prisma.auditTrail.findFirst({ where: { action: 'PASSWORD_EXPIRED', targetId: opId, timestamp: { gte: since } } });
    expect(audit).toBeTruthy();
  });
});
