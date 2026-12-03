/**
 * No template change commits without its audit rows (2026-12-03, the
 * audit-in-transaction sweep; same class as users/user-change-audit-atomic).
 *
 * templateService.create / update each made four separate commits (template row,
 * version snapshot, ASSET_TEMPLATE_VERSION_CREATED, ASSET_TEMPLATE_CREATED /
 * _UPDATED) and delete made two (soft delete, ASSET_TEMPLATE_DELETED): a failed
 * audit write left a template or version with no §11 record. Each is now one
 * transaction (templateRepository's write methods take the `tx`).
 *
 * (No HTTP route calls these since 2026-05-26 — see template.service.db.test.ts —
 * so they are driven directly, against the real database.) The LAST audit write is
 * made to fail, so the first audit row must roll back too; every other call goes
 * to the real auditLog, chain lock included.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';

const { failOn } = vi.hoisted(() => ({ failOn: new Set<string>() }));
vi.mock('../../../../lib/audit.js', async (orig) => {
  const real = await orig<typeof import('../../../../lib/audit.js')>();
  return {
    ...real,
    auditLog: (entry: Parameters<typeof real.auditLog>[0], tx?: Parameters<typeof real.auditLog>[1]) =>
      failOn.has(entry.action) ? Promise.reject(new Error(`simulated: the ${entry.action} audit write failed`)) : real.auditLog(entry, tx),
  };
});

import { randomUUID } from 'node:crypto';
import { prisma } from '../../../../lib/prisma.js';
import type { RequestContext } from '../../../../types/context.js';
import { templateService } from '../template.service.js';
import { SliceOwner, runTag } from '../../__tests__/slice-support.js';

const own = new SliceOwner(runTag('TPAT'));
const ctx = { userId: 'tpat-template-svc', userSub: randomUUID(), userRole: 'SUPER_ADMIN', ipAddress: '127.0.0.1', userAgent: 'vitest', sessionId: 'tpat' } as unknown as RequestContext;

const snapshot = async (id: string) => ({
  template: await prisma.assetTemplate.findUnique({ where: { id } }),
  versions: await prisma.assetTemplateVersion.findMany({ where: { templateId: id }, orderBy: { versionNumber: 'asc' } }),
  audit: await prisma.auditTrail.count({ where: { targetId: id } }),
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

const auditCount = (action: string, id: string) => prisma.auditTrail.count({ where: { action, targetId: id } });

async function newTemplate(label: string) {
  const t = await templateService.create({ name: own.n(label) }, ctx);
  own.templateIds.push(t.id);
  return t;
}

beforeAll(async () => {
  await own.template('OTHER'); // makes sure the system kinds exist
}, 60_000);
afterEach(() => { failOn.clear(); });
afterAll(async () => { await own.cleanup(); }, 60_000);

describe('template writes and their audit rows commit together', () => {
  it('create: no template, no version row and no VERSION_CREATED row when ASSET_TEMPLATE_CREATED fails', async () => {
    const name = own.n('CREATE');
    failOn.add('ASSET_TEMPLATE_CREATED');
    await expect(templateService.create({ name }, ctx)).rejects.toThrow('simulated: the ASSET_TEMPLATE_CREATED audit write failed');
    failOn.clear();
    expect(await prisma.assetTemplate.count({ where: { name } })).toBe(0);
    expect(await prisma.assetTemplateVersion.count({ where: { template: { name } } })).toBe(0);
    expect(await prisma.auditTrail.count({ where: { action: 'ASSET_TEMPLATE_VERSION_CREATED', afterValue: { path: ['name'], equals: name } } })).toBe(0);

    const t = await templateService.create({ name }, ctx);
    own.templateIds.push(t.id);
    expect(await auditCount('ASSET_TEMPLATE_VERSION_CREATED', t.id)).toBe(1);
    expect(await auditCount('ASSET_TEMPLATE_CREATED', t.id)).toBe(1);
  });

  it('update: row, version 2 snapshot and both rows roll back together', async () => {
    const t = await newTemplate('UPD');
    await expectNothingChanges(t.id, 'ASSET_TEMPLATE_UPDATED', () => templateService.update(t.id, { description: 'edited' }, ctx));

    await templateService.update(t.id, { description: 'edited' }, ctx);
    const after = await snapshot(t.id);
    expect(after.template).toMatchObject({ version: 2, description: 'edited' });
    expect(after.versions.map((v) => v.versionNumber)).toEqual([1, 2]);
    expect(await auditCount('ASSET_TEMPLATE_UPDATED', t.id)).toBe(1);
    expect(await auditCount('ASSET_TEMPLATE_VERSION_CREATED', t.id)).toBe(2);
  });

  it('delete (soft)', async () => {
    const t = await newTemplate('DEL');
    await expectNothingChanges(t.id, 'ASSET_TEMPLATE_DELETED', () => templateService.delete(t.id, ctx));
    await templateService.delete(t.id, ctx);
    expect((await prisma.assetTemplate.findUniqueOrThrow({ where: { id: t.id } })).isActive).toBe(false);
    expect(await auditCount('ASSET_TEMPLATE_DELETED', t.id)).toBe(1);
  });
});
