import { describe, it, expect, afterAll } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

/**
 * DB-10 (security audit 2026-12-10; operator 2026-12-12): CONFIG_SECRET_KEY, the key the e-mail, SMS and directory
 * passwords are stored scrambled with. Setup writes it, an upgrade adds it when missing and never changes it
 * (scripts/config-secret-key.ps1), and the API refuses to start in production without it.
 */
const REPO = join(__dirname, '..', '..', '..', '..', '..');
const onWindows = process.platform === 'win32';
const KEY = randomBytes(48).toString('hex');
const tmp = mkdtempSync(join(tmpdir(), 'db10-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** Start the API from source with this environment; resolve with its exit code and output. */
function startApi(env: Record<string, string>, waitMs = 60_000): Promise<{ code: number | null; out: string; killed: boolean }> {
  return new Promise((resolve) => {
    // ONE process (`--import tsx`, not the tsx launcher, which starts a second one a kill would leave running).
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/app.ts'], {
      cwd: join(REPO, 'apps', 'api'), windowsHide: true,
      env: {
        ...process.env,
        NODE_ENV: 'production', LOG_DIR: join(tmp, 'logs'), PORT: '3986', API_HTTPS: 'false', API_DOCS: 'off',
        JWT_SECRET: randomBytes(48).toString('hex'), VERIFICATION_TOKEN_SECRET: randomBytes(48).toString('hex'),
        OFFLINE_REPLAY_SECRET: randomBytes(48).toString('hex'), ALLOWED_ORIGINS: 'https://localhost',
        AUDIT_CHAIN_KEY: randomBytes(48).toString('hex'), AUDIT_CHAIN_KEYED_FROM: '1',
        ...env,
      },
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    let killed = false;
    const timer = setTimeout(() => { killed = true; child.kill(); }, waitMs);
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, out, killed }); });
  });
}

describe('DB-10: the API refuses to start in production without CONFIG_SECRET_KEY', () => {
  it('no key: it stops with the reason, before listening', async () => {
    const r = await startApi({ CONFIG_SECRET_KEY: '' });
    expect(r.killed, r.out.slice(-2000)).toBe(false);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain('FATAL: CONFIG_SECRET_KEY is not set');
    expect(r.out).not.toMatch(/Server listening|listening on/i);
  }, 90_000);
});

// ── scripts/config-secret-key.ps1, the REAL functions under Windows PowerShell ──────────────
function ps(command: string): { status: number | null; stdout: string; stderr: string } {
  const script = `$ErrorActionPreference = 'Stop'; . '${join(REPO, 'scripts', 'address-config.ps1')}'; . '${join(REPO, 'scripts', 'config-secret-key.ps1')}'; ${command}`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout.trim(), stderr: r.stderr };
}
let n = 0;
function envFile(text: string): string {
  const p = join(tmp, `digilog-${++n}.env`);
  writeFileSync(p, text);
  return p;
}
const setKey = (file: string, dry = false) => ps(`Set-DigilogConfigSecretKey -EnvFile '${file}'${dry ? ' -DryRun' : ''}`);

describe.skipIf(!onWindows)('DB-10: scripts/config-secret-key.ps1', () => {
  const BASE = 'DATABASE_URL=postgresql://digilog:x@localhost:5433/digilog_db\r\nJWT_SECRET=abc\r\nPORT=3000\r\n';

  it('no key: adds a new 96-hex key, keeps every other line and the CRLF endings; each install gets its own', () => {
    const f = envFile(BASE);
    expect(setKey(f).stdout).toBe('added');
    const text = readFileSync(f, 'utf8');
    expect(text.startsWith(BASE)).toBe(true);
    expect(text).toMatch(/\r\nCONFIG_SECRET_KEY=[0-9a-f]{96}\r\n$/);
    const again = envFile(BASE);
    setKey(again);
    expect(/CONFIG_SECRET_KEY=(\w+)/.exec(readFileSync(again, 'utf8'))![1]).not.toBe(/CONFIG_SECRET_KEY=(\w+)/.exec(text)![1]);
  });

  it('a key there: the file is left byte for byte as it was (a changed key = every stored password lost)', () => {
    const text = `${BASE}CONFIG_SECRET_KEY=${KEY}\r\n`;
    const f = envFile(text);
    expect(setKey(f).stdout).toBe('kept');
    expect(readFileSync(f, 'utf8')).toBe(text);
  });

  it('-DryRun reports what it would do and writes nothing', () => {
    const f = envFile(BASE);
    expect(setKey(f, true).stdout).toBe('added');
    expect(readFileSync(f, 'utf8')).toBe(BASE);
  });

  it('Get-DigilogConfigSecretKeyProblem names a key that is there but too short, nothing else', () => {
    const problem = (text: string) => ps(`Get-DigilogConfigSecretKeyProblem -EnvFile '${envFile(text)}'`).stdout;
    expect(problem(`${BASE}CONFIG_SECRET_KEY=short\r\n`)).toBe('CONFIG_SECRET_KEY in digilog.env is shorter than 32 characters');
    expect(problem(`${BASE}CONFIG_SECRET_KEY=${KEY}\r\n`)).toBe('');
    expect(problem(BASE)).toBe('');
  });
});

const code = (file: string) => readFileSync(join(REPO, 'scripts', file), 'utf8').split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n');
const at = (text: string, needle: string) => {
  const i = text.indexOf(needle);
  expect(i, needle).toBeGreaterThan(-1);
  return i;
};

describe('DB-10: Setup, Upgrade and the installer', () => {
  it('a fresh install writes its own key into digilog.env', () => {
    const install = readFileSync(join(REPO, 'scripts', 'install.ps1'), 'utf8');
    expect(install).toMatch(/\$configKey\s+= NewSecret 48/);
    expect(install).toContain('CONFIG_SECRET_KEY=$configKey');
  });

  it('a reinstall over a kept digilog.env refuses an unusable key and adds a missing one, never changing one', () => {
    const install = code('install.ps1');
    const problem = at(install, 'Get-DigilogConfigSecretKeyProblem -EnvFile $envFile');
    const add = at(install, 'Set-DigilogConfigSecretKey -EnvFile $envFile -DryRun:$DryRun');
    expect(problem).toBeLessThan(add);
    // inside the kept-file branch, not the fresh one
    expect(add).toBeLessThan(at(install, '$appDbPassword = if ($dbAppPassword)'));
    expect(install).toContain(". (Join-Path $PSScriptRoot 'config-secret-key.ps1')");
  });

  it('an upgrade refuses an unusable key before the backup and the migration, and adds a missing one before the API starts', () => {
    const up = code('upgrade.ps1');
    const problem = at(up, 'Get-DigilogConfigSecretKeyProblem -EnvFile $envFile');
    const add = at(up, 'Set-DigilogConfigSecretKey -EnvFile $envFile -DryRun:$DryRun');
    expect(problem).toBeLessThan(add);
    expect(problem).toBeLessThan(at(up, '& $pgDump'));
    expect(problem).toBeLessThan(at(up, "'apply-schema.ps1'"));
    expect(add).toBeLessThan(at(up, 'sc.exe start $ApiService'));
  });

  it('the installer ships the script and checks the build PC\'s key never ends up in it', () => {
    const build = readFileSync(join(REPO, 'scripts', 'build-installer.ps1'), 'utf8');
    expect(build).toContain("'config-secret-key.ps1'");
    expect(build).toMatch(/\(JWT_SECRET\|[^)]*\|CONFIG_SECRET_KEY\)/);
  });

  it('the script is plain ASCII (Windows PowerShell 5.1 reads a file without a BOM as ANSI)', () => {
    expect(/[^\x00-\x7F]/.test(readFileSync(join(REPO, 'scripts', 'config-secret-key.ps1'), 'utf8'))).toBe(false);
  });
});
