/**
 * INJ-07 (security audit 2026-12-10): an administrator-typed regular expression
 * (the User ID custom pattern, the SMS gateway success pattern) could stop the
 * API's only event loop for hours on a hostile text. Now:
 *   - every run has a time limit (lib/admin-regex.ts);
 *   - a pattern that does not compile, or that runs past the limit on a probe
 *     text, is refused when it is SAVED, before the signature (D03-09);
 *   - POST /api/config/user-id/validate refuses a User ID longer than the longest
 *     one there can be (50) before any pattern runs on it.
 *
 * Inputs to a slow pattern stay at 27 characters or fewer: without the fix they
 * finish in about a second (the old-code proof of this file runs them), at 40
 * they would block for hours and no test timeout can interrupt that.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import { invalidateNotificationConfigCache } from '../modules/notification-delivery/config-loader.js';
import { snapshotConfig, restoreConfig, type ConfigSnapshot } from '../modules/notification-delivery/__tests__/cov-fixtures.js';
import {
  runSuffix, createUser, login, deleteUsers, addReauth, removeReauth, cleanupAll, type ReauthGrant,
} from './support/owned-fixtures.js';

const SUF = runSuffix();
const SA = `inj07_sa_${SUF}`.toLowerCase();
const SA_PW = 'Inj07Sa@2026x';

let app: FastifyInstance;
let token = '';
const userIds: string[] = [];
let grants: ReauthGrant = [];
let userIdSnap: ConfigSnapshot;
let smsSnap: ConfigSnapshot;

const SAFE_USER_ID_CONFIG = { format: 'CUSTOM_PATTERN', customPattern: '[A-Za-z0-9_]{6,50}', customPatternDescription: 'letters, numbers, _', length: 8, autoGenerate: false };

const send = (method: 'POST' | 'PUT', url: string, payload: Record<string, unknown>, password = SA_PW) =>
  app.inject({ method, url, headers: { authorization: `Bearer ${token}`, 'x-reauth-password': password }, payload });
const signatures = (since: Date) => prisma.auditTrail.count({
  where: { userId: SA, timestamp: { gte: since }, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } },
});
const storedUserIdConfig = async () => (await prisma.systemConfig.findUnique({ where: { configKey: 'user-id' } }))?.configValue as Record<string, unknown>;
const storedSmsConfig = async () => (await prisma.systemConfig.findUnique({ where: { configKey: 'notification-sms' } }))?.configValue as Record<string, unknown> | undefined;
/** A pattern written straight into the database, as a restore or a console edit could. */
const storeUserIdConfig = (value: Record<string, unknown>) => prisma.systemConfig.upsert({
  where: { configKey: 'user-id' },
  update: { configValue: value as never },
  create: { configKey: 'user-id', configValue: value as never, configType: 'user', requiresReauth: false },
});

beforeAll(async () => {
  userIdSnap = await snapshotConfig('user-id');
  smsSnap = await snapshotConfig('notification-sms');
  app = await buildApp();
  userIds.push(await createUser(SA, 'SUPER_ADMIN', SA_PW));
  // The two saves are policy-driven: switched on for SUPER_ADMIN while this file runs.
  grants = await addReauth([['UPDATE_USERID_CONFIG', 'SUPER_ADMIN'], ['UPDATE_SMS_CONFIG', 'SUPER_ADMIN']]);
  token = await login(app, SA, SA_PW);
});

afterAll(async () => {
  await cleanupAll([
    ['user-id config', () => restoreConfig(userIdSnap)],
    ['sms config', async () => { await restoreConfig(smsSnap); invalidateNotificationConfigCache(); }],
    ['reauth', () => removeReauth(grants)],
    ['users', () => deleteUsers(userIds)],
    ['app', () => app?.close()],
  ]);
});

// Every case starts from a quick pattern, so no case can inherit a slow one.
beforeEach(async () => { await storeUserIdConfig(SAFE_USER_ID_CONFIG); });

describe('INJ-07: POST /api/config/user-id/validate', () => {
  it('a User ID longer than 50 characters is refused (400) before any pattern runs; 50 is checked as usual', async () => {
    const long = await send('POST', '/api/config/user-id/validate', { userId: 'a'.repeat(51) });
    expect(long.statusCode, long.body).toBe(400);
    expect(long.json().error).toBe('VALIDATION_ERROR');

    const atMost = await send('POST', '/api/config/user-id/validate', { userId: 'a'.repeat(50) });
    expect(atMost.statusCode, atMost.body).toBe(200);
    expect(atMost.json()).toEqual({ valid: true });
  });

  it('a slow pattern already in the database is stopped at its limit: the check answers at once, with the reason', async () => {
    await storeUserIdConfig({ ...SAFE_USER_ID_CONFIG, customPattern: '(a+)+', customPatternDescription: 'only a' });
    const t = Date.now();
    const res = await send('POST', '/api/config/user-id/validate', { userId: 'a'.repeat(26) + '!' });
    const ms = Date.now() - t;
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ valid: false, errors: ['The configured User ID pattern takes too long to check. Ask an administrator to simplify it.'] });
    expect(ms).toBeLessThan(2000);

    // The same pattern still decides an ordinary User ID.
    expect((await send('POST', '/api/config/user-id/validate', { userId: 'aaaaaa' })).json()).toEqual({ valid: true });
    expect((await send('POST', '/api/config/user-id/validate', { userId: 'abcdef' })).json()).toEqual({ valid: false, errors: ['only a'] });
  });
});

describe('INJ-07: PUT /api/config/user-id refuses a bad pattern before the signature', () => {
  it('a pattern that runs too long is 400 USER_ID_PATTERN_TOO_SLOW, signs nothing and saves nothing', async () => {
    const since = new Date();
    const res = await send('PUT', '/api/config/user-id', { ...SAFE_USER_ID_CONFIG, customPattern: '(a+)+' });
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json().error).toBe('USER_ID_PATTERN_TOO_SLOW');
    expect(res.json().message).toMatch(/takes too long to check on a 50-character User ID/);
    expect(await signatures(since)).toBe(0);
    expect((await storedUserIdConfig()).customPattern).toBe(SAFE_USER_ID_CONFIG.customPattern);
  });

  it('a pattern that does not compile is 400 USER_ID_PATTERN_INVALID and signs nothing', async () => {
    const since = new Date();
    const res = await send('PUT', '/api/config/user-id', { ...SAFE_USER_ID_CONFIG, customPattern: '[A-Z' });
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json()).toMatchObject({ error: 'USER_ID_PATTERN_INVALID', message: 'The custom pattern is not a valid regular expression.' });
    expect(await signatures(since)).toBe(0);
    expect((await storedUserIdConfig()).customPattern).toBe(SAFE_USER_ID_CONFIG.customPattern);
  });

  it('an ordinary pattern is still signed and saved (the gate did not move out of the way)', async () => {
    const since = new Date();
    const res = await send('PUT', '/api/config/user-id', { ...SAFE_USER_ID_CONFIG, customPattern: '(EMP|CON)-\\d{3,6}' });
    expect(res.statusCode, res.body).toBe(200);
    expect(await prisma.auditTrail.count({ where: { userId: SA, timestamp: { gte: since }, action: 'REAUTH_SUCCESS' } })).toBe(1);
    expect((await storedUserIdConfig()).customPattern).toBe('(EMP|CON)-\\d{3,6}');
  });
});

describe('INJ-07: PUT /api/notification-settings/sms refuses a bad success pattern before the signature', () => {
  it('a pattern that runs too long is 400 SMS_SUCCESS_PATTERN_TOO_SLOW, signs nothing and saves nothing', async () => {
    const before = await storedSmsConfig();
    const since = new Date();
    const res = await send('PUT', '/api/notification-settings/sms', { provider: 'http-gateway', httpGatewayUrl: 'https://gw.inj07.test/x', httpGatewaySuccessRegex: '(a+)+$' });
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json().error).toBe('SMS_SUCCESS_PATTERN_TOO_SLOW');
    expect(res.json().message).toMatch(/takes too long to check/);
    expect(await signatures(since)).toBe(0);
    expect(await storedSmsConfig()).toEqual(before);
  });

  it('a pattern that does not compile is 400 SMS_SUCCESS_PATTERN_INVALID and signs nothing', async () => {
    const since = new Date();
    const res = await send('PUT', '/api/notification-settings/sms', { provider: 'http-gateway', httpGatewayUrl: 'https://gw.inj07.test/x', httpGatewaySuccessRegex: '(' });
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json()).toMatchObject({ error: 'SMS_SUCCESS_PATTERN_INVALID', message: 'The success pattern is not a valid regular expression.' });
    expect(await signatures(since)).toBe(0);
  });

  it('an ordinary pattern (and an empty one) is still signed and saved', async () => {
    const since = new Date();
    const pattern = '"status"\\s*:\\s*"success"';
    const res = await send('PUT', '/api/notification-settings/sms', { provider: 'http-gateway', httpGatewayUrl: 'https://gw.inj07.test/x', httpGatewaySuccessRegex: pattern });
    expect(res.statusCode, res.body).toBe(200);
    expect((await storedSmsConfig())?.httpGatewaySuccessRegex).toBe(pattern);

    const cleared = await send('PUT', '/api/notification-settings/sms', { httpGatewaySuccessRegex: '' });
    expect(cleared.statusCode, cleared.body).toBe(200);
    expect((await storedSmsConfig())?.httpGatewaySuccessRegex).toBe('');
    expect(await prisma.auditTrail.count({ where: { userId: SA, timestamp: { gte: since }, action: 'REAUTH_SUCCESS' } })).toBe(2);
  });
});
