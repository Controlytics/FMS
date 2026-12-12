import { type FastifyInstance, type FastifyRequest, type FastifyReply } from 'fastify';
import { prisma } from '../../lib/prisma.js';
import { auditLog } from '../../lib/audit.js';
import { AppError } from '../../lib/errors.js';
// getTsdbPool removed with data-ingestion removal.

/**
 * Dashboard routes — widget-based dashboards with assignment
 * Prefix: /api/dashboards
 *
 * STATUS: Future-development scope (parked 2026-04-30).
 * Backend is feature-complete (CRUD, widgets, layout, role/user/org assignment,
 * widget data fetcher) and tied to the Dashboard / DashboardWidget /
 * DashboardAssignment Prisma models. No frontend page consumes it today —
 * the live "Dashboard" route at `/` uses standalone endpoints
 * (/api/users/stats, /api/audit?limit=1, /api/filters/dashboard-stats, etc).
 *
 * To activate: build the `/dashboards` page (drag-drop widget canvas + the
 * widget-types catalog) and replace the hardcoded landing page. Tracked in
 * future/feature-dashboards.md.
 */
export default async function dashboardRoutes(app: FastifyInstance) {


  // Helper: check if user can see a dashboard
  //
  // Existence + isActive come FIRST, for every role (D-OPS-3/4, 2026-10-22).
  // SUPER_ADMIN used to return true before the lookup, so an unknown id answered
  // 200 with a `null` body, and a soft-deleted dashboard (which the list already
  // hides) stayed readable by id. PUT /:id deliberately does not use this helper:
  // `isActive: true` there is how a deleted dashboard is restored.
  async function canAccessDashboard(req: FastifyRequest, dashboardId: string): Promise<boolean> {
    const dashboard = await prisma.dashboard.findFirst({ where: { id: dashboardId, isActive: true } });
    if (!dashboard) return false;

    const role = req.user.role;
    if (role === 'SUPER_ADMIN' || role === 'ADMIN') return true;

    // Check assignment
    const assignment = await prisma.dashboardAssignment.findFirst({
      where: {
        dashboardId,
        OR: [
          { assigneeType: 'USER', userId: req.user.sub },
          { assigneeType: 'ROLE', roleValue: role },
        ],
      },
    });
    return !!assignment;
  }

  // ─── LIST DASHBOARDS (user's visible dashboards) ───────
  app.get('/', {
    preHandler: [app.requirePermission('DASHBOARD_VIEW')],
    schema: {
      tags: ['Dashboards'],
      summary: 'List dashboards visible to current user',
      querystring: {
        type: 'object',
        properties: {
          page: { type: 'integer', default: 1 },
          limit: { type: 'integer', default: 20 },
        },
      },
    },
  }, async (req) => {
    const { page = 1, limit = 20 } = req.query as any;
    const role = req.user.role;
    let where: any = { isActive: true };

    if (role === 'SUPER_ADMIN' || role === 'ADMIN') {
      // No filter — see all dashboards
    } else {
      // Check for explicit dashboard assignments
      const assignments = await prisma.dashboardAssignment.findMany({
        where: {
          OR: [
            { assigneeType: 'USER', userId: req.user.sub },
            { assigneeType: 'ROLE', roleValue: role },
          ],
        },
        select: { dashboardId: true },
      });
      const ids = assignments.map(a => a.dashboardId);
      if (ids.length > 0) {
        // User has explicit assignments — show only those
        where = { id: { in: ids }, isActive: true };
      }
      // If no assignments — user passed permission check, show all active dashboards
    }

    const [data, total] = await Promise.all([
      prisma.dashboard.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
        include: { _count: { select: { widgets: true, assignments: true } } },
      }),
      prisma.dashboard.count({ where }),
    ]);

    return { data, total, page, limit, totalPages: Math.ceil(total / limit) };
  });

  // ─── GET DASHBOARD WITH WIDGETS ────────────────────────
  app.get('/:id', {
    preHandler: [app.requirePermission('DASHBOARD_VIEW')],
    schema: {
      tags: ['Dashboards'],
      summary: 'Get dashboard with all widgets',
      params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } }, required: ['id'] },
    },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!(await canAccessDashboard(req, id))) {
      return reply.code(404).send({ error: 'Dashboard not found' });
    }

    const dashboard = await prisma.dashboard.findUnique({
      where: { id },
      include: {
        widgets: { orderBy: { createdAt: 'asc' } },
        assignments: true,
      },
    });

    return dashboard;
  });

  // ─── CREATE DASHBOARD ──────────────────────────────────
  app.post('/', {
    schema: {
      tags: ['Dashboards'],
      summary: 'Create a new dashboard',
      body: {
        type: 'object',
        required: ['title'],
        properties: {
          title: { type: 'string', minLength: 1, maxLength: 200 },
          description: { type: 'string', maxLength: 500 },
          layout: { type: 'object' },
          isDefault: { type: 'boolean' },
        },
      },
    },
    preHandler: [app.requirePermission('DASHBOARD_CREATE')],
  }, async (req, reply) => {
    const body = req.body as any;
    // The change (including un-setting the previous default) and its audit row
    // commit together or not at all (2026-12-03).
    const dashboard = await prisma.$transaction(async (tx) => {
      // If setting as default, unset other defaults
      if (body.isDefault) {
        await tx.dashboard.updateMany({ where: { isDefault: true }, data: { isDefault: false } });
      }

      const created = await tx.dashboard.create({
        data: {
          title: body.title,
          description: body.description,
          layout: body.layout || {},
          isDefault: body.isDefault || false,
          createdBy: req.user.sub,
        },
      });

      await auditLog({
        userId: req.user.username, userRole: req.user.role,
        action: 'DASHBOARD_CREATED', targetType: 'dashboard', targetId: created.id,
        afterValue: { title: created.title },
        ipAddress: req.ip, userAgent: req.headers['user-agent'],
        sessionId: req.user.sessionId,
      }, tx);
      return created;
    });

    return reply.code(201).send(dashboard);
  });

  // ─── UPDATE DASHBOARD ──────────────────────────────────
  app.put('/:id', {
    schema: {
      tags: ['Dashboards'],
      summary: 'Update dashboard',
      params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } }, required: ['id'] },
      body: {
        type: 'object',
        properties: {
          title: { type: 'string', minLength: 1, maxLength: 200 },
          description: { type: 'string', maxLength: 500 },
          layout: { type: 'object' },
          isDefault: { type: 'boolean' },
          isActive: { type: 'boolean' },
        },
        // The handler does `data: body`, so every key the client sends reaches
        // Prisma. AJV's removeAdditional only strips unknown keys when the schema
        // declares this — without it a DASHBOARD_MANAGE holder could PUT
        // createdBy/createdAt and rewrite the row's provenance.
        additionalProperties: false,
      },
    },
    preHandler: [app.requirePermission('DASHBOARD_MANAGE')],
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = req.body as any;
    const existing = await prisma.dashboard.findFirst({ where: { id } });
    if (!existing) return reply.code(404).send({ error: 'Dashboard not found' });

    // The change and its audit row commit together or not at all (2026-12-03).
    const dashboard = await prisma.$transaction(async (tx) => {
      if (body.isDefault) {
        await tx.dashboard.updateMany({ where: { isDefault: true, id: { not: id } }, data: { isDefault: false } });
      }

      const updated = await tx.dashboard.update({ where: { id }, data: body });
      // Audit 2026-09-24 (compliance F1): 8 of 9 dashboard mutations wrote no audit row.
      await auditLog({
        userId: req.user.username, userRole: req.user.role,
        action: 'DASHBOARD_UPDATED', targetType: 'dashboard', targetId: id,
        beforeValue: existing, afterValue: updated,
        ipAddress: req.ip, userAgent: req.headers['user-agent'], sessionId: req.user.sessionId,
      }, tx);
      return updated;
    });
    return dashboard;
  });

  // ─── DELETE DASHBOARD ──────────────────────────────────
  app.delete('/:id', {
    schema: {
      tags: ['Dashboards'],
      summary: 'Delete dashboard',
      params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } }, required: ['id'] },
    },
    preHandler: [app.requirePermission('DASHBOARD_MANAGE')],
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const existing = await prisma.dashboard.findFirst({ where: { id } });
    if (!existing) return reply.code(404).send({ error: 'Dashboard not found' });

    await prisma.$transaction(async (tx) => {
      await tx.dashboard.update({ where: { id }, data: { isActive: false } });
      await auditLog({
        userId: req.user.username, userRole: req.user.role,
        action: 'DASHBOARD_DELETED', targetType: 'dashboard', targetId: id,
        beforeValue: existing, afterValue: { isActive: false },
        ipAddress: req.ip, userAgent: req.headers['user-agent'], sessionId: req.user.sessionId,
      }, tx);
    });
    return { success: true };
  });

  // ═══════════════════════════════════════════════════════
  // WIDGETS
  // ═══════════════════════════════════════════════════════

  // ─── ADD WIDGET ────────────────────────────────────────
  app.post('/:id/widgets', {
    schema: {
      tags: ['Dashboards'],
      summary: 'Add widget to dashboard',
      params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } }, required: ['id'] },
      body: {
        type: 'object',
        required: ['widgetType', 'title'],
        properties: {
          widgetType: { type: 'string', enum: ['timeseries_chart', 'gauge', 'value_card', 'entity_table', 'status_indicator', 'scada_symbol', 'map', 'html_widget', 'image'] },
          title: { type: 'string', maxLength: 200 },
          config: { type: 'object' },
          position: { type: 'object', properties: { x: { type: 'integer' }, y: { type: 'integer' }, w: { type: 'integer' }, h: { type: 'integer' } } },
          dataSource: { type: 'object' },
          refreshInterval: { type: 'integer', minimum: 0 },
        },
      },
    },
    preHandler: [app.requirePermission('DASHBOARD_MANAGE')],
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = req.body as any;
    const dashboard = await prisma.dashboard.findFirst({ where: { id } });
    if (!dashboard) return reply.code(404).send({ error: 'Dashboard not found' });

    const widget = await prisma.$transaction(async (tx) => {
      const created = await tx.dashboardWidget.create({
        data: {
          dashboardId: id,
          widgetType: body.widgetType,
          title: body.title,
          config: body.config || {},
          position: body.position || { x: 0, y: 0, w: 4, h: 3 },
          dataSource: body.dataSource || {},
          refreshInterval: body.refreshInterval ?? 30,
        },
      });
      await auditLog({
        userId: req.user.username, userRole: req.user.role,
        action: 'DASHBOARD_WIDGET_CREATED', targetType: 'dashboard_widget', targetId: created.id,
        afterValue: { dashboardId: id, dashboardTitle: dashboard.title, widgetType: created.widgetType, title: created.title, config: created.config, dataSource: created.dataSource, position: created.position },
        ipAddress: req.ip, userAgent: req.headers['user-agent'], sessionId: req.user.sessionId,
      }, tx);
      return created;
    });

    return reply.code(201).send(widget);
  });

  // ─── UPDATE WIDGET ─────────────────────────────────────
  app.put('/:id/widgets/:widgetId', {
    schema: {
      tags: ['Dashboards'],
      summary: 'Update widget',
      params: {
        type: 'object',
        properties: { id: { type: 'string', format: 'uuid' }, widgetId: { type: 'string', format: 'uuid' } },
        required: ['id', 'widgetId'],
      },
      body: {
        type: 'object',
        properties: {
          title: { type: 'string', maxLength: 200 },
          config: { type: 'object' },
          position: { type: 'object' },
          dataSource: { type: 'object' },
          refreshInterval: { type: 'integer', minimum: 0 },
        },
        // Same as the dashboard PUT above. Worse here: dashboardId is writable, so
        // an unfiltered `data: body` let a caller re-parent a widget onto another
        // dashboard — straight past the ownership check this handler runs on the
        // PARENT id. widgetType is writable too, bypassing the create-time enum.
        additionalProperties: false,
      },
    },
    preHandler: [app.requirePermission('DASHBOARD_MANAGE')],
  }, async (req, reply) => {
    const { id, widgetId } = req.params as { id: string; widgetId: string };
    const body = req.body as any;

    const widget = await prisma.dashboardWidget.findFirst({ where: { id: widgetId, dashboardId: id } });
    if (!widget) return reply.code(404).send({ error: 'Widget not found' });

    const updated = await prisma.$transaction(async (tx) => {
      const row = await tx.dashboardWidget.update({ where: { id: widgetId }, data: body });
      await auditLog({
        userId: req.user.username, userRole: req.user.role,
        action: 'DASHBOARD_WIDGET_UPDATED', targetType: 'dashboard_widget', targetId: widgetId,
        beforeValue: widget, afterValue: row,
        ipAddress: req.ip, userAgent: req.headers['user-agent'], sessionId: req.user.sessionId,
      }, tx);
      return row;
    });
    return updated;
  });

  // ─── DELETE WIDGET ─────────────────────────────────────
  app.delete('/:id/widgets/:widgetId', {
    schema: {
      tags: ['Dashboards'],
      summary: 'Remove widget',
      params: {
        type: 'object',
        properties: { id: { type: 'string', format: 'uuid' }, widgetId: { type: 'string', format: 'uuid' } },
        required: ['id', 'widgetId'],
      },
    },
    preHandler: [app.requirePermission('DASHBOARD_MANAGE')],
  }, async (req, reply) => {
    const { id, widgetId } = req.params as { id: string; widgetId: string };
    const widget = await prisma.dashboardWidget.findFirst({ where: { id: widgetId, dashboardId: id } });
    if (!widget) return reply.code(404).send({ error: 'Widget not found' });
    await prisma.$transaction(async (tx) => {
      await tx.dashboardWidget.delete({ where: { id: widgetId } });
      // DB-08 (security audit 2026-12-10): the delete BEFORE its audit row, so a
      // refused delete uses up no audit chain position (positions come from a
      // sequence; a rolled-back row left a gap verify-chain reports as a deletion).
      await auditLog({
        userId: req.user.username, userRole: req.user.role,
        action: 'DASHBOARD_WIDGET_DELETED', targetType: 'dashboard_widget', targetId: widgetId,
        beforeValue: widget, afterValue: { deleted: true },
        ipAddress: req.ip, userAgent: req.headers['user-agent'], sessionId: req.user.sessionId,
      }, tx);
    });
    return { success: true };
  });

  // ─── BATCH UPDATE WIDGET POSITIONS (drag-and-drop) ─────
  app.put('/:id/layout', {
    schema: {
      tags: ['Dashboards'],
      summary: 'Batch update widget positions after drag-and-drop',
      params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } }, required: ['id'] },
      body: {
        type: 'object',
        required: ['positions'],
        properties: {
          positions: {
            type: 'array',
            items: {
              type: 'object',
              required: ['widgetId', 'x', 'y', 'w', 'h'],
              properties: {
                widgetId: { type: 'string', format: 'uuid' },
                x: { type: 'integer' }, y: { type: 'integer' },
                w: { type: 'integer' }, h: { type: 'integer' },
              },
            },
          },
        },
      },
    },
    preHandler: [app.requirePermission('DASHBOARD_MANAGE')],
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { positions } = req.body as { positions: Array<{ widgetId: string; x: number; y: number; w: number; h: number }> };
    const dashboard = await prisma.dashboard.findFirst({ where: { id } });
    if (!dashboard) return reply.code(404).send({ error: 'Dashboard not found' });

    // D-OPS-1/2 (2026-10-22): the updates used to go by widget id alone, as
    // independent writes. A widget of ANOTHER dashboard was moved (and the audit
    // row filed under this one), and an unknown id answered 404 after the valid
    // widgets had already moved, with no audit row for what was written. Now
    // every id must belong to this dashboard, checked before anything is
    // written, and the moves + their audit row commit together or not at all.
    await prisma.$transaction(async (tx) => {
      const wanted = [...new Set(positions.map(p => p.widgetId))];
      const owned = await tx.dashboardWidget.findMany({ where: { id: { in: wanted }, dashboardId: id }, select: { id: true } });
      const ownedIds = new Set(owned.map(w => w.id));
      const foreign = wanted.filter(w => !ownedIds.has(w));
      if (foreign.length > 0) {
        throw new AppError(404, 'NOT_FOUND', `Widget(s) not on this dashboard: ${foreign.join(', ')}`, { widgetIds: foreign });
      }
      for (const p of positions) {
        await tx.dashboardWidget.update({
          where: { id: p.widgetId },
          data: { position: { x: p.x, y: p.y, w: p.w, h: p.h } },
        });
      }
      await auditLog({
        userId: req.user.username, userRole: req.user.role,
        action: 'DASHBOARD_LAYOUT_UPDATED', targetType: 'dashboard', targetId: id,
        afterValue: { positions },
        ipAddress: req.ip, userAgent: req.headers['user-agent'], sessionId: req.user.sessionId,
      }, tx);
    });
    return { success: true, updated: positions.length };
  });

  // ═══════════════════════════════════════════════════════
  // ASSIGNMENTS
  // ═══════════════════════════════════════════════════════

  // ─── ASSIGN DASHBOARD ──────────────────────────────────
  app.post('/:id/assign', {
    schema: {
      tags: ['Dashboards'],
      summary: 'Assign dashboard to user/org/role',
      params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } }, required: ['id'] },
      body: {
        type: 'object',
        required: ['assigneeType'],
        properties: {
          assigneeType: { type: 'string', enum: ['USER', 'ROLE'] },
          userId: { type: 'string', format: 'uuid' },
          roleValue: { type: 'string', minLength: 1 },
        },
        // D-OPS-6 (2026-10-22): an assignment matches by userId (USER) or by
        // roleValue (ROLE). Without the matching field it matches nobody, yet it
        // was stored and audited.
        allOf: [
          { if: { properties: { assigneeType: { const: 'USER' } } }, then: { required: ['userId'] } },
          { if: { properties: { assigneeType: { const: 'ROLE' } } }, then: { required: ['roleValue'] } },
        ],
      },
    },
    preHandler: [app.requirePermission('DASHBOARD_ASSIGN')],
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = req.body as any;

    // D-OPS-5 (2026-10-22): a missing or deleted dashboard is 404 like every
    // sibling handler (the insert used to fail on the foreign key: 400
    // DATA_CONSTRAINT). The assignee must exist too: user_id has no foreign key
    // and role_value is free text, so an unknown one stored a row matching nobody.
    const dashboard = await prisma.dashboard.findFirst({ where: { id, isActive: true } });
    if (!dashboard) return reply.code(404).send({ error: 'Dashboard not found' });
    if (body.assigneeType === 'USER' && !(await prisma.user.findUnique({ where: { id: body.userId }, select: { id: true } }))) {
      return reply.code(404).send({ error: 'User not found' });
    }
    if (body.assigneeType === 'ROLE' && !(await prisma.role.findUnique({ where: { name: body.roleValue }, select: { id: true } }))) {
      return reply.code(404).send({ error: 'Role not found' });
    }

    const assignment = await prisma.$transaction(async (tx) => {
      const created = await tx.dashboardAssignment.create({
        data: {
          dashboardId: id,
          assigneeType: body.assigneeType,
          userId: body.userId || null,
          roleValue: body.roleValue || null,
        },
      });
      await auditLog({
        userId: req.user.username, userRole: req.user.role,
        action: 'DASHBOARD_ASSIGNED', targetType: 'dashboard', targetId: id,
        afterValue: { assignmentId: created.id, assigneeType: created.assigneeType, userId: created.userId, roleValue: created.roleValue },
        ipAddress: req.ip, userAgent: req.headers['user-agent'], sessionId: req.user.sessionId,
      }, tx);
      return created;
    });

    return reply.code(201).send(assignment);
  });

  // ─── REMOVE ASSIGNMENT ─────────────────────────────────
  app.delete('/:dashboardId/assign/:assignmentId', {
    schema: {
      tags: ['Dashboards'],
      summary: 'Remove dashboard assignment',
      params: {
        type: 'object',
        properties: { dashboardId: { type: 'string' }, assignmentId: { type: 'string', format: 'uuid' } },
        required: ['dashboardId', 'assignmentId'],
      },
    },
    preHandler: [app.requirePermission('DASHBOARD_ASSIGN')],
  }, async (req, reply) => {
    const { dashboardId, assignmentId } = req.params as { dashboardId: string; assignmentId: string };
    // The dashboardId in the path is now honoured (it was ignored before).
    const assignment = await prisma.dashboardAssignment.findFirst({ where: { id: assignmentId, dashboardId } });
    if (!assignment) return reply.code(404).send({ error: 'Assignment not found' });
    await prisma.$transaction(async (tx) => {
      await tx.dashboardAssignment.delete({ where: { id: assignmentId } });
      // DB-08 (security audit 2026-12-10): the delete BEFORE its audit row, so a
      // refused delete uses up no audit chain position (positions come from a
      // sequence; a rolled-back row left a gap verify-chain reports as a deletion).
      await auditLog({
        userId: req.user.username, userRole: req.user.role,
        action: 'DASHBOARD_UNASSIGNED', targetType: 'dashboard', targetId: dashboardId,
        beforeValue: { assignmentId, assigneeType: assignment.assigneeType, userId: assignment.userId, roleValue: assignment.roleValue },
        afterValue: { removed: true },
        ipAddress: req.ip, userAgent: req.headers['user-agent'], sessionId: req.user.sessionId,
      }, tx);
    });
    return { success: true };
  });

  // ═══════════════════════════════════════════════════════
  // WIDGET DATA
  // ═══════════════════════════════════════════════════════

  // ─── GET WIDGET DATA ───────────────────────────────────
  app.get('/:id/data/:widgetId', {
    preHandler: [app.requirePermission('DASHBOARD_VIEW')],
    schema: {
      tags: ['Dashboards'],
      summary: 'Fetch data for a specific widget',
      params: {
        type: 'object',
        properties: { id: { type: 'string', format: 'uuid' }, widgetId: { type: 'string', format: 'uuid' } },
        required: ['id', 'widgetId'],
      },
    },
  }, async (req, reply) => {
    const { id, widgetId } = req.params as { id: string; widgetId: string };

    if (!(await canAccessDashboard(req, id))) {
      return reply.code(404).send({ error: 'Dashboard not found' });
    }

    const widget = await prisma.dashboardWidget.findFirst({ where: { id: widgetId, dashboardId: id } });
    if (!widget) return reply.code(404).send({ error: 'Widget not found' });

    const dataSource = widget.dataSource as any;
    const entityIds = dataSource?.entityIds || [];
    const telemetryKeys = dataSource?.telemetryKeys || [];

    if (entityIds.length === 0) {
      return { widgetId, data: [], message: 'No entity IDs configured' };
    }

    switch (widget.widgetType) {
      case 'value_card':
      case 'gauge':
      case 'status_indicator':
      case 'timeseries_chart': {
        // Telemetry source removed with data-ingestion removal (Phase 7); the
        // latest_telemetry cache table was dropped 2026-07-01. These widgets now
        // return empty.
        return { widgetId, widgetType: widget.widgetType, data: [] };
      }

      case 'entity_table': {
        const entities = await prisma.assetInstance.findMany({
          where: { id: { in: entityIds }, isActive: true },
          select: { id: true, name: true, status: true, attributes: true, templateId: true },
        });
        return { widgetId, widgetType: 'entity_table', data: entities };
      }

      default:
        return { widgetId, widgetType: widget.widgetType, data: [], message: 'Widget type data fetch not implemented' };
    }
  });

  // ─── WIDGET TYPES ──────────────────────────────────────
  app.get('/widget-types', {
    schema: {
      tags: ['Dashboards'],
      summary: 'List available widget types',
    },
  }, async () => {
    return [
      { type: 'timeseries_chart', label: 'Time Series Chart', icon: 'line-chart', description: 'Line/bar/area chart for telemetry history', category: 'Charts' },
      { type: 'gauge', label: 'Gauge', icon: 'gauge', description: 'Radial gauge for single telemetry value', category: 'Charts' },
      { type: 'value_card', label: 'Value Card', icon: 'hash', description: 'Display latest telemetry value', category: 'Cards' },
      { type: 'entity_table', label: 'Entity Table', icon: 'table', description: 'Entity list with attributes', category: 'Tables' },
      { type: 'status_indicator', label: 'Status Indicator', icon: 'circle', description: 'Online/offline LED indicator', category: 'Indicators' },
      { type: 'scada_symbol', label: 'SCADA Symbol', icon: 'cpu', description: 'SVG with telemetry data binding', category: 'SCADA' },
      { type: 'map', label: 'Map', icon: 'map-pin', description: 'Device location map', category: 'Maps' },
      { type: 'html_widget', label: 'Custom HTML', icon: 'code', description: 'Custom HTML/JS widget', category: 'Advanced' },
      { type: 'image', label: 'Image', icon: 'image', description: 'Static or dynamic image', category: 'Media' },
    ];
  });
}
