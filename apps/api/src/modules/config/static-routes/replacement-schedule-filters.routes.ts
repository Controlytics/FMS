import { type FastifyInstance } from 'fastify';
import { buildContext } from '../../../lib/build-context.js';
import { auditLog } from '../../../lib/audit.js';
import { prisma } from '../../../lib/prisma.js';
import { enforceReauth } from '../../../lib/reauth-check.js';

// Per-role toggle: may this role see the filters under each AHU on the
// Replacement Schedule page? Stored shape: { [roleName: string]: boolean }.
// FAIL-CLOSED — a role with no entry does NOT see filters (opt-in per role).
// SUPER_ADMIN always sees them.
export async function replacementScheduleFiltersRoutes(app: FastifyInstance) {
  app.get('/replacement-schedule-filters', {
    // AZ-08 (security audit 2026-12-10): its page is SUPER_ADMIN-only, so is this read (the write already was).
    preHandler: [app.requireSuperAdmin()],
    schema: { tags: ['Config'], summary: 'Get the per-role "show AHU filters" matrix' },
  }, async () => {
    const row = await prisma.systemConfig.findUnique({ where: { configKey: 'replacement-schedule-filters' } });
    return (row?.configValue as any) ?? {};
  });

  app.put('/replacement-schedule-filters', {
    // SUPER_ADMIN only (D03-15, 2026-10-22): edited only on a SUPER_ADMIN-only
    // page; CONFIG_UPDATE let ADMIN save it by calling the API directly.
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['Config'],
      summary: 'Update the per-role "show AHU filters" matrix',
      body: { type: 'object', additionalProperties: { type: 'boolean' } },
    },
  }, async (req, reply) => {
    const { ok: reauthOk } = await enforceReauth('UPDATE_CONFIG_PAGE', req, reply);
    if (!reauthOk) return;
    const body = req.body as Record<string, boolean>;
    const ctx = buildContext(req);
    const existing = await prisma.systemConfig.findUnique({ where: { configKey: 'replacement-schedule-filters' } });
    // The change and its audit row commit together or not at all (2026-12-03).
    await prisma.$transaction(async (tx) => {
      await tx.systemConfig.upsert({
        where: { configKey: 'replacement-schedule-filters' },
        update: { configValue: body },
        create: { configKey: 'replacement-schedule-filters', configValue: body as any, configType: 'security' },
      });
      await auditLog({
        userId: ctx.userId, userRole: ctx.userRole, action: 'CONFIG_CHANGED',
        targetType: 'system_config', targetId: 'replacement-schedule-filters',
        beforeValue: existing?.configValue, afterValue: body,
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      }, tx);
    });
    return { success: true };
  });

  // Whether the CURRENT user's role may see AHU filters (any authenticated user).
  app.get('/replacement-schedule-filters/current', {
    schema: { tags: ['Config'], summary: 'May the current role see AHU filters on Replacement Schedule?' },
  }, async (req) => {
    const role = req.user?.role;
    if (!role) return { enabled: false };
    if (role === 'SUPER_ADMIN') return { enabled: true };
    const row = await prisma.systemConfig.findUnique({ where: { configKey: 'replacement-schedule-filters' } });
    const map = (row?.configValue as Record<string, boolean>) ?? {};
    return { enabled: !!map[role] };
  });
}
