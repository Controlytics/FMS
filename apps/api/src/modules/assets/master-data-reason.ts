/**
 * The reason a Block / Area / AHU / filter edit or delete carries (operator
 * 2026-12-01, D2: "wherever remarks and reason was there, all should be
 * mandatory ... all these should come in audit trail also"). These actions had
 * no reason field at all; the audit row said what changed, never why.
 *
 * THE remarks rule (`@digilog/shared` remarks.ts): a change to master data is a
 * `changeReason`, at least 5 characters once trimmed, at most 2000. Routes check
 * it BEFORE the re-auth gate (D03-09) and the service checks it again; the
 * trimmed text is written to the audit row's `reason` column, before any
 * system sentence the row already carried (" — ").
 */
import { requireRemark, remarkSchemaProp } from '../../lib/remarks.js';

export const requireMasterDataReason = (value: unknown): string =>
  requireRemark(value, { kind: 'changeReason', label: 'A reason for this change' });

/** The typed reason first, then the system sentence the row already wrote. */
export const withSystemSentence = (typed: string, system?: string | null): string =>
  system ? `${typed} — ${system}` : typed;

/**
 * A DELETE takes its reason in the JSON body or as `?reason=` (Execution
 * contract). A non-blank body value wins; otherwise the query string.
 */
export function reasonFromRequest(req: { body?: unknown; query?: unknown }): unknown {
  const fromBody = (req.body as { reason?: unknown } | null | undefined)?.reason;
  if (typeof fromBody === 'string' && fromBody.trim() !== '') return fromBody;
  return (req.query as { reason?: unknown } | null | undefined)?.reason ?? fromBody;
}

/** Route-schema pieces for a master-data DELETE: `reason` in the body or the query string. */
export const masterDataDeleteReasonSchema = {
  querystring: {
    type: 'object',
    properties: { reason: remarkSchemaProp('Why this record is deleted (or send it in the body).') },
  },
  // nullable: Fastify validates an ABSENT body as null, so a plain DELETE with
  // only `?reason=` would be refused "body must be object" (identifier DELETE, D3).
  body: {
    type: 'object',
    nullable: true,
    properties: { reason: remarkSchemaProp('Why this record is deleted (at least 5 characters). Recorded on the audit row.') },
    additionalProperties: true,
  },
} as const;
