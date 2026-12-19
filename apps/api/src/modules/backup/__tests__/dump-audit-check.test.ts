/**
 * INJ-06, rest (operator "Check both", 2026-12-14; DECISIONS #69): the .dump restore's audit-history check.
 *
 * - The comparison runs its real SQL on digilog_test_db: a scratch schema stands in for the parked live trail,
 *   holding copies of real audit rows, and public.audit_trail stands in for what the archive loaded. It only
 *   reads public; the scratch schema is dropped after.
 * - The Verify Chain walk is the existing one (lib/audit-verify.ts, its own tests); here it is a fake, so the
 *   test checks what it is asked (the archive's last position) and how its answer is judged.
 * - WAPT-14 (DECISIONS #88): which server copies the restore keeps is the real rule (live-audit-copies.ts, its own
 *   test on real redactions and edits) behind a pass-through spy, so a test can name the rows it keeps.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import type { VerifyChainResult, ChainAnomaly } from '../../../lib/audit-verify.js';

const verify = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock('../../../lib/audit-verify.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  verifyAuditChain: verify.fn,
}));

const live = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock('../live-audit-copies.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../live-audit-copies.js')>();
  live.fn.mockImplementation(real.liveAuditCopiesToKeepFromPark);
  return { ...real, liveAuditCopiesToKeepFromPark: live.fn };
});

import { prisma } from '../../../lib/prisma.js';
import { findChangedAuditRecords, dumpAuditReport, dumpAuditHistoryOk, checkDumpAuditHistory } from '../dump-audit-check.js';
import { chainReportProblemCount } from '../backup.repository.js';

const walk = (over: Partial<VerifyChainResult> = {}): VerifyChainResult => ({
  totalRowsChecked: 100, preChainRows: 0, chainedRows: 100, highestPosition: 100, anomalies: [],
  legacyKeyOrderRows: { proven: 0, unverifiable: 0 }, recordedChanges: { edited: 0, deleted: 0 }, unchainedRows: 0, intact: true, ...over,
});
const anomaly = (kind: ChainAnomaly['kind'], position: number, informational = false): ChainAnomaly =>
  ({ kind, position, id: `row-${position}`, message: kind, ...(informational ? { informational: true } : {}) });

describe('the decision and the report (pure)', () => {
  it('counted anomalies split into broken links, rows that do not verify and rows outside the chain; informational ones are left out', () => {
    const w = walk({
      intact: false,
      unchainedRows: 1,
      recordedChanges: { edited: 2, deleted: 3 },
      anomalies: [
        anomaly('PER_ROW_CHECKSUM_MISMATCH', 4), anomaly('KEYED_ERA_DOWNGRADE', 5), anomaly('REDACTED_ROW_MISMATCH', 6),
        anomaly('CHAIN_LINK_MISMATCH', 7), anomaly('CHAIN_POSITION_GAP', 8), anomaly('CHAIN_START_MISSING', 1),
        anomaly('LEGACY_V1_KEY_ORDER', 2, true), anomaly('REDACTION_PARTIALLY_VERIFIED', 9, true),
        anomaly('EDITED_WITH_RECORD', 10, true), anomaly('DELETED_WITH_RECORD', 11, true),
        // WAPT-10 (DECISIONS #87): a row with no chain position counts, on its own line, not as a checksum failure.
        anomaly('UNCHAINED_ROW', -1),
      ],
    });
    const r = dumpAuditReport(w, { count: 2, samples: [{ id: 'c1', position: '40' }, { id: 'c2', position: null }] });
    expect(r).toMatchObject({
      totalRows: 100, preChainRows: 0, chainedRows: 100, checksumFailures: 3, linkFailures: 3, changedRecords: 2,
      unchainedRows: 1, editedWithRecord: 2, deletedWithRecord: 3,
    });
    expect(r.samples).toHaveLength(5);
    expect(r.samples.map((s) => s.kind)).toEqual(['checksum', 'checksum', 'checksum', 'link', 'link']);
    const onlyUnchained = dumpAuditReport(walk({ intact: false, unchainedRows: 1, anomalies: [anomaly('UNCHAINED_ROW', -1)] }), { count: 0, samples: [] });
    expect(onlyUnchained).toMatchObject({ checksumFailures: 0, linkFailures: 0, unchainedRows: 1 });
    expect(onlyUnchained.samples).toEqual([{ index: -1, id: 'row--1', position: null, kind: 'unchained' }]);
    const onlyChanged = dumpAuditReport(walk(), { count: 2, samples: [{ id: 'c1', position: '40' }, { id: 'c2', position: null }] });
    expect(onlyChanged.samples).toEqual([
      { index: 40, id: 'c1', position: '40', kind: 'changed' },
      { index: -1, id: 'c2', position: null, kind: 'changed' },
    ]);
  });

  it('a broken signature link (WAPT-45) is counted on its own line, never as a checksum failure, and refuses', () => {
    const w = walk({ intact: false, anomalies: [anomaly('SIGNATURE_LINK_INVALID', 12), anomaly('SIGNATURE_LINK_INVALID', 14)] });
    const r = dumpAuditReport(w, { count: 0, samples: [] });
    expect(r).toMatchObject({ checksumFailures: 0, linkFailures: 0, signatureLinkFailures: 2 });
    expect(r.samples.map((s) => [s.id, s.kind])).toEqual([['row-12', 'signature'], ['row-14', 'signature']]);
    expect(chainReportProblemCount(r)).toBe(2);
    expect(dumpAuditHistoryOk(w, { count: 0, samples: [] })).toBe(false);
  });

  it('restores only when the walk is intact AND no record of this server changes', () => {
    expect(dumpAuditHistoryOk(walk(), { count: 0, samples: [] })).toBe(true);
    // informational anomalies alone keep `intact` true
    expect(dumpAuditHistoryOk(walk({ anomalies: [anomaly('LEGACY_V1_KEY_ORDER', 2, true)] }), { count: 0, samples: [] })).toBe(true);
    expect(dumpAuditHistoryOk(walk({ intact: false, anomalies: [anomaly('CHAIN_LINK_MISMATCH', 7)] }), { count: 0, samples: [] })).toBe(false);
    expect(dumpAuditHistoryOk(walk(), { count: 1, samples: [{ id: 'x', position: '1' }] })).toBe(false);
  });
});

describe('findChangedAuditRecords (real SQL on the test database)', () => {
  const keep = `inj06_${randomBytes(6).toString('hex')}`;
  let ids: Array<{ id: string; chain_position: bigint }>;

  beforeAll(async () => {
    ids = await prisma.$queryRawUnsafe(
      `SELECT id::text AS id, chain_position FROM public.audit_trail WHERE chain_position IS NOT NULL AND redacted_at IS NULL
        ORDER BY chain_position DESC LIMIT 3`,
    );
    expect(ids).toHaveLength(3);
  });
  beforeEach(async () => {
    // A fresh "parked live trail": exact copies of three real rows, plus one row the "archive" does not hold.
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${keep} CASCADE`);
    await prisma.$executeRawUnsafe(`CREATE SCHEMA ${keep}`);
    await prisma.$executeRawUnsafe(
      `CREATE TABLE ${keep}.audit_trail AS SELECT * FROM public.audit_trail WHERE id = ANY($1::uuid[])`, ids.map((r) => r.id),
    );
    await prisma.$executeRawUnsafe(
      `INSERT INTO ${keep}.audit_trail SELECT * FROM ${keep}.audit_trail WHERE id = $1::uuid`, ids[0].id,
    );
    await prisma.$executeRawUnsafe(
      `UPDATE ${keep}.audit_trail SET id = gen_random_uuid(), reason = 'only on this server'
        WHERE ctid = (SELECT max(ctid) FROM ${keep}.audit_trail WHERE id = $1::uuid)`, ids[0].id,
    );
  });
  afterAll(async () => {
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS ${keep} CASCADE`);
  });

  it('identical records, and a record only this server has, are not changes', async () => {
    expect(await findChangedAuditRecords(keep)).toEqual({ count: 0, samples: [] });
  });

  it('any content change is counted and named: a field, a NULL that became a value, a redaction', async () => {
    await prisma.$executeRawUnsafe(`UPDATE ${keep}.audit_trail SET reason = coalesce(reason, '') || ' (edited)' WHERE id = $1::uuid`, ids[0].id);
    await prisma.$executeRawUnsafe(`UPDATE ${keep}.audit_trail SET redacted_at = now(), redacted_by = 'x', redaction_reason = 'test', after_value = NULL WHERE id = $1::uuid`, ids[1].id);
    const res = await findChangedAuditRecords(keep);
    expect(res.count).toBe(2);
    // in chain order
    expect(res.samples).toEqual([
      { id: ids[1].id, position: String(ids[1].chain_position) },
      { id: ids[0].id, position: String(ids[0].chain_position) },
    ]);
    await prisma.$executeRawUnsafe(`UPDATE ${keep}.audit_trail SET user_agent = NULL WHERE id = $1::uuid`, ids[2].id);
    const withNull = await findChangedAuditRecords(keep);
    const originalAgent = (await prisma.$queryRawUnsafe<Array<{ ua: string | null }>>(`SELECT user_agent AS ua FROM public.audit_trail WHERE id = $1::uuid`, ids[2].id))[0].ua;
    expect(withNull.count).toBe(originalAgent == null ? 2 : 3);
  });

  it('WAPT-14: a record whose server copy the restore keeps is not counted', async () => {
    await prisma.$executeRawUnsafe(`UPDATE ${keep}.audit_trail SET reason = coalesce(reason, '') || ' (edited)' WHERE id = $1::uuid`, ids[0].id);
    await prisma.$executeRawUnsafe(`UPDATE ${keep}.audit_trail SET reason = coalesce(reason, '') || ' (edited)' WHERE id = $1::uuid`, ids[1].id);
    expect((await findChangedAuditRecords(keep)).count).toBe(2);
    expect(await findChangedAuditRecords(keep, [ids[0].id])).toEqual({ count: 1, samples: [{ id: ids[1].id, position: String(ids[1].chain_position) }] });
  });

  it('a different chain position alone is not a change (an earlier restore may have renumbered a carried row)', async () => {
    await prisma.$executeRawUnsafe(`UPDATE ${keep}.audit_trail SET chain_position = chain_position + 1000000 WHERE id = $1::uuid`, ids[0].id);
    expect((await findChangedAuditRecords(keep)).count).toBe(0);
  });

  it('a column only one side has is not compared (an archive from an older version)', async () => {
    await prisma.$executeRawUnsafe(`ALTER TABLE ${keep}.audit_trail DROP COLUMN user_agent`);
    expect((await findChangedAuditRecords(keep)).count).toBe(0);
  });

  it('refuses an unsafe schema name before running any SQL', async () => {
    await expect(findChangedAuditRecords('x"; DROP TABLE audit_trail; --')).rejects.toThrow(/unsafe SQL identifier/);
  });

  describe('checkDumpAuditHistory', () => {
    it('walks the restored trail up to its last position and refuses on a broken walk or a changed record', async () => {
      const [{ m }] = await prisma.$queryRawUnsafe<Array<{ m: bigint }>>('SELECT max(chain_position) AS m FROM public.audit_trail');
      verify.fn.mockResolvedValueOnce(walk());
      expect(await checkDumpAuditHistory(keep)).toMatchObject({ ok: true, report: { changedRecords: 0, checksumFailures: 0, linkFailures: 0 } });
      expect(verify.fn).toHaveBeenLastCalledWith({ toPosition: Number(m), includeUnchained: true });

      verify.fn.mockResolvedValueOnce(walk({ intact: false, anomalies: [anomaly('CHAIN_POSITION_GAP', 12)] }));
      expect(await checkDumpAuditHistory(keep)).toMatchObject({ ok: false, report: { linkFailures: 1, changedRecords: 0 } });

      await prisma.$executeRawUnsafe(`UPDATE ${keep}.audit_trail SET action = 'FORGED' WHERE id = $1::uuid`, ids[2].id);
      verify.fn.mockResolvedValueOnce(walk());
      expect(await checkDumpAuditHistory(keep)).toMatchObject({ ok: false, report: { changedRecords: 1, checksumFailures: 0, linkFailures: 0 } });
      // the real rule ran on this park: nothing here is a recorded change, so nothing was kept
      expect(live.fn).toHaveBeenLastCalledWith(expect.anything(), keep);
      await expect(live.fn.mock.results.at(-1)!.value).resolves.toEqual([]);
    });

    it('WAPT-14: a record the restore keeps from this server (redacted / edited after the archive) does not refuse it', async () => {
      await prisma.$executeRawUnsafe(`UPDATE ${keep}.audit_trail SET redacted_at = now(), redacted_by = 'x', redaction_reason = 'test', after_value = NULL WHERE id = $1::uuid`, ids[2].id);
      live.fn.mockResolvedValueOnce([{ id: ids[2].id, position: String(ids[2].chain_position), recordIds: ['r-1'] }]);
      verify.fn.mockResolvedValueOnce(walk());
      expect(await checkDumpAuditHistory(keep)).toMatchObject({ ok: true, report: { changedRecords: 0 } });
      // any other changed record still refuses
      await prisma.$executeRawUnsafe(`UPDATE ${keep}.audit_trail SET action = 'FORGED' WHERE id = $1::uuid`, ids[1].id);
      live.fn.mockResolvedValueOnce([{ id: ids[2].id, position: String(ids[2].chain_position), recordIds: ['r-1'] }]);
      verify.fn.mockResolvedValueOnce(walk());
      expect(await checkDumpAuditHistory(keep)).toMatchObject({ ok: false, report: { changedRecords: 1, samples: [{ id: ids[1].id, kind: 'changed' }] } });
    });
  });
});
