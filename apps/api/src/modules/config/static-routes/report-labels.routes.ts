import { type FastifyInstance } from 'fastify';
import { buildContext } from '../../../lib/build-context.js';
import { auditLog } from '../../../lib/audit.js';
import { prisma } from '../../../lib/prisma.js';
import { enforceReauth } from '../../../lib/reauth-check.js';

/**
 * Report Labels config — admin-editable titles, subtitles and table column
 * headers for every report (view + PDF). Stored as a free-form override map in
 * systemConfig key 'report-labels':
 *   { [reportKey]: { title?, subtitle?, columns?: { [colKey]: label } } }
 * The web merges this over the built-in defaults (lib/report-labels.ts), so an
 * empty/missing config means "use the built-in labels".
 */
export async function reportLabelsRoutes(app: FastifyInstance) {
  // Readable by ALL authenticated users (audit B2, 2026-09-04): every report
  // page reads this through use-report-labels.ts, and only ADMIN holds
  // CONFIG_READ - so each report page for every other role logged a 403 and
  // an SWR error on load. Same contract as /report-page-titles/current;
  // the values are display strings, not configuration secrets.
  app.get('/report-labels/current', {
    schema: {
      tags: ['Config'],
      summary: 'Get report label overrides (titles / subtitles / column headers)',
      response: { 200: { type: 'object', additionalProperties: true } },
    },
  }, async () => {
    const row = await prisma.systemConfig.findUnique({ where: { configKey: 'report-labels' } });
    return row?.configValue ?? {};
  });

  app.put('/report-labels', {
    // SUPER_ADMIN only (D03-15, 2026-10-22): edited only on a SUPER_ADMIN-only
    // page; CONFIG_UPDATE let ADMIN save it by calling the API directly.
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['Config'],
      summary: 'Update report label overrides',
      // Free-form override map; the web validates shape against the defaults.
      body: { type: 'object', additionalProperties: true },
      response: { 200: { type: 'object', properties: { success: { type: 'boolean' } } } },
    },
  }, async (req, reply) => {
    const { ok: reauthOk } = await enforceReauth('UPDATE_CONFIG_PAGE', req, reply);
    if (!reauthOk) return;
    const body = req.body as Record<string, unknown>;
    const ctx = buildContext(req);

    const existing = await prisma.systemConfig.findUnique({ where: { configKey: 'report-labels' } });

    // The change and its audit row commit together or not at all (2026-12-03).
    await prisma.$transaction(async (tx) => {
      await tx.systemConfig.upsert({
        where: { configKey: 'report-labels' },
        update: { configValue: body as any },
        create: { configKey: 'report-labels', configValue: body as any, configType: 'display' },
      });

      await auditLog({
        userId: ctx.userId, userRole: ctx.userRole, action: 'CONFIG_CHANGED',
        targetType: 'system_config', targetId: 'report-labels',
        beforeValue: existing?.configValue,
        afterValue: body,
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      }, tx);
    });

    return { success: true };
  });
}
