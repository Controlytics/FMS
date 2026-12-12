import { describe, it, expect, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';

/**
 * INF-05 (security audit 2026-12-10; operator 2026-12-11 "Yes, free fix now"): every Setup.exe and APK
 * build writes its SHA-256 check code beside the file (<file>.sha256, sha256sum format), so the person
 * installing can tell the built file from one changed on the way. One helper, scripts/checksum-file.ps1,
 * called by build-installer.ps1 (after the optional signing), build-apk.ps1 and build-site-apk.ps1.
 */
const REPO = join(__dirname, '..', '..', '..', '..', '..');
const SCRIPTS = join(REPO, 'scripts');
const onWindows = process.platform === 'win32';
const tmp = mkdtempSync(join(tmpdir(), 'inf05-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const read = (name: string) => readFileSync(join(SCRIPTS, name), 'utf8');
const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');

function ps(command: string): { status: number | null; stdout: string; stderr: string } {
  const script = `$ErrorActionPreference = 'Stop'; . '${join(SCRIPTS, 'checksum-file.ps1')}'; ${command}`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], { encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout.trim(), stderr: r.stderr };
}

describe.skipIf(!onWindows)('INF-05: scripts/checksum-file.ps1 (the real PowerShell function)', () => {
  it('writes <file>.sha256 holding "<sha256>  <file name>" and returns the same code', () => {
    const body = randomBytes(200_000);
    const file = join(tmp, 'FMS-Setup-9.9.9.exe');
    writeFileSync(file, body);
    const r = ps(`$s = Write-DigilogChecksumFile -Path '${file}'; Write-Output $s.Hash; Write-Output $s.File`);
    expect(r.status, r.stderr).toBe(0);
    const [hash, out] = r.stdout.split(/\r?\n/);
    expect(hash).toBe(sha256(body));
    expect(out).toBe(`${file}.sha256`);
    expect(readFileSync(`${file}.sha256`, 'utf8')).toBe(`${sha256(body)}  FMS-Setup-9.9.9.exe\n`);
  });

  it('agrees with Get-FileHash, the command the person installing runs', () => {
    const file = join(tmp, 'DigiLog-FilterOps.apk');
    writeFileSync(file, randomBytes(50_000));
    const r = ps(`Write-DigilogChecksumFile -Path '${file}' | Out-Null; (Get-FileHash -LiteralPath '${file}' -Algorithm SHA256).Hash`);
    expect(r.status, r.stderr).toBe(0);
    const code = readFileSync(`${file}.sha256`, 'utf8').split(' ')[0];
    expect(r.stdout.toLowerCase()).toBe(code);
  });

  it('a changed file gets a different code, and the file is rewritten (never a stale code)', () => {
    const file = join(tmp, 'changed.apk');
    writeFileSync(file, Buffer.from('first build'));
    expect(ps(`Write-DigilogChecksumFile -Path '${file}' | Out-Null`).status).toBe(0);
    const first = readFileSync(`${file}.sha256`, 'utf8');
    writeFileSync(file, Buffer.from('first build, one byte changed!'));
    expect(ps(`Write-DigilogChecksumFile -Path '${file}' | Out-Null`).status).toBe(0);
    const second = readFileSync(`${file}.sha256`, 'utf8');
    expect(second).not.toBe(first);
    expect(second.split(' ')[0]).toBe(sha256(readFileSync(file)));
  });

  it('a missing file or a folder is an error, and no .sha256 is written', () => {
    const missing = join(tmp, 'nope.exe');
    expect(ps(`Write-DigilogChecksumFile -Path '${missing}'`).status).not.toBe(0);
    expect(existsSync(`${missing}.sha256`)).toBe(false);
    const dir = join(tmp, 'a-folder');
    mkdirSync(dir);
    expect(ps(`Write-DigilogChecksumFile -Path '${dir}'`).status).not.toBe(0);
    expect(existsSync(`${dir}.sha256`)).toBe(false);
  });

  it('a path with spaces works (the repository itself lives under one)', () => {
    const dir = join(tmp, 'with space');
    mkdirSync(dir);
    const file = join(dir, 'FMS-Granules.apk');
    writeFileSync(file, Buffer.from('x'));
    expect(ps(`Write-DigilogChecksumFile -Path '${file}' | Out-Null`).status).toBe(0);
    expect(readFileSync(`${file}.sha256`, 'utf8')).toBe(`${sha256(Buffer.from('x'))}  FMS-Granules.apk\n`);
  });
});

describe('INF-05: every build writes the check code of its final file', () => {
  it('build-installer.ps1 writes it for Setup.exe AFTER the optional signing (signing changes the file)', () => {
    const s = read('build-installer.ps1');
    const dot = s.indexOf(". (Join-Path $PSScriptRoot 'checksum-file.ps1')");
    const call = s.indexOf('Write-DigilogChecksumFile -Path $setupExe');
    const sign = s.indexOf('Sign-File $signtool $setupExe');
    expect(dot).toBeGreaterThan(-1);
    expect(call).toBeGreaterThan(dot);
    expect(sign).toBeGreaterThan(-1);
    expect(call).toBeGreaterThan(sign);
    // Nothing writes to Setup.exe after the code is taken.
    expect(s.slice(call)).not.toMatch(/Sign-File|signtool|Copy-Item[^\n]*\$setupExe/);
  });

  it('build-apk.ps1 writes it for the copied APK (-OutFile), after the copy', () => {
    const s = read('build-apk.ps1');
    expect(s).toContain(". (Join-Path $PSScriptRoot 'checksum-file.ps1')");
    const copy = s.indexOf('Copy-Item -LiteralPath $builtApk -Destination $OutFile');
    const call = s.indexOf('Write-DigilogChecksumFile -Path $OutFile');
    expect(copy).toBeGreaterThan(-1);
    expect(call).toBeGreaterThan(copy);
  });

  it('build-site-apk.ps1 writes it for FMS-<site>.apk, after the copy, and names it in the notes', () => {
    const s = read('build-site-apk.ps1');
    expect(s).toContain(". (Join-Path $PSScriptRoot 'checksum-file.ps1')");
    const copy = s.indexOf('Copy-Item $builtApk $outApk');
    const call = s.indexOf('Write-DigilogChecksumFile -Path $outApk');
    expect(copy).toBeGreaterThan(-1);
    expect(call).toBeGreaterThan(copy);
    expect(s).toContain('"Check code file : FMS-$Site.apk.sha256');
  });

  it('the helper is plain ASCII (Windows PowerShell 5.1 reads a BOM-less file as the ANSI code page)', () => {
    const b = readFileSync(join(SCRIPTS, 'checksum-file.ps1'));
    expect([...b].every((c) => c < 128)).toBe(true);
  });
});
