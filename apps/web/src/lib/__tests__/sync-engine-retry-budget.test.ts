import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { installFakeIdb, type FakeIdb } from './support/fake-idb';

/**
 * The retry budget of a queued offline item (2026-12-02, root-cause fix).
 *
 * The sync engine's 5xx / 429 / lost-link branch and its REAUTH branch both
 * said "retry budget intact" but wrote `updateOperationStatus(id, 'pending',
 * errMsg)` — and the store spends a retry on every 'pending' WITH an error. So
 * each 503 or refused replay grant burned one of the five retries, and after
 * four of them the next REAL 4xx went straight to 'failed' (`retryCount >=
 * MAX_RETRIES - 1`): the operator's work was dropped after one genuine refusal.
 * The tombstone drain had the same burn (every failure counted, 5xx included).
 * Now those writes pass `{ countAsRetry: false }`: the error text stays for the
 * badge, no retry is spent.
 *
 * Unlike the sibling engine suites, the REAL offline-store runs here (on the
 * in-memory IndexedDB), so the store's own bookkeeping is what is asserted —
 * no copy of the retry rule. Only the api-client's transport and connectivity
 * are replaced; errors are built by the real `apiErrorFromResponse`.
 */

const h = vi.hoisted(() => ({
  api: { get: vi.fn(), post: vi.fn(), delete: vi.fn(), refreshToken: vi.fn(async () => true) },
}));
vi.mock('../api-client', async (importActual) => ({
  ...(await importActual<typeof import('../api-client')>()),
  apiClient: h.api,
}));
vi.mock('../connectivity', () => ({ onConnectivityChange: () => () => {}, isOnline: () => true }));

import { apiErrorFromResponse } from '../api-client';

type Engine = typeof import('../sync-engine');
type Store = typeof import('../offline-store');
let engine: Engine;
let store: Store;
let idb: FakeIdb;

const BUSY = () => apiErrorFromResponse(503, { error: 'SERVICE_BUSY', message: 'The server is busy. Please try again in a moment.' });
const REAUTH = () => apiErrorFromResponse(401, { error: 'REAUTH_REQUIRED', message: 'Re-authentication required' });
const REFUSED = () => apiErrorFromResponse(400, { error: 'VALIDATION_ERROR', message: 'Validation failed' });
const LINK_DOWN = () => new TypeError('Failed to fetch');

async function queueAdvance() {
  return store.queueOperation({ type: 'advance', filterId: 'f-1', filterName: 'F-001', payload: { targetState: 'WASH_OUT' }, tapeVersion: 7, userId: null, userName: null } as any);
}
const theOp = async () => (await store.getAllOperations())[0];
const drain = async (times: number) => { for (let i = 0; i < times; i++) await engine.syncPendingOperations(); };

beforeEach(async () => {
  idb = installFakeIdb();
  sessionStorage.clear();
  localStorage.clear();
  sessionStorage.setItem('access_token', 'jwt');
  sessionStorage.setItem('offline_replay_token', 'grant-jwt');
  sessionStorage.setItem('offline_replay_expires', new Date(Date.now() + 3_600_000).toISOString());
  vi.clearAllMocks();
  h.api.refreshToken.mockResolvedValue(true);
  h.api.get.mockImplementation(async (url: string) => {
    if (url === '/api/health') return { status: 'ok' };
    if (url.endsWith('/current-state')) return { currentCycle: { id: 'c-1' }, tapeVersion: 11 };
    return {};
  });
  h.api.delete.mockResolvedValue({});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.resetModules();
  store = await import('../offline-store');
  engine = await import('../sync-engine');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('queued operations', () => {
  it.each([
    ['five 503s', BUSY],
    ['five lost links (no HTTP answer)', LINK_DOWN],
    ['five REAUTH_REQUIRED (replay grant refused)', REAUTH],
  ])('%s, then a real 4xx: the op stays PENDING with retryCount 1 — not failed', async (_label, transient) => {
    await queueAdvance();
    h.api.post.mockRejectedValue(transient());
    await drain(5);
    expect(await theOp()).toMatchObject({ status: 'pending', retryCount: 0 });
    h.api.post.mockReset().mockRejectedValue(REFUSED());
    await drain(1);
    expect(await theOp()).toMatchObject({ status: 'pending', retryCount: 1, error: 'Validation failed' });
  });

  it('the error text of a transient failure is kept for the badge', async () => {
    await queueAdvance();
    h.api.post.mockRejectedValue(BUSY());
    await drain(1);
    expect(await theOp()).toMatchObject({ status: 'pending', retryCount: 0, error: 'The server is busy. Please try again in a moment.' });
    h.api.post.mockReset().mockRejectedValue(REAUTH());
    await drain(1);
    expect(await theOp()).toMatchObject({ status: 'pending', retryCount: 0, error: 'Re-authentication required' });
  });

  it('a genuine 4xx still fails after MAX_RETRIES (5): pending 4 times, failed on the 5th', async () => {
    await queueAdvance();
    h.api.post.mockRejectedValue(REFUSED());
    for (let i = 1; i <= 4; i++) {
      await drain(1);
      expect(await theOp()).toMatchObject({ status: 'pending', retryCount: i });
    }
    await drain(1);
    expect(await theOp()).toMatchObject({ status: 'failed', retryCount: 5, error: 'Validation failed' });
  });

  it('transient failures in between do not shorten a genuine 4xx run', async () => {
    await queueAdvance();
    const answers = [REFUSED, BUSY, REFUSED, BUSY, BUSY, REFUSED, REAUTH, REFUSED];
    for (const a of answers) {
      h.api.post.mockReset().mockRejectedValue(a());
      await drain(1);
    }
    // 4 real refusals → 4 retries spent; still one left.
    expect(await theOp()).toMatchObject({ status: 'pending', retryCount: 4 });
    h.api.post.mockReset().mockRejectedValue(REFUSED());
    await drain(1);
    expect(await theOp()).toMatchObject({ status: 'failed', retryCount: 5 });
  });

  it('after the transient failures the op is replayed and synced', async () => {
    await queueAdvance();
    h.api.post.mockRejectedValue(BUSY());
    await drain(7);
    h.api.post.mockReset().mockResolvedValue({});
    // Synced, then cleared from the queue by the drain's own cleanup.
    expect(await engine.syncPendingOperations()).toEqual({ synced: 1, failed: 0 });
    expect(await store.getAllOperations()).toEqual([]);
  });
});

describe('queued tombstones (offline terminations)', () => {
  const queueTerminate = () => store.queueTombstone({ entityType: 'cycle', entityId: 'c-1', payload: { filterId: 'f-1', justification: 'Offline terminate' }, tapeVersion: 3 } as any);
  const theTombstone = async () => (await store.getPendingTombstones())[0] ?? null;

  it('five 503s, then a real 4xx: pending with retryCount 1 (each 503 used to spend one)', async () => {
    await queueTerminate();
    await queueAdvance(); // a drain needs a queued op to run
    h.api.post.mockImplementation(async (url: string) => { if (url.endsWith('/terminate-cycle')) throw BUSY(); throw BUSY(); });
    await drain(5);
    expect(await theTombstone()).toMatchObject({ status: 'pending', retryCount: 0, error: 'The server is busy. Please try again in a moment.' });
    h.api.post.mockReset().mockImplementation(async (url: string) => { if (url.endsWith('/terminate-cycle')) throw REFUSED(); throw BUSY(); });
    await drain(1);
    expect(await theTombstone()).toMatchObject({ status: 'pending', retryCount: 1, error: 'Validation failed' });
  });

  it('a genuine 4xx still fails a tombstone on its 5th attempt', async () => {
    await queueTerminate();
    await queueAdvance();
    h.api.post.mockImplementation(async (url: string) => { if (url.endsWith('/terminate-cycle')) throw REFUSED(); throw BUSY(); });
    for (let i = 1; i <= 4; i++) {
      await drain(1);
      expect(idb.rows('tombstones')[0]).toMatchObject({ status: 'pending', retryCount: i });
    }
    await drain(1);
    expect(idb.rows('tombstones')[0]).toMatchObject({ status: 'failed', retryCount: 5, error: 'Validation failed' });
  });
});
