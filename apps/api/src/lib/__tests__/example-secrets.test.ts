/**
 * INF-12 (security audit 2026-12-10): a server built by hand from `apps/api/.env.example` (or the setup guide)
 * booted in production with secrets anyone can read in the repository, and the Deployment Check passed them.
 * The values are read from the files at test time and never printed.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isPublishedExampleSecret } from '../example-secrets.js';

const repo = resolve(__dirname, '../../../../..');
const PUBLISHING_FILES = ['apps/api/.env.example', '.env.example', 'LOCAL_SETUP_WINDOWS.md', 'BACKEND_GUIDE.md', 'DEPLOY-WINDOWS.md', 'README.md'];

/** Every `*SECRET` / `*KEY` example (not `AUDIT_CHAIN_KEYED_FROM`, a row number) (commented or not) long enough to pass the 32-character checks. */
function publishedExamples(): Array<{ file: string; key: string; value: string }> {
  const out: Array<{ file: string; key: string; value: string }> = [];
  for (const file of PUBLISHING_FILES) {
    let text = '';
    try { text = readFileSync(resolve(repo, file), 'utf8'); } catch { continue; }
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*#?\s*([A-Z_]*(?:SECRET|KEY))=(\S.*)$/);
      if (!m) continue;
      const value = file.endsWith('.md') ? m[2].trim().split(/\s/)[0] : m[2].trim();
      if (value.length >= 32) out.push({ file, key: m[1], value });
    }
  }
  return out;
}

const envExample = (key: string) => {
  const hit = publishedExamples().find((e) => e.file === 'apps/api/.env.example' && e.key === key);
  if (!hit) throw new Error(`${key} has no example in apps/api/.env.example`);
  return hit.value;
};

describe('INF-12: published example secrets', () => {
  it('finds the examples it is meant to guard (the scan works)', () => {
    const keys = publishedExamples().map((e) => `${e.file}:${e.key}`);
    expect(keys).toEqual(expect.arrayContaining([
      'apps/api/.env.example:JWT_SECRET', 'apps/api/.env.example:VERIFICATION_TOKEN_SECRET', 'apps/api/.env.example:OFFLINE_REPLAY_SECRET',
    ]));
  });

  it('every published example of 32+ characters is recognised (add its fingerprint to example-secrets.ts)', () => {
    const missed = publishedExamples().filter((e) => !isPublishedExampleSecret(e.value)).map((e) => `${e.file}:${e.key}`);
    expect(missed).toEqual([]);
  });

  it('a random secret is not', () => {
    expect(isPublishedExampleSecret('k3J9mQ2xV7pL0sT4wZ8nB6cF1hR5yD3aE9uG2iO7')).toBe(false);
    expect(isPublishedExampleSecret('')).toBe(false);
    expect(isPublishedExampleSecret(undefined)).toBe(false);
  });
});

describe('INF-12: production start-up refuses them', () => {
  const saved = { ...process.env };
  afterEach(() => {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    vi.resetModules();
  });
  const strong = 'q8Wz3Lr6Tn1Vb5Hx9Kc2Pm7Yd4Jf0Sg8Ra6Ue3Io1';

  it.each(['JWT_SECRET', 'VERIFICATION_TOKEN_SECRET'])('jwt.ts: %s set to the .env.example value stops a production boot', async (key) => {
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = strong;
    process.env.VERIFICATION_TOKEN_SECRET = strong + 'v';
    process.env[key] = envExample(key);
    vi.resetModules();
    await expect(import('../jwt.js')).rejects.toThrow(`FATAL: ${key} is an example value published in the FMS repository`);
  });

  it('jwt.ts: the same values only warn in development, and real secrets load in production', async () => {
    process.env.NODE_ENV = 'development';
    process.env.JWT_SECRET = envExample('JWT_SECRET');
    vi.resetModules();
    await expect(import('../jwt.js')).resolves.toBeTruthy();
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = strong;
    process.env.VERIFICATION_TOKEN_SECRET = strong + 'v';
    vi.resetModules();
    await expect(import('../jwt.js')).resolves.toBeTruthy();
  });

  it('offline-replay-token.ts: the .env.example OFFLINE_REPLAY_SECRET stops a production boot', async () => {
    process.env.NODE_ENV = 'production';
    process.env.OFFLINE_REPLAY_SECRET = envExample('OFFLINE_REPLAY_SECRET');
    vi.resetModules();
    await expect(import('../offline-replay-token.js')).rejects.toThrow('FATAL: OFFLINE_REPLAY_SECRET is an example value published in the FMS repository');
  });
});
