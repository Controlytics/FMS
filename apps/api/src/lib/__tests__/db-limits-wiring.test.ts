import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * F-03 / F-25 (2026-12-02), source-level: the wiring that cannot run inside
 * vitest - app.ts (top-level server start) and the installer scripts.
 *
 *   - /api/health probes on its OWN connection (lib/health-db.ts), never the
 *     app's pool, and is never answered from a cache;
 *   - password_expiry_check and pm_overdue_check also run once at boot, through
 *     the same in-flight guard as their cron ticks, without blocking the start;
 *   - the installed DATABASE_URL pins the pool (fresh install AND upgrade) and
 *     never carries the statement / lock limits, which pg_dump would inherit.
 *
 * The behaviour itself is tested on the real database in health-db.db.test.ts
 * and query-timeouts.db.test.ts.
 */
const REPO = join(__dirname, '..', '..', '..', '..', '..');
const read = (rel: string) => readFileSync(join(REPO, rel), 'utf8');
const psCode = (src: string) => src.split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n');

describe('app.ts', () => {
  const app = read('apps/api/src/app.ts');
  const health = app.slice(app.indexOf("app.get('/api/health'"), app.indexOf('discoverAndRegisterConfigs();'));

  it('/api/health asks lib/health-db.ts and never the app\'s pool', () => {
    expect(health).toMatch(/import\('\.\/lib\/health-db\.js'\)/);
    expect(health).toMatch(/await probeDatabase\(\)/);
    expect(health).not.toMatch(/lib\/prisma\.js|\$queryRaw/);
  });

  it('shutdown also closes the health probe\'s connection', () => {
    expect(app).toMatch(/disconnectHealthDatabase\(\)/);
  });

  it('password_expiry_check and pm_overdue_check run once at boot, guarded, not awaited', () => {
    const boot = /for \(const \[name, fn\] of \[\['password_expiry_check', sweepPasswordExpiryNotifications\], \['pm_overdue_check', pmOverdueSweep\]\] as const\) \{\s*runSweep\(name, fn\)\.catch\(/;
    expect(app).toMatch(boot);
    // ...and the nightly tick uses the same PM_DISABLED-tolerant sweep.
    expect(app).toMatch(/cron\.schedule\('0 3 \* \* \*', \(\) => runSweep\('pm_overdue_check', pmOverdueSweep\)\)/);
  });
});

describe('installed DATABASE_URL', () => {
  it('a fresh install writes connection_limit=10 and pool_timeout=5 - and no `options` (pg_dump reads this URL)', () => {
    const install = psCode(read('scripts/install.ps1'));
    expect(install).toMatch(/\$poolParams = \[ordered\]@\{ connection_limit = '10'; pool_timeout = '5' \}/);
    expect(install).toMatch(/\$dbUrl = "postgresql:\/\/digilog:\$appDbPassword@localhost:\$\{PgPort\}\/\$\{AppDb\}\?schema=public&\$poolQuery"/);
    expect(install).not.toMatch(/options=|statement_timeout/);
  });

  it('an upgrade adds the same two parameters only where missing, and never `options`', () => {
    const upgrade = psCode(read('scripts/upgrade.ps1'));
    expect(upgrade).toMatch(/\$poolParams = \[ordered\]@\{ connection_limit = '10'; pool_timeout = '5' \}/);
    expect(upgrade).toMatch(/if \(\$pinnedUrl -notmatch "\[\?&\]\$k="\)/);
    expect(upgrade).toMatch(/Set-DigilogEnvKey \$envFile 'DATABASE_URL' \$pinnedUrl/);
    // The pinning happens before the API is started on the new code (step 6).
    expect(upgrade.indexOf('$pinnedUrl')).toBeLessThan(upgrade.indexOf('sc.exe start $ApiService'));
    expect(upgrade).not.toMatch(/options=|statement_timeout/);
  });
});
