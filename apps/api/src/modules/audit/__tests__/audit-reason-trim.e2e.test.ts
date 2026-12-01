/**
 * Audit edit / redact / delete reasons are measured AFTER trimming (2026-12-01,
 * operator: "wherever remarks and reason was there, all should be mandatory").
 *
 * The five routes declared `minLength: 5`, which AJV checks on the raw string,
 * so five spaces passed and were written to the audit trail as the reason. The
 * rule is now requireRemark (kind changeReason, max 500), applied before the row
 * lookup and the re-auth gate (D03-09): a refused reason costs no password and
 * writes no REAUTH_* row. Every call sends the CORRECT password, so a check that
 * ran after the gate would show up as a REAUTH_SUCCESS row here.
 *
 * A valid reason is stored trimmed, the SAME string in the meta row and (redact)
 * in redaction_reason, so the redacted row still verifies against its record.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../../e2e/test-helper.js';
import { prisma } from '../../../lib/prisma.js';
import { auditLog } from '../../../lib/audit.js';
import { runSuffix, createUser, login, deleteUsers, cleanupAll } from '../../../e2e/support/owned-fixtures.js';

const SUF = runSuffix();
const SA = `art_sa_${SUF}`.toLowerCase();
const SA_PW = 'AuditTrim@2026x';
const MARK = `art_mark_${SUF}`.toLowerCase();

let app: FastifyInstance;
let token = '';
const userIds: string[] = [];

const send = (method: 'POST' | 'PUT' | 'DELETE', url: string, payload: Record<string, unknown>) =>
  app.inject({ method, url, headers: { authorization: `Bearer ${token}`, 'x-reauth-password': SA_PW }, payload });
const signatures = (since: Date) => prisma.auditTrail.count({
  where: { userId: SA, timestamp: { gte: since }, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } },
});
const metaRows = (since: Date) => prisma.auditTrail.count({
  where: { userId: SA, timestamp: { gte: since }, action: { startsWith: 'AUDIT_RECORD' } },
});
const row = () => auditLog({ userId: MARK, userRole: 'OPERATOR', action: 'CONFIG_CHANGED', targetType: 'art', afterValue: { probe: true } });

beforeAll(async () => {
  app = await buildApp();
  userIds.push(await createUser(SA, 'SUPER_ADMIN', SA_PW));
  token = await login(app, SA, SA_PW);
});

afterAll(async () => {
  await cleanupAll([
    ['users', () => deleteUsers(userIds)],
    ['app', () => app?.close()],
  ]);
});

/** Each route, called with a given reason against fresh target rows. */
const ROUTES: Array<{ name: string; call: (reason: unknown) => Promise<{ statusCode: number; body: string }> }> = [
  { name: 'PUT /api/audit/:id', call: async (reason) => send('PUT', `/api/audit/${await row()}`, { reason, signatureMeaning: 'edited by the trim test' }) },
  { name: 'POST /api/audit/:id/redact', call: async (reason) => send('POST', `/api/audit/${await row()}/redact`, { reason }) },
  { name: 'POST /api/audit/bulk-redact', call: async (reason) => send('POST', '/api/audit/bulk-redact', { ids: [await row(), await row()], reason }) },
  { name: 'DELETE /api/audit/:id', call: async (reason) => send('DELETE', `/api/audit/${await row()}`, { reason }) },
  { name: 'POST /api/audit/bulk-delete', call: async (reason) => send('POST', '/api/audit/bulk-delete', { ids: [await row(), await row()], reason }) },
];

describe('audit change reasons are trimmed before the >= 5 rule, and before the signature', () => {
  for (const r of ROUTES) {
    it(`${r.name}: five spaces, a padded 4-character reason and a blank reason are 400 REMARKS_REQUIRED — unsigned, nothing written`, async () => {
      for (const bad of ['     ', '   abcd   ', '']) {
        const since = new Date();
        const res = await r.call(bad);
        expect(res.statusCode, `${JSON.stringify(bad)}: ${res.body}`).toBe(400);
        expect(JSON.parse(res.body).error).toBe('REMARKS_REQUIRED');
        expect(await signatures(since)).toBe(0);
        expect(await metaRows(since)).toBe(0);
      }
    });

    it(`${r.name}: a missing reason is refused by the schema — unsigned`, async () => {
      const since = new Date();
      const res = await r.call(undefined);
      expect(res.statusCode, res.body).toBe(400);
      expect(await signatures(since)).toBe(0);
    });

    it(`${r.name}: over 500 characters is 400 REMARKS_TOO_LONG — unsigned`, async () => {
      const since = new Date();
      const res = await r.call('x'.repeat(501));
      expect(res.statusCode, res.body).toBe(400);
      expect(await signatures(since)).toBe(0);
    });
  }

  it('a padded valid reason is signed once and stored TRIMMED on the meta row (edit)', async () => {
    const since = new Date();
    const target = await row();
    const res = await send('PUT', `/api/audit/${target}`, { reason: '   Correct the mis-keyed name   ', signatureMeaning: 'trim test edit' });
    expect(res.statusCode, res.body).toBe(200);
    expect(await prisma.auditTrail.count({ where: { userId: SA, timestamp: { gte: since }, action: 'REAUTH_SUCCESS' } })).toBe(1);
    const meta = await prisma.auditTrail.findFirst({ where: { action: 'AUDIT_RECORD_UPDATED', targetId: target } });
    expect(meta?.reason).toBe('Correct the mis-keyed name');
  });

  it('a padded valid reason on redact is trimmed everywhere it is written, so the row still verifies', async () => {
    const target = await row();
    const res = await send('POST', `/api/audit/${target}/redact`, { reason: '  Personal data entered  ' });
    expect(res.statusCode, res.body).toBe(200);
    const redacted = await prisma.auditTrail.findUnique({ where: { id: target } });
    expect(redacted?.redactionReason).toBe('Personal data entered');
    const meta = await prisma.auditTrail.findFirst({ where: { action: 'AUDIT_RECORD_REDACTED', targetId: target } });
    expect(meta?.reason).toBe('Personal data entered');
    expect((meta?.beforeValue as any)?.redactionReason).toBe('Personal data entered');
    // verifyRedactedRow compares the row with its redaction record field by field.
    const detail = await app.inject({ method: 'GET', url: `/api/audit/${target}`, headers: { authorization: `Bearer ${token}` } });
    expect(detail.statusCode, detail.body).toBe(200);
    expect(JSON.parse(detail.body).integrityValid).toBe(true);
  });

  it('a padded valid reason on bulk delete is stored trimmed on the meta row', async () => {
    const since = new Date();
    const ids = [await row(), await row()];
    const res = await send('POST', '/api/audit/bulk-delete', { ids, reason: '\tDuplicate test entries\n' });
    expect(res.statusCode, res.body).toBe(200);
    const meta = await prisma.auditTrail.findFirst({ where: { action: 'AUDIT_RECORDS_BULK_DELETED', userId: SA, timestamp: { gte: since } } });
    expect(meta?.reason).toBe('Duplicate test entries');
  });
});

describe('GET /api/audit search matches the reason column', () => {
  it('finds a row by text that exists only in its reason', async () => {
    const needle = `artneedle${SUF}`.toLowerCase();
    const id = await auditLog({ userId: MARK, userRole: 'OPERATOR', action: 'CONFIG_CHANGED', targetType: 'art', afterValue: { probe: true }, reason: `typed ${needle} remark` });
    const res = await app.inject({ method: 'GET', url: `/api/audit?search=${needle}&limit=10`, headers: { authorization: `Bearer ${token}` } });
    expect(res.statusCode, res.body).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.data.map((r: any) => r.id)).toContain(id);
    expect(body.data.find((r: any) => r.id === id)?.reason).toBe(`typed ${needle} remark`);
  });
});
