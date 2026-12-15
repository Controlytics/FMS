/**
 * SEC-06 (security audit 2026-12-10; operator "Fix it" 2026-12-14, DECISIONS #67).
 *
 * The generic instance routes (POST / PUT / DELETE /api/assets/instances) serve
 * every kind of record, so their preHandler accepts the filter permissions AND
 * the Block / Area / AHU permissions. Before this check nothing compared the two:
 * "Delete Filters" alone could delete a whole AHU (and every filter under it)
 * through the API, "Create Filters" could create a Block, and the hierarchy
 * permissions could create or delete a filter. The web never did this (each
 * button follows its own toggle); the API did.
 *
 * The rule, read from the RECORD's kind:
 *   - FILTER       → the broad ASSET_* or the filter permission;
 *   - any other    → the broad ASSET_* or the Block / Area / AHU permission.
 * "Any other", never a fixed BLOCK / AREA / AHU list: template kinds are an
 * administrator-editable lookup, and a new kind must not fall through with no
 * rule. ASSET_* stays an alternative, as on the typed filter routes
 * (hierarchy/routes.ts).
 *
 * Same answer and same rules as the rbac decorators (SUPER_ADMIN passes;
 * `hasEffectivePermission`, never `includes`). Callers run it BEFORE the AHU
 * gate and the signature (D03-09): a refused caller is asked for no password,
 * gets no REAUTH_* row and learns nothing about the record's state.
 */
import { hasEffectivePermission } from '@digilog/shared';
import { getRolePerms } from '../../plugins/rbac.js';
import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../lib/errors.js';

export type InstanceWrite = 'create' | 'update' | 'delete';

const KIND_PERMISSIONS: Record<InstanceWrite, { filter: readonly string[]; structure: readonly string[] }> = {
  create: { filter: ['ASSET_CREATE', 'FILTER_CREATE'], structure: ['ASSET_CREATE', 'FILTER_HIERARCHY_CREATE'] },
  update: { filter: ['ASSET_UPDATE', 'FILTER_EDIT'], structure: ['ASSET_UPDATE', 'FILTER_HIERARCHY_EDIT'] },
  delete: { filter: ['ASSET_DELETE', 'FILTER_DELETE'], structure: ['ASSET_DELETE', 'FILTER_HIERARCHY_DELETE'] },
};

/** The permissions that allow `write` on a record of `kind` (any one is enough). */
export function permissionsForKind(write: InstanceWrite, kind: string): readonly string[] {
  return kind === 'FILTER' ? KIND_PERMISSIONS[write].filter : KIND_PERMISSIONS[write].structure;
}

/** The kind a create would make; null when the template does not exist (the create's own 400 answers). */
export async function kindOfTemplate(templateId: string): Promise<string | null> {
  const t = await prisma.assetTemplate.findUnique({ where: { id: templateId }, select: { templateKind: true } });
  return t?.templateKind ?? null;
}

/** The kind of an existing record; null when it does not exist (the route's own 404 answers). */
export async function kindOfInstance(id: string): Promise<string | null> {
  const row = await prisma.assetInstance.findUnique({ where: { id }, select: { template: { select: { templateKind: true } } } });
  return row?.template?.templateKind ?? null;
}

/**
 * 403 FORBIDDEN unless the caller's role may do `write` on a record of `kind`.
 * `kind` null = unknown record: nothing to check here.
 */
export async function assertKindPermission(role: string | undefined, write: InstanceWrite, kind: string | null): Promise<void> {
  if (kind === null) return;
  if (role === 'SUPER_ADMIN') return;
  const required = permissionsForKind(write, kind);
  const perms = role ? await getRolePerms(role) : [];
  if (required.some((p) => hasEffectivePermission(perms, p))) return;
  // The rbac decorators' answer: no permission names on a customer machine.
  throw new AppError(403, 'FORBIDDEN', 'Insufficient permissions',
    process.env.NODE_ENV === 'production' ? undefined : { requiredPermissions: [...required], kind, yourRole: role });
}
