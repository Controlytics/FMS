/**
 * WAPT-45 (operator 2026-12-19, DECISIONS #105): the link from a signed audit row to its electronic signature.
 *
 * Every audit row written inside a request signed with the password carries `signature_audit_id` = the id of the
 * `REAUTH_SUCCESS` row the re-auth gate wrote for it (2026-09-25, `lib/request-store.ts`). That id is inside the
 * signed row's checksum, but the signature row's OWN id is not inside its checksum (no row's id is), and nothing
 * looked at the link: someone with database access could swap the ids of two signature rows and a signed record
 * would point at another person's signature, every checksum still verifying.
 *
 * The rule, one for every checker (Verify Chain, the restore tool, the .dump check, the JSON/BAK backup check):
 * the link must name an existing `REAUTH_SUCCESS` row that is EARLIER in the chain, by the SAME user, and in the
 * same session when both rows recorded one. "Earlier" is the chain position, never the time: Filter Data Management
 * records are back-dated on purpose and the audit Edit may change a time.
 *
 * A Super Admin's recorded edits (WAPT-10, #87) are undone first, on both rows: the retirement / replacement edit
 * writes the performer into `userId`, and the audit Edit may change `action`. A signature row a Super Admin deleted
 * with a record is read from the record's whole copy. Measured before the rule shipped: dev 199 links, the test
 * database 39,281, the one-year copy 1,019,251 - none broken once recorded edits are undone.
 */
import { rawRowToChecksumRecord, toChainPosition, type RawAuditRow } from './audit-redaction.js';
import { undoRecordedEdits, type AuditChangeIndex } from './audit-recorded-changes.js';

/** The only action a signed row may link to: the re-auth gate's record of the password entered. */
export const SIGNATURE_ACTION = 'REAUTH_SUCCESS';

/** One side of a link, as the rule reads it. */
export interface SignatureLinkSide {
  id: string;
  position: bigint | null;
  userId: string | null;
  sessionId: string | null;
  action: string | null;
}

export type SignatureLinkProblem = 'MISSING' | 'NOT_A_SIGNATURE' | 'SIGNED_AFTER' | 'OTHER_USER' | 'OTHER_SESSION';

/** The rule. Pure. Null = the link holds. */
export function signatureLinkProblem(signed: SignatureLinkSide, signature: SignatureLinkSide | null): SignatureLinkProblem | null {
  if (!signature) return 'MISSING';
  if (signature.action !== SIGNATURE_ACTION) return 'NOT_A_SIGNATURE';
  if (signed.position != null && signature.position != null && signature.position >= signed.position) return 'SIGNED_AFTER';
  if ((signed.userId ?? null) !== (signature.userId ?? null)) return 'OTHER_USER';
  if (signed.sessionId && signature.sessionId && signed.sessionId !== signature.sessionId) return 'OTHER_SESSION';
  return null;
}

/** A row as the rule reads it, exactly as stored. */
export function linkSideOf(row: RawAuditRow): SignatureLinkSide {
  return {
    id: String(row.id),
    position: toChainPosition(row.chain_position),
    userId: row.user_id ?? null,
    sessionId: row.session_id ?? null,
    action: row.action ?? null,
  };
}

/**
 * A row as it was before a Super Admin's recorded edits (WAPT-10). Only edits whose record the index trusts are
 * undone, and only when the row still holds what they wrote; otherwise the row is read as stored (its own checksum
 * check reports the change).
 */
export function originalLinkSideOf(row: RawAuditRow, index: AuditChangeIndex | null): SignatureLinkSide {
  const stored = linkSideOf(row);
  if (!index) return stored;
  const undone = undoRecordedEdits(rawRowToChecksumRecord(row), stored.id, row.chain_position, index);
  if (undone.mismatch || undone.editsUndone === 0) return stored;
  return { ...stored, userId: undone.state.userId ?? null, action: undone.state.action ?? null };
}

const deletedCopiesById = new WeakMap<AuditChangeIndex, Map<string, RawAuditRow>>();

/** The whole copy of a row a Super Admin deleted with a record (WAPT-10), by its id; null when there is none. */
export function deletedRowCopyById(index: AuditChangeIndex | null, id: string): RawAuditRow | null {
  if (!index) return null;
  let byId = deletedCopiesById.get(index);
  if (!byId) {
    byId = new Map();
    for (const entries of index.deletedByPosition.values()) {
      for (const e of entries) if (!byId.has(String(e.row.id))) byId.set(String(e.row.id), e.row);
    }
    deletedCopiesById.set(index, byId);
  }
  return byId.get(id) ?? null;
}

/**
 * The verdict on one signed row: `signatureRow` is the row its link names as found (null when no row has that id).
 * The stored rows are judged first (the common case: nothing to undo); only a link that fails is judged again on
 * the rows as they were before any recorded edit, with a deleted signature read from its deletion record.
 */
export function judgeSignatureLink(
  signedRow: RawAuditRow, signatureRow: RawAuditRow | null, index: AuditChangeIndex | null,
): SignatureLinkProblem | null {
  const first = signatureLinkProblem(linkSideOf(signedRow), signatureRow ? linkSideOf(signatureRow) : null);
  if (first == null || !index) return first;
  const linkedId = String(signedRow.signature_audit_id);
  const signature = signatureRow ?? deletedRowCopyById(index, linkedId);
  return signatureLinkProblem(originalLinkSideOf(signedRow, index), signature ? originalLinkSideOf(signature, index) : null);
}

/** The sentence a checker reports for a broken link. */
export function describeSignatureLinkProblem(
  problem: SignatureLinkProblem, signedRow: RawAuditRow, signatureRow: RawAuditRow | null,
): string {
  const id = String(signedRow.id);
  const linked = String(signedRow.signature_audit_id);
  const why: Record<SignatureLinkProblem, string> = {
    MISSING: `no audit row has that id`,
    NOT_A_SIGNATURE: `that row is not a signature (it is a ${signatureRow?.action ?? 'different'} record)`,
    SIGNED_AFTER: `that signature comes after the record in the chain (position ${signatureRow?.chain_position ?? '?'}, the record is at ${signedRow.chain_position ?? '?'})`,
    OTHER_USER: `that signature is by another user (${signatureRow?.user_id ?? 'none'}; the record is by ${signedRow.user_id ?? 'none'})`,
    OTHER_SESSION: `that signature was given in another session`,
  };
  return `Row ${id} names ${linked} as its electronic signature, but ${why[problem]}: the link between the record and its signature was changed - tampering detected.`;
}
