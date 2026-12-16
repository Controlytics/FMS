/**
 * Notification Rules Routes — CRUD for event-based notification rules
 * with role/group/user recipient targeting.
 */
import { type FastifyInstance } from 'fastify';
import { prisma } from '../../lib/prisma.js';
import { buildContext } from '../../lib/build-context.js';
import { auditLog } from '../../lib/audit.js';
import { AppError, NotFoundError } from '../../lib/errors.js';
import { dispatchNotification } from '../notification-delivery/notification-dispatcher.js';
import { enforceReauth } from '../../lib/reauth-check.js';

const EVENT_TYPE_META: Record<string, { label: string; module: string; variables: string[] }> = {
  DEVICE_ONLINE:        { label: 'Device Online',         module: 'devices',    variables: ['deviceName', 'deviceId', 'timestamp'] },
  DEVICE_OFFLINE:       { label: 'Device Offline',        module: 'devices',    variables: ['deviceName', 'deviceId', 'lastSeen', 'timestamp'] },
  DEVICE_INACTIVITY:    { label: 'Device Inactivity',     module: 'devices',    variables: ['deviceName', 'deviceId', 'inactiveSince', 'timestamp'] },
  USER_LOGIN:           { label: 'User Login',            module: 'users',      variables: ['username', 'fullName', 'ipAddress', 'timestamp'] },
  USER_CREATED:         { label: 'User Created',          module: 'users',      variables: ['username', 'fullName', 'role', 'createdBy', 'timestamp'] },
  USER_LOCKED:          { label: 'User Locked',           module: 'users',      variables: ['username', 'fullName', 'reason', 'timestamp'] },
  CHECKLIST_SUBMITTED:  { label: 'Checklist Submitted',   module: 'checklists', variables: ['checklistName', 'submittedBy', 'timestamp'] },
  CHECKLIST_APPROVED:   { label: 'Checklist Approved',    module: 'checklists', variables: ['checklistName', 'approvedBy', 'timestamp'] },
  CHECKLIST_REJECTED:   { label: 'Checklist Rejected',    module: 'checklists', variables: ['checklistName', 'rejectedBy', 'reason', 'timestamp'] },
  SYSTEM_ERROR:         { label: 'System Error',          module: 'system',     variables: ['errorType', 'errorMessage', 'timestamp'] },
};

/**
 * The event types the application actually sends (every dispatchNotification
 * call site, grep 2026-12-02): USER_LOGIN + USER_LOCKED (auth.service),
 * USER_CREATED + USER_LOCKED (user.service: an administrator's Lock), SYSTEM_ERROR (the app.ts error hook). The
 * DEVICE_* types belonged to the data-ingestion layer removed 2026-06-11..17 and
 * nothing emits a CHECKLIST_* event, so a rule on any of those six never fired.
 * They stay in EVENT_TYPE_META so an existing rule still shows its label; the
 * picker no longer offers them, and a create / edit naming one is refused.
 * Add a type here only together with the code that dispatches it.
 */
export const SENT_EVENT_TYPES: readonly string[] = ['USER_LOGIN', 'USER_CREATED', 'USER_LOCKED', 'SYSTEM_ERROR'];

/** 400 EVENT_TYPE_NOT_SENT when the body names a type nothing sends. Runs before the re-auth gate (D03-09). */
function assertEventTypesSent(body: { eventType?: string; eventTypes?: string[] } | undefined) {
  const types = body?.eventTypes?.length ? body.eventTypes : (body?.eventType ? [body.eventType] : []);
  const unsent = types.filter((t) => !SENT_EVENT_TYPES.includes(t));
  if (!unsent.length) return;
  const names = unsent.map((t) => `"${EVENT_TYPE_META[t]?.label ?? t}"`).join(', ');
  const one = unsent.length === 1;
  throw new AppError(
    400,
    'EVENT_TYPE_NOT_SENT',
    `${names} ${one ? 'is' : 'are'} never sent by this application, so a rule on ${one ? 'it' : 'them'} would never fire. `
      + `Choose from: ${SENT_EVENT_TYPES.map((t) => EVENT_TYPE_META[t].label).join(', ')}.`,
  );
}

// WAPT-06 (2026-12-16, operator: "super admin only", DECISIONS #85): SUPER_ADMIN only, like its page
// (main.tsx RequireRole roles={['SUPER_ADMIN']}). It was CONFIG_READ / CONFIG_UPDATE, which ADMIN holds, so an ADMIN
// could change or switch off these rules / groups and read every delivery log through the API.
export default async function notificationRulesRoutes(app: FastifyInstance) {

  // GET /api/notification-rules/event-types — the event types a rule can use
  // (only those the application sends; see SENT_EVENT_TYPES)
  app.get('/event-types', {
    preHandler: [app.requireSuperAdmin()],
    schema: { tags: ['Notification Rules'], summary: 'List available event types' },
  }, async () => {
    return SENT_EVENT_TYPES.map((key) => ({
      value: key,
      ...EVENT_TYPE_META[key],
    }));
  });

  // GET /api/notification-rules — list all rules
  app.get('/', {
    preHandler: [app.requireSuperAdmin()],
    schema: { tags: ['Notification Rules'], summary: 'List notification rules' },
  }, async () => {
    const rules = await prisma.notificationRule.findMany({
      include: { recipients: true },
      orderBy: [{ priority: 'desc' }, { createdAt: 'desc' }],
    });

    // Enrich recipient info
    const groupIds = rules.flatMap(r => r.recipients.filter(rc => rc.groupId).map(rc => rc.groupId!));
    const userIds = rules.flatMap(r => r.recipients.filter(rc => rc.userId).map(rc => rc.userId!));

    const [groups, users] = await Promise.all([
      groupIds.length ? prisma.userGroup.findMany({ where: { id: { in: groupIds } }, select: { id: true, name: true } }) : [],
      userIds.length ? prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, username: true, fullName: true } }) : [],
    ]);

    const groupMap = new Map(groups.map(g => [g.id, g.name]));
    const userMap = new Map(users.map(u => [u.id, u]));

    const data = rules.map(rule => {
      const types = rule.eventTypes?.length ? rule.eventTypes : [rule.eventType];
      const typesMeta = types.map(et => EVENT_TYPE_META[et] ? { value: et, ...EVENT_TYPE_META[et] } : null).filter(Boolean);
      return {
        ...rule,
        eventTypes: types,
        eventTypeMeta: EVENT_TYPE_META[rule.eventType] ?? null,
        eventTypesMeta: typesMeta,
        recipients: rule.recipients.map(r => ({
        ...r,
        displayName: r.recipientType === 'ROLE' ? r.roleValue
          : r.recipientType === 'GROUP' ? groupMap.get(r.groupId!) ?? r.groupId
          : r.recipientType === 'USER' ? (userMap.get(r.userId!)?.fullName ?? r.userId)
          : 'Unknown',
      })),
      };
    });

    return { data, total: data.length };
  });

  // GET /api/notification-rules/:id — single rule
  app.get('/:id', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['Notification Rules'],
      summary: 'Get notification rule',
      params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } }, required: ['id'] },
    },
  }, async (req) => {
    const { id } = req.params as { id: string };
    // Audit 2026-09-04 (Low #7): findUniqueOrThrow surfaced an unknown id as 400
    // DATA_CONSTRAINT; a missing rule is a 404.
    const rule = await prisma.notificationRule.findUnique({ where: { id }, include: { recipients: true } });
    if (!rule) throw new NotFoundError('Notification rule not found');
    return rule;
  });

  // POST /api/notification-rules — create rule
  app.post('/', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['Notification Rules'],
      summary: 'Create notification rule',
      body: {
        type: 'object',
        required: ['name', 'eventTypes'],
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 200 },
          description: { type: 'string', maxLength: 500 },
          eventType: { type: 'string' },
          eventTypes: { type: 'array', items: { type: 'string' }, minItems: 1 },
          conditions: { type: 'object' },
          emailEnabled: { type: 'boolean' },
          smsEnabled: { type: 'boolean' },
          inAppEnabled: { type: 'boolean' },
          emailTemplateId: { type: 'string' },
          smsTemplateId: { type: 'string' },
          cooldownMinutes: { type: 'integer', minimum: 0 },
          priority: { type: 'integer' },
          isActive: { type: 'boolean' },
          recipients: {
            type: 'array',
            items: {
              type: 'object',
              required: ['recipientType'],
              properties: {
                recipientType: { type: 'string', enum: ['ROLE', 'GROUP', 'USER'] },
                roleValue: { type: 'string' },
                groupId: { type: 'string' },
                userId: { type: 'string' },
              },
            },
          },
        },
      },
    },
  }, async (req, reply) => {
    assertEventTypesSent(req.body as any);
    const { ok: reauthOk } = await enforceReauth('MANAGE_NOTIFICATION_RULES', req, reply);
    if (!reauthOk) return;
    const body = req.body as any;
    const ctx = buildContext(req);
    // Audit 2026-09-24 (B-F11): whitelist — an unknown key used to reach Prisma
    // and 500, and id/createdAt were client-settable. D6 (2026-10-21): `priority`
    // was missing from it, so a rule created from the page (which sends it) was
    // stored at 0; the schema accepts it, PUT keeps it, and the dispatcher orders
    // rules by it.
    const { recipients } = body;
    const ruleData: any = {};
    for (const k of ['name', 'description', 'eventType', 'eventTypes', 'conditions', 'emailEnabled', 'smsEnabled', 'inAppEnabled', 'emailTemplateId', 'smsTemplateId', 'cooldownMinutes', 'priority', 'isActive'] as const) {
      if (body[k] !== undefined) ruleData[k] = body[k];
    }

    // Normalize: accept eventTypes array or single eventType
    if (ruleData.eventTypes?.length) {
      ruleData.eventType = ruleData.eventTypes[0];
    } else if (ruleData.eventType && !ruleData.eventTypes?.length) {
      ruleData.eventTypes = [ruleData.eventType];
    }

    // The rule and its audit row commit together or not at all (2026-12-03).
    const rule = await prisma.$transaction(async (tx) => {
      const created = await tx.notificationRule.create({
        data: {
          ...ruleData,
          conditions: ruleData.conditions ?? {},
          createdBy: ctx.userId,
          recipients: recipients?.length ? {
            create: recipients.map((r: any) => ({
              recipientType: r.recipientType,
              roleValue: r.recipientType === 'ROLE' ? r.roleValue : null,
              groupId: r.recipientType === 'GROUP' ? r.groupId : null,
              userId: r.recipientType === 'USER' ? r.userId : null,
            })),
          } : undefined,
        },
        include: { recipients: true },
      });

      await auditLog({ action: 'NOTIFICATION_RULE_CREATED', targetType: 'NotificationRule', targetId: created.id, afterValue: { name: created.name, eventType: created.eventType }, userId: ctx.userId, userRole: ctx.userRole }, tx);
      return created;
    });
    return rule;
  });

  // PUT /api/notification-rules/:id — update rule
  app.put('/:id', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['Notification Rules'],
      summary: 'Update notification rule',
      params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } }, required: ['id'] },
      body: {
        type: 'object',
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 200 },
          description: { type: 'string', maxLength: 500 },
          eventType: { type: 'string' },
          eventTypes: { type: 'array', items: { type: 'string' }, minItems: 1 },
          conditions: { type: 'object' },
          emailEnabled: { type: 'boolean' },
          smsEnabled: { type: 'boolean' },
          inAppEnabled: { type: 'boolean' },
          emailTemplateId: { type: 'string' },
          smsTemplateId: { type: 'string' },
          cooldownMinutes: { type: 'integer', minimum: 0 },
          priority: { type: 'integer' },
          isActive: { type: 'boolean' },
          recipients: {
            type: 'array',
            items: {
              type: 'object',
              required: ['recipientType'],
              properties: {
                recipientType: { type: 'string', enum: ['ROLE', 'GROUP', 'USER'] },
                roleValue: { type: 'string' },
                groupId: { type: 'string' },
                userId: { type: 'string' },
              },
            },
          },
        },
      },
    },
  }, async (req, reply) => {
    // An edit that leaves the event types out keeps them (an older rule may still
    // name a type that is no longer sent); one that names an unsent type is refused.
    assertEventTypesSent(req.body as any);
    const { ok: reauthOk } = await enforceReauth('MANAGE_NOTIFICATION_RULES', req, reply);
    if (!reauthOk) return;
    const { id } = req.params as { id: string };
    const body = req.body as any;
    const { recipients, ...ruleData } = body;

    // Normalize: accept eventTypes array or single eventType
    if (ruleData.eventTypes?.length) {
      ruleData.eventType = ruleData.eventTypes[0];
    } else if (ruleData.eventType && !ruleData.eventTypes?.length) {
      ruleData.eventTypes = [ruleData.eventType];
    }

    // Strip computed/non-DB fields
    const { id: _id, eventTypeMeta, eventTypesMeta, createdAt, updatedAt, createdBy, ...cleanData } = ruleData;

    // Convert empty strings to null for optional UUID fields
    if (cleanData.emailTemplateId === '') cleanData.emailTemplateId = null;
    if (cleanData.smsTemplateId === '') cleanData.smsTemplateId = null;
    if (cleanData.description === '') cleanData.description = null;

    // Audit 2026-09-24 (compliance F6): capture the full prior row for the audit.
    const beforeRule = await prisma.notificationRule.findUnique({ where: { id }, include: { recipients: true } });

    const ctx = buildContext(req);
    // Update rule + replace recipients + the audit row in ONE transaction
    // (2026-12-03: the audit used to be written after this committed).
    const rule = await prisma.$transaction(async (tx) => {
      const updated = await tx.notificationRule.update({
        where: { id },
        data: cleanData,
      });

      if (recipients !== undefined) {
        await tx.notificationRuleRecipient.deleteMany({ where: { ruleId: id } });
        if (recipients.length) {
          await tx.notificationRuleRecipient.createMany({
            data: recipients.map((r: any) => ({
              ruleId: id,
              recipientType: r.recipientType,
              roleValue: r.recipientType === 'ROLE' ? r.roleValue : null,
              groupId: r.recipientType === 'GROUP' ? r.groupId : null,
              userId: r.recipientType === 'USER' ? r.userId : null,
            })),
          });
        }
      }

      const after = await tx.notificationRule.findUniqueOrThrow({
        where: { id },
        include: { recipients: true },
      });

      await auditLog({
        userId: ctx.userId, userRole: ctx.userRole,
        action: 'NOTIFICATION_RULE_UPDATED', targetType: 'notification_rule', targetId: id,
        beforeValue: beforeRule ?? undefined,
        afterValue: after,
        ipAddress: req.ip, sessionId: req.user.sessionId,
      }, tx);
      return after;
    });

    return rule;
  });

  // DELETE /api/notification-rules/:id
  app.delete('/:id', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['Notification Rules'],
      summary: 'Delete notification rule',
      params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } }, required: ['id'] },
    },
  }, async (req, reply) => {
    const { ok: reauthOk } = await enforceReauth('MANAGE_NOTIFICATION_RULES', req, reply);
    if (!reauthOk) return;
    const { id } = req.params as { id: string };
    const existing = await prisma.notificationRule.findUnique({ where: { id } });
    const ctx = buildContext(req);
    // The delete and its audit row commit together or not at all (2026-12-03).
    await prisma.$transaction(async (tx) => {
      await tx.notificationRule.delete({ where: { id } });
      await auditLog({
        userId: ctx.userId, userRole: ctx.userRole,
        action: 'NOTIFICATION_RULE_DELETED', targetType: 'notification_rule', targetId: id,
        beforeValue: existing ? { name: existing.name, eventType: existing.eventType } : undefined,
        ipAddress: req.ip, sessionId: req.user.sessionId,
      }, tx);
    });

    return { success: true };
  });

  // PUT /api/notification-rules/:id/toggle — enable/disable
  app.put('/:id/toggle', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['Notification Rules'],
      summary: 'Toggle notification rule active status',
      params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } }, required: ['id'] },
    },
  }, async (req, reply) => {
    const { ok: reauthOk } = await enforceReauth('MANAGE_NOTIFICATION_RULES', req, reply);
    if (!reauthOk) return;
    const { id } = req.params as { id: string };
    // Single statement: a find-then-update read-modify-write lets two concurrent
    // toggles read the same isActive and net to one flip.
    // updated_at is set explicitly: Prisma's @updatedAt is client-side and does
    // not apply to raw SQL.
    const ctx = buildContext(req);
    // The flip and its audit row commit together or not at all (2026-12-03).
    await prisma.$transaction(async (tx) => {
      const updated = await tx.$queryRaw<Array<{ id: string; name: string; is_active: boolean }>>`
        UPDATE notification_rules SET is_active = NOT is_active, updated_at = now()
        WHERE id = ${id}::uuid
        RETURNING id, name, is_active
      `;
      if (updated.length === 0) throw new NotFoundError('Notification rule not found');
      const row = updated[0];

      // Reuses NOTIFICATION_RULE_UPDATED: disabling a rule silences its alerts with
      // the same operational effect as deleting it, so it is a record change.
      await auditLog({
        userId: ctx.userId, userRole: ctx.userRole,
        action: 'NOTIFICATION_RULE_UPDATED', targetType: 'notification_rule', targetId: id,
        beforeValue: { name: row.name, isActive: !row.is_active },
        afterValue: { name: row.name, isActive: row.is_active },
        signatureMeaning: `Notification rule "${row.name}" ${row.is_active ? 'enabled' : 'disabled'}`,
        ipAddress: req.ip, sessionId: req.user.sessionId,
      }, tx);
    });

    const after = await prisma.notificationRule.findUnique({ where: { id } });
    if (!after) throw new NotFoundError('Notification rule not found');
    return after;
  });

  // POST /api/notification-rules/:id/test — test fire a rule
  app.post('/:id/test', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['Notification Rules'],
      summary: 'Test-fire a notification rule',
      params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } }, required: ['id'] },
    },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const rule = await prisma.notificationRule.findUnique({ where: { id }, include: { recipients: true } });
    if (!rule) throw new NotFoundError('Notification rule not found');
    // WAPT-06 (2026-12-16): a test send reaches the rule's real recipients, so it is signed like the rule's own
    // writes (the same Action Re-auth row), after the 404 (D03-09). It asked for nothing before.
    const { ok: reauthOk } = await enforceReauth('MANAGE_NOTIFICATION_RULES', req, reply);
    if (!reauthOk) return;

    const meta = EVENT_TYPE_META[rule.eventType];
    const testVars: Record<string, string> = {};
    for (const v of (meta?.variables ?? [])) {
      testVars[v] = `[Test ${v}]`;
    }
    testVars.timestamp = new Date().toISOString();

    try {
      await dispatchNotification({
        eventType: rule.eventType, // NotificationEventType — no cast (A-15)
        context: {},
        variables: testVars,
        forceRuleId: id,
      });
      return { success: true, message: `Test notification dispatched for rule "${rule.name}"` };
    } catch (err) {
      // 2026-10-21: this returned err.message — a Prisma message (source path +
      // SQL) when the database fails mid-dispatch. Only AppError text may reach a
      // client (CLAUDE.md strict audit); the detail goes to the server log.
      req.log.error({ err, ruleId: id }, 'Notification rule test dispatch failed');
      return { success: false, error: 'The test dispatch failed because of an internal error. The details are in the server log.' };
    }
  });
}
