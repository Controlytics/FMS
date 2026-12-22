/**
 * The second backup folder (WAPT-48, operator 2026-12-22: "give that file path selection in application in superadmin
 * configurations", DECISIONS #108). The nightly backup task (scripts/backup-db.ps1, run by Windows as SYSTEM) copies
 * every signed nightly backup there too, so losing the server's disk does not lose the backups with it. The backups
 * folder itself (BACKUP_DIR, 14 days, approved OQ TS-01 12.12) does not change.
 *
 * Set by the Super Admin on Configuration -> Second Backup Copy, stored in system_config `backup-copy-folder`
 * (`{ folder: string | null }`); the task reads it from the database at every run.
 *
 * Two checks, in two places on purpose:
 *  - `copyFolderFormProblem` (BEFORE the password): the text alone. A full local path (E:\...) or a share
 *    (\\server\share\...), not on the backups folder's drive / share, not a share on this server, no `..`.
 *  - `probeCopyFolder` (AFTER the password): the folder itself. Touching \\server\share makes Windows connect to that
 *    server with this computer's credentials, so nobody who only holds a Super Admin session (and not its password)
 *    may make the server do it. A share must resolve to the private network only. The folder must exist (it is never
 *    created: a created folder would inherit the drive's permissions, as REPORT_COPY_DIR), not be a link, and take a
 *    file written, read back and deleted by the API, which on an installed server runs as LocalSystem, the account the
 *    nightly task runs as.
 * The task repeats the form check (`Get-DigilogCopyFolderProblem`, scripts/backup-copy.ps1) before every copy.
 */
import { promises as fs } from 'node:fs';
import { hostname as osHostname, networkInterfaces } from 'node:os';
import { win32 } from 'node:path';
import { randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

/** The system_config key. backup-db.ps1 reads `config_value->>'folder'` of this row. */
export const BACKUP_COPY_CONFIG_KEY = 'backup-copy-folder';

/** Longer paths are refused: Windows PowerShell 5.1 still trips over paths near 260 characters. */
export const BACKUP_COPY_FOLDER_MAX_LENGTH = 200;

/** How long the folder check may take: an unreachable share can make Windows wait much longer. */
export const COPY_FOLDER_PROBE_TIMEOUT_MS = 20_000;

/** Trimmed, forward slashes made backslashes, trailing backslashes dropped (a drive root keeps its own: E:\). */
export function normaliseCopyFolder(raw: string): string {
  const s = String(raw ?? '').trim().replace(/\//g, '\\');
  if (/^\\+$/.test(s)) return s; // refused by the form check, kept as typed
  const trimmed = s.replace(/\\+$/, '');
  return /^[A-Za-z]:$/.test(trimmed) ? `${trimmed}\\` : trimmed;
}

type ParsedFolder =
  | { kind: 'local'; drive: string }
  | { kind: 'unc'; host: string; share: string };

function parse(folder: string): ParsedFolder | null {
  const local = /^([A-Za-z]):\\/.exec(folder);
  if (local) return { kind: 'local', drive: local[1].toUpperCase() };
  const unc = /^\\\\([^\\]+)\\([^\\]+)(\\|$)/.exec(folder);
  if (unc) return { kind: 'unc', host: unc[1].toLowerCase(), share: unc[2].toLowerCase() };
  return null;
}

const LOOPBACK_NAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);

/** True when a share's host names this server itself (then the copy is on the same machine as the backups). */
function namesThisServer(host: string): boolean {
  const h = host.toLowerCase();
  if (LOOPBACK_NAMES.has(h) || /^127\./.test(h)) return true;
  const me = osHostname().toLowerCase();
  return h === me || h.split('.')[0] === me;
}

/**
 * What is wrong with the TEXT of a second backup folder, or null. Runs before the password and touches nothing.
 * `backupDir` is the folder the nightly backups are written to (BACKUP_DIR).
 */
export function copyFolderFormProblem(folder: string, backupDir: string): string | null {
  const example = 'Type the full path of a folder on the server, such as E:\\FMS-backup-copy, or of a network share, such as \\\\fileserver\\fms-backups.';
  if (!folder) return example;
  if (folder.length > BACKUP_COPY_FOLDER_MAX_LENGTH) return `The path is too long (at most ${BACKUP_COPY_FOLDER_MAX_LENGTH} characters).`;
  // Control characters and the characters Windows forbids in a name; `?` also rules out \\?\ and \\.\ device paths.
  if (/[\u0000-\u001f"<>|?*]/.test(folder) || /^\\\\\.\\/.test(folder)) return 'The path holds a character a Windows folder name cannot have.';
  const parsed = parse(folder);
  if (!parsed) return example;
  const rest = parsed.kind === 'local' ? folder.slice(3) : folder.slice(2);
  if (rest.split('\\').some((seg) => seg === '.' || seg === '..')) return 'The path may not contain "." or ".." parts.';
  if (rest.split('\\').some((seg, i, all) => seg === '' && i < all.length - 1)) return 'The path has an empty part (two backslashes in a row).';
  if (/:/.test(rest)) return 'The path holds a character a Windows folder name cannot have.';

  const backup = parse(normaliseCopyFolder(backupDir));
  if (parsed.kind === 'unc' && namesThisServer(parsed.host)) {
    return 'That share is on this server. A second copy must be on another computer or another drive, or it is lost with this one.';
  }
  if (backup && parsed.kind === 'local' && backup.kind === 'local' && parsed.drive === backup.drive) {
    return `That folder is on the same drive as the backups (${backup.drive}:). Choose another drive or a network share, or a failure of that drive loses both.`;
  }
  if (backup && parsed.kind === 'unc' && backup.kind === 'unc' && parsed.host === backup.host && parsed.share === backup.share) {
    return 'That folder is on the same share as the backups. Choose another drive or share.';
  }
  return null;
}

// A share must be on the private network: an SMB connection sends this computer's credentials to the server named.
const PRIVATE = new BlockList();
PRIVATE.addSubnet('10.0.0.0', 8, 'ipv4');
PRIVATE.addSubnet('172.16.0.0', 12, 'ipv4');
PRIVATE.addSubnet('192.168.0.0', 16, 'ipv4');
PRIVATE.addSubnet('fc00::', 7, 'ipv6');

function isPrivateLanAddress(ip: string): boolean {
  const address = String(ip ?? '').split('%')[0];
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  const plain = mapped ? mapped[1] : address;
  const v = isIP(plain);
  if (v === 0) return false;
  return PRIVATE.check(plain, v === 4 ? 'ipv4' : 'ipv6');
}

function thisServersAddresses(): Set<string> {
  const out = new Set<string>();
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) out.add(a.address.split('%')[0].toLowerCase());
  }
  return out;
}

/** The share's server must resolve, only to private-network addresses, none of them this server's. */
async function shareHostProblem(host: string): Promise<string | null> {
  const name = host.replace(/^\[(.*)\]$/, '$1');
  let addrs: { address: string }[];
  try {
    addrs = isIP(name) ? [{ address: name }] : await lookup(name, { all: true });
  } catch {
    return `The server "${host}" could not be found on the network.`;
  }
  if (addrs.length === 0) return `The server "${host}" could not be found on the network.`;
  if (addrs.some((a) => !isPrivateLanAddress(a.address))) {
    return `The server "${host}" is not on the local network (10.x, 172.16-31.x or 192.168.x). Backups are copied only to a share on the local network.`;
  }
  const mine = thisServersAddresses();
  if (addrs.some((a) => mine.has(a.address.toLowerCase()))) {
    return 'That share is on this server. A second copy must be on another computer or another drive, or it is lost with this one.';
  }
  return null;
}

function codeOf(err: unknown): string {
  return String((err as NodeJS.ErrnoException)?.code ?? '');
}

async function folderProblem(folder: string): Promise<string | null> {
  const parsed = parse(folder);
  if (parsed?.kind === 'unc') {
    const hostProblem = await shareHostProblem(parsed.host);
    if (hostProblem) return hostProblem;
  }
  let st;
  try {
    st = await fs.lstat(folder);
  } catch (err) {
    const code = codeOf(err);
    if (code === 'EACCES' || code === 'EPERM') return 'The server is not allowed to open that folder. A network share must give this server\'s computer account write access.';
    if (code === 'ENOENT' || code === 'ENOTDIR') return 'That folder was not found. Create it first (for the server and administrators only), then save again.';
    return 'That folder could not be reached from the server.';
  }
  if (st.isSymbolicLink()) return 'That path is a link to another folder. Type the real folder.';
  if (!st.isDirectory()) return 'That path is a file, not a folder.';

  // One file written, read back and deleted, as the account the API runs as (LocalSystem on an installed server,
  // the account of the nightly task).
  const probe = win32.join(folder, `.fms-copy-check-${randomUUID()}.tmp`);
  const text = `FMS second backup folder check ${new Date().toISOString()}`;
  try {
    await fs.writeFile(probe, text, { flag: 'wx' });
  } catch (err) {
    const code = codeOf(err);
    if (code === 'EACCES' || code === 'EPERM') return 'The server cannot write to that folder. A network share must give this server\'s computer account write access.';
    if (code === 'ENOSPC') return 'That folder\'s drive is full.';
    return 'The server cannot write to that folder.';
  }
  try {
    const back = await fs.readFile(probe, 'utf8');
    if (back !== text) return 'A file written to that folder did not read back the same.';
  } catch {
    return 'The server wrote a file to that folder but could not read it back.';
  } finally {
    await fs.unlink(probe).catch(() => undefined);
  }
  return null;
}

/**
 * What is wrong with the FOLDER itself, or null. Runs after the password (see the file comment). Never throws; an
 * unreachable share that makes Windows wait is cut off after `timeoutMs`.
 */
export async function probeCopyFolder(folder: string, timeoutMs = COPY_FOLDER_PROBE_TIMEOUT_MS): Promise<string | null> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<string>((resolve) => {
    timer = setTimeout(() => resolve(`That folder did not answer within ${Math.round(timeoutMs / 1000)} seconds.`), timeoutMs);
  });
  try {
    return await Promise.race([folderProblem(folder).catch(() => 'That folder could not be checked.'), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
