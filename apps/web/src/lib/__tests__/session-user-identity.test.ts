/**
 * FE-06 (security audit 2026-12-10): the owner of a queued offline operation is the signed-in
 * SESSION, read from its token (readSessionUserIdentity), not the cached profile, which a 401
 * clears and which is the previous user's until /me answers after a sign-in.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { readSessionUserIdentity } from '../local-context';
import { testSessionToken } from '@/test-utils/session-token';

const SRC = join(__dirname, '..', '..');
afterEach(() => { localStorage.clear(); sessionStorage.clear(); });

describe('readSessionUserIdentity', () => {
  it('names the token\'s user, with the cached profile\'s name when it is the same user', () => {
    sessionStorage.setItem('access_token', testSessionToken('u-b', 'bala'));
    localStorage.setItem('digilog_cached_user', JSON.stringify({ id: 'u-b', fullName: 'Bala K' }));
    expect(readSessionUserIdentity()).toEqual({ userId: 'u-b', userName: 'Bala K' });
  });

  it('a cached profile of ANOTHER user (app killed without signing out, /me not answered yet) is ignored', () => {
    sessionStorage.setItem('access_token', testSessionToken('u-b', 'bala'));
    localStorage.setItem('digilog_cached_user', JSON.stringify({ id: 'u-a', fullName: 'Asha A' }));
    expect(readSessionUserIdentity()).toEqual({ userId: 'u-b', userName: 'bala' });
  });

  it('no cached profile at all (a 401 cleared it): still the token\'s user', () => {
    sessionStorage.setItem('access_token', testSessionToken('u-b', 'bala'));
    expect(readSessionUserIdentity()).toEqual({ userId: 'u-b', userName: 'bala' });
  });

  it('an EXPIRED token still names its user (an offline shift outlives the 1 h token)', () => {
    sessionStorage.setItem('access_token', testSessionToken('u-b', 'bala', { exp: 1_000_000_000 }));
    expect(readSessionUserIdentity().userId).toBe('u-b');
  });

  it('reads base64url without padding and non-ASCII names', () => {
    sessionStorage.setItem('access_token', testSessionToken('u-ü?>', 'Ünal ~?>'));
    expect(readSessionUserIdentity()).toEqual({ userId: 'u-ü?>', userName: 'Ünal ~?>' });
  });

  it.each([
    ['no token', null],
    ['a token that is not a JWT', 'test-token'],
    ['a payload that is not base64', 'a.@@@.c'],
    ['a payload that is not JSON', `a.${btoa('not json')}.c`],
    ['no subject', `a.${btoa(JSON.stringify({ username: 'x' }))}.c`],
    ['an empty subject', `a.${btoa(JSON.stringify({ sub: '' }))}.c`],
    ['a subject that is not text', `a.${btoa(JSON.stringify({ sub: 42 }))}.c`],
  ])('%s: no identity (and the cached profile is NOT used instead)', (_name, token) => {
    if (token) sessionStorage.setItem('access_token', token);
    localStorage.setItem('digilog_cached_user', JSON.stringify({ id: 'u-a', fullName: 'Asha A' }));
    expect(readSessionUserIdentity()).toEqual({ userId: null, userName: null });
  });

  it('every reader of "who may replay / who queued" uses it: no source file reads the cached identity for that', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) { if (name !== '__tests__' && name !== 'node_modules' && name !== 'test-utils') walk(p); continue; }
        if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) files.push(p);
      }
    };
    walk(SRC);
    const rel = (p: string) => relative(SRC, p).replace(/\\/g, '/');
    const cachedUsers = files.filter((p) => /readCachedUserIdentity\(/.test(readFileSync(p, 'utf8'))).map(rel);
    expect(cachedUsers).toEqual(['lib/local-context.ts']); // only inside readSessionUserIdentity itself
    const queuers = files.filter((p) => /\bqueueOperation\(/.test(readFileSync(p, 'utf8'))).map(rel).sort();
    expect(queuers).toEqual(['hooks/use-offline.ts', 'lib/offline-store.ts']); // the one door, and the definition
    for (const f of ['hooks/use-offline.ts', 'lib/sync-engine.ts']) {
      expect(readFileSync(join(SRC, f), 'utf8'), f).toMatch(/getPendingOperationsForUser\(readSessionUserIdentity\(\)\.userId\)|readSessionUserIdentity\(\);\s*\n\s*const \{ syncable, held \} = await getPendingOperationsForUser\(userId\)/);
    }
  });
});
