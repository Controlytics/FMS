/**
 * F-03 / F-16 (2026-12-02): when the DATABASE, not the request, is the problem
 * the API answers 503 - never 400 (the tablet's sync engine drops queued work
 * after five 4xx) and never 500 + a SYSTEM_ERROR page (which itself needs the
 * database). Both shapes Prisma 6.19.2 uses are covered: a raw query fails as
 * P2010 with `meta.code`, a typed one as PrismaClientUnknownRequestError whose
 * message carries `PostgresError { code: "…"`. The shapes are the ones measured
 * on 2026-12-02; query-timeouts.db.test.ts produces the real errors.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { buildErrorHandler, databaseFault, postgresCodeOf } from '../error-handler.js';

const log = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn(), trace: vi.fn(), fatal: vi.fn(), child: vi.fn(), level: 'info', silent: vi.fn() };
const internal = vi.fn();

const SECRET = 'C:\\src\\secret\\path.ts:12';
const known = (code: string, meta?: Record<string, unknown>) =>
  Object.assign(new Error(`Invalid \`prisma.x()\` invocation in ${SECRET}\n\nRaw query failed. Code: \`${String(meta?.code)}\``), { name: 'PrismaClientKnownRequestError', code, meta });
const unknownPg = (pg: string) =>
  Object.assign(new Error(`Invalid \`prisma.role.count()\` invocation in ${SECRET}\n\nError occurred during query execution:\nConnectorError(ConnectorError { user_facing_error: None, kind: QueryError(PostgresError { code: "${pg}", message: "x" }) })`), { name: 'PrismaClientUnknownRequestError' });
const init = (msg: string) => Object.assign(new Error(`Invalid \`prisma.$queryRaw()\` invocation in ${SECRET}\n\n${msg}`), { name: 'PrismaClientInitializationError', errorCode: undefined });

const CASES: Array<[string, Error, number, string]> = [
  // unreachable
  ['init-refused', init("Can't reach database server at `127.0.0.1:5432`\n\nPlease make sure your database server is running at `127.0.0.1:5432`."), 503, 'DATABASE_UNAVAILABLE'],
  ['init-credentials', init('Please make sure to provide valid database credentials for the database server at the configured address.'), 503, 'DATABASE_UNAVAILABLE'],
  ['p1001', known('P1001'), 503, 'DATABASE_UNAVAILABLE'],
  ['p1002', known('P1002'), 503, 'DATABASE_UNAVAILABLE'],
  ['p1017', known('P1017'), 503, 'DATABASE_UNAVAILABLE'],
  ['pg-57p01', unknownPg('57P01'), 503, 'DATABASE_UNAVAILABLE'],
  ['pg-57p03-raw', known('P2010', { code: '57P03' }), 503, 'DATABASE_UNAVAILABLE'],
  // statement_timeout
  ['raw-57014', known('P2010', { code: '57014', message: 'ERROR: canceling statement due to statement timeout' }), 503, 'QUERY_TIMEOUT'],
  ['typed-57014', unknownPg('57014'), 503, 'QUERY_TIMEOUT'],
  // busy: lock_timeout (incl. the audit-chain advisory lock), deadlock, serialization, idle-in-tx, pool
  ['raw-55p03', known('P2010', { code: '55P03', message: 'ERROR: canceling statement due to lock timeout' }), 503, 'SERVICE_BUSY'],
  ['typed-55p03', unknownPg('55P03'), 503, 'SERVICE_BUSY'],
  ['raw-40p01', known('P2010', { code: '40P01' }), 503, 'SERVICE_BUSY'],
  ['typed-40p01', unknownPg('40P01'), 503, 'SERVICE_BUSY'],
  ['typed-40001', unknownPg('40001'), 503, 'SERVICE_BUSY'],
  ['raw-25p03', known('P2010', { code: '25P03' }), 503, 'SERVICE_BUSY'],
  ['typed-53300', unknownPg('53300'), 503, 'SERVICE_BUSY'],
  ['p2034', known('P2034'), 503, 'SERVICE_BUSY'],
  ['p1008', known('P1008'), 503, 'SERVICE_BUSY'],
  ['p2024', known('P2024'), 503, 'SERVICE_BUSY'],
  // NOT database state: unchanged mappings
  ['raw-23505', known('P2010', { code: '23505' }), 400, 'DATA_CONSTRAINT'],
  ['raw-no-meta', known('P2010'), 400, 'DATA_CONSTRAINT'],
  ['typed-22021', unknownPg('22021'), 400, 'VALIDATION_ERROR'],
];

let app: FastifyInstance;
beforeAll(async () => {
  app = Fastify({ logger: false });
  app.setErrorHandler(buildErrorHandler({ log: log as any, onInternalError: internal }));
  for (const [name, err] of CASES) {
    app.get(`/${name}`, async () => { throw err; });
    app.post(`/${name}`, async () => { throw err; });
  }
  app.get('/p1000', async () => { throw known('P1000'); });
  app.get('/typed-xx000', async () => { throw unknownPg('XX000'); });
  await app.ready();
});
afterAll(async () => { await app.close(); });

async function call(method: 'GET' | 'POST', url: string) {
  internal.mockClear(); log.warn.mockClear(); log.error.mockClear();
  const res = await app.inject({ method, url });
  return { status: res.statusCode, body: res.json() };
}

describe('database faults answer 503, never Prisma text, never a SYSTEM_ERROR page', () => {
  it.each(CASES)('%s -> %i %s', async (name, _err, status, code) => {
    const r = await call('GET', `/${name}`);
    expect(r).toMatchObject({ status, body: { error: code } });
    expect(JSON.stringify(r.body)).not.toMatch(/secret|PostgresError|prisma|Raw query/i);
    expect(internal).not.toHaveBeenCalled();
    if (status === 503) {
      expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ url: `/${name}` }), expect.stringMatching(/answered 503, not a data error/));
    }
  });

  it('a timed-out READ advises narrowing; a timed-out WRITE only to retry', async () => {
    expect((await call('GET', '/raw-57014')).body.message).toBe('This took too long and was stopped. Narrow the date range or the search and try again.');
    expect((await call('POST', '/raw-57014')).body.message).toBe('This took too long and was stopped. Please try again in a moment.');
  });

  it('the log line names the Postgres code and the error\'s cause (for diagnosis), the body does not', async () => {
    await call('GET', '/init-credentials');
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ errorClass: 'PrismaClientInitializationError', detail: expect.stringContaining('valid database credentials') }),
      expect.stringContaining('Database unavailable'),
    );
    await call('GET', '/typed-55p03');
    expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ pgCode: '55P03' }), expect.stringContaining('Database busy'));
  });

  it('a configuration fault on a known-request error (P1000) and an internal database error stay 500 and page', async () => {
    for (const url of ['/p1000', '/typed-xx000']) {
      const r = await call('GET', url);
      expect(r).toEqual({ status: 500, body: { error: 'INTERNAL_ERROR', message: 'Internal server error' } });
      expect(internal).toHaveBeenCalledTimes(1);
    }
  });
});

describe('classifier', () => {
  it('reads the Postgres code from either shape, and nothing from other errors', () => {
    expect(postgresCodeOf(known('P2010', { code: '57014' }))).toBe('57014');
    expect(postgresCodeOf(unknownPg('40P01'))).toBe('40P01');
    expect(postgresCodeOf(known('P2002'))).toBeUndefined();
    expect(postgresCodeOf(new Error('PostgresError { code: "57014"'))).toBeUndefined();
    expect(postgresCodeOf(null)).toBeUndefined();
  });

  it('is null for anything that is not a database fault', () => {
    expect(databaseFault(new Error('boom'))).toBeNull();
    expect(databaseFault(known('P2002'))).toBeNull();
    expect(databaseFault(undefined)).toBeNull();
  });
});
