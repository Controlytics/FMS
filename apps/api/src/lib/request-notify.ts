/**
 * In-app notifications for the two request workflows added 2026-12-01 (operator:
 * "AHU" ON/OFF requests and "FCR" Filter Cleaning Requests): the approver roles
 * are told when a request is raised, the requester when it is decided.
 *
 * Best-effort by design, like every other workflow notice (block change, report
 * review, stage approval): the request row and its audit row are the record; a
 * failed notification is logged and never fails or rolls back the write. Call
 * these AFTER the write has committed.
 *
 * Addressing follows the notifications table: `forRole` is a role name,
 * `forUserId` a USERNAME. An empty approver list means Super Admin only (the
 * workflow config rule: empty lists = Super Admin only).
 *
 * Column limits: notifications.title varchar(200), message varchar(1000). A
 * 2000-character remark would otherwise fail the insert and lose the notice.
 */
import { createNotification } from '../modules/notifications/notification.service.js';
import { getLogger } from './logger.js';

const log = getLogger('request-notify', 'services');

export type RequestModule = 'AHU_STATE' | 'FCR';

const TITLE_MAX = 200;
const MESSAGE_MAX = 1000;
const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** The roles to notify: the configured approver roles, or SUPER_ADMIN when none is configured. */
export function approverRolesToNotify(approverRoles: readonly string[]): string[] {
  const roles = [...new Set(approverRoles.map((r) => String(r ?? '').trim()).filter(Boolean))];
  return roles.length ? roles : ['SUPER_ADMIN'];
}

/** A request was raised: one in-app notification per approver role. */
export async function notifyRequestRaised(o: {
  module: RequestModule;
  approverRoles: readonly string[];
  title: string;
  message: string;
  metadata: Record<string, unknown>;
  createdBy: string;
}): Promise<void> {
  const title = clip(o.title, TITLE_MAX);
  const message = clip(o.message, MESSAGE_MAX);
  for (const role of approverRolesToNotify(o.approverRoles)) {
    try {
      await createNotification({
        type: o.module === 'FCR' ? 'FCR_REQUESTED' : 'AHU_STATE_REQUESTED',
        title, message, forRole: role, metadata: { ...o.metadata, module: o.module }, createdBy: o.createdBy,
      });
    } catch (err) {
      log.error({ err, module: o.module, role }, 'Request notification to the approver role failed');
    }
  }
}

/** A request was decided: one in-app notification to the requester (by username). */
export async function notifyRequestDecided(o: {
  module: RequestModule;
  decision: 'APPROVED' | 'REJECTED';
  requesterUsername: string;
  title: string;
  message: string;
  metadata: Record<string, unknown>;
  createdBy: string;
}): Promise<void> {
  if (!o.requesterUsername) return;
  try {
    await createNotification({
      type: o.module === 'FCR'
        ? (o.decision === 'APPROVED' ? 'FCR_APPROVED' : 'FCR_REJECTED')
        : (o.decision === 'APPROVED' ? 'AHU_STATE_APPROVED' : 'AHU_STATE_REJECTED'),
      title: clip(o.title, TITLE_MAX),
      message: clip(o.message, MESSAGE_MAX),
      forUserId: o.requesterUsername,
      metadata: { ...o.metadata, module: o.module, decision: o.decision },
      createdBy: o.createdBy,
    });
  } catch (err) {
    log.error({ err, module: o.module, requester: o.requesterUsername }, 'Request decision notification to the requester failed');
  }
}
