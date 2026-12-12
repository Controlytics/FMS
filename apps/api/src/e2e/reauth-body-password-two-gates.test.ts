/**
 * 2026-12-12, operator report: "in general password setting when i enter password in reauthentication
 * its showing password is required when i entered correct password".
 *
 * PUT /api/config/password-policy passes TWO password gates: the policy-driven `enforceReauth`
 * (Action Re-auth row UPDATE_PASSWORD_POLICY), then the always-on `enforceReauthAlways`. Both take
 * `_currentPassword` out of the body first (2026-09-24, F2: so no handler can persist it). When the
 * caller's role was NOT on the policy row, the first gate removed the password and returned at
 * `!needed`; the second found no password and answered 401 REAUTH_REQUIRED, which the web shows as
 * "Password is required. Please enter your password." The Password Policy page sent the password in
 * the body only, so the correct password could never save it. Now a later gate in the same request
 * gets the password an earlier gate took (lib/reauth-check.ts `takeBodyPassword`), and it still never
 * reaches the handler, the stored settings or the audit row.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import { invalidateReauthCache } from '../lib/reauth-check.js';
import { snapshotConfig, restoreConfig, type ConfigSnapshot } from '../modules/notification-delivery/__tests__/cov-fixtures.js';
import { runSuffix, createUser, login, deleteUsers, addReauth, removeReauth, cleanupAll, type ReauthGrant } from './support/owned-fixtures.js';

const SUF = runSuffix();
const SA = `rbp_sa_${SUF}`.toLowerCase();
const SA_PW = 'Rbp2Gates@2026x';
let app: FastifyInstance;
let saId = '';
let token = '';
let policySnap: ConfigSnapshot;
let reauthSnap: ConfigSnapshot;
let grants: ReauthGrant = [];
const startedAt = new Date();

/** The page's own request before the fix: the password in the BODY only, no header. */
const saveBodyOnly = async (password?: string) => {
  const current = (await prisma.systemConfig.findUnique({ where: { configKey: 'password-policy' } }))?.configValue ?? {};
  return app.inject({
    method: 'PUT', url: '/api/config/password-policy',
    headers: { authorization: `Bearer ${token}` },
    payload: { ...(current as Record<string, unknown>), ...(password !== undefined ? { _currentPassword: password } : {}) },
  });
};
const rows = (action: string) => prisma.auditTrail.findMany({ where: { userId: SA, action, timestamp: { gte: startedAt } } });

/** The Action Re-auth policy with SUPER_ADMIN taken off UPDATE_PASSWORD_POLICY (the reported case). */
async function policyWithoutSuperAdmin() {
  const value = { ...((reauthSnap.row?.configValue ?? {}) as Record<string, unknown>) };
  const roles = Array.isArray(value.UPDATE_PASSWORD_POLICY) ? (value.UPDATE_PASSWORD_POLICY as string[]) : [];
  value.UPDATE_PASSWORD_POLICY = roles.filter((r) => r !== 'SUPER_ADMIN');
  await prisma.systemConfig.upsert({
    where: { configKey: 'action-reauth' },
    update: { configValue: value as never },
    create: { configKey: 'action-reauth', configValue: value as never, configType: 'security', requiresReauth: true },
  });
  invalidateReauthCache();
}

beforeAll(async () => {
  policySnap = await snapshotConfig('password-policy');
  reauthSnap = await snapshotConfig('action-reauth');
  app = await buildApp();
  saId = await createUser(SA, 'SUPER_ADMIN', SA_PW);
  token = await login(app, SA, SA_PW);
  await policyWithoutSuperAdmin();
});

afterAll(async () => {
  await cleanupAll([
    ['reauth grants', () => removeReauth(grants)],
    ['action-reauth', async () => { await restoreConfig(reauthSnap); invalidateReauthCache(); }],
    ['password policy', () => restoreConfig(policySnap)],
    ['users', () => deleteUsers([saId])],
    ['app', () => app?.close()],
  ]);
});

describe('a body-only password reaches the second gate of the same request', () => {
  it('role NOT on the policy row: the correct password saves (200), signed once, never stored', async () => {
    const res = await saveBodyOnly(SA_PW);
    expect(res.statusCode, res.body).toBe(200);
    expect(await rows('REAUTH_SUCCESS')).toHaveLength(1);
    const stored = await prisma.systemConfig.findUnique({ where: { configKey: 'password-policy' } });
    expect(JSON.stringify(stored?.configValue)).not.toContain(SA_PW);
    expect(JSON.stringify(stored?.configValue)).not.toContain('_currentPassword');
    const changed = await rows('CONFIG_CHANGED');
    expect(changed.length).toBeGreaterThan(0);
    for (const r of changed) expect(JSON.stringify([r.beforeValue, r.afterValue])).not.toContain(SA_PW);
  });

  it('a wrong password is refused as wrong (REAUTH_FAILED), not as missing', async () => {
    const res = await saveBodyOnly('Not-The-Password-9!');
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('REAUTH_FAILED');
  });

  it('no password at all is still REAUTH_REQUIRED', async () => {
    const res = await saveBodyOnly();
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('REAUTH_REQUIRED');
  });

  it('role ON the policy row: the first gate verifies, the second is skipped (one signature row)', async () => {
    grants = await addReauth([['UPDATE_PASSWORD_POLICY', 'SUPER_ADMIN']]);
    invalidateReauthCache();
    const before = (await rows('REAUTH_SUCCESS')).length;
    const res = await saveBodyOnly(SA_PW);
    expect(res.statusCode, res.body).toBe(200);
    expect((await rows('REAUTH_SUCCESS')).length).toBe(before + 1);
  });
});
