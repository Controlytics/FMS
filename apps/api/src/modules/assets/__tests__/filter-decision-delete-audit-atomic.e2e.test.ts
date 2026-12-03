/**
 * No filter decision or filter delete commits without its audit rows (2026-12-03,
 * the audit-in-transaction sweep; same class as audit-in-transaction.e2e.test.ts).
 *
 *  - reviewFilters / approveFilters / rejectFilters flipped the whole batch with one
 *    updateMany and THEN wrote one audit row per filter, each on its own: a failed
 *    write left decided filters with no (or only part of their) §11 record. The
 *    flip and the rows now share a transaction per chunk of DECISION_CHUNK_SIZE
 *    (100) filters — here the SECOND filter's row fails, and the first filter's
 *    row and both status flips must roll back; a 250-filter batch failing in its
 *    2nd chunk keeps chunk 1 (with its rows) and leaves chunks 2 and 3 untouched.
 *  - filterService.softDelete wrote its RFID cascade rows in-transaction but the
 *    ASSET_DELETED row after the commit: a failed write left a deleted filter (and
 *    its released tag) with no record of the delete itself.
 *
 * Against the real database: only the named audit write fails, every other call
 * goes to the real auditLog (chain lock included). A control per write shows the
 * same call committing with exactly its audit rows.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';

const fail = vi.hoisted(() => ({ when: null as null | ((entry: { action: string; targetId?: string | null }) => boolean) }));
vi.mock('../../../lib/audit.js', async (orig) => {
  const real = await orig<typeof import('../../../lib/audit.js')>();
  return {
    ...real,
    auditLog: (entry: Parameters<typeof real.auditLog>[0], tx?: Parameters<typeof real.auditLog>[1]) =>
      fail.when?.(entry) ? Promise.reject(new Error(`simulated: the ${entry.action} audit write failed`)) : real.auditLog(entry, tx),
  };
});

import { prisma } from '../../../lib/prisma.js';
import { FoFixture } from '../../filter-operations/__tests__/support/fo-fixtures.js';
import { reviewFilters, approveFilters, rejectFilters, DECISION_CHUNK_SIZE } from '../filter-approval.service.js';
import { filterService } from '../services/filter.service.js';

const fx = new FoFixture('FDAT');
let sa: { id: string; username: string };
let ahuId = '';
const created: string[] = [];
const ctx = () => ({ userId: sa.username, userSub: sa.id, userRole: 'SUPER_ADMIN', ipAddress: '127.0.0.1', userAgent: 'vitest', sessionId: 'fdat' });

const DECISION_FIELDS = {
  approvalStatus: true,
  reviewedBy: true, reviewedAt: true, reviewRemarks: true,
  approvedBy: true, approvedAt: true, approvalRemarks: true,
  rejectedBy: true, rejectedAt: true, rejectionRemarks: true,
} as const;
const decisionState = (ids: string[]) =>
  prisma.assetInstance.findMany({ where: { id: { in: ids } }, select: { id: true, ...DECISION_FIELDS }, orderBy: { id: 'asc' } });
const auditCount = (action: string, ids: string[]) => prisma.auditTrail.count({ where: { action, targetId: { in: ids } } });

/** The batch fails at its SECOND filter's audit row: nothing of the batch may remain. */
async function expectBatchUntouched(ids: string[], action: string, call: () => Promise<unknown>) {
  const before = await decisionState(ids);
  fail.when = (e) => e.action === action && e.targetId === ids[1];
  try {
    await expect(call()).rejects.toThrow(`simulated: the ${action} audit write failed`);
  } finally {
    fail.when = null;
  }
  expect(await decisionState(ids)).toEqual(before);
  expect(await auditCount(action, ids)).toBe(0);
}

beforeAll(async () => {
  sa = await fx.user('sa', 'SUPER_ADMIN');
  const block = await fx.node('BLOCK', 'B');
  ahuId = await fx.node('AHU', 'AHU', block);
}, 60_000);
afterEach(() => { fail.when = null; });
afterAll(async () => {
  fail.when = null;
  const ids = [...fx.filterIds, ...created];
  // The QNNs minted after each decision (a notification, not the record).
  await prisma.qualityNotification.deleteMany({ where: { pmScheduleEntryId: { in: ids } } });
  for (const id of ids) {
    await prisma.notification.deleteMany({ where: { type: 'PM_SCHEDULE_QNN', metadata: { path: ['filterId'], equals: id } } });
  }
  await fx.cleanup({ filterIds: created });
}, 60_000);

describe('filter review / approve / reject: status flip + one row per filter, one transaction', () => {
  it('review', async () => {
    const ids = [await fx.filter('R1', ahuId, null, { approvalStatus: 'PENDING_REVIEW' }), await fx.filter('R2', ahuId, null, { approvalStatus: 'PENDING_REVIEW' })];
    await expectBatchUntouched(ids, 'FILTER_REVIEWED', () => reviewFilters(ctx(), ids, 'Reviewed and fine'));

    await reviewFilters(ctx(), ids, 'Reviewed and fine');
    expect((await decisionState(ids)).map((r) => r.approvalStatus)).toEqual(['PENDING_APPROVAL', 'PENDING_APPROVAL']);
    for (const id of ids) expect(await auditCount('FILTER_REVIEWED', [id])).toBe(1);
  });

  it('approve', async () => {
    const ids = [await fx.filter('A1', ahuId, null, { approvalStatus: 'PENDING_APPROVAL' }), await fx.filter('A2', ahuId, null, { approvalStatus: 'PENDING_APPROVAL' })];
    await expectBatchUntouched(ids, 'FILTER_APPROVED', () => approveFilters(ctx(), ids, 'Approved for use'));

    await approveFilters(ctx(), ids, 'Approved for use');
    expect((await decisionState(ids)).map((r) => r.approvalStatus)).toEqual(['APPROVED', 'APPROVED']);
    for (const id of ids) expect(await auditCount('FILTER_APPROVED', [id])).toBe(1);
  });

  it('reject (one at review, one at approval)', async () => {
    const ids = [await fx.filter('J1', ahuId, null, { approvalStatus: 'PENDING_REVIEW' }), await fx.filter('J2', ahuId, null, { approvalStatus: 'PENDING_APPROVAL' })];
    await expectBatchUntouched(ids, 'FILTER_REJECTED', () => rejectFilters(ctx(), ids, 'Wrong micron size'));

    await rejectFilters(ctx(), ids, 'Wrong micron size');
    expect((await decisionState(ids)).map((r) => r.approvalStatus)).toEqual(['REJECTED', 'REJECTED']);
    for (const id of ids) expect(await auditCount('FILTER_REJECTED', [id])).toBe(1);
  });
});

describe('a large decision runs in chunks of DECISION_CHUNK_SIZE, one transaction each', () => {
  it('250 filters, audit write fails in chunk 2: chunk 1 committed with its rows, chunks 2 and 3 untouched', async () => {
    expect(DECISION_CHUNK_SIZE).toBe(100);
    const ids: string[] = [];
    for (let i = 0; i < 250; i++) ids.push(await fx.filter(`C${i}`, ahuId, null, { approvalStatus: 'PENDING_REVIEW' }));
    const chunk1 = ids.slice(0, 100);
    const rest = ids.slice(100);
    const rowsPerFilter = async (subset: string[]) => {
      const g = await prisma.auditTrail.groupBy({ by: ['targetId'], where: { action: 'FILTER_REVIEWED', targetId: { in: subset } }, _count: { _all: true } });
      return new Map(g.map((r) => [r.targetId, r._count._all]));
    };

    // Fails half-way through chunk 2 (its first 50 rows are already written in that transaction).
    fail.when = (e) => e.action === 'FILTER_REVIEWED' && e.targetId === ids[150];
    await expect(reviewFilters(ctx(), ids, 'Reviewed in one batch')).rejects.toThrow('simulated: the FILTER_REVIEWED audit write failed');
    fail.when = null;

    const after = new Map((await decisionState(ids)).map((r) => [r.id, r]));
    expect(chunk1.every((id) => after.get(id)!.approvalStatus === 'PENDING_APPROVAL' && after.get(id)!.reviewedBy === sa.id)).toBe(true);
    expect(rest.every((id) => after.get(id)!.approvalStatus === 'PENDING_REVIEW' && after.get(id)!.reviewedBy === null)).toBe(true);
    const chunk1Rows = await rowsPerFilter(chunk1);
    expect(chunk1Rows.size).toBe(100);
    expect([...chunk1Rows.values()].every((n) => n === 1)).toBe(true);
    expect((await rowsPerFilter(rest)).size).toBe(0);
    // No QNN when a chunk fails — as before this change.
    expect(await prisma.qualityNotification.count({ where: { pmScheduleEntryId: { in: ids } } })).toBe(0);

    // What the caller learns, unchanged from before: the same selection is now
    // refused 409 INVALID_STATUS, naming exactly the filters that were decided.
    const retry = await reviewFilters(ctx(), ids, 'Reviewed in one batch').then(() => null, (e) => e);
    expect(retry).toMatchObject({ statusCode: 409, code: 'INVALID_STATUS' });
    expect((retry.details.filters as Array<{ id: string }>).map((f) => f.id).sort()).toEqual([...chunk1].sort());

    // The rest goes through in two chunks (100 + 50): every filter ends with exactly one row.
    const done = await reviewFilters(ctx(), rest, 'Reviewed the remainder');
    expect(done.reviewed).toBe(150);
    expect((await decisionState(ids)).every((r) => r.approvalStatus === 'PENDING_APPROVAL')).toBe(true);
    const all = await rowsPerFilter(ids);
    expect(all.size).toBe(250);
    expect([...all.values()].every((n) => n === 1)).toBe(true);
  }, 180_000);
});

describe('filterService.softDelete: delete + tag release + both audit rows, one transaction', () => {
  async function filterWithTag(label: string) {
    const f = await filterService.create({ name: fx.name(label), ahuId }, ctx());
    created.push(f.id);
    const tag = await prisma.assetIdentifier.create({
      data: { assetId: f.id, identifierType: 'RFID', identifierValue: `E2801170${Date.now().toString(16).toUpperCase().padStart(16, '0')}`, isPrimary: true },
    });
    return { id: f.id, tagId: tag.id };
  }
  const state = async (id: string) => ({
    filter: (await prisma.filter.findUniqueOrThrow({ where: { id } })).isActive,
    instance: (await prisma.assetInstance.findUniqueOrThrow({ where: { id } })).isActive,
    tags: await prisma.assetIdentifier.count({ where: { assetId: id } }),
  });

  it('ASSET_DELETED fails → filter still active, tag still bound, no cascade row either', async () => {
    const { id, tagId } = await filterWithTag('DELFAIL');
    fail.when = (e) => e.action === 'ASSET_DELETED';
    await expect(filterService.softDelete(id, ctx(), { reason: 'Atomic audit test reason' }))
      .rejects.toThrow('simulated: the ASSET_DELETED audit write failed');
    fail.when = null;
    expect(await state(id)).toEqual({ filter: true, instance: true, tags: 1 });
    expect(await auditCount('ASSET_DELETED', [id])).toBe(0);
    expect(await auditCount('ASSET_IDENTIFIER_DELETED', [tagId])).toBe(0);
  });

  it('control: deleted with one ASSET_IDENTIFIER_DELETED then one ASSET_DELETED row', async () => {
    const { id, tagId } = await filterWithTag('DELOK');
    await filterService.softDelete(id, ctx(), { reason: 'Atomic audit test reason' });
    expect(await state(id)).toEqual({ filter: false, instance: false, tags: 0 });
    const rows = await prisma.auditTrail.findMany({
      where: { OR: [{ action: 'ASSET_DELETED', targetId: id }, { action: 'ASSET_IDENTIFIER_DELETED', targetId: tagId }] },
      orderBy: { chainPosition: 'asc' },
    });
    expect(rows.map((r) => r.action)).toEqual(['ASSET_IDENTIFIER_DELETED', 'ASSET_DELETED']);
  });
});
