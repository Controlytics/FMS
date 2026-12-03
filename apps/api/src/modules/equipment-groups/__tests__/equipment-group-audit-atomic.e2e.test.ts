/**
 * No equipment-group change commits without its audit row (2026-12-03, the
 * audit-in-transaction sweep; same class as users/user-change-audit-atomic).
 *
 * create (group + 3 instruments), update (EquipmentGroupVersion snapshot, version
 * bump, group + instrument rows) and delete (soft: isActive=false) used to commit
 * and THEN write the audit row on its own: an audit write that failed left a
 * committed change with no §11 record. Each now writes the row through the
 * change's own transaction.
 *
 * Against the real database: the audit write is made to fail (every other call
 * goes to the real auditLog, chain lock included), and the group, its instruments
 * and its version history must be exactly as before; with the audit working, the
 * same call commits with exactly one audit row.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';

const { failOn } = vi.hoisted(() => ({ failOn: new Set<string>() }));
vi.mock('../../../lib/audit.js', async (orig) => {
  const real = await orig<typeof import('../../../lib/audit.js')>();
  return {
    ...real,
    auditLog: (entry: Parameters<typeof real.auditLog>[0], tx?: Parameters<typeof real.auditLog>[1]) =>
      failOn.has(entry.action) ? Promise.reject(new Error(`simulated: the ${entry.action} audit write failed`)) : real.auditLog(entry, tx),
  };
});

import { prisma } from '../../../lib/prisma.js';
import { FoFixture } from '../../filter-operations/__tests__/support/fo-fixtures.js';
import { EquipmentGroupsService } from '../equipment-groups.service.js';

const fx = new FoFixture('EGAT');
const svc = new EquipmentGroupsService();
const REASON = 'Atomic audit test reason';
let sa: { id: string; username: string };
let blockId = '';
const ctx = () => ({ userId: sa.username, userSub: sa.id, userRole: 'SUPER_ADMIN', ipAddress: '127.0.0.1', userAgent: 'vitest', sessionId: 'egat' });

const instrument = (n: number, opMax = 20) => ({
  serialNumber: `SN-${n}`, instrumentId: `INS-${n}`, uom: 'bar',
  instrumentMin: 0, instrumentMax: 100, operatingMin: 10, operatingMax: opMax, leastCount: 0.1,
});
const instruments = (opMax = 20) => [instrument(1, opMax), instrument(2, opMax), instrument(3, opMax)];

const snapshot = async (id: string) => ({
  group: await prisma.equipmentGroup.findUnique({ where: { id }, include: { instruments: { orderBy: { sortOrder: 'asc' } } } }),
  versions: await prisma.equipmentGroupVersion.findMany({ where: { groupId: id }, orderBy: { versionNumber: 'asc' } }),
  audit: await prisma.auditTrail.count({ where: { targetType: 'equipment_group', targetId: id } }),
});

async function expectNothingChanges(id: string, action: string, call: () => Promise<unknown>) {
  const before = await snapshot(id);
  failOn.add(action);
  try {
    await expect(call()).rejects.toThrow(`simulated: the ${action} audit write failed`);
  } finally {
    failOn.delete(action);
  }
  expect(await snapshot(id)).toEqual(before);
}

const auditCount = (action: string, id: string) => prisma.auditTrail.count({ where: { action, targetType: 'equipment_group', targetId: id } });

async function newGroup(label: string) {
  const g = await svc.create(ctx(), { name: fx.name(label), blockId, instruments: instruments() }, REASON);
  fx.equipmentGroupIds.push(g!.id);
  return g!;
}

beforeAll(async () => {
  sa = await fx.user('sa', 'SUPER_ADMIN');
  blockId = await fx.node('BLOCK', 'B');
}, 60_000);
afterEach(() => { failOn.clear(); });
afterAll(async () => { await fx.cleanup(); }, 60_000);

describe('equipment-group writes and their audit rows commit together', () => {
  it('create (group + 3 instruments)', async () => {
    const name = fx.name('CREATE');
    failOn.add('EQUIPMENT_GROUP_CREATED');
    await expect(svc.create(ctx(), { name, blockId, instruments: instruments() }, REASON))
      .rejects.toThrow('simulated: the EQUIPMENT_GROUP_CREATED audit write failed');
    failOn.clear();
    expect(await prisma.equipmentGroup.count({ where: { name } })).toBe(0);
    expect(await prisma.equipmentGroupInstrument.count({ where: { group: { name } } })).toBe(0);

    const g = await svc.create(ctx(), { name, blockId, instruments: instruments() }, REASON);
    fx.equipmentGroupIds.push(g!.id);
    expect(g!.instruments).toHaveLength(3);
    expect(await auditCount('EQUIPMENT_GROUP_CREATED', g!.id)).toBe(1);
  });

  it('update (version snapshot + group + instruments)', async () => {
    const g = await newGroup('UPD');
    await expectNothingChanges(g.id, 'EQUIPMENT_GROUP_UPDATED',
      () => svc.update(ctx(), g.id, { name: fx.name('RENAMED'), instruments: instruments(30) }, REASON));

    const renamed = fx.name('RENAMED');
    await svc.update(ctx(), g.id, { name: renamed, instruments: instruments(30) }, REASON);
    const after = await snapshot(g.id);
    expect(after.group).toMatchObject({ name: renamed, version: g.version + 1 });
    expect(after.group!.instruments.map((i) => i.operatingMax)).toEqual([30, 30, 30]);
    expect(after.versions.map((v) => v.versionNumber)).toEqual([g.version]);
    expect(await auditCount('EQUIPMENT_GROUP_UPDATED', g.id)).toBe(1);
  });

  it('delete (soft)', async () => {
    const g = await newGroup('DEL');
    await expectNothingChanges(g.id, 'EQUIPMENT_GROUP_DELETED', () => svc.delete(ctx(), g.id, REASON));
    await svc.delete(ctx(), g.id, REASON);
    expect((await prisma.equipmentGroup.findUniqueOrThrow({ where: { id: g.id } })).isActive).toBe(false);
    expect(await auditCount('EQUIPMENT_GROUP_DELETED', g.id)).toBe(1);
  });
});
