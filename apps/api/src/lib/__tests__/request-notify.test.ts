/**
 * lib/request-notify.ts — the in-app notices of the AHU ON/OFF and FCR request
 * workflows (2026-12-01), against the test database: the type per module and
 * decision (real enum values: an unknown one is refused by Postgres and the
 * notice lost), the empty-approver rule (Super Admin), the column limits, and
 * that a failure never reaches the caller.
 */
import { describe, it, expect, afterAll, vi } from 'vitest';
import { prisma } from '../prisma.js';
import { notifyRequestRaised, notifyRequestDecided, approverRolesToNotify } from '../request-notify.js';

const TAG = `rqn_${Date.now().toString(36)}`;
const byTag = () => prisma.notification.findMany({ where: { metadata: { path: ['tag'], equals: TAG } }, orderBy: { createdAt: 'asc' } });

afterAll(async () => {
  await prisma.notification.deleteMany({ where: { metadata: { path: ['tag'], equals: TAG } } });
});

describe('request notifications', () => {
  it('no approver role configured → Super Admin; roles are de-duplicated and trimmed', () => {
    expect(approverRolesToNotify([])).toEqual(['SUPER_ADMIN']);
    expect(approverRolesToNotify([' QA ', 'QA', '', 'MANAGER'])).toEqual(['QA', 'MANAGER']);
  });

  it('raised: one notice per approver role, typed per module, clipped to the column limits', async () => {
    await notifyRequestRaised({
      module: 'AHU_STATE', approverRoles: [], title: 'T'.repeat(250), message: 'M'.repeat(1500),
      metadata: { tag: TAG }, createdBy: TAG,
    });
    await notifyRequestRaised({ module: 'FCR', approverRoles: ['QA', 'MANAGER'], title: 'FCR-1 needs approval', message: 'm', metadata: { tag: TAG }, createdBy: TAG });
    const rows = await byTag();
    expect(rows.map((r) => [r.type, r.forRole])).toEqual([
      ['AHU_STATE_REQUESTED', 'SUPER_ADMIN'], ['FCR_REQUESTED', 'QA'], ['FCR_REQUESTED', 'MANAGER'],
    ]);
    expect(rows[0].title).toHaveLength(200);
    expect(rows[0].message).toHaveLength(1000);
    expect(rows[0].metadata).toMatchObject({ module: 'AHU_STATE' });
  });

  it('decided: to the requester by username, typed per module and decision', async () => {
    await prisma.notification.deleteMany({ where: { metadata: { path: ['tag'], equals: TAG } } });
    for (const module of ['AHU_STATE', 'FCR'] as const) {
      for (const decision of ['APPROVED', 'REJECTED'] as const) {
        await notifyRequestDecided({ module, decision, requesterUsername: `${TAG}_u`, title: 't', message: 'm', metadata: { tag: TAG }, createdBy: TAG });
      }
    }
    const rows = await byTag();
    expect(rows.map((r) => r.type).sort()).toEqual(['AHU_STATE_APPROVED', 'AHU_STATE_REJECTED', 'FCR_APPROVED', 'FCR_REJECTED']);
    expect(rows.every((r) => r.forUserId === `${TAG}_u`)).toBe(true);
    expect(rows[0].metadata).toMatchObject({ decision: expect.stringMatching(/APPROVED|REJECTED/) });
  });

  it('a failed insert is logged, never thrown (the request is the record)', async () => {
    // Once only, and never mockRestore() on a Prisma delegate (it leaves the method undefined, see pm-fixtures.ts).
    const spy = vi.spyOn(prisma.notification, 'create').mockRejectedValueOnce(new Error('db down'));
    await expect(notifyRequestDecided({ module: 'FCR', decision: 'APPROVED', requesterUsername: 'x', title: 't', message: 'm', metadata: { tag: TAG }, createdBy: TAG })).resolves.toBeUndefined();
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
