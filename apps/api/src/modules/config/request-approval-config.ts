/**
 * The ONE reader of the two request/approve role configs (2026-12-01,
 * tasks/AHU-ONOFF-AND-FCR-PLAN.md):
 *
 *   system_config['ahu-state-approval'] = { requestRoles, approveRoles, midCleaningOnPolicy }
 *   system_config['fcr-approval']       = { requestRoles, approveRoles }
 *
 * Both are edited on Config → Role Assignments (Super Admin only; defs in
 * defs/ahu-state-approval.def.ts and defs/fcr-approval.def.ts) and served to
 * every signed-in user by GET /api/config/<key>/current
 * (static-routes/request-approval.routes.ts), so the page and the services can
 * never read them differently.
 *
 * Rules, the same for both:
 *  - an absent row, an absent key or an empty list = NO role → Super Admin only;
 *  - role names are trimmed and de-duplicated (normalizeRoles, the PM helper);
 *    a single string (an older single-select save) is read as a one-role list;
 *  - midCleaningOnPolicy is 'FREEZE' only when stored exactly so; anything else
 *    (absent, blank, unknown) is the safe default 'REFUSE'.
 */
import { prisma } from '../../lib/prisma.js';
import { normalizeRoles } from '../pm-schedules/pm-workflow.js';

export const AHU_STATE_APPROVAL_KEY = 'ahu-state-approval';
export const FCR_APPROVAL_KEY = 'fcr-approval';

export type MidCleaningOnPolicy = 'REFUSE' | 'FREEZE';

export interface RequestApprovalRoles {
  requestRoles: string[];
  approveRoles: string[];
}

export interface AhuStateApprovalConfig extends RequestApprovalRoles {
  midCleaningOnPolicy: MidCleaningOnPolicy;
}

export type FcrApprovalConfig = RequestApprovalRoles;

function roleList(x: unknown): string[] {
  return x == null || x === '' ? [] : normalizeRoles(x);
}

async function readValue(key: string): Promise<Record<string, unknown>> {
  const row = await prisma.systemConfig.findUnique({ where: { configKey: key } });
  const v = row?.configValue;
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** Pure: a stored ahu-state-approval value → the config every caller sees. */
export function parseAhuStateApprovalConfig(v: Record<string, unknown>): AhuStateApprovalConfig {
  return {
    requestRoles: roleList(v.requestRoles),
    approveRoles: roleList(v.approveRoles),
    midCleaningOnPolicy: v.midCleaningOnPolicy === 'FREEZE' ? 'FREEZE' : 'REFUSE',
  };
}

/** Pure: a stored fcr-approval value → the config every caller sees. */
export function parseFcrApprovalConfig(v: Record<string, unknown>): FcrApprovalConfig {
  return { requestRoles: roleList(v.requestRoles), approveRoles: roleList(v.approveRoles) };
}

export async function getAhuStateApprovalConfig(): Promise<AhuStateApprovalConfig> {
  return parseAhuStateApprovalConfig(await readValue(AHU_STATE_APPROVAL_KEY));
}

export async function getFcrApprovalConfig(): Promise<FcrApprovalConfig> {
  return parseFcrApprovalConfig(await readValue(FCR_APPROVAL_KEY));
}

/**
 * Whether `role` may perform `step` under `cfg`. A Super Admin always may; any
 * other role must be listed (an empty list therefore means Super Admin only).
 * Pure, so a page, a route and a test all ask the same question.
 */
export function roleMayAct(cfg: RequestApprovalRoles, role: string | null | undefined, step: 'request' | 'approve'): boolean {
  if (role === 'SUPER_ADMIN') return true;
  if (!role) return false;
  return (step === 'request' ? cfg.requestRoles : cfg.approveRoles).includes(role);
}
