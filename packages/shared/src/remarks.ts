/**
 * THE remarks / reason rule (operator 2026-12-01: "wherever remarks and reason
 * was there, all should be mandatory in tab and web, all these should come in
 * audit trail also").
 *
 * One rule for the API and both clients, always measured AFTER trimming spaces
 * (a lone space or five spaces is not a reason):
 *   - remark         >= 3  operator remarks, decisions (approve / review / reject),
 *                          and the reason asked for an operational action;
 *   - changeReason   >= 5  a change to users, roles, permissions, configuration,
 *                          master data, backups or a stored record;
 *   - justification  >= 10 bypass, terminate, and a cleaning reason configured
 *                          to need one.
 * Every remark is at most REMARK_MAX characters (fields that have always been
 * capped lower, e.g. 500, keep their own cap).
 *
 * The API checks it with `requireRemark` (apps/api/src/lib/remarks.ts) BEFORE any
 * re-auth gate; the web uses `RemarksField` (components/ui/remarks-field.tsx).
 * The typed text is written to the audit row's `reason` column.
 */
export type RemarkKind = 'remark' | 'changeReason' | 'justification';

export const REMARK_MIN = 3;
export const CHANGE_REASON_MIN = 5;
export const JUSTIFICATION_MIN = 10;
export const REMARK_MAX = 2000;

export const REMARK_MIN_BY_KIND: Readonly<Record<RemarkKind, number>> = {
  remark: REMARK_MIN,
  changeReason: CHANGE_REASON_MIN,
  justification: JUSTIFICATION_MIN,
};

/** The trimmed text, or '' for anything that is not a string. */
export function trimRemark(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** How many more characters are needed (0 = long enough). */
export function remarkShortfall(value: unknown, kind: RemarkKind = 'remark'): number {
  return Math.max(0, REMARK_MIN_BY_KIND[kind] - trimRemark(value).length);
}

/** True when the trimmed text meets the kind's minimum and REMARK_MAX. */
export function isRemarkValid(value: unknown, kind: RemarkKind = 'remark', max: number = REMARK_MAX): boolean {
  const t = trimRemark(value);
  return t.length >= REMARK_MIN_BY_KIND[kind] && t.length <= max;
}

/** The message shown when a remark is missing or too short. */
export function remarkRequiredMessage(kind: RemarkKind = 'remark', label?: string): string {
  const name = label ?? (kind === 'justification' ? 'Justification' : kind === 'changeReason' ? 'A reason' : 'Remarks');
  const verb = name === 'Remarks' ? 'are' : 'is';
  return `${name} ${verb} required (at least ${REMARK_MIN_BY_KIND[kind]} characters).`;
}
