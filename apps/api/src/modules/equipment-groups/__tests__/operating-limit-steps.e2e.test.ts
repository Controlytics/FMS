/**
 * Operating limits on whole steps of the least count (operator 2026-12-07, "fix the open things").
 *
 * The operator's reading list starts at Operating Min and steps by the Least Count, so 1.96 at 0.1 lists
 * 1.96, 2.06 … and 2.0 / 2.5 can never be picked. Create and edit refuse an off-step limit with 400
 * VALIDATION BEFORE the signature (D03-09): no password spent, no REAUTH_* row, nothing written. The rule
 * itself is `operatingLimitStepProblem` (@digilog/shared), shared with the Equipment Groups page.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { prisma } from '../../../lib/prisma.js';
import { buildSliceApp, SliceOwner, runTag, instruments, PASSWORD, type Caller } from '../../assets/__tests__/slice-support.js';

const own = new SliceOwner(runTag('EGST'));
const REASON = 'Equipment group step test';
let app: FastifyInstance;
let user: { username: string; call: Caller };
let blockId: string;

/** The SOP 5.11.2 example: whole 0.1 bar steps inside GGMN010/217's converted ranges. */
const SOP_RANGES = [{ operatingMin: 2, operatingMax: 2.9 }, { operatingMin: 0.5, operatingMax: 1.4 }, { operatingMin: 50, operatingMax: 55 }];

const signatures = (since: Date) => prisma.auditTrail.count({
  where: { userId: user.username, timestamp: { gte: since }, action: { in: ['REAUTH_SUCCESS', 'REAUTH_FAILED'] } },
});

beforeAll(async () => {
  app = await buildSliceApp();
  const role = await own.role('egst', ['EG_CREATE', 'EG_EDIT', 'EG_VIEW']);
  await own.reauth(['CREATE_EQUIPMENT_GROUP', 'UPDATE_EQUIPMENT_GROUP'], role);
  user = await own.user(app, 'mgr', role);
  blockId = await own.instance('BLOCK', await own.template('BLOCK'));
}, 60_000);

afterAll(async () => {
  await own.cleanup();
  await app?.close();
}, 60_000);

describe('equipment group operating limits must be whole steps of the least count', () => {
  let groupId = '';

  it('the password gate is on for this role (so a refusal below really comes before it)', async () => {
    const res = await user.call('POST', '/api/equipment-groups', { body: { reason: REASON, name: own.n('EG-NOPW'), blockId, instruments: instruments(SOP_RANGES) } });
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('REAUTH_REQUIRED');
  });

  it('create: an off-step Operating Min is 400 before the signature, and no group is written', async () => {
    const since = new Date();
    const res = await user.call('POST', '/api/equipment-groups', {
      pw: PASSWORD,
      body: { reason: REASON, name: own.n('EG-OFF'), blockId, instruments: instruments([{ operatingMin: 1.96, operatingMax: 2.9 }, SOP_RANGES[1], SOP_RANGES[2]]) },
    });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: 'VALIDATION',
      message: 'Instrument 1 (Compressed Air Pressure): Operating Min 1.96 must be a whole step of the Least Count 0.1 (e.g. 1.9 or 2.0)',
    });
    expect(await signatures(since)).toBe(0);
    expect(await prisma.equipmentGroup.count({ where: { blockId } })).toBe(0);
  });

  it('create: the SOP example ranges are saved (with the password)', async () => {
    const res = await user.call('POST', '/api/equipment-groups', {
      pw: PASSWORD, body: { reason: REASON, name: own.n('EG-SOP'), blockId, instruments: instruments(SOP_RANGES) },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    groupId = res.body.id;
    const saved = await prisma.equipmentGroupInstrument.findMany({ where: { groupId }, orderBy: { sortOrder: 'asc' } });
    expect(saved.map((i) => [i.operatingMin, i.operatingMax])).toEqual([[2, 2.9], [0.5, 1.4], [50, 55]]);
  });

  it('edit: an off-step Operating Max is 400 before the signature, and the stored limits are unchanged', async () => {
    const since = new Date();
    const res = await user.call('PUT', `/api/equipment-groups/${groupId}`, {
      pw: PASSWORD,
      body: { reason: REASON, instruments: instruments([SOP_RANGES[0], { operatingMin: 0.5, operatingMax: 1.47 }, SOP_RANGES[2]]) },
    });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Instrument 2 (RO Water Pressure): Operating Max 1.47 must be a whole step of the Least Count 0.1 (e.g. 1.4 or 1.5)');
    expect(await signatures(since)).toBe(0);
    const ro = await prisma.equipmentGroupInstrument.findFirst({ where: { groupId, sortOrder: 2 } });
    expect(ro?.operatingMax).toBe(1.4);
  });

  it('edit: 1.96 to 2.94 is accepted when the least count is 0.01', async () => {
    const res = await user.call('PUT', `/api/equipment-groups/${groupId}`, {
      pw: PASSWORD,
      body: { reason: REASON, instruments: instruments([{ operatingMin: 1.96, operatingMax: 2.94, leastCount: 0.01 }, SOP_RANGES[1], SOP_RANGES[2]]) },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const air = await prisma.equipmentGroupInstrument.findFirst({ where: { groupId, sortOrder: 1 } });
    expect([air?.operatingMin, air?.operatingMax, air?.leastCount]).toEqual([1.96, 2.94, 0.01]);
  });
});
