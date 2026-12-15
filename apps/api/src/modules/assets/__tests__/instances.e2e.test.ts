/**
 * /api/assets/instances — list / tree / get / create / update / status /
 * delete / children through the real harness app (production error handler,
 * real auth / RBAC / re-auth, real Prisma + mirror triggers on digilog_test_db).
 *
 * Visibility scoping (EntityAssignment / TemplateAssignment) is opt-in and
 * cached for 30 s per process. Rows created here target ONLY this suite's
 * users, so no other user's view changes; the cache is advanced with a faked
 * `Date` (no Prisma delegate is touched).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { prisma } from '../../../lib/prisma.js';
import { internalErrors } from '../../../e2e/test-helper.js';
import { buildSliceApp, SliceOwner, runTag, PASSWORD, auditFor, type Caller } from './slice-support.js';

const own = new SliceOwner(runTag('CVIN'));
let app: FastifyInstance;
type U = { id: string; username: string; role: string; call: Caller };
let sa: U, adm: U, ed: U, sc1: U, sc2: U, sc3: U;
const T: Record<string, string> = {};
const I: Record<string, string> = {};
let fpId: string;

const create = (who: U, body: Record<string, unknown>, pw?: string) => who.call('POST', '/api/assets/instances', { body, pw });
/** Edits, status changes and deletes carry a reason since 2026-12-01; it heads the audit reason. */
const R = 'suite change reason';
const mineIds = (rows: Array<{ id: string; name: string }>) => rows.filter((r) => r.name.startsWith(own.tag)).map((r) => r.id).sort();

beforeAll(async () => {
  app = await buildSliceApp();
  sa = await own.user(app, 'sa', 'SUPER_ADMIN');
  // The installed ADMIN holds no asset privilege since 2026-12-07 (#57); the Admin scoping bypass is still tested.
  await own.grant('ADMIN', ['ASSET_VIEW', 'ASSET_READ']);
  adm = await own.user(app, 'adm', 'ADMIN');
  const edRole = await own.role('ED', ['ASSET_VIEW', 'ASSET_CREATE', 'ASSET_UPDATE', 'ASSET_DELETE']);
  ed = await own.user(app, 'ed', edRole);
  const scRole = await own.role('SC', ['ASSET_VIEW']);
  sc1 = await own.user(app, 'sc1', scRole);
  sc2 = await own.user(app, 'sc2', scRole);
  sc3 = await own.user(app, 'sc3', await own.role('SC3', ['ASSET_VIEW']));
  await own.reauth(['CREATE_ASSET', 'UPDATE_ASSET', 'DELETE_ASSET'], edRole);

  T.block = await own.template('BLOCK', { maxConnections: 5 });
  T.blockSmall = await own.template('BLOCK', { maxConnections: 1 });
  T.area = await own.template('AREA');
  T.ahu = await own.template('AHU');
  T.filter = await own.template('FILTER', { isActive: true });
  T.other = await own.template('OTHER', { attributeSchema: [{ fieldName: 'capacity', dataType: 'INTEGER', required: true }] });
  T.plain = await own.template('OTHER');
  T.noParent = await own.template('OTHER', { maxParentConnections: 0 });
  const cp = await own.cleaningProfile('CP', ['WASH_IN'], sa.id, { status: 'ARCHIVED' });
  fpId = await own.filterProfile('FP', cp.id);
}, 60_000);

afterAll(async () => {
  vi.useRealTimers();
  await own.cleanup();
  await app?.close();
}, 60_000);

describe('instances — create', () => {
  it('creates a Block → Area → AHU → Filter chain with containment links and one audit row each', async () => {
    const b = await create(sa, { name: own.n('B'), templateId: T.block });
    expect(b.status).toBe(201);
    I.B = b.body.data.id;
    expect(b.body.data).toMatchObject({ name: own.n('B'), parentId: null, templateId: T.block, status: 'Active', approvalStatus: 'APPROVED', createdBy: sa.username });
    const [bAudit] = await auditFor(I.B, 'ASSET_CREATED');
    expect(bAudit).toMatchObject({ reason: 'BLOCK created', signatureMeaning: `BLOCK "${own.n('B')}" created` });

    I.A = (await create(sa, { name: own.n('A'), templateId: T.area, parentId: I.B })).body.data.id;
    I.H = (await create(sa, { name: own.n('H'), templateId: T.ahu, parentId: I.A })).body.data.id;
    const f = await create(sa, { name: own.n('F'), templateId: T.filter, parentId: I.H, filterSet: 'A', filterProfileId: fpId, attributes: {} });
    expect(f.status).toBe(201);
    I.F = f.body.data.id;
    const [aAudit] = await auditFor(I.A, 'ASSET_CREATED');
    expect(aAudit.reason).toBe(`AREA created under "${own.n('B')}"`);
    expect(aAudit.afterValue).toMatchObject({ parentName: own.n('B'), parentKind: 'BLOCK', templateKind: 'AREA' });
    const rels = await prisma.assetRelationship.findMany({ where: { OR: [{ sourceAssetId: I.H }, { targetAssetId: I.H }] } });
    expect(rels.map((r) => `${r.sourceAssetId === I.H ? 'H' : r.sourceAssetId === I.A ? 'A' : 'F'}-${r.relationshipType}`).sort()).toEqual(['A-CONTAINS', 'F-CONTAINED_IN', 'H-CONTAINED_IN', 'H-CONTAINS'].sort());
    // Forward mirror + FilterDetails sidecar (A → SET_A).
    expect(await prisma.ahu.findUnique({ where: { id: I.H } })).toMatchObject({ areaId: I.A, blockId: null });
    expect(await prisma.filter.findUnique({ where: { id: I.F } })).toMatchObject({ ahuId: I.H });
    expect(await prisma.filterDetails.findUnique({ where: { assetInstanceId: I.F } })).toMatchObject({ filterSet: 'SET_A', filterProfileId: fpId });

    I.H2 = (await create(sa, { name: own.n('H2'), templateId: T.ahu, parentId: I.B })).body.data.id;
    const fb = await create(sa, { name: own.n('FB'), templateId: T.filter, parentId: I.H2, filterSet: 'B' });
    I.FB = fb.body.data.id;
    expect((await prisma.filterDetails.findUnique({ where: { assetInstanceId: I.FB } }))!.filterSet).toBe('SET_B');
    const fn = await create(sa, { name: own.n('FN'), templateId: T.filter, parentId: I.H2 });
    I.FN = fn.body.data.id;
    expect((await prisma.filterDetails.findUnique({ where: { assetInstanceId: I.FN } }))!.filterSet).toBeNull();
  });

  it('refuses invalid creates with a specific 400 and writes nothing', async () => {
    internalErrors.length = 0;
    I.dead = await own.instance('DEAD-PARENT', T.plain, null, { isActive: false });
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ name: own.n('X'), templateId: randomUUID() }, 'Template not found'],
      [{ name: own.n('b').toLowerCase(), templateId: T.plain }, `An entity with the name "${own.n('b').toLowerCase()}" already exists`],
      [{ name: own.n('X'), templateId: T.plain, parentId: randomUUID() }, 'Parent entity instance not found'],
      [{ name: own.n('X'), templateId: T.plain, parentId: I.dead }, 'Parent entity is deactivated and cannot receive children'],
      [{ name: own.n('X'), templateId: T.noParent, parentId: I.B }, 'This template does not allow parent connections (Number of Parent Connections = 0). Create this entity without a parent.'],
      [{ name: own.n('X'), templateId: T.filter, parentId: I.B }, 'A filter must be placed under an AHU'],
    ];
    for (const [body, message] of cases) {
      const res = await create(sa, body);
      expect(res.status, message).toBe(400);
      expect(res.body).toMatchObject({ error: 'VALIDATION_ERROR', message });
    }
    const attr = await create(sa, { name: own.n('X'), templateId: T.other, attributes: { other: 1 } });
    expect(attr.status).toBe(400);
    expect(attr.body).toMatchObject({ message: 'ATTRIBUTE_VALIDATION_ERROR', details: ['"capacity" is required'] });
    const zod = await create(sa, { name: '', templateId: T.plain });
    expect(zod.status).toBe(400);
    expect(zod.body.error).toBe('VALIDATION_ERROR');
    expect(zod.body.details.fieldErrors.name).toBeTruthy();
    expect(await prisma.assetInstance.count({ where: { name: own.n('X') } })).toBe(0);
    expect(internalErrors).toEqual([]);
  });

  it('refuses a child once the parent template\'s max connections is reached', async () => {
    I.BS = (await create(sa, { name: own.n('BS'), templateId: T.blockSmall })).body.data.id;
    const first = await create(sa, { name: own.n('BS-C1'), templateId: T.plain, parentId: I.BS });
    expect(first.status).toBe(201);
    I.BSC1 = first.body.data.id;
    const second = await create(sa, { name: own.n('BS-C2'), templateId: T.plain, parentId: I.BS });
    expect(second.status).toBe(400);
    expect(second.body.message).toBe('Parent entity has reached max connections (1/1)');
  });

  it('asks a re-auth-configured role for the password, then creates with it (and validates attributes)', async () => {
    const noPw = await create(ed, { name: own.n('O1'), templateId: T.other, attributes: { capacity: 5 } });
    expect(noPw.status).toBe(401);
    expect(noPw.body).toMatchObject({ error: 'REAUTH_REQUIRED', action: 'CREATE_ASSET' });
    const res = await create(ed, { name: own.n('O1'), templateId: T.other, attributes: { capacity: 5 }, description: 'tank' }, PASSWORD);
    expect(res.status).toBe(201);
    I.O1 = res.body.data.id;
    expect(res.body.data).toMatchObject({ attributes: { capacity: 5 }, createdBy: ed.username, description: 'tank' });
    expect(await prisma.filterDetails.count({ where: { assetInstanceId: I.O1 } })).toBe(0);
  });
});

describe('instances — read', () => {
  it('lists with search / template / status / parent / active filters and paging; zod errors are 400', async () => {
    const all = await sa.call('GET', `/api/assets/instances?search=${own.tag}`);
    expect(all.status).toBe(200);
    expect(all.body).toMatchObject({ page: 1, totalPages: 1, limit: all.body.total });
    expect(mineIds(all.body.data)).toEqual([I.A, I.B, I.BS, I.BSC1, I.F, I.FB, I.FN, I.H, I.H2, I.O1].sort());
    const f = all.body.data.find((r: any) => r.id === I.F);
    expect(f).toMatchObject({ filterSet: 'SET_A', filterProfileId: fpId, currentLifecycleState: null, lastCleanedAt: null, template: { name: expect.any(String) } });
    const byTpl = await sa.call('GET', `/api/assets/instances?search=${own.tag}&templateId=${T.ahu}`);
    expect(mineIds(byTpl.body.data)).toEqual([I.H, I.H2].sort());
    const children = await sa.call('GET', `/api/assets/instances?search=${own.tag}&parentId=${I.B}`);
    expect(mineIds(children.body.data)).toEqual([I.A, I.H2].sort());
    const roots = await sa.call('GET', `/api/assets/instances?search=${own.tag}&parentId=null`);
    expect(mineIds(roots.body.data)).toEqual([I.B, I.BS, I.O1].sort());
    const inactive = await sa.call('GET', `/api/assets/instances?search=${own.tag}&isActive=false`);
    expect(mineIds(inactive.body.data)).toEqual([I.dead]);
    const status = await sa.call('GET', `/api/assets/instances?search=${own.tag}&status=Nope`);
    expect(status.body.data).toEqual([]);
    const paged = await sa.call('GET', `/api/assets/instances?search=${own.tag}&limit=3&page=2`);
    expect(paged.body).toMatchObject({ page: 2, limit: 3, total: 10, totalPages: 4 });
    expect(paged.body.data).toHaveLength(3);
    internalErrors.length = 0;
    for (const q of ['page=0', 'parentId=not-a-uuid', 'limit=0']) {
      const bad = await sa.call('GET', `/api/assets/instances?${q}`);
      expect(bad.status, q).toBe(400);
      expect(bad.body.error).toBe('VALIDATION_ERROR');
    }
    expect(internalErrors).toEqual([]);
  });

  it('serves the flat tree and one instance in full; 404s an unknown id', async () => {
    const tree = await adm.call('GET', '/api/assets/instances/tree');
    expect(tree.status).toBe(200);
    const h = tree.body.find((r: any) => r.id === I.H);
    expect(h).toMatchObject({ parentId: I.A, templateId: T.ahu, _count: { children: 1 } });
    const one = await sa.call('GET', `/api/assets/instances/${I.F}`);
    expect(one.status).toBe(200);
    expect(one.body).toMatchObject({ id: I.F, parent: { id: I.H, name: own.n('H') }, template: { id: T.filter, templateKind: 'FILTER' }, filterSet: 'SET_A', identifiers: [] });
    expect(one.body.targetRelations.some((r: any) => r.sourceAsset.id === I.H)).toBe(true);
    const missing = await sa.call('GET', `/api/assets/instances/${randomUUID()}`);
    expect(missing.status).toBe(404);
    expect(missing.body).toMatchObject({ error: 'NOT_FOUND', message: 'Entity instance not found' });
  });

  it('lists the direct, active children of an instance; 404 for an unknown parent', async () => {
    const res = await sa.call('GET', `/api/assets/instances/${I.B}/children`);
    expect(res.status).toBe(200);
    expect(res.body.map((c: any) => c.id).sort()).toEqual([I.A, I.H2].sort());
    expect(res.body.find((c: any) => c.id === I.A)).toMatchObject({ _count: { children: 1 }, template: { name: expect.any(String) } });
    const missing = await sa.call('GET', `/api/assets/instances/${randomUUID()}/children`);
    expect(missing.status).toBe(404);
  });
});

describe('instances — update', () => {
  it('records each kind of change in the audit reason', async () => {
    const noPw = await ed.call('PUT', `/api/assets/instances/${I.O1}`, { body: { reason: R, description: 'x' } });
    expect(noPw.status).toBe(401);
    const res = await ed.call('PUT', `/api/assets/instances/${I.O1}`, {
      pw: PASSWORD,
      body: { reason: R, description: 'big tank', attributes: { capacity: 6 }, telemetryConfig: { rate: 1 }, customAttributes: { colour: 'blue' }, status: 'Active' },
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ description: 'big tank', attributes: { capacity: 6 }, telemetryConfig: { rate: 1 }, customAttributes: { colour: 'blue' }, updatedBy: ed.username });
    const [audit] = await auditFor(I.O1, 'ASSET_UPDATED');
    expect(audit.reason).toBe(`${R} — Description updated; Attributes changed: capacity: 5 → 6; Telemetry config updated; Custom attributes updated`);
    expect(audit.beforeValue).toMatchObject({ description: 'tank', attributes: { capacity: 5 } });

    await sa.call('PUT', `/api/assets/instances/${I.O1}`, { body: { reason: R, attributes: { capacity: 6 } } });
    expect((await auditFor(I.O1, 'ASSET_UPDATED'))[0].reason).toBe(`${R} — Attributes updated (no value changes)`);
    await sa.call('PUT', `/api/assets/instances/${I.O1}`, { body: { reason: R } });
    const [empty] = await auditFor(I.O1, 'ASSET_UPDATED');
    expect(empty.reason).toBe(`${R} — OTHER updated`);
    expect(empty.signatureMeaning).toBe(`OTHER "${own.n('O1')}" updated: updated`);
    // A case-only rename is not a duplicate of itself.
    await sa.call('PUT', `/api/assets/instances/${I.O1}`, { body: { reason: R, name: own.n('o1'), status: 'Spare' } });
    const [renamed] = await auditFor(I.O1, 'ASSET_UPDATED');
    expect(renamed.reason).toBe(`${R} — Name: "${own.n('O1')}" → "${own.n('o1')}"; Status: "Active" → "Spare"`);
  });

  it('validates attributes, unique names and the target before writing', async () => {
    const attr = await sa.call('PUT', `/api/assets/instances/${I.O1}`, { body: { reason: R, attributes: { capacity: 'lots' } } });
    expect(attr.status).toBe(400);
    expect(attr.body.details).toEqual(['"capacity" must be an integer']);
    const taken = await sa.call('PUT', `/api/assets/instances/${I.O1}`, { body: { reason: R, name: own.n('B') } });
    expect(taken.status).toBe(400);
    expect(taken.body.message).toBe(`An entity with the name "${own.n('B')}" already exists`);
    const missing = await sa.call('PUT', `/api/assets/instances/${randomUUID()}`, { body: { reason: R, name: 'x' } });
    expect(missing.status).toBe(404);
    const zod = await sa.call('PUT', `/api/assets/instances/${I.O1}`, { body: { reason: R, name: '' } });
    expect(zod.status).toBe(400);
    expect(zod.body.error).toBe('VALIDATION_ERROR');
  });

  // AZ-01 (security audit 2026-12-10): a FILTER is edited only through
  // PUT /api/hierarchy/filters/:id, which applies the approved-record rule
  // (DECISIONS #58). This generic door used to accept every filter change below
  // (status, fields, detach, move, set, profile, a retired filter) and left an
  // approved filter APPROVED. Each is now refused before the AHU gate and the
  // signature, even for a Super Admin (whose filter edit is the console's), and
  // nothing is written. The filter-only rules this case used to prove here
  // (lifecycle-owned status, master-data validation, no detach) can no longer be
  // reached through this route.
  it('AZ-01: a filter is refused on the generic edit whatever the change, and nothing is written', async () => {
    const before = await prisma.assetInstance.findUniqueOrThrow({ where: { id: I.F } });
    const beforeFilter = await prisma.filter.findUniqueOrThrow({ where: { id: I.F } });
    const beforeDetails = await prisma.filterDetails.findUnique({ where: { assetInstanceId: I.F } });
    const auditBefore = await prisma.auditTrail.count({ where: { targetId: I.F } });
    for (const change of [
      { status: 'Retired' }, { status: 'Active' }, { name: own.n('AZ01') }, { description: 'x' },
      { attributes: { ahuType: 'process', micronSize: '', note: 'keep me' } },
      { parentId: null }, { parentId: I.A }, { filterSet: 'B', filterProfileId: null },
    ]) {
      const res = await sa.call('PUT', `/api/assets/instances/${I.F}`, { body: { reason: R, ...change } });
      expect(res.status, JSON.stringify(change)).toBe(409);
      expect(res.body.error).toBe('USE_FILTER_EDIT');
    }
    // An ASSET_UPDATE holder whose signature is configured is refused BEFORE it (no password asked).
    const noPw = await ed.call('PUT', `/api/assets/instances/${I.F}`, { body: { reason: R, name: own.n('AZ01B') } });
    expect(noPw.status).toBe(409);
    expect(noPw.body.error).toBe('USE_FILTER_EDIT');
    // An approved filter stays exactly as approved: same fields, still APPROVED,
    // not flagged as edited (the generic door used to leave it APPROVED WITH the change).
    expect(before.approvalStatus).toBe('APPROVED');
    expect(await prisma.assetInstance.findUniqueOrThrow({ where: { id: I.F } })).toMatchObject({
      name: before.name, description: before.description, status: before.status, parentId: before.parentId,
      approvalStatus: 'APPROVED', editedAfterApproval: before.editedAfterApproval,
    });
    expect((await prisma.filter.findUniqueOrThrow({ where: { id: I.F } })).attributes).toEqual(beforeFilter.attributes);
    expect(await prisma.filterDetails.findUnique({ where: { assetInstanceId: I.F } })).toEqual(beforeDetails);
    expect(await prisma.auditTrail.count({ where: { targetId: I.F } })).toBe(auditBefore);

    // A retired filter is refused the same way.
    await prisma.filter.update({ where: { id: I.FN }, data: { isActive: false } });
    const retired = await sa.call('PUT', `/api/assets/instances/${I.FN}`, { body: { reason: R, description: 'x' } });
    expect(retired.status).toBe(409);
    expect(retired.body.error).toBe('USE_FILTER_EDIT');
    await prisma.filter.update({ where: { id: I.FN }, data: { isActive: true } });

    // Non-filter: still edited here; the sidecar fields are ignored, no FilterDetails row appears.
    const ahu = await sa.call('PUT', `/api/assets/instances/${I.H}`, { body: { reason: R, filterSet: 'A' } });
    expect(ahu.status).toBe(200);
    expect(await prisma.filterDetails.count({ where: { assetInstanceId: I.H } })).toBe(0);
  });

  it('moving an AHU swaps its containment links, audits the move twice, and the mirror follows', async () => {
    I.H3 = (await create(sa, { name: own.n('H3'), templateId: T.ahu, parentId: I.B })).body.data.id;
    const res = await sa.call('PUT', `/api/assets/instances/${I.H3}`, { body: { reason: R, parentId: I.A } });
    expect(res.status).toBe(200);
    expect(await prisma.ahu.findUnique({ where: { id: I.H3 } })).toMatchObject({ areaId: I.A, blockId: null });
    const rels = await prisma.assetRelationship.findMany({ where: { OR: [{ sourceAssetId: I.H3, relationshipType: 'CONTAINED_IN' }, { targetAssetId: I.H3, relationshipType: 'CONTAINS' }] } });
    expect(rels.map((r) => (r.relationshipType === 'CONTAINS' ? r.sourceAssetId : r.targetAssetId))).toEqual([I.A, I.A]);
    const [del] = await auditFor(I.H3, 'ASSET_RELATIONSHIP_DELETED');
    expect(del.reason).toBe(`${R} — Parent changed: "${own.n('H3')}" removed from under "${own.n('B')}"`);
    expect(del.beforeValue).toMatchObject({ sourceKind: 'BLOCK', targetKind: 'AHU' });
    const created = await prisma.auditTrail.findFirst({ where: { action: 'ASSET_RELATIONSHIP_CREATED', reason: `${R} — Parent changed: "${own.n('H3')}" now placed under "${own.n('A')}"` } });
    expect(created).toBeTruthy();
    // An AHU that already holds filters cannot itself become a child.
    const busy = await sa.call('PUT', `/api/assets/instances/${I.H2}`, { body: { reason: R, parentId: I.A } });
    expect(busy.status).toBe(400);
    const [upd] = await auditFor(I.H3, 'ASSET_UPDATED');
    expect(upd.reason).toBe(`${R} — Parent: "${I.B}" → "${I.A}"`);

    // A root node gaining its first parent only creates (nothing to remove).
    const r2 = await sa.call('PUT', `/api/assets/instances/${I.O1}`, { body: { reason: R, parentId: I.B } });
    expect(r2.status).toBe(200);
    expect(await auditFor(I.O1, 'ASSET_RELATIONSHIP_DELETED')).toHaveLength(0);
  });

  it('refuses a self-parent, moving a node that has children, a deactivated parent, and a cycle', async () => {
    const self = await sa.call('PUT', `/api/assets/instances/${I.A}`, { body: { reason: R, parentId: I.A } });
    expect(self.body.message).toBe('Cannot set self as parent');
    const withKids = await sa.call('PUT', `/api/assets/instances/${I.A}`, { body: { reason: R, parentId: I.O1 } });
    expect(withKids.status).toBe(400);
    expect(withKids.body.message).toBe('This entity is already a parent node with children and cannot be connected as a child node');
    const dead = await sa.call('PUT', `/api/assets/instances/${I.O1}`, { body: { reason: R, parentId: I.dead } });
    expect(dead.body.message).toBe('Parent entity is deactivated and cannot receive children');
    // parentId-only hierarchy (no CONTAINS rows) still detects the loop.
    const p = await own.instance('LOOP-P', T.plain);
    const c = await own.instance('LOOP-C', T.plain, p);
    const loop = await sa.call('PUT', `/api/assets/instances/${p}`, { body: { reason: R, parentId: c } });
    expect(loop.status).toBe(400);
    expect(loop.body.message).toBe('Cannot set parent: would create a cycle in the hierarchy');
  });
});

describe('instances — status', () => {
  it('changes a non-filter status with remarks in the audit reason; refuses a blank status and a filter status change', async () => {
    const noPw = await ed.call('PATCH', `/api/assets/instances/${I.BSC1}/status`, { body: { status: 'Under Maintenance', remarks: 'pump swap' } });
    expect(noPw.status).toBe(401);
    const res = await ed.call('PATCH', `/api/assets/instances/${I.BSC1}/status`, { pw: PASSWORD, body: { status: ' Under Maintenance ', remarks: 'pump swap' } });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('Under Maintenance');
    const [audit] = await auditFor(I.BSC1, 'ASSET_STATUS_CHANGED');
    expect(audit.reason).toBe('pump swap — Status: "Active" → "Under Maintenance"');
    expect(audit.afterValue).toEqual({ status: 'Under Maintenance', templateKind: 'OTHER', remarks: 'pump swap' });
    await sa.call('PATCH', `/api/assets/instances/${I.BSC1}/status`, { body: { status: 'Active', remarks: 'back in service' } });
    expect((await auditFor(I.BSC1, 'ASSET_STATUS_CHANGED'))[0].reason).toBe('back in service — Status: "Under Maintenance" → "Active"');

    const blank = await sa.call('PATCH', `/api/assets/instances/${I.BSC1}/status`, { body: { status: '   ' , remarks: R } });
    expect(blank.status).toBe(400);
    expect(blank.body.message).toBe('Status is required and must be a non-empty string');
    const filter = await sa.call('PATCH', `/api/assets/instances/${I.F}/status`, { body: { status: 'Retired' , remarks: R } });
    expect(filter.status).toBe(409);
    expect(filter.body.error).toBe('FILTER_STATUS_LIFECYCLE_OWNED');
    const missing = await sa.call('PATCH', `/api/assets/instances/${randomUUID()}/status`, { body: { status: 'x' , remarks: R } });
    expect(missing.status).toBe(404);
  });
});

describe('instances — visibility scoping', () => {
  it('with no scoping rows anywhere, a non-admin role sees everything its permission allows', async () => {
    const list = await sc1.call('GET', `/api/assets/instances?search=${own.tag}`);
    expect(list.status).toBe(200);
    expect(mineIds(list.body.data)).toContain(I.F);
    expect(list.body.total).toBe(list.body.data.length);
    const tree = await sc1.call('GET', '/api/assets/instances/tree');
    expect(tree.body.some((r: any) => r.id === I.F)).toBe(true);
  });

  it('honours USER and ROLE entity assignments, USER template assignments and own creations once scoping exists', async () => {
    const own1 = await own.instance('SC1-OWN', T.plain, null, { createdBy: sc1.username });
    await prisma.entityAssignment.create({ data: { entityId: I.H, assigneeType: 'USER', userId: sc1.id } });
    await prisma.templateAssignment.create({ data: { templateId: T.area, assigneeType: 'USER', userId: sc1.id } });
    await prisma.entityAssignment.create({ data: { entityId: I.B, assigneeType: 'ROLE', roleValue: sc3.role } });
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
    vi.setSystemTime(new Date(Date.now() + 31_000)); // past the 30 s "is scoping configured" cache
    try {
      const scoped = await sc1.call('GET', `/api/assets/instances?search=${own.tag}`);
      expect(mineIds(scoped.body.data)).toEqual([I.A, I.H, own1].sort());
      const scopedTree = await sc1.call('GET', '/api/assets/instances/tree');
      expect(mineIds(scopedTree.body)).toEqual([I.A, I.H, own1].sort());

      const byRole = await sc3.call('GET', `/api/assets/instances?search=${own.tag}`);
      expect(mineIds(byRole.body.data)).toEqual([I.B]);
      const byRoleTree = await sc3.call('GET', '/api/assets/instances/tree');
      expect(mineIds(byRoleTree.body)).toEqual([I.B]);

      // Same role, no rows targeting this user: scoping is off for them.
      const open = await sc2.call('GET', `/api/assets/instances?search=${own.tag}`);
      expect(mineIds(open.body.data)).toContain(I.F);
      const openTree = await sc2.call('GET', '/api/assets/instances/tree');
      expect(openTree.body.some((r: any) => r.id === I.F)).toBe(true);
      // Admins bypass scoping.
      const admin = await adm.call('GET', `/api/assets/instances?search=${own.tag}`);
      expect(mineIds(admin.body.data)).toContain(I.F);

      // Template list: a user with template assignments sees only those templates.
      const tpls = await sc1.call('GET', '/api/assets/templates');
      expect(tpls.body.data.map((t: any) => t.id)).toEqual([T.area]);
      const tplsOpen = await sc2.call('GET', `/api/assets/templates?search=${own.tag}`);
      expect(tplsOpen.body.data.map((t: any) => t.id)).toContain(T.block);
    } finally {
      vi.useRealTimers();
      await prisma.entityAssignment.deleteMany({ where: { OR: [{ userId: sc1.id }, { roleValue: sc3.role }] } });
      await prisma.templateAssignment.deleteMany({ where: { userId: sc1.id } });
    }
  });
});

describe('instances — delete (soft, with cascade)', () => {
  it('refuses while any filter in the subtree is mid-cycle, naming it', async () => {
    const cp = await prisma.filterProfile.findUnique({ where: { id: fpId } });
    const cycle = await own.cycle(I.FB, cp!.cleaningProfileId);
    const res = await sa.call('DELETE', `/api/assets/instances/${I.B}`, { pw: PASSWORD, body: { reason: R } });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('FILTER_CYCLE_IN_PROGRESS');
    const code = (await prisma.cleaningCycle.findUnique({ where: { id: cycle } }))!.cycleCode;
    expect(res.body.message).toContain(`${own.n('FB')} (${code})`);
    expect(res.body.details).toEqual({ cycles: [{ filterName: own.n('FB'), cycleCode: code }] });
    expect((await prisma.assetInstance.findUnique({ where: { id: I.B } }))!.isActive).toBe(true);
    await prisma.cleaningCycle.update({ where: { id: cycle }, data: { status: 'COMPLETED', completedAt: new Date() } });
  });

  it('deactivates the subtree, deletes its tags and links with audit rows, and deactivates the block\'s equipment groups', async () => {
    const tag = await prisma.assetIdentifier.create({ data: { assetId: I.F, identifierType: 'RFID', identifierValue: own.n('TAG-F') } });
    const group = await prisma.equipmentGroup.create({ data: { name: own.n('EG'), blockId: I.B } });
    const noPw = await ed.call('DELETE', `/api/assets/instances/${I.B}`, { body: { reason: R } });
    expect(noPw.status).toBe(401);
    const res = await ed.call('DELETE', `/api/assets/instances/${I.B}`, { pw: PASSWORD, body: { reason: R } });
    expect(res.status).toBe(200);
    // B, A, H, H3, H2, F, FN, FB, O1 (moved under B earlier)
    expect(res.body).toEqual({ success: true, deactivatedCount: 9 });
    const states = await prisma.assetInstance.findMany({ where: { id: { in: [I.B, I.A, I.H, I.H3, I.H2, I.F, I.FB, I.FN, I.O1] } }, select: { isActive: true } });
    expect(states).toHaveLength(9);
    expect(states.every((s) => s.isActive === false)).toBe(true);
    expect((await prisma.filter.findUnique({ where: { id: I.F } }))!.isActive).toBe(false);
    expect(await prisma.assetIdentifier.count({ where: { id: tag.id } })).toBe(0);
    expect(await prisma.assetRelationship.count({ where: { OR: [{ sourceAssetId: I.H }, { targetAssetId: I.H }] } })).toBe(0);
    expect((await prisma.equipmentGroup.findUnique({ where: { id: group.id } }))!.isActive).toBe(false);
    const [identAudit] = await auditFor(tag.id, 'ASSET_IDENTIFIER_DELETED');
    expect(identAudit.reason).toBe(`${R} — Cascade: BLOCK "${own.n('B')}" deleted`);
    expect(identAudit.beforeValue).toMatchObject({ assetId: I.F, identifierValue: own.n('TAG-F'), filterName: own.n('F') });
    const [del] = await auditFor(I.B, 'ASSET_DELETED');
    expect(del.afterValue).toEqual({ isActive: false, cascadeDeactivated: 8, templateKind: 'BLOCK', equipmentGroupsDeactivated: 1 });
    expect(del.signatureMeaning).toBe(`BLOCK "${own.n('B')}" and 8 under it deactivated`);
  });

  it('a leaf deletes on its own (no groups recorded); an unknown id is 404', async () => {
    const res = await sa.call('DELETE', `/api/assets/instances/${I.BSC1}`, { pw: PASSWORD, body: { reason: R } });
    expect(res.body).toEqual({ success: true, deactivatedCount: 1 });
    const [del] = await auditFor(I.BSC1, 'ASSET_DELETED');
    expect(del.afterValue).toEqual({ isActive: false, cascadeDeactivated: 0, templateKind: 'OTHER' });
    const missing = await sa.call('DELETE', `/api/assets/instances/${randomUUID()}`, { pw: PASSWORD, body: { reason: R } });
    expect(missing.status).toBe(404);
  });
});

// SEC-06 (security audit 2026-12-10; operator "Fix it" 2026-12-14, DECISIONS #67).
// The generic routes serve every kind, so their preHandler accepts the filter AND
// the Block / Area / AHU permissions; the permission must now match the RECORD's
// kind. A refused caller is answered 403 before the AHU gate and the signature:
// no password asked (each role below has its signature rows configured, so a
// pass would have been 401 REAUTH_REQUIRED), no REAUTH_* row, nothing written.
describe('instances — SEC-06: the permission follows the record kind', () => {
  const K: Record<string, U> = {};
  const S: Record<string, string> = {};
  const reauthRows = (u: U) => prisma.auditTrail.count({ where: { userId: u.id, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } } });
  const refused = (res: { status: number; body: any }, needed: string) => {
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('FORBIDDEN');
    expect(res.body.message).toBe('Insufficient permissions');
    expect(res.body.details.requiredPermissions).toContain(needed);
  };

  beforeAll(async () => {
    for (const [key, perm] of [
      ['fc', 'FILTER_CREATE'], ['hc', 'FILTER_HIERARCHY_CREATE'],
      ['fe', 'FILTER_EDIT'], ['he', 'FILTER_HIERARCHY_EDIT'],
      ['fd', 'FILTER_DELETE'], ['hd', 'FILTER_HIERARCHY_DELETE'],
    ] as const) {
      const role = await own.role(`K${key.toUpperCase()}`, ['ASSET_VIEW', perm]);
      await own.reauth(['CREATE_ASSET', 'CREATE_FILTER', 'UPDATE_ASSET', 'EDIT_FILTER', 'EDIT_HIERARCHY_NODE'], role);
      K[key] = await own.user(app, `k${key}`, role);
    }
    const mk = async (name: string, templateId: string, parentId?: string) => {
      const res = await create(sa, { name: own.n(name), templateId, ...(parentId ? { parentId } : {}) });
      expect(res.status, name).toBe(201);
      return res.body.data.id as string;
    };
    S.B = await mk('KB', T.block);
    S.H = await mk('KH', T.ahu, S.B);
    S.F = await mk('KF', T.filter, S.H);
    S.H2 = await mk('KH2', T.ahu, S.B);
    S.F2 = await mk('KF2', T.filter, S.H2);
  }, 60_000);

  it('create: Create Filters makes filters only, Create Block / Area / AHU everything else (an admin-defined kind too)', async () => {
    refused(await create(K.fc, { name: own.n('K-BLOCK'), templateId: T.block }), 'FILTER_HIERARCHY_CREATE');
    refused(await create(K.fc, { name: own.n('K-OTHER'), templateId: T.plain }), 'FILTER_HIERARCHY_CREATE');
    refused(await create(K.hc, { name: own.n('K-FILTER'), templateId: T.filter, parentId: S.H }), 'FILTER_CREATE');
    expect(await prisma.assetInstance.count({ where: { name: { in: [own.n('K-BLOCK'), own.n('K-OTHER'), own.n('K-FILTER')] } } })).toBe(0);
    expect(await reauthRows(K.fc)).toBe(0);
    expect(await reauthRows(K.hc)).toBe(0);

    // The matching permission passes: asked for the password, then created.
    expect((await create(K.fc, { name: own.n('K-FILTER-OK'), templateId: T.filter, parentId: S.H })).status).toBe(401);
    expect((await create(K.fc, { name: own.n('K-FILTER-OK'), templateId: T.filter, parentId: S.H }, PASSWORD)).status).toBe(201);
    expect((await create(K.hc, { name: own.n('K-AREA-OK'), templateId: T.area, parentId: S.B }, PASSWORD)).status).toBe(201);
    expect((await create(K.hc, { name: own.n('K-OTHER-OK'), templateId: T.plain }, PASSWORD)).status).toBe(201);
    // An unknown template is still the create's own 400, not a 403.
    expect((await create(K.hc, { name: own.n('K-NOTPL'), templateId: randomUUID() }, PASSWORD)).status).toBe(400);
  });

  // Found while fixing SEC-06 (operator "Check it, then fix if real", 2026-12-14): the generic create stored a
  // filter's fields as sent (the FILTER template has no attribute schema): micronSize "BOGUS-99", a 31 February.
  // It now applies the rule of POST /api/hierarchy/filters, and like every create check, before the password.
  it('create: a filter\'s fields follow the Filters page rule, checked before the password; only known fields are kept', async () => {
    const signedBefore = await reauthRows(K.fc);
    const bad = await create(K.fc, { name: own.n('K-BADFIELDS'), templateId: T.filter, parentId: S.H,
      attributes: { micronSize: 'BOGUS-99', ahuType: 'not-a-type', lastCleaningDate: '2026-02-31' } });
    expect(bad.status).toBe(400); // was 401 REAUTH_REQUIRED, then 201 with the values stored
    expect(bad.body).toMatchObject({ error: 'VALIDATION_ERROR', message: 'One or more filter fields are invalid' });
    expect(bad.body.details.map((d: { field: string }) => d.field).sort()).toEqual(['ahuType', 'lastCleaningDate', 'micronSize']);
    expect(await prisma.assetInstance.count({ where: { name: own.n('K-BADFIELDS') } })).toBe(0);
    expect(await reauthRows(K.fc)).toBe(signedBefore);

    const ok = await create(K.fc, { name: own.n('K-GOODFIELDS'), templateId: T.filter, parentId: S.H,
      attributes: { ahuType: 'process', filterSize: ' 610x610x292mm ', lastCleaningDate: 'NA', note: 'dropped' } }, PASSWORD);
    expect(ok.status).toBe(201);
    expect((await prisma.filter.findUniqueOrThrow({ where: { id: ok.body.data.id } })).attributes)
      .toEqual({ ahuType: 'Process', filterSize: '610x610x292mm', lastCleaningDate: 'NA' });
  });

  it('edit: Edit Filters cannot edit an AHU; Edit Block / Area / AHU can; a filter is 409 USE_FILTER_EDIT for both', async () => {
    const before = await prisma.assetInstance.findUniqueOrThrow({ where: { id: S.H } });
    refused(await K.fe.call('PUT', `/api/assets/instances/${S.H}`, { body: { reason: R, name: own.n('K-H-RENAMED') } }), 'FILTER_HIERARCHY_EDIT');
    expect((await prisma.assetInstance.findUniqueOrThrow({ where: { id: S.H } })).name).toBe(before.name);
    expect(await reauthRows(K.fe)).toBe(0);

    const ok = await K.he.call('PUT', `/api/assets/instances/${S.H}`, { pw: PASSWORD, body: { reason: R, description: 'SEC-06' } });
    expect(ok.status).toBe(200);
    for (const who of [K.fe, K.he]) {
      const f = await who.call('PUT', `/api/assets/instances/${S.F}`, { body: { reason: R, description: 'x' } });
      expect(f.status).toBe(409);
      expect(f.body.error).toBe('USE_FILTER_EDIT');
    }
  });

  it('delete: Delete Filters cannot delete an AHU (or the filters under it); Delete Block / Area / AHU cannot delete a filter', async () => {
    refused(await K.fd.call('DELETE', `/api/assets/instances/${S.H2}`, { body: { reason: R } }), 'FILTER_HIERARCHY_DELETE');
    refused(await K.hd.call('DELETE', `/api/assets/instances/${S.F2}`, { body: { reason: R } }), 'FILTER_DELETE');
    const live = await prisma.assetInstance.findMany({ where: { id: { in: [S.H2, S.F2] } }, select: { isActive: true } });
    expect(live.map((r) => r.isActive)).toEqual([true, true]);
    expect(await reauthRows(K.fd)).toBe(0);
    expect(await reauthRows(K.hd)).toBe(0);

    // The matching permission passes the kind check and reaches the always-on signature.
    expect((await K.fd.call('DELETE', `/api/assets/instances/${S.F2}`, { body: { reason: R } })).status).toBe(401);
    expect((await K.fd.call('DELETE', `/api/assets/instances/${S.F2}`, { pw: PASSWORD, body: { reason: R } })).status).toBe(200);
    expect((await K.hd.call('DELETE', `/api/assets/instances/${S.H2}`, { pw: PASSWORD, body: { reason: R } })).status).toBe(200);
    expect((await prisma.assetInstance.findUniqueOrThrow({ where: { id: S.H2 } })).isActive).toBe(false);
  });
});
