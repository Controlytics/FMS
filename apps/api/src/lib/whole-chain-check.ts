/**
 * The whole audit trail through the app's own verifier, in windows (moved here 2026-12-17 from
 * scripts/restore-database-helper.mjs `verify-chain`, unchanged, so the restore tool and the app share ONE walk).
 *
 * Users: the server restore tool (helper `verify-chain`, before and after a restore) and the app's check of a large
 * backup upload (modules/backup/large-backup.ts), which verifies the CURRENT chain while the application still runs so
 * a large restore does not spend that time with the application stopped (DECISIONS #91).
 *
 * Written when the app's verifyAuditChain loaded every requested row at once, which does not fit at production volume
 * (7.4 M rows at one year). Since DB-07 (2026-12-10) it reads 5,000 positions per query itself; this outer walk stays
 * correct and unchanged (a ranged call never reports UNCHAINED_ROW). Windows OVERLAP BY ONE ROW: the verifier treats
 * the first row of each call as a genesis (no link or gap check), so window k+1 starts AT the last row of window k and
 * that row's successor link is checked inside window k+1. Same technique as
 * tests/performance/data-generation/verify-perf-chain.ts.
 */
import { prisma } from './prisma.js';
import { verifyAuditChain } from './audit-verify.js';

/** PowerShell 5.1's ConvertFrom-Json refuses JSON over 2 MB, so at most this many anomalies are listed (the counts per kind are always complete). */
export const MAX_LISTED_ANOMALIES = 10000;

export interface WholeChainCheck {
  fromPosition: number | null;
  highestPosition: number | null;
  totalRows: number;
  nullPositionRows: number;
  windows: number;
  intact: boolean;
  tamperingCount: number;
  anomalyCount: number;
  anomaliesTruncated: boolean;
  anomaliesByKind: Record<string, number>;
  anomalies: Array<{ id: string; position: number | string | null; kind: string; informational: boolean }>;
  seconds: number;
}

export async function checkWholeChain(
  opts: { fromPosition?: number; windowSize?: number; onProgress?: (msg: string) => void } = {},
): Promise<WholeChainCheck> {
  const windowSize = opts.windowSize ?? 200000;
  const fromPosition = opts.fromPosition ?? 0;
  const t0 = Date.now();
  const bounds = await prisma.$queryRawUnsafe<Array<{ lo: string | null; hi: string | null }>>(
    'SELECT min(chain_position)::text AS lo, max(chain_position)::text AS hi FROM audit_trail WHERE chain_position >= $1', BigInt(fromPosition));
  let lo = bounds[0]?.lo == null ? null : Number(bounds[0].lo);
  const last = bounds[0]?.hi == null ? null : Number(bounds[0].hi);
  const first = lo;
  const anomaliesByKind: Record<string, number> = {};
  const anomalies: WholeChainCheck['anomalies'] = [];
  const seen = new Set<string>();
  let tamperingCount = 0;
  let totalRows = 0;
  let windows = 0;
  let highest: number | null = null;
  while (lo != null && last != null) {
    const hiRow = await prisma.$queryRawUnsafe<Array<{ p: string }>>(
      'SELECT chain_position::text AS p FROM audit_trail WHERE chain_position >= $1 ORDER BY chain_position OFFSET $2 LIMIT 1',
      BigInt(lo), windowSize - 1);
    const hi = hiRow[0] ? Number(hiRow[0].p) : last;
    // DB-02 (2026-12-10): the first window starts at the REQUESTED position and the last one has no end, so the app's
    // own start check (the keyed chain must begin at AUDIT_CHAIN_KEYED_FROM) and tail check (the trail must reach
    // audit_chain_head) run here too. Same rows either way.
    const r = await verifyAuditChain({
      fromPosition: windows === 0 ? fromPosition : lo,
      toPosition: hi >= last ? undefined : hi,
    });
    windows++;
    totalRows += r.totalRowsChecked - (windows > 1 ? 1 : 0);
    if (r.highestPosition != null) highest = Number(r.highestPosition);
    for (const a of r.anomalies) {
      const key = `${a.id}:${a.kind}`;
      if (seen.has(key)) continue;
      seen.add(key);
      anomaliesByKind[a.kind] = (anomaliesByKind[a.kind] ?? 0) + 1;
      if (!a.informational && !a.kind.startsWith('LEGACY_')) tamperingCount++;
      if (anomalies.length < MAX_LISTED_ANOMALIES) {
        anomalies.push({ id: a.id, position: a.position as number | string | null, kind: a.kind, informational: !!a.informational });
      }
    }
    opts.onProgress?.(`chain: ${totalRows} rows checked (window ${windows}, up to position ${hi})`);
    if (hi >= last) break;
    lo = hi;
  }
  // Rows with no chain_position are outside every window above; count them so a NULL position is reported rather
  // than silently skipped.
  const nulls = await prisma.$queryRawUnsafe<Array<{ n: string }>>('SELECT count(*)::text AS n FROM audit_trail WHERE chain_position IS NULL');
  return {
    fromPosition: first,
    highestPosition: highest,
    totalRows,
    nullPositionRows: Number(nulls[0].n),
    windows,
    intact: tamperingCount === 0,
    tamperingCount,
    anomalyCount: seen.size,
    anomaliesTruncated: seen.size > anomalies.length,
    anomaliesByKind,
    anomalies,
    seconds: Math.round((Date.now() - t0) / 100) / 10,
  };
}
