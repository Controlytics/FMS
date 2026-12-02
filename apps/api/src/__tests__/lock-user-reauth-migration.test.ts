/**
 * Data migration 20261202130000_lock_user_reauth_like_unlock (2026-12-02):
 * existing installs sign the new Lock wherever they sign Unlock.
 *
 * The migration's own SQL runs against the test database INSIDE a transaction
 * that is always rolled back, with the `action-reauth` row set to a fixture
 * first. So the database's real policy row is never changed (checked at the end).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { prisma } from '../lib/prisma.js';

const SQL = readFileSync(
  join(__dirname, '..', '..', 'prisma', 'migrations', '20261202130000_lock_user_reauth_like_unlock', 'migration.sql'),
  'utf8',
);
const ROLLBACK = new Error('rollback: this test never keeps its writes');

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
const readPolicy = async (tx: Tx) =>
  (await tx.systemConfig.findUnique({ where: { configKey: 'action-reauth' } }))?.configValue ?? null;

/** Puts `value` in place (or removes the row for `undefined`), runs `body`, then rolls everything back. */
async function withPolicy(value: unknown, body: (tx: Tx) => Promise<void>) {
  try {
    await prisma.$transaction(async (tx) => {
      await tx.systemConfig.deleteMany({ where: { configKey: 'action-reauth' } });
      if (value !== undefined) {
        await tx.systemConfig.create({ data: { configKey: 'action-reauth', configValue: value as any, configType: 'reauth' } });
      }
      await body(tx);
      throw ROLLBACK;
    });
  } catch (err) {
    if (err !== ROLLBACK) throw err;
  }
}
const migrate = (tx: Tx) => tx.$executeRawUnsafe(SQL);

let realBefore: unknown;
beforeAll(async () => {
  realBefore = await prisma.systemConfig.findUnique({ where: { configKey: 'action-reauth' } });
});

afterAll(async () => {
  // The rolled-back transactions left the real row exactly as it was.
  expect(await prisma.systemConfig.findUnique({ where: { configKey: 'action-reauth' } })).toEqual(realBefore);
});

describe('migration 20261202130000: LOCK_USER signed like UNLOCK_USER', () => {
  it('is one statement (Prisma runs it as a script; this test as one command)', () => {
    const statements = SQL.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').split(';').filter((s) => s.trim());
    expect(statements).toHaveLength(1);
  });

  it('copies UNLOCK_USER into LOCK_USER, leaves every other key alone, and a second run changes nothing', async () => {
    const policy = {
      UNLOCK_USER: ['ADMIN', 'QA'],
      DELETE_USER: ['ADMIN'],
      UPDATE_USER: [],
      APPROVE_FILTER: ['QA', 'MANAGER'],
      SOME_REMOVED_ACTION: ['ADMIN'],
    };
    await withPolicy(policy, async (tx) => {
      expect(await migrate(tx)).toBe(1);
      expect(await readPolicy(tx)).toEqual({ ...policy, LOCK_USER: ['ADMIN', 'QA'] });
      expect(await migrate(tx)).toBe(0);
      expect(await readPolicy(tx)).toEqual({ ...policy, LOCK_USER: ['ADMIN', 'QA'] });
    });
  });

  it('copies an empty UNLOCK_USER as empty (Unlock unsigned -> Lock unsigned)', async () => {
    await withPolicy({ UNLOCK_USER: [], DELETE_USER: ['ADMIN'] }, async (tx) => {
      expect(await migrate(tx)).toBe(1);
      expect(await readPolicy(tx)).toEqual({ UNLOCK_USER: [], DELETE_USER: ['ADMIN'], LOCK_USER: [] });
    });
  });

  it('never changes a LOCK_USER that is already stored (even an empty one)', async () => {
    for (const lock of [['MANAGER'], []]) {
      const policy = { UNLOCK_USER: ['ADMIN'], LOCK_USER: lock };
      await withPolicy(policy, async (tx) => {
        expect(await migrate(tx)).toBe(0);
        expect(await readPolicy(tx)).toEqual(policy);
      });
    }
  });

  it('does nothing without an UNLOCK_USER entry, for the legacy nested shape, an empty policy or no row', async () => {
    const legacy = { actions: [{ action: 'UNLOCK_USER', roles: ['ADMIN'] }, { action: 'DELETE_USER', roles: ['ADMIN'] }] };
    for (const policy of [{ DELETE_USER: ['ADMIN'] }, legacy, {}, { UNLOCK_USER: 'ADMIN' }]) {
      await withPolicy(policy, async (tx) => {
        expect(await migrate(tx)).toBe(0);
        expect(await readPolicy(tx)).toEqual(policy);
      });
    }
    await withPolicy(undefined, async (tx) => {
      expect(await migrate(tx)).toBe(0);
      expect(await readPolicy(tx)).toBeNull();
    });
  });

  it('touches no other configuration row', async () => {
    await withPolicy({ UNLOCK_USER: ['ADMIN'] }, async (tx) => {
      const others = await tx.systemConfig.findMany({ where: { configKey: { not: 'action-reauth' } }, orderBy: { configKey: 'asc' } });
      await migrate(tx);
      expect(await tx.systemConfig.findMany({ where: { configKey: { not: 'action-reauth' } }, orderBy: { configKey: 'asc' } })).toEqual(others);
    });
  });
});
