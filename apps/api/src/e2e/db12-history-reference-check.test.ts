/**
 * DB-12 (security audit 2026-12-10; operator 2026-12-11 "Daily check + warning"): a background job
 * counts history rows that point to a filter / AHU / cleaning cycle / PM visit that no longer exists,
 * changes nothing, and the Super Admin reads the last result (GET /api/system-health/history-references,
 * the dashboard banner). The orphan here is a deviation inserted with ids that exist nowhere.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp, authGet } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import {
  HISTORY_REFERENCES, historyReferenceCountSql, runHistoryReferenceCheck, lastHistoryReferenceCheck,
  resetHistoryReferenceCheckForTests, type HistoryReferenceResult,
} from '../lib/history-reference-check.js';
import { BACKGROUND_JOB_DEFS } from '../lib/background-jobs.js';
import { runSuffix, createRole, createUser, login, deleteUsers, deleteRoles, cleanupAll, createHierarchy, deleteHierarchy } from './support/owned-fixtures.js';

const S = runSuffix();
const ROLE = `DB12_${S}`;
const PW = 'Db12Check@2026x';
let app: FastifyInstance;
let saToken: string;
let userToken: string;
const ids: string[] = [];
const orphanIds: string[] = [];
let hier: Awaited<ReturnType<typeof createHierarchy>> | undefined;

const countOf = (r: HistoryReferenceResult, id: string) => r.broken.find((b) => b.id === id)?.count ?? 0;

beforeAll(async () => {
  await createRole(ROLE, ['USER_READ']);
  ids.push(await createUser(`db12_sa_${S}`.toLowerCase(), 'SUPER_ADMIN', PW, 'Db12 SA'));
  ids.push(await createUser(`db12_user_${S}`.toLowerCase(), ROLE, PW, 'Db12 User'));
  app = await buildApp();
  saToken = await login(app, `db12_sa_${S}`.toLowerCase(), PW);
  userToken = await login(app, `db12_user_${S}`.toLowerCase(), PW);
});
afterAll(async () => {
  await cleanupAll([
    ['orphans', () => prisma.$executeRawUnsafe(`DELETE FROM deviations WHERE id = ANY($1::uuid[])`, orphanIds)],
    ['hierarchy', () => deleteHierarchy(hier)],
    ['users', () => deleteUsers(ids)],
    ['roles', () => deleteRoles([ROLE])],
    ['app', () => app?.close()],
  ]);
});

describe('DB-12: the list of references', () => {
  it('every checked table and column exists as a uuid, and every parent has a uuid id', async () => {
    const cols = await prisma.$queryRawUnsafe<{ table_name: string; column_name: string; data_type: string }[]>(
      `SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'public'`);
    const type = (t: string, c: string) => cols.find((x) => x.table_name === t && x.column_name === c)?.data_type;
    for (const r of HISTORY_REFERENCES) {
      expect(type(r.table, r.column), r.id).toBe('uuid');
      expect(type(r.parent, 'id'), r.parent).toBe('uuid');
    }
  });

  it('nullable references count only a set value; nothing but plain identifiers reaches the SQL', () => {
    const fcr = HISTORY_REFERENCES.find((r) => r.id === 'fcr_items.filter_id')!;
    expect(historyReferenceCountSql(fcr)).toContain('h."filter_id" IS NOT NULL AND');
    const cyc = HISTORY_REFERENCES.find((r) => r.id === 'cleaning_cycles.filter_id')!;
    expect(historyReferenceCountSql(cyc)).not.toContain('IS NOT NULL');
    expect(() => historyReferenceCountSql({ ...cyc, table: 'cleaning_cycles; DROP TABLE x' })).toThrow(/plain identifier/);
  });

  it('it is a background job: daily at 00:15 and at start, registered and boot-run by app.ts', () => {
    const def = BACKGROUND_JOB_DEFS.find((d) => d.id === 'history_reference_check');
    expect(def).toMatchObject({ schedule: '15 0 * * *', alsoAtStart: true, label: 'History link check' });
    const appTs = readFileSync(join(__dirname, '..', 'app.ts'), 'utf8');
    expect(appTs).toContain("registerJob('history_reference_check', runHistoryReferenceCheck)");
    expect(appTs).toMatch(/for \(const id of \[[^\]]*'history_reference_check'[^\]]*\] as const\)/);
  });
});

describe('DB-12: the check finds history that points to nothing, and changes nothing', () => {
  it('a deviation whose PM visit and AHU do not exist is counted under both references; the endpoint shows it to the Super Admin only', async () => {
    resetHistoryReferenceCheckForTests();
    const none = await authGet(app, '/api/system-health/history-references', saToken);
    expect(none.statusCode).toBe(200);
    expect(none.json()).toEqual({ result: null, warning: false });

    const before = await runHistoryReferenceCheck();
    const id = randomUUID();
    orphanIds.push(id);
    await prisma.$executeRawUnsafe(
      `INSERT INTO deviations (id, pm_schedule_entry_id, ahu_id, ahu_name, scheduled_date, window_end, overdue_days_at_open, updated_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'DB12 AHU', CURRENT_DATE, CURRENT_DATE, 1, now())`,
      id, randomUUID(), randomUUID());
    const deviationsBefore = await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*)::bigint AS n FROM deviations`);

    const after = await runHistoryReferenceCheck();
    expect(countOf(after, 'deviations.pm_schedule_entry_id')).toBe(countOf(before, 'deviations.pm_schedule_entry_id') + 1);
    expect(countOf(after, 'deviations.ahu_id')).toBe(countOf(before, 'deviations.ahu_id') + 1);
    expect(after.total).toBe(before.total + 2);
    expect(after.broken.find((b) => b.id === 'deviations.ahu_id')?.label).toBe('Deviations whose AHU no longer exists');
    expect(lastHistoryReferenceCheck()).toEqual(after);
    // It changed nothing.
    expect(await prisma.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*)::bigint AS n FROM deviations`)).toEqual(deviationsBefore);

    const sa = await authGet(app, '/api/system-health/history-references', saToken);
    expect(sa.statusCode).toBe(200);
    expect(sa.json()).toEqual({ result: after, warning: true });
    const other = await authGet(app, '/api/system-health/history-references', userToken);
    expect(other.statusCode).toBe(403);

    await prisma.$executeRawUnsafe(`DELETE FROM deviations WHERE id = $1::uuid`, id);
    const cleared = await runHistoryReferenceCheck();
    expect(countOf(cleared, 'deviations.ahu_id')).toBe(countOf(before, 'deviations.ahu_id'));
    expect(cleared.total).toBe(before.total);
  });

  it('a reference to a row that exists is not counted: the same deviation with a real AHU counts only its missing PM visit', async () => {
    hier = await createHierarchy(`DB12-${S}`);
    const before = await runHistoryReferenceCheck();
    const id = randomUUID();
    orphanIds.push(id);
    await prisma.$executeRawUnsafe(
      `INSERT INTO deviations (id, pm_schedule_entry_id, ahu_id, ahu_name, scheduled_date, window_end, overdue_days_at_open, updated_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'DB12 AHU', CURRENT_DATE, CURRENT_DATE, 1, now())`,
      id, randomUUID(), hier.ahuId);
    const after = await runHistoryReferenceCheck();
    expect(countOf(after, 'deviations.ahu_id')).toBe(countOf(before, 'deviations.ahu_id'));
    expect(countOf(after, 'deviations.pm_schedule_entry_id')).toBe(countOf(before, 'deviations.pm_schedule_entry_id') + 1);
    expect(after.total).toBe(before.total + 1);
    await prisma.$executeRawUnsafe(`DELETE FROM deviations WHERE id = $1::uuid`, id);
  });
});
