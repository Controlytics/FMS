/**
 * DB-10 (security audit 2026-12-10; operator 2026-12-12 "Yes, build it"): the e-mail, SMS and directory
 * passwords are stored scrambled (lib/config-secrets.ts), through every path that writes them, and opened for
 * every path that uses them. Driven through the real routes against digilog_test_db, with this file's own
 * CONFIG_SECRET_KEY (process.env, restored afterwards). The three settings rows are snapshotted and put back.
 *
 * Each test fails on the code before DB-10: the rows held the passwords as typed.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import ldapRoutes from '../modules/ldap/routes.js';
import { ldapService } from '../modules/ldap/ldap.service.js';
import { getEmailConfig, getSmsConfig, invalidateNotificationConfigCache } from '../modules/notification-delivery/config-loader.js';
import { isSealed, openSecretValue, sealConfigSecrets, scrambleStoredSecrets } from '../lib/config-secrets.js';
import {
  uniq, ensureRole, ensureUser, deleteUsersAndRoles, login, snapshotConfig, restoreConfig, setConfig, serializeRow,
  type ConfigSnapshot,
} from '../modules/notification-delivery/__tests__/cov-fixtures.js';

const { sendMail, verify, createTransport, lookup } = vi.hoisted(() => {
  const sendMail = vi.fn(async () => ({ messageId: 'db10-msg' }));
  const verify = vi.fn(async () => true);
  return { sendMail, verify, createTransport: vi.fn(() => ({ sendMail, verify })), lookup: vi.fn() };
});
vi.mock('nodemailer', () => ({ default: { createTransport } }));
vi.mock('node:dns/promises', () => ({ lookup, default: { lookup } }));
// SEC-14 (2026-12-14): an admin-typed URL is fetched by lib/pinned-fetch.ts, at the checked address. Here it hands
// the call to the stubbed global fetch, so these tests keep watching the request; the connection: pinned-fetch.test.ts.
vi.mock('../lib/pinned-fetch.js', () => ({ pinnedFetch: (url: URL, init: unknown) => (globalThis.fetch as any)(url.toString(), init) }));

const KEY = randomBytes(48).toString('hex');
const OTHER_KEY = randomBytes(48).toString('hex');
const savedKey = process.env.CONFIG_SECRET_KEY;
const MASK = '•'.repeat(8);
const TAG = uniq();
const PW = 'Db10Secrets@2026x';
const SA = `db10_sa_${TAG}`;
const RO = `db10_ro_${TAG}`;
const ROLE_RO = `DB10_R_${TAG}`.slice(0, 20);
const fetchMock = vi.fn();

// Distinct, searchable values: none may appear in a stored row or an audit row.
const SMTP_PW = `smtp-pw-${TAG}`;
const CLIENT_SECRET = `client-secret-${TAG}`;
const ACCESS = `access-token-${TAG}`;
const REFRESH = `refresh-token-${TAG}`;
const TWILIO = `twilio-token-${TAG}`;
const GW_HEADER = `Bearer gateway-key-${TAG}`;
const BIND_PW = `bind-pw-${TAG}`;

const EMAIL_BASE = {
  // TEST-NET-1 (RFC 5737, never routed); the transport is mocked anyway.
  host: '192.0.2.1', port: 1, secure: false, enabled: true, authType: 'basic',
  username: 'db10@db10.test', fromEmail: 'noreply@db10.test', fromName: 'DB10',
};

let app: FastifyInstance;
let sa = '';
let ro = '';
const snaps: ConfigSnapshot[] = [];

const H = (token = sa) => ({ authorization: `Bearer ${token}`, 'x-reauth-password': PW });
const raw = async (key: string) => (await prisma.systemConfig.findUnique({ where: { configKey: key } }))?.configValue as Record<string, any>;
const rawText = async (key: string) => JSON.stringify(await raw(key));
const latestAudit = (action: string, targetId: string) =>
  prisma.auditTrail.findFirst({ where: { action, targetId }, orderBy: { chainPosition: 'desc' } });
const put = (url: string, payload: unknown) => app.inject({ method: 'PUT', url, headers: H(), payload: payload as any });
const get = (url: string, token = sa) => app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });

beforeAll(async () => {
  for (const k of ['notification-email', 'notification-sms', 'ldap']) snaps.push(await snapshotConfig(k));
  process.env.CONFIG_SECRET_KEY = KEY;
  app = await buildApp([{ plugin: ldapRoutes, prefix: '/api/ldap' }]);
  await ensureRole(ROLE_RO, ['CONFIG_READ']);
  await ensureUser({ username: SA, password: PW, role: 'SUPER_ADMIN' });
  await ensureUser({ username: RO, password: PW, role: ROLE_RO });
  sa = await login(app, SA, PW);
  ro = await login(app, RO, PW);
  vi.stubGlobal('fetch', fetchMock);
  lookup.mockImplementation(async (host: string) => {
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return [{ address: host, family: 4 }];
    if (host === 'login.microsoftonline.com') return [{ address: '20.190.160.20', family: 4 }];
    throw Object.assign(new Error(`ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
  });
}, 60_000);

afterEach(() => {
  process.env.CONFIG_SECRET_KEY = KEY;
  fetchMock.mockReset();
  createTransport.mockClear();
  invalidateNotificationConfigCache();
});

afterAll(async () => {
  vi.unstubAllGlobals();
  for (const s of snaps) await restoreConfig(s);
  invalidateNotificationConfigCache();
  await deleteUsersAndRoles([SA, RO], [ROLE_RO]);
  if (savedKey === undefined) delete process.env.CONFIG_SECRET_KEY;
  else process.env.CONFIG_SECRET_KEY = savedKey;
  await app.close();
});

describe('DB-10: e-mail settings', () => {
  it('a saved password is stored scrambled, the page shows the mask, a masked echo keeps it, the sender gets it opened', async () => {
    expect((await put('/api/notification-settings/email', { ...EMAIL_BASE, password: SMTP_PW, clientSecret: CLIENT_SECRET })).statusCode).toBe(200);
    const stored = await raw('notification-email');
    expect(isSealed(stored.password)).toBe(true);
    expect(isSealed(stored.clientSecret)).toBe(true);
    expect(await rawText('notification-email')).not.toContain(SMTP_PW);
    expect(await rawText('notification-email')).not.toContain(CLIENT_SECRET);

    const page = (await get('/api/notification-settings/email')).json();
    expect(page.password).toBe(MASK);
    expect(page.clientSecret).toBe(MASK);

    // The page sends the mask back for a field it did not change: the stored value is kept byte for byte.
    expect((await put('/api/notification-settings/email', { ...EMAIL_BASE, password: MASK, clientSecret: MASK })).statusCode).toBe(200);
    const after = await raw('notification-email');
    expect(after.password).toBe(stored.password);
    expect(after.clientSecret).toBe(stored.clientSecret);

    invalidateNotificationConfigCache();
    expect((await getEmailConfig())!.password).toBe(SMTP_PW);
    const sent = await app.inject({ method: 'POST', url: '/api/notification-settings/email/test', headers: H(), payload: { recipient: 'qa@db10.test' } });
    expect(sent.json().success).toBe(true);
    expect((createTransport.mock.calls.at(-1) as any[])[0].auth).toEqual({ user: EMAIL_BASE.username, pass: SMTP_PW });

    // The audit row of the save keeps only the safe fields: neither the password nor its scrambled form.
    const row = serializeRow(await latestAudit('UPDATE_EMAIL_CONFIG', 'notification-email'));
    for (const s of [SMTP_PW, CLIENT_SECRET, 'enc:v1:']) expect(row).not.toContain(s);
  });

  it('OAuth2: authorize keeps the client secret scrambled, the callback exchanges it opened and stores the tokens scrambled', async () => {
    const oauth = { ...EMAIL_BASE, authType: 'oauth2', oauth2Provider: 'microsoft', clientId: 'db10-cid', providerTenantId: 'tid-db10', clientSecret: CLIENT_SECRET };
    expect((await put('/api/notification-settings/email', oauth)).statusCode).toBe(200);
    const sealedSecret = (await raw('notification-email')).clientSecret;

    const auth = await app.inject({
      method: 'GET', url: '/api/notification-settings/email/oauth2/authorize',
      headers: { authorization: `Bearer ${sa}`, 'x-forwarded-host': 'fms.db10.test', 'x-forwarded-proto': 'https' },
    });
    const state = new URL(auth.json().authUrl).searchParams.get('state')!;
    expect((await raw('notification-email')).clientSecret).toBe(sealedSecret);

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ access_token: ACCESS, refresh_token: REFRESH, expires_in: 3600 }), { status: 200 }));
    const cb = await app.inject({ method: 'GET', url: `/api/notification-settings/email/oauth2/code?code=db10code&state=${encodeURIComponent(state)}` });
    expect(cb.statusCode).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const exchange = new URLSearchParams(String((fetchMock.mock.calls[0] as any[])[1].body));
    expect(exchange.get('client_secret')).toBe(CLIENT_SECRET);

    const stored = await raw('notification-email');
    expect(isSealed(stored.accessToken)).toBe(true);
    expect(isSealed(stored.refreshToken)).toBe(true);
    expect(stored.clientSecret).toBe(sealedSecret);
    for (const s of [ACCESS, REFRESH, CLIENT_SECRET]) expect(await rawText('notification-email')).not.toContain(s);
    expect(openSecretValue('notification-email', 'refreshToken', stored.refreshToken).value).toBe(REFRESH);

    expect((await get('/api/notification-settings/email/oauth2/status')).json().hasRefreshToken).toBe(true);
    const page = (await get('/api/notification-settings/email')).json();
    expect(page.refreshToken).toBe(MASK);
    expect(page).not.toHaveProperty('accessToken');
  });

  it('a token refresh sends the opened refresh token and stores the new tokens scrambled', async () => {
    await setConfig('notification-email', sealConfigSecrets('notification-email', {
      ...EMAIL_BASE, authType: 'oauth2', oauth2Provider: 'microsoft', clientId: 'db10-cid', providerTenantId: 'tid-db10',
      clientSecret: CLIENT_SECRET, refreshToken: REFRESH, accessToken: 'expired', tokenExpiresAt: Date.now() - 1000,
    }));
    const NEW_ACCESS = `${ACCESS}-2`;
    const NEW_REFRESH = `${REFRESH}-2`;
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ access_token: NEW_ACCESS, refresh_token: NEW_REFRESH, expires_in: 3600 }), { status: 200 }));
    const res = await app.inject({ method: 'POST', url: '/api/notification-settings/email/test', headers: H(), payload: {} });
    expect(res.json().success).toBe(true);
    const sent = new URLSearchParams(String((fetchMock.mock.calls[0] as any[])[1].body));
    expect(sent.get('refresh_token')).toBe(REFRESH);
    expect(sent.get('client_secret')).toBe(CLIENT_SECRET);

    const stored = await raw('notification-email');
    expect(isSealed(stored.accessToken)).toBe(true);
    expect(isSealed(stored.refreshToken)).toBe(true);
    expect(openSecretValue('notification-email', 'accessToken', stored.accessToken).value).toBe(NEW_ACCESS);
    expect(openSecretValue('notification-email', 'refreshToken', stored.refreshToken).value).toBe(NEW_REFRESH);
    for (const s of [NEW_ACCESS, NEW_REFRESH, CLIENT_SECRET]) expect(await rawText('notification-email')).not.toContain(s);
  });
});

describe('DB-10: SMS and directory settings', () => {
  it('SMS: the provider secret and every gateway header value are stored scrambled; a masked echo keeps them', async () => {
    const sms = { enabled: false, provider: 'http-gateway', twilioAuthToken: TWILIO, httpGatewayUrl: 'https://gw.db10.test/send', httpGatewayHeaders: { Authorization: GW_HEADER } };
    expect((await put('/api/notification-settings/sms', sms)).statusCode).toBe(200);
    const stored = await raw('notification-sms');
    expect(isSealed(stored.twilioAuthToken)).toBe(true);
    expect(isSealed(stored.httpGatewayHeaders.Authorization)).toBe(true);
    for (const s of [TWILIO, GW_HEADER]) expect(await rawText('notification-sms')).not.toContain(s);

    const page = (await get('/api/notification-settings/sms')).json();
    expect(page.twilioAuthToken).toBe(MASK);
    expect(page.httpGatewayHeaders).toEqual({ Authorization: MASK });

    expect((await put('/api/notification-settings/sms', { ...sms, twilioAuthToken: MASK, httpGatewayHeaders: { Authorization: MASK } })).statusCode).toBe(200);
    const after = await raw('notification-sms');
    expect(after.twilioAuthToken).toBe(stored.twilioAuthToken);
    expect(after.httpGatewayHeaders.Authorization).toBe(stored.httpGatewayHeaders.Authorization);

    invalidateNotificationConfigCache();
    const cfg = (await getSmsConfig())!;
    expect(cfg.twilioAuthToken).toBe(TWILIO);
    expect(cfg.httpGatewayHeaders).toEqual({ Authorization: GW_HEADER });
    const row = serializeRow(await latestAudit('UPDATE_SMS_CONFIG', 'notification-sms'));
    for (const s of [TWILIO, GW_HEADER, 'enc:v1:']) expect(row).not.toContain(s);
  });

  it('directory (LDAP): the bind password is stored scrambled, the page shows the mask, the service gets it opened', async () => {
    const ldap = { enabled: false, serverUrl: 'ldap://192.0.2.1:389', bindDN: 'cn=svc,dc=db10,dc=test', bindPassword: BIND_PW };
    expect((await put('/api/ldap/config', ldap)).statusCode).toBe(200);
    const stored = await raw('ldap');
    expect(isSealed(stored.bindPassword)).toBe(true);
    expect(await rawText('ldap')).not.toContain(BIND_PW);
    expect((await get('/api/ldap/config')).json().bindPassword).toBe('********');
    expect((await ldapService.getConfig()).bindPassword).toBe(BIND_PW);

    expect((await put('/api/ldap/config', { ...ldap, bindPassword: '********' })).statusCode).toBe(200);
    const after = await raw('ldap');
    expect(isSealed(after.bindPassword)).toBe(true);
    expect((await ldapService.getConfig()).bindPassword).toBe(BIND_PW);
    const row = serializeRow(await latestAudit('LDAP_CONFIG_UPDATED', 'ldap'));
    for (const s of [BIND_PW, 'enc:v1:']) expect(row).not.toContain(s);
  });
});

describe('DB-10: restored on a server with another key', () => {
  it('every scrambled password counts as empty, the pages ask for it again, and the dashboard names each one', async () => {
    await setConfig('notification-email', sealConfigSecrets('notification-email', {
      ...EMAIL_BASE, authType: 'oauth2', oauth2Provider: 'microsoft', clientId: 'db10-cid',
      password: SMTP_PW, clientSecret: CLIENT_SECRET, refreshToken: REFRESH, accessToken: ACCESS, tokenExpiresAt: Date.now() + 3_600_000,
    }));
    await setConfig('notification-sms', sealConfigSecrets('notification-sms', { enabled: false, provider: 'http-gateway', twilioAuthToken: TWILIO, httpGatewayHeaders: { Authorization: GW_HEADER } }));
    await setConfig('ldap', sealConfigSecrets('ldap', { enabled: false, serverUrl: 'ldap://192.0.2.1:389', bindDN: 'cn=svc', bindPassword: BIND_PW }));

    const fine = (await get('/api/system-health/config-secrets')).json();
    expect(fine).toEqual({ keyed: true, warning: false, unreadable: [] });

    process.env.CONFIG_SECRET_KEY = OTHER_KEY;
    invalidateNotificationConfigCache();
    const email = (await get('/api/notification-settings/email')).json();
    expect([email.password, email.clientSecret, email.refreshToken]).toEqual(['', '', '']);
    const sms = (await get('/api/notification-settings/sms')).json();
    expect(sms.twilioAuthToken).toBe('');
    expect(sms.httpGatewayHeaders).toEqual({ Authorization: '' });
    expect((await get('/api/ldap/config')).json().bindPassword).toBe('');
    expect((await get('/api/notification-settings/email/oauth2/status')).json().hasRefreshToken).toBe(false);
    expect((await getEmailConfig())!.password).toBe('');

    const health = (await get('/api/system-health/config-secrets')).json();
    expect(health.keyed).toBe(true);
    expect(health.warning).toBe(true);
    // The OAuth2 access token renews itself from the refresh token: not named.
    expect(health.unreadable.map((u: any) => `${u.configKey}.${u.field}`)).toEqual([
      'notification-email.password', 'notification-email.clientSecret', 'notification-email.refreshToken',
      'notification-sms.twilioAuthToken', 'notification-sms.httpGatewayHeaders.Authorization',
      'ldap.bindPassword',
    ]);
    expect(health.unreadable.map((u: any) => u.label)).toContain('SMS gateway header "Authorization"');
    expect(health.unreadable.map((u: any) => u.page)).toContain('Directory (LDAP)');
    for (const s of [SMTP_PW, CLIENT_SECRET, REFRESH, TWILIO, GW_HEADER, BIND_PW]) expect(JSON.stringify(health)).not.toContain(s);

    expect((await get('/api/system-health/config-secrets', ro)).statusCode).toBe(403);
  });
});

describe('DB-10: the start-up / restore step', () => {
  const plainRows = async () => {
    await setConfig('notification-email', { ...EMAIL_BASE, password: SMTP_PW, clientSecret: '' });
    await setConfig('notification-sms', { enabled: false, provider: 'http-gateway', httpGatewayHeaders: { Authorization: GW_HEADER } });
    await setConfig('ldap', { enabled: false, bindPassword: BIND_PW });
  };
  const scrambleRows = () => prisma.auditTrail.count({ where: { action: 'CONFIG_SECRETS_SCRAMBLED' } });

  it('scrambles every plain password once, with one system audit row naming the fields; a second run writes nothing', async () => {
    await plainRows();
    const before = await scrambleRows();
    const result = await scrambleStoredSecrets('start-up');
    expect(result).toEqual({
      status: 'done',
      scrambled: [
        { configKey: 'ldap', fields: ['bindPassword'] },
        { configKey: 'notification-email', fields: ['password'] },
        { configKey: 'notification-sms', fields: ['httpGatewayHeaders.Authorization'] },
      ],
    });
    expect(openSecretValue('notification-email', 'password', (await raw('notification-email')).password)).toEqual({ value: SMTP_PW, unreadable: false });
    expect(openSecretValue('notification-sms', 'httpGatewayHeaders.Authorization', (await raw('notification-sms')).httpGatewayHeaders.Authorization).value).toBe(GW_HEADER);
    expect(openSecretValue('ldap', 'bindPassword', (await raw('ldap')).bindPassword).value).toBe(BIND_PW);
    expect((await raw('notification-email')).clientSecret).toBe('');

    expect(await scrambleRows()).toBe(before + 1);
    const row = await prisma.auditTrail.findFirst({ where: { action: 'CONFIG_SECRETS_SCRAMBLED' }, orderBy: { chainPosition: 'desc' } });
    expect(row).toMatchObject({ userId: 'system', userRole: 'SYSTEM', targetType: 'system_config', targetId: 'ldap,notification-email,notification-sms' });
    expect(row!.afterValue).toEqual({ trigger: 'start-up', settings: result.status === 'done' ? result.scrambled : [] });
    for (const s of [SMTP_PW, GW_HEADER, BIND_PW, 'enc:v1:']) expect(serializeRow(row)).not.toContain(s);

    expect(await scrambleStoredSecrets('restore')).toEqual({ status: 'done', scrambled: [] });
    expect(await scrambleRows()).toBe(before + 1);
  });

  it('without a key (development) nothing is changed and nothing is recorded', async () => {
    delete process.env.CONFIG_SECRET_KEY;
    await plainRows();
    const before = await scrambleRows();
    const result = await scrambleStoredSecrets('start-up');
    expect(result.status).toBe('no-key');
    expect((await raw('notification-email')).password).toBe(SMTP_PW);
    expect((await raw('ldap')).bindPassword).toBe(BIND_PW);
    expect(await scrambleRows()).toBe(before);

    // ... and the pages store what is typed, as before DB-10.
    expect((await put('/api/notification-settings/email', { ...EMAIL_BASE, password: `${SMTP_PW}-dev` })).statusCode).toBe(200);
    expect((await raw('notification-email')).password).toBe(`${SMTP_PW}-dev`);
  });
});
