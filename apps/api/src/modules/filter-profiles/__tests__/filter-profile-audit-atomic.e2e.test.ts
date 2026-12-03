/**
 * No filter-profile change commits without its audit row (2026-12-03, the
 * audit-in-transaction sweep; same class as users/user-change-audit-atomic).
 *
 * create (profile + applicable-template join rows), update (FilterProfileVersion
 * snapshot, version bump, join-set rewrite) and delete (hard; versions + join rows
 * cascade) used to commit and THEN write the audit row on its own: an audit write
 * that failed left a committed change with no §11 record. Each now writes the row
 * through the change's own transaction. (assign() already did.)
 *
 * Against the real database: the audit write is made to fail (every other call
 * goes to the real auditLog, chain lock included), and the profile, its version
 * history and its join rows must be exactly as before; with the audit working, the
 * same call commits with exactly one audit row.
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
import { FilterProfileService } from '../filter-profile.service.js';

const fx = new FoFixture('FPAT');
const svc = new FilterProfileService();
let sa: { id: string; username: string };
let cleaningProfileId = '';
let templateA = '';
let templateB = '';
const ctx = () => ({ userId: sa.username, userSub: sa.id, userRole: 'SUPER_ADMIN', ipAddress: '127.0.0.1', userAgent: 'vitest', sessionId: 'fpat' });

const snapshot = async (id: string) => ({
  profile: await prisma.filterProfile.findUnique({ where: { id } }),
  versions: await prisma.filterProfileVersion.findMany({ where: { profileId: id }, orderBy: { versionNumber: 'asc' } }),
  templates: (await prisma.filterProfileApplicableTemplate.findMany({ where: { profileId: id } })).map((t) => t.templateId).sort(),
  audit: await prisma.auditTrail.count({ where: { targetType: 'filter_profile', targetId: id } }),
});

async function expectNothingChanges(id: string, action: string, call: () => Promise<unknown>) {
  const before = await snapshot(id);
  failOn.add(action);
  try {
    await expect(call()).rejects.toThrow(`simulated: the ${action} audit write failed`);
  } finally {
    failOn.delete(action);
  }
  expect(await snapshot(id)).toEqual(before);
}

const auditCount = (action: string, id: string) => prisma.auditTrail.count({ where: { action, targetType: 'filter_profile', targetId: id } });

async function newProfile(label: string) {
  const fp = await svc.create(ctx(), { name: fx.name(label), cleaningProfileId, applicableTemplates: [templateA] });
  fx.filterProfileIds.push(fp.id);
  return fp;
}

beforeAll(async () => {
  sa = await fx.user('sa', 'SUPER_ADMIN');
  ({ cleaningProfileId } = await fx.pipeline({ name: 'CP', stages: ['WASH_IN'] }, sa.id));
  templateA = await fx.template('AREA');
  templateB = await fx.template('AHU');
}, 60_000);
afterEach(() => { failOn.clear(); });
afterAll(async () => { await fx.cleanup(); }, 60_000);

describe('filter-profile writes and their audit rows commit together', () => {
  it('create (profile + applicable-template rows)', async () => {
    const name = fx.name('CREATE');
    failOn.add('CREATED');
    await expect(svc.create(ctx(), { name, cleaningProfileId, applicableTemplates: [templateA] }))
      .rejects.toThrow('simulated: the CREATED audit write failed');
    failOn.clear();
    expect(await prisma.filterProfile.count({ where: { name } })).toBe(0);
    expect(await prisma.filterProfileApplicableTemplate.count({ where: { profile: { name } } })).toBe(0);

    const fp = await svc.create(ctx(), { name, cleaningProfileId, applicableTemplates: [templateA] });
    fx.filterProfileIds.push(fp.id);
    expect(fp.applicableTemplates).toEqual([templateA]);
    expect(await auditCount('CREATED', fp.id)).toBe(1);
  });

  it('update (version snapshot + live row + join-set rewrite)', async () => {
    const fp = await newProfile('UPD');
    await expectNothingChanges(fp.id, 'UPDATED',
      () => svc.update(ctx(), fp.id, { name: fx.name('RENAMED'), applicableTemplates: [templateB] }));

    const renamed = fx.name('RENAMED');
    await svc.update(ctx(), fp.id, { name: renamed, applicableTemplates: [templateB] });
    const after = await snapshot(fp.id);
    expect(after.profile).toMatchObject({ name: renamed, version: fp.version + 1 });
    expect(after.versions.map((v) => v.versionNumber)).toEqual([fp.version]);
    expect(after.templates).toEqual([templateB]);
    expect(await auditCount('UPDATED', fp.id)).toBe(1);
  });

  it('delete (versions + join rows cascade only when the audit row commits)', async () => {
    const fp = await newProfile('DEL');
    await svc.update(ctx(), fp.id, { description: 'gives it one archived version' });
    expect((await snapshot(fp.id)).versions).toHaveLength(1);

    await expectNothingChanges(fp.id, 'DELETED', () => svc.delete(ctx(), fp.id));

    await svc.delete(ctx(), fp.id);
    const after = await snapshot(fp.id);
    expect(after).toMatchObject({ profile: null, versions: [], templates: [] });
    expect(await auditCount('DELETED', fp.id)).toBe(1);
  });
});
