/**
 * S10 (security audit 2026-12-10; operator 2026-12-14 "Keep switch + warning", DECISIONS #76).
 *
 * The Super Admin may switch off the certificate check of the e-mail and directory servers (and StartTLS on an
 * ldap:// address). The switches stay; GET /api/system-health/tls-checks names every one that is off, for the
 * dashboard banner. SUPER_ADMIN only, names only. The settings are read through the readers the connections use,
 * so a save through the page shows at once.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './test-helper.js';
import ldapRoutes from '../modules/ldap/routes.js';
import { invalidateNotificationConfigCache } from '../modules/notification-delivery/config-loader.js';
import {
  uniq, ensureRole, ensureUser, deleteUsersAndRoles, login, snapshotConfig, restoreConfig, setConfig, type ConfigSnapshot,
} from '../modules/notification-delivery/__tests__/cov-fixtures.js';

const TAG = uniq();
const PW = 'S10TlsChecks@2026x';
const SA = `s10_sa_${TAG}`;
const AD = `s10_ad_${TAG}`;
const ROLE_AD = `S10_AD_${TAG}`.slice(0, 20);
const SMTP_PW = `smtp-pw-${TAG}`;
const BIND_PW = `bind-pw-${TAG}`;
const URL = '/api/system-health/tls-checks';
const EMAIL = { host: '192.0.2.1', port: 25, secure: false, enabled: true, authType: 'basic', username: 's10@s10.test', password: SMTP_PW, fromEmail: 'noreply@s10.test', fromName: 'S10' };
const LDAP = { enabled: false, serverUrl: 'ldaps://dc1.s10.test:636', bindDN: 'CN=svc', bindPassword: BIND_PW, searchBase: 'DC=s10' };

let app: FastifyInstance;
let sa = '';
let ad = '';
const snaps: ConfigSnapshot[] = [];
const get = (token = sa) => app.inject({ method: 'GET', url: URL, headers: { authorization: `Bearer ${token}` } });
const offKeys = async () => {
  const res = await get();
  expect(res.statusCode, res.body).toBe(200);
  const body = res.json() as { warning: boolean; off: { key: string; page: string }[] };
  expect(body.warning).toBe(body.off.length > 0);
  return body.off.map((o) => o.key);
};

beforeAll(async () => {
  for (const k of ['notification-email', 'ldap']) snaps.push(await snapshotConfig(k));
  app = await buildApp([{ plugin: ldapRoutes, prefix: '/api/ldap' }]);
  await ensureRole(ROLE_AD, ['CONFIG_READ', 'CONFIG_UPDATE']);
  await ensureUser({ username: SA, password: PW, role: 'SUPER_ADMIN' });
  await ensureUser({ username: AD, password: PW, role: ROLE_AD });
  sa = await login(app, SA, PW);
  ad = await login(app, AD, PW);
}, 60_000);

afterEach(() => invalidateNotificationConfigCache());

afterAll(async () => {
  for (const s of snaps) await restoreConfig(s);
  invalidateNotificationConfigCache();
  await deleteUsersAndRoles([SA, AD], [ROLE_AD]);
  await app?.close();
});

describe('S10: switched-off server checks are named for the Super Admin', () => {
  it('nothing is named while every check is on, stored or not stored', async () => {
    await setConfig('notification-email', { ...EMAIL });
    await setConfig('ldap', { ...LDAP });
    expect(await offKeys()).toEqual([]);
    await setConfig('notification-email', { ...EMAIL, tlsRejectUnauthorized: true });
    await setConfig('ldap', { ...LDAP, tlsRejectUnauthorized: true, startTls: true });
    invalidateNotificationConfigCache();
    expect(await offKeys()).toEqual([]);
  });

  it('names the e-mail and the directory certificate checks when they are stored off', async () => {
    await setConfig('notification-email', { ...EMAIL, tlsRejectUnauthorized: false });
    await setConfig('ldap', { ...LDAP, tlsRejectUnauthorized: false });
    const res = await get();
    expect(res.json()).toEqual({
      warning: true,
      off: [
        { key: 'email-certificate', label: 'E-mail (SMTP) server: its certificate is not checked', page: 'Notification Settings, E-mail' },
        { key: 'ldap-certificate', label: 'Directory (LDAP) server: its certificate is not checked', page: 'LDAP / Active Directory' },
      ],
    });
    // Names only: no stored value, the two passwords least of all.
    expect(res.body).not.toContain(SMTP_PW);
    expect(res.body).not.toContain(BIND_PW);
    expect(res.body).not.toContain('192.0.2.1');
    expect(res.body).not.toContain('dc1.s10.test');
  });

  it('StartTLS off is named on an ldap:// address only', async () => {
    await setConfig('notification-email', { ...EMAIL });
    await setConfig('ldap', { ...LDAP, serverUrl: 'ldap://dc1.s10.test:389', startTls: false });
    expect(await offKeys()).toEqual(['ldap-starttls']);
    await setConfig('ldap', { ...LDAP, startTls: false });
    expect(await offKeys()).toEqual([]);
  });

  it('a save through the directory page shows at once, and switching it on again clears it', async () => {
    await setConfig('notification-email', { ...EMAIL });
    await setConfig('ldap', { ...LDAP });
    const save = (tls: boolean) => app.inject({
      method: 'PUT', url: '/api/ldap/config',
      headers: { authorization: `Bearer ${sa}`, 'x-reauth-password': PW },
      payload: { ...LDAP, bindPassword: '********', tlsRejectUnauthorized: tls, _currentPassword: PW },
    });
    const off = await save(false);
    expect(off.statusCode, off.body).toBe(200);
    expect(await offKeys()).toEqual(['ldap-certificate']);
    const on = await save(true);
    expect(on.statusCode, on.body).toBe(200);
    expect(await offKeys()).toEqual([]);
  });

  it('a save through the e-mail page shows at once (its own cache clear), and switching it on again clears it', async () => {
    await setConfig('notification-email', { ...EMAIL });
    await setConfig('ldap', { ...LDAP });
    invalidateNotificationConfigCache();
    expect(await offKeys()).toEqual([]); // the reader's cache now holds "on"
    const save = (tls: boolean) => app.inject({
      method: 'PUT', url: '/api/notification-settings/email',
      headers: { authorization: `Bearer ${sa}`, 'x-reauth-password': PW },
      payload: { ...EMAIL, password: '\u2022'.repeat(8), tlsRejectUnauthorized: tls, _currentPassword: PW },
    });
    const off = await save(false);
    expect(off.statusCode, off.body).toBe(200);
    expect(await offKeys()).toEqual(['email-certificate']);
    const on = await save(true);
    expect(on.statusCode, on.body).toBe(200);
    expect(await offKeys()).toEqual([]);
  });

  it('no other role may ask, an Admin with configuration rights included; no sign-in = 401', async () => {
    await setConfig('notification-email', { ...EMAIL, tlsRejectUnauthorized: false });
    const res = await get(ad);
    expect(res.statusCode, res.body).toBe(403);
    expect(res.body).not.toContain('email-certificate');
    expect((await app.inject({ method: 'GET', url: URL })).statusCode).toBe(401);
  });
});
