import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest';
import { pinTimeZone } from '../../../lib/__tests__/pin-time-zone.js';

// ── Mocks ───────────────────────────────────────────────────────────────────
vi.mock('../../../lib/prisma.js', () => {
  const prisma: any = {
    systemConfig: { findUnique: vi.fn() },
    pmScheduleEntry: { findMany: vi.fn() },
    assetInstance: { findMany: vi.fn() },
    assetRelationship: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
    cleaningCycle: { groupBy: vi.fn(), findMany: vi.fn() },
    filterEvent: { findFirst: vi.fn() },
    user: { findUnique: vi.fn() },
    deviation: { create: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn(), count: vi.fn() },
  };
  // Each deviation write and its audit row run in one interactive transaction
  // (2026-12-03); here the transaction client is the same mock.
  prisma.$transaction = vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma));
  return { prisma };
});
// resolvePmReasonKeys is stubbed per-test via P.pmReasonKeys (see beforeEach):
// null = no PM reason configured (legacy any-reason fallback), a Set = only those
// reasons satisfy a scheduled PM.
// readPmSettings / loadCountedFilters stay REAL (they run on the mocked prisma
// above) - the sweep's filter counting is part of what these tests check.
vi.mock('../pm-shared.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../pm-shared.js')>()),
  checkPmEnabled: vi.fn(async () => {}),
  resolvePmReasonKeys: vi.fn(async () => null),
}));
vi.mock('../../../lib/audit.js', () => ({ auditLog: vi.fn() }));
vi.mock('../../notifications/notification.service.js', () => ({ createNotification: vi.fn(async () => ({})) }));

import { sweepOverdueDeviations, acknowledgeDeviation, dayDiff, listDeviations } from '../pm-deviations.js';
import { prisma } from '../../../lib/prisma.js';
import { createNotification } from '../../notifications/notification.service.js';
import { resolvePmReasonKeys } from '../pm-shared.js';
import { auditLog } from '../../../lib/audit.js';

const P = prisma as any;

// assetInstance.findMany is called twice in loadCountedFilters (Promise.all):
// once for the AHUs (where.id) and once for child filters (where.parentId).
// Route by the where shape so order-independence holds.
// settlePmVisits (the shared done rule) also reads each filter's join time
// (select createdAt): the filters were fitted long before every window here.
function wireAhuWithFilters(ahu: { id: string; name: string; mode?: string }, filters: { id: string; name: string; filterSet?: string | null }[]) {
  P.assetInstance.findMany.mockImplementation(async (args: any) => {
    if (args?.select?.createdAt) {
      return filters.map((f) => ({ id: f.id, parentId: ahu.id, createdAt: new Date('2020-01-01'), approvedAt: null }));
    }
    if (args?.where?.parentId) {
      return filters.map((f) => ({ id: f.id, name: f.name, parentId: ahu.id, filterDetails: { filterSet: f.filterSet ?? null } }));
    }
    return [{ id: ahu.id, name: ahu.name, customAttributes: ahu.mode ? { pmFilterSetMode: ahu.mode } : {} }];
  });
}

// The sweep asks pmScheduleEntry.findMany two questions: the OPEN candidates
// (skippedAt: null) and, in the CLOSE half, which open deviations' entries were
// written off (skippedAt: { not: null }). Answer both from the same rows.
function wireEntries(rows: any[]) {
  P.pmScheduleEntry.findMany.mockImplementation(async (args: any) => {
    const skipped = args?.where?.skippedAt;
    if (skipped === null) return rows.filter((r) => !r.skippedAt);
    if (skipped && typeof skipped === 'object' && 'not' in skipped) {
      const ids: string[] = args.where.id?.in ?? [];
      return rows.filter((r) => r.skippedAt && ids.includes(r.id));
    }
    return rows;
  });
}

// PM cleanings, as both readers ask for them: the visit rule (settlePmVisits ->
// readFirstPmCompletions: the earliest completion at/after each visit opening) and
// the fallback for a deviation whose visit is gone (latestCleanMap,
// cleaningCycle.groupBy). readFirstPmCompletions has two shapes (2026-12-03, I-5):
// with PM reasons, ONE read per filter of every completion since its earliest
// opening (the code picks per visit); with none, a LATERAL probe per (filter,
// opening). Any other $queryRaw (the replacement-lineage walk in loadFilterSlots)
// finds nothing.
function wireCleanings(rows: { filterId: string; _max: { completedAt: Date } }[]) {
  P.cleaningCycle.groupBy.mockResolvedValue(rows);
  P.$queryRaw.mockImplementation(async (strings: TemplateStringsArray, ...values: any[]) => {
    const sql = strings.join('?');
    if (!sql.includes('cleaning_cycles')) return [];
    const [ids, opens] = values as [string[], string[]];
    const perProbe = sql.includes('LATERAL');
    const out: Array<{ filter_id: string; completed_at: Date }> = [];
    ids.forEach((id, i) => {
      const opensAt = new Date(opens[i]);
      const after = rows
        .filter((r) => r.filterId === id && r._max.completedAt >= opensAt)
        .map((r) => r._max.completedAt)
        .sort((a, b) => a.getTime() - b.getTime());
      for (const at of perProbe ? after.slice(0, 1) : after) out.push({ filter_id: id, completed_at: at });
    });
    return out;
  });
}

/** The SQL text + bound values of settlePmVisits' completion read (readFirstPmCompletions). */
function completionRead(): { sql: string; values: unknown[] } {
  const call = P.$queryRaw.mock.calls.find((c: any[]) => c[0].join('?').includes('cleaning_cycles'));
  expect(call).toBeDefined();
  return { sql: call[0].join('?'), values: call.slice(1) };
}

beforeEach(() => {
  vi.clearAllMocks();
  P.assetRelationship.findMany.mockResolvedValue([]);
  P.$queryRaw.mockResolvedValue([]);
  P.systemConfig.findUnique.mockResolvedValue({ configValue: {} }); // → default ['ADMIN']
  wireEntries([]);
  P.deviation.findMany.mockResolvedValue([]);
  wireCleanings([]);
  P.assetInstance.findMany.mockResolvedValue([]);
  P.deviation.update.mockResolvedValue({});
  (resolvePmReasonKeys as any).mockResolvedValue(null); // default: legacy any-reason fallback
});

describe('dayDiff', () => {
  // Calendar days from a DATE value to the LOCAL day of an instant (2026-10-24).
  let restore: () => void;
  beforeAll(() => { restore = pinTimeZone('Asia/Kolkata'); });
  afterAll(() => restore());
  const d = (s: string) => new Date(s);

  it('counts whole calendar days, floored at 0', () => {
    expect(dayDiff(d('2026-06-03T06:00:00Z'), d('2026-06-03'))).toBe(0);
    expect(dayDiff(d('2026-06-08T06:00:00Z'), d('2026-06-03'))).toBe(5);
    expect(dayDiff(d('2026-06-01T06:00:00Z'), d('2026-06-03'))).toBe(0); // future → 0
  });

  it('counts the local day, not the UTC one', () => {
    // 03:00 on 4 June in India is still 3 June in UTC: one day, not zero.
    expect(dayDiff(d('2026-06-03T21:30:00Z'), d('2026-06-03'))).toBe(1);
    // 23:30 on 3 June in India: still the same day.
    expect(dayDiff(d('2026-06-03T18:00:00Z'), d('2026-06-03'))).toBe(0);
  });
});

describe('sweepOverdueDeviations — OPEN', () => {
  const entry = {
    id: 'entry-1', plannedDate: new Date('2026-05-16'),
    windowStart: new Date('2026-05-06'), windowEnd: new Date('2026-05-26'),
    schedule: { entityId: 'ahu-1' },
  };

  it('opens a deviation + fires one overdue notification when filters are not all cleaned', async () => {
    wireEntries([entry]);
    wireAhuWithFilters({ id: 'ahu-1', name: 'AHU-02' }, [{ id: 'f1', name: 'F1' }, { id: 'f2', name: 'F2' }]);
    wireCleanings([]); // nothing cleaned → overdue
    P.deviation.create.mockResolvedValue({ id: 'dev-1', deviationNumber: 'DEV-000001', scheduledDate: entry.plannedDate, pmScheduleEntryId: 'entry-1' });

    const r = await sweepOverdueDeviations();
    expect(r.opened).toBe(1);
    expect(P.deviation.create).toHaveBeenCalledTimes(1);
    const created = P.deviation.create.mock.calls[0][0].data;
    expect(created.pmScheduleEntryId).toBe('entry-1');
    expect(created.filterCount).toBe(2);
    expect(created.status).toBe('OPEN');
    expect(createNotification).toHaveBeenCalledTimes(1); // forRole ADMIN (default)
    expect((createNotification as any).mock.calls[0][0].type).toBe('PM_OVERDUE');
    expect((createNotification as any).mock.calls[0][0].forRole).toBe('ADMIN');
  });

  it('is idempotent — a unique-violation (P2002) on create opens nothing and sends no notification', async () => {
    wireEntries([entry]);
    wireAhuWithFilters({ id: 'ahu-1', name: 'AHU-02' }, [{ id: 'f1', name: 'F1' }]);
    wireCleanings([]);
    P.deviation.create.mockRejectedValue({ code: 'P2002' });

    const r = await sweepOverdueDeviations();
    expect(r.opened).toBe(0);
    expect(createNotification).not.toHaveBeenCalled();
  });

  it('does NOT open a deviation when all counted filters are already cleaned', async () => {
    wireEntries([entry]);
    wireAhuWithFilters({ id: 'ahu-1', name: 'AHU-02' }, [{ id: 'f1', name: 'F1' }]);
    wireCleanings([{ filterId: 'f1', _max: { completedAt: new Date('2026-05-20') } }]);

    const r = await sweepOverdueDeviations();
    expect(r.opened).toBe(0);
    expect(P.deviation.create).not.toHaveBeenCalled();
  });

  it('skips AHUs whose filter-set mode is DISABLED', async () => {
    wireEntries([entry]);
    wireAhuWithFilters({ id: 'ahu-1', name: 'AHU-02', mode: 'DISABLED' }, [{ id: 'f1', name: 'F1' }]);
    const r = await sweepOverdueDeviations();
    expect(r.opened).toBe(0);
    expect(P.deviation.create).not.toHaveBeenCalled();
  });

  // M44: only a PM-reason clean satisfies a scheduled PM. An unrelated clean
  // must NOT suppress the deviation — otherwise an overdue PM goes unrecorded.
  it('scopes the cleaned-predicate to the configured PM reason keys', async () => {
    (resolvePmReasonKeys as any).mockResolvedValue(new Set(['PM']));
    wireEntries([entry]);
    wireAhuWithFilters({ id: 'ahu-1', name: 'AHU-02' }, [{ id: 'f1', name: 'F1' }]);
    wireCleanings([]);
    P.deviation.create.mockResolvedValue({ id: 'dev-1', deviationNumber: 'DEV-000001', scheduledDate: entry.plannedDate, pmScheduleEntryId: 'entry-1' });

    await sweepOverdueDeviations();
    // The DB query itself must carry the reason filter — a non-PM clean can then
    // never land in latestCleanMap and can never suppress the deviation.
    const read = completionRead();
    expect(read.sql).toContain('cleaning_reason_key = ANY');
    expect(read.values).toContainEqual(['PM']);
  });

  it('applies NO reason filter when no PM reason is configured (legacy fallback)', async () => {
    (resolvePmReasonKeys as any).mockResolvedValue(null);
    wireEntries([entry]);
    wireAhuWithFilters({ id: 'ahu-1', name: 'AHU-02' }, [{ id: 'f1', name: 'F1' }]);
    wireCleanings([]);
    P.deviation.create.mockResolvedValue({ id: 'dev-1', deviationNumber: 'DEV-1', scheduledDate: entry.plannedDate, pmScheduleEntryId: 'entry-1' });

    await sweepOverdueDeviations();
    const read = completionRead();
    expect(read.sql).not.toContain('cleaning_reason_key');
    expect(read.values).toHaveLength(2); // the filter ids and the openings, no reason list
  });
});

// M45: the UNIQUE(pm_schedule_entry_id) collision means a re-overdue task whose
// deviation is already CLOSED cannot be recorded. That must never be silent.
describe('sweepOverdueDeviations — blocked re-occurrence (P2002 on a CLOSED deviation)', () => {
  const entry = {
    id: 'entry-1', plannedDate: new Date('2026-05-16'),
    windowStart: new Date('2026-05-06'), windowEnd: new Date('2026-05-26'),
    schedule: { entityId: 'ahu-1' },
  };

  beforeEach(() => {
    wireEntries([entry]);
    wireAhuWithFilters({ id: 'ahu-1', name: 'AHU-02' }, [{ id: 'f1', name: 'F1' }]);
    wireCleanings([]); // nothing cleaned → overdue
    P.deviation.create.mockRejectedValue({ code: 'P2002' });
  });

  it('audits + notifies + counts the blocked re-occurrence when the existing deviation is CLOSED', async () => {
    P.deviation.findUnique.mockResolvedValue({ id: 'dev-old', deviationNumber: 'DEV-000001', status: 'CLOSED' });

    const r = await sweepOverdueDeviations();
    expect(r.opened).toBe(0);
    expect(r.blocked).toBe(1);

    // Loud: an audit row naming the task, the blocking deviation and the reason.
    const call = (auditLog as any).mock.calls.find((c: any) => c[0].action === 'DEVIATION_OPEN_BLOCKED');
    expect(call).toBeTruthy();
    expect(call[0].targetId).toBe('dev-old');
    expect(call[0].afterValue.pmScheduleEntryId).toBe('entry-1');
    expect(call[0].beforeValue.existingDeviationNumber).toBe('DEV-000001');

    // ...and a notification to the configured roles (ADMIN by default).
    expect((createNotification as any).mock.calls.some(
      (c: any) => c[0].metadata?.kind === 'PM_DEVIATION_BLOCKED' && c[0].forRole === 'ADMIN',
    )).toBe(true);
  });

  it('stays silent when the existing deviation is still OPEN — that collision is the intended idempotency', async () => {
    P.deviation.findUnique.mockResolvedValue({ id: 'dev-old', deviationNumber: 'DEV-000001', status: 'OPEN' });

    const r = await sweepOverdueDeviations();
    expect(r.blocked).toBe(0);
    expect((auditLog as any).mock.calls.some((c: any) => c[0].action === 'DEVIATION_OPEN_BLOCKED')).toBe(false);
    expect(createNotification).not.toHaveBeenCalled();
  });

  it('does NOT reopen or mutate the closed deviation (its completion record is regulated data)', async () => {
    P.deviation.findUnique.mockResolvedValue({ id: 'dev-old', deviationNumber: 'DEV-000001', status: 'CLOSED' });
    await sweepOverdueDeviations();
    expect(P.deviation.update).not.toHaveBeenCalled();
  });

  it('does not abort the sweep — the CLOSE half still runs after a blocked entry', async () => {
    P.deviation.findUnique.mockResolvedValue({ id: 'dev-old', deviationNumber: 'DEV-000001', status: 'CLOSED' });
    P.deviation.findMany.mockResolvedValue([{
      id: 'dev-2', deviationNumber: 'DEV-000002', ahuName: 'PC', filterIds: ['f9'],
      scheduledDate: new Date('2026-05-22'), windowStart: new Date('2026-05-13'),
      overdueDaysAtOpen: 12, acknowledgedBy: 'u1', acknowledgedByName: 'operator1', completionNotifiedAt: null,
    }]);
    // f9 is PM-cleaned → the open deviation dev-2 closes despite entry-1 blocking.
    wireCleanings([{ filterId: 'f9', _max: { completedAt: new Date('2026-06-03') } }]);

    const r = await sweepOverdueDeviations();
    expect(r.blocked).toBe(1);
    expect(r.closed).toBe(1);
  });
});

describe('sweepOverdueDeviations — CLOSE', () => {
  it('closes an open deviation once all its filters are cleaned + fires completion notification', async () => {
    P.deviation.findMany.mockResolvedValue([{
      id: 'dev-1', deviationNumber: 'DEV-000001', ahuName: 'PC',
      filterIds: ['f1'], scheduledDate: new Date('2026-05-22'), windowStart: new Date('2026-05-13'),
      overdueDaysAtOpen: 12, acknowledgedBy: 'u1', acknowledgedByName: 'operator1', completionNotifiedAt: null,
    }]);
    wireCleanings([{ filterId: 'f1', _max: { completedAt: new Date('2026-06-03') } }]);

    const r = await sweepOverdueDeviations();
    expect(r.closed).toBe(1);
    const upd = P.deviation.update.mock.calls.find((c: any) => c[0].data.status === 'CLOSED');
    expect(upd).toBeTruthy();
    expect(upd[0].data.completedByName).toBe('operator1'); // acknowledger wins
    expect(upd[0].data.delayDays).toBeGreaterThan(0);
    expect((createNotification as any).mock.calls.some((c: any) => c[0].type === 'PM_OVERDUE_COMPLETED')).toBe(true);
  });

  it('does not close while any filter is still uncleaned', async () => {
    P.deviation.findMany.mockResolvedValue([{
      id: 'dev-1', deviationNumber: 'DEV-1', ahuName: 'PC', filterIds: ['f1', 'f2'],
      scheduledDate: new Date('2026-05-22'), windowStart: new Date('2026-05-13'), overdueDaysAtOpen: 12,
      acknowledgedBy: null, completionNotifiedAt: null,
    }]);
    wireCleanings([{ filterId: 'f1', _max: { completedAt: new Date('2026-06-03') } }]); // only f1
    P.filterEvent.findFirst.mockResolvedValue(null);

    const r = await sweepOverdueDeviations();
    expect(r.closed).toBe(0);
  });
});

describe('acknowledgeDeviation', () => {
  const ctx = { userSub: 'u1', userId: 'operator1', userRole: 'OPERATOR', ipAddress: '127.0.0.1', sessionId: 's1' } as any;

  it('records ACKNOWLEDGED + passwordVerified + the operator identity', async () => {
    P.deviation.findUnique.mockResolvedValue({ id: 'dev-1', deviationNumber: 'DEV-1', ahuName: 'PC', status: 'OPEN', overdueDaysAtOpen: 5, assignedUserId: null });
    P.deviation.update.mockResolvedValue({ id: 'dev-1', status: 'ACKNOWLEDGED', passwordVerified: true });
    await acknowledgeDeviation(ctx, 'dev-1', '  shutdown overran  ');
    const data = P.deviation.update.mock.calls[0][0].data;
    expect(data.status).toBe('ACKNOWLEDGED');
    expect(data.passwordVerified).toBe(true);
    expect(data.acknowledgedBy).toBe('u1');
    expect(data.acknowledgedByName).toBe('operator1');
    // The typed reason (trimmed) leads the audit reason; the system sentence follows (2026-12-01).
    const row = (auditLog as any).mock.calls.find((c: any) => c[0].action === 'ACKNOWLEDGE_PM_OVERDUE')[0];
    expect(row.reason).toMatch(/^shutdown overran — Acknowledged overdue cleaning for PC \(overdue by 5 day\(s\)\)/);
  });

  it('refuses a missing or too-short reason before any write (2026-12-01)', async () => {
    P.deviation.findUnique.mockResolvedValue({ id: 'dev-1', deviationNumber: 'DEV-1', ahuName: 'PC', status: 'OPEN', overdueDaysAtOpen: 5, assignedUserId: null });
    P.deviation.update.mockClear();
    for (const bad of [undefined, '', '   ', ' ok ']) {
      await expect(acknowledgeDeviation(ctx, 'dev-1', bad)).rejects.toMatchObject({ statusCode: 400, code: 'REMARKS_REQUIRED' });
    }
    expect(P.deviation.update).not.toHaveBeenCalled();
  });

  it('rejects acknowledging an already-closed deviation', async () => {
    P.deviation.findUnique.mockResolvedValue({ id: 'dev-1', status: 'CLOSED', ahuName: 'PC' });
    await expect(acknowledgeDeviation(ctx, 'dev-1', 'shutdown overran')).rejects.toThrow(/closed/i);
  });

  it('404s on a missing deviation', async () => {
    P.deviation.findUnique.mockResolvedValue(null);
    await expect(acknowledgeDeviation(ctx, 'nope', 'shutdown overran')).rejects.toThrow(/not found/i);
  });
});

describe('listDeviations — From / To (2026-12-03)', () => {
  let restore: () => void;
  beforeAll(() => { restore = pinTimeZone('Asia/Kolkata'); });
  afterAll(() => restore());
  beforeEach(() => {
    (prisma as any).deviation.findMany.mockReset().mockResolvedValue([]);
    (prisma as any).deviation.count.mockReset().mockResolvedValue(0);
  });

  it('a bare From / To is the whole scheduled DAY on both ends (DATE column = UTC midnight of that day)', async () => {
    await listDeviations({ page: 1, limit: 10, from: '2026-02-01', to: '2026-02-28' });
    const where = (prisma as any).deviation.findMany.mock.calls[0][0].where;
    expect(where.scheduledDate).toEqual({ gte: new Date('2026-02-01T00:00:00.000Z'), lte: new Date('2026-02-28T00:00:00.000Z') });
    // the count uses the same filter; the open-count badge does not
    expect((prisma as any).deviation.count.mock.calls[0][0].where.scheduledDate).toEqual(where.scheduledDate);
    expect((prisma as any).deviation.count.mock.calls[1][0].where.scheduledDate).toBeUndefined();
  });

  it('one end only, no end, and a value that is not a date', async () => {
    await listDeviations({ from: '2026-03-05' });
    expect((prisma as any).deviation.findMany.mock.calls[0][0].where.scheduledDate).toEqual({ gte: new Date('2026-03-05T00:00:00.000Z') });
    await listDeviations({});
    expect((prisma as any).deviation.findMany.mock.calls[1][0].where.scheduledDate).toBeUndefined();
    await expect(listDeviations({ to: 'soon' })).rejects.toMatchObject({ code: 'INVALID_DATE' });
  });
});
