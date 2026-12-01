import { REMARK_MAX, isRemarkValid, remarkRequiredMessage, trimRemark, type RemarkKind } from '@digilog/shared';
import { AppError } from './errors.js';

/**
 * Server side of THE remarks rule (`packages/shared/src/remarks.ts`, operator
 * 2026-12-01): every remarks / reason field is mandatory, measured after
 * trimming, and the typed text goes to the audit row's `reason` column.
 *
 * Call it BEFORE the re-auth gate (D03-09: an invalid request costs no
 * signature and writes no REAUTH_* row) and again in the service for any other
 * caller. It returns the TRIMMED text: store and audit that, never the raw body.
 */
export interface RequireRemarkOptions {
  kind?: RemarkKind;
  /** Name used in the message, e.g. 'Justification', 'Rejection reason'. */
  label?: string;
  /** Upper bound; fields that have always been capped lower (500) pass theirs. */
  max?: number;
}

export function requireRemark(value: unknown, opts: RequireRemarkOptions = {}): string {
  const kind = opts.kind ?? 'remark';
  const max = opts.max ?? REMARK_MAX;
  const text = trimRemark(value);
  if (text.length > max) {
    throw new AppError(400, 'REMARKS_TOO_LONG', `${opts.label ?? 'Remarks'} must be ${max} characters or fewer.`);
  }
  if (!isRemarkValid(text, kind, max)) {
    throw new AppError(400, 'REMARKS_REQUIRED', remarkRequiredMessage(kind, opts.label));
  }
  return text;
}

/**
 * JSON-schema property for a remarks field: a string with the max length.
 * The minimum is NOT put in the schema on purpose: AJV counts spaces, so the
 * trimmed check in requireRemark is the one rule (and gives one error code).
 */
export function remarkSchemaProp(description?: string, max: number = REMARK_MAX) {
  return { type: 'string', maxLength: max, ...(description ? { description } : {}) } as const;
}
