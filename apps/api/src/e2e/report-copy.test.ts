/**
 * e2e — the server copy of every downloaded report (operator 2026-12-08):
 * POST /api/audit/report-copy and POST /api/report-reviews/:id/copy write the
 * file the browser saved into REPORT_COPY_DIR\<report type>\ (D:\FMS-reports on
 * an install), one folder per report type, never overwritten.
 *
 * What is proved, against digilog_test_db and a scratch REPORT_COPY_DIR:
 *  - report-export-log answers the export's id (its REPORT_GENERATED row);
 *  - a copy lands in the folder of ITS report type, named by the server;
 *  - the ticket binds the copy: another user's export, another session's, a
 *    non-export audit row, an export older than 15 minutes, a file of the wrong
 *    format, a second upload of the same part — all refused, nothing written;
 *  - the PM Schedule's per-year workbooks are parts of one export;
 *  - a missing / unset folder is refused 503 (never created here: Setup creates
 *    and locks it);
 *  - a report review's PDF goes to "Report Reviews", for a party of the review only;
 *  - INJ-02 (security audit 2026-12-10): a refused upload is answered BEFORE its
 *    file is read (proved over real HTTP with a file that never finishes), and a
 *    copy that would leave the drive under 2 GB free is refused.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';

// The drive's free space is the one boundary replaced (INJ-02): `freeBytes` set =
// what statfs reports; `fail` = statfs throws; unset = the real statfs.
const disk = vi.hoisted(() => ({ freeBytes: undefined as number | undefined, fail: false }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...real,
    statfs: async (...args: Parameters<typeof real.statfs>) => {
      if (disk.fail) throw Object.assign(new Error('statfs failed'), { code: 'EIO' });
      if (disk.freeBytes !== undefined) {
        return { type: 0, bsize: 1, blocks: disk.freeBytes * 2, bfree: disk.freeBytes, bavail: disk.freeBytes, files: 0, ffree: 0 };
      }
      return real.statfs(...args);
    },
  };
});
import { buildApp } from './test-helper.js';
import { prisma } from '../lib/prisma.js';
import { auditLog } from '../lib/audit.js';
import reportReviewRoutes from '../modules/report-reviews/routes.js';
import { runSuffix, createRole, createUser, login, deleteUsers, deleteRoles, cleanupAll } from './support/owned-fixtures.js';

const SUF = runSuffix();
const PW = 'CopyReport@2026x';
const U = { A: `cv_rc_a_${SUF}`.toLowerCase(), B: `cv_rc_b_${SUF}`.toLowerCase(), NO: `cv_rc_no_${SUF}`.toLowerCase() };
const R_NO = `CVRC_N_${SUF}`;

const PDF = Buffer.from('%PDF-1.3\n% report copy test\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n', 'latin1');
const XLSX = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from('xlsx zip body for the test')]);

let app: FastifyInstance;
let root: string;
const prevDir = process.env.REPORT_COPY_DIR;
const tok: Record<string, string> = {};
const uid: Record<string, string> = {};
const exportIds: string[] = [];
const reviewIds: string[] = [];

function multipart(fields: Record<string, string>, file?: Buffer) {
  const boundary = `----rc${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  if (file) {
    parts.push(
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="report"\r\nContent-Type: application/octet-stream\r\n\r\n`),
      file,
      Buffer.from('\r\n'),
    );
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

const signExport = async (who: string, reportType: string, format: 'PDF' | 'Excel') => {
  const res = await app.inject({
    method: 'POST', url: '/api/audit/report-export-log',
    headers: { authorization: `Bearer ${tok[who]}` },
    payload: { reportType, format, recordCount: 3 },
  });
  expect(res.statusCode).toBe(200);
  const id = res.json().exportId as string;
  exportIds.push(id);
  return id;
};

const copy = (who: string, fields: Record<string, string>, file?: Buffer) => {
  const mp = multipart(fields, file);
  return app.inject({ method: 'POST', url: '/api/audit/report-copy', headers: { authorization: `Bearer ${tok[who]}`, ...mp.headers }, payload: mp.payload });
};

/** Every file under the copy root, as "<folder>/<name>". */
const filesOnDisk = () => (existsSync(root)
  ? readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory())
    .flatMap((d) => readdirSync(join(root, d.name)).map((f) => `${d.name}/${f}`))
  : []);

/** The REPORT_COPY_SAVED rows of one export or review, oldest first. */
const copyRows = (targetId: string) => prisma.auditTrail.findMany({
  where: { action: 'REPORT_COPY_SAVED', targetId }, orderBy: { chainPosition: 'asc' },
  select: { userId: true, targetType: true, targetId: true, afterValue: true },
});

/** The session id inside a token (the ticket must match it). */
const sessionOf = (token: string) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')).sessionId as string;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'fms-report-copy-'));
  process.env.REPORT_COPY_DIR = root;
  app = await buildApp([{ prefix: '/api/report-reviews', plugin: reportReviewRoutes }]);
  await createRole(R_NO, ['AUDIT_READ']);
  uid[U.A] = await createUser(U.A, 'SUPER_ADMIN', PW, 'Copy A');
  uid[U.B] = await createUser(U.B, 'SUPER_ADMIN', PW, 'Copy B');
  uid[U.NO] = await createUser(U.NO, R_NO, PW, 'Copy NO');
  for (const u of Object.values(U)) tok[u] = await login(app, u, PW);
});

afterAll(async () => {
  if (prevDir === undefined) delete process.env.REPORT_COPY_DIR; else process.env.REPORT_COPY_DIR = prevDir;
  await cleanupAll([
    ['reviews', () => prisma.reportReview.deleteMany({ where: { id: { in: reviewIds } } })],
    ['users', () => deleteUsers(Object.values(uid))],
    ['roles', () => deleteRoles([R_NO])],
    ['app', () => app.close()],
    ['folder', async () => rmSync(root, { recursive: true, force: true })],
  ]);
});

describe('POST /api/audit/report-export-log answers the export id', () => {
  it('exportId is the REPORT_GENERATED row it wrote', async () => {
    const id = await signExport(U.A, 'Deviations', 'PDF');
    const row = await prisma.auditTrail.findUnique({ where: { id } });
    expect(row?.action).toBe('REPORT_GENERATED');
    expect(row?.userId).toBe(U.A);
    expect(row?.targetType).toBe('Deviations');
  });
});

describe('POST /api/audit/report-copy', () => {
  it('writes the file, byte for byte, into the folder of its OWN report type', async () => {
    const dev = await signExport(U.A, 'Deviations', 'PDF');
    const life = await signExport(U.A, 'Cleaning Lifecycle', 'Excel');
    const r1 = await copy(U.A, { exportId: dev }, PDF);
    const r2 = await copy(U.A, { exportId: life }, XLSX);
    expect(r1.statusCode).toBe(200);
    expect(r2.statusCode).toBe(200);
    expect(r1.json().file).toMatch(/^Deviations\\.+_Deviations_.+\.pdf$/);
    expect(r2.json().file).toMatch(/^Cleaning Lifecycle\\.+\.xlsx$/);
    const devFiles = readdirSync(join(root, 'Deviations')).filter((f) => f.includes(dev.slice(0, 8)));
    const lifeFiles = readdirSync(join(root, 'Cleaning Lifecycle')).filter((f) => f.includes(life.slice(0, 8)));
    expect(devFiles).toHaveLength(1);
    expect(lifeFiles).toHaveLength(1);
    // A deviation report is never in the lifecycle folder, and the other way round.
    expect(readdirSync(join(root, 'Cleaning Lifecycle')).some((f) => f.endsWith('.pdf') && f.includes(dev.slice(0, 8)))).toBe(false);
    expect(readFileSync(join(root, 'Deviations', devFiles[0])).equals(PDF)).toBe(true);
    expect(readFileSync(join(root, 'Cleaning Lifecycle', lifeFiles[0])).equals(XLSX)).toBe(true);
    expect(devFiles[0]).toContain(`_${U.A}_`);
  });

  it('write-once: the same export (and part) cannot be uploaded twice; the first file stays', async () => {
    const id = await signExport(U.A, 'Filters', 'PDF');
    expect((await copy(U.A, { exportId: id }, PDF)).statusCode).toBe(200);
    const again = await copy(U.A, { exportId: id }, Buffer.concat([PDF, Buffer.from('changed')]));
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe('REPORT_COPY_EXISTS');
    const f = readdirSync(join(root, 'Filters')).filter((n) => n.includes(id.slice(0, 8)));
    expect(f).toHaveLength(1);
    expect(readFileSync(join(root, 'Filters', f[0])).equals(PDF)).toBe(true);
  });

  // AZ-06 (security audit 2026-12-10): the copy is what the browser sent, so its SHA-256 is recorded on an audit
  // row bound to the export; a later check can prove the file on the server is still those bytes.
  it('AZ-06: a saved copy is recorded with its SHA-256, bound to its export; a refused one records nothing', async () => {
    const id = await signExport(U.A, 'Deviations', 'PDF');
    const res = await copy(U.A, { exportId: id }, PDF);
    expect(res.statusCode).toBe(200);
    const rows = await copyRows(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: U.A, targetType: 'Deviations', targetId: id });
    expect(rows[0].afterValue).toEqual({
      file: res.json().file, sha256: createHash('sha256').update(PDF).digest('hex'), bytes: PDF.length, format: 'PDF', exportId: id, part: 1,
    });
    // The second upload of the same export (409) and another user's attempt (404) write no row.
    expect((await copy(U.A, { exportId: id }, PDF)).statusCode).toBe(409);
    expect((await copy(U.B, { exportId: id }, PDF)).statusCode).toBe(404);
    expect(await copyRows(id)).toHaveLength(1);
  });

  it('the PM Schedule\'s per-year workbooks are parts of one export (part 2, 3 …)', async () => {
    const id = await signExport(U.A, 'PM Schedule', 'Excel');
    expect((await copy(U.A, { exportId: id }, XLSX)).statusCode).toBe(200);
    expect((await copy(U.A, { exportId: id, part: '2' }, XLSX)).statusCode).toBe(200);
    expect((await copy(U.A, { exportId: id, part: '3' }, XLSX)).statusCode).toBe(200);
    const names = readdirSync(join(root, 'PM Schedule')).filter((n) => n.includes(id.slice(0, 8))).sort();
    expect(names).toHaveLength(3);
    expect(names.filter((n) => /_part2\.xlsx$/.test(n))).toHaveLength(1);
    expect(names.filter((n) => /_part3\.xlsx$/.test(n))).toHaveLength(1);
    for (const bad of ['0', '21', '1.5', 'x']) {
      const r = await copy(U.A, { exportId: id, part: bad }, XLSX);
      expect(r.statusCode).toBe(400);
    }
  });

  it('another user cannot attach a file to my export (404, nothing written)', async () => {
    const id = await signExport(U.A, 'Retirement List', 'PDF');
    const before = filesOnDisk().length;
    const r = await copy(U.B, { exportId: id }, PDF);
    expect(r.statusCode).toBe(404);
    expect(r.json().error).toBe('EXPORT_NOT_FOUND');
    expect(filesOnDisk().length).toBe(before);
  });

  it('a ticket from an earlier session is refused after signing in again', async () => {
    const id = await signExport(U.B, 'Replacement List', 'PDF');
    tok[U.B] = await login(app, U.B, PW); // a new session
    const r = await copy(U.B, { exportId: id }, PDF);
    expect(r.statusCode).toBe(404);
  });

  it('an audit row that is not an export is no ticket', async () => {
    const other = await prisma.auditTrail.findFirst({
      where: { action: { not: 'REPORT_GENERATED' } }, select: { id: true }, orderBy: { chainPosition: 'desc' },
    });
    expect(other).toBeTruthy();
    expect((await copy(U.A, { exportId: other!.id }, PDF)).statusCode).toBe(404);
    expect((await copy(U.A, { exportId: 'not-a-uuid' }, PDF)).statusCode).toBe(400);
    expect((await copy(U.A, {}, PDF)).statusCode).toBe(400);
  });

  it('an export signed more than 15 minutes ago is refused 410', async () => {
    const id = await auditLog({
      userId: U.A, userRole: 'SUPER_ADMIN', action: 'REPORT_GENERATED', targetType: 'Deviations',
      afterValue: { reportType: 'Deviations', format: 'PDF', recordCount: 1 },
      reason: 'report copy test: a back-dated export',
      sessionId: sessionOf(tok[U.A]),
      timestamp: new Date(Date.now() - 16 * 60 * 1000),
    });
    exportIds.push(id);
    const r = await copy(U.A, { exportId: id }, PDF);
    expect(r.statusCode).toBe(410);
    expect(r.json().error).toBe('EXPORT_TICKET_EXPIRED');
  });

  it('the file must be what the export signed: an Excel ticket refuses a PDF, and junk is refused', async () => {
    const id = await signExport(U.A, 'Filters', 'Excel');
    const wrong = await copy(U.A, { exportId: id }, PDF);
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error).toBe('REPORT_COPY_FORMAT');
    const junk = await copy(U.A, { exportId: id }, Buffer.from('<html>not a report</html>'));
    expect(junk.statusCode).toBe(400);
    // Still copyable with the right file afterwards.
    expect((await copy(U.A, { exportId: id }, XLSX)).statusCode).toBe(200);
  });

  it('a request with no file is 400', async () => {
    const id = await signExport(U.A, 'Filters', 'PDF');
    const r = await copy(U.A, { exportId: id });
    expect(r.statusCode).toBe(400);
  });

  it('unauthenticated: 401', async () => {
    const mp = multipart({ exportId: exportIds[0] }, PDF);
    const r = await app.inject({ method: 'POST', url: '/api/audit/report-copy', headers: mp.headers, payload: mp.payload });
    expect(r.statusCode).toBe(401);
  });

  it('a missing folder is refused 503 and NOT created (Setup creates and locks it)', async () => {
    const id = await signExport(U.A, 'Filters', 'PDF');
    const gone = join(root, 'not-there');
    process.env.REPORT_COPY_DIR = gone;
    try {
      const r = await copy(U.A, { exportId: id }, PDF);
      expect(r.statusCode).toBe(503);
      expect(r.json().error).toBe('REPORT_COPY_FOLDER_MISSING');
      // The server's folder path is logged, never sent to the browser.
      expect(r.json().message).not.toContain(root);
      expect(r.json().message).not.toContain('not-there');
      expect(r.json().message).not.toMatch(/[A-Za-z]:\\/);
      expect(existsSync(gone)).toBe(false);
      delete process.env.REPORT_COPY_DIR;
      const unset = await copy(U.A, { exportId: id }, PDF);
      expect(unset.statusCode).toBe(503);
      expect(unset.json().error).toBe('REPORT_COPY_NOT_CONFIGURED');
    } finally {
      process.env.REPORT_COPY_DIR = root;
    }
    // The export is still copyable once the folder is there.
    expect((await copy(U.A, { exportId: id }, PDF)).statusCode).toBe(200);
  });
});

/**
 * A real HTTP upload whose file NEVER finishes: the fields, the file part's
 * header and `sent` bytes go out, then nothing more. Resolves with the answer,
 * or 'no-answer' when the server is still waiting for the file after 5 s (what
 * it did before INJ-02: it read the whole file before looking at the ticket).
 */
async function stalledUpload(path: string, token: string, fields: Record<string, string>, sent: Buffer): Promise<{ status: number; body: any } | 'no-answer'> {
  const boundary = `----stall${Math.random().toString(36).slice(2)}`;
  let head = '';
  for (const [k, v] of Object.entries(fields)) head += `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`;
  head += `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="report"\r\nContent-Type: application/octet-stream\r\n\r\n`;
  const { port } = app.server.address() as AddressInfo;
  return new Promise((resolve) => {
    const req = http.request({
      host: '127.0.0.1', port, method: 'POST', path,
      headers: { authorization: `Bearer ${token}`, 'content-type': `multipart/form-data; boundary=${boundary}` },
    });
    const timer = setTimeout(() => { req.destroy(); resolve('no-answer'); }, 5000);
    req.on('error', () => { /* destroyed on purpose */ });
    req.on('response', (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        clearTimeout(timer);
        req.destroy();
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode ?? 0, body: text ? JSON.parse(text) : {} });
      });
    });
    req.write(head);
    req.write(sent); // ...and the file never ends
  });
}

describe('INJ-02: an upload is checked before its file is read', () => {
  beforeAll(async () => {
    await app.listen({ port: 0, host: '127.0.0.1' });
  });
  afterEach(() => { disk.freeBytes = undefined; disk.fail = false; });

  // 1 MB of a "file" that never finishes: before INJ-02 the server waited for all of it.
  const ONE_MB = Buffer.concat([PDF, Buffer.alloc(1024 * 1024, 0x20)]);

  it('a fake export id is refused 404 while the file is still arriving', async () => {
    const r = await stalledUpload('/api/audit/report-copy', tok[U.A], { exportId: '00000000-0000-4000-8000-000000000000' }, ONE_MB);
    expect(r).not.toBe('no-answer');
    expect(r).toMatchObject({ status: 404, body: { error: 'EXPORT_NOT_FOUND' } });
  }, 20_000);

  it('another user\'s real export is refused the same way', async () => {
    const id = await signExport(U.A, 'Deviations', 'PDF');
    const r = await stalledUpload('/api/audit/report-copy', tok[U.B], { exportId: id }, ONE_MB);
    expect(r).toMatchObject({ status: 404, body: { error: 'EXPORT_NOT_FOUND' } });
  }, 20_000);

  it('a part already kept is refused 409 before its second file is read', async () => {
    const id = await signExport(U.A, 'Deviations', 'PDF');
    expect((await copy(U.A, { exportId: id }, PDF)).statusCode).toBe(200);
    const r = await stalledUpload('/api/audit/report-copy', tok[U.A], { exportId: id }, ONE_MB);
    expect(r).toMatchObject({ status: 409, body: { error: 'REPORT_COPY_EXISTS' } });
  }, 20_000);

  it('a drive under 2 GB free: refused 503 before the file is read, nothing written, no path in the answer', async () => {
    const id = await signExport(U.A, 'Filters', 'PDF');
    const before = filesOnDisk().length;
    disk.freeBytes = 1024 * 1024 * 1024; // 1 GB
    const r = await stalledUpload('/api/audit/report-copy', tok[U.A], { exportId: id }, ONE_MB);
    expect(r).toMatchObject({ status: 503, body: { error: 'REPORT_COPY_DISK_LOW' } });
    expect((r as { body: { message: string } }).body.message).not.toContain(root);
    expect(filesOnDisk().length).toBe(before);
    // With room again, the same export is kept.
    disk.freeBytes = undefined;
    expect((await copy(U.A, { exportId: id }, PDF)).statusCode).toBe(200);
  }, 20_000);

  it('the free space left AFTER the copy counts: 2 GB + 10 bytes free refuses a larger file', async () => {
    const id = await signExport(U.A, 'Filters', 'PDF');
    disk.freeBytes = 2 * 1024 * 1024 * 1024 + 10;
    const r = await copy(U.A, { exportId: id }, PDF); // PDF is longer than 10 bytes
    expect(r.statusCode).toBe(503);
    expect(r.json().error).toBe('REPORT_COPY_DISK_LOW');
    disk.freeBytes = 2 * 1024 * 1024 * 1024 + PDF.length;
    expect((await copy(U.A, { exportId: id }, PDF)).statusCode).toBe(200);
  });

  it('free space that cannot be measured does not stop the copy', async () => {
    const id = await signExport(U.A, 'Filters', 'PDF');
    disk.fail = true;
    expect((await copy(U.A, { exportId: id }, PDF)).statusCode).toBe(200);
  });

  it('a report review copy is checked first too: a nearly full drive refuses before the file is read', async () => {
    const res = await app.inject({
      method: 'POST', url: '/api/report-reviews',
      headers: { authorization: `Bearer ${tok[U.A]}`, 'x-reauth-password': PW },
      payload: { reason: 'report copy test', reportType: 'deviations', title: `INJ02 ${SUF}`, dataSnapshot: { sections: [] }, assigneeRole: 'QA' },
    });
    expect(res.statusCode).toBe(200);
    reviewIds.push(res.json().id);
    disk.freeBytes = 0;
    const r = await stalledUpload(`/api/report-reviews/${res.json().id}/copy`, tok[U.A], {}, ONE_MB);
    expect(r).toMatchObject({ status: 503, body: { error: 'REPORT_COPY_DISK_LOW' } });
    // An unknown review is refused before its file too.
    disk.freeBytes = undefined;
    const unknown = await stalledUpload('/api/report-reviews/00000000-0000-4000-8000-000000000000/copy', tok[U.A], {}, ONE_MB);
    expect(unknown).toMatchObject({ status: 404 });
  }, 30_000);
});

describe('POST /api/report-reviews/:id/copy', () => {
  let reviewId: string;
  beforeAll(async () => {
    const res = await app.inject({
      method: 'POST', url: '/api/report-reviews',
      headers: { authorization: `Bearer ${tok[U.A]}`, 'x-reauth-password': PW },
      payload: { reason: 'report copy test', reportType: 'deviations', title: `Deviations: Dec/2026 ${SUF}`, dataSnapshot: { sections: [] }, assigneeRole: 'QA' },
    });
    expect(res.statusCode).toBe(200);
    reviewId = res.json().id;
    reviewIds.push(reviewId);
  });

  const reviewCopy = (who: string, id: string, file?: Buffer) => {
    const mp = multipart({}, file);
    return app.inject({ method: 'POST', url: `/api/report-reviews/${id}/copy`, headers: { authorization: `Bearer ${tok[who]}`, ...mp.headers }, payload: mp.payload });
  };

  it('a party of the review: the PDF lands in "Report Reviews", named after the review', async () => {
    const r = await reviewCopy(U.A, reviewId, PDF);
    expect(r.statusCode).toBe(200);
    expect(r.json().file).toMatch(/^Report Reviews\\.+_Deviations-Dec-2026-.+\.pdf$/);
    const names = readdirSync(join(root, 'Report Reviews'));
    expect(names.some((n) => n.includes(`_${U.A}_`) && n.endsWith('.pdf'))).toBe(true);
    // A second download of the same review is a second copy (each download is kept).
    expect((await reviewCopy(U.A, reviewId, PDF)).statusCode).toBe(200);
    expect(readdirSync(join(root, 'Report Reviews')).filter((n) => n.includes(`_${U.A}_`)).length).toBe(2);
  });

  it('AZ-06: every review copy is recorded: who, which review at which status, the file and its SHA-256', async () => {
    const before = (await copyRows(reviewId)).length;
    const second = Buffer.concat([PDF, Buffer.from('% second download\n')]);
    const r1 = await reviewCopy(U.A, reviewId, PDF);
    const r2 = await reviewCopy(U.A, reviewId, second);
    expect([r1.statusCode, r2.statusCode]).toEqual([200, 200]);
    const rows = (await copyRows(reviewId)).slice(before);
    expect(rows.map((r) => [r.userId, r.targetType, (r.afterValue as any).file, (r.afterValue as any).sha256])).toEqual([
      [U.A, 'Report Reviews', r1.json().file, createHash('sha256').update(PDF).digest('hex')],
      [U.A, 'Report Reviews', r2.json().file, createHash('sha256').update(second).digest('hex')],
    ]);
    expect(rows[0].afterValue).toMatchObject({ reviewId, reviewStatus: 'PENDING_REVIEW', format: 'PDF', bytes: PDF.length });
    // A refused copy (not a PDF) records nothing.
    expect((await reviewCopy(U.A, reviewId, XLSX)).statusCode).toBe(400);
    expect((await copyRows(reviewId)).length).toBe(before + 2);
  });

  it('only a PDF is accepted', async () => {
    const r = await reviewCopy(U.A, reviewId, XLSX);
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe('REPORT_COPY_FORMAT');
  });

  it('no review permission: 403; unknown review: 404; nothing written', async () => {
    const before = filesOnDisk().length;
    expect((await reviewCopy(U.NO, reviewId, PDF)).statusCode).toBe(403);
    expect((await reviewCopy(U.A, '00000000-0000-4000-8000-000000000000', PDF)).statusCode).toBe(404);
    expect(filesOnDisk().length).toBe(before);
  });
});
