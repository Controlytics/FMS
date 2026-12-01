/**
 * Who may raise and who may decide a Filter Cleaning Request (2026-12-01).
 *
 * Two layers, as for block change: the PERMISSION (FCR_REQUEST / FCR_APPROVE,
 * granted per role on Roles & Access) opens the route; the `fcr-approval`
 * config (Config → Role Assignments, Super Admin only) names WHICH roles may
 * request and which may approve. An empty list means Super Admin only; a Super
 * Admin always passes. The config is read by the ONE reader shared with the AHU
 * ON/OFF workflow (config/request-approval-config.ts).
 */
import { AppError } from '../../lib/errors.js';
import { getFcrApprovalConfig, roleMayAct, type FcrApprovalConfig } from '../config/request-approval-config.js';
import type { RequestContext } from '../../types/context.js';

export { getFcrApprovalConfig, type FcrApprovalConfig };

/** 403 FORBIDDEN_ROLE unless the caller's role is configured for `step` (Super Admin always may). */
export function assertFcrRole(ctx: Pick<RequestContext, 'userRole'>, cfg: FcrApprovalConfig, step: 'request' | 'approve'): void {
  if (roleMayAct(cfg, ctx.userRole, step)) return;
  const allowed = step === 'request' ? cfg.requestRoles : cfg.approveRoles;
  const who = allowed.length ? allowed.map((r) => `"${r}"`).join(' or ') : 'Super Admin';
  const verb = step === 'request' ? 'raise' : 'approve or reject';
  throw new AppError(403, 'FORBIDDEN_ROLE', `Only ${who} can ${verb} filter cleaning requests (Config → Role Assignments → FCR).`);
}
