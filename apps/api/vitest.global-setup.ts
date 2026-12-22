// Side-effect import: loads .env and redirects DATABASE_URL onto
// digilog_test_db BEFORE the PrismaClient below is constructed. Must be the
// first import so the swap wins.
import './vitest.env.js';

// Tests run against the dedicated digilog_test_db (isolated from the real
// digilog_db audit trail — see vitest.env.ts). e2e helpers default to user
// 'admin' with password 'Admin@123'; ensure that user exists with the ADMIN
// role before any test runs. Idempotent.
export default async function setup(): Promise<void> {
  const { PrismaClient } = await import('@prisma/client');
  const { hashPassword } = await import('./src/lib/password.js');
  const prisma = new PrismaClient();
  try {
    const adminRole = await prisma.role.findFirst({ where: { name: 'SUPER_ADMIN' } });
    if (!adminRole) {
      // Schema seed missing the SUPER_ADMIN role — bail noisily so it's obvious in CI.
      throw new Error(
        'vitest globalSetup: SUPER_ADMIN role missing from digilog_db. Run `npx tsx prisma/seed.ts` first.',
      );
    }

    // Low-privilege TEST fixture role (read-only: no FILTER_OPERATE, no config).
    // It replaced the VIEWER fixture on 2026-10-21, when the operator ruled that
    // VIEWER (and MAINTENANCE) must not exist in the application at all. Not a
    // system role and not in default-roles.ts - it exists only in digilog_test_db.
    // Upsert is idempotent, so this is safe on every test launch.
    await prisma.role.upsert({
      where: { name: 'TEST_READONLY' },
      update: {},
      create: {
        name: 'TEST_READONLY',
        displayName: 'Test read-only',
        description: 'Read-only access (test fixture only)',
        hierarchyLevel: 1,
        permissions: ['AUDIT_READ', 'ASSET_VIEW', 'ASSET_READ', 'DASHBOARD_VIEW'],
        color: 'bg-gradient-to-r from-slate-400 to-slate-500',
        isSystem: false,
      },
    });

    const passwordHash = await hashPassword('Admin@123');

    const existing = await prisma.user.findUnique({ where: { username: 'admin' } });
    if (existing) {
      await prisma.user.update({
        where: { id: existing.id },
        data: {
          passwordHash,
          role: 'SUPER_ADMIN',
          status: 'ENABLED',
          forcePasswordChange: false,
          isTemporaryPassword: false,
          failedLoginAttempts: 0,
          lockedAt: null,
          lockoutUntil: null,
          email: existing.email ?? 'admin-test@digilog.local',
          fullName: existing.fullName ?? 'Test Admin',
        },
      });
    } else {
      await prisma.user.create({
        data: {
          username: 'admin',
          email: 'admin-test@digilog.local',
          fullName: 'Test Admin',
          role: 'SUPER_ADMIN',
          status: 'ENABLED',
          passwordHash,
          forcePasswordChange: false,
          isTemporaryPassword: false,
        },
      });
    }

    // checklist-submission.test.ts (and any other test that needs a
    // non-admin actor) logs in as RB0001 / Test@1234 to verify operator
    // RBAC paths. Upsert idempotently with the OPERATOR role.
    // passwordChangedAt = now: the password IS set again here, and since DECISIONS #109
    // (2026-12-22) a policy save no longer restarts every user's expiry count, so an
    // old date would expire this account 90 days after the test DB's last lowering.
    const operatorPassword = await hashPassword('Test@1234');
    const passwordSetAt = new Date();
    await prisma.user.upsert({
      where: { username: 'RB0001' },
      update: {
        passwordHash: operatorPassword,
        passwordChangedAt: passwordSetAt,
        role: 'OPERATOR',
        status: 'ENABLED',
        forcePasswordChange: false,
        isTemporaryPassword: false,
        failedLoginAttempts: 0,
        lockedAt: null,
        lockoutUntil: null,
      },
      create: {
        username: 'RB0001',
        email: 'rb0001-test@digilog.local',
        fullName: 'Test Operator',
        role: 'OPERATOR',
        status: 'ENABLED',
        passwordHash: operatorPassword,
        passwordChangedAt: passwordSetAt,
        forcePasswordChange: false,
        isTemporaryPassword: false,
      },
    });

    // The password-expiry floor (DECISIONS #109) starts at this run, as the policy
    // row's save time used to (every run saved the policy through the route, which
    // moved it). Since #109 only a LOWERED period moves the floor, so without this the
    // test DB's floor would freeze and, 90 days on, expire every older non-Super-Admin
    // test account. Tests that need another floor set it and put it back themselves.
    await prisma.systemConfig.upsert({
      where: { configKey: 'password-expiry-clock' },
      update: { configValue: { startedAt: passwordSetAt.toISOString() } },
      create: { configKey: 'password-expiry-clock', configValue: { startedAt: passwordSetAt.toISOString() }, configType: 'security' },
    });
  } finally {
    await prisma.$disconnect();
  }
}
