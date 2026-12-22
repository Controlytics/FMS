import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync, symlinkSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { copyFolderFormProblem, normaliseCopyFolder } from '../../modules/backup/backup-copy-folder.js';

/**
 * scripts/backup-copy.ps1 (WAPT-48, DECISIONS #108): the nightly task's copy to the second backup folder. Runs the
 * REAL PowerShell functions (Windows PowerShell 5.1, as on a server) on temporary folders. The backups folder is
 * named on another drive letter (Q:) so a temporary folder on C: is "another drive"; it is only compared, never read.
 */
const SCRIPT = join(__dirname, '..', '..', '..', '..', '..', 'scripts', 'backup-copy.ps1');
const onWindows = process.platform === 'win32';
const FAKE_BACKUPS = 'Q:\\fms-backups';
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

function ps(body: string): string {
  const cmd = `$ErrorActionPreference = 'Continue'; . ${q(SCRIPT)}; ${body}`;
  const out = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', cmd], { encoding: 'utf8' });
  if (out.status !== 0) throw new Error(`powershell failed (${out.status}): ${out.stderr}`);
  return out.stdout.trim();
}

function copy(file: string, copyDir: string, keepDays = 14, backupDir = FAKE_BACKUPS) {
  const json = ps(`Copy-DigilogNightlyBackup -File ${q(file)} -CopyDir ${q(copyDir)} -BackupDir ${q(backupDir)} -KeepDays ${keepDays} | ConvertTo-Json -Compress`);
  return JSON.parse(json) as { State: string; To: string; Note: string };
}

const nightly = (day: string, time = '013000') => `nightly-dfms-${day}-${time}.sql`;

describe.skipIf(!onWindows)('backup-copy.ps1 Copy-DigilogNightlyBackup', () => {
  let root: string;
  let backups: string;
  let copyDir: string;
  const roots: string[] = [];
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'w48-copy-'));
    roots.push(root);
    backups = join(root, 'backups');
    copyDir = join(root, 'copy');
    mkdirSync(backups);
    mkdirSync(copyDir);
  });
  afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

  it('copies the backup byte for byte under its own name, checked, with no temporary file left', () => {
    const file = join(backups, nightly('20261222'));
    writeFileSync(file, `-- dump\n${'x'.repeat(50_000)}\n-- FMS-BACKUP-SIGNATURE v1 abc\n`);
    const r = copy(file, copyDir);
    expect(r.State).toBe('OK');
    expect(r.To).toBe(join(copyDir, nightly('20261222')));
    expect(r.Note).toMatch(/copied and checked \(SHA-256\); kept the newest 14 day\(s\) there, deleted 0 older file\(s\)/);
    expect(readFileSync(r.To)).toEqual(readFileSync(file));
    expect(readdirSync(copyDir)).toEqual([nightly('20261222')]);
  });

  it('keeps the newest 14 days of nightly backups in the copy folder and nothing else is touched', () => {
    const days = Array.from({ length: 15 }, (_, i) => `202612${String(i + 1).padStart(2, '0')}`);
    for (const d of days) writeFileSync(join(copyDir, nightly(d)), d);
    writeFileSync(join(copyDir, 'notes.txt'), 'IT notes');
    writeFileSync(join(copyDir, 'pre-upgrade-1.1.0-20261101-120000.sql'), 'kept');
    const file = join(backups, nightly('20261222'));
    writeFileSync(file, 'today');
    const r = copy(file, copyDir);
    expect(r.State).toBe('OK');
    const left = readdirSync(copyDir);
    // 16 backup days now: the two oldest go.
    expect(left).not.toContain(nightly('20261201'));
    expect(left).not.toContain(nightly('20261202'));
    expect(left).toContain(nightly('20261203'));
    expect(left).toContain(nightly('20261222'));
    expect(left).toContain('notes.txt');
    expect(left).toContain('pre-upgrade-1.1.0-20261101-120000.sql');
    expect(r.Note).toMatch(/deleted 2 older file\(s\)/);
  });

  it('removes a temporary file left by a run that was cut off, once it is 12 hours old, and keeps a fresh one', () => {
    const old = join(copyDir, `${nightly('20261220')}.partial`);
    const fresh = join(copyDir, `${nightly('20261221')}.partial`);
    writeFileSync(old, 'half');
    writeFileSync(fresh, 'half');
    const longAgo = new Date(Date.now() - 13 * 3_600_000);
    utimesSync(old, longAgo, longAgo);
    const file = join(backups, nightly('20261222'));
    writeFileSync(file, 'today');
    expect(copy(file, copyDir).State).toBe('OK');
    expect(existsSync(old)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
  });

  it('a folder that does not exist: FAILED, and it is not created', () => {
    const file = join(backups, nightly('20261222'));
    writeFileSync(file, 'today');
    const missing = join(root, 'missing');
    const r = copy(file, missing);
    expect(r).toMatchObject({ State: 'FAILED', To: missing });
    expect(r.Note).toMatch(/not found or could not be reached/);
    expect(existsSync(missing)).toBe(false);
  });

  it('the backups drive: FAILED before anything is copied', () => {
    const file = join(backups, nightly('20261222'));
    writeFileSync(file, 'today');
    const r = copy(file, copyDir, 14, join(root, 'backups'));
    expect(r.State).toBe('FAILED');
    expect(r.Note).toMatch(/second backup folder refused: it is on the same drive as the backups \(C:\)/);
    expect(readdirSync(copyDir)).toEqual([]);
  });

  it('a link to another folder: FAILED', () => {
    const file = join(backups, nightly('20261222'));
    writeFileSync(file, 'today');
    const link = join(root, 'link');
    symlinkSync(copyDir, link, 'junction');
    const r = copy(file, link);
    expect(r.State).toBe('FAILED');
    expect(r.Note).toMatch(/link to another folder/);
    expect(readdirSync(copyDir)).toEqual([]);
  });

  it('a backup file that cannot be read: FAILED with the reason on one line, no temporary file left', () => {
    const r = copy(join(backups, nightly('20261222')), copyDir);
    expect(r.State).toBe('FAILED');
    expect(r.Note).toMatch(/^the copy failed: /);
    expect(r.Note).not.toMatch(/[\r\n]/);
    expect(readdirSync(copyDir)).toEqual([]);
  });
});

describe.skipIf(!onWindows)('backup-copy.ps1 Get-DigilogCopyFolderProblem matches the app\'s check', () => {
  // The task repeats the app's text check before every copy (a value put into the database by other means is not
  // trusted). Same verdict for every case: refused or not.
  const cases = [
    'E:\\FMS-backup-copy', 'E:\\', '\\\\fileserver\\fms-backups', '\\\\192.168.1.20\\fms\\x', 'C:\\FMS-copy',
    '\\\\localhost\\fms', '\\\\127.0.0.1\\fms', 'FMS-copy', '\\\\server', '\\\\?\\E:\\x', '\\\\.\\E:\\x',
    'E:\\copy\\..\\x', 'E:\\a\\\\b', 'E:\\copy:s', 'E:\\co*py', `E:\\${'a'.repeat(200)}`, 'E:FMS',
  ];
  it.each(cases)('%s', (folder) => {
    const backupDir = 'C:\\ProgramData\\DigiLog\\backups';
    const f = normaliseCopyFolder(folder);
    const script = ps(`$p = Get-DigilogCopyFolderProblem -Folder ${q(f)} -BackupDir ${q(backupDir)}; if ($p) { 'REFUSED: ' + $p } else { 'OK' }`);
    const app = copyFolderFormProblem(f, backupDir);
    expect(script.startsWith('REFUSED'), script).toBe(app !== null);
  });
});
