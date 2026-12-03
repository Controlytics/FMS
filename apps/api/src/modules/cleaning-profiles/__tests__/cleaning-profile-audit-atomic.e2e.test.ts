/**
 * No cleaning-profile change commits without its audit row (2026-12-03, the
 * audit-in-transaction sweep; same class as users/user-change-audit-atomic).
 *
 * update() (archive the edited version, create the next one, move the filter
 * profiles and assignment rules onto it), toggleStatus(), archive() and
 * deleteProfile() used to commit and THEN write the audit row on its own: an
 * audit write that failed left a committed change with no §11 record. Each now
 * writes the row through the change's own transaction.
 *
 * Against the real database: the audit write is made to fail (every other call
 * goes to the real auditLog, chain lock included), and the lineage, its stages,
 * connections and the filter profiles pointing at it must be exactly as before;
 * with the audit working, the same call commits with exactly one audit row.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';

const { failOn } = vi.hoisted(() => ({ failOn: new Set<string>() }));
vi.mock('../../../lib/audit.js', async (orig) => {
  const real = await orig<typeof import('../../../lib/audit.js')>();
  return {
    ...real,
    auditLog: (entry: Parameters<typeof real.auditLog>[0], tx?: Parameters<typeof real.auditLog>[1]) =>
      failOn.has(entry.action) ? Promise.reject(new Error(`simulated: the ${entry.action} audit write failed`)) : real.auditLog(entry, tx),
  };
});

import { prisma } from '../../../lib/prisma.js';
import { FoFixture } from '../../filter-operations/__tests__/support/fo-fixtures.js';
import { createCleaningProfile } from '../../../e2e/support/owned-fixtures.js';
import { CleaningProfileService } from '../cleaning-profile.service.js';

const fx = new FoFixture('CLAT');
const svc = new CleaningProfileService();
const REASON = 'Atomic audit test reason';
let sa: { id: string; username: string };
const ctx = () => ({ userId: sa.username, userSub: sa.id, userRole: 'SUPER_ADMIN', ipAddress: '127.0.0.1', userAgent: 'vitest', sessionId: 'clat' });

/** Every version of the lineage (stages + connections), the filter profiles on it, and every audit row about it. */
const lineageSnapshot = async (lineageId: string, filterProfileIds: string[] = []) => {
  const versions = await prisma.filterCleaningProfile.findMany({
    where: { lineageId }, orderBy: { version: 'asc' },
    include: { stages: { orderBy: { sortOrder: 'asc' } }, connections: { orderBy: { id: 'asc' } } },
  });
  return {
    versions,
    filterProfiles: await prisma.filterProfile.findMany({ where: { id: { in: filterProfileIds } }, orderBy: { id: 'asc' } }),
    audit: await prisma.auditTrail.count({ where: { targetType: 'cleaning_profile', targetId: { in: versions.map((v) => v.id) } } }),
  };
};

async function expectNothingChanges(lineageId: string, filterProfileIds: string[], action: string, call: () => Promise<unknown>) {
  const before = await lineageSnapshot(lineageId, filterProfileIds);
  failOn.add(action);
  try {
    await expect(call()).rejects.toThrow(`simulated: the ${action} audit write failed`);
  } finally {
    failOn.delete(action);
  }
  expect(await lineageSnapshot(lineageId, filterProfileIds)).toEqual(before);
}

const auditCount = (action: string, id: string) => prisma.auditTrail.count({ where: { action, targetType: 'cleaning_profile', targetId: id } });
const lineageOf = async (id: string) => (await prisma.filterCleaningProfile.findUniqueOrThrow({ where: { id } })).lineageId;
async function bareProfile(label: string) {
  const id = await createCleaningProfile(fx.name(label), sa.id);
  fx.cleaningProfileIds.push(id);
  return id;
}

beforeAll(async () => {
  sa = await fx.user('sa', 'SUPER_ADMIN');
}, 60_000);
afterEach(() => { failOn.clear(); });
afterAll(async () => { await fx.cleanup(); }, 60_000);

describe('cleaning-profile writes and their audit rows commit together', () => {
  it('update: archive + next version + filter-profile move roll back with a failed audit', async () => {
    const { cleaningProfileId: id, filterProfileId } = await fx.pipeline({ name: 'UPD', stages: ['WASH_IN', 'WASH_OUT'] }, sa.id);
    const lineageId = await lineageOf(id);

    await expectNothingChanges(lineageId, [filterProfileId], 'UPDATED', () => svc.update(ctx(), id, { name: fx.name('V2') }, REASON));

    const v2 = await svc.update(ctx(), id, { name: fx.name('V2') }, REASON);
    fx.cleaningProfileIds.push(v2.id);
    const after = await lineageSnapshot(lineageId, [filterProfileId]);
    expect(after.versions.map((v) => [v.id, v.status])).toEqual([[id, 'ARCHIVED'], [v2.id, 'ACTIVE']]);
    expect(after.versions[1].stages).toHaveLength(after.versions[0].stages.length);
    expect(after.versions[1].connections).toHaveLength(after.versions[0].connections.length);
    expect(after.filterProfiles[0].cleaningProfileId).toBe(v2.id);
    expect(await auditCount('UPDATED', v2.id)).toBe(1);
  });

  it('toggleStatus', async () => {
    const id = await bareProfile('TOG');
    const lineageId = await lineageOf(id);
    await expectNothingChanges(lineageId, [], 'DEACTIVATED', () => svc.toggleStatus(ctx(), id, REASON));
    await svc.toggleStatus(ctx(), id, REASON);
    expect((await prisma.filterCleaningProfile.findUniqueOrThrow({ where: { id } })).status).toBe('ARCHIVED');
    expect(await auditCount('DEACTIVATED', id)).toBe(1);
  });

  it('archive', async () => {
    const id = await bareProfile('ARC');
    const lineageId = await lineageOf(id);
    await expectNothingChanges(lineageId, [], 'ARCHIVED', () => svc.archive(ctx(), id, REASON));
    await svc.archive(ctx(), id, REASON);
    expect((await prisma.filterCleaningProfile.findUniqueOrThrow({ where: { id } })).status).toBe('ARCHIVED');
    expect(await auditCount('ARCHIVED', id)).toBe(1);
  });

  it('deleteProfile', async () => {
    const id = await bareProfile('DEL');
    const lineageId = await lineageOf(id);
    await expectNothingChanges(lineageId, [], 'DELETED', () => svc.deleteProfile(ctx(), id));
    await svc.deleteProfile(ctx(), id);
    expect(await prisma.filterCleaningProfile.count({ where: { id } })).toBe(0);
    expect(await auditCount('DELETED', id)).toBe(1);
  });
});
