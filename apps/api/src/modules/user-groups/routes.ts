/**
 * User Groups Routes — CRUD for user groups and membership management.
 */
import { type FastifyInstance } from 'fastify';
import { prisma } from '../../lib/prisma.js';
import { buildContext } from '../../lib/build-context.js';
import { auditLog } from '../../lib/audit.js';
import { NotFoundError } from '../../lib/errors.js';
import { enforceReauth } from '../../lib/reauth-check.js';


// Every id here is a uuid column. The params / members schemas say so (D-AUTH-4,
// 2026-10-22): without `format: 'uuid'` a malformed id reached Prisma and came
// back as 400 DATA_CONSTRAINT plus an ERROR-level "Unmapped Prisma error" line.
// WAPT-06 (2026-12-16, operator: "super admin only", DECISIONS #85): SUPER_ADMIN only, like its page
// (main.tsx RequireRole roles={['SUPER_ADMIN']}). It was CONFIG_READ / CONFIG_UPDATE, which ADMIN holds, so an ADMIN
// could change or switch off these rules / groups and read every delivery log through the API.
export default async function userGroupRoutes(app: FastifyInstance) {

  // GET /api/user-groups — list all groups with member count
  app.get('/', {
    preHandler: [app.requireSuperAdmin()],
    schema: { tags: ['User Groups'], summary: 'List user groups' },
  }, async (req) => {
    const groups = await prisma.userGroup.findMany({
      include: { _count: { select: { members: true } } },
      orderBy: { name: 'asc' },
    });
    return groups.map(g => ({
      ...g,
      memberCount: g._count.members,
      _count: undefined,
    }));
  });

  // POST /api/user-groups — create group
  app.post('/', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['User Groups'],
      summary: 'Create user group',
      body: {
        type: 'object',
        required: ['name'],
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 100 },
          description: { type: 'string', maxLength: 500 },
        },
      },
    },
  }, async (req, reply) => {
    const { ok: reauthOk } = await enforceReauth('MANAGE_USER_GROUPS', req, reply);
    if (!reauthOk) return;
    const { name, description } = req.body as { name: string; description?: string };
    const ctx = buildContext(req);
    // The group and its audit row commit together or not at all (2026-12-03).
    const group = await prisma.$transaction(async (tx) => {
      const created = await tx.userGroup.create({
        data: { name, description, createdBy: ctx.userId },
      });
      await auditLog({ action: 'USER_GROUP_CREATED', targetType: 'UserGroup', targetId: created.id, afterValue: { name }, userId: ctx.userId, userRole: ctx.userRole }, tx);
      return created;
    });
    return group;
  });

  // PUT /api/user-groups/:id — update group
  app.put('/:id', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['User Groups'],
      summary: 'Update user group',
      params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } }, required: ['id'] },
      body: {
        type: 'object',
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 100 },
          description: { type: 'string', maxLength: 500 },
          isActive: { type: 'boolean' },
        },
        // The handler does `data: body`, so any key the client sends reaches
        // Prisma. AJV's removeAdditional only strips unknown keys when the schema
        // declares this — without it createdBy/createdAt were writable and the
        // row's provenance could be rewritten.
        additionalProperties: false,
      },
    },
  }, async (req, reply) => {
    const { ok: reauthOk } = await enforceReauth('MANAGE_USER_GROUPS', req, reply);
    if (!reauthOk) return;
    const { id } = req.params as { id: string };
    const body = req.body as Record<string, unknown>;
    const existing = await prisma.userGroup.findUnique({ where: { id } });
    if (!existing) throw new NotFoundError('User group not found');

    const ctx = buildContext(req);
    // The change and its audit row commit together or not at all (2026-12-03).
    const group = await prisma.$transaction(async (tx) => {
      const updated = await tx.userGroup.update({ where: { id }, data: body as any });
      await auditLog({
        action: 'USER_GROUP_UPDATED', targetType: 'UserGroup', targetId: id,
        beforeValue: { name: existing.name, description: existing.description, isActive: existing.isActive },
        afterValue: { name: updated.name, description: updated.description, isActive: updated.isActive },
        signatureMeaning: `User group "${updated.name}" updated`,
        userId: ctx.userId, userRole: ctx.userRole,
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      }, tx);
      return updated;
    });
    return group;
  });

  // DELETE /api/user-groups/:id
  app.delete('/:id', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['User Groups'],
      summary: 'Delete user group',
      params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } }, required: ['id'] },
    },
  }, async (req, reply) => {
    const { ok: reauthOk } = await enforceReauth('MANAGE_USER_GROUPS', req, reply);
    if (!reauthOk) return;
    const { id } = req.params as { id: string };
    const existing = await prisma.userGroup.findUnique({
      where: { id },
      include: { members: { select: { userId: true } } },
    });
    if (!existing) throw new NotFoundError('User group not found');

    // Physical delete (members cascade) — capture the membership, since losing it
    // is what silently stops those users' notifications.
    const ctx = buildContext(req);
    await prisma.$transaction(async (tx) => {
      await tx.userGroup.delete({ where: { id } });
      // DB-08 (security audit 2026-12-10): the delete BEFORE its audit row, so a
      // refused delete uses up no audit chain position (positions come from a
      // sequence; a rolled-back row left a gap verify-chain reports as a deletion).
      await auditLog({
        action: 'USER_GROUP_DELETED', targetType: 'UserGroup', targetId: id,
        beforeValue: {
          name: existing.name, description: existing.description, isActive: existing.isActive,
          memberCount: existing.members.length,
          memberUserIds: existing.members.map((m) => m.userId),
        },
        signatureMeaning: `User group "${existing.name}" and its ${existing.members.length} membership(s) permanently deleted`,
        userId: ctx.userId, userRole: ctx.userRole,
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      }, tx);
    });
    return { success: true };
  });

  // GET /api/user-groups/:id/members — list group members
  app.get('/:id/members', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['User Groups'],
      summary: 'List group members',
      params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } }, required: ['id'] },
    },
  }, async (req) => {
    const { id } = req.params as { id: string };
    const members = await prisma.userGroupMember.findMany({
      where: { groupId: id },
      orderBy: { createdAt: 'asc' },
    });
    // Fetch user details
    const userIds = members.map(m => m.userId);
    const users = await prisma.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true, username: true, fullName: true, email: true, role: true, status: true },
    });
    const userMap = new Map(users.map(u => [u.id, u]));
    // Audit 2026-09-24 (F12): same SUPER_ADMIN hiding as the user list.
    const callerRole = req.user.role;
    return members
      .filter((m) => callerRole === 'SUPER_ADMIN' || userMap.get(m.userId)?.role !== 'SUPER_ADMIN')
      .map(m => ({
        id: m.id,
        userId: m.userId,
        createdAt: m.createdAt,
        user: userMap.get(m.userId) ?? null,
      }));
  });

  // POST /api/user-groups/:id/members — add users to group
  app.post('/:id/members', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['User Groups'],
      summary: 'Add users to group',
      params: { type: 'object', properties: { id: { type: 'string', format: 'uuid' } }, required: ['id'] },
      body: {
        type: 'object',
        required: ['userIds'],
        properties: { userIds: { type: 'array', items: { type: 'string', format: 'uuid' } } },
      },
    },
  }, async (req, reply) => {
    const { ok: reauthOk } = await enforceReauth('MANAGE_USER_GROUPS', req, reply);
    if (!reauthOk) return;
    const { id } = req.params as { id: string };
    const { userIds } = req.body as { userIds: string[] };
    const group = await prisma.userGroup.findUnique({ where: { id } });
    if (!group) throw new NotFoundError('User group not found');

    // D-AUTH-5 (2026-10-22): user_group_members.user_id has no foreign key, so an
    // id that is no user was stored, audited as "added" and resolved as a
    // notification recipient that does not exist. Refuse the whole request,
    // naming every unknown id, before anything is written.
    const requested = [...new Set(userIds)];
    const known = await prisma.user.findMany({ where: { id: { in: requested } }, select: { id: true } });
    const knownIds = new Set(known.map((u) => u.id));
    const unknown = requested.filter((u) => !knownIds.has(u));
    if (unknown.length > 0) throw new NotFoundError(`User not found: ${unknown.join(', ')}`);

    const data = userIds.map(userId => ({ groupId: id, userId }));
    // Membership resolves notification recipients (notification-dispatcher.ts),
    // so adding a member changes who gets alerted. The insert and its audit row
    // commit together or not at all (2026-12-03).
    const ctx = buildContext(req);
    const result = await prisma.$transaction(async (tx) => {
      const inserted = await tx.userGroupMember.createMany({ data, skipDuplicates: true });
      await auditLog({
        action: 'USER_GROUP_MEMBERS_ADDED', targetType: 'UserGroup', targetId: id,
        afterValue: { groupName: group.name, requestedUserIds: userIds, addedCount: inserted.count },
        signatureMeaning: `${inserted.count} member(s) added to user group "${group.name}"`,
        userId: ctx.userId, userRole: ctx.userRole,
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      }, tx);
      return inserted;
    });
    // `added` reports rows actually inserted; skipDuplicates means a re-add of an
    // existing member is not a new row.
    return { success: true, added: result.count };
  });

  // DELETE /api/user-groups/:id/members/:userId — remove user from group
  app.delete('/:id/members/:userId', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['User Groups'],
      summary: 'Remove user from group',
      params: {
        type: 'object',
        properties: { id: { type: 'string', format: 'uuid' }, userId: { type: 'string', format: 'uuid' } },
        required: ['id', 'userId'],
      },
    },
  }, async (req, reply) => {
    const { ok: reauthOk } = await enforceReauth('MANAGE_USER_GROUPS', req, reply);
    if (!reauthOk) return;
    const { id, userId } = req.params as { id: string; userId: string };
    const group = await prisma.userGroup.findUnique({ where: { id } });
    if (!group) throw new NotFoundError('User group not found');
    // A removal that removes nothing must not be audited as one. Membership, not
    // the user row, is checked: a member whose user was deleted must stay removable.
    const membership = await prisma.userGroupMember.findUnique({ where: { groupId_userId: { groupId: id, userId } } });
    if (!membership) throw new NotFoundError('User is not a member of this group');

    // Removing a QA user from a group silently stops their alerts — audited
    // inside the tx so the removal can't commit unrecorded.
    const ctx = buildContext(req);
    await prisma.$transaction(async (tx) => {
      await tx.userGroupMember.deleteMany({ where: { groupId: id, userId } });
      // DB-08 (security audit 2026-12-10): the delete BEFORE its audit row, so a
      // refused delete uses up no audit chain position (positions come from a
      // sequence; a rolled-back row left a gap verify-chain reports as a deletion).
      await auditLog({
        action: 'USER_GROUP_MEMBER_REMOVED', targetType: 'UserGroup', targetId: id,
        beforeValue: { groupName: group.name, userId },
        signatureMeaning: `Member removed from user group "${group.name}" — they no longer receive its notifications`,
        userId: ctx.userId, userRole: ctx.userRole,
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      }, tx);
    });
    return { success: true };
  });
}
