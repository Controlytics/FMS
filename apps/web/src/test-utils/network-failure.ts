import { vi } from 'vitest';

/**
 * Make every request whose URL (path + query) matches `match` fail the way a
 * dropped connection does: `fetch` rejects with `TypeError('Failed to fetch')`,
 * and no HTTP status ever arrives (2026-12-02, F-07 tests).
 *
 * Call it AFTER `mockApi(...)`: it wraps the fetch stub mockApi installed, so
 * every other request still answers from the test's routes. Returns a function
 * that puts the connection back (later requests answer from the routes again).
 */
export function dropConnection(match: RegExp): () => void {
  const inner = globalThis.fetch;
  let dropped = true;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const u = new URL(raw, 'http://localhost');
    if (dropped && match.test(u.pathname + u.search)) throw new TypeError('Failed to fetch');
    return inner(input, init);
  }));
  return () => { dropped = false; };
}
