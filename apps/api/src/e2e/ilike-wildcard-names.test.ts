/**
 * Found during the security audit, 2026-12-10 (DECISIONS #62): the
 * case-insensitive duplicate checks used Prisma's `equals` + `mode:
 * 'insensitive'`, which Postgres runs as an UNESCAPED `ILIKE`, so `_` matched
 * any one character and `%` any run of them:
 *  - a filter named `QXA1` blocked creating `QX_1` ("already exists"): the
 *    typed name was the pattern; in the filter create and the generic entity
 *    create alike;
 *  - assigning tag `QXTAG_…` was refused as "already assigned" because tag
 *    `QXTAGA…` existed - and had that holder been retired, the assign would
 *    have RELEASED the other tag;
 *  - the scan lookup resolved `QXTAG%` to whichever tag it found first.
 * Now `in: [x]` (`LOWER(col) IN (LOWER(x))`): still case-insensitive, never a
 * pattern. Real services and database.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../lib/prisma.js';
import { filterService } from '../modules/assets/services/filter.service.js';
import { instanceService } from '../modules/assets/services/instance.service.js';
import { identifierService } from '../modules/assets/services/identifier.service.js';
import { identifierRepository } from '../modules/assets/repositories/identifier.repository.js';
import {
  cleanupAll, runSuffix, createUser, deleteUsers, createHierarchy, createFilter, deleteFilters, deleteHierarchy,
} from './support/owned-fixtures.js';

const S = runSuffix();
const PW = 'IlikeWild@2026x';
let h: Awaited<ReturnType<typeof createHierarchy>>;
const filterIds: string[] = [];
const extraInstances: string[] = [];
const userIds: string[] = [];
let ctx: { userId: string; userSub: string; userRole: string; ipAddress: string; userAgent: string; sessionId: string };
const TAG_A = `QXTAGA${S}`; // held by a live filter
const TAG_WILD = `QXTAG_${S}`; // differs from TAG_A only where `_` stands

beforeAll(async () => {
  const sa = `ilk_sa_${S}`.toLowerCase();
  const saId = await createUser(sa, 'SUPER_ADMIN', PW);
  userIds.push(saId);
  ctx = { userId: sa, userSub: saId, userRole: 'SUPER_ADMIN', ipAddress: '127.0.0.1', userAgent: 'vitest', sessionId: 'ilk' };
  h = await createHierarchy(`ILK${S}`);
  const holder = await createFilter(h.ahuId, `QXA${S}`);
  const other = await createFilter(h.ahuId, `ILK-OTHER-${S}`);
  filterIds.push(holder, other);
  await prisma.assetIdentifier.create({ data: { assetId: holder, identifierType: 'RFID', identifierValue: TAG_A } });
}, 60_000);

afterAll(async () => {
  await cleanupAll([
    ['filters', () => deleteFilters(filterIds)],
    ['entities', async () => {
      await prisma.assetRelationship.deleteMany({ where: { OR: [{ sourceAssetId: { in: extraInstances } }, { targetAssetId: { in: extraInstances } }] } });
      await prisma.assetInstance.deleteMany({ where: { id: { in: extraInstances } } });
    }],
    ['hierarchy', () => deleteHierarchy(h)],
    ['users', () => deleteUsers(userIds)],
  ]);
}, 60_000);

describe('names: `_` is a character, not a wildcard', () => {
  it('a filter named QXA… does not block creating QX_… (it is still found whatever its case)', async () => {
    const res = await filterService.assertCanCreate({ name: `QX_${S}`, ahuId: h.ahuId } as any, ctx as any).catch((e: Error) => e);
    expect(res instanceof Error ? res.message : '').not.toMatch(/already exists/);
    await expect(filterService.assertCanCreate({ name: `qxa${S.toLowerCase()}`, ahuId: h.ahuId } as any, ctx as any))
      .rejects.toThrow(/already exists/);
  });

  it('the generic entity create: QX_… is not "already exists" because of QXA…', async () => {
    const created = await instanceService.create({ name: `QX_${S}`, templateId: h.blockTemplateId }, ctx as any);
    extraInstances.push((created as { id: string }).id);
    expect((created as { name: string }).name).toBe(`QX_${S}`);
    await expect(instanceService.create({ name: `qxa${S.toLowerCase()}`, templateId: h.blockTemplateId }, ctx as any))
      .rejects.toThrow(/already exists/);
  });
});

describe('RFID tags: `_` and `%` are characters, not wildcards', () => {
  it('the scan lookup never resolves a pattern to some other tag; the case still does not matter', async () => {
    expect(await identifierRepository.findByIdentifierValueInsensitive(`QXTAG%`)).toBeNull();
    expect(await identifierRepository.findByIdentifierValueInsensitive(TAG_WILD)).toBeNull();
    expect((await identifierRepository.findByIdentifierValueInsensitive(TAG_A.toLowerCase()))?.identifierValue).toBe(TAG_A);
    await expect(identifierService.lookupByValue(`QXTAG%${S}`)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('assigning QXTAG_… is not refused because a live filter holds QXTAGA…', async () => {
    const res = await identifierService.create(
      { assetId: filterIds[1], identifierType: 'RFID', identifierValue: TAG_WILD }, ctx as any, { reason: 'ILIKE wildcard regression test' },
    );
    expect((res as { identifierValue: string }).identifierValue).toBe(TAG_WILD);
    // ...and the other filter's tag is untouched.
    expect(await prisma.assetIdentifier.findUnique({ where: { identifierValue: TAG_A } })).toMatchObject({ assetId: filterIds[0] });
  });
});
