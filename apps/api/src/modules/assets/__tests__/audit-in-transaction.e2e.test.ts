/**
 * A change never commits without its audit row (2026-12-02, same class as F-17).
 *
 * Three asset writes committed first and wrote their audit rows afterwards, on
 * their own: a failed audit write left a change with no record (§11.10(e)):
 *   - filterService.create (POST /api/hierarchy/filters, every bulk-upload row):
 *     ASSET_CREATED after the commit — and after the RFID tag's own transaction;
 *   - instanceService.create (POST /api/assets/instances): ASSET_CREATED after;
 *   - instanceService.update (PUT /api/assets/instances/:id): the FilterDetails
 *     write and the ASSET_RELATIONSHIP_DELETED / _CREATED / ASSET_UPDATED rows after
 *     (since 2026-12-10, AZ-01, that route refuses a filter; the move is proven on an AHU).
 * Each audit row now joins the transaction that makes the change. Here the audit
 * write itself is made to fail (only the named action; everything else is real)
 * and the change must not be there afterwards. A control per write shows the
 * same call succeeding with its audit row.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';

const auditFail = vi.hoisted(() => ({ action: null as string | null }));
vi.mock('../../../lib/audit.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../lib/audit.js')>();
  return {
    ...actual,
    auditLog: async (...args: Parameters<typeof actual.auditLog>) => {
      if (auditFail.action && args[0].action === auditFail.action) throw new Error(`simulated: audit write failed (${args[0].action})`);
      return actual.auditLog(...args);
    },
  };
});

import { prisma } from '../../../lib/prisma.js';
import { FoFixture } from '../../filter-operations/__tests__/support/fo-fixtures.js';
import { filterService } from '../services/filter.service.js';
import { instanceService } from '../services/instance.service.js';

const fx = new FoFixture('AITX');
let sa: { id: string; username: string };
let B1 = '';
const created: string[] = [];
const ctx = () => ({ userId: sa.username, userSub: sa.id, userRole: 'SUPER_ADMIN', ipAddress: '127.0.0.1', userAgent: 'vitest', sessionId: 'aitx' });
const audits = (action: string, targetId: string) => prisma.auditTrail.count({ where: { action, targetId } });

beforeAll(async () => {
  sa = await fx.user('sa', 'SUPER_ADMIN');
  B1 = await fx.node('BLOCK', 'B1');
}, 60_000);

afterEach(() => { auditFail.action = null; });

afterAll(async () => {
  auditFail.action = null;
  await prisma.assetIdentifier.deleteMany({ where: { assetId: { in: created } } });
  await fx.cleanup({ filterIds: created });
}, 60_000);

describe('filterService.create (typed filter create, bulk-upload rows)', () => {
  it('ASSET_CREATED fails → no filter, no asset_instances mirror, no FilterDetails', async () => {
    const ahu = await fx.node('AHU', 'FCAHU', B1);
    const name = fx.name('FCFAIL');
    auditFail.action = 'ASSET_CREATED';
    await expect(filterService.create({ name, ahuId: ahu }, ctx())).rejects.toThrow('simulated: audit write failed (ASSET_CREATED)');
    expect(await prisma.filter.count({ where: { name } })).toBe(0);
    expect(await prisma.assetInstance.count({ where: { name } })).toBe(0);
  });

  it('control: created with exactly one ASSET_CREATED row, written before the tag\'s own row', async () => {
    const ahu = await fx.node('AHU', 'FCOKAHU', B1);
    const name = fx.name('FCOK');
    const tag = `E2801170${Date.now().toString(16).toUpperCase().padStart(16, '0')}`;
    const f = await filterService.create({ name, ahuId: ahu, rfidTag: tag } as any, ctx());
    created.push(f.id);
    const rows = await prisma.auditTrail.findMany({
      where: { OR: [{ action: 'ASSET_CREATED', targetId: f.id }, { action: 'ASSET_IDENTIFIER_CREATED', afterValue: { path: ['assetId'], equals: f.id } }] },
      orderBy: { chainPosition: 'asc' },
    });
    expect(rows.map((r) => r.action)).toEqual(['ASSET_CREATED', 'ASSET_IDENTIFIER_CREATED']);
  });

  it('a refused tag leaves the filter created AND recorded (the tag is its own write)', async () => {
    const ahu = await fx.node('AHU', 'FCTAGAHU', B1);
    const holder = await fx.filter('HOLDER', ahu, null);
    const tag = `E2801171${Date.now().toString(16).toUpperCase().padStart(16, '0')}`;
    await prisma.assetIdentifier.create({ data: { assetId: holder, identifierType: 'RFID', identifierValue: tag, createdBy: 'aitx' } });
    const name = fx.name('FCTAG');
    await expect(filterService.create({ name, ahuId: ahu, rfidTag: tag } as any, ctx())).rejects.toMatchObject({ code: 'DUPLICATE_IDENTIFIER_VALUE' });
    const f = await prisma.filter.findFirst({ where: { name } });
    expect(f).not.toBeNull();
    created.push(f!.id);
    expect(await audits('ASSET_CREATED', f!.id)).toBe(1);
  });
});

describe('instanceService.create (POST /api/assets/instances)', () => {
  it('ASSET_CREATED fails → no instance, no relationships', async () => {
    const ahu = await fx.node('AHU', 'ICAHU', B1);
    const name = fx.name('ICFAIL');
    auditFail.action = 'ASSET_CREATED';
    await expect(instanceService.create({ name, templateId: await fx.template('FILTER'), parentId: ahu }, ctx()))
      .rejects.toThrow('simulated: audit write failed (ASSET_CREATED)');
    expect(await prisma.assetInstance.count({ where: { name } })).toBe(0);
    expect(await prisma.assetRelationship.count({ where: { sourceAssetId: ahu } })).toBe(0);
  });

  it('control: created with its ASSET_CREATED row naming the parent', async () => {
    const ahu = await fx.node('AHU', 'ICOKAHU', B1);
    const name = fx.name('ICOK');
    const inst = await instanceService.create({ name, templateId: await fx.template('FILTER'), parentId: ahu }, ctx());
    created.push(inst.id);
    const row = await prisma.auditTrail.findFirst({ where: { action: 'ASSET_CREATED', targetId: inst.id } });
    expect(row?.reason).toMatch(/created under/);
  });
});

describe('instanceService.update (PUT /api/assets/instances/:id)', () => {
  // AZ-01 (security audit 2026-12-10): a FILTER is no longer edited or moved
  // here (409 USE_FILTER_EDIT; its edit is PUT /api/hierarchy/filters/:id, its
  // move the Super Admin console's). The move is proven on an AHU between two
  // Blocks: the same relationship rows and ASSET_UPDATED row, in one transaction.
  async function ahuToMove(label: string) {
    const from = await fx.node('BLOCK', `${label}FROM`);
    const to = await fx.node('BLOCK', `${label}TO`);
    const a = await fx.node('AHU', `${label}AHU`, from);
    await prisma.assetRelationship.createMany({ data: [
      { sourceAssetId: from, targetAssetId: a, relationshipType: 'CONTAINS', createdBy: 'aitx' },
      { sourceAssetId: a, targetAssetId: from, relationshipType: 'CONTAINED_IN', createdBy: 'aitx' },
    ] });
    return { a, from, to };
  }
  async function unchanged(m: { a: string; from: string; to: string }) {
    expect((await prisma.assetInstance.findUnique({ where: { id: m.a } }))!.parentId).toBe(m.from);
    expect(await prisma.assetRelationship.count({ where: { sourceAssetId: m.from, targetAssetId: m.a, relationshipType: 'CONTAINS' } })).toBe(1);
    expect(await prisma.assetRelationship.count({ where: { sourceAssetId: m.to } })).toBe(0);
    for (const action of ['ASSET_RELATIONSHIP_DELETED', 'ASSET_UPDATED']) expect(await audits(action, m.a)).toBe(0);
    expect(await prisma.auditTrail.count({ where: { action: 'ASSET_RELATIONSHIP_CREATED', afterValue: { path: ['relationship', 'targetAssetId'], equals: m.a } } })).toBe(0);
  }

  it.each(['ASSET_RELATIONSHIP_DELETED', 'ASSET_RELATIONSHIP_CREATED', 'ASSET_UPDATED'])(
    'a move whose %s row fails changes NOTHING (parent, relationships, other audit rows)',
    async (action) => {
      const m = await ahuToMove(`UP${action.length}`);
      auditFail.action = action;
      await expect(instanceService.update(m.a, { parentId: m.to }, ctx(), { reason: 'Moved to the other block' }))
        .rejects.toThrow(`simulated: audit write failed (${action})`);
      await unchanged(m);
    },
  );

  it('control: the move commits with its three audit rows', async () => {
    const m = await ahuToMove('UPOK');
    await instanceService.update(m.a, { parentId: m.to }, ctx(), { reason: 'Moved to the other block' });
    expect((await prisma.assetInstance.findUnique({ where: { id: m.a } }))!.parentId).toBe(m.to);
    expect(await audits('ASSET_RELATIONSHIP_DELETED', m.a)).toBe(1);
    expect(await audits('ASSET_UPDATED', m.a)).toBe(1);
    expect(await prisma.auditTrail.count({ where: { action: 'ASSET_RELATIONSHIP_CREATED', afterValue: { path: ['relationship', 'targetAssetId'], equals: m.a } } })).toBe(1);
  });

  it('AZ-01: a filter move + Set change is refused (USE_FILTER_EDIT) and nothing is written', async () => {
    const from = await fx.node('AHU', 'FLTFROM', B1);
    const to = await fx.node('AHU', 'FLTTO', B1);
    const f = await fx.filter('FLT', from, null, { filterSet: 'SET_A' });
    await expect(instanceService.update(f, { parentId: to, filterSet: 'B' }, ctx(), { reason: 'Moved to the other AHU' }))
      .rejects.toMatchObject({ statusCode: 409, code: 'USE_FILTER_EDIT' });
    expect((await prisma.assetInstance.findUnique({ where: { id: f } }))!.parentId).toBe(from);
    expect((await prisma.filterDetails.findUnique({ where: { assetInstanceId: f } }))!.filterSet).toBe('SET_A');
    for (const action of ['ASSET_RELATIONSHIP_DELETED', 'ASSET_UPDATED']) expect(await audits(action, f)).toBe(0);
  });
});
