import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp, loginAs } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import { deleteUsers, runSuffix } from './support/owned-fixtures.js';

// VAPT-5 (2026-08-18): an input that passed the schema's max-length check
// overflowed a DB column AFTER server-side sanitization *escaped* the HTML
// (`<script>` -> `&lt;script&gt;`, +12 chars). Prisma raised P2000 and the
// catch-all echoed err.message when NODE_ENV=development — leaking the absolute
// source path + a code snippet (CWE-209). The global handler maps P2000 to a
// clean 400 VALUE_TOO_LONG and never surfaces raw Prisma text
// (lib/__tests__/error-handler.test.ts pins that mapping).
//
// Since 2026-12-15 (DECISIONS #83) text is stored exactly as typed, so the same
// request no longer grows on its way to the column: it is accepted and stored
// unchanged. A name over the limit is refused by validation, still without
// Prisma internals.

// The test DB's User ID rule is 6 upper-case letters + numbers: a letter, a digit, then the run's suffix.
const S = runSuffix();
const NAME_OK = `V5${S}`.slice(0, 6);
const NAME_LONG = `Q5${S}`.slice(0, 6);
const created: string[] = [];
let app: FastifyInstance;
let token: string;
beforeAll(async () => { app = await buildApp(); token = await loginAs(app); });
afterAll(async () => { await deleteUsers(created); await app.close(); });

const create = (username: string, fullName: string) => app.inject({
  method: 'POST',
  url: '/api/users',
  headers: { authorization: `Bearer ${token}` },
  payload: {
    username, fullName, role: 'TEST_READONLY',
    password: 'Pentest@12345', confirmPassword: 'Pentest@12345', department: 'Security',
  },
});

describe('VAPT-5 — Prisma errors do not leak internals', () => {
  it('a 90-character name full of & < > is stored exactly as typed (it used to overflow after escaping)', async () => {
    const fullName = '&'.repeat(10) + '<'.repeat(10) + '>'.repeat(10) + 'x'.repeat(60);
    const res = await create(NAME_OK, fullName);
    expect(res.statusCode).toBe(201);
    const row = await prisma.user.findFirst({ where: { username: { equals: NAME_OK, mode: 'insensitive' } }, select: { id: true, fullName: true } });
    if (row) created.push(row.id);
    expect(row?.fullName).toBe(fullName);
  });

  it('a name over the limit is refused by validation, with no Prisma internals in the answer', async () => {
    const res = await create(NAME_LONG, 'x'.repeat(101));
    expect(res.statusCode).toBe(400);
    expect(res.body).toMatch(/fullName/); // refused for the NAME, not for the User ID
    expect(res.body).not.toMatch(/prisma\./i);
    expect(res.body).not.toMatch(/\.ts:\d+/);
    expect(res.body).not.toMatch(/user\.repository/);
    expect(await prisma.user.count({ where: { username: { equals: NAME_LONG, mode: 'insensitive' } } })).toBe(0);
  });
});
