import { describe, it, expect, beforeEach, vi } from 'vitest';

const { mockNotifRepo, mockAuditLog, mockPrisma } = vi.hoisted(() => ({
  mockNotifRepo: {
    findMany: vi.fn(),
    count: vi.fn(),
    findById: vi.fn(),
    create: vi.fn(),
    markRead: vi.fn(),
    markUnread: vi.fn(),
    markAllRead: vi.fn(),
    bulkMarkRead: vi.fn(),
    bulkMarkUnread: vi.fn(),
    delete: vi.fn(),
    bulkDelete: vi.fn(),
    findBulkDeletable: vi.fn(),
  },
  mockAuditLog: vi.fn(),
  mockPrisma: {
    systemConfig: { findUnique: vi.fn().mockResolvedValue(null) },
    // Run the callback with a sentinel tx so tests can assert the audit write
    // joined the same transaction as the delete.
    $transaction: vi.fn(async (fn: any) => fn('TX')),
  },
}));

vi.mock('../notification.repository.js', () => ({ notificationRepository: mockNotifRepo }));
vi.mock('../../../lib/audit.js', () => ({ auditLog: mockAuditLog }));
vi.mock('../../../lib/prisma.js', () => ({ prisma: mockPrisma }));

import { notificationService, createNotification } from '../notification.service.js';

describe('notificationService', () => {
  beforeEach(() => vi.clearAllMocks());

  describe('createNotification', () => {
    it('creates notification via repository', async () => {
      mockNotifRepo.create.mockResolvedValue({ id: 'n1', title: 'Test' });

      const result = await createNotification({
        type: 'USER_CREATED', title: 'Test', message: 'Msg',
        targetUserId: 'u1', forRole: 'ADMIN',
      });

      expect(mockNotifRepo.create).toHaveBeenCalledWith(expect.objectContaining({ title: 'Test' }));
      expect(result.title).toBe('Test');
    });
  });

  describe('list', () => {
    it('returns paginated notifications for role', async () => {
      mockNotifRepo.findMany.mockResolvedValue([{ id: 'n1' }]);
      mockNotifRepo.count.mockResolvedValue(1);

      const result = await notificationService.list({ page: 1, limit: 20 }, 'ADMIN', 'user-1');
      expect(result.data).toHaveLength(1);
      expect(result.total).toBe(1);
    });

    /**
     * Enterprise-audit finding (2026-07-13): the ADMIN visibility filter used a
     * top-level `NOT: { forRole: 'SUPER_ADMIN' }`, which compiles to
     * `NOT (for_role = 'SUPER_ADMIN')`. For a row with for_role IS NULL that
     * evaluates to NULL — not TRUE — so Postgres excluded it. Since the NOT was
     * ANDed over the whole OR, it silently killed two of the three branches:
     * ADMINs saw neither their own personally-addressed notifications nor any
     * general ones. Assert the exclusion is null-safe.
     */
    it('does not exclude null-forRole rows from an ADMIN (null-safe SUPER_ADMIN filter)', async () => {
      mockNotifRepo.findMany.mockResolvedValue([]);
      mockNotifRepo.count.mockResolvedValue(0);

      await notificationService.list({ page: 1, limit: 20 }, 'ADMIN', 'someadmin');
      const where = mockNotifRepo.findMany.mock.calls[0][0];
      const normal = (where.OR as any[])[0].AND[1];

      // The three visibility branches survive...
      expect(normal.OR).toEqual([
        { forUserId: 'someadmin' },
        { forRole: 'ADMIN' },
        { forRole: null, forUserId: null },
      ]);
      // ...and SUPER_ADMIN is excluded without swallowing forRole IS NULL rows.
      expect(normal.NOT).toBeUndefined();
      expect(normal.AND).toEqual([{ OR: [{ forRole: null }, { forRole: { not: 'SUPER_ADMIN' } }] }]);
    });

    // ── search (2026-09-03) ──────────────────────────────────────────────────

    /**
     * 🔴 The one that matters. `gatedAwareWhere` returns `{ OR: [...] }` and
     * that OR *is* the visibility rule. A search written as
     * `where.OR = [{title}, {message}]` would REPLACE it, and an OPERATOR
     * searching "password" would get every user's password notifications.
     */
    it('ANDs the search onto the where — never replacing the visibility OR', async () => {
      mockNotifRepo.findMany.mockResolvedValue([]);
      mockNotifRepo.count.mockResolvedValue(0);

      await notificationService.list({ page: 1, limit: 20, search: 'locked' }, 'OPERATOR', 'op-7');
      const where = mockNotifRepo.findMany.mock.calls[0][0] as any;

      // The visibility OR is untouched, and still scopes to this user and their role
      // (role-addressed rows reach the role's users since 2026-12-06).
      expect(where.OR[0].AND[1]).toEqual({ OR: [{ forUserId: 'op-7' }, { forRole: 'OPERATOR' }] });
      // The search lives under AND.
      expect(where.AND).toEqual([
        {
          OR: [
            { title: { contains: 'locked', mode: 'insensitive' } },
            { message: { contains: 'locked', mode: 'insensitive' } },
          ],
        },
      ]);
    });

    it('searches title and message case-insensitively, and nothing else', async () => {
      mockNotifRepo.findMany.mockResolvedValue([]);
      mockNotifRepo.count.mockResolvedValue(0);

      await notificationService.list({ page: 1, limit: 20, search: 'Reset' }, 'SUPER_ADMIN', 'sa');
      const clause = (mockNotifRepo.findMany.mock.calls[0][0] as any).AND[0];

      // `type` is deliberately NOT searched — it is not rendered on the row, so
      // matching it would look like a broken filter.
      expect(clause.OR.map((c: any) => Object.keys(c)[0])).toEqual(['title', 'message']);
    });

    it('ignores a blank or whitespace-only search', async () => {
      mockNotifRepo.findMany.mockResolvedValue([]);
      mockNotifRepo.count.mockResolvedValue(0);

      await notificationService.list({ page: 1, limit: 20, search: '   ' }, 'SUPER_ADMIN', 'sa');
      expect((mockNotifRepo.findMany.mock.calls[0][0] as any).AND).toBeUndefined();
    });

    /**
     * The header renders unreadCount as "N unread notifications" for the whole
     * list and uses it to gate "Mark all as read" — whose own query ignores the
     * search entirely. Scoped to the search, the button would disappear while
     * the action it triggers still applied to everything.
     */
    it('computes unreadCount WITHOUT the search clause', async () => {
      mockNotifRepo.findMany.mockResolvedValue([]);
      mockNotifRepo.count.mockResolvedValue(0);

      await notificationService.list({ page: 1, limit: 20, search: 'locked' }, 'SUPER_ADMIN', 'sa');
      const [listCountWhere, unreadWhere] = mockNotifRepo.count.mock.calls.map((c) => c[0] as any);

      expect(listCountWhere.AND).toBeDefined();      // the list count IS filtered
      expect(unreadWhere.AND).toBeUndefined();       // the unread badge is NOT
      expect(unreadWhere.isRead).toBe(false);
    });

    // ── custom date range (2026-09-03) ───────────────────────────────────────

    /**
     * `lte: new Date('2026-09-03')` is MIDNIGHT, so "to = today" excluded
     * everything that happened today and a same-day range returned nothing.
     * parseRangeEnd (lib/date-range-guard.ts) is the one shared rule.
     */
    // 2026-10-23: the bare START was `new Date('2026-09-01')` = UTC midnight
    // (05:30 in India), so the first hours of the first day dropped out. Both
    // ends are now the server's local day (parseRangeStart / parseRangeEnd).
    it('reads a bare range as whole local days: local midnight to the end of the last day', async () => {
      mockNotifRepo.findMany.mockResolvedValue([]);
      mockNotifRepo.count.mockResolvedValue(0);

      await notificationService.list(
        { page: 1, limit: 20, startDate: '2026-09-01', endDate: '2026-09-03' },
        'SUPER_ADMIN', 'sa',
      );
      const { createdAt } = mockNotifRepo.findMany.mock.calls[0][0] as any;

      expect(createdAt.gte).toEqual(new Date(2026, 8, 1, 0, 0, 0, 0));
      expect(createdAt.lte).toEqual(new Date(2026, 8, 3, 23, 59, 59, 999));
    });

    it('leaves a full ISO end instant exactly as given', async () => {
      mockNotifRepo.findMany.mockResolvedValue([]);
      mockNotifRepo.count.mockResolvedValue(0);

      await notificationService.list(
        { page: 1, limit: 20, endDate: '2026-09-03T08:30:00.000Z' }, 'SUPER_ADMIN', 'sa',
      );
      const { createdAt } = mockNotifRepo.findMany.mock.calls[0][0] as any;
      expect(createdAt.lte).toEqual(new Date('2026-09-03T08:30:00.000Z'));
    });

    it('period wins over an explicit range — they are not combined', async () => {
      // The UI must therefore send one or the other, never both.
      mockNotifRepo.findMany.mockResolvedValue([]);
      mockNotifRepo.count.mockResolvedValue(0);

      await notificationService.list(
        { page: 1, limit: 20, period: 'today', startDate: '2020-01-01', endDate: '2020-12-31' },
        'SUPER_ADMIN', 'sa',
      );
      const { createdAt } = mockNotifRepo.findMany.mock.calls[0][0] as any;
      expect(createdAt.lte).toBeUndefined();
      expect(createdAt.gte.getTime()).toBeGreaterThan(new Date('2021-01-01').getTime());
    });
  });

  describe('getUnreadCount', () => {
    it('returns count of unread notifications', async () => {
      mockNotifRepo.count.mockResolvedValue(5);

      // M32 (QA 2026-10-19): signature is (userRole, username); the args were swapped.
      const result = await notificationService.getUnreadCount('ADMIN', 'u1');
      expect(result.count).toBe(5);
    });
  });

  // M32 (QA 2026-10-19): these called markRead('n1') with no role/username and
  // passed only because the old row check compared undefined === undefined.
  describe('markRead', () => {
    it('marks the caller\'s own notification as read', async () => {
      mockNotifRepo.findById.mockResolvedValue({ id: 'n1', type: 'USER_UPDATED', forUserId: 'u1', forRole: null });
      mockNotifRepo.markRead.mockResolvedValue({});

      const result = await notificationService.markRead('n1', 'OPERATOR', 'u1');
      expect(result.success).toBe(true);
      expect(mockNotifRepo.markRead).toHaveBeenCalledWith('n1');
    });

    it('throws NotFoundError', async () => {
      mockNotifRepo.findById.mockResolvedValue(null);
      await expect(notificationService.markRead('bad', 'OPERATOR', 'u1')).rejects.toThrow('not found');
    });

    // M30: one rule — being the SUBJECT of a notice (targetUserId) is not being its recipient.
    it('refuses a regular user acting on an ADMIN notice that is only ABOUT them', async () => {
      mockNotifRepo.findById.mockResolvedValue({ id: 'n2', type: 'ACCOUNT_LOCKED', forRole: 'ADMIN', forUserId: null, targetUserId: 'u1' });
      await expect(notificationService.markRead('n2', 'OPERATOR', 'u1')).rejects.toThrow('not found');
      expect(mockNotifRepo.markRead).not.toHaveBeenCalledWith('n2');
    });

    it('refuses an ADMIN acting on a notice addressed to SUPER_ADMIN', async () => {
      mockNotifRepo.findById.mockResolvedValue({ id: 'n3', type: 'SYSTEM_ERROR', forRole: 'SUPER_ADMIN', forUserId: null });
      await expect(notificationService.markRead('n3', 'ADMIN', 'admin1')).rejects.toThrow('not found');
    });

    it('a missing username never matches a row', async () => {
      mockNotifRepo.findById.mockResolvedValue({ id: 'n4', type: 'USER_UPDATED', forUserId: null, forRole: 'OPERATOR' });
      await expect(notificationService.markRead('n4', 'OPERATOR', undefined as any)).rejects.toThrow('not found');
    });
  });

  describe('markUnread', () => {
    it('marks the caller\'s own notification as unread', async () => {
      mockNotifRepo.findById.mockResolvedValue({ id: 'n1', type: 'USER_UPDATED', forUserId: 'u1', forRole: null });
      mockNotifRepo.markUnread.mockResolvedValue({});

      const result = await notificationService.markUnread('n1', 'OPERATOR', 'u1');
      expect(result.success).toBe(true);
      expect(mockNotifRepo.markUnread).toHaveBeenCalledWith('n1');
    });
  });

  describe('markAllRead', () => {
    it('marks all notifications as read', async () => {
      mockNotifRepo.markAllRead.mockResolvedValue({ count: 10 });

      await notificationService.markAllRead('u1', 'ADMIN');
      expect(mockNotifRepo.markAllRead).toHaveBeenCalled();
    });
  });

  /**
   * 21 CFR §11.10(e) — notification delete/bulkDelete are PHYSICAL deletes with
   * no soft-delete fallback, and pre-2026-07-15 wrote no audit_trail row at all:
   * an operator could destroy the record of (e.g.) an account-lockout alert with
   * zero trace of who did it, when, or what was in it. The audit row is the only
   * surviving evidence, so it must carry the identifying fields — a bare id is
   * useless to an inspector — and must commit atomically with the delete.
   */
  const ctx = {
    userId: 'someadmin', userSub: 'sub-1', userRole: 'ADMIN',
    ipAddress: '10.0.0.5', userAgent: 'vitest', sessionId: 'sess-1',
  } as any;

  describe('delete', () => {
    const notif = {
      id: 'n1', type: 'ACCOUNT_LOCKED', title: 'Account locked',
      message: 'RB0001 locked out', forUserId: 'someadmin', forRole: null,
      isRead: false, createdAt: new Date('2026-07-01T00:00:00Z'),
    };

    it('deletes notification', async () => {
      mockNotifRepo.findById.mockResolvedValue(notif);
      mockNotifRepo.delete.mockResolvedValue({});

      const result = await notificationService.delete('n1', ctx, 'Test change reason');
      expect(result.success).toBe(true);
      expect(mockNotifRepo.delete).toHaveBeenCalledWith('n1', 'TX');
    });

    it('writes a NOTIFICATION_DELETED audit row capturing the destroyed record', async () => {
      mockNotifRepo.findById.mockResolvedValue(notif);
      mockNotifRepo.delete.mockResolvedValue({});

      await notificationService.delete('n1', ctx, 'Test change reason');

      expect(mockAuditLog).toHaveBeenCalledTimes(1);
      const [entry, tx] = mockAuditLog.mock.calls[0];
      expect(entry.action).toBe('NOTIFICATION_DELETED');
      expect(entry.targetId).toBe('n1');
      expect(entry.userId).toBe('someadmin');
      expect(entry.userRole).toBe('ADMIN');
      expect(entry.ipAddress).toBe('10.0.0.5');
      // The identifying payload must survive the row's destruction.
      expect(entry.beforeValue).toMatchObject({
        type: 'ACCOUNT_LOCKED', title: 'Account locked', message: 'RB0001 locked out',
      });
      // Audit joins the delete's transaction — a delete can never commit unaudited.
      expect(tx).toBe('TX');
    });

    it('does not audit when the notification does not exist', async () => {
      mockNotifRepo.findById.mockResolvedValue(null);
      await expect(notificationService.delete('bad', ctx, 'Test change reason')).rejects.toThrow('not found');
      expect(mockAuditLog).not.toHaveBeenCalled();
      expect(mockNotifRepo.delete).not.toHaveBeenCalled();
    });
  });

  describe('bulkDelete', () => {
    it('writes ONE NOTIFICATIONS_BULK_DELETED row enumerating every destroyed record', async () => {
      const doomed = [
        { id: 'n1', type: 'ACCOUNT_LOCKED', title: 'A', forUserId: 'u1', forRole: null, createdAt: new Date() },
        { id: 'n2', type: 'PM_OVERDUE', title: 'B', forUserId: null, forRole: 'ADMIN', createdAt: new Date() },
      ];
      mockNotifRepo.findBulkDeletable.mockResolvedValue(doomed);
      mockNotifRepo.bulkDelete.mockResolvedValue({ count: 2 });

      const result = await notificationService.bulkDelete(['n1', 'n2'], ctx, 'Test change reason');
      expect(result.count).toBe(2);

      expect(mockAuditLog).toHaveBeenCalledTimes(1);
      const [entry, tx] = mockAuditLog.mock.calls[0];
      expect(entry.action).toBe('NOTIFICATIONS_BULK_DELETED');
      expect(entry.userId).toBe('someadmin');
      expect(entry.beforeValue.recordCount).toBe(2);
      // deleteMany returns only a count — the ids/titles must be captured up-front.
      expect(entry.beforeValue.records.map((r: any) => r.id)).toEqual(['n1', 'n2']);
      expect(entry.beforeValue.records.map((r: any) => r.title)).toEqual(['A', 'B']);
      expect(tx).toBe('TX');
    });

    it('skips the audit row when the visibility filter matches nothing', async () => {
      mockNotifRepo.findBulkDeletable.mockResolvedValue([]);
      mockNotifRepo.bulkDelete.mockResolvedValue({ count: 0 });

      const result = await notificationService.bulkDelete(['nope'], ctx, 'Test change reason');
      expect(result.count).toBe(0);
      expect(mockAuditLog).not.toHaveBeenCalled();
    });
  });
});
