/**
 * Edit-and-resubmit a rejected filter in ONE step (operator 2026-12-01):
 * POST /api/assets/instances/:id/resubmit takes the required `reason` plus,
 * optionally, the FILTER_EDIT fields. The corrections go through the SAME
 * validation as PUT /api/hierarchy/filters/:id, are refused before the
 * signature (D03-09), and are written in ONE transaction with the
 * REJECTED → PENDING_REVIEW flip under one signature. Audit: an ASSET_UPDATED
 * row (before/after) and the FILTER_RESUBMITTED row, both with the typed reason.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { prisma } from '../../../lib/prisma.js';
import { buildSliceApp, SliceOwner, runTag, PASSWORD, auditFor, type Caller } from './slice-support.js';

const own = new SliceOwner(runTag('CVRE'));
let app: FastifyInstance;
type U = { id: string; username: string; call: Caller };
let sa: U, up: U;
let ahuId: string;

const signatures = (username: string, since: Date) => prisma.auditTrail.count({
  where: { userId: username, timestamp: { gte: since }, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } },
});
const resubmit = (who: U, id: string, body: Record<string, unknown>) =>
  who.call('POST', `/api/assets/instances/${id}/resubmit`, { body, pw: PASSWORD });

/** A typed filter put into REJECTED, attributed to the uploader. */
async function rejected(name: string, attributes: Record<string, unknown> = {}) {
  const id = await own.filter(name, ahuId, { filterSet: 'SET_A' }, { attributes });
  await prisma.assetInstance.update({
    where: { id },
    data: { approvalStatus: 'REJECTED', submittedBy: up.id, submittedByName: up.username, rejectedBy: sa.id, rejectedByName: sa.username, rejectedAt: new Date(), rejectionRemarks: 'wrong name' },
  });
  return id;
}

beforeAll(async () => {
  app = await buildSliceApp();
  sa = await own.user(app, 'sa', 'SUPER_ADMIN');
  const upRole = await own.role('UP', ['ASSET_READ', 'ASSET_VIEW', 'FILTER_CREATE']);
  up = await own.user(app, 'up', upRole);
  await own.reauth(['RESUBMIT_FILTER'], upRole);
  await own.template('FILTER', { isActive: true });
  const blockId = await own.instance('BLOCK', await own.template('BLOCK'));
  ahuId = await own.instance('AHU', await own.template('AHU'), blockId);
}, 60_000);

afterAll(async () => {
  await own.cleanup();
  await app?.close();
}, 60_000);

describe('resubmit with corrections — one call, one transaction, one signature', () => {
  it('corrects name / set / date and resubmits: PENDING_REVIEW, fields changed, both audit rows carry the reason and one signature', async () => {
    const id = await rejected('RE-A', { lastCleaningDate: '2026-01-05' });
    const since = new Date();
    const res = await resubmit(up, id, { reason: '  name corrected per site list  ', name: ` ${own.n('RE-A2')} `, filterSet: 'B', lastCleaningDate: '2026-02-10' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ resubmitted: own.n('RE-A2'), approvalStatus: 'PENDING_REVIEW' });
    expect(res.body.changedFields.sort()).toEqual(['filterSet', 'lastCleaningDate', 'name']);

    const row = await prisma.assetInstance.findUnique({ where: { id } });
    expect(row).toMatchObject({ name: own.n('RE-A2'), approvalStatus: 'PENDING_REVIEW', rejectionRemarks: null, submittedBy: up.id });
    expect((await prisma.filter.findUnique({ where: { id } }))!.attributes).toEqual({ lastCleaningDate: '2026-02-10' });
    expect((await prisma.filterDetails.findUnique({ where: { assetInstanceId: id } }))!.filterSet).toBe('SET_B');

    const [upd] = await auditFor(id, 'ASSET_UPDATED');
    expect(upd.reason).toBe('name corrected per site list');
    expect(upd.beforeValue).toMatchObject({ name: own.n('RE-A'), filterSet: 'SET_A', attributes: { lastCleaningDate: '2026-01-05' } });
    expect(upd.afterValue).toMatchObject({ name: own.n('RE-A2'), filterSet: 'SET_B', attributes: { lastCleaningDate: '2026-02-10' } });
    const [rs] = await auditFor(id, 'FILTER_RESUBMITTED');
    expect(rs.reason).toBe('name corrected per site list');
    expect(rs.afterValue).toMatchObject({ filterName: own.n('RE-A2'), resubmitReason: 'name corrected per site list' });
    expect((rs.afterValue as any).changedFields.sort()).toEqual(['filterSet', 'lastCleaningDate', 'name']);
    // One signature covers both rows.
    expect(await signatures(up.username, since)).toBe(1);
    expect(upd.signatureAuditId).toBeTruthy();
    expect(rs.signatureAuditId).toBe(upd.signatureAuditId);
  });

  it('a resubmit with no corrections still works: no ASSET_UPDATED row', async () => {
    const id = await rejected('RE-B');
    const res = await resubmit(up, id, { reason: 'checked again, values are right' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ approvalStatus: 'PENDING_REVIEW', changedFields: [] });
    expect(await auditFor(id, 'ASSET_UPDATED')).toEqual([]);
    const [rs] = await auditFor(id, 'FILTER_RESUBMITTED');
    expect(rs.reason).toBe('checked again, values are right');
    expect(rs.afterValue).not.toHaveProperty('changedFields');
  });

  it('the form re-sending the stored values is no change: no ASSET_UPDATED row', async () => {
    const id = await rejected('RE-C', { lastCleaningDate: '2026-03-01' });
    const res = await resubmit(up, id, { reason: 'resubmitting unchanged', name: own.n('RE-C'), filterSet: 'A', lastCleaningDate: '2026-03-01', ahuType: '', filterType: '' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.changedFields).toEqual([]);
    expect(await auditFor(id, 'ASSET_UPDATED')).toEqual([]);
    expect((await prisma.assetInstance.findUnique({ where: { id } }))!.approvalStatus).toBe('PENDING_REVIEW');
  });
});

describe('an invalid correction is refused before the signature, and nothing changes', () => {
  it('a bad date, a taken name or a blank name: 400, no REAUTH row, still REJECTED with its old values', async () => {
    const id = await rejected('RE-D', { lastCleaningDate: '2026-01-05' });
    await own.filter('RE-TAKEN', ahuId);
    for (const fields of [
      { lastCleaningDate: 'yesterday' },
      { name: own.n('RE-TAKEN') },
      { name: '   ' },
    ]) {
      const since = new Date();
      const res = await resubmit(up, id, { reason: 'fixing the record', ...fields });
      expect(res.status, JSON.stringify(res.body)).toBe(400);
      expect(await signatures(up.username, since)).toBe(0);
    }
    const row = await prisma.assetInstance.findUnique({ where: { id } });
    expect(row).toMatchObject({ name: own.n('RE-D'), approvalStatus: 'REJECTED', rejectionRemarks: 'wrong name' });
    expect((await prisma.filter.findUnique({ where: { id } }))!.attributes).toEqual({ lastCleaningDate: '2026-01-05' });
    expect(await auditFor(id, 'ASSET_UPDATED')).toEqual([]);
    expect(await auditFor(id, 'FILTER_RESUBMITTED')).toEqual([]);
  });

  it('a filter that is not REJECTED is 409 before the signature; its fields are not touched', async () => {
    const id = await own.filter('RE-E', ahuId);
    const since = new Date();
    const res = await resubmit(up, id, { reason: 'fixing the record', name: own.n('RE-E2') });
    expect(res.status).toBe(409);
    expect(await signatures(up.username, since)).toBe(0);
    expect((await prisma.filter.findUnique({ where: { id } }))!.name).toBe(own.n('RE-E'));
  });

  it('a short reason is refused first, whatever the corrections', async () => {
    const id = await rejected('RE-F');
    const since = new Date();
    const res = await resubmit(up, id, { reason: ' ok ', name: own.n('RE-F2') });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('REMARKS_REQUIRED');
    expect(await signatures(up.username, since)).toBe(0);
    expect((await prisma.filter.findUnique({ where: { id } }))!.name).toBe(own.n('RE-F'));
  });
});
