import { type FastifyInstance } from 'fastify';
import { Prisma } from '@prisma/client';
import { auditLog } from '../../../lib/audit.js';
import { buildContext } from '../../../lib/build-context.js';
import { prisma } from '../../../lib/prisma.js';
import { enforceReauth } from '../../../lib/reauth-check.js';

const CONFIG_KEY = 'report-page-titles';

/**
 * Report Page Titles — the common labels shown on every report's on-screen page
 * view (ReportPageWrapper). Replaces the removed Report Settings config.
 *
 * - GET  /report-page-titles/current — readable by ALL authenticated users so
 *   the report chrome can render for any report viewer (mirrors the old
 *   report-settings/current contract).
 * - GET  /report-page-titles          — editor read (CONFIG_READ).
 * - PUT  /report-page-titles          — editor write (SUPER_ADMIN only), audited.
 *
 * The def declares hasCustomPage:true so the dynamic-routes factory skips it;
 * these explicit routes own the surface instead.
 */
export async function reportPageTitlesRoutes(app: FastifyInstance) {
  // Public-to-authenticated read for the report chrome.
  app.get('/report-page-titles/current', {
    schema: {
      tags: ['Config'],
      summary: 'Get current report page titles',
      description: 'Common report-page labels (performed-by, record count, pagination). Available to all authenticated users.',
      response: { 200: { type: 'object', additionalProperties: true } },
    },
  }, async () => {
    const row = await prisma.systemConfig.findUnique({ where: { configKey: CONFIG_KEY } });
    return row?.configValue ?? {};
  });

  // Editor read.
  app.get('/report-page-titles', {
    // AZ-08 (security audit 2026-12-10): its page is SUPER_ADMIN-only, so is this read (the write already was).
    preHandler: [app.requireSuperAdmin()],
    schema: { tags: ['Config'], summary: 'Get report page titles configuration' },
  }, async () => {
    const row = await prisma.systemConfig.findUnique({ where: { configKey: CONFIG_KEY } });
    return row?.configValue ?? {};
  });

  // Editor write.
  app.put('/report-page-titles', {
    // SUPER_ADMIN only (D03-15, 2026-10-22): edited only on a SUPER_ADMIN-only
    // page; CONFIG_UPDATE let ADMIN save it by calling the API directly.
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['Config'],
      summary: 'Update report page titles configuration',
      body: { type: 'object', additionalProperties: true },
      response: { 200: { type: 'object', properties: { success: { type: 'boolean' }, message: { type: 'string' } } } },
    },
  }, async (req, reply) => {
    const { ok: reauthOk } = await enforceReauth('UPDATE_CONFIG_PAGE', req, reply);
    if (!reauthOk) return;
    const body = req.body as Record<string, unknown>;
    const ctx = buildContext(req);
    const existing = await prisma.systemConfig.findUnique({ where: { configKey: CONFIG_KEY } });
    const beforeValue = (existing?.configValue ?? {}) as Record<string, unknown>;
    const configValue = body as Prisma.InputJsonValue;

    // The change and its audit row commit together or not at all (2026-12-03).
    await prisma.$transaction(async (tx) => {
      await tx.systemConfig.upsert({
        where: { configKey: CONFIG_KEY },
        create: { configKey: CONFIG_KEY, configValue, configType: 'display', requiresReauth: false, updatedBy: ctx.userId },
        update: { configValue, updatedAt: new Date(), updatedBy: ctx.userId },
      });

      await auditLog({
        userId: ctx.userId, userRole: ctx.userRole,
        action: 'CONFIG_CHANGED',
        targetType: 'config', targetId: CONFIG_KEY,
        beforeValue, afterValue: body,
        signatureMeaning: 'Report Page Titles configuration updated',
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      }, tx);
    });

    return { success: true, message: 'Report Page Titles updated' };
  });
}
