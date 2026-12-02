/**
 * F-03 (2026-12-02), against the real test database: the time limits reach
 * Postgres through the URL lib/prisma.ts constructs its client with, the error
 * each limit produces is answered 503 by the ONE error handler, a long job's
 * lift (lib/query-timeouts.ts) works and never leaks to the next statement on a
 * pooled connection, and the health probe's URL gives it one connection with a
 * 2 s limit.
 *
 * Each case imports a FRESH copy of lib/prisma.ts (and what uses it) with its own
 * environment, as prisma-client-logging.coverage.test.ts does, so the suite-wide
 * client is never touched and DATABASE_URL is never changed.
 */
import { describe, it, expect, vi, afterAll, afterEach } from 'vitest';
import { PrismaClient } from '@prisma/client';
import Fastify from 'fastify';
import { buildErrorHandler } from '../error-handler.js';
import { healthDatabaseUrl } from '../database-url.js';

const RAW = process.env.DATABASE_URL!;
const ENV_KEYS = ['DB_QUERY_TIMEOUTS', 'DB_STATEMENT_TIMEOUT_MS', 'DB_LOCK_TIMEOUT_MS', 'DB_IDLE_IN_TRANSACTION_TIMEOUT_MS'] as const;
type Env = Partial<Record<(typeof ENV_KEYS)[number], string>>;

interface Graph {
  prisma: PrismaClient;
  qt: typeof import('../query-timeouts.js');
  audit: typeof import('../audit.js');
}
const live: PrismaClient[] = [];

async function freshGraph(env: Env): Promise<Graph> {
  const saved: Record<string, string | undefined> = {};
  for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
  Object.assign(process.env, env);
  vi.resetModules();
  try {
    const p = await import('../prisma.js');
    const qt = await import('../query-timeouts.js');
    const audit = await import('../audit.js');
    live.push(p.prisma);
    return { prisma: p.prisma, qt, audit };
  } finally {
    for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
}

const settings = async (db: { $queryRaw: PrismaClient['$queryRaw'] }) => (await db.$queryRaw<Array<{ st: string; lt: string; it: string }>>`
  SELECT current_setting('statement_timeout') AS st, current_setting('lock_timeout') AS lt,
         current_setting('idle_in_transaction_session_timeout') AS it`)[0];

/** What the API answers for this error (the real handler on a real Fastify). */
async function answerFor(err: unknown, method: 'GET' | 'POST' = 'GET') {
  const internal = vi.fn();
  const app = Fastify({ logger: false });
  app.setErrorHandler(buildErrorHandler({ log: app.log, onInternalError: internal }));
  app.route({ method, url: '/x', handler: async () => { throw err; } });
  const res = await app.inject({ method, url: '/x' });
  await app.close();
  return { status: res.statusCode, body: res.json(), paged: internal.mock.calls.length };
}

const caught = async (p: Promise<unknown>) => p.then(() => { throw new Error('expected a failure'); }, (e: unknown) => e as any);

afterEach(() => { vi.restoreAllMocks(); });
afterAll(async () => { for (const c of live) await c.$disconnect().catch(() => undefined); }, 60_000);

describe('the API client', () => {
  it('carries statement 30 s / lock 6 s / idle-in-transaction 60 s by default, and DATABASE_URL is left as it was', async () => {
    const { prisma } = await freshGraph({});
    expect(await settings(prisma)).toEqual({ st: '30s', lt: '6s', it: '1min' });
    // pg_dump / migrate / the restore scripts read this - it must not carry the limits.
    expect(process.env.DATABASE_URL).toBe(RAW);
    expect(RAW).not.toMatch(/[?&]options=/);
  });

  it('DB_QUERY_TIMEOUTS=off (scripts, the test suite) connects with no limits', async () => {
    const { prisma } = await freshGraph({ DB_QUERY_TIMEOUTS: 'off' });
    expect(await settings(prisma)).toEqual({ st: '0', lt: '0', it: '0' });
  });
});

describe('a limit that fires is answered 503 by the error handler', () => {
  it('a raw statement past statement_timeout: P2010 / 57014 -> 503 QUERY_TIMEOUT, no page, no Prisma text', async () => {
    const { prisma } = await freshGraph({ DB_STATEMENT_TIMEOUT_MS: '300' });
    const err = await caught(prisma.$queryRaw`SELECT pg_sleep(1)::text`);
    expect([err.code, err.meta?.code]).toEqual(['P2010', '57014']);
    const r = await answerFor(err);
    expect(r).toMatchObject({ status: 503, body: { error: 'QUERY_TIMEOUT' }, paged: 0 });
    expect(JSON.stringify(r.body)).not.toMatch(/prisma|57014|statement timeout/i);
  });

  it('a typed query cancelled the same way (PrismaClientUnknownRequestError) -> 503 QUERY_TIMEOUT', async () => {
    const { prisma } = await freshGraph({ DB_QUERY_TIMEOUTS: 'off' });
    // 1 ms for this one transaction: a whole-table count cannot finish in it.
    const err = await caught(prisma.$transaction([
      prisma.$executeRaw`SELECT set_config('statement_timeout', '1', true)`,
      prisma.auditTrail.count(),
    ]));
    expect(err.name).toBe('PrismaClientUnknownRequestError');
    expect(String(err.message)).toContain('PostgresError { code: "57014"');
    expect(await answerFor(err, 'POST')).toMatchObject({ status: 503, body: { error: 'QUERY_TIMEOUT', message: 'This took too long and was stopped. Please try again in a moment.' }, paged: 0 });
  });

  it('a wait on the audit-chain lock past lock_timeout: 55P03 -> 503 SERVICE_BUSY (the connection is freed, not stuck)', async () => {
    const { prisma, audit } = await freshGraph({ DB_LOCK_TIMEOUT_MS: '300' });
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => { locked = r; });
    const holder = prisma.$transaction(async (tx) => { await audit.lockAuditChain(tx); locked(); await held; }, { timeout: 10_000 });
    await isLocked;
    const t0 = Date.now();
    const err = await caught(prisma.$transaction(async (tx) => { await audit.lockAuditChain(tx); }, { timeout: 10_000 }));
    const waited = Date.now() - t0;
    release();
    await holder;
    expect([err.code, err.meta?.code]).toEqual(['P2010', '55P03']);
    expect(waited).toBeLessThan(3_000);
    expect(await answerFor(err, 'POST')).toMatchObject({ status: 503, body: { error: 'SERVICE_BUSY' }, paged: 0 });
  });
});

describe('a long job lifts the limits for its own transaction only', () => {
  it('readWithoutQueryTimeouts runs past statement_timeout; the next statement has the limit again', async () => {
    const { prisma, qt } = await freshGraph({ DB_STATEMENT_TIMEOUT_MS: '300' });
    const [inside] = await qt.withoutQueryTimeouts(prisma.$queryRaw<Array<{ st: string; lt: string; it: string }>>`
      SELECT current_setting('statement_timeout') AS st, current_setting('lock_timeout') AS lt,
             current_setting('idle_in_transaction_session_timeout') AS it`);
    expect(inside).toEqual([{ st: '0', lt: '0', it: '0' }]);
    expect(await qt.readWithoutQueryTimeouts(prisma.$queryRaw<Array<{ s: string }>>`SELECT pg_sleep(0.6)::text AS s`)).toEqual([{ s: '' }]);
    // Every pooled connection still carries the limit (SET LOCAL, never a session SET).
    for (let i = 0; i < 4; i++) expect((await settings(prisma)).st).toBe('300ms');
    await expect(prisma.$queryRaw`SELECT pg_sleep(0.6)::text`).rejects.toMatchObject({ meta: { code: '57014' } });
  });

  it('withoutQueryTimeouts runs several statements in order, atomically, and also lifts lock_timeout', async () => {
    const { prisma, qt } = await freshGraph({ DB_LOCK_TIMEOUT_MS: '200' });
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => { locked = r; });
    // A test-only advisory key: nothing else takes it.
    const holder = prisma.$transaction(async (tx) => { await tx.$executeRaw`SELECT pg_advisory_xact_lock(990012)`; locked(); await held; }, { timeout: 10_000 });
    await isLocked;
    setTimeout(release, 600);
    const t0 = Date.now();
    const [a, b] = await qt.withoutQueryTimeouts(
      prisma.$executeRaw`SELECT pg_advisory_xact_lock(990012)`,
      prisma.$queryRaw<Array<{ n: number }>>`SELECT 2::int AS n`,
    );
    expect(Date.now() - t0).toBeGreaterThanOrEqual(400); // waited for the holder, past the 200 ms lock_timeout
    expect([a, b]).toEqual([1, [{ n: 2 }]]);
    await holder;
  });

  it('liftQueryTimeouts inside an interactive transaction (the restores) lifts the rest of it', async () => {
    const { prisma, qt } = await freshGraph({ DB_STATEMENT_TIMEOUT_MS: '300' });
    const out = await prisma.$transaction(async (tx) => {
      await qt.liftQueryTimeouts(tx);
      return tx.$queryRaw<Array<{ s: string }>>`SELECT pg_sleep(0.6)::text AS s`;
    }, { timeout: 10_000 });
    expect(out).toEqual([{ s: '' }]);
    expect((await settings(prisma)).st).toBe('300ms');
  });
});

describe('the health probe\'s connection', () => {
  it('has a 2 s statement limit and ONE connection, whatever pool size DATABASE_URL names', async () => {
    const health = new PrismaClient({ datasourceUrl: healthDatabaseUrl(`${RAW}${RAW.includes('?') ? '&' : '?'}connection_limit=5`) });
    live.push(health);
    expect((await settings(health)).st).toBe('2s');
    // Two concurrent 0.4 s sleeps on one connection run one after the other.
    const t0 = Date.now();
    await Promise.all([health.$queryRaw`SELECT pg_sleep(0.4)::text`, health.$queryRaw`SELECT pg_sleep(0.4)::text`]);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(750);
    await expect(health.$queryRaw`SELECT pg_sleep(3)::text`).rejects.toMatchObject({ meta: { code: '57014' } });
  });
});
