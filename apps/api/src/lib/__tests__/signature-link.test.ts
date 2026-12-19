/**
 * WAPT-45 (DECISIONS #105): the one rule for a signed row's link to its electronic signature. Pure.
 */
import { describe, it, expect } from 'vitest';
import {
  signatureLinkProblem, judgeSignatureLink, originalLinkSideOf, deletedRowCopyById, describeSignatureLinkProblem,
  type SignatureLinkSide,
} from '../signature-link.js';
import type { AuditChangeIndex } from '../audit-recorded-changes.js';

const side = (o: Partial<SignatureLinkSide>): SignatureLinkSide => ({
  id: 'x', position: 10n, userId: 'ravi', sessionId: 's1', action: 'FILTER_RETIRED', ...o,
});
const signature = (o: Partial<SignatureLinkSide> = {}) => side({ id: 'sig', position: 9n, action: 'REAUTH_SUCCESS', ...o });

describe('signatureLinkProblem', () => {
  it('holds for an earlier REAUTH_SUCCESS of the same user in the same session', () => {
    expect(signatureLinkProblem(side({}), signature())).toBeNull();
  });
  it('is MISSING when no row has the id', () => {
    expect(signatureLinkProblem(side({}), null)).toBe('MISSING');
  });
  it('is NOT_A_SIGNATURE for any other action', () => {
    expect(signatureLinkProblem(side({}), signature({ action: 'LOGIN_SUCCESS' }))).toBe('NOT_A_SIGNATURE');
    expect(signatureLinkProblem(side({}), signature({ action: null }))).toBe('NOT_A_SIGNATURE');
  });
  it('is SIGNED_AFTER when the signature is not earlier in the CHAIN (position, never time)', () => {
    expect(signatureLinkProblem(side({ position: 10n }), signature({ position: 11n }))).toBe('SIGNED_AFTER');
    expect(signatureLinkProblem(side({ position: 10n }), signature({ position: 10n }))).toBe('SIGNED_AFTER');
    // A row with no position is judged on the rest (it is counted as unchained elsewhere).
    expect(signatureLinkProblem(side({ position: null }), signature({ position: 11n }))).toBeNull();
  });
  it('is OTHER_USER when the signature is by someone else (or one side names nobody)', () => {
    expect(signatureLinkProblem(side({}), signature({ userId: 'meena' }))).toBe('OTHER_USER');
    expect(signatureLinkProblem(side({ userId: null }), signature())).toBe('OTHER_USER');
  });
  it('is OTHER_SESSION only when BOTH rows recorded a session and they differ', () => {
    expect(signatureLinkProblem(side({ sessionId: 's1' }), signature({ sessionId: 's2' }))).toBe('OTHER_SESSION');
    // Rows written before 2026-12-19 by some modules carry no session: not a problem.
    expect(signatureLinkProblem(side({ sessionId: null }), signature({ sessionId: 's2' }))).toBeNull();
    expect(signatureLinkProblem(side({ sessionId: 's1' }), signature({ sessionId: null }))).toBeNull();
  });
});

/** Raw rows (snake_case, as stored), enough for the rule and for undoing an edit. */
const raw = (o: Record<string, unknown>) => ({
  id: 'rec', chain_position: '10', timestamp: '2026-12-01T00:00:00.000Z', user_id: 'sa', user_name: 'sa', user_role: 'SUPER_ADMIN',
  action: 'FILTER_RETIRED', target_type: 'filter', target_id: 'f1', before_value: null, after_value: { remarks: 'x' },
  reason: null, ip_address: null, user_agent: null, session_id: 's1', signature_meaning: null, signature_audit_id: 'sig',
  checksum: 'c', previous_checksum: 'p', redacted_at: null, checksum_version: 3, ...o,
});
const sigRow = (o: Record<string, unknown> = {}) => raw({ id: 'sig', chain_position: '9', action: 'REAUTH_SUCCESS', signature_audit_id: null, ...o });
const index = (o: Partial<AuditChangeIndex>): AuditChangeIndex => ({ redactions: new Map(), edits: new Map(), deletedByPosition: new Map(), ...o });

describe('judgeSignatureLink: a Super Admin\'s recorded changes are undone first (WAPT-10)', () => {
  it('a performer written into the record by a recorded edit is not "another user"', () => {
    const edited = raw({ user_id: 'low', user_name: 'low' });
    const idx = index({ edits: new Map([['rec', [{ recordId: 'edit-1', position: 20n, before: { userId: 'sa', userName: 'sa' }, after: { userId: 'low', userName: 'low' } }]]]) });
    expect(judgeSignatureLink(edited, sigRow(), null)).toBe('OTHER_USER');
    expect(judgeSignatureLink(edited, sigRow(), idx)).toBeNull();
    expect(originalLinkSideOf(edited, idx).userId).toBe('sa');
  });
  it('an edit that does not match what the row holds is not undone (the row is read as stored)', () => {
    const edited = raw({ user_id: 'someone-else' });
    const idx = index({ edits: new Map([['rec', [{ recordId: 'edit-1', position: 20n, before: { userId: 'sa' }, after: { userId: 'low' } }]]]) });
    expect(judgeSignatureLink(edited, sigRow(), idx)).toBe('OTHER_USER');
  });
  it('an edit recorded BEFORE the row (an older position) is ignored', () => {
    const edited = raw({ user_id: 'low' });
    const idx = index({ edits: new Map([['rec', [{ recordId: 'edit-0', position: 5n, before: { userId: 'sa' }, after: { userId: 'low' } }]]]) });
    expect(judgeSignatureLink(edited, sigRow(), idx)).toBe('OTHER_USER');
  });
  it("a signature's action changed by a recorded edit is judged as it was", () => {
    const idx = index({ edits: new Map([['sig', [{ recordId: 'edit-2', position: 30n, before: { action: 'REAUTH_SUCCESS' }, after: { action: 'RENAMED' } }]]]) });
    expect(judgeSignatureLink(raw({}), sigRow({ action: 'RENAMED' }), idx)).toBeNull();
  });
  it('a signature deleted with a record is read from the record\'s whole copy', () => {
    const idx = index({ deletedByPosition: new Map([['9', [{ recordId: 'del-1', recordPosition: 40n, row: sigRow() }]]]) });
    expect(judgeSignatureLink(raw({}), null, null)).toBe('MISSING');
    expect(judgeSignatureLink(raw({}), null, idx)).toBeNull();
    expect(deletedRowCopyById(idx, 'sig')?.action).toBe('REAUTH_SUCCESS');
    expect(deletedRowCopyById(idx, 'nope')).toBeNull();
    // ...but the copy is judged like the row: another user's deleted signature is still another user's.
    const other = index({ deletedByPosition: new Map([['9', [{ recordId: 'del-1', recordPosition: 40n, row: sigRow({ user_id: 'meena' }) }]]]) });
    expect(judgeSignatureLink(raw({}), null, other)).toBe('OTHER_USER');
  });
});

describe('describeSignatureLinkProblem', () => {
  it('names the record, the linked id and why, and calls it tampering', () => {
    const msg = describeSignatureLinkProblem('OTHER_USER', raw({}), sigRow({ user_id: 'meena' }));
    expect(msg).toContain('Row rec names sig as its electronic signature');
    expect(msg).toContain('another user (meena; the record is by sa)');
    expect(msg).toMatch(/tampering detected/);
    expect(describeSignatureLinkProblem('MISSING', raw({}), null)).toContain('no audit row has that id');
  });
});
