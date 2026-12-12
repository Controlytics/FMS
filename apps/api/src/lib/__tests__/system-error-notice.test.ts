import { describe, it, expect, vi, afterAll, beforeAll } from 'vitest';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { buildErrorHandler } from '../error-handler.js';
import { systemErrorNoticeVariables } from '../system-error-notice.js';
import { summarizePrismaText, prismaEventTextForLog, prismaErrorForLog, makeErrSerializer, PRISMA_TEXT_WITHHELD } from '../prisma-error-log.js';
import pino from 'pino';

/**
 * LOG-01 (security audit 2026-12-10): the SYSTEM_ERROR e-mail / SMS carries no error text and
 * no query string, and the Prisma log summary keeps where / what only.
 */
const MARK = 'LOG01MARKER';

describe('LOG-01: SYSTEM_ERROR notice variables', () => {
  let app: FastifyInstance;
  const sent: Record<string, string>[] = [];

  beforeAll(async () => {
    app = Fastify();
    app.setErrorHandler(buildErrorHandler({
      log: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } as never,
      onInternalError: (err, req) => sent.push(systemErrorNoticeVariables(err, req, new Date('2026-12-11T10:00:00Z'))),
    }));
    app.get('/api/things/:id/run', async () => { throw new TypeError(`cannot read ${MARK} of undefined`); });
    app.get('/api/coded', async () => { throw Object.assign(new Error(`text ${MARK}`), { code: 'EPIPE_LIKE' }); });
    await app.ready();
  });
  afterAll(async () => { await app?.close(); });

  it('names the class, the route pattern and the request id - never the message or the query', async () => {
    const res = await app.inject({ method: 'GET', url: `/api/things/1234/run?search=${MARK}&code=oauth-${MARK}` });
    expect(res.statusCode).toBe(500);
    const v = sent.pop()!;
    expect(v).toEqual({
      errorType: 'TypeError',
      errorMessage: expect.stringMatching(/^An internal error happened on the server\. Reference req-[\w-]+: the server's error log has the details\.$/),
      url: '/api/things/:id/run',
      timestamp: '2026-12-11T10:00:00.000Z',
    });
    expect(JSON.stringify(v)).not.toContain(MARK);
    expect(JSON.stringify(v)).not.toContain('1234');
  });

  it('adds a plain error code when the error has one', async () => {
    await app.inject({ method: 'GET', url: '/api/coded' });
    const v = sent.pop()!;
    expect(v.errorMessage).toContain('(code EPIPE_LIKE)');
    expect(JSON.stringify(v)).not.toContain(MARK);
  });

  it('without a matched route: the path, never its query; odd class names and codes are not echoed', () => {
    const err = Object.assign(new Error(MARK), { code: `x ${MARK}` });
    Object.defineProperty(err, 'constructor', { value: { name: `Bad <${MARK}>` } });
    const v = systemErrorNoticeVariables(err, { id: 'r1', url: `/api/x?token=${MARK}#${MARK}`, routeOptions: {} } as unknown as FastifyRequest);
    expect(v).toMatchObject({ errorType: 'Error', url: '/api/x', errorMessage: "An internal error happened on the server. Reference r1: the server's error log has the details." });
  });

  it('the default SYSTEM_ERROR templates still find every variable they use', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../../modules/notification-delivery/notification-dispatcher.ts', import.meta.url), 'utf8');
    const used = new Set([...src.matchAll(/SYSTEM_ERROR:[^\n]*/g)].flatMap((m) => [...m[0].matchAll(/'(\w+)'\]|\$\{(\w+)\}/g)].map((x) => x[1] ?? x[2])));
    const v = systemErrorNoticeVariables(new Error('x'), { id: 'r', url: '/a', routeOptions: {} } as unknown as FastifyRequest);
    for (const name of used) expect(Object.keys(v)).toContain(name);
    expect(used.has('errorMessage')).toBe(true);
  });
});

describe('LOG-01: Prisma text summary', () => {
  const validation = [
    '', 'Invalid `prisma.user.findMany()` invocation in',
    'C:\\Program Files\\FMS\\api\\dist\\modules\\users\\user.service.js:42:31',
    '  41 ', '→ 42   const users = await prisma.user.findMany({', '        where: {', `          createdAt: "${MARK}"`,
    'Invalid value for argument `createdAt`: input contains invalid characters. Expected ISO-8601 DateTime.',
  ].join('\n');

  it('keeps the call, the location and the argument name; drops the values and the source lines', () => {
    const s = summarizePrismaText(validation);
    expect(s).toBe(`prisma.user.findMany(); at C:\\Program Files\\FMS\\api\\dist\\modules\\users\\user.service.js:42:31; argument createdAt; [${PRISMA_TEXT_WITHHELD}]`);
  });

  it('a raw query and a connector error give their database code only', () => {
    expect(summarizePrismaText(`Invalid \`prisma.$queryRawUnsafe()\` invocation:\nRaw query failed. Code: \`22P02\`. Message: \`invalid input syntax for type uuid: "${MARK}"\``))
      .toBe(`prisma.$queryRawUnsafe(); database code 22P02; [${PRISMA_TEXT_WITHHELD}]`);
    expect(summarizePrismaText(`Error occurred during query execution:\nConnectorError(ConnectorError { kind: QueryError(PostgresError { code: "22003", message: "value \\"${MARK}\\" is out of range for type integer" }) })`))
      .toBe(`database code 22003; [${PRISMA_TEXT_WITHHELD}]`);
  });

  it('a [prisma] event: a request error is summarized, a connection message is kept', () => {
    expect(prismaEventTextForLog(validation)).not.toContain(MARK);
    expect(prismaEventTextForLog('Error in PostgreSQL connection: Error { kind: Closed, cause: None }')).toBe('Error in PostgreSQL connection: Error { kind: Closed, cause: None }');
  });

  it('a known request error keeps its P-code and the name fields of meta, never a meta message', () => {
    const err = Object.assign(new Error(`Invalid \`prisma.user.create()\` invocation in\nC:\\a\\b.js:1:2\nUnique constraint failed on the fields: (\`username\`) ${MARK}`), {
      name: 'PrismaClientKnownRequestError', code: 'P2002', meta: { modelName: 'User', target: ['username'], message: MARK, field_name: `x ${MARK}` },
    });
    err.stack = `PrismaClientKnownRequestError: ${err.message}\n    at handle (C:\\node_modules\\x.js:10:5)\n    at C:\\api\\dist\\users.js:42:9`;
    const out = prismaErrorForLog(err);
    expect(out).toMatchObject({ type: 'PrismaClientKnownRequestError', code: 'P2002' });
    expect(out.message).toContain('modelName User');
    expect(out.message).toContain('target username');
    expect(JSON.stringify(out)).not.toContain(MARK);
    expect(out.stack).toContain('at C:\\api\\dist\\users.js:42:9');
  });

  it('an error recognised by its class alone (its `name` left as "Error") is summarized too', () => {
    const PrismaClientValidationError = { PrismaClientValidationError: class extends Error {} }.PrismaClientValidationError;
    const err = new PrismaClientValidationError(`Invalid \`prisma.user.update()\` invocation:\n  data: { fullName: "${MARK}" }`);
    expect(err.name).toBe('Error');
    const out = makeErrSerializer(pino.stdSerializers.err as never)(err) as { type: string; message: string };
    expect(out.type).toBe('PrismaClientValidationError');
    expect(out.message).toBe(`prisma.user.update(); [${PRISMA_TEXT_WITHHELD}]`);
  });

  it('an initialization error keeps its text (host and account, no request values)', () => {
    const serialize = makeErrSerializer(pino.stdSerializers.err as never);
    const init = Object.assign(new Error("Can't reach database server at `localhost:5433`"), { name: 'PrismaClientInitializationError' });
    expect((serialize(init) as { message: string }).message).toBe("Can't reach database server at `localhost:5433`");
  });
});
