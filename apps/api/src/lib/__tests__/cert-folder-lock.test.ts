/**
 * INF-09 (security audit 2026-12-10): issue-lan-cert.ps1 wrote each private key into <data root>\certs, which was
 * never locked (it holds rootCA.pem, the file tablets are given), and locked the key a moment later: for that
 * moment the key carried the folder's inherited "Users: read", so a user polling the folder could copy rootCA.key.
 * Users could also create files there. Now the folder is locked BEFORE any key is written
 * (Protect-DigilogCertFolder, secure-paths.ps1): SYSTEM + Administrators, inherited; Users list the folder and read
 * rootCA.pem only, so the Start-menu "Install tablet certificate (rootCA.pem)" shortcut still works.
 *
 * The behaviour check runs the REAL function under Windows PowerShell 5.1. This test process is not elevated, so
 * only the owner change (/setowner, needs Administrator) is stubbed and recorded; every permission is set by the
 * real icacls and read back.
 */
import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const REPO = join(__dirname, '..', '..', '..', '..', '..');
const code = (rel: string) => readFileSync(join(REPO, rel), 'utf8').split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n');
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
const SYSTEM = 'S-1-5-18', ADMINS = 'S-1-5-32-544', USERS = 'S-1-5-32-545';

function ps(command: string): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    let out = '';
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command], { windowsHide: true });
    p.stdout.on('data', (d) => { out += String(d); });
    p.stderr.on('data', (d) => { out += String(d); });
    p.on('close', (c) => resolve({ code: c, out }));
  });
}

describe('INF-09: issue-lan-cert.ps1 locks certs\\ before it writes a key', () => {
  it('the folder lock comes before the first key is generated, and again after a new rootCA.pem', () => {
    const s = code('scripts/issue-lan-cert.ps1');
    const dot = s.indexOf(". (Join-Path $PSScriptRoot 'secure-paths.ps1')");
    const lock = s.indexOf('Protect-DigilogCertFolder $CertDir');
    const firstKey = s.indexOf('Invoke-Ssl genrsa');
    expect(dot).toBeGreaterThan(s.indexOf('New-Item -ItemType Directory -Force -Path $CertDir'));
    expect(lock).toBeGreaterThan(dot);
    expect(lock, 'locked BEFORE any key is written').toBeLessThan(firstKey);
    const ca = s.indexOf('-subj "/CN=DigiLog Local CA" -out $caPem');
    const relock = s.indexOf('Protect-DigilogCertFolder $CertDir', ca);
    expect(relock).toBeGreaterThan(ca);
    expect(relock, 'inside the new-CA branch, before the server key').toBeLessThan(s.indexOf('if (-not (Test-Path $srvKey))'));
  });
});

describe.skipIf(process.platform !== 'win32')('INF-09: Protect-DigilogCertFolder on a real folder', () => {
  it('SYSTEM + Administrators own everything; Users list the folder and read rootCA.pem only; hand-set entries go', async () => {
    const root = mkdtempSync(join(tmpdir(), 'fms-certs-'));
    const certs = join(root, 'certs');
    mkdirSync(certs);
    for (const f of ['rootCA.pem', 'rootCA.key', 'server.key', 'server.crt', 'server.crt.new']) writeFileSync(join(certs, f), 'x');
    try {
      const script = [
        `. ${q(join(REPO, 'scripts', 'secure-paths.ps1'))}`,
        // a hand-set entry before Setup runs (a user's "Everyone: read")
        `$null = & "$env:SystemRoot\\System32\\icacls.exe" ${q(certs)} /grant '*S-1-1-0:(OI)(CI)R'`,
        "$script:owners = @()",
        // only the owner change is stubbed (needs Administrator); every other icacls call is the real one
        'function icacls.exe { if ($args -contains \'/setowner\') { $script:owners += ($args -join \' \'); $global:LASTEXITCODE = 0; return }; & "$env:SystemRoot\\System32\\icacls.exe" @args }',
        `$ok = Protect-DigilogCertFolder ${q(certs)}`,
        'function Show($p) { $a = Get-Acl -LiteralPath $p; @{ protected = $a.AreAccessRulesProtected; rules = @($a.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]) | ForEach-Object { @{ sid = $_.IdentityReference.Value; rights = [string]$_.FileSystemRights; inherit = [string]$_.InheritanceFlags; type = [string]$_.AccessControlType } }) } }',
        `$r = @{ ok = $ok; problem = $script:DigilogLockProblem; owners = $script:owners; folder = (Show ${q(certs)}); files = @{} }`,
        `foreach ($f in Get-ChildItem -LiteralPath ${q(certs)} -File) { $r.files[$f.Name] = Show $f.FullName }`,
        '$r | ConvertTo-Json -Depth 6 -Compress',
      ].join('\n');
      const res = await ps(script);
      const r = JSON.parse(res.out.trim().split(/\r?\n/).pop() ?? '{}');
      expect(r.ok, res.out).toBe(true);
      expect(r.owners).toEqual([`${certs} /setowner *${ADMINS} /T /Q`]);

      type Rule = { sid: string; rights: string; inherit: string; type: string };
      const rules = (x: { rules: Rule[] }) => x.rules.map((e) => `${e.type}:${e.sid}:${e.rights}:${e.inherit}`).sort();
      expect(r.folder.protected).toBe(true); // nothing inherited from the parent
      expect(rules(r.folder)).toEqual([
        `Allow:${ADMINS}:FullControl:ContainerInherit, ObjectInherit`,
        `Allow:${SYSTEM}:FullControl:ContainerInherit, ObjectInherit`,
        `Allow:${USERS}:ReadAndExecute, Synchronize:None`, // list THIS folder only: no create, nothing inherited
      ].sort());
      const onlySystemAdmins = [`Allow:${ADMINS}:FullControl:None`, `Allow:${SYSTEM}:FullControl:None`].sort();
      for (const f of ['rootCA.key', 'server.key', 'server.crt', 'server.crt.new']) expect(rules(r.files[f]), f).toEqual(onlySystemAdmins);
      expect(rules(r.files['rootCA.pem'])).toEqual([...onlySystemAdmins, `Allow:${USERS}:Read, Synchronize:None`].sort());
    } finally {
      // the test user still owns the files (the owner change was stubbed): give the folder back before deleting it
      await ps(`$null = & "$env:SystemRoot\\System32\\icacls.exe" ${q(certs)} /reset /T /C /Q`);
      rmSync(root, { recursive: true, force: true });
    }
  }, 120_000);

  it('a link inside certs\\ is refused before any permission changes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'fms-certs-'));
    const certs = join(root, 'certs');
    mkdirSync(certs);
    mkdirSync(join(root, 'elsewhere'));
    try {
      const res = await ps([
        `cmd /c mklink /J ${q(join(certs, 'link'))} ${q(join(root, 'elsewhere'))} | Out-Null`,
        `. ${q(join(REPO, 'scripts', 'secure-paths.ps1'))}`,
        `$ok = Protect-DigilogCertFolder ${q(certs)}`,
        `@{ ok = $ok; problem = $script:DigilogLockProblem; protected = (Get-Acl -LiteralPath ${q(certs)}).AreAccessRulesProtected } | ConvertTo-Json -Compress`,
      ].join('\n'));
      const r = JSON.parse(res.out.trim().split(/\r?\n/).pop() ?? '{}');
      expect(r.ok, res.out).toBe(false);
      expect(r.problem).toMatch(/is a junction or symbolic link/);
      expect(r.protected).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 60_000);
});
