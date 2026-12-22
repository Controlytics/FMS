/**
 * WAPT-48 (DECISIONS #108): the rules for the second backup folder. The text check (before the password) and the
 * folder check (after it), without a database.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, readdirSync } from 'node:fs';
import { tmpdir, hostname } from 'node:os';
import { join } from 'node:path';
import { copyFolderFormProblem, normaliseCopyFolder, probeCopyFolder } from '../backup-copy-folder.js';

const BACKUPS = 'C:\\ProgramData\\DigiLog\\backups';
const onWindows = process.platform === 'win32';

describe('normaliseCopyFolder', () => {
  it('trims, turns / into \\ and drops trailing backslashes, keeping a drive root', () => {
    expect(normaliseCopyFolder('  E:\\FMS-copy\\  ')).toBe('E:\\FMS-copy');
    expect(normaliseCopyFolder('E:/FMS-copy/')).toBe('E:\\FMS-copy');
    expect(normaliseCopyFolder('E:\\')).toBe('E:\\');
    expect(normaliseCopyFolder('E:')).toBe('E:\\');
    expect(normaliseCopyFolder('\\\\files\\fms\\')).toBe('\\\\files\\fms');
    expect(normaliseCopyFolder('')).toBe('');
  });
});

describe('copyFolderFormProblem (before the password: the text only)', () => {
  const ok = (f: string) => expect(copyFolderFormProblem(normaliseCopyFolder(f), BACKUPS)).toBeNull();
  const refused = (f: string, why: RegExp) => expect(copyFolderFormProblem(normaliseCopyFolder(f), BACKUPS)).toMatch(why);

  it('takes another drive, a drive root and a network share', () => {
    ok('E:\\FMS-backup-copy');
    ok('e:\\FMS backups\\copy 2');
    ok('E:\\');
    ok('\\\\fileserver\\fms-backups');
    ok('\\\\fileserver.granules.local\\fms$\\nightly');
    ok('\\\\192.168.1.20\\fms');
  });

  it('refuses the backups drive: a failure of that drive would lose both', () => {
    refused('C:\\FMS-copy', /same drive as the backups \(C:\)/);
    refused('c:\\ProgramData\\DigiLog\\backups\\copy', /same drive/);
  });

  it('refuses a share on this server', () => {
    refused('\\\\localhost\\fms', /on this server/);
    refused('\\\\127.0.0.1\\fms', /on this server/);
    refused(`\\\\${hostname()}\\fms`, /on this server/);
    refused(`\\\\${hostname().toUpperCase()}.corp.local\\fms`, /on this server/);
  });

  it('refuses the same share as the backups', () => {
    expect(copyFolderFormProblem('\\\\files\\fms\\copy', '\\\\FILES\\FMS\\backups')).toMatch(/same share/);
    expect(copyFolderFormProblem('\\\\files\\other', '\\\\files\\fms\\backups')).toBeNull();
  });

  it('refuses anything that is not a full path, and device paths, dots, streams and forbidden characters', () => {
    refused('FMS-copy', /full path/);
    refused('\\FMS-copy', /full path/);
    refused('E:FMS', /full path/);
    refused('\\\\server', /full path/);
    refused('\\\\?\\E:\\copy', /character/);
    refused('\\\\.\\E:\\copy', /character/);
    refused('E:\\copy\\..\\other', /"\." or "\.\."/);
    refused('\\\\files\\fms\\.\\x', /"\." or "\.\."/);
    refused('E:\\copy:stream', /character/);
    refused('E:\\co*py', /character/);
    refused('E:\\copy\u0007', /character/);
    refused('E:\\a\\\\b', /empty part/);
  });

  it('refuses an empty text and a path over 200 characters', () => {
    expect(copyFolderFormProblem('', BACKUPS)).toMatch(/full path/);
    refused(`E:\\${'a'.repeat(200)}`, /too long/);
  });
});

describe.skipIf(!onWindows)('probeCopyFolder (after the password: the folder itself)', () => {
  let root: string;
  beforeAll(() => { root = mkdtempSync(join(tmpdir(), 'w48-probe-')); });
  afterAll(() => { rmSync(root, { recursive: true, force: true }); });

  it('a writable folder passes, and the check leaves no file behind', async () => {
    const dir = join(root, 'good');
    mkdirSync(dir);
    expect(await probeCopyFolder(dir)).toBeNull();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('a folder that does not exist is refused, and is never created', async () => {
    const dir = join(root, 'missing');
    expect(await probeCopyFolder(dir)).toMatch(/not found\. Create it first/);
    expect(readdirSync(root)).not.toContain('missing');
  });

  it('a file is not a folder', async () => {
    const file = join(root, 'a-file.txt');
    writeFileSync(file, 'x');
    expect(await probeCopyFolder(file)).toMatch(/a file, not a folder/);
  });

  it('a link to another folder is refused', async () => {
    const target = join(root, 'target');
    mkdirSync(target);
    const link = join(root, 'link');
    symlinkSync(target, link, 'junction');
    expect(await probeCopyFolder(link)).toMatch(/link/);
  });

  it('a share on a public address is refused without connecting to it (IP typed, no name lookup)', async () => {
    expect(await probeCopyFolder('\\\\8.8.8.8\\fms')).toMatch(/not on the local network/);
    expect(await probeCopyFolder('\\\\100.64.0.1\\fms')).toMatch(/not on the local network/);
  });

  it('a share whose name cannot be found is refused', async () => {
    expect(await probeCopyFolder('\\\\fms-no-such-host-w48.invalid\\share')).toMatch(/could not be found/);
  });

  it('gives up after its time limit', async () => {
    const started = Date.now();
    // 1 ms: the answer is the time limit's, whatever the folder does.
    const answer = await probeCopyFolder(join(root, 'good'), 1);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(answer === null || /did not answer within/.test(answer)).toBe(true);
  });
});
