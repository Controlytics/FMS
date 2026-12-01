/**
 * PM Schedule 3-step workflow helpers: config-driven role gates + QNN generation.
 *
 * The workflow config lives in system_config['pm-schedule-approval'] (surfaced on
 * Config → "PM Schedule Workflow"):
 *   { workflowEnabled, uploadRole, reviewRole, approvalRole }
 * When workflowEnabled, an uploaded entry must pass review (PENDING_REVIEW →
 * PENDING_APPROVAL) and then approval (→ APPROVED) before it generates tasks.
 *
 * QNN = Quality Notification Number (QN-YYYY-000001, from the qnn_seq sequence),
 * generated for every workflow action and recorded in quality_notifications.
 */
import { randomUUID } from 'node:crypto';
import type { RequestContext } from '../../types/context.js';
import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../lib/errors.js';
import { createNotification } from '../notifications/notification.service.js';
import { formatConfiguredDateTime } from '../../lib/format-datetime.js';

export interface PmWorkflowConfig {
  workflowEnabled: boolean;
  /** Roles allowed to upload. MANY roles since 2026-09-04 (T2 of the role-privileges
   *  alignment): the operator's document grants PM + Replacement upload to Supervisor
   *  AND Shift Officer, and a single-role select could not express that. Empty = anyone
   *  with the route permission. */
  uploadRole: string[];
  reviewRole: string;
  approvalRole: string;
}

/**
 * Normalise a configured role setting to a list. Accepts the legacy single-role
 * string (every install before 2026-09-04 stored one), an array from the
 * multiselect editor, or nothing. Blank / non-string entries are dropped.
 */
export function normalizeRoles(v: unknown): string[] {
  const list = Array.isArray(v) ? v : [v];
  const out: string[] = [];
  for (const x of list) {
    const s = (x ?? '').toString().trim();
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

export async function getPmWorkflowConfig(): Promise<PmWorkflowConfig> {
  const cfg = await prisma.systemConfig.findUnique({ where: { configKey: 'pm-schedule-approval' } });
  const v = (cfg?.configValue as any) ?? {};
  return {
    workflowEnabled: v.workflowEnabled === true, // default OFF until review UI ships
    uploadRole: normalizeRoles(v.uploadRole),
    reviewRole: (v.reviewRole ?? '').toString().trim(),
    approvalRole: (v.approvalRole ?? '').toString().trim(),
  };
}

/**
 * Replacement Schedule shares the SHAPE of the PM workflow config but has its
 * own `replacement-schedule-approval` key (set on the Role Assignments page).
 * Each field falls back to the PM setting when blank/unset so existing installs
 * — which used the shared PM config before 2026-06-11 — keep their exact
 * behaviour until an admin sets a Replacement-specific role. A blank role means
 * "inherit PM"; a non-blank role overrides. `workflowEnabled` inherits the PM
 * toggle until explicitly set here (the RS def intentionally seeds no default).
 */
export async function getReplacementWorkflowConfig(): Promise<PmWorkflowConfig> {
  const pm = await getPmWorkflowConfig();
  const cfg = await prisma.systemConfig.findUnique({ where: { configKey: 'replacement-schedule-approval' } });
  const v = (cfg?.configValue as any) ?? {};
  const roleOrInherit = (rs: unknown, pmRole: string) => {
    const s = (rs ?? '').toString().trim();
    return s || pmRole;
  };
  return {
    workflowEnabled: typeof v.workflowEnabled === 'boolean' ? v.workflowEnabled : pm.workflowEnabled,
    uploadRole: normalizeRoles(v.uploadRole).length ? normalizeRoles(v.uploadRole) : pm.uploadRole,
    reviewRole: roleOrInherit(v.reviewRole, pm.reviewRole),
    approvalRole: roleOrInherit(v.approvalRole, pm.approvalRole),
  };
}

/**
 * Role gate for a workflow step. SUPER_ADMIN always passes; an unset configured
 * role means "anyone with the route permission" (no extra role restriction).
 */
export function assertPmRole(userRole: string | undefined, configuredRole: string | string[], actionLabel: string, subject = 'PM schedules') {
  if (userRole === 'SUPER_ADMIN') return;
  const allowed = normalizeRoles(configuredRole);
  if (allowed.length === 0) return;
  if (!userRole || !allowed.includes(userRole)) {
    const who = allowed.map(r => `"${r}"`).join(' or ');
    throw new AppError(403, 'FORBIDDEN_ROLE', `Only users with role ${who} can ${actionLabel} ${subject}`);
  }
}

/** Workflow actions that generate a QNN (PM, replacement schedules, filters). */
export type QnnAction = 'UPLOAD' | 'REVIEW' | 'APPROVE' | 'REJECT' | 'RESUBMIT' | 'EDIT';

/**
 * Generate the next QNN (QN-YYYY-000001) and record it in quality_notifications.
 * Returns the QNN string. Phase 6 turns these into Notification-center entries.
 */
// Human label for each action (clear past-tense wording in the notification).
const ACTION_LABEL: Record<QnnAction, string> = {
  UPLOAD: 'Uploaded', REVIEW: 'Reviewed', APPROVE: 'Approved',
  REJECT: 'Rejected', RESUBMIT: 'Resubmitted', EDIT: 'Modified',
};

/**
 * Batch tagging for QNNs minted by ONE bulk action (2026-09-02, operator request).
 *
 * A bulk upload / review / approve / reject mints one notification per AHU-visit,
 * which is what makes every record visible — but nothing tied those rows back to
 * the single action that produced them, so an operator could not tell which AHUs
 * one bulk approval had covered.
 *
 * The reference is carried in the message text rather than a new column: it needs
 * no migration, and `quality_notifications` rows are a §11 record whose shape is
 * better left alone for a display concern. It is greppable, so filtering the QNN
 * list by the reference returns exactly that action's AHUs.
 */
export function newQnnBatchRef(): string {
  return 'B-' + randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase();
}

/** Longest AHU list a batch tag will carry before it starts summarising. The
 *  message column is varchar(1000) and the tag is appended to text that already
 *  names the row's own AHU and month, so the list gets a bounded slice of it. */
const BATCH_AHU_BUDGET = 220;

/**
 * ` Batch B-3F7A2C: 3 of 15 (AHU-88, AHU-90, AHU-024).`, or '' when the action
 * covered a single entry — a one-entry action is not a bulk action and tagging
 * it would be noise. (2026-10-24: was the bracketed code
 * ` [batch B-3F7A2C, 3 of 15 across …]`; the page rewords old rows.)
 *
 * The AHUs are NAMED, not counted (operator request 2026-09-02): a count tells
 * you how wide the action was, but not which units it touched, and "which AHUs
 * did that bulk approval cover" is the question actually being asked. The entry
 * count stays alongside because the two differ — one AHU holds many visits in a
 * year, so "3 of 15" is visits while the list is units.
 *
 * The list is dropped when the batch touches ONE AHU: every row already names it,
 * so repeating it would be noise. A very wide batch is truncated with "+N more"
 * rather than allowed to crowd out the message it is appended to — the batch
 * reference remains the complete answer, since filtering on it returns every row
 * and therefore every AHU.
 */
export function qnnBatchTag(ref: string | null, index: number, total: number, ahuNames?: string[]): string {
  if (!ref || total <= 1) return '';
  const names = [...new Set((ahuNames ?? []).filter(Boolean))];
  let across = '';
  if (names.length > 1) {
    let shown = names.length;
    while (shown > 1 && names.slice(0, shown).join(', ').length > BATCH_AHU_BUDGET) shown--;
    const hidden = names.length - shown;
    across = ` (${names.slice(0, shown).join(', ')}${hidden > 0 ? `, +${hidden} more` : ''})`;
  }
  return ` Batch ${ref}: ${index} of ${total}${across}.`;
}

/**
 * quality_notifications.message is varchar(1000). A message carries the
 * decider's remarks (up to REMARK_MAX = 2000 characters, 2026-12-01), and the
 * workflow writes entry → QNN → audit row without one transaction, so an
 * overlong message used to fail the insert AFTER the entry was already
 * decided: decided, with no audit row. The message is a notification; the full
 * remarks stay on the entry and in the audit row's `reason`.
 */
export const QNN_MESSAGE_MAX = 1000;
export function clipQnnMessage(message: string | null | undefined): string | null {
  if (message == null) return null;
  return message.length > QNN_MESSAGE_MAX ? `${message.slice(0, QNN_MESSAGE_MAX - 1)}…` : message;
}

export async function generateQnn(
  action: QnnAction,
  opts: {
    pmScheduleEntryId?: string | null; scheduleId?: string | null; ahuName?: string | null; message?: string | null; subject?: string;
    /** The filter a filter-workflow QNN is about (assets/filter-qnn.ts); carried in the notification metadata. */
    filterId?: string | null;
    /**
     * Whose review / approval roles the notification is tagged for. Absent = the PM
     * workflow (unchanged). Replacement schedules and filters pass their OWN
     * workflow's roles (2026-10-24): replacement QNNs used to be tagged with PM's
     * roles even when the replacement workflow names different ones.
     */
    route?: { reviewRole?: string | null; approvalRole?: string | null };
  },
  ctx: RequestContext,
): Promise<string> {
  const rows = await prisma.$queryRaw<{ seq: bigint }[]>`SELECT nextval('qnn_seq') AS seq`;
  const seq = Number(rows?.[0]?.seq ?? 0);
  const year = new Date().getFullYear();
  const qnn = `QN-${year}-${String(seq).padStart(6, '0')}`;
  const subject = opts.subject ?? 'PM Schedule';
  const who = ctx.userId ?? 'unknown';
  const nowDate = new Date();
  const whenIso = nowDate.toISOString();
  // Human-facing timestamp honours the Date/Time config (IST by default), not UTC.
  const when = await formatConfiguredDateTime(nowDate);

  await prisma.qualityNotification.create({
    data: {
      qnn,
      action,
      pmScheduleEntryId: opts.pmScheduleEntryId ?? null,
      scheduleId: opts.scheduleId ?? null,
      ahuName: opts.ahuName ?? null,
      message: clipQnnMessage(opts.message),
      performedBy: ctx.userSub ?? null,
      performedByName: ctx.userId ?? null,
    },
  });

  // Surface the QNN in the Notifications center with the FULL detail line:
  // QNN · subject · action · target · who (user id + role) · when.
  const cfg = opts.route ?? await getPmWorkflowConfig();
  let forRole: string | null = null;
  // Actions that (re-)enter the workflow at the review step route to the
  // reviewer (or the approver when there is no review step). EDIT covers an
  // overwrite/pending-edit; RESUBMIT covers a rejected entry sent back in
  // (2026-07-16: EDIT/RESUBMIT previously fell through unrouted, so their QNN
  // generated but never reached a role's notifications).
  if (action === 'UPLOAD' || action === 'EDIT' || action === 'RESUBMIT') forRole = cfg.reviewRole || cfg.approvalRole || null;
  else if (action === 'REVIEW') forRole = cfg.approvalRole || null;
  const detail = [
    `QNN: ${qnn}`,
    `Action: ${ACTION_LABEL[action] ?? action} (${action})`,
    opts.ahuName ? `AHU: ${opts.ahuName}` : null,
    opts.message ? `Details: ${opts.message}` : null,
    `By: ${who}${ctx.userRole ? ` (${ctx.userRole})` : ''}`,
    `On: ${when}`,
  ].filter(Boolean).join('\n');
  try {
    await createNotification({
      type: 'PM_SCHEDULE_QNN',
      title: `${qnn} · ${subject} ${ACTION_LABEL[action] ?? action} · by ${who}`,
      message: detail.slice(0, 1000),
      forRole: forRole || undefined,
      metadata: { qnn, action, subject, pmScheduleEntryId: opts.pmScheduleEntryId ?? null, scheduleId: opts.scheduleId ?? null, ...(opts.filterId ? { filterId: opts.filterId } : {}), ahuName: opts.ahuName ?? null, performedBy: ctx.userSub ?? null, performedByName: ctx.userId ?? null, performedByRole: ctx.userRole ?? null, at: whenIso },
      createdBy: ctx.userId ?? undefined,
    });
  } catch { /* QNN is recorded even if the notification emit fails */ }
  return qnn;
}
