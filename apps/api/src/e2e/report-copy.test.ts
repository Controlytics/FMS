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
 *  - a report review's PDF goes to "Report Reviews", for a party of the review only.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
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
