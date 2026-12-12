/**
 * LOG-01 (security audit 2026-12-10): what reaches the log files.
 *
 * Real Prisma errors from digilog_test_db, each refusing a value that carries a marker,
 * written through the app's own logger, the `[prisma]` database event and the global error
 * handler. The marker must never appear in what is written; where / what must. Imports only
 * the app's logger, Prisma client and error handler, so it runs against the code before the fix.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { prisma } from '../lib/prisma.js';
import { getLogger } from '../lib/logger.js';
import { buildErrorHandler } from '../lib/error-handler.js';

const MARK = 'LOG01MARKER';

async function capture(fn: () => Promise<unknown>): Promise<string> {
  const written: string[] = [];
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    written.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString());
    return true;
  });
  try {
    await fn();
    await new Promise((r) => setTimeout(r, 20)); // Prisma emits its log event on the next tick
  } finally {
    spy.mockRestore();
  }
  return written.join('');
}

async function refusal(query: () => Promise<unknown>): Promise<Error & { code?: string }> {
  try {
    await query();
  } catch (e) {
    return e as Error & { code?: string };
  }
  throw new Error('expected the query to be refused');
}

const invalidDate = () => prisma.user.findMany({ where: { createdAt: `${MARK}-not-a-date` as never } });
const rawUuid = () => prisma.$queryRawUnsafe(`SELECT '${MARK}-raw'::uuid`);
const nulByte = () => prisma.user.findMany({ where: { username: `${MARK}\u0000x` } });

describe('LOG-01: a Prisma error is logged without the values it refused', () => {
  const log = getLogger('log01-test', 'application');

  it.each([
    ['a validation error', invalidDate, ['prisma.user.findMany()', 'argument createdAt'], true],
    ['a raw query error (P2010)', rawUuid, ['prisma.$queryRawUnsafe()', 'database code 22P02', '(P2010)'], true],
    // Postgres does not echo a NUL-bearing value: here only the summary is checked.
    ['an unknown request error (NUL byte)', nulByte, ['prisma.user.findMany()', 'database code 22021'], false],
  ])('%s, logged as { err }', async (_label, query, expected, carriesValue) => {
    const err = await refusal(query);
    if (carriesValue) expect(err.message).toContain(MARK); // the thrown error does carry it
    const out = await capture(async () => log.error({ err }, 'query refused'));
    expect(out).not.toContain(MARK);
    for (const text of expected) expect(out).toContain(text);
    expect(out).toMatch(/log01-log-values\.test\.ts:\d+:\d+/); // where it came from
  });

  it('the [prisma] database event of a refused query does not carry the value either', async () => {
    const out = await capture(async () => { await refusal(invalidDate); await refusal(rawUuid); });
    expect(out).toContain('[prisma]');
    expect(out).not.toContain(MARK);
  });

  it('an error caused by a Prisma error does not carry it through the cause', async () => {
    const cause = await refusal(invalidDate);
    const out = await capture(async () => log.error({ err: new Error('saving the settings failed', { cause }) }, 'save failed'));
    expect(out).toContain('saving the settings failed');
    expect(out).not.toContain(MARK);
  });

  it('an ordinary error keeps its message and stack', async () => {
    const out = await capture(async () => log.error({ err: new TypeError(`plain ${MARK}`) }, 'boom'));
    expect(out).toContain(`TypeError: plain ${MARK}`);
  });
});

describe('LOG-01: the global error handler logs a refused query without its values', () => {
  let app: FastifyInstance;
  const internal = vi.fn();

  beforeAll(async () => {
    app = Fastify({ loggerInstance: getLogger('log01-handler', 'http') as never });
    app.setErrorHandler(buildErrorHandler({ log: app.log, onInternalError: internal }));
    app.get('/validation', async () => invalidDate());
    app.get('/raw', async () => rawUuid());
    app.get('/nul', async () => nulByte());
    await app.ready();
  });
  afterAll(async () => { await app?.close(); });

  it.each([
    ['/validation', 400, 'VALIDATION_ERROR'],
    ['/raw', 400, 'DATA_CONSTRAINT'],
    ['/nul', 400, 'VALIDATION_ERROR'],
  ])('%s answers %i %s and its log line holds no value', async (url, status, error) => {
    let res: Awaited<ReturnType<FastifyInstance['inject']>> | undefined;
    const out = await capture(async () => { res = await app.inject({ method: 'GET', url: `${url}?q=${MARK}x` }); });
    expect(res!.statusCode).toBe(status);
    expect(res!.json().error).toBe(error);
    expect(res!.body).not.toContain(MARK);
    expect(out).toMatch(/Prisma|Invalid value reached the database/);
    expect(out.replace(new RegExp(`q=${MARK}x`, 'g'), '')).not.toContain(MARK);
    expect(internal).not.toHaveBeenCalled();
  });
});
