/**
 * No checklist-profile change commits without its audit row (2026-12-03, the
 * audit-in-transaction sweep; same class as users/user-change-audit-atomic).
 *
 * create / update / delete and the four question writes used to commit the change
 * (and, for every write but create, its ChecklistProfileVersion snapshot) and THEN
 * write the audit row on its own: an audit write that failed left a committed
 * change with no §11 record. Each now writes the row through the change's own
 * transaction.
 *
 * Against the real database: the audit write is made to fail (the audit module is
 * wrapped — every other call goes to the real auditLog, chain lock included), and
 * the profile, its questions and its version history must be exactly as before;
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
import { ChecklistProfileService } from '../checklist-profile.service.js';

const fx = new FoFixture('CPAT');
const svc = new ChecklistProfileService();
const REASON = 'Atomic audit test reason';
let sa: { id: string; username: string };
const ctx = () => ({ userId: sa.username, userSub: sa.id, userRole: 'SUPER_ADMIN', ipAddress: '127.0.0.1', userAgent: 'vitest', sessionId: 'cpat' });

const snapshot = async (id: string) => ({
  profile: await prisma.checklistProfile.findUnique({ where: { id }, include: { questions: { orderBy: { sortOrder: 'asc' } } } }),
  versions: await prisma.checklistProfileVersion.findMany({ where: { profileId: id }, orderBy: { versionNumber: 'asc' } }),
  audit: await prisma.auditTrail.count({ where: { targetType: 'checklist_profile', targetId: id } }),
});

/** Call with the audit for `action` failing: refused, and nothing about the profile changed. */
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

const auditCount = (action: string, id: string) => prisma.auditTrail.count({ where: { action, targetType: 'checklist_profile', targetId: id } });

beforeAll(async () => {
  sa = await fx.user('sa', 'SUPER_ADMIN');
}, 60_000);
afterEach(() => { failOn.clear(); });
afterAll(async () => { await fx.cleanup(); }, 60_000);

describe('checklist-profile writes and their audit rows commit together', () => {
  it('create', async () => {
    const name = fx.name('CREATE');
    failOn.add('CREATED');
    await expect(svc.create(ctx(), { name }, REASON)).rejects.toThrow('simulated: the CREATED audit write failed');
    failOn.clear();
    expect(await prisma.checklistProfile.count({ where: { name } })).toBe(0);

    const p = await svc.create(ctx(), { name }, REASON);
    fx.checklistProfileIds.push(p.id);
    expect(await auditCount('CREATED', p.id)).toBe(1);
  });

  it('update (profile row + version snapshot)', async () => {
    const cl = await fx.checklist('UPD', [{ question: 'Q1' }]);
    await expectNothingChanges(cl.id, 'UPDATED', () => svc.update(ctx(), cl.id, { name: fx.name('RENAMED') }, REASON));

    const renamed = fx.name('RENAMED');
    await svc.update(ctx(), cl.id, { name: renamed }, REASON);
    const after = await snapshot(cl.id);
    expect(after.profile).toMatchObject({ name: renamed, version: cl.version + 1 });
    expect(after.versions.map((v) => v.versionNumber)).toEqual([cl.version]);
    expect(await auditCount('UPDATED', cl.id)).toBe(1);
  });

  it('add / update / delete / reorder questions (question rows + version snapshots)', async () => {
    const cl = await fx.checklist('QS', [{ question: 'Q1' }, { question: 'Q2' }]);
    const [q1, q2] = cl.questionIds;

    await expectNothingChanges(cl.id, 'CHECKLIST_QUESTION_ADDED', () => svc.addQuestion(ctx(), cl.id, { question: 'Q3' }, REASON));
    const q3 = await svc.addQuestion(ctx(), cl.id, { question: 'Q3' }, REASON);
    expect(await auditCount('CHECKLIST_QUESTION_ADDED', cl.id)).toBe(1);

    await expectNothingChanges(cl.id, 'CHECKLIST_QUESTION_UPDATED', () => svc.updateQuestion(ctx(), cl.id, q1, { question: 'Q1 edited' }, REASON));
    await svc.updateQuestion(ctx(), cl.id, q1, { question: 'Q1 edited' }, REASON);
    expect(await auditCount('CHECKLIST_QUESTION_UPDATED', cl.id)).toBe(1);

    await expectNothingChanges(cl.id, 'CHECKLIST_QUESTIONS_REORDERED', () => svc.reorderQuestions(ctx(), cl.id, [q3.id, q2, q1], REASON));
    await svc.reorderQuestions(ctx(), cl.id, [q3.id, q2, q1], REASON);
    expect(await auditCount('CHECKLIST_QUESTIONS_REORDERED', cl.id)).toBe(1);

    await expectNothingChanges(cl.id, 'CHECKLIST_QUESTION_DELETED', () => svc.deleteQuestion(ctx(), cl.id, q2, REASON));
    await svc.deleteQuestion(ctx(), cl.id, q2, REASON);
    expect(await auditCount('CHECKLIST_QUESTION_DELETED', cl.id)).toBe(1);

    const after = await snapshot(cl.id);
    expect(after.profile!.questions.map((q) => q.question)).toEqual(['Q3', 'Q1 edited']);
    // Four successful writes, four snapshots; the four refused ones left none.
    expect(after.versions).toHaveLength(4);
    expect(after.profile!.version).toBe(cl.version + 4);
  });

  it('delete (the profile and its version history survive a failed audit)', async () => {
    const cl = await fx.checklist('DEL', [{ question: 'Q1' }]);
    await svc.update(ctx(), cl.id, { description: 'gives it one archived version' }, REASON);
    expect((await snapshot(cl.id)).versions).toHaveLength(1);

    await expectNothingChanges(cl.id, 'DELETED', () => svc.delete(ctx(), cl.id, REASON));

    await svc.delete(ctx(), cl.id, REASON);
    const after = await snapshot(cl.id);
    expect(after.profile).toBeNull();
    expect(after.versions).toHaveLength(0);
    expect(await auditCount('DELETED', cl.id)).toBe(1);
  });
});
