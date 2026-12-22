/**
 * WAPT-46 (WAPT review 2026-12-15, operator 2026-12-22 "A", DECISIONS #106): the audit trail is checked every night
 * by the Verify Chain rule (lib/nightly-chain-check.ts), the result is kept, the Super Admin reads it
 * (GET /api/system-health/audit-chain, the dashboard banner) and is notified once per new break.
 *
 * The planted break is the report's retest: one audit record of this file has its content changed in the database
 * (its seal no longer matches), the next check must report it. The record is put back afterwards.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp, authGet } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import { auditLog } from '../lib/audit.js';
import { BACKGROUND_JOB_DEFS } from '../lib/background-jobs.js';
import type { WholeChainCheck } from '../lib/whole-chain-check.js';
import {
  AUDIT_CHAIN_CHECK_CONFIG_KEY, CHAIN_CHECK_MAX_AGE_MS, chainCheckIntact, summariseChainCheck, isNewBreak,
  runNightlyChainCheck, readStoredChainCheck, chainCheckStatus, chainCheckDueAtStart, whileAuditTrailIsReplaced,
  type StoredChainCheck,
} from '../lib/nightly-chain-check.js';
import { runSuffix, createRole, createUser, login, deleteUsers, deleteRoles, cleanupAll } from './support/owned-fixtures.js';

const S = runSuffix();
const ROLE = `W46_${S}`;
const PW = 'Wapt46Check@2026x';
const SA_NAME = `w46_sa_${S}`.toLowerCase();
const TITLE = 'The audit trail check found a problem';
let app: FastifyInstance;
let saToken: string;
let userToken: string;
const userIds: string[] = [];
const startedAt = new Date();
let storedBefore: unknown = undefined; // the dev / test DB's own row, put back afterwards
let planted: { id: string; targetId: string } | null = null;

/** Each test that walks the whole shared test trail gets 60 s per walk (about 15 s each on 2026-12-22). */
const WALKS = (n: number) => n * 60_000;
const countOf = (r: StoredChainCheck, kind: string) => r.problems.find((p) => p.kind === kind)?.count ?? 0;
const notices = () => prisma.notification.count({
  where: { type: 'SYSTEM_ERROR', forRole: 'SUPER_ADMIN', title: TITLE, createdAt: { gte: startedAt } },
});

beforeAll(async () => {
  const row = await prisma.systemConfig.findUnique({ where: { configKey: AUDIT_CHAIN_CHECK_CONFIG_KEY } });
  storedBefore = row?.configValue;
  await prisma.systemConfig.deleteMany({ where: { configKey: AUDIT_CHAIN_CHECK_CONFIG_KEY } });
  await createRole(ROLE, ['USER_READ']);
  userIds.push(await createUser(SA_NAME, 'SUPER_ADMIN', PW, 'Wapt46 SA'));
  userIds.push(await createUser(`w46_user_${S}`.toLowerCase(), ROLE, PW, 'Wapt46 User'));
  app = await buildApp();
  saToken = await login(app, SA_NAME, PW);
  userToken = await login(app, `w46_user_${S}`.toLowerCase(), PW);
});

afterAll(async () => {
  await cleanupAll([
    ['planted', async () => { if (planted) await prisma.$executeRaw`UPDATE audit_trail SET target_id = ${planted.targetId} WHERE id = ${planted.id}::uuid`; }],
    ['result', async () => {
      await prisma.systemConfig.deleteMany({ where: { configKey: AUDIT_CHAIN_CHECK_CONFIG_KEY } });
      if (storedBefore !== undefined) {
        await prisma.systemConfig.create({ data: { configKey: AUDIT_CHAIN_CHECK_CONFIG_KEY, configValue: storedBefore as object, configType: 'system', requiresReauth: false, updatedBy: 'system' } });
      }
    }],
    ['notices', () => prisma.notification.deleteMany({ where: { type: 'SYSTEM_ERROR', title: TITLE, createdAt: { gte: startedAt } } })],
    ['users', () => deleteUsers(userIds)],
    ['roles', () => deleteRoles([ROLE])],
    ['app', () => app?.close()],
  ]);
});

// ── The rule, without a database ────────────────────────────────────────────────────────────────────────────────
const walk = (over: Partial<WholeChainCheck> = {}): WholeChainCheck => ({
  fromPosition: 1, highestPosition: 100, totalRows: 100, nullPositionRows: 0, windows: 1, intact: true,
  tamperingCount: 0, anomalyCount: 0, anomaliesTruncated: false, anomaliesByKind: {}, anomalies: [], seconds: 1.5, ...over,
});

describe('WAPT-46: what counts', () => {
  it('intact is the Verify Chain rule: a row with no chain position is a problem, though checkWholeChain calls it intact', () => {
    expect(chainCheckIntact({ tamperingCount: 0, nullPositionRows: 0 })).toBe(true);
    expect(chainCheckIntact({ tamperingCount: 0, nullPositionRows: 1 })).toBe(false);
    expect(chainCheckIntact({ tamperingCount: 1, nullPositionRows: 0 })).toBe(false);
    const r = summariseChainCheck(walk({ nullPositionRows: 3 }), { id: 'h', checksum: 'c' }, new Date());
    expect(r).toMatchObject({ intact: false, problemCount: 3, problems: [{ kind: 'UNCHAINED_ROW', count: 3 }] });
    expect(r.fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it('notes never warn; problems are counted, the first 20 positions kept in order, and identified by a fingerprint', () => {
    const anomalies = [
      ...Array.from({ length: 25 }, (_, i) => ({ id: `t${i}`, position: 90 - i, kind: 'PER_ROW_CHECKSUM_MISMATCH', informational: false })),
      { id: 'e1', position: 5, kind: 'EDITED_WITH_RECORD', informational: true },
      { id: 'l1', position: 6, kind: 'LEGACY_V1_KEY_ORDER', informational: true },
    ];
    const notesOnly = summariseChainCheck(walk({ anomaliesByKind: { EDITED_WITH_RECORD: 1, LEGACY_V1_KEY_ORDER: 1 }, anomalies: anomalies.slice(25) }), null, new Date());
    expect(notesOnly).toMatchObject({ intact: true, problemCount: 0, problems: [], fingerprint: null });
    expect(notesOnly.notes.map((n) => n.kind)).toEqual(['EDITED_WITH_RECORD', 'LEGACY_V1_KEY_ORDER']);

    const broken = summariseChainCheck(walk({ tamperingCount: 25, anomaliesByKind: { PER_ROW_CHECKSUM_MISMATCH: 25, EDITED_WITH_RECORD: 1, LEGACY_V1_KEY_ORDER: 1 }, anomalies }), null, new Date());
    expect(broken).toMatchObject({ intact: false, problemCount: 25, problems: [{ kind: 'PER_ROW_CHECKSUM_MISMATCH', count: 25 }] });
    expect(broken.firstProblems).toHaveLength(20);
    expect(broken.firstProblems[0]).toEqual({ position: 66, kind: 'PER_ROW_CHECKSUM_MISMATCH' });
    expect(broken.firstProblems.map((p) => p.position)).toEqual([...broken.firstProblems.map((p) => p.position)].sort((a, b) => a! - b!));

    // Same problems = same fingerprint; one more = a new one.
    const again = summariseChainCheck(walk({ tamperingCount: 25, anomaliesByKind: { PER_ROW_CHECKSUM_MISMATCH: 25 }, anomalies: anomalies.slice(0, 25) }), null, new Date());
    expect(again.fingerprint).toBe(broken.fingerprint);
    const more = summariseChainCheck(walk({ tamperingCount: 26, anomaliesByKind: { PER_ROW_CHECKSUM_MISMATCH: 26 }, anomalies: [...anomalies.slice(0, 25), { id: 'x', position: 99, kind: 'PER_ROW_CHECKSUM_MISMATCH', informational: false }] }), null, new Date());
    expect(more.fingerprint).not.toBe(broken.fingerprint);
    expect(isNewBreak(broken, null)).toBe(true);
    expect(isNewBreak(broken, notesOnly)).toBe(true);
    expect(isNewBreak(again, broken)).toBe(false);
    expect(isNewBreak(more, broken)).toBe(true);
    expect(isNewBreak(notesOnly, broken)).toBe(false);
  });

  it('it is a background job: daily at 02:30, registered by app.ts, run at start only when due', () => {
    const def = BACKGROUND_JOB_DEFS.find((d) => d.id === 'audit_chain_check');
    expect(def).toMatchObject({ schedule: '30 2 * * *', alsoAtStart: true, label: 'Audit trail check' });
    const appTs = readFileSync(join(__dirname, '..', 'app.ts'), 'utf8');
    expect(appTs).toContain("registerJob('audit_chain_check', runNightlyChainCheck)");
    expect(appTs).toMatch(/chainCheckDueAtStart\(\)[\s\S]{0,200}runJob\('audit_chain_check', 'start-up'\)/);
  });

  it('both in-app restores run inside whileAuditTrailIsReplaced', () => {
    const src = readFileSync(join(__dirname, '..', 'modules', 'backup', 'backup.service.ts'), 'utf8');
    expect(src).toMatch(/export async function restoreDump\([\s\S]{0,300}?return whileAuditTrailIsReplaced\(\(\) => restoreDumpUnguarded\(/);
    expect(src).toMatch(/export async function restore\([\s\S]{0,300}?return whileAuditTrailIsReplaced\(\(\) => restoreUnguarded\(/);
  });
});

// ── The real trail of the test database ─────────────────────────────────────────────────────────────────────────
describe('WAPT-46: the check on a real trail', () => {
  let baseline: StoredChainCheck;

  it('before any run: NOT_CHECKED, no warning, due at start; Super Admin only', async () => {
    const res = await authGet(app, '/api/system-health/audit-chain', saToken);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ state: 'NOT_CHECKED', warning: false, running: false, result: null });
    expect(await chainCheckDueAtStart()).toBe(true);
    expect((await authGet(app, '/api/system-health/audit-chain', userToken)).statusCode).toBe(403);
  });

  it('gives the same verdict as Verify Chain, keeps it, and is not due at start again', async () => {
    await runNightlyChainCheck();
    baseline = (await readStoredChainCheck())!;
    const vc = (await authGet(app, '/api/audit/verify-chain', saToken)).json() as {
      intact: boolean; unchainedRows: number; highestPosition: number | null;
      anomalies: Array<{ kind: string; informational?: boolean }>;
    };
    expect(baseline.intact).toBe(vc.intact);
    expect(countOf(baseline, 'UNCHAINED_ROW')).toBe(vc.unchainedRows);
    const counted = vc.anomalies.filter((a) => !a.informational && a.kind !== 'UNCHAINED_ROW');
    expect(baseline.problemCount - countOf(baseline, 'UNCHAINED_ROW')).toBe(counted.length);
    expect(baseline.highestPosition).not.toBeNull();
    expect(baseline.headId).toBeTruthy();
    expect(await chainCheckDueAtStart()).toBe(false);

    const res = (await authGet(app, '/api/system-health/audit-chain', saToken)).json();
    expect(res.state).toBe(baseline.intact ? 'INTACT' : 'PROBLEMS');
    expect(res.warning).toBe(!baseline.intact);
    expect(res.result).toMatchObject({ checkedAt: baseline.checkedAt, totalRows: baseline.totalRows, intact: baseline.intact });
  }, WALKS(2));

  it('a record changed in the database is reported, the Super Admins are notified ONCE, and the banner warns', async () => {
    const id = await auditLog({ userId: SA_NAME, userRole: 'SUPER_ADMIN', action: 'CONFIG_CHANGED', targetType: 'system_config', targetId: `wapt46-${S}`, afterValue: { test: 'WAPT-46' } });
    const [{ chain_position }] = await prisma.$queryRaw<Array<{ chain_position: bigint }>>`SELECT chain_position FROM audit_trail WHERE id = ${id}::uuid`;
    planted = { id, targetId: `wapt46-${S}` };
    await prisma.$executeRaw`UPDATE audit_trail SET target_id = ${`wapt46-${S}-changed`} WHERE id = ${id}::uuid`;
    const noticesBefore = await notices();

    const r1 = await runNightlyChainCheck();
    const broken = (await readStoredChainCheck())!;
    expect(r1.intact).toBe(false);
    expect(countOf(broken, 'PER_ROW_CHECKSUM_MISMATCH')).toBe(countOf(baseline, 'PER_ROW_CHECKSUM_MISMATCH') + 1);
    expect(broken.problemCount).toBe(baseline.problemCount + 1);
    expect(r1.notified).toBe(true);
    expect(await notices()).toBe(noticesBefore + 1);
    if (broken.problemCount <= 20) expect(broken.firstProblems).toContainEqual({ position: Number(chain_position), kind: 'PER_ROW_CHECKSUM_MISMATCH' });

    const res = (await authGet(app, '/api/system-health/audit-chain', saToken)).json();
    expect(res).toMatchObject({ state: 'PROBLEMS', warning: true });
    expect(res.result.problems).toContainEqual({ kind: 'PER_ROW_CHECKSUM_MISMATCH', label: 'Records whose content no longer matches their seal', count: countOf(broken, 'PER_ROW_CHECKSUM_MISMATCH') });

    // The same break the next night: no second notice.
    const r2 = await runNightlyChainCheck();
    expect(r2.notified).toBe(false);
    expect(await notices()).toBe(noticesBefore + 1);

    // Put back: the trail is as it was before the test.
    await prisma.$executeRaw`UPDATE audit_trail SET target_id = ${planted.targetId} WHERE id = ${id}::uuid`;
    planted = null;
    await runNightlyChainCheck();
    const fixed = (await readStoredChainCheck())!;
    expect(fixed.intact).toBe(baseline.intact);
    expect(fixed.problemCount).toBe(baseline.problemCount);
    expect((await authGet(app, '/api/system-health/audit-chain', saToken)).json().state).toBe(baseline.intact ? 'INTACT' : 'PROBLEMS');
  }, WALKS(3));

  it('a result about another trail (its newest checked record changed or gone) is not repeated: CHANGED_SINCE_CHECK, due at start', async () => {
    const kept = (await readStoredChainCheck())!;
    await prisma.systemConfig.update({ where: { configKey: AUDIT_CHAIN_CHECK_CONFIG_KEY }, data: { configValue: { ...kept, headChecksum: 'not-this-trail' } as object } });
    expect(await chainCheckStatus()).toMatchObject({ state: 'CHANGED_SINCE_CHECK', warning: true });
    expect(await chainCheckDueAtStart()).toBe(true);
    expect((await authGet(app, '/api/system-health/audit-chain', saToken)).json()).toMatchObject({ state: 'CHANGED_SINCE_CHECK', warning: true });

    // Same trail, but more than a day old: due at start, still shown.
    const old = new Date(Date.now() - CHAIN_CHECK_MAX_AGE_MS - 60_000).toISOString();
    await prisma.systemConfig.update({ where: { configKey: AUDIT_CHAIN_CHECK_CONFIG_KEY }, data: { configValue: { ...kept, checkedAt: old } as object } });
    expect((await chainCheckStatus()).state).toBe(kept.intact ? 'INTACT' : 'PROBLEMS');
    expect(await chainCheckDueAtStart()).toBe(true);
    await prisma.systemConfig.update({ where: { configKey: AUDIT_CHAIN_CHECK_CONFIG_KEY }, data: { configValue: kept as object } });
    expect(await chainCheckDueAtStart()).toBe(false);
  });

  it('never keeps a walk read across an in-app restore, and a failed run keeps the last result', async () => {
    const kept = (await readStoredChainCheck())!;
    await whileAuditTrailIsReplaced(async () => {
      await expect(runNightlyChainCheck()).rejects.toMatchObject({ code: 'RESTORE_RUNNING' });
    });
    const running = runNightlyChainCheck(); // walks with the generation it read before its first await
    await whileAuditTrailIsReplaced(async () => undefined);
    await expect(running).rejects.toMatchObject({ code: 'RESTORE_DURING_CHECK' });
    expect(await readStoredChainCheck()).toEqual(kept);
  }, WALKS(1));
});
