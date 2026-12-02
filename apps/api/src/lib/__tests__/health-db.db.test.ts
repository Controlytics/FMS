/**
 * F-03 / F-16 (2026-12-02): `/api/health` answers within the tablet's 5 s probe
 * whatever the database or the app's pool is doing, and stays TRUTHFUL; data
 * requests fail FAST with 503 DATABASE_UNAVAILABLE when the database is gone.
 *
 * "The database goes down" without touching the shared Postgres: every client
 * here connects through a local TCP proxy, and stopping the proxy (closing the
 * listener and every open socket) is the outage - a refused port, exactly what a
 * stopped DigiLogDB service looks like (measured 2026-12-02: ~2 s to refuse on
 * Windows, then a warm pool's queued requests wait pool_timeout).
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import net from 'node:net';
import { PrismaClient } from '@prisma/client';
import Fastify from 'fastify';
import { buildErrorHandler } from '../error-handler.js';
import { appDatabaseUrl, DEFAULT_QUERY_TIMEOUTS } from '../database-url.js';

const RAW = process.env.DATABASE_URL!;
const target = new URL(RAW);
const PG_HOST = target.hostname === 'localhost' ? '127.0.0.1' : target.hostname;
const PG_PORT = Number(target.port || 5432);

/** A TCP proxy to the test database that can be "stopped" (refused) and started again on the same port. */
class Proxy {
  port = 0;
  private server: net.Server | null = null;
  private sockets = new Set<net.Socket>();
  async start(): Promise<void> {
    this.server = net.createServer((client) => {
      const upstream = net.connect(PG_PORT, PG_HOST);
      this.sockets.add(client); this.sockets.add(upstream);
      client.pipe(upstream); upstream.pipe(client);
      const kill = () => { client.destroy(); upstream.destroy(); this.sockets.delete(client); this.sockets.delete(upstream); };
      client.on('error', kill); upstream.on('error', kill); client.on('close', kill); upstream.on('close', kill);
    });
    await new Promise<void>((res) => this.server!.listen(this.port, '127.0.0.1', () => res()));
    this.port = (this.server.address() as net.AddressInfo).port;
  }
  async stop(): Promise<void> {
    for (const s of this.sockets) s.destroy();
    this.sockets.clear();
    await new Promise<void>((res) => (this.server ? this.server.close(() => res()) : res()));
    this.server = null;
  }
  /** DATABASE_URL through the proxy, with extra query parameters. */
  url(extra = ''): string {
    const u = RAW.replace(`${target.hostname}:${target.port || 5432}`, `127.0.0.1:${this.port}`);
    return extra ? `${u}${u.includes('?') ? '&' : '?'}${extra}` : u;
  }
}

async function answerFor(err: unknown) {
  const internal = vi.fn();
  const app = Fastify({ logger: false });
  app.setErrorHandler(buildErrorHandler({ log: app.log, onInternalError: internal }));
  app.get('/x', async () => { throw err; });
  const res = await app.inject({ method: 'GET', url: '/x' });
  await app.close();
  return { status: res.statusCode, body: res.json(), paged: internal.mock.calls.length };
}

const elapsed = async <T>(p: Promise<T>): Promise<{ ms: number; value?: T; err?: any }> => {
  const t0 = Date.now();
  try { const value = await p; return { ms: Date.now() - t0, value }; } catch (err) { return { ms: Date.now() - t0, err }; }
};

/** A fresh lib/health-db.ts whose probe reaches the database at `url`. */
async function freshHealth(url: string) {
  const saved = process.env.DATABASE_URL;
  process.env.DATABASE_URL = url;
  vi.resetModules();
  const mod = await import('../health-db.js');
  // The probe reads DATABASE_URL when it is first used; open it now, then put the env back.
  await mod.probeDatabase();
  process.env.DATABASE_URL = saved;
  return mod;
}

const proxy = new Proxy();
const clients: PrismaClient[] = [];
let stdout: ReturnType<typeof vi.spyOn>;
const printed = () => stdout.mock.calls.map((c: unknown[]) => String(c[0])).join('');

beforeAll(async () => {
  await proxy.start();
  stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
});
afterAll(async () => {
  stdout.mockRestore();
  for (const c of clients) await c.$disconnect().catch(() => undefined);
  await proxy.stop();
  expect(process.env.DATABASE_URL).toBe(RAW);
}, 60_000);

describe('the health probe', () => {
  it('answers true while the database is up; concurrent probes share ONE query (single-flight)', async () => {
    const health = await freshHealth(proxy.url());
    const a = health.probeDatabase();
    const b = health.probeDatabase();
    expect(a).toBe(b);
    expect(await a).toBe(true);
    // Nothing is cached across time: a new call is a new query.
    expect(health.probeDatabase()).not.toBe(a);
    await health.disconnectHealthDatabase();
    await health.disconnectHealthDatabase(); // idempotent
  });

  it('reports the database DOWN within ~2 s of it going away, UP again as soon as it is back (never a cached answer)', async () => {
    const health = await freshHealth(proxy.url());
    expect(await health.probeDatabase()).toBe(true);
    stdout.mockClear();
    await proxy.stop();
    const down1 = await elapsed(health.probeDatabase());
    const down2 = await elapsed(health.probeDatabase());
    expect([down1.value, down2.value]).toEqual([false, false]);
    // The tablet gives up at 5 s; the probe must answer well inside it.
    expect(Math.max(down1.ms, down2.ms)).toBeLessThan(4_000);
    // The CHANGE is logged once, not every poll.
    expect(printed().match(/Health probe: the database did not answer/g)).toHaveLength(1);
    await proxy.start();
    expect(await health.probeDatabase()).toBe(true);
    expect(printed()).toContain('Health probe: the database answers again');
    await health.disconnectHealthDatabase();
  }, 30_000);

  it('answers in under 1 s while the app\'s pool is saturated by slow statements', async () => {
    // The app's pool: 2 connections, both busy for 2.5 s.
    const app = new PrismaClient({ datasourceUrl: appDatabaseUrl(`${RAW}${RAW.includes('?') ? '&' : '?'}connection_limit=2&pool_timeout=10`, DEFAULT_QUERY_TIMEOUTS) });
    clients.push(app);
    await app.$queryRaw`SELECT 1`;
    // .then() starts them: a PrismaPromise runs only once something waits on it.
    const slow = [app.$queryRaw`SELECT pg_sleep(2.5)::text`, app.$queryRaw`SELECT pg_sleep(2.5)::text`].map((p) => p.then(() => undefined));
    await new Promise((r) => setTimeout(r, 300));
    let thirdDone = false;
    const third = app.$queryRaw`SELECT 1`.then(() => { thirdDone = true; });
    const health = await freshHealth(RAW);
    const probe = await elapsed(health.probeDatabase());
    expect(probe.value).toBe(true);
    expect(probe.ms).toBeLessThan(1_000);
    expect(thirdDone).toBe(false); // the app's own requests ARE waiting for a connection
    await Promise.all([...slow, third]);
    await health.disconnectHealthDatabase();
  }, 30_000);
});

describe('data requests when the database is gone', () => {
  it('fail fast with 503 DATABASE_UNAVAILABLE, warm pool and cold start alike, and never page', async () => {
    // As installed: connection_limit=10, pool_timeout=5 (scripts/install.ps1).
    const installed = proxy.url('connection_limit=10&pool_timeout=5');
    const warm = new PrismaClient({ datasourceUrl: appDatabaseUrl(installed, DEFAULT_QUERY_TIMEOUTS) });
    clients.push(warm);
    await Promise.all([warm.$queryRaw`SELECT 1`, warm.role.findFirst({ select: { name: true } })]);
    await proxy.stop();
    try {
      const results = await Promise.all(Array.from({ length: 6 }, (_, i) => elapsed(i % 2 ? warm.role.findFirst({ select: { name: true } }) : warm.$queryRaw`SELECT 1`)));
      for (const r of results) {
        expect(r.err, 'a request succeeded with the database down').toBeDefined();
        expect(r.ms).toBeLessThan(6_000); // pool_timeout 5 s is the ceiling (was 10-17 s)
        expect(await answerFor(r.err)).toMatchObject({ status: 503, body: { error: 'DATABASE_UNAVAILABLE' }, paged: 0 });
      }
      const cold = new PrismaClient({ datasourceUrl: appDatabaseUrl(installed, DEFAULT_QUERY_TIMEOUTS) });
      clients.push(cold);
      const c = await elapsed(cold.$queryRaw`SELECT 1`);
      expect(c.err?.name).toBe('PrismaClientInitializationError');
      expect(c.ms).toBeLessThan(6_000);
      expect(await answerFor(c.err)).toMatchObject({ status: 503, body: { error: 'DATABASE_UNAVAILABLE' }, paged: 0 });
    } finally {
      await proxy.start();
    }
  }, 60_000);
});
