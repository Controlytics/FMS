/**
 * PM Schedule Routes — CRUD + CSV upload + execution tracking.
 */
import type { FastifyInstance } from 'fastify';
import { AppError } from '../../lib/errors.js';
import { loadUploadedWorkbook } from '../../lib/xlsx-guard.js';
import { PmScheduleService } from './pm-schedule.service.js';
import { listDeviations, acknowledgeDeviation, assertCanAcknowledgeDeviation } from './pm-deviations.js';
import { canSeeQnn, listQnn } from './qnn.js';
import { getPmWorkflowConfig } from './pm-workflow.js';
import { readPmSettings, isPmEnabled, PM_YEAR_MIN, PM_YEAR_MAX } from './pm-shared.js';
import { buildContext } from '../../lib/build-context.js';
import { errorResponses } from '../../lib/error-schemas.js';
import { enforceReauth, enforceReauthAlways } from '../../lib/reauth-check.js';
import { refuseWithoutDecisionRemarks } from '../../lib/decision-remarks.js';
import { remarkSchemaProp } from '../../lib/remarks.js';
import { prisma } from '../../lib/prisma.js';
import { MAX_UPLOAD_FILE_SIZE, uploadFormLimitError } from '../../lib/upload-limits.js';
import { sendHistoryLinksError } from '../../lib/history-links.js';

// Normalise one exceljs cell value to the shapes importSchedules() handles
// (Date | number | string). Rich-text / hyperlink / formula cells collapse to
// their text/result; null → '' (matches the old SheetJS defval:'').
function normalizeCell(v: any): any {
  if (v == null) return '';
  if (v instanceof Date) return v;            // importSchedules reads getUTC* off it
  if (typeof v === 'number' || typeof v === 'string') return v;
  if (typeof v === 'object') {
    if (Array.isArray(v.richText)) return v.richText.map((t: any) => t.text ?? '').join('');
    if ('result' in v) return v.result ?? '';
    if (typeof v.text === 'string') return v.text;
    return String(v);
  }
  return v;
}

// Quoted-field-aware split of a single CSV line (RFC-4180 doubled-quote escaping).
function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } else inQ = false;
      } else cur += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

// Parse an uploaded CSV or XLSX buffer into header-keyed row objects.
// Replaces SheetJS (xlsx) — abandoned + CVE-2023-30533 / CVE-2024-22363, no
// registry fix (audit 2026-05-30). CSV stays string-valued so "YYYY-MM-DD"
// reaches importSchedules' string branch directly instead of being coerced to
// an Excel serial number (a strict improvement — kills the old TZ-drift footgun).
//
// Each row carries `line`, its line in the FILE (1-based, header = line 1 when
// it is the first line). Blank lines and empty sheet rows are dropped here and
// comment rows later, so numbering by array index named the wrong line in every
// skipped-row message after the first gap (D8, 2026-10-21).
async function parseUploadRows(buffer: Buffer, isCsv: boolean): Promise<{ line: number; data: Record<string, any> }[]> {
  if (isCsv) {
    const text = buffer.toString('utf8').replace(/^﻿/, '');
    const lines = text.split(/\r?\n/).map((l, i) => ({ text: l, line: i + 1 })).filter(l => l.text.trim() !== '');
    if (lines.length === 0) return [];
    const headers = splitCsvLine(lines[0].text).map(h => h.trim());
    const rows: { line: number; data: Record<string, any> }[] = [];
    for (let i = 1; i < lines.length; i++) {
      const cells = splitCsvLine(lines[i].text);
      const obj: Record<string, any> = {};
      headers.forEach((h, idx) => { obj[h] = (cells[idx] ?? '').trim(); });
      rows.push({ line: lines[i].line, data: obj });
    }
    return rows;
  }
  // SEC-05 (2026-12-14): opened only through the unpacked-size limit (lib/xlsx-guard.ts).
  const wb = await loadUploadedWorkbook(buffer);
  const ws = wb.worksheets[0];
  if (!ws) return [];
  const headerCols: { col: number; name: string }[] = [];
  ws.getRow(1).eachCell({ includeEmpty: false }, (cell, col) => {
    const name = String(normalizeCell(cell.value)).trim();
    if (name) headerCols.push({ col, name });
  });
  const rows: { line: number; data: Record<string, any> }[] = [];
  ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === 1) return;
    const obj: Record<string, any> = {};
    for (const { col, name } of headerCols) obj[name] = normalizeCell(row.getCell(col).value);
    rows.push({ line: rowNumber, data: obj });
  });
  return rows;
}

/**
 * The `reason` body field of the PM writes that ask for one (2026-12-01, D2):
 * resubmit, edit, reviewer change, add visit, delete, acknowledge (and the
 * upload's multipart field). Max length only: the minimum is THE remarks rule,
 * checked on the trimmed text by requirePmReason inside each assertCan* hook,
 * before the re-auth gate.
 */
const REASON_PROP = remarkSchemaProp('Why (required, at least 3 characters once trimmed). Recorded as the audit row\'s reason.');
/** A deletion's reason is a change reason (>= 5), like every other delete. */
const DELETE_REASON_PROP = remarkSchemaProp('Why (required, at least 5 characters once trimmed). Recorded as the audit row\'s reason.');

export default async function pmScheduleRoutes(app: FastifyInstance) {
  const service = new PmScheduleService();

  // ─── Quality Notifications (QNN) report ───
  // Visible to roles in config qnn-notifications.visibleRoles (+ SUPER_ADMIN),
  // same as QNN notifications. Powers the QNN report page (list + PDF/Excel).
  app.get('/qnn/visible', {
    schema: { tags: ['PM Schedules'], summary: 'May the current role view the QNN report?' },
  }, async (req) => ({ visible: await canSeeQnn(req.user?.role) }));

  app.get('/qnn', {
    schema: {
      tags: ['PM Schedules'],
      summary: 'List Quality Notifications (QNN)',
      querystring: {
        type: 'object',
        properties: {
          page: { type: 'integer', minimum: 1 },
          limit: { type: 'integer', minimum: 1 }, // no page-size cap (operator decision 2026-09-04): callers get the size they ask for
          from: { type: 'string' },
          to: { type: 'string' },
        },
      },
      response: { 200: { type: 'object', additionalProperties: true }, ...errorResponses },
    },
  }, async (req, reply) => {
    if (!(await canSeeQnn(req.user?.role))) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: 'Not allowed to view Quality Notifications.' });
    }
    return listQnn(req.query as any);
  });

  // ─── Runtime settings (public-read mirror) ───
  // The /api/config/dynamic/pm-schedule-settings endpoint is SUPER_ADMIN-gated
  // (requiredRole: 'SUPER_ADMIN'), so operators/admins get 401 and can never
  // read the "PM enabled" flag their page depends on. This endpoint exposes
  // only the runtime-relevant subset (just `enabled` for now) behind PM_READ.
  // Mirrors the cleaning-reasons / field-options dual-endpoint pattern.
  // Audit finding F-2 (High) — 2026-05-29.
  app.get('/settings', {
    preHandler: [app.requirePermission('PM_READ')],
    schema: {
      tags: ['PM Schedules'],
      summary: 'Get PM module runtime settings',
      description:
        'Returns the runtime-relevant subset of pm-schedule-settings (just the enabled flag for now). Lower-priv mirror of the SUPER_ADMIN-only /api/config/dynamic/pm-schedule-settings.',
      response: {
        200: {
          type: 'object',
          properties: {
            enabled: { type: 'boolean' },
          },
          required: ['enabled'],
          additionalProperties: false,
        },
      },
    },
  }, async () => {
    // The same reader and predicate as checkPmEnabled (D7, 2026-10-21): this
    // used to default a missing row to ENABLED while every PM endpoint answered
    // 404 PM_DISABLED for it.
    return { enabled: isPmEnabled(await readPmSettings()) };
  });

  // Workflow config for the PM Schedules page — lets the FE gate the
  // review/approve buttons by the 3-step workflow state + the configured roles
  // (so it matches the backend assertPmRole gating exactly, instead of showing
  // an approve button that then 403s). PM_READ — role names are not sensitive.
  app.get('/workflow-config', {
    preHandler: [app.requirePermission('PM_READ')],
    schema: {
      tags: ['PM Schedules'],
      summary: 'Get PM approval-workflow config (enabled flag + role names)',
      response: {
        200: {
          type: 'object',
          properties: {
            workflowEnabled: { type: 'boolean' },
            uploadRole: { type: 'array', items: { type: 'string' } },
            reviewRole: { type: 'string' },
            approvalRole: { type: 'string' },
          },
          required: ['workflowEnabled', 'uploadRole', 'reviewRole', 'approvalRole'],
          additionalProperties: false,
        },
      },
    },
  }, async () => {
    return getPmWorkflowConfig();
  });

  // ─── Template download ───
  app.get('/template.csv', {
    preHandler: [app.requireAnyPermission('PM_READ', 'PM_DOWNLOAD_TEMPLATE')],
    schema: {
      tags: ['PM Schedules'],
      summary: 'Download the PM schedule bulk-upload template (CSV)',
      response: { 200: { type: 'string' }, ...errorResponses },
    },
  }, async (_req, reply) => {
    reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', 'attachment; filename="pm-schedule-template.csv"');
    return service.getTemplateCsv();
  });

  // ─── Bulk upload CSV/XLSX ───
  app.post('/upload', {
    // 2026-10-21 (P4-04): each route takes ONLY its button's gate (pm.upload /
    // pm.resubmit / pm.edit_entry); PM_CREATE / PM_UPDATE belong to Create / Edit.
    preHandler: [app.requirePermission('PM_UPLOAD')],
    schema: {
      tags: ['PM Schedules'],
      summary: 'Bulk upload PM schedule entries from a CSV or XLSX file',
      description:
        'Accepts multipart/form-data with a single `.csv` or `.xlsx` file. Expected columns: ahu_name, scheduled_date, tolerance_days (optional). Returns per-row imported/skipped counts. '
        + 'A `reason` text field is required (at least 3 characters once trimmed, at most 2000) and must come BEFORE the file part; it is recorded as the PM_SCHEDULE_IMPORTED audit row\'s reason (400 REMARKS_REQUIRED, checked before the re-auth gate).',
      consumes: ['multipart/form-data'],
      response: { 200: { type: 'object', additionalProperties: true }, ...errorResponses },
    },
  }, async (req, reply) => {
    // Audit 2026-05-09 fix: bulk PM upload was a high-trust mutation with
    // no password challenge. SUPER_ADMIN uploads auto-approve every row
    // (pm-import.ts:133), so a left-unlocked tablet could blast hundreds
    // of approved entries.
    // D03-09 / F-42 (2026-10-22): the file is read and checked (type, size,
    // parse, rows) and the upload rights confirmed BEFORE the signature, so a
    // refused upload costs no password and leaves no REAUTH_* row. Nothing is
    // written before the gate; the multipart stream is read once. The password
    // travels in the x-reauth-password header (a multipart body has no JSON).
    try {
      const data = await req.file();
      if (!data) {
        return reply.code(400).send({ error: 'NO_FILE', message: 'No file uploaded' });
      }

      const filename = data.filename ?? 'upload';
      const lower = filename.toLowerCase();
      // D9 (2026-10-21): exceljs reads only the .xlsx (zip) format, so a real
      // .xls (Excel 97-2003) always failed with a zip error. Refuse it up front
      // with the fix the operator needs.
      if (lower.endsWith('.xls')) {
        return reply.code(400).send({
          error: 'INVALID_FILE_TYPE',
          message: 'Old Excel .xls files cannot be read. Save the file as Excel Workbook (.xlsx) or as .csv and upload it again.',
        });
      }
      const isXlsx = lower.endsWith('.xlsx');
      const isCsv = lower.endsWith('.csv');
      if (!isXlsx && !isCsv) {
        return reply.code(400).send({ error: 'INVALID_FILE_TYPE', message: 'Only .csv and .xlsx files are accepted' });
      }

      // Buffer the file — xlsx lib needs the full content in memory
      const chunks: Buffer[] = [];
      for await (const chunk of data.file) chunks.push(chunk);
      const buffer = Buffer.concat(chunks);

      // Check truncation flag — @fastify/multipart silently TRUNCATES the stream
      // at the configured fileSize limit instead of throwing. The post-buffer
      // length check (buffer.length > the limit) is therefore always false because
      // the buffer is capped at exactly the limit. Checking data.file.truncated
      // is the only reliable way to detect oversized uploads.
      if ((data.file as any).truncated) {
        return reply.code(413).send({ error: 'FILE_TOO_LARGE', message: `File exceeds ${MAX_UPLOAD_FILE_SIZE / 1024 / 1024} MB limit` });
      }

      // Parse CSV / XLSX into header-keyed rows. CSV cells stay strings so a
      // "YYYY-MM-DD" date reaches importSchedules' string branch as UTC midnight
      // (no locale re-parse / day-shift); XLSX date cells arrive as Date objects,
      // which importSchedules reads via getUTC*. See parseUploadRows above.
      let rawRows: { line: number; data: Record<string, any> }[];
      try {
        rawRows = await parseUploadRows(buffer, isCsv);
      } catch (e: any) {
        // The limit's refusal (413 FILE_TOO_LARGE_UNPACKED / 400 INVALID_XLSX) keeps its own answer.
        if (e instanceof AppError) return reply.code(e.statusCode).send({ error: e.code, message: e.message });
        return reply.code(400).send({ error: 'PARSE_ERROR', message: `Failed to parse file: ${e.message ?? String(e)}` });
      }
      if (rawRows.length === 0) {
        return reply.code(400).send({ error: 'EMPTY_FILE', message: 'File contains no data rows' });
      }

      // Skip any row that looks like a comment line (starts with '#' in any column)
      const rows = rawRows.filter(r => {
        const first = Object.values(r.data)[0];
        return !(typeof first === 'string' && first.trim().startsWith('#'));
      });

      if (rows.length === 0) {
        return reply.code(400).send({ error: 'NO_ROWS', message: 'File has no data rows' });
      }

      // The upload's reason (2026-12-01, D2): a text field sent BEFORE the file
      // part (req.file() parses only the fields that precede the file). Checked
      // after the file itself, still before the signature (assertCanImport).
      const reasonField = (data.fields as Record<string, any> | undefined)?.reason;
      const reason = reasonField && typeof reasonField === 'object' && 'value' in reasonField ? reasonField.value : undefined;

      const ctx = buildContext(req);
      await service.assertCanImport(ctx, reason);
      const { ok } = await enforceReauth('UPLOAD_PM_SCHEDULES', req, reply);
      if (!ok) return;
      const result = await service.importSchedules(ctx, rows.map(r => r.data), rows.map(r => r.line), reason);
      return result;
    } catch (err: any) {
      // SEC-16: a form over the parts / fields / files limit is the client's, not a failure.
      const formLimit = uploadFormLimitError(err);
      if (formLimit) return reply.code(413).send({ error: formLimit.code, message: formLimit.message });
      app.log.error({ err }, 'PM schedule upload failed');
      if (err.statusCode === 415 || err.message?.includes('multipart')) {
        return reply.code(400).send({ error: 'INVALID_REQUEST', message: 'Request must be multipart/form-data with a file' });
      }
      if (err instanceof AppError) return reply.code(err.statusCode).send({ error: err.code, message: err.message });
      // Audit 2026-09-24 (C-F6): raw error text stays on the server log.
      return reply.code(500).send({ error: 'UPLOAD_FAILED', message: 'Failed to process upload' });
    }
  });

  // ─── AHU filter-set mode config ───
  // Per-AHU setting controlling which filters count toward PM completion.
  // Stored in AssetInstance.customAttributes.pmFilterSetMode.
  // Listed before the parametric /:entityId route.
  //
  // WAPT-02 (operator 2026-12-16, DECISIONS #84): the page's OWN permissions, held by no role in the shipped set-up
  // (Super Admin only, by its bypass; a Super Admin may grant them on Roles & Access). The save took PM_UPDATE, so
  // every PM editor (the Shift Officer) could switch an AHU's PM duty off, and the policy-driven UPDATE_CONFIG_PAGE
  // signature asked them no password. Only the AHU Filter Set page reads this list.
  app.get('/ahu-configs', {
    preHandler: [app.requireAnyPermission('AHU_FILTER_SET_VIEW', 'AHU_FILTER_SET_UPDATE')],
    schema: {
      tags: ['PM Schedules'],
      summary: 'List AHUs with their current PM filter-set mode and filter counts',
      response: { 200: { type: 'object', additionalProperties: true }, ...errorResponses },
    },
  }, async (req) => {
    const ctx = buildContext(req);
    return service.listAhuFilterSetConfigs(ctx);
  });

  app.put('/ahu-configs/:ahuId', {
    preHandler: [app.requirePermission('AHU_FILTER_SET_UPDATE')],
    schema: {
      tags: ['PM Schedules'],
      summary: "Update an AHU's PM filter-set mode",
      params: { type: 'object', required: ['ahuId'], properties: { ahuId: { type: 'string', format: 'uuid' } } },
      body: {
        type: 'object',
        required: ['mode'],
        properties: {
          mode: { type: 'string', enum: ['BOTH', 'SET_A', 'SET_B', 'DISABLED'] },
        },
      },
      response: { 200: { type: 'object', additionalProperties: true }, ...errorResponses },
    },
  }, async (req, reply) => {
    // Always-on signature (WAPT-02, 2026-12-16): it changes a rule (which filters count toward PM completion, or
    // no PM duty at all), OD-01. It was the policy-driven UPDATE_CONFIG_PAGE umbrella (2026-05-04 fix #5).
    const ctx = buildContext(req);
    const { ahuId } = req.params as { ahuId: string };
    const { mode } = req.body as { mode: 'BOTH' | 'SET_A' | 'SET_B' | 'DISABLED' };
    // D03-09 / F-42: refusals BEFORE the signature (no password spent).
    await service.assertCanUpdateAhuFilterSetMode(ahuId);
    const { ok } = await enforceReauthAlways('UPDATE_AHU_FILTER_SET', req, reply);
    if (!ok) return;
    return service.updateAhuFilterSetMode(ctx, ahuId, mode);
  });

  // ─── Entry-level approval workflow ───

  app.get('/entries', {
    preHandler: [app.requirePermission('PM_READ')],
    schema: {
      tags: ['PM Schedules'],
      summary: 'List schedule entries with approval status',
      querystring: {
        type: 'object',
        properties: {
          // Must list every real PmScheduleEntry.approvalStatus. PENDING_REVIEW
          // and PENDING_APPROVAL were missing, so the "To Review" / "To Approve"
          // tabs 400'd at the schema before the handler ran and rendered an empty
          // table with no error — while the header badge, counted from the ALL
          // tab, showed a non-zero count. A reviewer saw "nothing to review" with
          // real entries waiting.
          approvalStatus: { type: 'string', enum: ['ALL', 'PENDING', 'PENDING_REVIEW', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED'] },
          year: { type: 'integer' },
          page: { type: 'integer', minimum: 1 },
          // The list page sends limit=2000 to load a whole year with no pagination;
          // a stale 200 cap here rejected that request with 400 (page error).
          limit: { type: 'integer', minimum: 1 }, // no page-size cap (operator decision 2026-09-04): callers get the size they ask for
        },
      },
      response: { 200: { type: 'object', additionalProperties: true }, ...errorResponses },
    },
  }, async (req) => {
    const ctx = buildContext(req);
    const query = req.query as any;
    return service.listEntries(ctx, query);
  });

  app.get('/entries/pending-counts', {
    preHandler: [app.requirePermission('PM_READ')],
    schema: {
      tags: ['PM Schedules'],
      summary: 'Get counts of pending and rejected entries',
      response: { 200: { type: 'object', properties: { pending: { type: 'integer' }, rejected: { type: 'integer' } } }, ...errorResponses },
    },
  }, async (req) => {
    const ctx = buildContext(req);
    return service.pendingCounts(ctx);
  });

  // Export the year's PM schedule entries as .xlsx (full workflow trail).
  app.get('/entries/export.xlsx', {
    preHandler: [app.requirePermission('PM_READ')],
    schema: {
      tags: ['PM Schedules'],
      summary: 'Export PM schedule entries as Excel',
      querystring: { type: 'object', properties: { year: { type: 'integer' } } },
    },
  }, async (req, reply) => {
    const { ok: reauthOk } = await enforceReauth('EXPORT_PM_SCHEDULE', req, reply);
    if (!reauthOk) return;
    const ctx = buildContext(req);
    const year = Number((req.query as any).year) || new Date().getFullYear();
    const buf = await service.exportEntriesXlsx(ctx, year);
    return reply
      .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('Content-Disposition', `attachment; filename="pm-schedule-${year}.xlsx"`)
      .send(buf);
  });

  // Review step (3-step workflow). action='approve' sends an entry to approval;
  // action='reject' rejects it at the review stage. Gated by PM_REVIEW + the
  // configured reviewRole (enforced in the service).
  app.post('/entries/review', {
    preHandler: [app.requirePermission('PM_REVIEW')],
    schema: {
      tags: ['PM Schedules'],
      summary: 'Review selected schedule entries (approve to approval, or reject)',
      body: {
        type: 'object',
        required: ['entryIds', 'action'],
        properties: {
          entryIds: { type: 'array', items: { type: 'string', format: 'uuid' }, minItems: 1 },
          action: { type: 'string', enum: ['approve', 'reject'] },
          // maxLength only (2026-12-01): the minimum is the trimmed check below.
          remarks: remarkSchemaProp(),
        },
      },
      response: { 200: { type: 'object', additionalProperties: true }, ...errorResponses },
    },
  }, async (req, reply) => {
    // Remarks first, on every decision (D03-13): no signature for a refused one.
    if (refuseWithoutDecisionRemarks((req.body as { remarks?: unknown }).remarks, reply)) return;
    const { ok } = await enforceReauth('REVIEW_PM_SCHEDULE', req, reply);
    if (!ok) return;
    const ctx = buildContext(req);
    const { entryIds, action, remarks } = req.body as { entryIds: string[]; action: 'approve' | 'reject'; remarks?: string };
    return service.reviewEntries(ctx, entryIds, action, remarks);
  });

  app.post('/entries/approve', {
    preHandler: [app.requirePermission('PM_APPROVE')],
    schema: {
      tags: ['PM Schedules'],
      summary: 'Approve selected schedule entries',
      body: {
        type: 'object',
        required: ['entryIds'],
        properties: {
          entryIds: { type: 'array', items: { type: 'string', format: 'uuid' }, minItems: 1 },
          comment: remarkSchemaProp(),
        },
      },
      response: { 200: { type: 'object', additionalProperties: true }, ...errorResponses },
    },
  }, async (req, reply) => {
    if (refuseWithoutDecisionRemarks((req.body as { comment?: unknown }).comment, reply)) return;
    const { ok } = await enforceReauth('APPROVE_PM_SCHEDULE', req, reply);
    if (!ok) return;
    const ctx = buildContext(req);
    const { entryIds, comment } = req.body as { entryIds: string[]; comment?: string };
    return service.approveEntries(ctx, entryIds, comment);
  });

  app.post('/entries/reject', {
    preHandler: [app.requirePermission('PM_APPROVE')],
    schema: {
      tags: ['PM Schedules'],
      summary: 'Reject selected schedule entries with remarks',
      body: {
        type: 'object',
        required: ['entryIds', 'remarks'],
        properties: {
          entryIds: { type: 'array', items: { type: 'string', format: 'uuid' }, minItems: 1 },
          // No minLength (2026-12-01): AJV counts spaces, so "   " passed it; the
          // trimmed check below is the one rule and the one error code.
          remarks: remarkSchemaProp(),
        },
      },
      response: { 200: { type: 'object', additionalProperties: true }, ...errorResponses },
    },
  }, async (req, reply) => {
    if (refuseWithoutDecisionRemarks((req.body as { remarks?: unknown }).remarks, reply)) return;
    const { ok } = await enforceReauth('REJECT_PM_SCHEDULE', req, reply);
    if (!ok) return;
    const ctx = buildContext(req);
    const { entryIds, remarks } = req.body as { entryIds: string[]; remarks: string };
    return service.rejectEntries(ctx, entryIds, remarks);
  });

  app.post('/entries/:id/resubmit', {
    preHandler: [app.requirePermission('PM_RESUBMIT')],
    schema: {
      tags: ['PM Schedules'],
      summary: 'Re-submit a rejected entry with corrected data',
      description: 'Only the configured upload role (403 FORBIDDEN_ROLE; a Super Admin passes). `reason` is required (400 REMARKS_REQUIRED). Both are refused before the re-auth gate; the reason is recorded as the audit row\'s reason.',
      params: { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } },
      body: {
        type: 'object',
        required: ['plannedDate'],
        properties: {
          plannedDate: { type: 'string' },
          toleranceDays: { type: 'integer', minimum: 0, maximum: 365 },
          reason: REASON_PROP,
        },
      },
      response: { 200: { type: 'object', additionalProperties: true }, ...errorResponses },
    },
  }, async (req, reply) => {
    // Audit 2026-05-09 fix: resubmit flips REJECTED → PENDING. Approve and
    // reject already reauth — gate this for parity so all three lifecycle
    // transitions on a PM entry are challengeable.
    const ctx = buildContext(req);
    const { id } = req.params as { id: string };
    const body = req.body as { plannedDate: string; toleranceDays?: number; reason?: string };
    // D03-09 / F-42: refusals BEFORE the signature (no password spent).
    await service.assertCanResubmit(ctx, id, body);
    const { ok } = await enforceReauth('RESUBMIT_PM_ENTRY', req, reply);
    if (!ok) return;
    return service.resubmitEntry(ctx, id, body);
  });

  app.put('/entries/:id/edit', {
    preHandler: [app.requirePermission('PM_EDIT_ENTRY')],
    schema: {
      tags: ['PM Schedules'],
      summary: 'Edit an approved visit (approved-record-edit setting: refused, back to review + approval, or directly)',
      description: '`reason` is required (400 REMARKS_REQUIRED before the re-auth gate) and recorded as the audit row\'s reason.',
      params: { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } },
      body: {
        type: 'object',
        required: ['plannedDate'],
        properties: {
          plannedDate: { type: 'string' },
          toleranceDays: { type: 'integer', minimum: 0, maximum: 365 },
          reason: REASON_PROP,
        },
      },
      response: { 200: { type: 'object', additionalProperties: true }, ...errorResponses },
    },
  }, async (req, reply) => {
    const ctx = buildContext(req);
    const { id } = req.params as { id: string };
    const body = req.body as { plannedDate: string; toleranceDays?: number; reason?: string };
    // D03-09 / F-42: refusals BEFORE the signature (no password spent).
    await service.assertCanEditApproved(ctx, id, body);
    const { ok } = await enforceReauth('EDIT_PM_SCHEDULE', req, reply);
    if (!ok) return;
    return service.editApprovedEntry(ctx, id, body);
  });

  // Reviewer modifies a PENDING_REVIEW entry in place (stays in review). Gated by
  // PM_REVIEW + the configured reviewRole; REVIEW_PM_SCHEDULE reauth.
  app.put('/entries/:id/review-edit', {
    preHandler: [app.requirePermission('PM_REVIEW')],
    schema: {
      tags: ['PM Schedules'],
      summary: 'Reviewer modifies a schedule entry awaiting review',
      description: '`reason` is required (400 REMARKS_REQUIRED before the re-auth gate) and recorded as the audit row\'s reason.',
      params: { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } },
      body: {
        type: 'object',
        required: ['plannedDate'],
        properties: {
          plannedDate: { type: 'string' },
          toleranceDays: { type: 'integer', minimum: 0, maximum: 365 },
          reason: REASON_PROP,
        },
      },
      response: { 200: { type: 'object', additionalProperties: true }, ...errorResponses },
    },
  }, async (req, reply) => {
    const ctx = buildContext(req);
    const { id } = req.params as { id: string };
    const body = req.body as { plannedDate: string; toleranceDays?: number; reason?: string };
    // D03-09 (2026-12-01): this route took the signature FIRST and refused after
    // it. The refusals (role, entry, status, date, separation, reason) now run
    // before the gate; the write runs them again.
    await service.assertCanModifyReview(ctx, id, body);
    const { ok } = await enforceReauth('REVIEW_PM_SCHEDULE', req, reply);
    if (!ok) return;
    return service.modifyReviewEntry(ctx, id, body);
  });

  // ─── Overdue deviations ───
  // Literal /deviations* paths — registered before the parametric /:entityId.
  // POST /deviations/sweep was removed 2026-12-14 (AZ-10, operator; DECISIONS #77): it asked no password, ran for any
  // PM_UPDATE holder and ran the job even while the Super Admin had stopped it. The daily job (pm_overdue_check) and
  // the Services page's Run now (Super Admin, always-on password) run the same sweep.

  app.get('/deviations', {
    preHandler: [app.requirePermission('PM_READ')],
    schema: {
      tags: ['PM Schedules'],
      summary: 'List overdue deviations (full audit record)',
      querystring: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['ALL', 'OPEN', 'ACKNOWLEDGED', 'CLOSED'] },
          ahuId: { type: 'string', format: 'uuid' },
          from: { type: 'string', description: 'Scheduled on or after this day (yyyy-mm-dd, local day)' },
          to: { type: 'string', description: 'Scheduled on or before this day (yyyy-mm-dd, local day)' },
          page: { type: 'integer', minimum: 1 },
          limit: { type: 'integer', minimum: 1 }, // no page-size cap (operator decision 2026-09-04): callers get the size they ask for
        },
      },
      response: { 200: { type: 'object', additionalProperties: true }, ...errorResponses },
    },
  }, async (req) => {
    return listDeviations(req.query as any);
  });

  app.post('/deviations/:id/acknowledge', {
    // Audit #7 (2026-07-04): acknowledging is the precursor to COMPLETING an overdue
    // task, and completion requires PM_EXECUTE (execution-routes.ts). Gate the
    // (state-changing) acknowledge on PM_EXECUTE too, not the read perm PM_READ — a
    // read-only role can't complete the task, so it has no reason to acknowledge it.
    preHandler: [app.requirePermission('PM_EXECUTE')],
    schema: {
      tags: ['PM Schedules'],
      summary: 'Acknowledge an overdue task before completing it (password re-auth)',
      description: '`reason` is required (400 REMARKS_REQUIRED before the password is checked) and recorded as the audit row\'s reason.',
      params: { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } },
      // null allowed: a body-less request reaches the handler and is refused there
      // as REMARKS_REQUIRED, the one answer for a missing reason.
      body: { type: ['object', 'null'], properties: { reason: REASON_PROP, _currentPassword: { type: 'string' } } },
      response: { 200: { type: 'object', additionalProperties: true }, ...errorResponses },
    },
  }, async (req, reply) => {
    // ALWAYS require the password — confirming an overdue task before completion
    // is a compliance gate, not an admin-toggleable reauth policy.
    const { id } = req.params as { id: string };
    // Read before the gate strips the body's password; a callback can run twice.
    const reason = (req.body as { reason?: unknown } | undefined)?.reason;
    // D03-09 / F-42: refusals BEFORE the signature (no password spent).
    await assertCanAcknowledgeDeviation(id, reason);
    const { ok } = await enforceReauthAlways('ACKNOWLEDGE_PM_OVERDUE', req, reply);
    if (!ok) return;
    return acknowledgeDeviation(buildContext(req), id, reason);
  });

  // ─── My Tasks: list due entries ───
  // Registered BEFORE the parametric /:entityId route so /due is matched as a
  // literal path rather than interpreted as an entityId.
  // Pending earlier-PM map, keyed by AHU id (2026-08-27).
  //
  // The tablet caches this alongside its other offline data so the
  // "previous scheduled PM was not carried out" dialog can fire with no network.
  // Without it the gate would be online-only, and the tablet is exactly where
  // the situation arises most.
  //
  // Registered BEFORE the parametric /:entityId route, same reason as /due.
  app.get('/pending-tasks-map', {
    preHandler: [app.requirePermission('PM_READ')],
    schema: {
      tags: ['PM Schedules'],
      summary: 'AHUs that still owe an earlier PM, keyed by AHU id (offline cache)',
      description:
        'For each AHU with an overdue, unresolved, approved PM entry, the outstanding visits. Cached by the tablet so the missed-PM dialog works offline.',
      response: { 200: { type: 'object', additionalProperties: true }, ...errorResponses },
    },
  }, async (req) => {
    const ctx = buildContext(req);
    return service.getPendingPmTasksMap(ctx);
  });

  app.get('/due', {
    preHandler: [app.requirePermission('PM_READ')],
    schema: {
      tags: ['PM Schedules'],
      summary: 'List PM schedule entries currently in their tolerance window',
      description:
        'Returns all active PM entries whose window contains `now`, plus entries whose window closed in the last 30 days and whose filters are not fully cleaned (overdue). Grouped by AHU, with each AHU\'s child filters and per-filter status. When `from`/`to` are supplied, returns entries whose planned date falls in that period instead (My Tasks time-period view).',
      querystring: {
        type: 'object',
        properties: { from: { type: 'string' }, to: { type: 'string' } },
      },
      response: { 200: { type: 'object', additionalProperties: true }, ...errorResponses },
    },
  }, async (req) => {
    const ctx = buildContext(req);
    const { from, to } = req.query as { from?: string; to?: string };
    return service.getDueTasks(ctx, { from, to });
  });

  app.get('/:entityId', {
    preHandler: [app.requirePermission('PM_READ')],
    schema: {
      tags: ['PM Schedules'],
      summary: 'Get active PM schedule for an entity',
      description: 'Returns the schedule, or `null` when the entity has none for the year.',
      params: { type: 'object', required: ['entityId'], properties: { entityId: { type: 'string', format: 'uuid' } } },
      querystring: { type: 'object', properties: { year: { type: 'integer' } } },
      // `null` is a real answer here (D5, 2026-10-21). With `type: 'object'` the
      // serializer turned it into `{}`, which the detail page read as a schedule
      // and rendered "Version: vundefined" instead of "No PM schedule exists".
      response: { 200: { type: ['object', 'null'], additionalProperties: true }, ...errorResponses },
    },
  }, async (req) => {
    const ctx = buildContext(req);
    const { entityId } = req.params as { entityId: string };
    const { year } = req.query as { year?: number };
    return service.getByEntity(ctx, entityId, year);
  });

  app.post('/', {
    preHandler: [app.requirePermission('PM_CREATE')],
    schema: {
      tags: ['PM Schedules'],
      summary: 'Create PM schedule',
      description: '`reason` is required (2026-12-01: every door that creates visits asks why; 400 REMARKS_REQUIRED before the re-auth gate) and recorded as the audit row\'s reason.',
      body: {
        type: 'object',
        required: ['entityId', 'year', 'entries'],
        properties: {
          reason: REASON_PROP,
          entityId: { type: 'string', format: 'uuid' },
          year: { type: 'integer', minimum: PM_YEAR_MIN, maximum: PM_YEAR_MAX },
          entries: {
            type: 'array',
            items: {
              type: 'object',
              required: ['month', 'plannedDate'],
              properties: {
                month: { type: 'integer', minimum: 1, maximum: 12 },
                plannedDate: { type: 'string', format: 'date' },
                toleranceDays: { type: 'integer', minimum: 0 },
                notes: { type: 'string' },
              },
            },
          },
        },
      },
      response: { 201: { type: 'object', additionalProperties: true }, ...errorResponses },
    },
  }, async (req, reply) => {
    const ctx = buildContext(req);
    // D03-09 / F-42: refusals BEFORE the signature (no password spent).
    await service.assertCanCreate(ctx, req.body);
    const { ok } = await enforceReauth('CREATE_PM_SCHEDULE', req, reply);
    if (!ok) return;
    const result = await service.create(ctx, req.body);
    return reply.code(201).send(result);
  });

  // D-OPS-10 (operator decision 2026-10-22): the New Schedule dialog ADDS one
  // visit — it never overwrites an existing one. Same gate and signature as
  // POST /; the year's schedule is created when the AHU has none.
  app.post('/visits', {
    preHandler: [app.requirePermission('PM_CREATE')],
    schema: {
      tags: ['PM Schedules'],
      summary: 'Add one PM visit on a date',
      description: 'Adds ONE visit to the ACTIVE schedule of the AHU for the year of `plannedDate`, creating the schedule when there is none. '
        + 'Existing visits are never changed. The visit enters the approval workflow like an uploaded row. '
        + '409 `PM_VISIT_EXISTS` when the date is already scheduled; 409 `PM_VISIT_OVERLAP` when its tolerance window overlaps that of another visit. '
        + '`reason` is required (400 REMARKS_REQUIRED before the re-auth gate) and recorded as the audit row\'s reason.',
      body: {
        type: 'object',
        required: ['entityId', 'plannedDate'],
        properties: {
          entityId: { type: 'string', format: 'uuid' },
          plannedDate: { type: 'string', format: 'date' },
          toleranceDays: { type: 'integer', minimum: 0, maximum: 365 },
          reason: REASON_PROP,
        },
      },
      response: { 201: { type: 'object', additionalProperties: true }, ...errorResponses },
    },
  }, async (req, reply) => {
    const ctx = buildContext(req);
    const body = req.body as { entityId: string; plannedDate: string; toleranceDays?: number; reason?: string };
    // D03-09 / F-42: refusals BEFORE the signature (no password spent).
    await service.assertCanAddVisit(ctx, body);
    const { ok } = await enforceReauth('CREATE_PM_SCHEDULE', req, reply);
    if (!ok) return;
    const result = await service.addVisit(ctx, body);
    return reply.code(201).send(result);
  });

  app.put('/:id', {
    preHandler: [app.requirePermission('PM_UPDATE')],
    schema: {
      tags: ['PM Schedules'],
      summary: 'Update PM schedule (new version)',
      description: '`reason` is required (2026-12-01; 400 REMARKS_REQUIRED before the re-auth gate) and recorded as the audit row\'s reason. '
        + 'Since 2026-12-10 (AZ-02) a new version only ADDS visits and removes visits with no evidence: a date already on the schedule must be sent '
        + 'exactly as stored (month, toleranceDays, notes), whatever its status, or 409 PM_VISIT_CHANGE_NOT_ALLOWED; change a visit through '
        + 'PUT /entries/:id/edit (approved), POST /entries/:id/resubmit (rejected) or PUT /entries/:id/review-edit (awaiting review). '
        + 'A new date needs the configured upload role and enters the approval workflow. Only the ACTIVE version can be replaced '
        + '(409 PM_SCHEDULE_NOT_ACTIVE). All refusals come before the re-auth gate.',
      params: { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } },
      body: {
        type: 'object',
        required: ['entries'],
        properties: {
          reason: REASON_PROP,
          entries: {
            type: 'array',
            minItems: 1,
            items: {
              type: 'object',
              required: ['month', 'plannedDate'],
              properties: {
                month: { type: 'integer', minimum: 1, maximum: 12 },
                plannedDate: { type: 'string', format: 'date' },
                toleranceDays: { type: 'integer', minimum: 0 },
                notes: { type: 'string' },
              },
            },
          },
        },
      },
      response: { 200: { type: 'object', additionalProperties: true }, ...errorResponses },
    },
  }, async (req, reply) => {
    const ctx = buildContext(req);
    const { id } = req.params as { id: string };
    // D03-09 / F-42: refusals BEFORE the signature (no password spent).
    await service.assertCanUpdate(ctx, id, req.body);
    const { ok } = await enforceReauth('UPDATE_PM_SCHEDULE', req, reply);
    if (!ok) return;
    return service.update(ctx, id, req.body);
  });

  app.delete('/:id', {
    preHandler: [app.requireSuperAdmin()], // M4 (2026-06-30): delete is SUPER_ADMIN-only (matches UI); was PM_DELETE
    schema: {
      tags: ['PM Schedules'],
      summary: 'Delete PM schedule',
      description: 'Deletes a PM schedule and its entries. Fails if executions are in progress. '
        + 'Refused (409 HAS_HISTORY, before the re-auth gate, `blockers` = count per kind) while history points to one of '
        + 'its visits: a PM execution record, a deviation or a cleaning cycle (DB-12, operator 2026-12-12). '
        + '`reason` (body or `?reason=`) is required: a change reason, at least 5 characters once trimmed (400 REMARKS_REQUIRED before the re-auth gate), recorded as the audit row\'s reason.',
      params: { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } },
      querystring: { type: 'object', properties: { reason: DELETE_REASON_PROP } },
      body: { type: ['object', 'null'], properties: { reason: DELETE_REASON_PROP, _currentPassword: { type: 'string' } } },
      response: {
        200: { type: 'object', properties: { success: { type: 'boolean' } } },
        ...errorResponses,
      },
    },
  }, async (req, reply) => {
    const ctx = buildContext(req);
    const { id } = req.params as { id: string };
    const reason = (req.body as { reason?: unknown } | null | undefined)?.reason ?? (req.query as { reason?: unknown }).reason;
    // D03-09 / F-42: refusals BEFORE the signature (no password spent).
    try {
      await service.assertCanDelete(id, reason);
      // AZ-10 (operator 2026-12-14, DECISIONS #77): always signed, Super Admin included (OD-01 list).
      const { ok } = await enforceReauthAlways('DELETE_PM_SCHEDULE', req, reply);
      if (!ok) return;
      return await service.delete(ctx, id, reason);
    } catch (e) {
      // DB-12: the one HAS_HISTORY shape (`blockers` at the top, like the console deletes).
      if (sendHistoryLinksError(reply, e)) return reply;
      throw e;
    }
  });

  app.get('/:entityId/history', {
    preHandler: [app.requirePermission('PM_READ')],
    schema: {
      tags: ['PM Schedules'],
      summary: 'Get PM schedule version history',
      params: { type: 'object', required: ['entityId'], properties: { entityId: { type: 'string', format: 'uuid' } } },
      response: { 200: { type: 'array', items: { type: 'object', additionalProperties: true } }, ...errorResponses },
    },
  }, async (req) => {
    const ctx = buildContext(req);
    const { entityId } = req.params as { entityId: string };
    return service.getHistory(ctx, entityId);
  });
}
