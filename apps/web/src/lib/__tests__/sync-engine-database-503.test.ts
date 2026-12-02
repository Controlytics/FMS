import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';

/**
 * 2026-12-02 (API F-03 / F-16): when the DATABASE is the problem the API now
 * answers 503 - DATABASE_UNAVAILABLE (unreachable; was 500 after 10-17 s),
 * QUERY_TIMEOUT (a statement cut by the new statement_timeout; a raw one used to
 * be 400 DATA_CONSTRAINT) or SERVICE_BUSY (lock_timeout, deadlock, pool). The
 * tablet's sync engine must treat every one as TRANSIENT: the queued operator
 * work stays pending and the drain pauses - never "failed", never dropped,
 * however many times it happens. A 400 here would have been permanent.
 *
 * The engine itself is not changed (protected offline surface); this pins its
 * contract against the API's new codes. The error is built by the REAL
 * api-client (`apiErrorFromResponse`), the shape a real 503 response produces.
 * Same harness as sync-engine-paths.test.ts.
 */

const h = vi.hoisted(() => ({
  ops: [] as any[],
  api: { get: vi.fn(), post: vi.fn(), delete: vi.fn(), refreshToken: vi.fn(async () => true) },
}));

vi.mock('../api-client', async (importActual) => ({
  ...(await importActual<typeof import('../api-client')>()),
  apiClient: h.api,
}));
vi.mock('../connectivity', () => ({ onConnectivityChange: () => () => {}, isOnline: () => true }));
vi.mock('../offline-store', async () => {
  const actual = await vi.importActual<typeof import('../offline-store')>('../offline-store');
  return {
    partitionOpsByOwner: actual.partitionOpsByOwner,
    getPendingOperationsForUser: vi.fn(async (uid: string | null) =>
      actual.partitionOpsByOwner(h.ops.filter((o) => o.status === 'pending'), uid)),
    // Same bookkeeping as the real store (offline-store.ts updateOperationStatus).
    updateOperationStatus: vi.fn(async (id: string, status: string, error?: string, opts?: { countAsRetry?: boolean }) => {
      const op = h.ops.find((o) => o.id === id);
      if (!op) return;
      op.status = status;
      if (error) op.error = error;
      if (opts?.countAsRetry !== false && (status === 'failed' || (status === 'pending' && error))) op.retryCount = (op.retryCount ?? 0) + 1;
    }),
    updateOperationTapeVersion: vi.fn(async () => {}),
    clearSyncedOperations: vi.fn(async () => {}),
    getPendingTombstones: vi.fn(async () => []),
    updateTombstoneStatus: vi.fn(async () => {}),
    clearSyncedTombstones: vi.fn(async () => {}),
    compactSyncedOperations: vi.fn(async () => ({ removed: 0 })),
    evictLruCache: vi.fn(async () => ({ evicted: 0, total: 0 })),
    requeueStuckSyncing: vi.fn(async () => 0),
  };
});

import { apiErrorFromResponse } from '../api-client';

type Engine = typeof import('../sync-engine');
let engine: Engine;
let events: any[];

function op() {
  const o = {
    id: 'op-1', clientOpId: 'cli-1', type: 'advance', filterId: 'f-1', filterName: 'F-001',
    payload: { targetState: 'WASH_OUT' }, createdAt: new Date(Date.UTC(2026, 11, 2, 8, 0, 1)).toISOString(),
    status: 'pending', retryCount: 0, tapeVersion: 7, userId: null, userName: null,
  };
  h.ops.push(o);
  return o;
}

beforeAll(async () => { await import('../sync-engine'); }, 60_000);

beforeEach(async () => {
  h.ops.length = 0;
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
  engine = await import('../sync-engine');
  events = [];
  engine.onSyncEvent((e) => events.push(e));
});
afterEach(() => { vi.restoreAllMocks(); });

// The bodies the API sends (apps/api/src/lib/error-handler.ts databaseFaultBody).
const BODIES = [
  { error: 'DATABASE_UNAVAILABLE', message: 'The database cannot be reached at the moment. Please try again shortly.' },
  { error: 'QUERY_TIMEOUT', message: 'This took too long and was stopped. Please try again in a moment.' },
  { error: 'SERVICE_BUSY', message: 'The server is busy. Please try again in a moment.' },
];

describe('a 503 from a database fault never costs the operator their queued work', () => {
  it.each(BODIES.map((b) => [b.error, b] as const))('%s: the op stays pending and the drain pauses', async (_code, body) => {
    op();
    h.api.post.mockRejectedValue(apiErrorFromResponse(503, body));
    // Ten busy drains in a row - twice the engine's retry budget.
    for (let i = 0; i < 10; i++) await engine.syncPendingOperations();
    expect(h.ops[0].status).toBe('pending');
    // 2026-12-02: and no retry was spent on them (each used to cost one).
    expect(h.ops[0].retryCount).toBe(0);
    expect(h.ops[0].error).toBe(body.message);
    expect(events.some((e) => e.type === 'interrupted')).toBe(true);
    expect(events.some((e) => e.type === 'error')).toBe(false);
    // The server comes back: the same op is sent and synced.
    h.api.post.mockReset().mockResolvedValue({});
    await engine.syncPendingOperations();
    expect(h.ops[0].status).toBe('synced');
  });

  it('the same request answered 400 (what a raw statement timeout used to be) is spent and, after five, dropped', async () => {
    op();
    h.api.post.mockRejectedValue(apiErrorFromResponse(400, { error: 'DATA_CONSTRAINT', message: 'The request could not be completed due to a data constraint.' }));
    for (let i = 0; i < 5; i++) await engine.syncPendingOperations();
    expect(h.ops[0].status).toBe('failed');
  });
});
