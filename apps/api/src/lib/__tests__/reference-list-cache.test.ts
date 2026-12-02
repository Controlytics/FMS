/**
 * lib/reference-list-cache.ts (P-1, 2026-12-03), unit level: a real Fastify route with a response schema,
 * the change counters mocked. The database half (triggers, one bump per transaction, no deadlock) is
 * `src/__tests__/reference-list-cache-triggers.test.ts`; the four real routes are
 * `src/e2e/reference-list-cache.e2e.test.ts`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';

const versions = new Map<string, bigint>();
let readCounters: ReturnType<typeof vi.fn>;
vi.mock('../prisma.js', () => ({
  prisma: {
    // The counters are read with one constant statement, the domains as $1.
    $queryRawUnsafe: (...a: unknown[]) => readCounters(...a),
  },
}));

const { sendReferenceList, clearReferenceListCache, referenceListCacheStats, canonicalCacheKey } =
  await import('../reference-list-cache.js');

const schema = {
  response: {
    200: {
      type: 'object',
      properties: {
        data: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, n: { type: 'integer' } } } },
        total: { type: 'integer' },
      },
    },
  },
};

let app: FastifyInstance;
let builds = 0;
let payload: () => Promise<unknown>;

async function makeApp() {
  const a = Fastify();
  // The cached route and an uncached twin with the SAME schema: their bodies must be byte-identical.
  a.get('/cached', { schema }, async (req, reply) =>
    sendReferenceList(reply, {
      list: 'test/list',
      key: canonicalCacheKey({ q: req.query }),
      domains: ['assets', 'cycles'],
      build: () => { builds++; return payload(); },
    }));
  a.get('/plain', { schema }, async () => payload());
  await a.ready();
  return a;
}

beforeEach(async () => {
  versions.clear();
  versions.set('assets', 1n);
  versions.set('cycles', 1n);
  readCounters = vi.fn(async (sql: string, domains: string[]) => {
    expect(sql).toBe('SELECT domain, version FROM cache_versions WHERE domain = ANY($1::text[])');
    return domains.filter((d) => versions.has(d)).map((d) => ({ domain: d, version: versions.get(d)! }));
  });
  builds = 0;
  // `secret` is not in the schema: both routes must strip it.
  payload = async () => ({ data: [{ id: 'a', n: 1, secret: 'x' }], total: 1, extra: true });
  clearReferenceListCache();
  app = await makeApp();
});
afterEach(async () => { await app.close(); delete process.env.REFERENCE_LIST_CACHE; });

describe('sendReferenceList', () => {
  it('builds once per data version and serves the same bytes, identical to the uncached route (schema strips the same fields)', async () => {
    const plain = await app.inject({ method: 'GET', url: '/plain' });
    const first = await app.inject({ method: 'GET', url: '/cached' });
    const second = await app.inject({ method: 'GET', url: '/cached' });
    expect(builds).toBe(1);
    expect(first.body).toBe(plain.body);
    expect(second.body).toBe(plain.body);
    expect(second.body).not.toContain('secret');
    expect(second.headers['content-type']).toBe(plain.headers['content-type']);
    expect(second.statusCode).toBe(200);
  });

  it('rebuilds when any counter it depends on moves (and only then)', async () => {
    await app.inject({ method: 'GET', url: '/cached' });
    versions.set('cycles', 2n);
    payload = async () => ({ data: [{ id: 'a', n: 2 }], total: 1 });
    const after = await app.inject({ method: 'GET', url: '/cached' });
    expect(builds).toBe(2);
    expect(after.json().data[0].n).toBe(2);
    await app.inject({ method: 'GET', url: '/cached' });
    expect(builds).toBe(2);
  });

  it('keys by the query: different queries are different answers', async () => {
    await app.inject({ method: 'GET', url: '/cached?a=1' });
    await app.inject({ method: 'GET', url: '/cached?a=2' });
    await app.inject({ method: 'GET', url: '/cached?a=1' });
    expect(builds).toBe(2);
    // Key order does not matter.
    expect(canonicalCacheKey({ q: { a: 1, b: 2 } })).toBe(canonicalCacheKey({ q: { b: 2, a: 1 } }));
  });

  it('concurrent callers of one version share ONE build', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    payload = async () => { await gate; return { data: [], total: 0 }; };
    const calls = Array.from({ length: 5 }, () => app.inject({ method: 'GET', url: '/cached' }));
    await new Promise((r) => setTimeout(r, 20));
    release();
    const res = await Promise.all(calls);
    expect(builds).toBe(1);
    expect(new Set(res.map((r) => r.body)).size).toBe(1);
  });

  it('a failed build is never stored: every waiter gets the error, the next call builds again', async () => {
    payload = async () => { throw new Error('db down'); };
    const failed = await app.inject({ method: 'GET', url: '/cached' });
    expect(failed.statusCode).toBe(500);
    payload = async () => ({ data: [], total: 0 });
    const ok = await app.inject({ method: 'GET', url: '/cached' });
    expect(ok.statusCode).toBe(200);
    expect(builds).toBe(2);
  });

  it('serves UNCACHED (never stale) when a counter row is missing, unreadable, or the cache is switched off', async () => {
    versions.delete('cycles');
    await app.inject({ method: 'GET', url: '/cached' });
    await app.inject({ method: 'GET', url: '/cached' });
    expect(builds).toBe(2);

    versions.set('cycles', 1n);
    readCounters.mockRejectedValueOnce(new Error('relation "cache_versions" does not exist'));
    const r = await app.inject({ method: 'GET', url: '/cached' });
    expect(r.statusCode).toBe(200);
    expect(builds).toBe(3);

    process.env.REFERENCE_LIST_CACHE = 'off';
    await app.inject({ method: 'GET', url: '/cached' });
    await app.inject({ method: 'GET', url: '/cached' });
    expect(builds).toBe(5);
  });

  it('clearReferenceListCache forgets every answer, and a build that started before the clear is not stored', async () => {
    await app.inject({ method: 'GET', url: '/cached' });
    clearReferenceListCache();
    await app.inject({ method: 'GET', url: '/cached' });
    expect(builds).toBe(2);

    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    clearReferenceListCache();
    payload = async () => { await gate; return { data: [], total: 0 }; };
    const pending = app.inject({ method: 'GET', url: '/cached' });
    await new Promise((r) => setTimeout(r, 20));
    clearReferenceListCache();
    release();
    await pending;
    const before = referenceListCacheStats().entries;
    expect(before).toBe(0);
  });

  it('stays bounded: least recently used answers are dropped past the entry limit', async () => {
    for (let i = 0; i < 40; i++) await app.inject({ method: 'GET', url: `/cached?i=${i}` });
    expect(referenceListCacheStats().entries).toBeLessThanOrEqual(24);
    // The most recent one is still served from the cache.
    const b = builds;
    await app.inject({ method: 'GET', url: '/cached?i=39' });
    expect(builds).toBe(b);
  });
});
