/**
 * Audit Trail sorted by a column at any date range (indexing review I-2, 2026-12-03; migration 20261203180000).
 *
 * The list's sort is TOTAL - (column, chain_position, id), modules/audit/routes.ts `auditListOrderBy` - so a
 * single-column index cannot give the order: Postgres reads the whole first group and sorts it by chain_position
 * (role, one year: 7.3 s on the one-year copy). An index on (column, chain_position) gives it directly (0.6 ms).
 * This locks one such index per sortable column other than `timestamp`, and keeps the column list equal to the
 * route's `validSortFields`, so a new sortable column cannot ship without its index.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { prisma } from '../lib/prisma.js';

/** Sortable audit columns (DB names) other than timestamp, which has its own (timestamp DESC) index. */
const SORTED_COLUMNS = ['action', 'user_id', 'user_role'];

const toDb = (f: string) => f.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

describe('Audit Trail column sort: one (column, chain_position) index per sortable column', () => {
  it('every sortable column has a b-tree index on (column, chain_position)', async () => {
    const rows = await prisma.$queryRaw<Array<{ indexname: string; indexdef: string }>>`
      SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'audit_trail'`;
    for (const col of SORTED_COLUMNS) {
      const idx = rows.find((r) => r.indexname === `audit_trail_${col}_chain_position_idx`);
      expect(idx, `missing sort index for audit_trail.${col}`).toBeDefined();
      expect(idx!.indexdef).toContain('USING btree');
      expect(idx!.indexdef).toContain(`(${col}, chain_position)`);
    }
  });

  it('the replaced single-column indexes are gone (each was a leading prefix of its replacement)', async () => {
    const rows = await prisma.$queryRaw<Array<{ indexname: string }>>`
      SELECT indexname FROM pg_indexes WHERE tablename = 'audit_trail'
        AND indexname IN ('audit_trail_user_role_idx', 'audit_trail_action_idx', 'audit_trail_user_id_idx')`;
    expect(rows).toEqual([]);
  });

  it('the list above is exactly the route\'s sortable columns minus timestamp (audit/routes.ts)', () => {
    const src = readFileSync(join(__dirname, '..', 'modules', 'audit', 'routes.ts'), 'utf8');
    const m = src.match(/const validSortFields = \[([^\]]+)\]/);
    expect(m, 'validSortFields not found in audit/routes.ts').not.toBeNull();
    const fields = [...m![1].matchAll(/'(\w+)'/g)].map((x) => x[1]).filter((f) => f !== 'timestamp');
    expect(fields.map(toDb).sort()).toEqual([...SORTED_COLUMNS].sort());
  });

  it('the sort is (column, chainPosition, id), the order the index serves', async () => {
    const { auditListOrderBy } = await import('../modules/audit/routes.js');
    expect(auditListOrderBy('userRole', 'asc')).toEqual([{ userRole: 'asc' }, { chainPosition: 'asc' }, { id: 'asc' }]);
  });
});
