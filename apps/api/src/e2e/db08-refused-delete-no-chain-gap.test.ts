/**
 * DB-08 (security audit 2026-12-10): a refused delete uses up no audit chain
 * position.
 *
 * `audit_trail.chain_position` comes from a sequence. The Super Admin console
 * wrote its MANUAL_RECORD_DELETED row BEFORE the delete, so deleting a PM visit
 * that has an execution (a RESTRICT reference) rolled the row back but kept its
 * number used, and verify-chain reported "Gap between 684 and 686: interior row
 * deletion detected" though nothing had been deleted. The delete now runs first
 * and the audit row is written last (lib/__tests__/audit-row-last.test.ts holds
 * every other site to the same order).
 *
 * The check: every number handed out during the request belongs to a committed
 * row (the signature's REAUTH_SUCCESS row among them). Since part 2 (same day)
 * positions come from audit_chain_head, which a rollback also gives back
 * (e2e/db08p2-rolled-back-audit-no-gap.test.ts); this still holds the console
 * to writing its record last.
 *
 * DB-12 (operator 2026-12-12, "Refuse them"): a visit with an execution record is
 * now refused by the history check (409 HAS_HISTORY) before the signature, and
 * again inside the transaction. To still reach the two refusals this file is
 * about, the checks are made blind: the pre-signature one only (the refusal then
 * comes inside the signed transaction), or both (the database's own RESTRICT
 * refuses the delete, as on 2026-12-10).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';

const blind = vi.hoisted(() => ({ mode: 'none' as 'none' | 'pre' | 'all' }));
vi.mock('../lib/history-links.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/history-links.js')>();
  const { prisma: client } = await import('../lib/prisma.js');
  return {
    ...actual,
    assertNoHistoryLinks: async (...args: Parameters<typeof actual.assertNoHistoryLinks>) => {
      const preSignature = args[3] === undefined || args[3] === client;
      if (blind.mode === 'all' || (blind.mode === 'pre' && preSignature)) return undefined;
      return actual.assertNoHistoryLinks(...args);
    },
  };
});
import { buildApp } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import { dateRangeGuard } from '../lib/date-range-guard.js';
import { verifyAuditChain } from '../lib/audit-verify.js';
import superAdminRoutes from '../modules/super-admin/routes.js';
import { runSuffix, createUser, login, deleteUsers, cleanupAll } from './support/owned-fixtures.js';
import { FoFixture } from '../modules/filter-operations/__tests__/support/fo-fixtures.js';

const SUF = runSuffix();
const SA = `db08_sa_${SUF}`.toLowerCase();
const PW = 'Db08Sa@2026xY';
const REASON = 'DB-08 refused delete probe';
let app: FastifyInstance;
let token = '';
const userIds: string[] = [];
const fx = new FoFixture('DB08');
let entryId = '';
let executionId = '';

/** The last chain position handed out by a committed write (audit_chain_head, DB-08 part 2). */
async function lastHandedOut(): Promise<bigint> {
  const [r] = await prisma.$queryRaw<Array<{ p: bigint }>>`
    SELECT last_position AS p FROM audit_chain_head WHERE id = 1
  `;
  return BigInt(r.p);
}

/** Committed rows holding a number in (from, to]. */
const committedIn = (from: bigint, to: bigint) => prisma.auditTrail.count({ where: { chainPosition: { gt: from, lte: to } } });

const deleteEntry = () => app.inject({
  method: 'DELETE',
  url: `/api/super-admin/data/pm-entries/${entryId}`,
  headers: { authorization: `Bearer ${token}`, 'x-reauth-password': PW },
  payload: { _changeReason: REASON },
});

beforeAll(async () => {
  app = await buildApp([
    { prefix: '/api/super-admin', plugin: async (a) => { a.addHook('preHandler', dateRangeGuard); await a.register(superAdminRoutes); } },
  ]);
  userIds.push(await createUser(SA, 'SUPER_ADMIN', PW));
  token = await login(app, SA, PW);
  const ahu = await fx.node('AHU', 'PMAHU');
  ({ entryId } = await fx.overduePm(ahu, userIds[0]));
  // The visit has been performed: pm_executions references it (RESTRICT).
  executionId = (await prisma.pmExecution.create({ data: { scheduleEntryId: entryId, entityId: ahu } })).id;
});

afterEach(() => { blind.mode = 'none'; });

afterAll(async () => {
  await cleanupAll([
    ['execution', () => prisma.pmExecution.deleteMany({ where: { id: executionId } })],
    ['fixture', () => fx.cleanup()],
    ['users', () => deleteUsers(userIds)],
    ['app', () => app?.close()],
  ]);
});

describe('DB-08: a console delete the database refuses leaves no gap in the audit chain', () => {
  it('DB-12: refused before the signature (409 HAS_HISTORY): no chain position used at all', async () => {
    const before = await lastHandedOut();
    const res = await deleteEntry();
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: 'HAS_HISTORY', blockers: { pmExecutions: 1 } });
    expect(await lastHandedOut()).toBe(before);
    expect(await prisma.pmScheduleEntry.findUnique({ where: { id: entryId } })).not.toBeNull();
  });

  it('refused by the history check INSIDE the signed transaction: nothing changed, no gap', async () => {
    blind.mode = 'pre';
    const before = await lastHandedOut();
    const res = await deleteEntry();
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('HAS_HISTORY');
    expect(await prisma.pmScheduleEntry.findUnique({ where: { id: entryId } })).not.toBeNull();
    expect(await prisma.auditTrail.count({ where: { action: 'MANUAL_RECORD_DELETED', targetId: entryId } })).toBe(0);

    const after = await lastHandedOut();
    expect(after).toBeGreaterThan(before); // the signature's REAUTH_SUCCESS row
    expect(await committedIn(before, after)).toBe(Number(after - before));
  });

  it('refused by the database (both checks blind): changes nothing, writes no deletion record and uses up no chain position', async () => {
    blind.mode = 'all';
    const before = await lastHandedOut();
    const res = await deleteEntry();
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('DELETE_FAILED');
    expect(await prisma.pmScheduleEntry.findUnique({ where: { id: entryId } })).not.toBeNull();
    expect(await prisma.auditTrail.count({ where: { action: 'MANUAL_RECORD_DELETED', targetId: entryId } })).toBe(0);

    const after = await lastHandedOut();
    expect(after).toBeGreaterThan(before); // the signature's REAUTH_SUCCESS row
    expect(await committedIn(before, after)).toBe(Number(after - before));
    const res2 = await verifyAuditChain({ fromPosition: Number(before), toPosition: Number(after) });
    expect(res2.anomalies.filter((a) => a.kind === 'CHAIN_POSITION_GAP')).toEqual([]);
  });

  it('control: once the execution is gone the delete commits with its record of the deleted visit, and still no gap', async () => {
    await prisma.pmExecution.delete({ where: { id: executionId } });
    const row = await prisma.pmScheduleEntry.findUniqueOrThrow({ where: { id: entryId } });
    const before = await lastHandedOut();
    const res = await deleteEntry();
    expect(res.statusCode).toBe(200);
    expect(await prisma.pmScheduleEntry.findUnique({ where: { id: entryId } })).toBeNull();
    const audit = await prisma.auditTrail.findFirstOrThrow({ where: { action: 'MANUAL_RECORD_DELETED', targetId: entryId } });
    expect(audit.beforeValue).toMatchObject({ id: row.id, scheduleId: row.scheduleId });

    const after = await lastHandedOut();
    expect(await committedIn(before, after)).toBe(Number(after - before));
  });
});
