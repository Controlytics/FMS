import { describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * AUTH-04 (security audit 2026-12-10): the count of wrong passwords inside one
 * session (lib/session-password-guard.ts). The password decision, the database
 * and the audit writer are mocked; the e2e twin is e2e/auth04-session-password-limit.test.ts.
 */
const m = vi.hoisted(() => ({
  findUnique: vi.fn(),
  updateMany: vi.fn(),
  auditLog: vi.fn(),
  invalidate: vi.fn(),
  checkUserPassword: vi.fn(),
}));

vi.mock('../prisma.js', () => ({
  prisma: {
    systemConfig: { findUnique: m.findUnique },
    $transaction: async (fn: (tx: unknown) => unknown) => fn({ session: { updateMany: m.updateMany } }),
  },
}));
vi.mock('../audit.js', () => ({ auditLog: m.auditLog }));
vi.mock('../../plugins/auth.js', () => ({ invalidateSessionAuthCache: m.invalidate }));
vi.mock('../../modules/auth/password-check.js', async (orig) => ({
  ...(await orig<typeof import('../../modules/auth/password-check.js')>()),
  checkUserPassword: m.checkUserPassword,
}));

import {
  checkSessionPassword, endSessionAfterPasswordFailures, sessionPasswordLimit, resetSessionPasswordFailuresForTests,
  SESSION_TERMINATION_REASON,
} from '../session-password-guard.js';

const USER = { id: 'u1', username: 'sa1', role: 'SUPER_ADMIN' } as never;
const SA_PW_PLACEHOLDER = 'the-right-password';
const wrong = () => m.checkUserPassword.mockResolvedValueOnce({ ok: false, reason: 'WRONG_PASSWORD' });
const right = () => m.checkUserPassword.mockResolvedValueOnce({ ok: true, via: 'local' });
const policy = (value: Record<string, unknown> | null) => m.findUnique.mockResolvedValue(value === null ? null : { configValue: value });

beforeEach(() => {
  vi.clearAllMocks();
  resetSessionPasswordFailuresForTests();
  policy({ maxFailedAttempts: 3 });
});

describe('AUTH-04: sessionPasswordLimit', () => {
  it('is the Password Policy "Max failed attempts", 5 when unset or unreadable', async () => {
    expect(await sessionPasswordLimit()).toBe(3);
    policy({ maxFailedAttempts: 7 });
    expect(await sessionPasswordLimit()).toBe(7);
    policy({});
    expect(await sessionPasswordLimit()).toBe(5);
    policy(null);
    expect(await sessionPasswordLimit()).toBe(5);
    policy({ maxFailedAttempts: 'x' });
    expect(await sessionPasswordLimit()).toBe(5);
  });
});

describe('AUTH-04: checkSessionPassword', () => {
  it('the third wrong password in a row ends the session; later ones answer "ended" without a password compare', async () => {
    wrong(); wrong(); wrong();
    expect(await checkSessionPassword(USER, 'x', 's1')).toMatchObject({ kind: 'refused', sessionEnded: false, endsSessionNow: false, failures: 1 });
    expect(await checkSessionPassword(USER, 'x', 's1')).toMatchObject({ kind: 'refused', sessionEnded: false, endsSessionNow: false, failures: 2 });
    expect(await checkSessionPassword(USER, 'x', 's1')).toMatchObject({ kind: 'refused', sessionEnded: true, endsSessionNow: true, failures: 3 });
    expect(await checkSessionPassword(USER, SA_PW_PLACEHOLDER, 's1')).toEqual({ kind: 'ended' });
    expect(m.checkUserPassword).toHaveBeenCalledTimes(3);
  });

  it('counts per session: another session of the same user starts at zero', async () => {
    wrong(); wrong(); wrong();
    await checkSessionPassword(USER, 'x', 's1');
    await checkSessionPassword(USER, 'x', 's1');
    expect(await checkSessionPassword(USER, 'x', 's2')).toMatchObject({ failures: 1, sessionEnded: false });
  });

  it('a correct password clears the count', async () => {
    wrong(); wrong(); right(); wrong();
    await checkSessionPassword(USER, 'x', 's1');
    await checkSessionPassword(USER, 'x', 's1');
    expect(await checkSessionPassword(USER, 'ok', 's1')).toMatchObject({ kind: 'accepted' });
    expect(await checkSessionPassword(USER, 'x', 's1')).toMatchObject({ failures: 1, sessionEnded: false });
  });

  it('only a wrong STORED password counts: directory refusals and errors never end a session', async () => {
    for (const reason of ['DIRECTORY_REFUSED', 'DIRECTORY_ERROR', 'NO_LOCAL_PASSWORD']) {
      m.checkUserPassword.mockResolvedValue({ ok: false, reason, err: new Error('down') });
      for (let i = 0; i < 5; i++) {
        expect(await checkSessionPassword(USER, 'x', `dir-${reason}`)).toMatchObject({ kind: 'refused', sessionEnded: false, endsSessionNow: false, failures: 0 });
      }
    }
  });

  it('parallel wrong passwords: exactly one request ends the session; a correct one finishing after it is refused', async () => {
    let releaseWrong!: () => void;
    let releaseRight!: () => void;
    const wrongGate = new Promise<void>((r) => { releaseWrong = r; });
    const rightGate = new Promise<void>((r) => { releaseRight = r; });
    m.checkUserPassword.mockImplementation(async (_u: unknown, pw: string) => {
      if (pw === 'ok') { await rightGate; return { ok: true, via: 'local' }; }
      await wrongGate;
      return { ok: false, reason: 'WRONG_PASSWORD' };
    });
    // All nine pass the check made BEFORE the compare (the count is 0), then compare at once.
    const correct = checkSessionPassword(USER, 'ok', 'burst');
    const wrongs = Array.from({ length: 8 }, () => checkSessionPassword(USER, 'x', 'burst'));
    await vi.waitFor(() => expect(m.checkUserPassword).toHaveBeenCalledTimes(9));
    releaseWrong();
    const results = await Promise.all(wrongs);
    expect(results.filter((r) => r.kind === 'refused' && r.endsSessionNow)).toHaveLength(1);
    expect(results.filter((r) => r.kind === 'refused' && !r.sessionEnded)).toHaveLength(2);
    // The right password, decided after the limit was reached, does not get through.
    releaseRight();
    expect(await correct).toEqual({ kind: 'accepted-but-ended' });
  });
});

describe('AUTH-04: endSessionAfterPasswordFailures', () => {
  const ctx = { sessionId: 's1', user: { id: 'u1', username: 'sa1', role: 'SUPER_ADMIN' }, failures: 3, attemptedFor: 'UPDATE_ROLE_CONFIG', ipAddress: '10.0.0.5', userAgent: 'ua' };

  it('closes an OPEN session only, writes its record in the same transaction, evicts the auth cache', async () => {
    m.updateMany.mockResolvedValueOnce({ count: 1 });
    expect(await endSessionAfterPasswordFailures(ctx)).toBe(true);
    expect(m.updateMany).toHaveBeenCalledWith({ where: { id: 's1', isActive: true }, data: { isActive: false, terminationReason: SESSION_TERMINATION_REASON } });
    expect(SESSION_TERMINATION_REASON.length).toBeLessThanOrEqual(50);
    expect(m.auditLog).toHaveBeenCalledTimes(1);
    const [row, tx] = m.auditLog.mock.calls[0];
    expect(tx).toBeTruthy();
    expect(row).toMatchObject({
      userId: 'sa1', userRole: 'SUPER_ADMIN', action: 'SESSION_ENDED_PASSWORD_FAILURES', targetType: 'session', targetId: 's1',
      afterValue: { username: 'sa1', wrongPasswords: 3, attemptedFor: 'UPDATE_ROLE_CONFIG' }, ipAddress: '10.0.0.5', sessionId: 's1',
    });
    expect(JSON.stringify(row)).not.toMatch(/password"?\s*:\s*"/i);
    expect(m.invalidate).toHaveBeenCalledWith('s1');
  });

  it('a session already closed is left alone and gets no second record', async () => {
    m.updateMany.mockResolvedValueOnce({ count: 0 });
    expect(await endSessionAfterPasswordFailures(ctx)).toBe(false);
    expect(m.auditLog).not.toHaveBeenCalled();
    expect(m.invalidate).toHaveBeenCalledWith('s1');
  });
});

