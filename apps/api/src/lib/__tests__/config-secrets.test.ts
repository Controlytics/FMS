/**
 * DB-10 (security audit 2026-12-10; operator 2026-12-12): the rules of lib/config-secrets.ts, without a
 * database. The e2e file (e2e/db10-config-secrets.test.ts) drives every write path through the real routes.
 */
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CONFIG_SECRET_FIELDS, SEALED_PREFIX, configSecretKeyProblem, sealSecretValue, openSecretValue, sealConfigSecrets,
  openConfigSecrets, maskConfigSecrets, plainSecretPaths, isSealed, configSecretsKeyed,
} from '../config-secrets.js';

const REPO = join(__dirname, '..', '..', '..', '..', '..');
const KEY = randomBytes(48).toString('hex');
const OTHER_KEY = randomBytes(48).toString('hex');
const saved = process.env.CONFIG_SECRET_KEY;
const MASK = '•'.repeat(8);

beforeEach(() => { process.env.CONFIG_SECRET_KEY = KEY; });
afterAll(() => {
  if (saved === undefined) delete process.env.CONFIG_SECRET_KEY;
  else process.env.CONFIG_SECRET_KEY = saved;
});

describe('configSecretKeyProblem', () => {
  it('a usable key: no problem', () => {
    expect(configSecretKeyProblem({ CONFIG_SECRET_KEY: KEY })).toBeNull();
    expect(configSecretKeyProblem({ CONFIG_SECRET_KEY: ` ${KEY} ` })).toBeNull();
  });
  it.each([
    [{}, /CONFIG_SECRET_KEY is not set/],
    [{ CONFIG_SECRET_KEY: '  ' }, /CONFIG_SECRET_KEY is not set/],
    [{ CONFIG_SECRET_KEY: 'a'.repeat(31) }, /shorter than 32/],
  ])('%o is refused', (env, message) => {
    expect(configSecretKeyProblem(env as NodeJS.ProcessEnv)).toMatch(message);
  });
  it('a secret published in the repository is refused', () => {
    const line = readFileSync(join(REPO, 'apps', 'api', '.env.example'), 'utf8').split(/\r?\n/).find((l) => /^JWT_SECRET=/.test(l))!;
    expect(configSecretKeyProblem({ CONFIG_SECRET_KEY: line.slice('JWT_SECRET='.length).trim() })).toMatch(/example value published/);
  });
});

describe('seal / open', () => {
  it('a sealed value carries no plain text, opens to the original, and a fresh iv makes every seal different', () => {
    const a = sealSecretValue('notification-email', 'password', 'Smtp-Pass-1!') as string;
    const b = sealSecretValue('notification-email', 'password', 'Smtp-Pass-1!') as string;
    expect(a.startsWith(SEALED_PREFIX)).toBe(true);
    expect(a).not.toContain('Smtp-Pass-1!');
    expect(a).not.toBe(b);
    expect(openSecretValue('notification-email', 'password', a)).toEqual({ value: 'Smtp-Pass-1!', unreadable: false });
    expect(openSecretValue('notification-email', 'password', b)).toEqual({ value: 'Smtp-Pass-1!', unreadable: false });
  });

  it('the format: iv(12) | tag(16) | AES-256-GCM ciphertext, key = HKDF-SHA256 of CONFIG_SECRET_KEY, row.field as additional data', () => {
    const sealed = sealSecretValue('ldap', 'bindPassword', 'Bind!') as string;
    const buf = Buffer.from(sealed.slice(SEALED_PREFIX.length), 'base64url');
    const key = Buffer.from(hkdfSync('sha256', Buffer.from(KEY), Buffer.from('digilog-config-secrets'), Buffer.from('aes-256-gcm v1'), 32));
    const d = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
    d.setAAD(Buffer.from('ldap.bindPassword'));
    d.setAuthTag(buf.subarray(12, 28));
    expect(Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8')).toBe('Bind!');
    // The raw key bytes are not the AES key.
    const raw = Buffer.from(KEY, 'hex').subarray(0, 32);
    const r = createDecipheriv('aes-256-gcm', raw, buf.subarray(0, 12));
    r.setAAD(Buffer.from('ldap.bindPassword'));
    r.setAuthTag(buf.subarray(12, 28));
    r.update(buf.subarray(28));
    expect(() => r.final()).toThrow();
  });

  it('sealing is idempotent: a sealed value is kept byte for byte (a masked field sent back is never sealed twice)', () => {
    const once = sealSecretValue('notification-sms', 'twilioAuthToken', 'TW-1') as string;
    expect(sealSecretValue('notification-sms', 'twilioAuthToken', once)).toBe(once);
  });

  it('empty and non-string values are left alone', () => {
    for (const v of ['', null, undefined, 42, true]) expect(sealSecretValue('ldap', 'bindPassword', v)).toBe(v);
  });

  it('moved into another field (or another row) it does not open: the row and field are bound in', () => {
    const ldap = sealSecretValue('ldap', 'bindPassword', 'Directory-Pw') as string;
    expect(openSecretValue('notification-email', 'password', ldap)).toEqual({ value: '', unreadable: true });
    expect(openSecretValue('ldap', 'bindPassword', ldap).value).toBe('Directory-Pw');
    const header = sealSecretValue('notification-sms', 'httpGatewayHeaders.Authorization', 'Bearer K') as string;
    expect(openSecretValue('notification-sms', 'httpGatewayHeaders.X-Api-Key', header).unreadable).toBe(true);
  });

  it('another server\'s key, a damaged value, or no key at all: unreadable, counted as empty', () => {
    const sealed = sealSecretValue('notification-email', 'clientSecret', 'CS') as string;
    process.env.CONFIG_SECRET_KEY = OTHER_KEY;
    expect(openSecretValue('notification-email', 'clientSecret', sealed)).toEqual({ value: '', unreadable: true });
    process.env.CONFIG_SECRET_KEY = KEY;
    const damaged = sealed.slice(0, -4) + (sealed.endsWith('AAAA') ? 'BBBB' : 'AAAA');
    expect(openSecretValue('notification-email', 'clientSecret', damaged).unreadable).toBe(true);
    expect(openSecretValue('notification-email', 'clientSecret', `${SEALED_PREFIX}AAAA`).unreadable).toBe(true);
    delete process.env.CONFIG_SECRET_KEY;
    expect(openSecretValue('notification-email', 'clientSecret', sealed)).toEqual({ value: '', unreadable: true });
  });

  it('without a key (development) nothing is sealed and plain values read as they are', () => {
    delete process.env.CONFIG_SECRET_KEY;
    expect(configSecretsKeyed()).toBe(false);
    expect(sealSecretValue('ldap', 'bindPassword', 'Plain')).toBe('Plain');
    expect(openSecretValue('ldap', 'bindPassword', 'Plain')).toEqual({ value: 'Plain', unreadable: false });
  });

  it('a plain value (an older row) opens as itself with a key too', () => {
    expect(openSecretValue('ldap', 'bindPassword', 'Older-Plain')).toEqual({ value: 'Older-Plain', unreadable: false });
  });
});

describe('whole settings objects', () => {
  const sms = {
    provider: 'http-gateway', twilioAccountSid: 'AC-public', twilioAuthToken: 'TW-SECRET', vonageApiSecret: '',
    httpGatewayHeaders: { Authorization: 'Bearer GW-SECRET', 'X-Empty': '' }, httpGatewayUrl: 'https://gw.example/send',
  };

  it('every secret field and every gateway header value is sealed; nothing else changes; the input is untouched', () => {
    const before = JSON.stringify(sms);
    const sealed = sealConfigSecrets('notification-sms', sms);
    expect(JSON.stringify(sms)).toBe(before);
    expect(isSealed(sealed.twilioAuthToken)).toBe(true);
    expect(sealed.vonageApiSecret).toBe('');
    expect(isSealed(sealed.httpGatewayHeaders.Authorization)).toBe(true);
    expect(sealed.httpGatewayHeaders['X-Empty']).toBe('');
    expect(sealed.twilioAccountSid).toBe('AC-public');
    expect(sealed.httpGatewayUrl).toBe('https://gw.example/send');
    expect(JSON.stringify(sealed)).not.toMatch(/TW-SECRET|GW-SECRET/);
    expect(openConfigSecrets('notification-sms', sealed)).toEqual({ value: sms, unreadable: [] });
  });

  it('open names the fields that did not open, and gives them as empty', () => {
    const sealed = sealConfigSecrets('notification-sms', sms);
    process.env.CONFIG_SECRET_KEY = OTHER_KEY;
    const r = openConfigSecrets('notification-sms', sealed);
    expect(r.unreadable).toEqual(['twilioAuthToken', 'httpGatewayHeaders.Authorization']);
    expect(r.value.twilioAuthToken).toBe('');
    expect(r.value.httpGatewayHeaders.Authorization).toBe('');
  });

  it('mask: a set secret shows the mask, an unreadable one shows empty (to be typed again), an empty one stays empty', () => {
    const sealed = sealConfigSecrets('notification-email', { host: 'smtp', password: 'P', clientSecret: '', refreshToken: 'RT' });
    expect(maskConfigSecrets('notification-email', sealed, MASK)).toEqual({ host: 'smtp', password: MASK, clientSecret: '', refreshToken: MASK });
    // a plain (older) value is set too
    expect(maskConfigSecrets('ldap', { bindPassword: 'plain' }, MASK)).toEqual({ bindPassword: MASK });
    process.env.CONFIG_SECRET_KEY = OTHER_KEY;
    expect(maskConfigSecrets('notification-email', sealed, MASK)).toEqual({ host: 'smtp', password: '', clientSecret: '', refreshToken: '' });
  });

  it('plainSecretPaths names what the start-up step scrambles', () => {
    expect(plainSecretPaths('notification-sms', sms)).toEqual(['twilioAuthToken', 'httpGatewayHeaders.Authorization']);
    expect(plainSecretPaths('notification-sms', sealConfigSecrets('notification-sms', sms))).toEqual([]);
    expect(plainSecretPaths('ldap', null)).toEqual([]);
  });

  it('the secret list covers every field the settings pages mask and the log files hide', () => {
    const names = (k: keyof typeof CONFIG_SECRET_FIELDS) => [...CONFIG_SECRET_FIELDS[k].fields, ...CONFIG_SECRET_FIELDS[k].maps].map((f) => f.name);
    expect(names('notification-email')).toEqual(['password', 'clientSecret', 'refreshToken', 'accessToken']);
    expect(names('notification-sms')).toEqual(['twilioAuthToken', 'vonageApiSecret', 'httpGatewayHeaders']);
    expect(names('ldap')).toEqual(['bindPassword']);
  });
});
