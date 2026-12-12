import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * F-03 / F-25 (2026-12-02), source-level: the wiring that cannot run inside
 * vitest - app.ts (top-level server start) and the installer scripts.
 *
 *   - /api/health probes on its OWN connection (lib/health-db.ts), never the
 *     app's pool, and is never answered from a cache;
 *   - password_expiry_check, pm_overdue_check and (2026-12-11, DB-12) history_reference_check also run once at boot, through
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

  // Since 2026-12-04 (Services page) every job goes through ONE registry, lib/background-jobs.ts:
  // runJob holds the in-flight guard (and the STOPPED switch) for boot runs and cron ticks alike.
  it('password_expiry_check, pm_overdue_check and history_reference_check run once at boot, guarded, not awaited', () => {
    // 2026-12-11: + history_reference_check (DB-12), so the dashboard has a result after a restart.
    const boot = /for \(const id of \['password_expiry_check', 'pm_overdue_check', 'history_reference_check'\] as const\) \{\s*runJob\(id, 'start-up'\)\.catch\(/;
    expect(app).toMatch(boot);
    expect(app).not.toMatch(/await runJob\(id, 'start-up'\)/);
    // The registered PM sweep is the PM_DISABLED-tolerant one, and the expiry sweep is the real one.
    expect(app).toMatch(/registerJob\('pm_overdue_check', pmOverdueSweep\)/);
    expect(app).toMatch(/registerJob\('password_expiry_check', sweepPasswordExpiryNotifications\)/);
    expect(app).toMatch(/const pmOverdueSweep = async \(\) => \{[\s\S]{0,200}?=== 'PM_DISABLED'\) return \{ skipped:/);
    // ...the nightly ticks use the same guarded runJob (03:00 PM, 00:00 expiry).
    const jobs = read('apps/api/src/lib/background-jobs.ts');
    expect(jobs).toMatch(/id: 'pm_overdue_check',[\s\S]{0,400}?schedule: '0 3 \* \* \*'/);
    expect(jobs).toMatch(/id: 'password_expiry_check',[\s\S]{0,400}?schedule: '0 0 \* \* \*'/);
    expect(jobs).toMatch(/cron\.schedule\(def\.schedule, \(\) => \{ void runJob\(def\.id, 'schedule'\); \}\)/);
    expect(jobs).toMatch(/if \(s\.running\) \{[\s\S]{0,200}?return 'already-running';/);
  });
});

describe('installed DATABASE_URL', () => {
  it('a fresh install writes connection_limit=10 and pool_timeout=5 - and no `options` (pg_dump reads this URL)', () => {
    const install = psCode(read('scripts/install.ps1'));
    expect(install).toMatch(/\$poolParams = \[ordered\]@\{ connection_limit = '10'; pool_timeout = '5' \}/);
    // The password typed in Setup is URL-encoded into the URL (2026-12-04: it may hold ' @ : / # % etc.).
    expect(install).toMatch(/\$dbUrl = "postgresql:\/\/digilog:\$\(\[uri\]::EscapeDataString\(\$appDbPassword\)\)@localhost:\$\{PgPort\}\/\$\{AppDb\}\?schema=public&\$poolQuery"/);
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
