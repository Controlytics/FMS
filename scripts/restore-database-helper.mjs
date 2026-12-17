/**
 * Node half of scripts/restore-database.ps1 (D-DB-6, 2026-10-22). Run ONLY by that
 * script - it validates paths, builds the SQL and decides what happens next.
 *
 * Why Node at all:
 *   - PowerShell 5.1 cannot pipe bytes between two native programs (it re-encodes
 *     every line as a string), and the dump has to stream into ONE psql session.
 *   - The audit-trail steps must run the APP'S OWN code, not a copy of it:
 *     preserveUnbackedAuditRows + resyncSequencesAfterRestore (what the in-app
 *     restore does after pg_restore), verifyAuditChain, and auditLog (the keyed
 *     HMAC chain - AUDIT_CHAIN_KEY lives in digilog.env, never in the database).
 *
 * Commands (each prints ONE result line on stdout: "@@restore-result@@" + JSON;
 * progress goes to stderr):
 *   inspect-sql <file>                     plain-SQL dump: header, trailer, schemas, COPY targets
 *   load --psql P --prelude F --postlude F (--sql FILE | --pg-restore R --archive A --list L)
 *                                          stream the dump into ONE psql transaction
 *   carry-over --keep-table T [...]        app's preserveUnbackedAuditRows for each keep
 *                                          table, then resyncSequencesAfterRestore
 *   verify-chain [--from-position N] [--window N]
 *                                          app's verifyAuditChain, windowed (overlap by one)
 *   chain-tip                              highest chain_position + its checksum
 *   schema-guards (--out FILE | --before FILE)
 *                                          app's readSchemaGuards: save the live database's
 *                                          protections, or compare the restored ones with them
 *   write-restored-row --payload FILE      app's auditLog(BACKUP_RESTORED)
 *
 * App-code commands take: --api-src DIR (apps/api/src, dev, run under tsx) or
 * --api-dist DIR (runtime\api\dist, installed), --env-file FILE and --expect-db NAME.
 * DATABASE_URL must already be set in the environment by the caller; dotenv never
 * overrides it, and the connected database is checked against --expect-db before
 * anything is read or written.
 */
import { createReadStream, readFileSync, writeFileSync, openSync, readSync, fstatSync, closeSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [, , command, ...rest] = process.argv;

function arg(name) {
  const i = rest.indexOf(name);
  return i >= 0 && i + 1 < rest.length ? rest[i + 1] : undefined;
}
function args(name) {
  const out = [];
  for (let i = 0; i < rest.length; i++) if (rest[i] === name && i + 1 < rest.length) out.push(rest[i + 1]);
  return out;
}
const RESULT_MARK = '@@restore-result@@';
// One line of an error for the operator (Prisma messages span many lines).
function firstErrorLine(err) {
  const lines = String(err?.message ?? err).split('\n').map((s) => s.trim()).filter(Boolean);
  // A Prisma error opens with 'Invalid `prisma.x()` invocation in <path>'; the cause is the last line.
  return (lines[0]?.startsWith('Invalid `prisma') ? lines[lines.length - 1] : lines[0]) ?? 'unknown error';
}
function progress(msg) {
  process.stderr.write(`[helper] ${msg}\n`);
}
function done(obj) {
  // Marked: the app's logger also writes to stdout (lib/logger.ts never drops it),
  // so the caller looks for this prefix, not for "a line starting with {".
  process.stdout.write(RESULT_MARK + JSON.stringify(obj) + '\n');
}

// Statements a dump carries that must NOT run against an existing database:
//   - the public schema already exists (it is never dropped here), and on an
//     installed server it belongs to pg_database_owner;
//   - the extensions belong to the cluster superuser on an installed server
//     (provision-db.ps1 creates them as `postgres`), so the app role may not
//     COMMENT on them. CREATE EXTENSION IF NOT EXISTS is harmless and is kept.
// pg_dump writes each of these on ONE line, outside any COPY block.
//   - the dump's own \restrict / \unrestrict pair (PostgreSQL 18): `load` locks psql
//     with a key of its OWN before the first line of the stream and never unlocks it,
//     so no psql command in the file can run (`\!` runs a program as the account
//     doing the restore; WAPT-28, 2026-12-17). A file knows its own key and could
//     unlock itself; it cannot know this one. A second \restrict is an error, so the
//     file's own lines are dropped, not passed on.
const SKIP_LINE = [
  /^CREATE SCHEMA public;$/,
  /^ALTER SCHEMA public OWNER TO .*;$/,
  /^COMMENT ON SCHEMA public IS .*;$/,
  /^COMMENT ON EXTENSION .*;$/,
  /^\\restrict \S+$/,
  /^\\unrestrict \S+$/,
];
const DUMP_COMPLETE = '-- PostgreSQL database dump complete';

/**
 * Walk a SQL dump stream (a plain .sql file, or pg_restore's output for an archive)
 * line by line, tracking COPY blocks so data rows are never mistaken for statements,
 * and write every kept line to `out` (a writable stream, or null to only inspect).
 * Lines are split on the LF BYTE and data lines are passed through as raw bytes:
 * decoding chunk by chunk could split a multi-byte UTF-8 character across two chunks.
 * Counts the data rows of every COPY block (one line per row in COPY text format -
 * embedded newlines are escaped), so the caller can check that each table holds
 * exactly the rows the backup carried.
 */
function walkSqlStream(stream, out) {
  return new Promise((resolve, reject) => {
    const seen = { header: false, complete: false, schemas: [], copyTargets: [], copyRows: {}, skipped: [], bytes: 0, lines: 0 };
    let inCopy = false;
    let copyTarget = null;
    let carry = Buffer.alloc(0);
    let firstLine = true;
    const handle = (buf) => {
      seen.lines++;
      // Data lines are passed through as raw bytes; only statement lines are decoded.
      if (inCopy) {
        if (buf.length <= 3 && buf.toString('latin1').replace(/\r$/, '') === '\\.') inCopy = false;
        else seen.copyRows[copyTarget]++;
        return buf;
      }
      const bare = buf.toString('utf8').replace(/\r$/, '');
      if (firstLine) { firstLine = false; seen.header = bare.startsWith('--'); }
      if (bare === DUMP_COMPLETE) seen.complete = true;
      const copy = /^COPY ([^ (]+) .*FROM stdin;$/.exec(bare);
      if (copy) {
        inCopy = true;
        copyTarget = copy[1];
        seen.copyTargets.push(copyTarget);
        seen.copyRows[copyTarget] = seen.copyRows[copyTarget] ?? 0;
        return buf;
      }
      const schema = /^CREATE SCHEMA ([^ ;]+);$/.exec(bare);
      if (schema && schema[1] !== 'public') seen.schemas.push(schema[1].replace(/^"|"$/g, ''));
      if (SKIP_LINE.some((re) => re.test(bare))) { seen.skipped.push(bare); return null; }
      return buf;
    };
    const NL = Buffer.from('\n');
    let finished = false;
    const finish = (aborted) => {
      if (finished) return;
      finished = true;
      seen.endedInCopy = inCopy;
      seen.aborted = aborted;
      resolve(seen);
    };
    // psql stopped (an SQL error): stop reading instead of waiting for a 'drain'
    // that will never come.
    if (out) {
      out.once('close', () => { stream.destroy(); finish(true); });
      out.once('error', () => { stream.destroy(); finish(true); });
    }
    stream.on('data', (chunk) => {
      seen.bytes += chunk.length;
      const data = carry.length ? Buffer.concat([carry, chunk]) : chunk;
      const parts = [];
      let start = 0;
      let nl;
      while ((nl = data.indexOf(10, start)) !== -1) {
        const r = handle(data.subarray(start, nl));
        if (r != null) parts.push(r, NL);
        start = nl + 1;
      }
      carry = Buffer.from(data.subarray(start));
      if (parts.length && out) {
        if (!out.write(Buffer.concat(parts))) { stream.pause(); out.once('drain', () => stream.resume()); }
      }
    });
    stream.on('error', reject);
    stream.on('end', () => {
      if (carry.length) {
        const r = handle(carry);
        if (r != null && out) out.write(r);
      }
      finish(false);
    });
  });
}

function walkSqlFile(file, out) {
  return walkSqlStream(createReadStream(file, { highWaterMark: 1 << 20 }), out);
}

function summarizeSeen(seen) {
  return {
    header: seen.header,
    complete: seen.complete && !seen.endedInCopy && !seen.aborted,
    endedInCopy: seen.endedInCopy,
    schemas: [...new Set(seen.schemas)],
    copyTargets: seen.copyTargets,
    copyRows: seen.copyRows,
    skippedStatements: seen.skipped,
    bytes: seen.bytes,
    lines: seen.lines,
  };
}

async function inspectSql(file) {
  // Version line, from the head only.
  const fd = openSync(file, 'r');
  const head = Buffer.alloc(Math.min(fstatSync(fd).size, 16384));
  readSync(fd, head, 0, head.length, 0);
  closeSync(fd);
  const m = /-- Dumped from database version (\S+)/.exec(head.toString('utf8'));
  const seen = await walkSqlFile(file, null);
  done({ ...summarizeSeen(seen), dumpedFromVersion: m ? m[1] : null });
}

/**
 * Stream the dump into ONE psql transaction: `psql -1 -f prelude -f - -f postlude`.
 * The postlude refuses to commit unless the stream's last statement - written HERE,
 * only after the source finished cleanly - set `digilog.stream_complete`. Without
 * that, a pg_restore that died half-way (truncated archive) would hand psql a short
 * script, and psql -1 would COMMIT whatever it had received.
 */
async function load() {
  const psqlExe = arg('--psql');
  const prelude = arg('--prelude');
  const postlude = arg('--postlude');
  const sqlFile = arg('--sql');
  const archive = arg('--archive');
  const pgRestore = arg('--pg-restore');
  const list = arg('--list');
  if (!psqlExe || !prelude || !postlude || (!sqlFile && !(archive && pgRestore && list))) {
    throw new Error('load: missing arguments');
  }

  // Connection settings come from PGHOST/PGPORT/PGUSER/PGDATABASE/PGPASSWORD set by
  // the caller. Query results (set_config, setval rows) go to NUL; errors and
  // notices stay on stderr. stdout is reserved for this helper's JSON result.
  const psql = spawn(psqlExe, [
    '-X', '-q', '-o', process.platform === 'win32' ? 'NUL' : '/dev/null',
    '-v', 'ON_ERROR_STOP=1', '--single-transaction',
    '-f', prelude, '-f', '-', '-f', postlude,
  ], { stdio: ['pipe', 'inherit', 'inherit'] });
  const psqlExit = new Promise((resolve) => psql.on('close', (code, signal) => resolve({ code, signal })));
  let psqlGone = false;
  psql.on('close', () => { psqlGone = true; });
  psql.stdin.on('error', (err) => progress(`psql stdin closed early (${err.code ?? err.message}) - psql stopped on an error`));

  const SENTINEL = "SELECT pg_catalog.set_config('digilog.stream_complete', 'yes', true);\n";
  let source = { ok: false };
  // WAPT-28 (2026-12-17): from here on psql refuses every backslash command (it ends
  // the session, ON_ERROR_STOP, and the transaction rolls back). The key is random
  // and never written to the stream again: nothing in the backup can unlock it.
  psql.stdin.write(`\\restrict ${randomBytes(24).toString('hex')}\n`);

  if (sqlFile) {
    progress(`streaming plain SQL ${sqlFile}`);
    const seen = await walkSqlFile(sqlFile, psql.stdin);
    const s = summarizeSeen(seen);
    source = { ok: s.header && s.complete, kind: 'plain', ...s };
    if (!source.ok) progress(`plain SQL stream is NOT complete (header=${s.header}, trailer=${s.complete}, endedInCopy=${s.endedInCopy}) - refusing to commit`);
  } else {
    progress(`streaming ${archive} through pg_restore`);
    const pr = spawn(pgRestore, ['--no-owner', '--no-privileges', '-L', list, '-f', '-', archive], { stdio: ['ignore', 'pipe', 'inherit'] });
    // psql stopped on an error: pg_restore would block on a full pipe forever.
    psql.on('close', () => { if (pr.exitCode === null) pr.kill(); });
    const prExit = new Promise((resolve) => pr.on('close', (c) => resolve(c)));
    // Through the same walker as a plain file, for the per-table row counts.
    const seen = await walkSqlStream(pr.stdout, psql.stdin);
    const code = await prExit;
    const s = summarizeSeen(seen);
    source = { ok: code === 0 && !seen.aborted, kind: 'custom', pgRestoreExit: code, ...s };
    if (!source.ok) progress(`pg_restore exited ${code}${seen.aborted ? ' (psql stopped first)' : ''} - refusing to commit`);
  }

  if (source.ok && !psqlGone) {
    psql.stdin.write(SENTINEL);
    psql.stdin.end();
  } else if (!psqlGone) {
    // Kill the session mid-transaction: the server rolls the whole thing back.
    psql.kill();
  }
  const exit = await psqlExit;
  const committed = source.ok && exit.code === 0;
  done({ committed, psqlExit: exit.code, psqlSignal: exit.signal, source });
  process.exitCode = committed ? 0 : 1;
}

// ─── App-code commands ──────────────────────────────────────────────────────

async function loadApp() {
  const src = arg('--api-src');
  const dist = arg('--api-dist');
  const envFile = arg('--env-file');
  const expectDb = arg('--expect-db');
  if (!src === !dist) throw new Error('give exactly one of --api-src / --api-dist');
  if (!expectDb) throw new Error('--expect-db is required');
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set by the caller');

  const urlDb = decodeURIComponent(new URL(process.env.DATABASE_URL).pathname.replace(/^\//, ''));
  if (urlDb !== expectDb) throw new Error(`DATABASE_URL names "${urlDb}", expected "${expectDb}" - refusing.`);

  const root = src ?? dist;
  const ext = src ? '.ts' : '.js';
  const apiDir = path.resolve(root, '..');
  // dotenv never overrides a variable that is already set, so DATABASE_URL (set by
  // the caller) wins; AUDIT_CHAIN_KEY / AUDIT_CHAIN_KEYED_FROM / LOG_DIR come from here.
  if (envFile) {
    const req = createRequire(path.join(apiDir, 'package.json'));
    req('dotenv').config({ path: envFile, quiet: true });
  }
  process.env.NODE_ENV = process.env.NODE_ENV || 'production';
  if (process.env.DATABASE_URL.split('/').pop().split('?')[0] !== expectDb) {
    throw new Error('DATABASE_URL changed while loading the env file - refusing.');
  }

  // The API's database time limits (lib/database-url.ts, 2026-12-02: statement 30 s,
  // lock 6 s, idle-in-transaction 60 s) are for the live server. A restore step is a
  // long maintenance job (the carry-over transaction walks the whole audit trail), so
  // it runs unbounded. Set AFTER the env file and BEFORE lib/prisma builds its client.
  process.env.DB_QUERY_TIMEOUTS = 'off';

  const mod = (rel) => import(pathToFileURL(path.join(root, rel + ext)).href);
  const { prisma } = await mod('lib/prisma');
  const rows = await prisma.$queryRawUnsafe('SELECT current_database() AS db');
  if (rows[0]?.db !== expectDb) {
    await prisma.$disconnect();
    throw new Error(`connected to "${rows[0]?.db}", expected "${expectDb}" - refusing.`);
  }
  return { prisma, mod };
}

/**
 * In the order given: `--keep-table T` (this run's own copy of the live trail) and
 * `--park-keep-table T` (copies of the live database's earlier parks). A park copy
 * first loses every row a recorded hard delete names - looked up in the restored
 * trail and in every earlier park (`--park-source S`) - with the app's own
 * dropRecordedDeletions (16223ce): a restore must not undo a recorded deletion.
 * This run's own copy is not filtered, as in the in-app restore.
 */
async function carryOver() {
  const entries = [];
  for (let i = 0; i < rest.length - 1; i++) {
    if (rest[i] === '--keep-table') entries.push({ table: rest[i + 1], park: false });
    if (rest[i] === '--park-keep-table') entries.push({ table: rest[i + 1], park: true });
  }
  const parkSources = args('--park-source');
  const { prisma, mod } = await loadApp();
  try {
    const repo = await mod('modules/backup/backup.repository');
    if (typeof repo.preserveUnbackedAuditRows !== 'function' || typeof repo.resyncSequencesAfterRestore !== 'function') {
      throw new Error('backup.repository no longer exports preserveUnbackedAuditRows / resyncSequencesAfterRestore');
    }
    if (entries.some((e) => e.park) && typeof repo.dropRecordedDeletions !== 'function') {
      throw new Error('backup.repository does not export dropRecordedDeletions; an earlier park cannot be carried over safely');
    }
    const perTable = {};
    const skippedDeleted = {};
    let total = 0;
    await prisma.$transaction(async (tx) => {
      for (const { table: t, park } of entries) {
        if (park) {
          const skipped = await repo.dropRecordedDeletions(tx, t, ['public.audit_trail', ...parkSources]);
          skippedDeleted[t] = skipped;
          progress(`${t}: ${skipped} row(s) skipped - a recorded hard delete names them`);
        }
        progress(`carrying over audit rows from ${t}`);
        const n = await repo.preserveUnbackedAuditRows(tx, t);
        perTable[t] = n;
        total += n;
      }
      // Same as restoreDump (D1, 2026-10-21): pg_restore set the chain-position
      // sequence back to its value at dump time; the carried rows sit above it.
      await repo.resyncSequencesAfterRestore(tx, ['audit_trail']);
    }, { timeout: 60 * 60_000, maxWait: 60_000 });
    done({ ok: true, total, perTable, skippedDeleted });
  } finally {
    await prisma.$disconnect();
  }
}

async function chainTip() {
  const { prisma } = await loadApp();
  try {
    const r = await prisma.$queryRawUnsafe(
      'SELECT chain_position::text AS p, checksum, id::text AS id FROM audit_trail WHERE chain_position IS NOT NULL ORDER BY chain_position DESC LIMIT 1');
    const c = await prisma.$queryRawUnsafe('SELECT count(*)::text AS n FROM audit_trail');
    done({ position: r[0] ? Number(r[0].p) : null, checksum: r[0]?.checksum ?? null, id: r[0]?.id ?? null, rows: Number(c[0].n) });
  } finally {
    await prisma.$disconnect();
  }
}

/**
 * The whole chain through the app's own verifier, in windows: lib/whole-chain-check.ts
 * (moved there 2026-12-17, unchanged, so the app's check of a large upload and this
 * tool share ONE walk; the app runs it while it is still up, DECISIONS #91).
 */
async function verifyChain() {
  const windowSize = Number(arg('--window') ?? 200000);
  const fromPosition = arg('--from-position') != null ? Number(arg('--from-position')) : 0;
  const { prisma, mod } = await loadApp();
  try {
    const { checkWholeChain } = await mod('lib/whole-chain-check');
    const r = await checkWholeChain({ fromPosition, windowSize, onProgress: progress });
    done({ ok: true, ...r });
  } finally {
    await prisma.$disconnect();
  }
}

/**
 * The restore is a signed act, as the in-app restore is (RESTORE_BACKUP is an
 * always-re-auth action, OD-01): a SUPER_ADMIN's username + password, checked with
 * the app's own verifyPassword against the PRE-restore database. Same records as
 * the re-auth gate (lib/reauth-check.ts): REAUTH_FAILED on a wrong password,
 * REAUTH_SUCCESS on a right one - its id becomes the BACKUP_RESTORED row's
 * signature_audit_id, and the carry-over brings the row into the restored trail.
 * The password comes from DIGILOG_RESTORE_SIGNER_PASSWORD (set by the caller for
 * this process only) and is removed from the environment as soon as it is read.
 */
async function verifySigner() {
  const username = arg('--username');
  const windowsAccount = arg('--windows-account') ?? '';
  const password = process.env.DIGILOG_RESTORE_SIGNER_PASSWORD ?? '';
  delete process.env.DIGILOG_RESTORE_SIGNER_PASSWORD;
  if (!username || !password) throw new Error('verify-signer needs --username and a password');
  const { prisma, mod } = await loadApp();
  try {
    let user;
    try {
      user = await prisma.user.findUnique({ where: { username } });
    } catch (err) {
      // The users table cannot be read: the check cannot run at all.
      done({ ok: false, unavailable: true, error: `users cannot be read: ${firstErrorLine(err)}` });
      process.exitCode = 1;
      return;
    }
    if (!user) { done({ ok: false, error: `No user "${username}".` }); process.exitCode = 1; return; }
    if (user.role !== 'SUPER_ADMIN') { done({ ok: false, error: `"${username}" is not a Super Admin.` }); process.exitCode = 1; return; }
    if (user.status !== 'ENABLED') { done({ ok: false, error: `"${username}" is ${user.status}.` }); process.exitCode = 1; return; }
    const { verifyPassword } = await mod('lib/password');
    const { auditLog } = await mod('lib/audit');
    const base = {
      userId: user.username, userRole: user.role, targetType: 'user', targetId: user.id,
      userAgent: 'restore-database.ps1',
    };
    if (!(await verifyPassword(password, user.passwordHash))) {
      // SUPER_ADMIN is exempt from lockout (auth.service applyFailedPasswordAttempt),
      // so the only consequence is the record, as in the re-auth gate.
      await auditLog({ ...base, action: 'REAUTH_FAILED',
        afterValue: { username: user.username, reauthAction: 'RESTORE_BACKUP', accountLocked: false, method: 'restore-database.ps1', windowsAccount },
        signatureMeaning: 'Electronic signature attempt FAILED for RESTORE_BACKUP' });
      done({ ok: false, wrongPassword: true, error: 'Incorrect password.' });
      process.exitCode = 1;
      return;
    }
    if (user.failedLoginAttempts > 0) {
      await prisma.user.update({ where: { id: user.id }, data: { failedLoginAttempts: 0 } });
    }
    const signatureAuditId = await auditLog({ ...base, action: 'REAUTH_SUCCESS',
      afterValue: { username: user.username, reauthAction: 'RESTORE_BACKUP', method: 'restore-database.ps1', windowsAccount },
      signatureMeaning: 'Electronic signature applied for RESTORE_BACKUP' });
    done({ ok: true, signatureAuditId, userId: user.username, userName: user.fullName, userRole: user.role });
  } finally {
    await prisma.$disconnect();
  }
}

/** Can a Super Admin sign against this database at all? (for -EmergencyUnsigned) */
async function signerProbe() {
  let app;
  try {
    app = await loadApp();
  } catch (err) {
    done({ ok: true, available: false, reason: firstErrorLine(err) });
    return;
  }
  try {
    const r = await app.prisma.user.count({ where: { role: 'SUPER_ADMIN', status: 'ENABLED' } });
    done({ ok: true, available: r > 0, reason: r > 0 ? `${r} enabled Super Admin(s)` : 'no enabled Super Admin' });
  } catch (err) {
    done({ ok: true, available: false, reason: `users cannot be read: ${firstErrorLine(err)}` });
  } finally {
    await app.prisma.$disconnect();
  }
}

/**
 * INJ-06 (security audit 2026-12-10): the database protections the audit trail and
 * records rely on, read by the app's own readSchemaGuards (pg_catalog first, so an
 * object in public cannot answer for a catalog). `--out FILE` saves the reading of
 * the LIVE database, before the load; `--before FILE` reads the restored one and
 * compares with the app's compareSchemaGuards: `refuse` = what the backup removes,
 * `remaining` = what is still missing (recorded on BACKUP_RESTORED). The script
 * decides; this prints both.
 */
async function schemaGuards() {
  const out = arg('--out');
  const beforeFile = arg('--before');
  if (!out === !beforeFile) throw new Error('give exactly one of --out / --before');
  const before = beforeFile ? JSON.parse(readFileSync(beforeFile, 'utf8')) : null;
  const { prisma, mod } = await loadApp();
  try {
    const { readSchemaGuards, compareSchemaGuards } = await mod('modules/backup/required-schema');
    const state = await readSchemaGuards();
    if (out) {
      writeFileSync(out, JSON.stringify(state), 'utf8');
      done({ ok: true, problems: state.problems });
      return;
    }
    // This restore re-creates nothing itself, so no protection is excused.
    const { refuse, remaining } = compareSchemaGuards(before, state, { userIndexesSkipped: false });
    done({ ok: true, refuse, remaining });
  } finally {
    await prisma.$disconnect();
  }
}

async function writeRestoredRow() {
  const payload = JSON.parse(readFileSync(arg('--payload'), 'utf8'));
  const { prisma, mod } = await loadApp();
  try {
    const { auditLog } = await mod('lib/audit');
    const id = await auditLog({
      userId: payload.userId,
      userName: payload.userName,
      userRole: payload.userRole ?? undefined,
      signatureAuditId: payload.signatureAuditId ?? undefined,
      userAgent: 'restore-database.ps1',
      action: 'BACKUP_RESTORED',
      targetType: 'system',
      targetId: 'database_restore',
      afterValue: payload.afterValue,
      reason: payload.reason,
      signatureMeaning: payload.signatureMeaning,
    });
    const r = await prisma.$queryRawUnsafe('SELECT chain_position::text AS p FROM audit_trail WHERE id = $1::uuid', id);
    done({ ok: true, id, chainPosition: r[0] ? Number(r[0].p) : null });
  } finally {
    await prisma.$disconnect();
  }
}

// ─── 2026-12-17: large restores from the app (DECISIONS #91) ─────────────────

/**
 * A pure app module (no database): --api-src / --api-dist, and the env file for
 * AUDIT_CHAIN_KEY. Used by sign-file / verify-file, which the nightly backup also
 * runs, so they must not need a database connection.
 */
async function loadPureModule(rel) {
  const src = arg('--api-src');
  const dist = arg('--api-dist');
  if (!src === !dist) throw new Error('give exactly one of --api-src / --api-dist');
  const root = src ?? dist;
  const envFile = arg('--env-file');
  if (envFile) {
    const req = createRequire(path.join(path.resolve(root, '..'), 'package.json'));
    req('dotenv').config({ path: envFile, quiet: true });
  }
  return import(pathToFileURL(path.join(root, rel + (src ? '.ts' : '.js'))).href);
}

/** Sign a backup file this server made (the app's lib/backup-file-signature: one trailer line, HMAC with AUDIT_CHAIN_KEY). */
async function signFile() {
  const file = arg('--file');
  if (!file) throw new Error('sign-file needs --file');
  const { signBackupFile } = await loadPureModule('lib/backup-file-signature');
  const key = process.env.AUDIT_CHAIN_KEY?.trim() || null;
  const sig = await signBackupFile(file, key);
  done({ ok: true, signed: !!sig, sha256: sig?.sha256 ?? null, signedAt: sig?.signedAt ?? null });
}

/** Check a backup file's FMS signature against this server's key (streams the whole file). */
async function verifyFile() {
  const file = arg('--file');
  if (!file) throw new Error('verify-file needs --file');
  const { checkBackupFileSignature } = await loadPureModule('lib/backup-file-signature');
  const check = await checkBackupFileSignature(file, process.env.AUDIT_CHAIN_KEY?.trim() || null);
  done({ ok: true, ...check });
}

/**
 * A restore the APP asked for (restore-database.ps1 -RequestDir): the request file
 * is trusted only as far as the database confirms it. Its signature row must be a
 * REAUTH_SUCCESS for RESTORE_BACKUP by the same user, recent; its request row a
 * BACKUP_RESTORE_REQUESTED by that user, naming this restore and linked to that
 * signature; the user ENABLED, of the same role, and that role still allowed to
 * restore (SUPER_ADMIN, or BACKUP_RESTORE in its permissions). The FILE checks
 * (size, checksum, signature for anyone but the Super Admin) are the script's.
 */
async function verifyRequest() {
  const req = JSON.parse(readFileSync(arg('--request'), 'utf8'));
  const maxAgeMs = Number(arg('--max-age-minutes') ?? 60) * 60_000;
  const { prisma } = await loadApp();
  const refuse = (error) => { done({ ok: false, error }); process.exitCode = 1; };
  try {
    const row = async (id) => (await prisma.$queryRawUnsafe(
      `SELECT action, user_id, "timestamp", after_value, signature_audit_id::text AS signature_audit_id
         FROM audit_trail WHERE id = $1::uuid`, id))[0];
    const sig = await row(req.signatureAuditId);
    if (!sig || sig.action !== 'REAUTH_SUCCESS' || sig.user_id !== req.username || sig.after_value?.reauthAction !== 'RESTORE_BACKUP') {
      return refuse('The request is not backed by a RESTORE_BACKUP signature of its user.');
    }
    if (Date.now() - new Date(sig.timestamp).getTime() > maxAgeMs) return refuse('The signature of the request is too old.');
    const rq = await row(req.requestAuditId);
    if (!rq || rq.action !== 'BACKUP_RESTORE_REQUESTED' || rq.user_id !== req.username
        || rq.after_value?.restoreId !== req.restoreId || rq.signature_audit_id !== req.signatureAuditId) {
      return refuse('The request has no matching BACKUP_RESTORE_REQUESTED record.');
    }
    const user = (await prisma.$queryRawUnsafe(
      'SELECT role, status, full_name FROM users WHERE username = $1', req.username))[0];
    if (!user || user.status !== 'ENABLED') return refuse(`The user ${req.username} is not an enabled account.`);
    if (user.role !== req.userRole) return refuse(`The role of ${req.username} changed since the request.`);
    if (user.role !== 'SUPER_ADMIN') {
      const r = (await prisma.$queryRawUnsafe('SELECT permissions FROM roles WHERE name = $1', user.role))[0];
      const perms = Array.isArray(r?.permissions) ? r.permissions : [];
      if (!perms.includes('BACKUP_RESTORE')) return refuse(`The role ${user.role} may no longer restore backups.`);
    }
    done({ ok: true, userId: req.username, userName: user.full_name, userRole: user.role, signatureAuditId: req.signatureAuditId });
  } finally {
    await prisma.$disconnect();
  }
}

/**
 * WAPT-14 (#88) and INJ-06 (#69) for the server tool, as the in-app .dump restore
 * does them (found missing 2026-12-17). `--source S` = the schema holding the LIVE
 * audit trail the load moved aside. In one transaction: the server's copy of every
 * record redacted, or edited by the Super Admin, after the backup was taken is put
 * back over the backup's (the app's liveAuditCopiesToKeepFromPark +
 * putBackLiveAuditCopies). Then counts the records of this server that the backup
 * brings back CHANGED (the app's findChangedAuditRecords, the kept ones excluded):
 * the script treats them like new chain anomalies (a refusal unless accepted).
 */
async function keepLiveCopies() {
  const source = arg('--source');
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(source ?? '')) throw new Error('keep-live-copies needs --source <schema>');
  const { prisma, mod } = await loadApp();
  try {
    const live = await mod('modules/backup/live-audit-copies');
    const check = await mod('modules/backup/dump-audit-check');
    const kept = await prisma.$transaction(async (tx) => {
      const k = await live.liveAuditCopiesToKeepFromPark(tx, source);
      const n = await live.putBackLiveAuditCopies(tx, source, k.map((x) => x.id));
      if (n !== k.length) throw new Error(`Kept the server copy of ${n} of ${k.length} audit records redacted or edited after the backup`);
      return k;
    }, { timeout: 60 * 60_000, maxWait: 60_000 });
    const changed = await check.findChangedAuditRecords(source, kept.map((k) => k.id));
    done({
      ok: true, kept: kept.length, keptIds: kept.slice(0, 100).map((k) => k.id),
      changedCount: changed.count, changedSamples: changed.samples,
    });
  } finally {
    await prisma.$disconnect();
  }
}

const commands = {
  'sign-file': signFile,
  'verify-file': verifyFile,
  'verify-request': verifyRequest,
  'keep-live-copies': keepLiveCopies,
  'inspect-sql': () => inspectSql(rest[0]),
  load,
  'carry-over': carryOver,
  'chain-tip': chainTip,
  'schema-guards': schemaGuards,
  'verify-chain': verifyChain,
  'write-restored-row': writeRestoredRow,
  'verify-signer': verifySigner,
  'signer-probe': signerProbe,
};

const fn = commands[command];
if (!fn) {
  progress(`unknown command "${command}"`);
  process.exit(2);
}
try {
  await fn();
} catch (err) {
  progress(`FAILED: ${err?.stack ?? err}`);
  done({ ok: false, error: firstErrorLine(err) });
  process.exitCode = 1;
}
