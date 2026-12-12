/**
 * DB-10 (security audit 2026-12-10): ONE storage boundary for the passwords in the e-mail, SMS and directory
 * settings rows (lib/config-secrets.ts). A new place that reads or writes one of those rows must be added here on
 * purpose, and every write in these files stores its value through `sealConfigSecrets(`. Without this, the next
 * save added to a route would quietly store the password as typed again.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const SRC = join(__dirname, '..', '..');

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === '__tests__' || name === 'e2e' || name === 'node_modules') continue;
      out.push(...sourceFiles(p));
    } else if (name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.endsWith('.d.ts')) {
      out.push(p);
    }
  }
  return out;
}

const rel = (p: string) => relative(SRC, p).split(sep).join('/');
const files = sourceFiles(SRC).map((p) => ({ path: rel(p), text: readFileSync(p, 'utf8') }));

// A reference to one of the three rows by key.
const ROW_REF = /configKey:\s*'(?:ldap|notification-email|notification-sms)'|systemConfig\.\w+\([^)]*'(?:notification-email|notification-sms|ldap)'|config_key\s+IN\s*\('ldap'/;

/** Every file that reads or writes the rows, and why. */
const ALLOWED: Record<string, string> = {
  'lib/config-secrets.ts': 'the boundary itself: the start-up / restore scramble and the dashboard read',
  'modules/notification-delivery/routes.ts': 'e-mail + SMS pages: GET masks, PUT / OAuth2 authorize / callback seal, status opens',
  'modules/notification-delivery/channels/email-channel.ts': 'OAuth2 token refresh: writes the new tokens sealed',
  'modules/ldap/ldap.service.ts': 'directory settings: getConfig opens, saveConfig seals',
};

describe('DB-10: the stored passwords pass one boundary', () => {
  it('only the listed files reach the e-mail, SMS and directory settings rows', () => {
    const touching = files.filter((f) => ROW_REF.test(f.text)).map((f) => f.path).sort();
    expect(touching).toEqual(Object.keys(ALLOWED).sort());
  });

  it('the loader the senders use opens the passwords', () => {
    const loader = files.find((f) => f.path === 'modules/notification-delivery/config-loader.ts')!.text;
    expect(loader).toMatch(/openConfigSecrets\(key,/);
    expect(loader).not.toMatch(/systemConfig\.(update|upsert|create)/);
  });

  it.each(Object.keys(ALLOWED))('every write in %s stores its value sealed', (path) => {
    const text = files.find((f) => f.path === path)!.text;
    // Every `configValue:` given a value (not `select: { configValue: true }`) is a write.
    const writes = [...text.matchAll(/configValue:[ \t]*(?![ \t])(?!true\b)([^,}\n]+)/g)].map((m) => m[1].trim());
    expect(writes.length).toBeGreaterThan(0);
    for (const w of writes) expect(w, `${path}: configValue: ${w}`).toMatch(/^sealConfigSecrets\(/);
  });

  it('the settings pages mask through the boundary (a set password = the mask, an unreadable one = empty)', () => {
    const routes = files.find((f) => f.path === 'modules/notification-delivery/routes.ts')!.text;
    expect(routes.match(/maskConfigSecrets\('notification-(email|sms)'/g)).toHaveLength(2);
    // The old field-by-field masks are gone: they showed **** for a password this server cannot read.
    expect(routes).not.toMatch(/if \(value\.password\) value\.password = MASK/);
    const ldap = files.find((f) => f.path === 'modules/ldap/ldap.service.ts')!.text;
    expect(ldap).toMatch(/openConfigSecrets\('ldap'/);
  });

  it('passwords a restore brings back as typed are scrambled after BOTH restore paths, and at every API start', () => {
    const backup = files.find((f) => f.path === 'modules/backup/backup.service.ts')!.text;
    // pg_dump path: after its BACKUP_RESTORED record; JSON / BAK path: after restoreFromBackup returns.
    const calls = [...backup.matchAll(/await scrambleSecretsAfterRestore\(\);/g)].map((m) => m.index!);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toBeGreaterThan(backup.indexOf("signatureMeaning: 'Database restored from pg_dump archive"));
    expect(calls[1]).toBeGreaterThan(backup.indexOf('await restoreFromBackup(backup, {'));
    expect(backup).toMatch(/scrambleStoredSecrets\('restore'\)/);
    const app = files.find((f) => f.path === 'app.ts')!.text;
    expect(app).toContain("registerJob('config_secret_scramble', () => scrambleStoredSecrets('start-up'));");
    expect(app).toContain("await runJob('config_secret_scramble', 'start-up');");
    // production refuses to start without the key
    expect(app).toMatch(/const configKeyProblem = configSecretKeyProblem\(\);[\s\S]{0,200}if \(isProductionLikeEnv\(\)\) \{\s*throw new Error\(`FATAL: \$\{configKeyProblem\}/);
  });
});
