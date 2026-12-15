/**
 * SEC-16 (security audit 2026-12-10, DECISIONS #73): one upload carries ONE file and at most
 * UPLOAD_FORM_MAX_FIELDS (10) form fields. Before, only the file size and `files: 1` were set: a
 * signed-in request could carry up to 1,000 fields of up to 1 MB each (all held in memory).
 *
 * Every upload route the pages call is sent 11 fields (one more than the limit) and must answer
 * 413 UPLOAD_FORM_TOO_LARGE. A second file: the routes that read EVERY part (filter bulk upload,
 * replacement schedule) refuse it the same way; the `req.file()` routes stop at the first file and
 * never read the second (nothing of it is held; `files: 1` was already set). The pages send at most
 * four fields, so the most a page sends (4 fields + the file) still goes through.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { unlink } from 'node:fs/promises';
import path from 'node:path';
import { buildApp } from './test-helper.js';
import uploadRoutes from '../modules/uploads/routes.js';
import pmScheduleRoutes from '../modules/pm-schedules/routes.js';
import replacementScheduleRoutes from '../modules/replacement-schedule/routes.js';
import { UPLOADS_ROOT } from '../lib/uploads-dir.js';
import { UPLOAD_FORM_MAX_FIELDS } from '../lib/upload-limits.js';
import { runSuffix, createUser, login, deleteUsers, cleanupAll } from './support/owned-fixtures.js';

const SUF = runSuffix();
const SA = `sec16_sa_${SUF}`.toLowerCase();
const SA_PW = 'Sec16Sa@2026x';

let app: FastifyInstance;
let token = '';
const userIds: string[] = [];
const writtenPhotos: string[] = [];

// A real 1x1 PNG: the photo route checks the content against the declared type.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

type FilePart = { name: string; content: Buffer; type: string };

/** A multipart body: the fields first (as the pages send them), then the file part(s). */
function multipart(files: FilePart[], fields: Record<string, string>) {
  const boundary = `----sec16${SUF}`;
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  for (const f of files) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${f.name}"\r\nContent-Type: ${f.type}\r\n\r\n`));
    parts.push(f.content, Buffer.from('\r\n'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

const manyFields = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`f${i}`, 'x']));

const post = (url: string, body: ReturnType<typeof multipart>) => app.inject({
  method: 'POST', url,
  headers: { authorization: `Bearer ${token}`, 'x-reauth-password': SA_PW, 'content-type': body.contentType },
  payload: body.payload,
});

const png: FilePart = { name: 'p.png', content: PNG, type: 'image/png' };
const xlsx: FilePart = { name: 'u.xlsx', content: Buffer.from('not really a workbook'), type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
const json: FilePart = { name: 'b.json', content: Buffer.from('{}'), type: 'application/json' };
const pdf: FilePart = { name: 'r.pdf', content: Buffer.from('%PDF-1.4\n'), type: 'application/pdf' };

const ROUTES: Array<{ label: string; url: string; file: FilePart }> = [
  { label: 'profile photo', url: '/api/uploads/photo', file: png },
  { label: 'filter bulk upload (validate)', url: '/api/assets/instances/bulk-upload-filters/validate', file: xlsx },
  { label: 'filter bulk upload', url: '/api/assets/instances/bulk-upload-filters', file: xlsx },
  { label: 'PM schedule upload', url: '/api/pm-schedules/upload', file: xlsx },
  { label: 'replacement schedule upload', url: '/api/replacement-schedules', file: xlsx },
  { label: 'backup validate', url: '/api/backup/validate', file: json },
  { label: 'report copy', url: '/api/audit/report-copy', file: pdf },
];

beforeAll(async () => {
  app = await buildApp([
    { prefix: '/api/uploads', plugin: uploadRoutes },
    { prefix: '/api/pm-schedules', plugin: pmScheduleRoutes },
    { prefix: '/api/replacement-schedules', plugin: replacementScheduleRoutes },
  ]);
  userIds.push(await createUser(SA, 'SUPER_ADMIN', SA_PW));
  token = await login(app, SA, SA_PW);
});

afterAll(async () => {
  await cleanupAll([
    ['photos', () => Promise.all(writtenPhotos.map((f) => unlink(path.join(UPLOADS_ROOT, 'photos', f)).catch(() => undefined)))],
    ['users', () => deleteUsers(userIds)],
    ['app', () => app?.close()],
  ]);
});

describe('SEC-16: an upload carries one file and at most 10 form fields', () => {
  it.each(ROUTES)('$label: one field more than the limit answers 413 UPLOAD_FORM_TOO_LARGE', async ({ url, file }) => {
    const res = await post(url, multipart([file], manyFields(UPLOAD_FORM_MAX_FIELDS + 1)));
    expect(res.statusCode, res.body).toBe(413);
    expect(res.json()).toMatchObject({ error: 'UPLOAD_FORM_TOO_LARGE' });
  });

  const READ_EVERY_PART = ROUTES.filter((r) => r.label.startsWith('filter bulk upload') || r.label.startsWith('replacement'));

  it.each(READ_EVERY_PART)('$label: two files answer 413 UPLOAD_FORM_TOO_LARGE', async ({ url, file }) => {
    const res = await post(url, multipart([file, file], {}));
    expect(res.statusCode, res.body).toBe(413);
    expect(res.json()).toMatchObject({ error: 'UPLOAD_FORM_TOO_LARGE' });
  });

  it('the most a page sends (four fields + the file) still goes through', async () => {
    const res = await post('/api/uploads/photo', multipart([png], manyFields(4)));
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json();
    expect(body.success).toBe(true);
    writtenPhotos.push(body.filename);
  });
});
