import { describe, it, expect, vi } from 'vitest';
import * as jose from 'jose';
import {
  signOfflineReplayToken,
  verifyOfflineReplayToken,
  OfflineReplayTokenError,
} from './offline-replay-token.js';

const USER_A = 'user-a-uuid';
const USER_B = 'user-b-uuid';
const SESSION_A = 'session-a-id';
const SESSION_B = 'session-b-id';

describe('offline-replay-token — audit C1 (2026-05-04)', () => {
  it('issues a token + future expiry', async () => {
    const grant = await signOfflineReplayToken(USER_A, SESSION_A, 1);
    expect(grant.token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(grant.expiresAt.getTime()).toBeGreaterThan(Date.now());
    expect(grant.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 60 * 60 * 1000 + 100);
  });

  it('verifies a fresh token bound to the same user + session', async () => {
    const { token } = await signOfflineReplayToken(USER_A, SESSION_A);
    const claims = await verifyOfflineReplayToken(token, USER_A, SESSION_A);
    expect(claims.sub).toBe(USER_A);
    expect(claims.sid).toBe(SESSION_A);
    expect(claims.typ).toBe('offline-replay');
  });

  it('rejects token used by a different user (USER_MISMATCH)', async () => {
    const { token } = await signOfflineReplayToken(USER_A, SESSION_A);
    try {
      await verifyOfflineReplayToken(token, USER_B, SESSION_A);
      throw new Error('should have thrown');
    } catch (e: any) {
      expect(e).toBeInstanceOf(OfflineReplayTokenError);
      expect(e.code).toBe('OFFLINE_REPLAY_TOKEN_USER_MISMATCH');
    }
  });

  it('rejects token from a different session (SESSION_MISMATCH)', async () => {
    const { token } = await signOfflineReplayToken(USER_A, SESSION_A);
    try {
      await verifyOfflineReplayToken(token, USER_A, SESSION_B);
      throw new Error('should have thrown');
    } catch (e: any) {
      expect(e).toBeInstanceOf(OfflineReplayTokenError);
      expect(e.code).toBe('OFFLINE_REPLAY_TOKEN_SESSION_MISMATCH');
    }
  });

  it('rejects empty / missing token', async () => {
    for (const bad of ['', null as any, undefined as any]) {
      try {
        await verifyOfflineReplayToken(bad, USER_A, SESSION_A);
        throw new Error('should have thrown');
      } catch (e: any) {
        expect(e).toBeInstanceOf(OfflineReplayTokenError);
        expect(e.code).toBe('OFFLINE_REPLAY_TOKEN_MISSING');
      }
    }
  });

  it('rejects an unrelated JWT (signature mismatch — INVALID)', async () => {
    // A JWT signed with a different secret cannot verify under the
    // offline-replay secret. Using a known-bad string here suffices.
    try {
      await verifyOfflineReplayToken('ey.notarealjwt.signature', USER_A, SESSION_A);
      throw new Error('should have thrown');
    } catch (e: any) {
      expect(e).toBeInstanceOf(OfflineReplayTokenError);
      expect(e.code).toBe('OFFLINE_REPLAY_TOKEN_INVALID');
    }
  });
});

// AUTH-10 (security audit 2026-12-10, fixed 2026-12-15): the check accepts only HS256, the method the grant is
// signed with. Before, any HMAC method signed with the same secret passed.
describe('offline-replay-token - AUTH-10, the signing method is pinned', () => {
  it('a grant signed with the right secret but another method (HS512) is refused as invalid', async () => {
    const secret = 'auth10-test-secret-0123456789abcdef-0123456789';
    vi.resetModules();
    const before = process.env.OFFLINE_REPLAY_SECRET;
    process.env.OFFLINE_REPLAY_SECRET = secret;
    try {
      const mod = await import('./offline-replay-token.js');
      const claims = { sub: USER_A, sid: SESSION_A, typ: 'offline-replay' };
      const key = new TextEncoder().encode(secret);
      const hs256 = await new jose.SignJWT(claims).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(key);
      await expect(mod.verifyOfflineReplayToken(hs256, USER_A, SESSION_A)).resolves.toMatchObject({ sub: USER_A });
      const hs512 = await new jose.SignJWT(claims).setProtectedHeader({ alg: 'HS512' }).setIssuedAt().setExpirationTime('1h').sign(key);
      await expect(mod.verifyOfflineReplayToken(hs512, USER_A, SESSION_A)).rejects.toMatchObject({ code: 'OFFLINE_REPLAY_TOKEN_INVALID' });
    } finally {
      if (before === undefined) delete process.env.OFFLINE_REPLAY_SECRET; else process.env.OFFLINE_REPLAY_SECRET = before;
      vi.resetModules();
    }
  });
});
