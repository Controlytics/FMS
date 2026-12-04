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

/** The real insert, taken before any test below puts a spy on the delegate. */
const realCreate = prisma.notification.create.bind(prisma.notification);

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

  it('a refused insert is retried, then logged, never thrown (the request is the record)', async () => {
    // Once each, and never mockRestore() on a Prisma delegate (it leaves the method undefined, see pm-fixtures.ts).
    // Three refusals = the first attempt and both retries (notifyAfterCommit, 2026-12-04).
    const err = new Error('db down');
    const spy = vi.spyOn(prisma.notification, 'create').mockRejectedValueOnce(err).mockRejectedValueOnce(err).mockRejectedValueOnce(err);
    const calls = spy.mock.calls.length;
    await expect(notifyRequestDecided({ module: 'FCR', decision: 'APPROVED', requesterUsername: 'x', title: 't', message: 'm', metadata: { tag: TAG }, createdBy: TAG })).resolves.toBeUndefined();
    expect(spy.mock.calls.length - calls).toBe(3);
  });

  it('one transient refusal is retried and the notice is delivered', async () => {
    // A spy on a Prisma delegate does not call through to the real insert, so the
    // retry is routed to the real method, captured before any test spied on it.
    const spy = vi.spyOn(prisma.notification, 'create')
      .mockRejectedValueOnce(new Error('lock timeout'))
      .mockImplementationOnce(((args: Parameters<typeof realCreate>[0]) => realCreate(args)) as never);
    const calls = spy.mock.calls.length;
    await notifyRequestDecided({ module: 'FCR', decision: 'REJECTED', requesterUsername: `${TAG}_retry`, title: 't', message: 'm', metadata: { tag: TAG }, createdBy: TAG });
    expect(spy.mock.calls.length - calls).toBe(2);
    expect(await prisma.notification.count({ where: { forUserId: `${TAG}_retry`, type: 'FCR_REJECTED' } })).toBe(1);
  });
});
