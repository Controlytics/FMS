/**
 * F-24 (2026-12-02): one lock order for every change to the audit trail - the
 * audit-chain advisory lock FIRST, then audit_trail rows or the table.
 *
 * Hard delete (and edit) took the chain lock in auditLog and then needed the
 * table (`ALTER TABLE audit_trail DISABLE TRIGGER`); redact locked its rows
 * (`FOR UPDATE`, `UPDATE`) and only then waited for the chain lock - opposite
 * orders, so a redact and a hard delete at the same moment could deadlock.
 *
 * Observed on the statements the API actually sends (Prisma query events, in
 * order): inside the redact's transaction the chain lock is taken before the
 * row is locked. A deadlock itself is timing-dependent; the ORDER is not.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Prisma } from '@prisma/client';
import { buildApp } from '../../../e2e/test-helper.js';
import { prisma } from '../../../lib/prisma.js';
import { auditLog } from '../../../lib/audit.js';
import { runSuffix, createUser, login, deleteUsers, cleanupAll } from '../../../e2e/support/owned-fixtures.js';

const SUF = runSuffix();
const SA = `alo_sa_${SUF}`.toLowerCase();
const SA_PW = 'AuditLock@2026x';
const MARK = `alo_mark_${SUF}`.toLowerCase();

let app: FastifyInstance;
let token = '';
const userIds: string[] = [];
let recording: string[] | null = null;

beforeAll(async () => {
  app = await buildApp();
  userIds.push(await createUser(SA, 'SUPER_ADMIN', SA_PW));
  token = await login(app, SA, SA_PW);
  // The suite's client emits query events outside production (lib/prisma.ts).
  prisma.$on('query' as never, (e: Prisma.QueryEvent) => { recording?.push(e.query); });
});

afterAll(async () => {
  recording = null;
  await cleanupAll([
    ['users', () => deleteUsers(userIds)],
    ['app', () => app?.close()],
  ]);
});

const row = () => auditLog({ userId: MARK, userRole: 'OPERATOR', action: 'CONFIG_CHANGED', targetType: 'alo', afterValue: { probe: true } });
const send = (url: string, payload: Record<string, unknown>) =>
  app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${token}`, 'x-reauth-password': SA_PW }, payload });

/** The statements of the transaction that locks audit_trail rows FOR UPDATE, from its BEGIN. */
function lockingTransaction(sql: string[]): string[] {
  const forUpdate = sql.findIndex((q) => /FROM audit_trail WHERE id/.test(q) && /FOR UPDATE/.test(q));
  expect(forUpdate, 'the redact never locked its row').toBeGreaterThan(-1);
  let begin = forUpdate;
  while (begin > 0 && !/^BEGIN/i.test(sql[begin].trim())) begin--;
  expect(sql[begin].trim().toUpperCase().startsWith('BEGIN'), 'no BEGIN before the row lock').toBe(true);
  return sql.slice(begin, forUpdate + 1);
}

describe('redact takes the audit-chain lock before it locks any audit_trail row', () => {
  it.each([
    ['POST /api/audit/:id/redact', async () => send(`/api/audit/${await row()}/redact`, { reason: 'Lock order check' })],
    ['POST /api/audit/bulk-redact', async () => send('/api/audit/bulk-redact', { ids: [await row(), await row()], reason: 'Lock order check' })],
  ])('%s', async (_name, call) => {
    recording = [];
    const res = await call();
    const sql = recording;
    recording = null;
    expect(res.statusCode, res.body).toBe(200);
    const tx = lockingTransaction(sql);
    const chainLockAt = tx.findIndex((q) => /pg_advisory_xact_lock/.test(q));
    expect(chainLockAt, `no chain lock before the row lock in:\n${tx.join('\n')}`).toBeGreaterThan(0);
    expect(chainLockAt).toBeLessThan(tx.length - 1);
  });
});
