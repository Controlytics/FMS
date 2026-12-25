/**
 * The large-backup upload (DECISIONS #91): pieces with their sha256, a piece the server refuses is sent again, an
 * interrupted upload of the same file continues where it stopped, and the waiting for a restore treats a stopped
 * application as "not back yet", never as an error.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { uploadLargeBackup, waitForRestoreOutcome, startLargeRestore } from '../large-backup';

const CHUNK = 4;
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

type Call = { method: string; url: string; headers: Record<string, string>; body?: unknown };
let calls: Call[];

function serve(handler: (c: Call) => { status: number; body?: unknown } | Promise<{ status: number; body?: unknown }>) {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const c: Call = { method: init.method ?? 'GET', url: String(input), headers: (init.headers ?? {}) as Record<string, string>, body: init.body };
    calls.push(c);
    const r = await handler(c);
    if (r.status === 0) throw new TypeError('Failed to fetch');
    return new Response(r.status === 204 ? null : JSON.stringify(r.body ?? {}), { status: r.status, headers: { 'content-type': 'application/json' } });
  });
}

const fileOf = (text: string) => new File([text], 'big.dump', { lastModified: 1 });
const base = (id: string, size: number, missing: number[], state = 'uploading') => ({
  id, fileName: 'big.dump', size, chunkSize: CHUNK, chunkCount: Math.ceil(size / CHUNK), receivedCount: 0,
  missing, state, check: null, error: null, checkedAt: null, checkStep: null,
});

beforeEach(() => { calls = []; localStorage.clear(); sessionStorage.setItem('access_token', 'tok'); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('uploadLargeBackup', () => {
  it('sends every piece with its sha256, completes, polls the check, and reports progress', async () => {
    const text = 'abcdefghij';                       // 3 pieces of 4, 4, 2
    const sent: Array<[number, number, string]> = [];
    let polls = 0;
    serve((c) => {
      if (c.method === 'POST' && c.url.endsWith('/api/backup/large-uploads')) return { status: 201, body: base('u1', 10, [0, 1, 2]) };
      if (c.method === 'PUT') return { status: 200, body: {} };
      if (c.url.endsWith('/complete')) return { status: 200, body: base('u1', 10, [], 'checking') };
      polls++;
      return { status: 200, body: { ...base('u1', 10, [], polls < 2 ? 'checking' : 'checked'), check: { problems: [] } } };
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const v = await uploadLargeBackup(fileOf(text), (s, t, p) => sent.push([s, t, p]));
    expect(v.state).toBe('checked');
    const puts = calls.filter((c) => c.method === 'PUT');
    expect(puts.map((c) => c.url.replace(/.*chunks\//, ''))).toEqual(['0', '1', '2']);
    const bodies = puts.map((c) => new Uint8Array(c.body as ArrayBuffer));
    expect(bodies.map((b) => new TextDecoder().decode(b))).toEqual(['abcd', 'efgh', 'ij']);
    expect(puts.map((c) => c.headers['x-chunk-sha256'])).toEqual(bodies.map(sha));
    expect(puts.every((c) => c.headers.Authorization === 'Bearer tok')).toBe(true);
    expect(sent[0]).toEqual([0, 10, 'uploading']);
    expect(sent.some(([s, , p]) => s === 10 && p === 'checking')).toBe(true);
   }, 30_000); // waits out one real 3 s poll

  it('a damaged piece and a lost connection are sent again', async () => {
    let n = 0;
    serve((c) => {
      if (c.method === 'POST' && c.url.endsWith('/large-uploads')) return { status: 201, body: base('u2', 4, [0]) };
      if (c.method === 'PUT') {
        n++;
        if (n === 1) return { status: 400, body: { error: 'CHUNK_CHECKSUM_MISMATCH', message: 'damaged' } };
        if (n === 2) return { status: 0 };
        return { status: 200, body: {} };
      }
      if (c.url.endsWith('/complete')) return { status: 200, body: { ...base('u2', 4, [], 'checked'), check: { problems: [] } } };
      return { status: 404 };
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await uploadLargeBackup(fileOf('abcd'), () => undefined);
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(3);
  }, 30_000); // waits out the real 1 s + 2 s before the two retries

  it('a refusal that is not retryable stops the upload with the server\'s message', async () => {
    serve((c) => {
      if (c.method === 'POST') return { status: 507, body: { error: 'INSUFFICIENT_STORAGE', message: 'Not enough free space for this file on the server: 1.0 GB free, 5.0 GB needed.' } };
      return { status: 404 };
    });
    await expect(uploadLargeBackup(fileOf('abcdefgh'), () => undefined)).rejects.toThrow('Not enough free space');
  });

  it('the same file again continues the remembered upload: only the missing pieces are sent', async () => {
    const f = fileOf('abcdefghij');
    serve((c) => {
      if (c.method === 'POST' && c.url.endsWith('/large-uploads')) return { status: 201, body: base('u3', 10, [0, 1, 2]) };
      if (c.method === 'PUT' && c.url.endsWith('/chunks/1')) return { status: 0 };   // the link drops at piece 1
      if (c.method === 'PUT') return { status: 200, body: {} };
      return { status: 404 };
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await expect(uploadLargeBackup(f, () => undefined)).rejects.toThrow();
    calls = [];
    serve((c) => {
      if (c.method === 'GET' && c.url.endsWith('/large-uploads/u3')) return { status: 200, body: base('u3', 10, [1, 2]) };
      if (c.method === 'PUT') return { status: 200, body: {} };
      if (c.url.endsWith('/complete')) return { status: 200, body: { ...base('u3', 10, [], 'checked'), check: { problems: [] } } };
      return { status: 404 };
    });
    await uploadLargeBackup(f, () => undefined);
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/large-uploads'))).toBe(false);
    expect(calls.filter((c) => c.method === 'PUT').map((c) => c.url.replace(/.*chunks\//, ''))).toEqual(['1', '2']);
   }, 30_000); // waits out the real back-off of 4 retries (1+2+3+4 s)
});

describe('the restore', () => {
  it('sends the reason, the "Restore anyway" choice and the password header', async () => {
    serve(() => ({ status: 202, body: { restoreId: 'r1', message: 'starts' } }));
    await startLargeRestore('u9', 'Move the plant data', true, 'Secret@123');
    expect(calls[0]).toMatchObject({ method: 'POST' });
    expect(calls[0].url).toMatch(/\/api\/backup\/large-uploads\/u9\/restore$/);
    expect(calls[0].headers['x-reauth-password']).toBe('Secret@123');
    expect(JSON.parse(calls[0].body as string)).toEqual({ reason: 'Move the plant data', force: true });
  });

  it('waiting: a stopped application is "server-down", then the outcome', async () => {
    const answers = [{ status: 200, body: { state: 'queued' } }, { status: 0 }, { status: 0 }, { status: 200, body: { state: 'succeeded' } }];
    serve(() => answers.shift()!);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const seen: string[] = [];
    const final = await waitForRestoreOutcome('r1', (s) => seen.push(s));
    expect(final).toBe('succeeded');
    expect(seen).toEqual(['queued', 'server-down', 'server-down', 'succeeded']);
    // No session: the outcome is asked without a token.
    expect(calls.every((c) => !c.headers.Authorization)).toBe(true);
  }, 60_000);
});
