/**
 * password-check.ts — the ONE "is this a company-directory account?" rule and the
 * ONE "is this the user's password?" decision shared by login, every
 * re-authentication, /verify, offline-grant and change-password (2026-12-02).
 * The directory and bcrypt are mocked at their module boundaries; the routes are
 * exercised for real in auth-routes.coverage.test.ts and directory-accounts.e2e.test.ts.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { mockLdap, mockVerify, mockLog } = vi.hoisted(() => ({
  mockLdap: { getConfig: vi.fn(), authenticateUser: vi.fn() },
  mockVerify: vi.fn(),
  mockLog: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../ldap/ldap.service.js', () => ({ ldapService: mockLdap }));
vi.mock('../../../lib/password.js', () => ({ verifyPassword: mockVerify }));
vi.mock('../../../lib/logger.js', () => ({ getLogger: () => mockLog }));

import {
  checkUserPassword, countsTowardLock, isDirectoryManaged, isDirectoryManagedNow, assertNotDirectoryManaged,
  DUMMY_HASH, LDAP_SENTINEL_HASH, DIRECTORY_MANAGED_CODE, DIRECTORY_MANAGED_MESSAGE,
} from '../password-check.js';

const ON = { enabled: true, syncAttributes: true };
const OFF = { enabled: false };
const RESULT = { success: true, userDn: 'cn=jdoe', attributes: { fullName: 'J', email: '', department: '' }, groups: [] };
const local = { username: 'op1', role: 'OPERATOR', passwordHash: '$2b$12$real', authSource: 'local' };
const ldap = { username: 'jdoe', role: 'OPERATOR', passwordHash: LDAP_SENTINEL_HASH, authSource: 'ldap' };

beforeEach(() => {
  vi.clearAllMocks();
  mockLdap.getConfig.mockResolvedValue(ON);
});

describe('isDirectoryManaged — the one rule', () => {
  it('an LDAP account, not SUPER_ADMIN, with LDAP on — and nothing else', () => {
    expect(isDirectoryManaged(ldap, ON)).toBe(true);
    expect(isDirectoryManaged(ldap, OFF)).toBe(false); // LDAP off: treated as a local account
    expect(isDirectoryManaged({ ...ldap, role: 'SUPER_ADMIN' }, ON)).toBe(false);
    expect(isDirectoryManaged(local, ON)).toBe(false);
    expect(isDirectoryManaged({ role: 'OPERATOR' }, ON)).toBe(false);
  });

  it('against the live config — read only for an account that could be one', async () => {
    expect(await isDirectoryManagedNow(ldap)).toBe(true);
    mockLdap.getConfig.mockResolvedValueOnce(OFF);
    expect(await isDirectoryManagedNow(ldap)).toBe(false);
    mockLdap.getConfig.mockClear();
    expect(await isDirectoryManagedNow(local)).toBe(false);
    expect(await isDirectoryManagedNow({ ...ldap, role: 'SUPER_ADMIN' })).toBe(false);
    expect(mockLdap.getConfig).not.toHaveBeenCalled();
  });

  it('assertNotDirectoryManaged refuses with 409 PASSWORD_MANAGED_BY_DIRECTORY; a local account passes', async () => {
    await expect(assertNotDirectoryManaged(ldap)).rejects.toMatchObject({ statusCode: 409, code: DIRECTORY_MANAGED_CODE, message: DIRECTORY_MANAGED_MESSAGE });
    expect(DIRECTORY_MANAGED_MESSAGE).toMatch(/^This password is managed by the company directory/);
    await expect(assertNotDirectoryManaged(local)).resolves.toBeUndefined();
    mockLdap.getConfig.mockResolvedValueOnce(OFF);
    await expect(assertNotDirectoryManaged(ldap)).resolves.toBeUndefined();
  });
});

describe('checkUserPassword', () => {
  it('a local account: the hash decides; the directory is never asked', async () => {
    mockVerify.mockResolvedValueOnce(true);
    expect(await checkUserPassword(local, 'pw')).toEqual({ ok: true, via: 'local' });
    mockVerify.mockResolvedValueOnce(false);
    expect(await checkUserPassword(local, 'bad')).toEqual({ ok: false, reason: 'WRONG_PASSWORD' });
    expect(mockVerify).toHaveBeenCalledWith('pw', '$2b$12$real');
    expect(mockLdap.getConfig).not.toHaveBeenCalled();
    expect(mockLdap.authenticateUser).not.toHaveBeenCalled();
  });

  it('a directory account: the bind decides, by the stored username; the local hash is never compared', async () => {
    mockLdap.authenticateUser.mockResolvedValueOnce(RESULT);
    expect(await checkUserPassword(ldap, 'dirpw')).toEqual({ ok: true, via: 'directory', ldapResult: RESULT, ldapConfig: ON });
    expect(mockLdap.authenticateUser).toHaveBeenCalledWith('jdoe', 'dirpw');

    mockLdap.authenticateUser.mockResolvedValueOnce(null);
    expect(await checkUserPassword(ldap, 'bad')).toEqual({ ok: false, reason: 'DIRECTORY_REFUSED' });
    expect(mockVerify).not.toHaveBeenCalled();
  });

  it('a directory that throws (config read or bind) is DIRECTORY_ERROR, logged, never a password verdict', async () => {
    const boom = new Error('ECONNRESET');
    mockLdap.authenticateUser.mockRejectedValueOnce(boom);
    expect(await checkUserPassword(ldap, 'dirpw')).toEqual({ ok: false, reason: 'DIRECTORY_ERROR', err: boom });
    mockLdap.getConfig.mockRejectedValueOnce(boom);
    expect(await checkUserPassword(ldap, 'dirpw')).toMatchObject({ ok: false, reason: 'DIRECTORY_ERROR' });
    expect(mockLog.error).toHaveBeenCalledTimes(2);
    expect(mockVerify).not.toHaveBeenCalled();
  });

  it('the sentinel is never a free pass: LDAP off, or a SUPER_ADMIN, is refused after a dummy compare', async () => {
    mockLdap.getConfig.mockResolvedValue(OFF);
    mockVerify.mockResolvedValue(true); // even if a comparison would "pass"
    expect(await checkUserPassword(ldap, 'anything')).toEqual({ ok: false, reason: 'NO_LOCAL_PASSWORD' });
    expect(mockLdap.authenticateUser).not.toHaveBeenCalled();
    expect(mockVerify).toHaveBeenCalledWith('anything', DUMMY_HASH);
    expect(mockVerify).not.toHaveBeenCalledWith('anything', LDAP_SENTINEL_HASH);

    mockLdap.getConfig.mockResolvedValue(ON);
    expect(await checkUserPassword({ ...ldap, role: 'SUPER_ADMIN' }, 'anything')).toEqual({ ok: false, reason: 'NO_LOCAL_PASSWORD' });
    expect(mockLdap.getConfig).toHaveBeenCalledTimes(1); // the SUPER_ADMIN never reaches the directory
  });

  it('an ldap-marked account with a real stored hash and LDAP off falls back to that hash (login does the same)', async () => {
    mockLdap.getConfig.mockResolvedValue(OFF);
    mockVerify.mockResolvedValueOnce(true);
    expect(await checkUserPassword({ ...ldap, passwordHash: '$2b$12$temp' }, 'temp')).toEqual({ ok: true, via: 'local' });
    expect(mockVerify).toHaveBeenCalledWith('temp', '$2b$12$temp');
  });
});

describe('countsTowardLock (operator decision A, final)', () => {
  it('only a wrong STORED password counts; a directory failure never does', () => {
    expect(countsTowardLock({ ok: false, reason: 'WRONG_PASSWORD' })).toBe(true);
    expect(countsTowardLock({ ok: false, reason: 'DIRECTORY_REFUSED' })).toBe(false);
    expect(countsTowardLock({ ok: false, reason: 'DIRECTORY_ERROR', err: new Error('x') })).toBe(false);
    expect(countsTowardLock({ ok: false, reason: 'NO_LOCAL_PASSWORD' })).toBe(false);
  });
});
