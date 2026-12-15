/**
 * DECISIONS #83 (operator 2026-12-15: "yes correct the Granules rows at next upgrade"): the one-time restore of
 * text the removed HTML cleaner saved as &amp; / &lt; / &gt;, against the real database.
 *
 * With the marker: a user's name + department, a PENDING account request's requester name + department, and an
 * equipment group (name, Reading URL, an instrument's fields) come back as typed; the group gets a version snapshot
 * holding the old text first; ONE TYPED_TEXT_RESTORED row (system) holds every value before and after; the marker
 * is gone. A decided request keeps its text. Without the marker (a second run), nothing changes, so a literal
 * "&amp;" typed after the upgrade stays as typed.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { prisma } from '../lib/prisma.js';
import { restoreEscapedTypedText, TYPED_TEXT_RESTORE_MARKER_KEY } from '../lib/typed-text-restore.js';
import { createHierarchy, deleteHierarchy, deleteUsers, runSuffix } from './support/owned-fixtures.js';

const S = runSuffix();
const RE = 'TYPED_TEXT_RESTORED';
let h: Awaited<ReturnType<typeof createHierarchy>>;
const userIds: string[] = [];
const requestIds: string[] = [];
let groupId = '';
let instrumentId = '';
let userId = '';
let pendingId = '';
let decidedId = '';

const setMarker = () => prisma.systemConfig.upsert({
  where: { configKey: TYPED_TEXT_RESTORE_MARKER_KEY },
  update: {},
  create: { configKey: TYPED_TEXT_RESTORE_MARKER_KEY, configValue: { reason: 'test' }, configType: 'maintenance', requiresReauth: false, updatedBy: 'test' },
});
const restoredRows = () => prisma.auditTrail.count({ where: { action: RE } });
/** The upgrade's own migration, run as written: on Granules it is THIS insert that must leave the marker. */
const MARKER_MIGRATION = readFileSync(fileURLToPath(new URL(
  '../../prisma/migrations/20261215100000_typed_text_restore_marker/migration.sql', import.meta.url)), 'utf8');

beforeAll(async () => {
  h = await createHierarchy(`TTR${S}`);
  userId = (await prisma.user.create({
    data: {
      username: `TTRU${S}`, fullName: `Ann &amp; Co &lt;QA&gt; ${S}`, department: 'R&amp;D',
      passwordHash: 'x', role: 'OPERATOR', status: 'ENABLED', createdBy: 'typed-text-restore-test',
    },
  })).id;
  userIds.push(userId);
  pendingId = (await prisma.adminRequest.create({
    data: { requestType: 'CREATE_USER', status: 'PENDING', requesterName: `Bob &amp; Sons ${S}`, requestData: { department: 'QA &amp; QC', requestedRole: 'OPERATOR', username: `TTRN${S}` } },
  })).id;
  decidedId = (await prisma.adminRequest.create({
    data: { requestType: 'CREATE_USER', status: 'REJECTED', requesterName: `Old &amp; Done ${S}`, requestData: { department: 'R&amp;D', requestedRole: 'OPERATOR' } },
  })).id;
  requestIds.push(pendingId, decidedId);
  const group = await prisma.equipmentGroup.create({
    data: {
      name: `Wash &amp; Dry ${S}`, blockId: h.blockId, readingUrl: 'http://10.0.0.9/r?a=1&amp;b=2',
      instruments: {
        create: [
          { description: 'Air &lt;in&gt;', stageKey: 'WASH_IN', serialNumber: 'SN&amp;1', instrumentId: 'PG-01', uom: 'bar', responseKey: 'a&amp;b', instrumentMin: 0, instrumentMax: 10, operatingMin: 2, operatingMax: 8, leastCount: 0.1, sortOrder: 1 },
          { description: 'RO Water Pressure', stageKey: 'WASH_IN', serialNumber: 'SN-RO', instrumentId: 'PG-02', uom: 'bar', instrumentMin: 0, instrumentMax: 10, operatingMin: 1, operatingMax: 6, leastCount: 0.1, sortOrder: 2 },
        ],
      },
    },
    include: { instruments: { orderBy: { sortOrder: 'asc' } } },
  });
  groupId = group.id;
  instrumentId = group.instruments[0].id;
});

afterAll(async () => {
  await prisma.systemConfig.deleteMany({ where: { configKey: TYPED_TEXT_RESTORE_MARKER_KEY } });
  if (groupId) await prisma.equipmentGroup.delete({ where: { id: groupId } }).catch(() => undefined);
  await prisma.adminRequest.deleteMany({ where: { id: { in: requestIds } } });
  await deleteUsers(userIds);
  await deleteHierarchy(h);
});

describe('one-time restore of text saved escaped (DECISIONS #83)', () => {
  it('with the marker: the rows in use come back as typed, with a version snapshot and ONE audit row', async () => {
    // The migration itself leaves the marker (escaped text exists: this file's fixtures).
    await prisma.systemConfig.deleteMany({ where: { configKey: TYPED_TEXT_RESTORE_MARKER_KEY } });
    await prisma.$executeRawUnsafe(MARKER_MIGRATION);
    expect(await prisma.systemConfig.findUnique({ where: { configKey: TYPED_TEXT_RESTORE_MARKER_KEY } }))
      .toMatchObject({ configType: 'maintenance', updatedBy: 'migration' });
    const before = await restoredRows();

    const result = await restoreEscapedTypedText();
    expect(result.marker).toBe(true);
    // This file's 9 escaped fields (user 2, pending request 2, group 2, instrument 3), plus any the shared test DB holds.
    expect(result.restored).toBeGreaterThanOrEqual(9);

    expect(await prisma.user.findUnique({ where: { id: userId }, select: { fullName: true, department: true, updatedBy: true } }))
      .toEqual({ fullName: `Ann & Co <QA> ${S}`, department: 'R&D', updatedBy: 'system' });

    const pending = await prisma.adminRequest.findUnique({ where: { id: pendingId } });
    expect(pending!.requesterName).toBe(`Bob & Sons ${S}`);
    // Only the department is decoded; the rest of the request data is carried unchanged.
    expect(pending!.requestData).toEqual({ department: 'QA & QC', requestedRole: 'OPERATOR', username: `TTRN${S}` });

    const decided = await prisma.adminRequest.findUnique({ where: { id: decidedId } });
    expect(decided!.requesterName).toBe(`Old &amp; Done ${S}`);
    expect(decided!.requestData).toEqual({ department: 'R&amp;D', requestedRole: 'OPERATOR' });

    const group = await prisma.equipmentGroup.findUnique({ where: { id: groupId }, include: { instruments: { orderBy: { sortOrder: 'asc' } } } });
    expect(group).toMatchObject({ name: `Wash & Dry ${S}`, readingUrl: 'http://10.0.0.9/r?a=1&b=2', version: 2 });
    expect(group!.instruments[0]).toMatchObject({ description: 'Air <in>', serialNumber: 'SN&1', instrumentId: 'PG-01', uom: 'bar', responseKey: 'a&b' });
    expect(group!.instruments[1]).toMatchObject({ description: 'RO Water Pressure', serialNumber: 'SN-RO' });

    // Phase A.4: the outgoing composite was frozen first, with the text as it was saved.
    const v1 = await prisma.equipmentGroupVersion.findUnique({ where: { groupId_versionNumber: { groupId, versionNumber: 1 } } });
    expect(v1!.snapshot).toMatchObject({ name: `Wash &amp; Dry ${S}`, readingUrl: 'http://10.0.0.9/r?a=1&amp;b=2' });
    expect((v1!.snapshot as any).instruments[0]).toMatchObject({ description: 'Air &lt;in&gt;', serialNumber: 'SN&amp;1', responseKey: 'a&amp;b' });
    expect(v1!.createdBy).toBeNull();

    expect(await restoredRows()).toBe(before + 1);
    const row = await prisma.auditTrail.findFirst({ where: { action: RE }, orderBy: { chainPosition: 'desc' } });
    expect(row).toMatchObject({ userId: 'system', userRole: 'SYSTEM', targetType: 'system', targetId: 'typed-text' });
    expect(row!.reason).toContain('DECISIONS #83');
    const b = row!.beforeValue as Record<string, string>;
    const a = row!.afterValue as Record<string, string>;
    expect([b[`users.${userId}.fullName`], a[`users.${userId}.fullName`]]).toEqual([`Ann &amp; Co &lt;QA&gt; ${S}`, `Ann & Co <QA> ${S}`]);
    expect([b[`users.${userId}.department`], a[`users.${userId}.department`]]).toEqual(['R&amp;D', 'R&D']);
    expect([b[`admin_requests.${pendingId}.requesterName`], a[`admin_requests.${pendingId}.requesterName`]]).toEqual([`Bob &amp; Sons ${S}`, `Bob & Sons ${S}`]);
    expect([b[`admin_requests.${pendingId}.requestData.department`], a[`admin_requests.${pendingId}.requestData.department`]]).toEqual(['QA &amp; QC', 'QA & QC']);
    expect([b[`equipment_groups.${groupId}.readingUrl`], a[`equipment_groups.${groupId}.readingUrl`]]).toEqual(['http://10.0.0.9/r?a=1&amp;b=2', 'http://10.0.0.9/r?a=1&b=2']);
    expect([b[`equipment_group_instruments.${instrumentId}.responseKey`], a[`equipment_group_instruments.${instrumentId}.responseKey`]]).toEqual(['a&amp;b', 'a&b']);
    expect(Object.keys(b).some((k) => k.includes(decidedId))).toBe(false);

    expect(await prisma.systemConfig.findUnique({ where: { configKey: TYPED_TEXT_RESTORE_MARKER_KEY } })).toBeNull();
  });

  it('without the marker nothing changes: a literal "&amp;" typed after the upgrade stays as typed', async () => {
    await prisma.user.update({ where: { id: userId }, data: { fullName: `Typed &amp; on purpose ${S}` } });
    const before = await restoredRows();

    expect(await restoreEscapedTypedText()).toEqual({ marker: false, restored: 0 });

    expect((await prisma.user.findUnique({ where: { id: userId } }))!.fullName).toBe(`Typed &amp; on purpose ${S}`);
    expect((await prisma.equipmentGroup.findUnique({ where: { id: groupId } }))!.version).toBe(2);
    expect(await restoredRows()).toBe(before);
  });

  it('with the marker and nothing escaped: the marker goes, nothing is written', async () => {
    // Make this file's rows plain, then any other escaped text in the shared test DB is what remains.
    await prisma.user.update({ where: { id: userId }, data: { fullName: `Plain ${S}` } });
    const others = await prisma.$queryRaw<Array<{ n: bigint }>>`
      SELECT (SELECT count(*) FROM users WHERE full_name ~ '&(amp|lt|gt);' OR department ~ '&(amp|lt|gt);')
           + (SELECT count(*) FROM equipment_groups WHERE name ~ '&(amp|lt|gt);' OR reading_url ~ '&(amp|lt|gt);')
           + (SELECT count(*) FROM equipment_group_instruments WHERE description ~ '&(amp|lt|gt);' OR serial_number ~ '&(amp|lt|gt);'
                OR instrument_id ~ '&(amp|lt|gt);' OR uom ~ '&(amp|lt|gt);' OR response_key ~ '&(amp|lt|gt);')
           + (SELECT count(*) FROM admin_requests WHERE status = 'PENDING'
                AND (requester_name ~ '&(amp|lt|gt);' OR request_data->>'department' ~ '&(amp|lt|gt);')) AS n`;
    expect(Number(others[0].n)).toBe(0); // the first test restored every one of them
    await setMarker();
    const before = await restoredRows();

    expect(await restoreEscapedTypedText()).toEqual({ marker: true, restored: 0 });

    expect(await restoredRows()).toBe(before);
    expect(await prisma.systemConfig.findUnique({ where: { configKey: TYPED_TEXT_RESTORE_MARKER_KEY } })).toBeNull();
  });
});
