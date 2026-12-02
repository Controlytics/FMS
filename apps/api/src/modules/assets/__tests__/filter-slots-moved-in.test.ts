/**
 * loadFilterSlots: "moved in later" is read from the AHU → filter CONTAINS row
 * (2026-12-02, F-12). The filter is now found by id in a Map instead of
 * `withParent.find(...)` per relationship (filters × relationships of blocking
 * CPU: 63–118 ms per call at 3,000 filters, and the tablet's pending map now
 * passes every AHU's filters at once). Same result, including which row wins
 * when the same filter is passed twice: the FIRST, as with `find`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../lib/prisma.js', () => ({
  prisma: {
    assetRelationship: { findMany: vi.fn() },
    assetInstance: { findMany: vi.fn(async () => []) },
    $queryRaw: vi.fn(async () => []), // no FILTER_REPLACED links
  },
}));

import { prisma } from '../../../lib/prisma.js';
import { loadFilterSlots, type SlotFilter } from '../filter-slots.js';

const P = prisma as any;
const T0 = new Date('2026-01-01T00:00:00Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const f = (id: string, parentId: string | null, createdMin = 0, approvedMin: number | null = null): SlotFilter =>
  ({ id, parentId, createdAt: at(createdMin), approvedAt: approvedMin == null ? null : at(approvedMin) });

beforeEach(() => vi.clearAllMocks());

describe('loadFilterSlots — moved in later', () => {
  it('a CONTAINS row from the filter\'s own AHU written more than a minute after it means "moved in": it joins then', async () => {
    P.assetRelationship.findMany.mockResolvedValue([
      { sourceAssetId: 'A', targetAssetId: 'moved', createdAt: at(600) },
      { sourceAssetId: 'A', targetAssetId: 'created', createdAt: at(0.5) },   // same transaction as the create
      { sourceAssetId: 'B', targetAssetId: 'elsewhere', createdAt: at(900) }, // from another AHU: ignored
    ]);
    const slots = await loadFilterSlots([f('moved', 'A'), f('created', 'A'), f('elsewhere', 'A'), f('orphan', null)], at(-1));
    expect(slots.get('moved')).toEqual({ joinedAt: at(600), lineage: ['moved'] });
    expect(slots.get('created')).toEqual({ joinedAt: at(0), lineage: ['created'] });
    expect(slots.get('elsewhere')).toEqual({ joinedAt: at(0), lineage: ['elsewhere'] });
    expect(slots.get('orphan')).toEqual({ joinedAt: at(0), lineage: ['orphan'] });
    // Only filters with a parent are looked up.
    expect(P.assetRelationship.findMany.mock.calls[0][0].where.targetAssetId.in).toEqual(['moved', 'created', 'elsewhere']);
  });

  it('the same filter passed twice: the FIRST row decides, as with find()', async () => {
    P.assetRelationship.findMany.mockResolvedValue([{ sourceAssetId: 'A', targetAssetId: 'dup', createdAt: at(600) }]);
    // First row says parent A → the row from A counts → moved in at 600.
    expect((await loadFilterSlots([f('dup', 'A'), f('dup', 'B')], at(-1))).get('dup')?.joinedAt).toEqual(at(600));
    // First row says parent B → the row from A does not match it.
    expect((await loadFilterSlots([f('dup', 'B'), f('dup', 'A')], at(-1))).get('dup')?.joinedAt).toEqual(at(0));
  });

  it('approval later than the move is the join time (the later of the two)', async () => {
    P.assetRelationship.findMany.mockResolvedValue([{ sourceAssetId: 'A', targetAssetId: 'x', createdAt: at(600) }]);
    expect((await loadFilterSlots([f('x', 'A', 0, 900)], at(-1))).get('x')?.joinedAt).toEqual(at(900));
  });

  it('thousands of filters: every one is matched to its own relationship', async () => {
    const filters = Array.from({ length: 3000 }, (_, i) => f(`f${i}`, `ahu${i % 150}`));
    P.assetRelationship.findMany.mockResolvedValue(filters.map((x, i) => ({
      sourceAssetId: x.parentId, targetAssetId: x.id, createdAt: at(i % 2 === 0 ? 600 : 0),
    })));
    const slots = await loadFilterSlots(filters, at(10_000)); // since after every creation: no lineage walk
    expect(slots.size).toBe(3000);
    expect(slots.get('f0')?.joinedAt).toEqual(at(600));
    expect(slots.get('f1')?.joinedAt).toEqual(at(0));
    expect(slots.get('f2998')?.joinedAt).toEqual(at(600));
    expect(slots.get('f2999')?.joinedAt).toEqual(at(0));
    expect(P.$queryRaw).not.toHaveBeenCalled();
  });
});
