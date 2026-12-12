import { type FastifyInstance } from 'fastify';
import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../lib/errors.js';
import { auditVisibilityScope } from '../../lib/audit-visibility.js';
import { rangeStartOrThrow, rangeEndOrThrow } from '../../lib/date-range-guard.js';
import { enforceReauth } from '../../lib/reauth-check.js';
import { auditLog } from '../../lib/audit.js';
import { cappedCount, cappedTotalPages, type CappedTotal } from '../../lib/capped-count.js';
import { isPiecedPage, pagePieceRows, sendPiecedPage } from '../../lib/page-pieces.js';

/**
 * Debug Traces — repointed onto audit_trail (2026-06-12).
 *
 * The original pipeline tracer wrote to `ts_pipeline_traces` in the TimescaleDB
 * `digilog_tsdb` database, which was dropped with the data-ingestion/TSDB
 * teardown (commit a95f6eb). The Debug Traces page is now an operations log
 * backed by the surviving (Postgres) `audit_trail` — every audited action is
 * shown as a single-stage SUCCESS trace. Consequences of the repoint:
 *   - audit_trail records only SUCCESSFUL audited actions, so finalStatus is
 *     always SUCCESS, there are no error codes, and durations are unknown (0).
 *   - the global + per-entity "tracing" toggles are vestigial: audit_trail is
 *     always populated regardless, and the write-path tracer no longer exists.
 *     They are kept config-backed / no-op so the UI doesn't error.
 */

type AuditRow = {
  id: string;
  timestamp: Date;
  userId: string | null;
  userName: string | null;
  userRole: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  beforeValue: unknown;
  afterValue: unknown;
  reason: string | null;
  ipAddress: string | null;
  signatureMeaning: string | null;
};

/** Map an audit_trail row to the FE's PipelineTrace shape (routes/debug/types.ts). */
function toTrace(a: AuditRow) {
  const details: Record<string, unknown> = {};
  if (a.beforeValue != null) details.before = a.beforeValue;
  if (a.afterValue != null) details.after = a.afterValue;
  if (a.signatureMeaning) details.signatureMeaning = a.signatureMeaning;
  if (a.reason) details.reason = a.reason;
  if (a.userName) details.user = a.userName;
  if (a.userRole) details.role = a.userRole;
  if (a.ipAddress) details.ipAddress = a.ipAddress;
  return {
    id: a.id,
    time: a.timestamp.toISOString(),
    messageId: a.id,
    entityId: a.targetId ?? undefined,
    entityName: a.targetType ?? undefined,
    transport: 'API',
    messageType: a.action,
    stages: [
      { stage: 1, name: a.action, status: 'SUCCESS' as const, durationMs: 0, details },
    ],
    finalStatus: 'SUCCESS' as const,
    totalDurationMs: 0,
  };
}

export default async function debugTraceRoutes(app: FastifyInstance) {
  // List — paginated, filtered. audit_trail as the operations log.
  app.get('/', {
    preHandler: [app.requirePermission('READ_DEBUG_TRACE')],
    schema: {
      tags: ['Debug Traces'], summary: 'List audited operations (trace view)',
      querystring: {
        type: 'object',
        properties: {
          page: { type: 'string' }, pageSize: { type: 'string' },
          status: { type: 'string' }, transport: { type: 'string' },
          errorCode: { type: 'string' }, entityId: { type: 'string' },
          from: { type: 'string' }, to: { type: 'string' },
        },
      },
    },
  }, async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    const page = Math.max(1, parseInt(q.page ?? '1', 10) || 1);
    const limit = Math.max(1, parseInt(q.pageSize ?? '20', 10) || 20); // no page-size cap (operator decision 2026-09-04): callers get the size they ask for

    // audit_trail has only SUCCESS / API / no-error rows. Any filter that
    // selects failures, a non-API transport, or an error code yields nothing.
    if ((q.status && q.status !== 'SUCCESS') || (q.transport && q.transport !== 'API') || q.errorCode) {
      return { data: [], total: 0, totalCapped: false, page, limit, totalPages: 1 };
    }

    // This endpoint reads audit_trail directly and `toTrace` hands back the
    // whole row — before/after values, reason, actor, role, IP. Until 2026-08-27
    // it applied NO row scoping, so anyone holding READ_DEBUG_TRACE could read
    // every SUPER_ADMIN row (and, once the audit retrofit landed, every manual
    // edit to cleaning history) straight out of the Debug Traces page — the same
    // records /api/audit refuses them. Only SUPER_ADMIN holds that permission
    // today, but it is grantable, so the leak was one role-config toggle away.
    // Same scope object as /api/audit; the two can no longer drift.
    const scope = auditVisibilityScope(req.user.role);
    const filters: Record<string, unknown>[] = scope ? [scope] : [];

    const where: Record<string, unknown> = {};
    if (q.entityId) {
      where.OR = [
        { targetId: { contains: q.entityId, mode: 'insensitive' } },
        { userId: { contains: q.entityId, mode: 'insensitive' } },
        { userName: { contains: q.entityId, mode: 'insensitive' } },
        { action: { contains: q.entityId, mode: 'insensitive' } },
      ];
    }
    if (q.from || q.to) {
      // 2026-10-21: a bare yyyy-mm-dd `to` parsed to that day's midnight, so a
      // single-day range (which the date-range guard accepts) dropped the whole
      // day; 2026-10-23: a bare `from` was UTC midnight. The shared local-day
      // rule covers both ends. An unparseable bound is the caller's mistake: a
      // clean 400, not an Invalid Date into Prisma.
      const ts: Record<string, Date> = {};
      if (q.from) ts.gte = rangeStartOrThrow(q.from, 'from');
      if (q.to) ts.lte = rangeEndOrThrow(q.to, 'to');
      where.timestamp = ts;
    }

    // Fold the caller's own filters and the visibility scope together under a
    // single AND. Assigning into `where` would let an entityId search containing
    // its own `OR` silently widen past the scope.
    const scopedWhere: Record<string, unknown> = filters.length
      ? { AND: [...filters, where] }
      : where;

    // Counted to LIST_TOTAL_CAP, like the Audit Trail list ("10,000+", operator
    // decision 2026-10-22). This page polls every 10 s and, with no date range,
    // its exact COUNT(*) walked the whole audit trail on every poll (2026-12-02,
    // F-14: 7.4 M rows at one year). Below the cap the total is exact.
    // orderBy: P-4 (2026-12-03), lib/capped-count.ts - never let the capped count walk the uuid primary key.
    const count = () => cappedCount((take) => prisma.auditTrail.count({ where: scopedWhere, take, orderBy: { timestamp: 'desc' } }));
    const orderBy = { chainPosition: 'desc' } as const;
    const offset = (page - 1) * limit;
    const totals = (counted: CappedTotal, rowsOnPage: number) => ({
      total: counted.total,
      totalCapped: counted.totalCapped,
      page,
      limit,
      totalPages: Math.max(1, cappedTotalPages(counted, page, limit, rowsOnPage)),
    });

    // DB-06 (2026-12-10, DECISIONS #62): a page larger than one piece is read and
    // sent 1,000 rows at a time (lib/page-pieces.ts); the same JSON as below.
    if (isPiecedPage(limit)) {
      const firstTake = pagePieceRows();
      const [first, counted] = await Promise.all([
        prisma.auditTrail.findMany({ where: scopedWhere, orderBy, skip: offset, take: firstTake }),
        count(),
      ]);
      return sendPiecedPage(reply, {
        first,
        firstTake,
        limit,
        next: (last, take) => prisma.auditTrail.findMany({ where: scopedWhere, orderBy, cursor: { id: last.id }, skip: 1, take }),
        render: async (rows) => (rows as AuditRow[]).map((r) => JSON.stringify(toTrace(r))),
        tail: (sent) => totals(counted, sent),
      });
    }

    const [rows, counted] = await Promise.all([
      prisma.auditTrail.findMany({ where: scopedWhere, orderBy, skip: offset, take: limit }),
      count(),
    ]);

    return { data: (rows as AuditRow[]).map(toTrace), ...totals(counted, rows.length) };
  });

  // Stats — derived from audit_trail. All audited actions are successes.
  app.get('/stats', {
    preHandler: [app.requirePermission('READ_DEBUG_TRACE')],
    schema: { tags: ['Debug Traces'], summary: 'Operations trace stats' },
  }, async (req) => {
    const now = Date.now();
    // Scoped like the list: a count is a disclosure too — an unscoped total
    // tells a lower role exactly how many records they are not being shown.
    const scope = auditVisibilityScope(req.user.role);
    const since = (ms: number) => (scope
      ? { AND: [scope, { timestamp: { gte: new Date(now - ms) } }] }
      : { timestamp: { gte: new Date(now - ms) } });
    const [c1h, c24h] = await Promise.all([
      prisma.auditTrail.count({ where: since(3_600_000) }),
      prisma.auditTrail.count({ where: since(86_400_000) }),
    ]);
    return {
      successRate1h: c1h > 0 ? 100 : 0,
      successRate24h: c24h > 0 ? 100 : 0,
      avgDurationMs: 0,
      topErrors: [] as Array<{ code: string; count: number }>,
      byTransport: { API: { total: c24h, failed: 0 } },
    };
  });

  // Vestigial global toggle — kept config-backed so the UI persists it without error.
  app.get('/operation-trace', {
    preHandler: [app.requirePermission('READ_DEBUG_TRACE')],
    schema: { tags: ['Debug Traces'], summary: 'Operation-trace flag (vestigial)' },
  }, async () => {
    const cfg = await prisma.systemConfig.findUnique({ where: { configKey: 'debug' } });
    const enabled = (cfg?.configValue as { operation_trace_enabled?: boolean } | null)?.operation_trace_enabled;
    return { enabled: enabled ?? true };
  });
  app.put('/operation-trace', {
    preHandler: [app.requirePermission('MANAGE_DEBUG_TRACE')],
    schema: {
      tags: ['Debug Traces'], summary: 'Set operation-trace flag (vestigial)',
      body: { type: 'object', properties: { enabled: { type: 'boolean' } } },
    },
  }, async (req, reply) => {
    const { ok: reauthOk } = await enforceReauth('MANAGE_DEBUG_TRACES', req, reply);
    if (!reauthOk) return;
    const enabled = !!(req.body as { enabled?: boolean }).enabled;
    // Audit 2026-09-24: a config write with no audit row. Same CONFIG_CHANGED
    // row as every other config surface.
    const before = await prisma.systemConfig.findUnique({ where: { configKey: 'debug' }, select: { configValue: true } });
    await prisma.$transaction(async (tx) => {
      await tx.systemConfig.upsert({
        where: { configKey: 'debug' },
        update: { configValue: { operation_trace_enabled: enabled } },
        create: { configKey: 'debug', configValue: { operation_trace_enabled: enabled }, configType: 'debug' },
      });
      await auditLog({
        userId: req.user.username, userRole: req.user.role,
        action: 'CONFIG_CHANGED', targetType: 'system_config', targetId: 'debug',
        beforeValue: (before?.configValue as Record<string, unknown> | null) ?? null,
        afterValue: { operation_trace_enabled: enabled },
        ipAddress: req.ip, userAgent: req.headers['user-agent'],
      }, tx);
    });
    return { enabled };
  });

  // Vestigial per-entity toggle — the per-entity tracer was removed; harmless no-op.
  app.put('/entity/:id/toggle', {
    preHandler: [app.requirePermission('MANAGE_DEBUG_TRACE')],
    schema: { tags: ['Debug Traces'], summary: 'Per-entity tracing toggle (no-op)' },
  }, async () => {
    return { ok: true, note: 'Per-entity tracing was retired with the ingestion/TSDB removal.' };
  });

  // Detail — single audited operation. Registered last so it doesn't shadow the
  // static sub-routes above.
  app.get('/:id', {
    preHandler: [app.requirePermission('READ_DEBUG_TRACE')],
    schema: {
      tags: ['Debug Traces'], summary: 'Get one audited operation (trace detail)',
      // The trace id IS an audit_trail id (@db.Uuid). Validated here so a mistyped
      // id is a 400 VALIDATION_ERROR, not a Prisma P2023 surfaced as DATA_CONSTRAINT.
      params: { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } },
    },
  }, async (req) => {
    const { id } = req.params as { id: string };
    // Audit 2026-09-24 (B-F3): same visibility scope as the list — a known UUID
    // must not unlock a SUPER_ADMIN / MANUAL_RECORD_* row for a lower role.
    const scope = auditVisibilityScope(req.user.role);
    const a = await prisma.auditTrail.findFirst({ where: scope ? { AND: [scope, { id }] } : { id } });
    if (!a) throw new AppError(404, 'NOT_FOUND', 'Trace not found.');
    return toTrace(a as AuditRow);
  });
}
