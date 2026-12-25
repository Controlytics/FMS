import type { FastifyInstance } from 'fastify';
import { buildContext } from '../../lib/build-context.js';
import { errorResponses } from '../../lib/error-schemas.js';
import { enforceReauth } from '../../lib/reauth-check.js';
import { refuseWithoutDecisionRemarks } from '../../lib/decision-remarks.js';
import { requireRemark, remarkSchemaProp } from '../../lib/remarks.js';
import { AppError } from '../../lib/errors.js';
import { MAX_UPLOAD_FILE_SIZE, uploadFormLimitError } from '../../lib/upload-limits.js';
import { buildReplacementScheduleTemplate } from './template.service.js';
import { processUpload, addEntry, assertCanAddEntry, newEntryOptions, type AddEntryInput, listSchedules, listDueEntries, listTaskEntries, executeReplacement, assertCanExecuteReplacement, blockedFilterIdsForCleaning } from './service.js';
import * as wf from './workflow.js';
import { exportEntriesXlsx } from './export.js';
import { assertAhusNotRunning } from '../ahu-state/ahu-running-gate.js';

// Registered at prefix /api/replacement-schedules (see app.ts).
// Upload is gated by REPLACEMENT_SCHEDULE_UPLOAD — the permission SUPER_ADMIN
// grants to whichever role may upload. Reads gated by REPLACEMENT_SCHEDULE_VIEW.
// NOTE: reauth on upload is intentionally deferred to the polish phase (the
// create is permission-gated + audited for now).
/** The `reason` / `remarks` body fields (2026-12-01): max length only; the minimum is the trimmed check. */
// qty is an Int column: a larger value used to reach Prisma and answer a bare 500.
const QTY_PROP = { type: 'integer', minimum: 1, maximum: 2147483647 } as const;
const REASON_PROP = remarkSchemaProp('Why (required, at least 3 characters once trimmed). Recorded as the audit row\'s reason.');

export default async function replacementScheduleRoutes(app: FastifyInstance) {
  // Helper: read a single multipart file buffer + the optional `reason` field
  // (any order: the parts are read to the end).
  async function readUpload(req: any): Promise<{ buffer: Buffer | null; fileName?: string; reason?: string }> {
    let buffer: Buffer | null = null;
    let fileName: string | undefined;
    let reason: string | undefined;
    const parts = req.parts();
    try {
      for await (const part of parts) {
        if (part.type === 'file' && part.fieldname === 'file') {
          fileName = part.filename;
          const chunks: Buffer[] = [];
          for await (const chunk of part.file) chunks.push(chunk);
          buffer = Buffer.concat(chunks);
        } else if (part.type === 'field' && part.fieldname === 'reason') {
          reason = typeof part.value === 'string' ? part.value : String(part.value ?? '');
        }
      }
    } catch (err: any) {
      // A file over the multipart limit makes @fastify/multipart THROW on the
      // next read (throwFileSizeLimit defaults to true). Answer it like every
      // other upload route — it used to reach the global handler as 413
      // INVALID_REQUEST "request file too large", shown verbatim in the dialog.
      if (err?.code === 'FST_REQ_FILE_TOO_LARGE') {
        throw new AppError(413, 'FILE_TOO_LARGE', `Upload exceeds the maximum file size (${MAX_UPLOAD_FILE_SIZE / 1024 / 1024} MB).`);
      }
      throw uploadFormLimitError(err) ?? err;
    }
    return { buffer, fileName, reason };
  }

  // Download the upload template (.xlsx) with a live AHU-name dropdown.
  app.get('/template.xlsx', {
    preHandler: [app.requireAnyPermission('REPLACEMENT_SCHEDULE_VIEW', 'REPLACEMENT_SCHEDULE_UPLOAD')],
    schema: {
      tags: ['Replacement Schedule'],
      summary: 'Download the replacement-schedule upload template',
      description: 'Columns: S.No, AHU Name (live dropdown), Filter Micron, Filter Size, Qty, Schedule Date, Tolerance Days.',
    },
  }, async (_req, reply) => {
    const buf = await buildReplacementScheduleTemplate();
    return reply
      .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Disposition', 'attachment; filename="replacement-schedule-template.xlsx"')
      .send(buf);
  });

  const uploadResultSchema = {
    type: 'object' as const,
    properties: {
      success: { type: 'boolean' },
      created: { type: 'integer' },
      failed: { type: 'integer' },
      // Rows already on the schedule (same AHU, micron and date), left out (2026-12-03).
      skipped: { type: 'integer' },
      scheduleId: { type: 'string' },
      results: { type: 'array', items: { type: 'object', additionalProperties: true } },
      rows: { type: 'array', items: { type: 'object', additionalProperties: true } },
    },
  };

  // Dry-run: parse + validate, return per-row errors + parsed rows (no DB write).
  app.post('/validate', {
    preHandler: [app.requirePermission('REPLACEMENT_SCHEDULE_UPLOAD')],
    schema: { tags: ['Replacement Schedule'], summary: 'Validate an upload (dry-run)', consumes: ['multipart/form-data'], response: { 200: uploadResultSchema, ...errorResponses } },
  }, async (req, reply) => {
    const { buffer, fileName } = await readUpload(req);
    if (!buffer || buffer.length === 0) return reply.code(400).send({ error: 'VALIDATION', message: 'A file is required' });
    const result = await processUpload(buffer, fileName, buildContext(req), { validateOnly: true });
    return { success: true, ...result };
  });

  // Create a schedule from the uploaded file (all-or-nothing — rejects if any row invalid).
  app.post('/', {
    preHandler: [app.requirePermission('REPLACEMENT_SCHEDULE_UPLOAD')],
    schema: {
      tags: ['Replacement Schedule'], summary: 'Upload a replacement schedule', consumes: ['multipart/form-data'],
      description: 'A `reason` text field is required with the file (at least 3 characters once trimmed, at most 2000): '
        + '400 REMARKS_REQUIRED before the re-auth gate. It is recorded as the REPLACEMENT_SCHEDULE_UPLOADED audit row\'s reason.',
      response: { 200: uploadResultSchema, ...errorResponses },
    },
  }, async (req, reply) => {
    // D03-09 / F-42: read the upload ONCE and run every check before the
    // signature — a missing file, the upload role, an unparseable sheet or a bad
    // row cost no password and write no REAUTH_* row. The checks are the dry-run
    // (validateOnly) pass of the same processUpload the write uses.
    const { buffer, fileName, reason } = await readUpload(req);
    if (!buffer || buffer.length === 0) return reply.code(400).send({ error: 'VALIDATION', message: 'A file is required' });
    const check = await processUpload(buffer, fileName, buildContext(req), { validateOnly: true });
    if (check.failed > 0) {
      // Same answer the write path gives for a refused file (all-or-nothing):
      // only the rows in error (the dry run also lists the good ones).
      return { success: false, results: check.results.filter((r: { status: string }) => r.status === 'error'), created: 0, failed: check.failed };
    }
    // Every row is already scheduled (2026-12-03): nothing would be written, so no
    // reason and no password are asked for it.
    if (!check.results.some((r: { status: string }) => r.status === 'success')) {
      return { success: true, results: check.results, created: 0, failed: 0, skipped: check.skipped ?? 0 };
    }
    // The upload's reason (2026-12-01, D2): after the file's own checks, before the signature.
    requireRemark(reason, { label: 'A reason' });
    const { ok: reauthOk } = await enforceReauth('UPLOAD_REPLACEMENT_SCHEDULE', req, reply);
    if (!reauthOk) return;
    const result = await processUpload(buffer, fileName, buildContext(req), { validateOnly: false, reason });
    return { success: result.failed === 0, ...result };
  });

  // New Schedule (2026-12-25): add ONE row without a file. Same permission, upload
  // role, signature and approval workflow as the upload.
  app.get('/new-entry-options', {
    preHandler: [app.requirePermission('REPLACEMENT_SCHEDULE_UPLOAD')],
    schema: {
      tags: ['Replacement Schedule'], summary: 'AHUs and microns a new schedule row can be for',
      response: { 200: { type: 'object', properties: { data: { type: 'array', items: { type: 'object', additionalProperties: true } } } }, ...errorResponses },
    },
  }, async () => ({ data: await newEntryOptions() }));

  app.post('/entries', {
    preHandler: [app.requirePermission('REPLACEMENT_SCHEDULE_UPLOAD')],
    schema: {
      tags: ['Replacement Schedule'], summary: 'Add one row to the replacement schedule',
      description: 'One row = AHU + Filter Micron + Schedule Date, checked and approved exactly like an uploaded row. Qty and dimensions are read '
        + 'from the AHU\'s approved filters of that micron. 409 `REPLACEMENT_ROW_EXISTS` when that AHU, micron and date are already scheduled. '
        + '`reason` is required (400 REMARKS_REQUIRED before the re-auth gate) and recorded as the audit row\'s reason.',
      body: {
        type: 'object', required: ['ahuId', 'filterMicron', 'scheduleDate'],
        properties: {
          ahuId: { type: 'string', format: 'uuid' },
          filterMicron: { type: 'string', minLength: 1, maxLength: 100 },
          scheduleDate: { type: 'string', format: 'date' },
          toleranceDays: { type: 'integer', minimum: 0, maximum: 365 },
          reason: REASON_PROP,
        },
      },
      response: { 201: { type: 'object', additionalProperties: true }, ...errorResponses },
    },
  }, async (req, reply) => {
    const ctx = buildContext(req);
    const body = req.body as AddEntryInput;
    await assertCanAddEntry(ctx, body); // every refusal before the signature
    const { ok } = await enforceReauth('UPLOAD_REPLACEMENT_SCHEDULE', req, reply);
    if (!ok) return;
    return reply.code(201).send(await addEntry(ctx, body));
  });

  // List uploaded schedules + entries (with computed status).
  app.get('/', {
    preHandler: [app.requirePermission('REPLACEMENT_SCHEDULE_VIEW')],
    schema: { tags: ['Replacement Schedule'], summary: 'List replacement schedules', response: { 200: { type: 'object', properties: { data: { type: 'array', items: { type: 'object', additionalProperties: true } } } }, ...errorResponses } },
  }, async () => {
    const data = await listSchedules();
    return { data };
  });

  // Export the schedule as .xlsx (full upload/review/approve trail).
  app.get('/export.xlsx', {
    preHandler: [app.requirePermission('REPLACEMENT_SCHEDULE_VIEW')],
    schema: { tags: ['Replacement Schedule'], summary: 'Export replacement schedule as Excel' },
  }, async (req, reply) => {
    // Same row as the client-side Replacement Schedule exports (2026-09-24);
    // the password rides in the x-reauth-password header on this GET.
    const { ok: reauthOk } = await enforceReauth('EXPORT_REPLACEMENT_SCHEDULE', req, reply);
    if (!reauthOk) return;
    const buf = await exportEntriesXlsx();
    return reply
      .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Disposition', 'attachment; filename="replacement-schedule.xlsx"')
      .send(buf);
  });

  // ─── 3-step workflow (reuses the PM workflow config) ───
  app.post('/entries/review', {
    preHandler: [app.requirePermission('REPLACEMENT_SCHEDULE_REVIEW')],
    schema: { tags: ['Replacement Schedule'], summary: 'Review entries (approve→approval or reject)', body: { type: 'object', required: ['entryIds', 'action'], properties: { entryIds: { type: 'array', items: { type: 'string', format: 'uuid' }, minItems: 1 }, action: { type: 'string', enum: ['approve', 'reject'] }, remarks: remarkSchemaProp() } }, response: { 200: { type: 'object', additionalProperties: true }, ...errorResponses } },
  }, async (req, reply) => {
    // Remarks first, on every decision (D03-13): no signature for a refused one.
    if (refuseWithoutDecisionRemarks((req.body as { remarks?: unknown }).remarks, reply)) return;
    const { ok } = await enforceReauth('REVIEW_REPLACEMENT_SCHEDULE', req, reply); if (!ok) return;
    const { entryIds, action, remarks } = req.body as { entryIds: string[]; action: 'approve' | 'reject'; remarks?: string };
    return wf.reviewEntries(buildContext(req), entryIds, action, remarks);
  });

  app.post('/entries/approve', {
    preHandler: [app.requirePermission('REPLACEMENT_SCHEDULE_APPROVE')],
    schema: { tags: ['Replacement Schedule'], summary: 'Approve entries', body: { type: 'object', required: ['entryIds'], properties: { entryIds: { type: 'array', items: { type: 'string', format: 'uuid' }, minItems: 1 }, comment: remarkSchemaProp() } }, response: { 200: { type: 'object', additionalProperties: true }, ...errorResponses } },
  }, async (req, reply) => {
    if (refuseWithoutDecisionRemarks((req.body as { comment?: unknown }).comment, reply)) return;
    const { ok } = await enforceReauth('APPROVE_REPLACEMENT_SCHEDULE', req, reply); if (!ok) return;
    const { entryIds, comment } = req.body as { entryIds: string[]; comment?: string };
    return wf.approveEntries(buildContext(req), entryIds, comment);
  });

  app.post('/entries/reject', {
    preHandler: [app.requirePermission('REPLACEMENT_SCHEDULE_APPROVE')],
    // No minLength (2026-12-01): AJV counts spaces; the trimmed check below is the one rule.
    schema: { tags: ['Replacement Schedule'], summary: 'Reject entries at approval', body: { type: 'object', required: ['entryIds', 'remarks'], properties: { entryIds: { type: 'array', items: { type: 'string', format: 'uuid' }, minItems: 1 }, remarks: remarkSchemaProp() } }, response: { 200: { type: 'object', additionalProperties: true }, ...errorResponses } },
  }, async (req, reply) => {
    if (refuseWithoutDecisionRemarks((req.body as { remarks?: unknown }).remarks, reply)) return;
    const { ok } = await enforceReauth('REJECT_REPLACEMENT_SCHEDULE', req, reply); if (!ok) return;
    const { entryIds, remarks } = req.body as { entryIds: string[]; remarks: string };
    return wf.rejectEntries(buildContext(req), entryIds, remarks);
  });

  app.post('/entries/:id/resubmit', {
    preHandler: [app.requirePermission('REPLACEMENT_SCHEDULE_UPLOAD')],
    schema: { tags: ['Replacement Schedule'], summary: 'Re-submit a rejected entry', description: 'Only the configured upload role (403 FORBIDDEN_ROLE; a Super Admin passes). `reason` is required (400 REMARKS_REQUIRED). Both are refused before the re-auth gate; the reason is recorded as the audit row\'s reason.', params: { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } }, body: { type: 'object', required: ['scheduleDate'], properties: { scheduleDate: { type: 'string' }, toleranceDays: { type: 'integer', minimum: 0, maximum: 365 }, qty: QTY_PROP, reason: REASON_PROP } }, response: { 200: { type: 'object', additionalProperties: true }, ...errorResponses } },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = req.body as wf.ReplacementEntryChange;
    // D03-09 (2026-12-01): the refusals (entry, status, date, reason) run before
    // the signature; this route used to sign first.
    await wf.assertCanResubmit(buildContext(req), id, body);
    // Its own Action Re-auth row since 2026-12-03 (D5); it was the review row.
    const { ok } = await enforceReauth('RESUBMIT_REPLACEMENT_ENTRY', req, reply); if (!ok) return;
    return wf.resubmitEntry(buildContext(req), id, body);
  });

  // 2026-12-07 (DECISIONS #58): edit an APPROVED row under the approved-record-edit setting.
  app.put('/entries/:id/edit', {
    preHandler: [app.requirePermission('REPLACEMENT_SCHEDULE_UPLOAD')],
    schema: { tags: ['Replacement Schedule'], summary: 'Edit an approved entry (approved-record-edit setting: refused, back to review + approval, or directly)', description: 'Only the configured upload role. 409 APPROVED_RECORD_NOT_EDITABLE when the setting is NOT_EDITABLE; 409 APPROVED_RECORD_WORK_DONE when a filter was already replaced for the row; `reason` required. All refused before the re-auth gate (EDIT_REPLACEMENT_ENTRY).', params: { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } }, body: { type: 'object', required: ['scheduleDate'], properties: { scheduleDate: { type: 'string' }, toleranceDays: { type: 'integer', minimum: 0, maximum: 365 }, qty: QTY_PROP, reason: REASON_PROP } }, response: { 200: { type: 'object', additionalProperties: true }, ...errorResponses } },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = req.body as wf.ReplacementEntryChange;
    await wf.assertCanEditApproved(buildContext(req), id, body);
    const { ok } = await enforceReauth('EDIT_REPLACEMENT_ENTRY', req, reply); if (!ok) return;
    return wf.editApprovedEntry(buildContext(req), id, body);
  });

  app.put('/entries/:id/review-edit', {
    preHandler: [app.requirePermission('REPLACEMENT_SCHEDULE_REVIEW')],
    schema: { tags: ['Replacement Schedule'], summary: 'Reviewer modifies an entry awaiting review', description: '`reason` is required (400 REMARKS_REQUIRED before the re-auth gate) and recorded as the audit row\'s reason.', params: { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } }, body: { type: 'object', required: ['scheduleDate'], properties: { scheduleDate: { type: 'string' }, toleranceDays: { type: 'integer', minimum: 0, maximum: 365 }, qty: QTY_PROP, reason: REASON_PROP } }, response: { 200: { type: 'object', additionalProperties: true }, ...errorResponses } },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = req.body as wf.ReplacementEntryChange;
    const ctx = buildContext(req);
    // D03-09 (2026-12-01): role, entry, status, date and reason before the signature.
    await wf.assertCanModifyReview(ctx, id, body);
    const { ok } = await enforceReauth('REVIEW_REPLACEMENT_SCHEDULE', req, reply); if (!ok) return;
    return wf.modifyReviewEntry(ctx, id, body);
  });

  // Entries whose window is active right now (drives tablet tasks + dashboard).
  // 2026-06-04 (per user): replacement TASKS were open to any authenticated role.
  // Audit 2026-09-04 (Low #4): that let ADMIN - which the privileges document
  // gives no Replacement List - read every replacement task via the API. The
  // three task reads now need REPLACEMENT_SCHEDULE_VIEW (the list page) or
  // FILTER_OPERATE (the tablet operating roles). Every role that runs
  // replacements holds one of them; SUPER_ADMIN bypasses.
  app.get('/due', {
    preHandler: [app.requireAnyPermission('REPLACEMENT_SCHEDULE_VIEW', 'FILTER_OPERATE', 'FILTER_REPLACE')],
    schema: { tags: ['Replacement Schedule'], summary: 'List currently-due replacement entries (any role)', response: { 200: { type: 'object', properties: { data: { type: 'array', items: { type: 'object', additionalProperties: true } } } }, ...errorResponses } },
  }, async () => {
    const data = await listDueEntries();
    return { data };
  });

  // ALL approved entries (every status) with live AHU-filter progress — drives
  // the tablet Replacement Tasks page (Pending / Completed tabs + full details).
  // Same gate as /due; the execute still requires REPLACE_FILTER reauth.
  app.get('/tasks', {
    preHandler: [app.requireAnyPermission('REPLACEMENT_SCHEDULE_VIEW', 'FILTER_OPERATE', 'FILTER_REPLACE')],
    schema: { tags: ['Replacement Schedule'], summary: 'List all replacement task entries with AHU progress (any role)', response: { 200: { type: 'object', properties: { data: { type: 'array', items: { type: 'object', additionalProperties: true } } } }, ...errorResponses } },
  }, async () => {
    const data = await listTaskEntries();
    return { data };
  });

  // Blocked-filter set for the cleaning gate (2026-07-16). Same gate as /due and
  // /tasks — operators need it to know which filters they may start cleaning.
  // Returns only filter ids.
  app.get('/blocked-filters', {
    preHandler: [app.requireAnyPermission('REPLACEMENT_SCHEDULE_VIEW', 'FILTER_OPERATE', 'FILTER_REPLACE')],
    schema: {
      tags: ['Replacement Schedule'],
      summary: 'Filter ids blocked from starting a cleaning cycle (overdue AHU replacement)',
      response: { 200: { type: 'object', properties: { filterIds: { type: 'array', items: { type: 'string' } } } }, ...errorResponses },
    },
  }, async () => {
    const set = await blockedFilterIdsForCleaning();
    return { filterIds: [...set] };
  });

  // Replace one filter against a due entry (from the tablet task). Requires
  // FILTER_REPLACE — the same gate as the direct replace endpoint
  // (filter-operations/routes.ts, M2 2026-06-30). The prior "open to any
  // authenticated role" relied solely on REPLACE_FILTER reauth, which is
  // authorization-inert when the action isn't enabled in the action-reauth
  // config (the default) — a broken-access-control gap (audit 2026-07-04 #6).
  // Reauth stays on top for the 21 CFR electronic signature; grant FILTER_REPLACE
  // via the "Replace Filters" role toggle to authorize a role to run replacements.
  app.post('/entries/:id/execute', {
    preHandler: [app.requirePermission('FILTER_REPLACE')],
    schema: {
      tags: ['Replacement Schedule'],
      summary: 'Replace one filter against a schedule entry',
      description: '`remarks` are required (2026-12-01: at least 3 characters once trimmed, at most 2000; 400 REMARKS_REQUIRED before the re-auth gate). '
        + 'Stored on the ReplacementExecution and passed to the replacement, whose FILTER_REPLACED audit row records them.',
      params: { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } },
      body: {
        type: 'object',
        required: ['oldFilterId'],
        // `_currentPassword` is listed so a signed request is not refused by
        // additionalProperties: false (the web client sends the password in the body).
        properties: { oldFilterId: { type: 'string', format: 'uuid' }, remarks: REASON_PROP, _currentPassword: { type: 'string' } },
        additionalProperties: false,
      },
      response: { 200: { type: 'object', additionalProperties: true }, ...errorResponses },
    },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { oldFilterId, remarks } = req.body as { oldFilterId: string; remarks?: string };
    // D03-09: refusals BEFORE the signature (no password spent on a request that
    // cannot succeed); the write runs the same check again. The remarks were
    // optional (`remarks ?? ''`), bypassing /replace's rule (2026-12-01).
    await assertCanExecuteReplacement(id, oldFilterId);
    const text = requireRemark(remarks);
    // AHU ON/OFF (2026-12-01): a filter of a running AHU is refused (409 AHU_RUNNING) before the signature.
    await assertAhusNotRunning([oldFilterId]);
    const { ok } = await enforceReauth('REPLACE_FILTER', req, reply);
    if (!ok) return;
    return executeReplacement(id, oldFilterId, text, buildContext(req));
  });
}
