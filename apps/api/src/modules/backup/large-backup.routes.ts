/**
 * Routes of the large-backup restore (operator 2026-12-17, DECISIONS #91), under /api/backup. Registered by
 * backup/routes.ts as an encapsulated plugin: the raw-bytes body parser and the 16 MB body limit apply to the upload
 * piece route only, never to the rest of the API (the global body limit stays 10 MB).
 *
 * Who: BACKUP_RESTORE (Super Admin and Admin), as the existing restore. The upload and its check take no password
 * (like today's validate step, OQ TS-01 12.6); the restore itself is the always-on RESTORE_BACKUP signature (OD-01).
 */
import type { FastifyInstance } from 'fastify';
import { enforceReauthAlways } from '../../lib/reauth-check.js';
import { errorResponses } from '../../lib/error-schemas.js';
import { buildContext } from '../../lib/build-context.js';
import { requireRemark } from '../../lib/remarks.js';
import {
  LARGE_BACKUP_CHUNK_BYTES, cancelLargeUpload, checkedUploadFor, completeLargeUpload, getLargeUpload, startLargeUpload,
  uploadView, writeLargeUploadChunk,
} from './large-backup.js';
import { assertLargeRestoreAllowed, readRestoreStatus, requestLargeRestore } from './large-restore.js';

const idParams = {
  type: 'object', required: ['id'],
  properties: { id: { type: 'string', pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' } },
} as const;

export default async function largeBackupRoutes(app: FastifyInstance) {
  // Raw bytes for the piece route only (this plugin is encapsulated).
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: LARGE_BACKUP_CHUNK_BYTES + 1024 },
    (_req, body, done) => done(null, body));

  const RESTORE = { preHandler: [app.requirePermission('BACKUP_RESTORE')] };

  app.post('/large-uploads', {
    ...RESTORE,
    schema: {
      tags: ['Backup'],
      summary: 'Start uploading a backup over 100 MB (in pieces)',
      body: {
        type: 'object', required: ['fileName', 'size'], additionalProperties: false,
        properties: { fileName: { type: 'string', maxLength: 260 }, size: { type: 'integer', minimum: 1 } },
      },
      response: { ...errorResponses },
    },
  }, async (req, reply) => {
    const { fileName, size } = req.body as { fileName: string; size: number };
    const m = await startLargeUpload({ fileName, size }, buildContext(req));
    return reply.code(201).send(uploadView(m));
  });

  app.put('/large-uploads/:id/chunks/:index', {
    ...RESTORE,
    bodyLimit: LARGE_BACKUP_CHUNK_BYTES + 1024,
    schema: {
      tags: ['Backup'],
      summary: 'Send one 16 MB piece of a large backup (application/octet-stream, header x-chunk-sha256)',
      params: {
        type: 'object', required: ['id', 'index'],
        properties: { ...idParams.properties, index: { type: 'integer', minimum: 0 } },
      },
      response: { ...errorResponses },
    },
  }, async (req, reply) => {
    const { id, index } = req.params as { id: string; index: number };
    const body = req.body;
    if (!Buffer.isBuffer(body)) {
      return reply.code(415).send({ error: 'UNSUPPORTED_MEDIA_TYPE', message: 'Send the piece as application/octet-stream.' });
    }
    const sha = req.headers['x-chunk-sha256'];
    const m = await writeLargeUploadChunk(id, index, body, typeof sha === 'string' ? sha : undefined, buildContext(req));
    return { receivedCount: m.received.length, chunkCount: m.chunkCount };
  });

  app.get('/large-uploads/:id', {
    ...RESTORE,
    schema: { tags: ['Backup'], summary: 'A large upload: pieces received and, once complete, its check', params: idParams },
  }, async (req) => uploadView(await getLargeUpload((req.params as { id: string }).id, buildContext(req))));

  app.post('/large-uploads/:id/complete', {
    ...RESTORE,
    schema: { tags: ['Backup'], summary: 'Every piece is sent: check the file (in the background; poll the upload)', params: idParams },
  }, async (req) => uploadView(await completeLargeUpload((req.params as { id: string }).id, buildContext(req))));

  app.delete('/large-uploads/:id', {
    ...RESTORE,
    schema: { tags: ['Backup'], summary: 'Cancel a large upload and delete the file', params: idParams },
  }, async (req, reply) => {
    await cancelLargeUpload((req.params as { id: string }).id, buildContext(req));
    return reply.code(204).send();
  });

  app.post('/large-uploads/:id/restore', {
    ...RESTORE,
    schema: {
      tags: ['Backup'],
      summary: 'Restore a checked large backup (always signed; the application stops until the restore ends)',
      params: idParams,
      body: {
        type: 'object', required: ['reason'], additionalProperties: true,
        properties: { reason: { type: 'string' }, force: { type: 'boolean' } },
      },
      response: { ...errorResponses },
    },
  }, async (req, reply) => {
    const ctx = buildContext(req);
    const body = req.body as { reason?: string; force?: boolean };
    const reason = requireRemark(body.reason, { kind: 'changeReason' });
    const force = body.force === true;
    const upload = await checkedUploadFor((req.params as { id: string }).id, ctx);
    // D03-09: every refusal above and here runs before the password.
    await assertLargeRestoreAllowed(upload, ctx, { force });
    const { ok } = await enforceReauthAlways('RESTORE_BACKUP', req, reply);
    if (!ok) return;
    const { restoreId } = await requestLargeRestore(upload, ctx, { reason, force });
    return reply.code(202).send({
      restoreId,
      message: 'The restore starts in a few seconds. The application stops until it ends, then starts again by itself.',
    });
  });

  app.get('/large-restores/:id', {
    ...RESTORE,
    schema: { tags: ['Backup'], summary: 'Progress and result of a large restore', params: idParams },
  }, async (req, reply) => {
    const s = await readRestoreStatus((req.params as { id: string }).id);
    if (!s) return reply.code(404).send({ error: 'NOT_FOUND', message: 'No such restore.' });
    return s;
  });

  // Public on purpose (plugins/auth.ts PUBLIC_GET_PATHS): the restore ends every session, so the page that started it
  // asks with no session. Only the state, keyed by the restore's random id; no names, no file, no message.
  app.get('/restore-outcome/:id', {
    schema: { tags: ['Backup'], summary: 'State of a large restore (no sign-in; by its id)', params: idParams },
  }, async (req, reply) => {
    const s = await readRestoreStatus((req.params as { id: string }).id);
    if (!s) return reply.code(404).send({ error: 'NOT_FOUND', message: 'No such restore.' });
    return { state: s.state, finishedAt: s.finishedAt ?? null };
  });
}
