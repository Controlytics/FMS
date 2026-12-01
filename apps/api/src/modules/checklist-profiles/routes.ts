import type { FastifyInstance } from 'fastify';
import { ChecklistProfileService } from './checklist-profile.service.js';
import { buildContext } from '../../lib/build-context.js';
import { errorResponses } from '../../lib/error-schemas.js';
import { enforceReauth } from '../../lib/reauth-check.js';
import { requireRemark, remarkSchemaProp } from '../../lib/remarks.js';
import { reasonFromRequest } from '../../lib/change-reason.js';
import { ChecklistQuestionType } from '@prisma/client';

/**
 * 2026-12-01 (tasks/REMARKS-MANDATORY-PLAN.md, Phase 4): every change to a
 * checklist profile — create, edit / enable / disable, delete, and each question
 * add / edit / delete — carries a typed reason (change reason, >= 5 after
 * trimming). Checked before the re-auth gate (D03-09); recorded on the audit row
 * and in the version's change notes.
 *
 * NOT required on PUT /:id/reorder: the page sends one request per up/down
 * click, so a reason box per click would be asked many times for one
 * rearrangement. It is accepted (and recorded) when sent. Reported to the
 * operator instead of guessed (brief item 6).
 */
const REASON_PROP = { reason: remarkSchemaProp('Why the checklist is changed (at least 5 characters). Recorded on the audit row.') };
const requireChecklistReason = (value: unknown): string => requireRemark(value, { kind: 'changeReason' });
const bodyReason = (body: unknown): unknown => (body as { reason?: unknown } | null | undefined)?.reason;
const REASON_QUERY = { type: 'object', properties: { ...REASON_PROP } } as const;

// An unknown question type reached Prisma unvalidated (generic 400 + an
// error-level "input reached the database unvalidated" log line). The allowed
// list IS the database enum, so the two cannot disagree (same as the
// cleaning-profile nodeType fix, M15).
const QUESTION_TYPES = Object.values(ChecklistQuestionType);

export default async function checklistProfileRoutes(app: FastifyInstance) {
  const service = new ChecklistProfileService();

  app.get('/', {
    // FILTER_OPERATE is accepted here because the mobile tablet's offline sync
    // fetches this endpoint (expand=questions) to cache the checklist payload
    // so operators can answer checklists offline. An operator who can OPERATE a
    // filter MUST be able to read the checklists they'll fill — without this,
    // roles that hold FILTER_OPERATE but not FCP_READ (e.g. the OPERATOR role
    // as configured on live) get a 403 on sync, the checklist cache is left
    // empty, and the offline executor silently skips required checklists
    // (2026-07-10 root cause of "checklist not appearing offline").
    preHandler: [app.requireAnyPermission('FCP_READ', 'CHECKLIST_TOGGLE', 'VERSION_HISTORY_VIEW', 'FILTER_OPERATE')],
    // expand=questions inlines questions[] on each row — used by the mobile
    // tablet to cache the full checklist payload for offline use. Without
    // adding this to the schema, Fastify strips the unknown query param.
    schema: { tags: ['Checklist Profiles'], querystring: { type: 'object', properties: { page: { type: 'integer' }, limit: { type: 'integer' }, isActive: { type: 'string' }, expand: { type: 'string' } } }, response: { 200: { type: 'object', additionalProperties: true }, ...errorResponses } },
  }, async (req) => service.list(buildContext(req), req.query as any));

  app.get('/:id', {
    preHandler: [app.requireAnyPermission('FCP_READ', 'CHECKLIST_TOGGLE', 'VERSION_HISTORY_VIEW')],
    schema: { tags: ['Checklist Profiles'], params: { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } }, response: { 200: { type: 'object', additionalProperties: true }, ...errorResponses } },
  }, async (req) => service.getById(buildContext(req), (req.params as any).id));

  app.post('/', {
    preHandler: [app.requirePermission('CHECKLIST_CREATE')],
    schema: { tags: ['Checklist Profiles'], body: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, description: { type: 'string' }, ...REASON_PROP } }, response: { 201: { type: 'object', additionalProperties: true }, ...errorResponses } },
  }, async (req, reply) => {
    const reason = requireChecklistReason(bodyReason(req.body));
    const { ok } = await enforceReauth('CREATE_CHECKLIST_PROFILE', req, reply);
    if (!ok) return;
    const r = await service.create(buildContext(req), req.body, reason);
    return reply.code(201).send(r);
  });

  app.put('/:id', {
    preHandler: [app.requirePermission('CHECKLIST_EDIT')],
    schema: { tags: ['Checklist Profiles'], params: { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } }, body: { type: 'object', properties: { name: { type: 'string' }, description: { type: 'string' }, isActive: { type: 'boolean' }, ...REASON_PROP } }, response: { 200: { type: 'object', additionalProperties: true }, ...errorResponses } },
  }, async (req, reply) => {
    // D03-09 / F-42: refusals BEFORE the signature.
    const reason = requireChecklistReason(bodyReason(req.body));
    await service.assertCanUpdate((req.params as any).id, req.body);
    const { ok } = await enforceReauth('UPDATE_CHECKLIST_PROFILE', req, reply);
    if (!ok) return;
    return service.update(buildContext(req), (req.params as any).id, req.body, reason);
  });

  app.delete('/:id', {
    preHandler: [app.requirePermission('CHECKLIST_DELETE')],
    schema: { tags: ['Checklist Profiles'], params: { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } }, querystring: REASON_QUERY, response: { 200: { type: 'object', properties: { success: { type: 'boolean' } } }, ...errorResponses } },
  }, async (req, reply) => {
    // D03-09 / F-42: refusals BEFORE the signature.
    const reason = requireChecklistReason(reasonFromRequest(req));
    await service.assertCanDelete(buildContext(req), (req.params as any).id);
    const { ok } = await enforceReauth('DELETE_CHECKLIST_PROFILE', req, reply);
    if (!ok) return;
    return service.delete(buildContext(req), (req.params as any).id, reason);
  });

  // Questions
  app.post('/:id/questions', {
    preHandler: [app.requirePermission('CHECKLIST_CREATE')],
    schema: { tags: ['Checklist Questions'], params: { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } }, body: { type: 'object', required: ['question'], properties: { question: { type: 'string' }, questionType: { type: 'string', enum: QUESTION_TYPES }, required: { type: 'boolean' }, section: { type: 'string' }, description: { type: 'string' }, options: { type: 'array' }, validation: { type: 'object' }, sortOrder: { type: 'integer' }, ...REASON_PROP } }, response: { 201: { type: 'object', additionalProperties: true }, ...errorResponses } },
  }, async (req, reply) => {
    // D03-09 / F-42: refusals BEFORE the signature.
    const reason = requireChecklistReason(bodyReason(req.body));
    await service.assertProfileExists((req.params as any).id);
    const { ok } = await enforceReauth('CREATE_CHECKLIST_PROFILE', req, reply);
    if (!ok) return;
    const r = await service.addQuestion(buildContext(req), (req.params as any).id, req.body, reason);
    return reply.code(201).send(r);
  });

  app.put('/:id/questions/:questionId', {
    preHandler: [app.requirePermission('CHECKLIST_EDIT')],
    schema: { tags: ['Checklist Questions'], params: { type: 'object', required: ['id', 'questionId'], properties: { id: { type: 'string', format: 'uuid' }, questionId: { type: 'string', format: 'uuid' } } }, body: { type: 'object', properties: { question: { type: 'string' }, questionType: { type: 'string', enum: QUESTION_TYPES }, required: { type: 'boolean' }, section: { type: 'string' }, description: { type: 'string' }, options: { type: 'array' }, validation: { type: 'object' }, sortOrder: { type: 'integer' }, ...REASON_PROP } }, response: { 200: { type: 'object', additionalProperties: true }, ...errorResponses } },
  }, async (req, reply) => {
    // D03-09 / F-42: refusals BEFORE the signature.
    const reason = requireChecklistReason(bodyReason(req.body));
    await service.assertQuestionExists((req.params as any).id, (req.params as any).questionId);
    const { ok } = await enforceReauth('UPDATE_CHECKLIST_PROFILE', req, reply);
    if (!ok) return;
    return service.updateQuestion(buildContext(req), (req.params as any).id, (req.params as any).questionId, req.body, reason);
  });

  app.delete('/:id/questions/:questionId', {
    preHandler: [app.requirePermission('CHECKLIST_DELETE')],
    schema: { tags: ['Checklist Questions'], params: { type: 'object', required: ['id', 'questionId'], properties: { id: { type: 'string', format: 'uuid' }, questionId: { type: 'string', format: 'uuid' } } }, querystring: REASON_QUERY, response: { 200: { type: 'object', properties: { success: { type: 'boolean' } } }, ...errorResponses } },
  }, async (req, reply) => {
    // D03-09 / F-42: refusals BEFORE the signature.
    const reason = requireChecklistReason(reasonFromRequest(req));
    await service.assertQuestionExists((req.params as any).id, (req.params as any).questionId);
    const { ok } = await enforceReauth('DELETE_CHECKLIST_PROFILE', req, reply);
    if (!ok) return;
    return service.deleteQuestion(buildContext(req), (req.params as any).id, (req.params as any).questionId, reason);
  });

  app.put('/:id/reorder', {
    preHandler: [app.requirePermission('CHECKLIST_EDIT')],
    schema: { tags: ['Checklist Questions'], params: { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } }, body: { type: 'object', required: ['questionIds'], properties: { questionIds: { type: 'array', items: { type: 'string', format: 'uuid' } }, ...REASON_PROP } }, response: { 200: { type: 'object', properties: { success: { type: 'boolean' } } }, ...errorResponses } },
  }, async (req, reply) => {
    // D03-09 / F-42: refusals BEFORE the signature. The reason is optional here
    // (see the note at the top); a non-blank one is held to the usual rule.
    const raw = bodyReason(req.body);
    const reason = typeof raw === 'string' && raw.trim() !== '' ? requireChecklistReason(raw) : undefined;
    await service.assertCanReorder((req.params as any).id, (req.body as any).questionIds);
    const { ok } = await enforceReauth('UPDATE_CHECKLIST_PROFILE', req, reply);
    if (!ok) return;
    return service.reorderQuestions(buildContext(req), (req.params as any).id, (req.body as any).questionIds, reason);
  });

  // ─── Version history (Phase A.1) ────────────────────────────
  // List historical versions of a profile — cycle audit + offline cache use this.
  app.get('/:id/versions', {
    preHandler: [app.requireAnyPermission('FCP_READ', 'CHECKLIST_TOGGLE', 'VERSION_HISTORY_VIEW')],
    schema: { tags: ['Checklist Profiles'], params: { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } }, response: { 200: { type: 'array', items: { type: 'object', additionalProperties: true } }, ...errorResponses } },
  }, async (req) => service.listVersions(buildContext(req), (req.params as any).id));

  // Fetch a specific historical version's full snapshot. Immutable, cacheable forever.
  app.get('/:id/versions/:versionNumber', {
    preHandler: [app.requireAnyPermission('FCP_READ', 'CHECKLIST_TOGGLE', 'VERSION_HISTORY_VIEW')],
    schema: { tags: ['Checklist Profiles'], params: { type: 'object', required: ['id', 'versionNumber'], properties: { id: { type: 'string', format: 'uuid' }, versionNumber: { type: 'integer' } } }, response: { 200: { type: 'object', additionalProperties: true }, ...errorResponses } },
  }, async (req) => service.getVersion(buildContext(req), (req.params as any).id, parseInt((req.params as any).versionNumber, 10)));
}
