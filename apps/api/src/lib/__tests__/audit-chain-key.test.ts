import { describe, it, expect, afterAll } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { auditChainKeyProblem } from '../hash-chain.js';

/**
 * DB-09 (security audit 2026-12-10): a missing audit-chain key was silent, and an upgrade never
 * added one. Now: one rule (lib/hash-chain.ts auditChainKeyProblem), the API refuses to start in
 * production on it, and the upgrade adds a missing key (scripts/audit-chain-key.ps1).
 */
const REPO = join(__dirname, '..', '..', '..', '..', '..');
const onWindows = process.platform === 'win32';
const KEY = randomBytes(48).toString('hex');
const tmp = mkdtempSync(join(tmpdir(), 'db09-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe('DB-09: auditChainKeyProblem', () => {
  it('a usable key with its start position: no problem', () => {
    expect(auditChainKeyProblem({ AUDIT_CHAIN_KEY: KEY, AUDIT_CHAIN_KEYED_FROM: '1' })).toBeNull();
    expect(auditChainKeyProblem({ AUDIT_CHAIN_KEY: ` ${KEY} `, AUDIT_CHAIN_KEYED_FROM: ' 18234 ' })).toBeNull();
  });
  it.each([
    [{}, /AUDIT_CHAIN_KEY is not set/],
    [{ AUDIT_CHAIN_KEY: '   ', AUDIT_CHAIN_KEYED_FROM: '1' }, /AUDIT_CHAIN_KEY is not set/],
    [{ AUDIT_CHAIN_KEY: 'a'.repeat(31), AUDIT_CHAIN_KEYED_FROM: '1' }, /shorter than 32/],
    [{ AUDIT_CHAIN_KEY: KEY }, /AUDIT_CHAIN_KEYED_FROM is not set/],
    [{ AUDIT_CHAIN_KEY: KEY, AUDIT_CHAIN_KEYED_FROM: 'first' }, /AUDIT_CHAIN_KEYED_FROM is not set/],
    [{ AUDIT_CHAIN_KEY: KEY, AUDIT_CHAIN_KEYED_FROM: '-3' }, /AUDIT_CHAIN_KEYED_FROM is not set/],
  ])('%o is refused', (env, message) => {
    expect(auditChainKeyProblem(env as NodeJS.ProcessEnv)).toMatch(message);
  });
  it('the example key published in the repository is refused', () => {
    // The fingerprint list (lib/example-secrets.ts) holds the value of the commented
    // placeholder in apps/api/.env.example; read it from there rather than repeat it.
    const line = readFileSync(join(REPO, 'apps', 'api', '.env.example'), 'utf8').split(/\r?\n/).find((l) => /AUDIT_CHAIN_KEY=/.test(l))!;
    const example = /AUDIT_CHAIN_KEY=(\S+)/.exec(line)![1];
    const problem = auditChainKeyProblem({ AUDIT_CHAIN_KEY: example, AUDIT_CHAIN_KEYED_FROM: '1' });
    // A placeholder shorter than 32 characters is refused by length; a longer one as the published example.
    expect(problem).toMatch(example.length < 32 ? /shorter than 32/ : /example value published/);
  });
  it('any secret published in the repository, long enough, is refused as a chain key', () => {
    const line = readFileSync(join(REPO, 'apps', 'api', '.env.example'), 'utf8').split(/\r?\n/).find((l) => /^JWT_SECRET=/.test(l))!;
    const published = line.slice('JWT_SECRET='.length).trim();
    expect(published.length).toBeGreaterThanOrEqual(32);
    expect(auditChainKeyProblem({ AUDIT_CHAIN_KEY: published, AUDIT_CHAIN_KEYED_FROM: '1' })).toMatch(/example value published/);
  });
});

/** Start the API from source with this environment; resolve with its exit code and output. */
function startApi(env: Record<string, string>, waitMs = 60_000): Promise<{ code: number | null; out: string; killed: boolean }> {
  return new Promise((resolve) => {
    // ONE process (`--import tsx`, not the tsx launcher, which starts a second one a kill would leave running).
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/app.ts'], {
      cwd: join(REPO, 'apps', 'api'), windowsHide: true,
      env: {
        ...process.env,
        NODE_ENV: 'production', LOG_DIR: join(tmp, 'logs'), PORT: '3987', API_HTTPS: 'false', API_DOCS: 'off',
        JWT_SECRET: randomBytes(48).toString('hex'), VERIFICATION_TOKEN_SECRET: randomBytes(48).toString('hex'),
        OFFLINE_REPLAY_SECRET: randomBytes(48).toString('hex'), ALLOWED_ORIGINS: 'https://localhost',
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

describe('DB-09: the API refuses to start in production without a usable chain key', () => {
  it('no key: it stops with the reason, before listening', async () => {
    const r = await startApi({ AUDIT_CHAIN_KEY: '', AUDIT_CHAIN_KEYED_FROM: '' });
    expect(r.killed, r.out.slice(-2000)).toBe(false);
    expect(r.code).not.toBe(0);
    expect(r.out).toContain('FATAL: AUDIT_CHAIN_KEY is not set');
    expect(r.out).not.toMatch(/Server listening|listening on/i);
  }, 90_000);

  it('a key without its start position: it stops with that reason', async () => {
    const r = await startApi({ AUDIT_CHAIN_KEY: KEY, AUDIT_CHAIN_KEYED_FROM: '' });
    expect(r.killed, r.out.slice(-2000)).toBe(false);
    expect(r.out).toContain('FATAL: AUDIT_CHAIN_KEYED_FROM is not set');
  }, 90_000);
});

// ── scripts/audit-chain-key.ps1, the REAL functions under Windows PowerShell ──────────────
function ps(command: string): { status: number | null; stdout: string; stderr: string } {
  const script = `$ErrorActionPreference = 'Stop'; . '${join(REPO, 'scripts', 'address-config.ps1')}'; . '${join(REPO, 'scripts', 'audit-chain-key.ps1')}'; ${command}`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout.trim(), stderr: r.stderr };
}
let n = 0;
function envFile(text: string): string {
  const p = join(tmp, `digilog-${++n}.env`);
  writeFileSync(p, text);
  return p;
}
const setKey = (file: string, next: number, dry = false) => ps(`Set-DigilogAuditChainKey -EnvFile '${file}' -NextPosition ${next}${dry ? ' -DryRun' : ''}`);

describe.skipIf(!onWindows)('DB-09: scripts/audit-chain-key.ps1', () => {
  const BASE = 'DATABASE_URL=postgresql://digilog:x@localhost:5433/digilog_db\r\nJWT_SECRET=abc\r\nPORT=3000\r\n';

  it('no key: adds a new 96-hex key and the start position, keeps every other line and the CRLF endings', () => {
    const f = envFile(BASE);
    expect(setKey(f, 18234).stdout).toBe('added-key');
    const text = readFileSync(f, 'utf8');
    expect(text.startsWith(BASE)).toBe(true);
    expect(text).toMatch(/\r\nAUDIT_CHAIN_KEY=[0-9a-f]{96}\r\nAUDIT_CHAIN_KEYED_FROM=18234\r\n$/);
    const again = envFile(BASE);
    setKey(again, 1);
    expect(/AUDIT_CHAIN_KEY=(\w+)/.exec(readFileSync(again, 'utf8'))![1]).not.toBe(/AUDIT_CHAIN_KEY=(\w+)/.exec(text)![1]);
  });

  it('a key without its start position: adds the position, never touches the key', () => {
    const f = envFile(`${BASE}AUDIT_CHAIN_KEY=${KEY}\r\n`);
    expect(setKey(f, 77).stdout).toBe('added-start');
    expect(readFileSync(f, 'utf8')).toBe(`${BASE}AUDIT_CHAIN_KEY=${KEY}\r\nAUDIT_CHAIN_KEYED_FROM=77\r\n`);
    const bad = envFile(`${BASE}AUDIT_CHAIN_KEY=${KEY}\r\nAUDIT_CHAIN_KEYED_FROM=soon\r\n`);
    expect(setKey(bad, 9).stdout).toBe('added-start');
    expect(readFileSync(bad, 'utf8')).toBe(`${BASE}AUDIT_CHAIN_KEY=${KEY}\r\nAUDIT_CHAIN_KEYED_FROM=9\r\n`);
  });

  it('both there: the file is left byte for byte as it was', () => {
    const text = `${BASE}AUDIT_CHAIN_KEY=${KEY}\r\nAUDIT_CHAIN_KEYED_FROM=1\r\n`;
    const f = envFile(text);
    expect(setKey(f, 500).stdout).toBe('kept');
    expect(readFileSync(f, 'utf8')).toBe(text);
  });

  it('-DryRun reports what it would do and writes nothing; a position below 1 is refused', () => {
    const f = envFile(BASE);
    expect(setKey(f, 5, true).stdout).toBe('added-key');
    expect(readFileSync(f, 'utf8')).toBe(BASE);
    const r = setKey(f, 0);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('must be 1 or more');
    expect(readFileSync(f, 'utf8')).toBe(BASE);
  });

  it('Get-DigilogAuditChainKeyProblem names a key that is there but too short, nothing else', () => {
    const problem = (text: string) => ps(`Get-DigilogAuditChainKeyProblem -EnvFile '${envFile(text)}'`).stdout;
    expect(problem(`${BASE}AUDIT_CHAIN_KEY=short\r\n`)).toBe('AUDIT_CHAIN_KEY in digilog.env is shorter than 32 characters');
    expect(problem(`${BASE}AUDIT_CHAIN_KEY=${KEY}\r\n`)).toBe('');
    expect(problem(BASE)).toBe('');
  });
});

describe('DB-09: upgrade.ps1 uses it in the right order', () => {
  const up = readFileSync(join(REPO, 'scripts', 'upgrade.ps1'), 'utf8').split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n');
  const at = (needle: string) => {
    const i = up.indexOf(needle);
    expect(i, needle).toBeGreaterThan(-1);
    return i;
  };

  it('refuses an unusable key before the backup and the migration; adds a missing one after the migration, before the API starts', () => {
    const problem = at('Get-DigilogAuditChainKeyProblem -EnvFile $envFile');
    const backup = at('& $pgDump');
    const schema = at("'apply-schema.ps1'");
    const add = at('Set-DigilogAuditChainKey -EnvFile $envFile -NextPosition ([long]');
    const start = at('sc.exe start $ApiService');
    expect(problem).toBeLessThan(backup);
    expect(backup).toBeLessThan(schema);
    expect(schema).toBeLessThan(add);
    expect(add).toBeLessThan(start);
    expect(up).toContain("FROM audit_chain_head WHERE id = 1");
  });

  it('the installer ships the script', () => {
    expect(readFileSync(join(REPO, 'scripts', 'build-installer.ps1'), 'utf8')).toContain("'audit-chain-key.ps1'");
  });

  it('the script is plain ASCII (Windows PowerShell 5.1 reads a file without a BOM as ANSI)', () => {
    expect(/[^\x00-\x7F]/.test(readFileSync(join(REPO, 'scripts', 'audit-chain-key.ps1'), 'utf8'))).toBe(false);
  });
});
