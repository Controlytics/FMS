/**
 * Cleaning-cycle search by code at any date range (indexing review I-4, 2026-12-03; migration 20261203190000).
 *
 * GET /api/filters/cycles?search= matches `cycle_code ILIKE '%term%'` OR the filter ids whose name matches
 * (filter-operations.service.ts list()). The code half needs a trigram GIN index: without it a one-year search for a
 * rare code took 1.3 s (MEASURED on the one-year copy), with it 3.3 ms. This locks the index, and the search shape it
 * serves, so a later change cannot quietly drop one or the other.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { prisma } from '../lib/prisma.js';

describe('Cleaning-cycle search: trigram index on cycle_code', () => {
  it('cleaning_cycles has a GIN gin_trgm_ops index on cycle_code', async () => {
    const rows = await prisma.$queryRaw<Array<{ indexdef: string }>>`
      SELECT indexdef FROM pg_indexes WHERE tablename = 'cleaning_cycles' AND indexname = 'cleaning_cycles_cycle_code_trgm_idx'`;
    expect(rows).toHaveLength(1);
    expect(rows[0].indexdef).toContain('USING gin');
    expect(rows[0].indexdef).toContain('(cycle_code gin_trgm_ops)');
  });

  it('the cycles search still matches the code with a case-insensitive contains (what the index serves)', () => {
    const src = readFileSync(join(__dirname, '..', 'modules', 'filter-operations', 'filter-operations.service.ts'), 'utf8');
    expect(src).toContain("{ cycleCode: { contains: cycleSearch, mode: 'insensitive' } }");
  });
});
