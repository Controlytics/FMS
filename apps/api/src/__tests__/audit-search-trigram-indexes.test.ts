/**
 * Audit Trail text search at any date range (perf audit 2026-12-03, P-3; migration 20261203170000).
 *
 * The search (modules/audit/routes.ts) ORs `ILIKE '%term%'` over seven columns. Postgres can serve that OR from
 * trigram GIN indexes (BitmapOr) only when EVERY branch has one; a single unindexed column sends the whole search
 * back to a full scan (one year, rare term: 17.8 s -> 1.5 ms with all seven, MEASURED on the one-year copy). This
 * locks the seven indexes and the extension, so a later migration cannot quietly drop one.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { prisma } from '../lib/prisma.js';

/** The column each `where.OR` branch of the audit search reads (DB names). */
const SEARCHED_COLUMNS = ['user_id', 'user_name', 'action', 'target_type', 'target_id', 'user_role', 'reason'];

describe('Audit Trail search: one trigram index per searched column', () => {
  it('pg_trgm is installed and every searched column has its GIN gin_trgm_ops index', async () => {
    const ext = await prisma.$queryRaw<Array<{ extname: string }>>`SELECT extname FROM pg_extension WHERE extname = 'pg_trgm'`;
    expect(ext).toHaveLength(1);
    const rows = await prisma.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
      SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'audit_trail' AND indexdef ILIKE '%gin_trgm_ops%'`;
    for (const col of SEARCHED_COLUMNS) {
      const idx = rows.find((r) => r.indexname === `audit_trail_${col}_trgm_idx`);
      expect(idx, `missing trigram index for audit_trail.${col}`).toBeDefined();
      expect(idx!.indexdef).toContain('USING gin');
      expect(idx!.indexdef).toContain(`(${col} gin_trgm_ops)`);
    }
  });

  it('the list above is exactly the columns the search ORs over (audit/routes.ts)', () => {
    const src = readFileSync(join(__dirname, '..', 'modules', 'audit', 'routes.ts'), 'utf8');
    const block = src.slice(src.indexOf('where.OR = ['), src.indexOf('];', src.indexOf('where.OR = [')));
    const fields = [...block.matchAll(/\{ (\w+): \{ contains: term, mode: 'insensitive' \} \}/g)].map((m) => m[1]);
    const toDb = (f: string) => f.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
    expect(fields.map(toDb).sort()).toEqual([...SEARCHED_COLUMNS].sort());
  });
});
