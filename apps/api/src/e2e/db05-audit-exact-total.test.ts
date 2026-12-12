/**
 * DB-05 (security audit 2026-12-10): GET /api/audit?exactTotal=true counted the
 * whole matching trail with the database time limits LIFTED (7.8 s and 3.6 GB
 * read per request at one year), for any AUDIT_READ role. Ten at once held the
 * 10-connection pool and everyone else got 503.
 *
 * Now: only a role that may export the Audit Trail (AUDIT_EXPORT, or SUPER_ADMIN)
 * may ask for it, and the count runs under the statement limit.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { type FastifyInstance } from 'fastify';
import { buildApp, authGet } from './test-helper.js';
import { cleanupAll, runSuffix, createRole, createUser, deleteUsers, deleteRoles, login } from './support/owned-fixtures.js';

// Pass-through spies: the list must never lift the time limits for its count.
const lifted = vi.hoisted(() => ({ calls: 0 }));
vi.mock('../lib/query-timeouts.js', async (orig) => {
  const real = await orig<typeof import('../lib/query-timeouts.js')>();
  return {
    ...real,
    readWithoutQueryTimeouts: (q: any) => { lifted.calls++; return real.readWithoutQueryTimeouts(q); },
    withoutQueryTimeouts: (...q: any[]) => { lifted.calls++; return (real.withoutQueryTimeouts as any)(...q); },
    liftQueryTimeouts: (tx: any) => { lifted.calls++; return real.liftQueryTimeouts(tx); },
  };
});

const SFX = runSuffix();
const PW = 'Db05@Count123';
const R_READ = `DB05R${SFX}`.slice(0, 20);
const R_EXPORT = `DB05X${SFX}`.slice(0, 20);
const userIds: string[] = [];
let app: FastifyInstance;
let readTok = ''; let exportTok = ''; let saTok = '';

const user = async (tag: string, role: string) => {
  const username = `db05_${tag}_${SFX}`.toLowerCase();
  userIds.push(await createUser(username, role, PW));
  return login(app, username, PW);
};

beforeAll(async () => {
  await createRole(R_READ, ['AUDIT_READ']);
  await createRole(R_EXPORT, ['AUDIT_READ', 'AUDIT_EXPORT']);
  app = await buildApp();
  readTok = await user('rd', R_READ);
  exportTok = await user('ex', R_EXPORT);
  saTok = await user('sa', 'SUPER_ADMIN');
}, 60_000);

afterAll(async () => {
  await cleanupAll([
    ['close app', async () => { await app?.close(); }],
    ['users', () => deleteUsers(userIds)],
    ['roles', () => deleteRoles([R_READ, R_EXPORT])],
  ]);
}, 60_000);

const LIST = '/api/audit?period=all&limit=1';

describe('DB-05: the exact audit count is for Audit Trail exporters only, under the time limit', () => {
  it('a role that can read but not export the trail is refused the exact count (403), keeps the capped list', async () => {
    const exact = await authGet(app, `${LIST}&exactTotal=true`, readTok);
    expect(exact.statusCode).toBe(403);
    expect(exact.json()).toMatchObject({ error: 'EXACT_TOTAL_EXPORT_ONLY' });
    const capped = await authGet(app, LIST, readTok);
    expect(capped.statusCode).toBe(200);
    expect(typeof capped.json().total).toBe('number');
  });

  it('an exporter and a Super Admin get the exact count, and the time limits are never lifted for it', async () => {
    lifted.calls = 0;
    for (const tok of [exportTok, saTok]) {
      // A distinct filter per caller: the count is cached for 60 s per filter.
      const res = await authGet(app, `${LIST}&exactTotal=true&search=db05-${tok === saTok ? 'sa' : 'ex'}-${SFX}`, tok);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ totalCapped: false });
      expect(typeof res.json().total).toBe('number');
    }
    expect(lifted.calls).toBe(0);
  });
});
