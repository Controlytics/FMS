/**
 * GET /api/audit pages over a TOTAL order (2026-12-02).
 *
 * The list sorted by one column only (timestamp / action / userId / userRole).
 * Rows tie on every one of them - written in the same millisecond, of one action,
 * by one user, of one role - and Postgres returns tied rows in no fixed order, so
 * LIMIT/OFFSET paging (the page, and the export, which reads 200 rows at a time)
 * could show a row on two pages and never show another. The order is now
 * column, chain_position, id (auditListOrderBy).
 *
 * Fixture: rows of this file's own user that tie on ALL four columns at once.
 * They are read in pages of 3 for every sort column and direction; the pages
 * must hold each row exactly once, in the order they were written (chain order;
 * reversed for desc).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../../e2e/test-helper.js';
import { prisma } from '../../../lib/prisma.js';
import { auditLog } from '../../../lib/audit.js';
import { auditListOrderBy } from '../routes.js';
import { runSuffix, createUser, login, deleteUsers, cleanupAll } from '../../../e2e/support/owned-fixtures.js';

const SUF = runSuffix();
const SA = `alt_sa_${SUF}`.toLowerCase();
const SA_PW = 'AuditOrder@2026x';
const MARK = `alt_mark_${SUF}`.toLowerCase();
const N = 11;
const PAGE = 3;

let app: FastifyInstance;
let token = '';
const userIds: string[] = [];
/** The fixture rows' ids in the order they were written (chain_position ascending). */
let written: string[] = [];

beforeAll(async () => {
  app = await buildApp();
  userIds.push(await createUser(SA, 'SUPER_ADMIN', SA_PW));
  token = await login(app, SA, SA_PW);
  // One timestamp, one action, one user, one role: a tie on every sortable column.
  const at = new Date(Date.now() - 60_000);
  for (let i = 0; i < N; i++) {
    await auditLog({ userId: MARK, userRole: 'OPERATOR', action: 'CONFIG_CHANGED', targetType: 'alt', targetId: `t${i}`, afterValue: { i }, timestamp: at });
  }
  const rows = await prisma.auditTrail.findMany({ where: { userId: MARK }, orderBy: { chainPosition: 'asc' }, select: { id: true, timestamp: true } });
  written = rows.map((r) => r.id);
  expect(written).toHaveLength(N);
  expect(new Set(rows.map((r) => r.timestamp.getTime())).size).toBe(1);
});

afterAll(async () => {
  await cleanupAll([
    ['users', () => deleteUsers(userIds)],
    ['app', () => app?.close()],
  ]);
});

async function readAllPages(sortBy: string, sortOrder: 'asc' | 'desc'): Promise<string[]> {
  const ids: string[] = [];
  for (let page = 1; page <= Math.ceil(N / PAGE) + 1; page++) {
    const res = await app.inject({
      method: 'GET',
      url: `/api/audit?userId=${MARK}&sortBy=${sortBy}&sortOrder=${sortOrder}&page=${page}&limit=${PAGE}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.total).toBe(N);
    ids.push(...body.data.map((r: { id: string }) => r.id));
  }
  return ids;
}

describe('GET /api/audit paging over rows that tie on the sort column', () => {
  for (const sortBy of ['timestamp', 'action', 'userId', 'userRole']) {
    for (const sortOrder of ['asc', 'desc'] as const) {
      it(`sortBy=${sortBy} ${sortOrder}: every row exactly once across the pages, in write order`, async () => {
        const ids = await readAllPages(sortBy, sortOrder);
        expect(ids).toHaveLength(N); // no repeats, no gaps (the extra page is empty)
        expect(new Set(ids).size).toBe(N);
        expect(ids).toEqual(sortOrder === 'asc' ? written : [...written].reverse());
      });
    }
  }
});

describe('auditListOrderBy', () => {
  it('is the chosen column, then chain_position, then id - all in the chosen direction', () => {
    expect(auditListOrderBy('userRole', 'desc')).toEqual([{ userRole: 'desc' }, { chainPosition: 'desc' }, { id: 'desc' }]);
    expect(auditListOrderBy('timestamp', 'asc')).toEqual([{ timestamp: 'asc' }, { chainPosition: 'asc' }, { id: 'asc' }]);
  });
});
