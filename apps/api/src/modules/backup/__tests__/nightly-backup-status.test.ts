/**
 * WAPT-48 (DECISIONS #108): reading the nightly backup's status file and choosing the Super Admin's warning.
 * The status text below is laid out exactly as scripts/backup-db.ps1 `Finish` writes it (windows-scripts.test.ts
 * holds the script to those lines).
 */
import { describe, it, expect } from 'vitest';
import { parseBackupStatus, nightlyBackupWarning, type NightlyBackupRun } from '../nightly-backup-status.js';

const statusText = (o: { result?: string; at?: string; copy?: string; to?: string; note?: string; detail?: string } = {}) => `FMS database backup
  Result    : ${o.result ?? 'OK'}
  Timestamp : ${o.at ?? '2026-12-22 01:30:05'}
  File      : C:\\ProgramData\\DigiLog\\backups\\nightly-dfms-20261222-013000.sql
  Size      : 12345 KB
  Detail    : ${o.detail ?? 'pg_dump OK, signed; kept the backups of the newest 14 day(s), deleted 1 older file(s)'}
  Copy      : ${o.copy ?? 'OK'}
  Copy to   : ${o.to ?? '\\\\fileserver\\fms\\nightly-dfms-20261222-013000.sql'}
  Copy note : ${o.note ?? 'copied and checked (SHA-256); kept the newest 14 day(s) there, deleted 0 older file(s)'}

If Result is FAIL, or Timestamp is not from last night, the nightly backup is
NOT protecting your records. If Copy is FAILED, the backup is on this server only
(see Copy note); the second backup folder is set in FMS > Configuration > Second
Backup Copy.
`;

describe('parseBackupStatus', () => {
  it('reads every line the task writes, the time as the server\'s local time', () => {
    const run = parseBackupStatus(statusText());
    expect(run.result).toBe('OK');
    expect(run.at).toEqual(new Date(2026, 11, 22, 1, 30, 5));
    expect(run.file).toBe('C:\\ProgramData\\DigiLog\\backups\\nightly-dfms-20261222-013000.sql');
    expect(run.copy).toEqual({
      state: 'OK',
      to: '\\\\fileserver\\fms\\nightly-dfms-20261222-013000.sql',
      note: 'copied and checked (SHA-256); kept the newest 14 day(s) there, deleted 0 older file(s)',
    });
  });

  it('reads each copy state, and "-" as nothing', () => {
    expect(parseBackupStatus(statusText({ copy: 'NOT SET', to: '-', note: 'no second backup folder is set' })).copy)
      .toEqual({ state: 'NOT_SET', to: null, note: 'no second backup folder is set' });
    expect(parseBackupStatus(statusText({ copy: 'NOT TRIED', to: '-', note: 'no backup was made' })).copy.state).toBe('NOT_TRIED');
    expect(parseBackupStatus(statusText({ copy: 'FAILED', note: 'the copy failed: Access is denied.' })).copy)
      .toMatchObject({ state: 'FAILED', note: 'the copy failed: Access is denied.' });
  });

  it('a status file written before the second copy existed (no Copy lines) reads UNKNOWN', () => {
    const old = statusText().split('\n').filter((l) => !l.startsWith('  Copy')).join('\n');
    const run = parseBackupStatus(old);
    expect(run.result).toBe('OK');
    expect(run.copy).toEqual({ state: 'UNKNOWN', to: null, note: null });
  });

  it('a failed backup and a broken time', () => {
    const run = parseBackupStatus(statusText({ result: 'FAIL', at: 'yesterday', detail: 'pg_dump exited 1 (partial file discarded)', copy: 'NOT TRIED' }));
    expect(run.result).toBe('FAIL');
    expect(run.at).toBeNull();
    expect(run.detail).toBe('pg_dump exited 1 (partial file discarded)');
  });

  it('a Copy note holding " : " keeps all of it', () => {
    expect(parseBackupStatus(statusText({ copy: 'FAILED', note: 'the copy failed: path : E:\\x' })).copy.note).toBe('the copy failed: path : E:\\x');
  });
});

describe('nightlyBackupWarning', () => {
  const now = new Date(2026, 11, 22, 9, 0, 0);
  const run = (o: Partial<NightlyBackupRun> & { copyState?: NightlyBackupRun['copy']['state'] } = {}): NightlyBackupRun => ({
    result: 'OK', at: new Date(2026, 11, 22, 1, 30, 0), file: 'x', detail: null,
    copy: { state: o.copyState ?? 'OK', to: null, note: null }, ...o,
  });
  const setAt = (hoursAgo: number) => new Date(now.getTime() - hoursAgo * 3_600_000);
  const noFolder = { folder: null, setAt: null };

  it('nothing on a server where no backup has run and no folder is set (a development PC)', () => {
    expect(nightlyBackupWarning(null, noFolder, now)).toBeNull();
  });

  it('nothing when the last backup is recent and no folder is set', () => {
    expect(nightlyBackupWarning(run({ copyState: 'NOT_SET' }), noFolder, now)).toBeNull();
  });

  it('a failed backup is the first warning, whatever else', () => {
    expect(nightlyBackupWarning(run({ result: 'FAIL', copyState: 'NOT_TRIED' }), { folder: 'E:\\c', setAt: setAt(100) }, now))
      .toEqual({ kind: 'BACKUP_FAILED' });
  });

  it('a failed copy to the folder set now is red', () => {
    expect(nightlyBackupWarning(run({ copyState: 'FAILED' }), { folder: 'E:\\c', setAt: setAt(48) }, now)).toEqual({ kind: 'COPY_FAILED' });
  });

  it('a failed copy to the folder set BEFORE a new one was chosen is not shown', () => {
    expect(nightlyBackupWarning(run({ copyState: 'FAILED' }), { folder: 'E:\\new', setAt: setAt(1) }, now)).toBeNull();
  });

  it('a failed copy is not shown once the folder is removed', () => {
    expect(nightlyBackupWarning(run({ copyState: 'FAILED' }), { folder: null, setAt: setAt(1) }, now)).toBeNull();
  });

  it('a backup more than 36 hours old is amber, with its age', () => {
    expect(nightlyBackupWarning(run({ at: new Date(now.getTime() - 37 * 3_600_000) }), noFolder, now)).toEqual({ kind: 'BACKUP_STALE', hours: 37 });
    expect(nightlyBackupWarning(run({ at: new Date(now.getTime() - 35 * 3_600_000) }), noFolder, now)).toBeNull();
  });

  it('a folder set more than 36 hours ago with no copy since is amber', () => {
    expect(nightlyBackupWarning(run({ copyState: 'NOT_SET' }), { folder: 'E:\\c', setAt: setAt(40) }, now)).toEqual({ kind: 'COPY_MISSING', hours: 40 });
    expect(nightlyBackupWarning(null, { folder: 'E:\\c', setAt: setAt(40) }, now)).toEqual({ kind: 'COPY_MISSING', hours: 40 });
  });

  it('a folder set less than 36 hours ago waits for the next night', () => {
    expect(nightlyBackupWarning(run({ copyState: 'NOT_SET' }), { folder: 'E:\\c', setAt: setAt(5) }, now)).toBeNull();
  });

  it('a good copy after the folder was set is all well', () => {
    expect(nightlyBackupWarning(run({ copyState: 'OK' }), { folder: 'E:\\c', setAt: setAt(40) }, now)).toBeNull();
  });
});
