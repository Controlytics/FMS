import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

/**
 * scripts/backup-retention.ps1: which nightly backups backup-db.ps1 deletes
 * (operator 2026-12-08: "7 days; when the 8th day comes remove the oldest file"; the scripts pass 14 since
 * 2026-12-14, the approved OQ script TS-01 12.12, DECISIONS #72. These cases exercise the rule with 7.)
 * Runs the REAL PowerShell function on file names; Windows only (the script ships
 * to Windows servers and runs under Windows PowerShell 5.1).
 */
const SCRIPT = join(__dirname, '..', '..', '..', '..', '..', 'scripts', 'backup-retention.ps1');
const onWindows = process.platform === 'win32';

function stale(names: string[], keepDays: number): string[] {
  const list = names.map((n) => `'${n.replace(/'/g, "''")}'`).join(',');
  const cmd = `. '${SCRIPT.replace(/'/g, "''")}'; $r = Select-DigilogStaleNightlyBackups -Names @(${list}) -KeepDays ${keepDays}; @($r) | ForEach-Object { $_ }`;
  const out = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', cmd], { encoding: 'utf8' });
  if (out.status !== 0) throw new Error(`powershell failed: ${out.stderr}`);
  return out.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).sort();
}

const nightly = (day: string, time = '013000', db = 'digilog_db') => `nightly-${db}-${day}-${time}.sql`;

describe.skipIf(!onWindows)('backup-retention.ps1 Select-DigilogStaleNightlyBackups', () => {
  it('7 days of backups: nothing is deleted', () => {
    const names = ['20261201', '20261202', '20261203', '20261204', '20261205', '20261206', '20261207'].map((d) => nightly(d));
    expect(stale(names, 7)).toEqual([]);
  });

  it('the 8th day\'s backup pushes out the OLDEST day only', () => {
    const names = ['20261201', '20261202', '20261203', '20261204', '20261205', '20261206', '20261207', '20261208'].map((d) => nightly(d));
    expect(stale(names, 7)).toEqual([nightly('20261201')]);
  });

  it('counts days that HAVE a backup: a server off for weeks still keeps its last 7', () => {
    const names = ['20261001', '20261010', '20261020', '20261101', '20261110', '20261120', '20261201', '20261208'].map((d) => nightly(d));
    expect(stale(names, 7)).toEqual([nightly('20261001')]);
  });

  it('two backups on one day (nightly + Run now) are ONE day; the whole oldest day goes together', () => {
    const days = ['20261201', '20261202', '20261203', '20261204', '20261205', '20261206', '20261207', '20261208'];
    const names = [...days.map((d) => nightly(d)), nightly('20261208', '154500'), nightly('20261201', '101500')];
    expect(stale(names, 7)).toEqual([nightly('20261201'), nightly('20261201', '101500')].sort());
  });

  it('never selects a file backup-db.ps1 did not write (pre-upgrade, pre-restore, the status file, other names)', () => {
    const days = ['20261201', '20261202', '20261203', '20261204', '20261205', '20261206', '20261207', '20261208', '20261209'];
    const others = ['pre-upgrade-1.1.0-20261101-120000.sql', 'pre-restore-20261101-120000.dump', 'LAST-BACKUP-STATUS.txt', 'nightly-notes.txt', 'nightly-digilog_db-2026120-013000.sql'];
    const result = stale([...days.map((d) => nightly(d)), ...others], 7);
    expect(result).toEqual([nightly('20261201'), nightly('20261202')].sort());
  });

  it('no files, or fewer than the days kept: nothing', () => {
    expect(stale([], 7)).toEqual([]);
    expect(stale([nightly('20261208')], 7)).toEqual([]);
  });

  it('KeepDays below 1 still keeps the newest day', () => {
    expect(stale([nightly('20261207'), nightly('20261208')], 0)).toEqual([nightly('20261207')]);
  });
});
