/**
 * FE-05 (security audit 2026-12-10): the offline-replay grant is dropped through ONE function on
 * every sign-out and sign-in. These tests hold the function to the keys the sync engine reads,
 * and keep any other file from clearing (and so possibly half-clearing) them by hand.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { clearOfflineReplayGrant, OFFLINE_REPLAY_GRANT_KEYS } from '../offline-replay-grant';

const SRC = join(__dirname, '..', '..');
const ALL_KEYS = [...OFFLINE_REPLAY_GRANT_KEYS.session, ...OFFLINE_REPLAY_GRANT_KEYS.backup];

afterEach(() => { localStorage.clear(); sessionStorage.clear(); });

describe('clearOfflineReplayGrant', () => {
  it('drops both copies of the grant and its expiry, and nothing else', () => {
    for (const k of OFFLINE_REPLAY_GRANT_KEYS.session) sessionStorage.setItem(k, 'v');
    for (const k of OFFLINE_REPLAY_GRANT_KEYS.backup) localStorage.setItem(k, 'v');
    sessionStorage.setItem('access_token', 't');
    localStorage.setItem('digilog.serverUrl', 'https://fms.example');
    clearOfflineReplayGrant();
    for (const k of OFFLINE_REPLAY_GRANT_KEYS.session) expect(sessionStorage.getItem(k)).toBeNull();
    for (const k of OFFLINE_REPLAY_GRANT_KEYS.backup) expect(localStorage.getItem(k)).toBeNull();
    expect(sessionStorage.getItem('access_token')).toBe('t');
    expect(localStorage.getItem('digilog.serverUrl')).toBe('https://fms.example');
  });

  it('names every key the sync engine reads the grant from, and the mint writes', () => {
    const sync = readFileSync(join(SRC, 'lib', 'sync-engine.ts'), 'utf8');
    const auth = readFileSync(join(SRC, 'hooks', 'use-auth.ts'), 'utf8');
    const read = new Set([...sync.matchAll(/getItem\('(offline_replay_[a-z_]+)'\)/g)].map((m) => m[1]));
    const written = new Set([...auth.matchAll(/setItem\('(offline_replay_[a-z_]+)'/g)].map((m) => m[1]));
    expect([...read].sort()).toEqual([...ALL_KEYS].sort());
    expect([...written].sort()).toEqual([...ALL_KEYS].sort());
  });

  it('no file but this one (and the sync engine, which drops an EXPIRED grant) removes a grant key by hand', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) { if (name !== '__tests__' && name !== 'node_modules') walk(p); continue; }
        if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) files.push(p);
      }
    };
    walk(SRC);
    const offenders = files
      .filter((p) => /removeItem\(\s*['"]offline_replay_/.test(readFileSync(p, 'utf8')))
      .map((p) => relative(SRC, p).replace(/\\/g, '/'))
      .filter((p) => p !== 'lib/offline-replay-grant.ts' && p !== 'lib/sync-engine.ts');
    expect(offenders).toEqual([]);
  });
});
