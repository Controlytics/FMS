import { CHANGE_REASON_MIN } from '@digilog/shared';
import { AppError } from './errors.js';

/**
 * QA Phase 4, P4-10 (2026-10-21): a change to what a role may DO is a §11
 * decision, and decisions carry a reason. Role-permission saves
 * (PUT /api/config/roles/:role, PUT /api/config/users/:userId, PUT /api/roles/:name)
 * wrote their audit row with reason = NULL.
 *
 * Operator 2026-12-01 (tasks/REMARKS-MANDATORY-PLAN.md): the reason is asked on
 * EVERY save of those screens — a colour, display name, sidebar or home-widget
 * change included — and on role create / delete. Same minimum as every other
 * change reason (THE remarks rule, `@digilog/shared` remarks.ts), measured after
 * trimming. The error code stays REASON_REQUIRED (existing clients match on it).
 */
export const MIN_CHANGE_REASON = CHANGE_REASON_MIN;
export const MAX_CHANGE_REASON = 500;

export const changeReasonSchemaProp = {
  reason: { type: 'string', maxLength: MAX_CHANGE_REASON, description: `Why the change is being made (at least ${MIN_CHANGE_REASON} characters). Required; recorded on the audit row.` },
} as const;

/** `reason` from a DELETE's body or its `?reason=` query string (body wins). */
export function reasonFromRequest(req: { body?: unknown; query?: unknown }): unknown {
  const fromBody = (req.body as { reason?: unknown } | null | undefined)?.reason;
  if (fromBody !== undefined && fromBody !== null && fromBody !== '') return fromBody;
  return (req.query as { reason?: unknown } | null | undefined)?.reason;
}

export function requireChangeReason(body: unknown): string {
  const raw = (body as { reason?: unknown } | null)?.reason;
  const reason = typeof raw === 'string' ? raw.trim() : '';
  if (reason.length < MIN_CHANGE_REASON) {
    throw new AppError(400, 'REASON_REQUIRED', `A reason of at least ${MIN_CHANGE_REASON} characters is required for this change — it is recorded in the audit trail.`);
  }
  if (reason.length > MAX_CHANGE_REASON) {
    throw new AppError(400, 'REASON_TOO_LONG', `Reason must be ${MAX_CHANGE_REASON} characters or fewer.`);
  }
  return reason;
}
