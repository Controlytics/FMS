import { describe, it, expect } from 'vitest';
import { getDefaultTemplates } from '@digilog/shared';
import { getAuditSummary, typedAuditReason, auditExportRow, AUDIT_EXPORT_COLS } from '../audit-helpers';

/**
 * 2026-12-01 (operator: every remark and reason is mandatory and goes into the
 * audit trail): the typed text is written to the audit row's `reason` column.
 * These lock how a summary renders it - for rows written before (the text only
 * in afterValue, or nowhere) and after that date.
 */
const T = getDefaultTemplates();
const NO_PLACEHOLDER = /\{[a-zA-Z]+\}/;

describe('{reason} on rows whose typed text is the reason', () => {
  it('CYCLE_TERMINATED renders the justification: from the column, and from afterValue on an older row', () => {
    const older = { action: 'CYCLE_TERMINATED', userId: 'qa1', targetType: 'filter', afterValue: { cycleId: 'c', justification: 'Media torn beyond repair', filterName: 'F-1' } };
    expect(getAuditSummary(older, T)).toBe('Cleaning cycle terminated for filter "F-1" by qa1 — reason: "Media torn beyond repair"');
    const newer = { ...older, afterValue: { cycleId: 'c', filterName: 'F-1' }, reason: 'Operator stopped: frame cracked' };
    expect(getAuditSummary(newer, T)).toBe('Cleaning cycle terminated for filter "F-1" by qa1 — reason: "Operator stopped: frame cracked"');
  });

  it('FILTER_REJECTED renders the rejection remarks (blank before 2026-12-01)', () => {
    const row = { action: 'FILTER_REJECTED', userId: 'qa1', targetType: 'asset_instance', afterValue: { filterName: 'F-2', rejectionRemarks: 'wrong micron size' }, reason: 'wrong micron size' };
    expect(getAuditSummary(row, T)).toBe('New filter "F-2" rejected by qa1 with reason: "wrong micron size"');
    // column only
    expect(getAuditSummary({ ...row, afterValue: { filterName: 'F-2' } }, T)).toBe('New filter "F-2" rejected by qa1 with reason: "wrong micron size"');
  });

  it('a row with no typed text drops the whole labelled clause, never a dangling "— reason:"', () => {
    const row = { action: 'CYCLE_TERMINATED', userId: 'qa1', targetType: 'filter', afterValue: { filterName: 'F-1' } };
    expect(getAuditSummary(row, T)).toBe('Cleaning cycle terminated for filter "F-1" by qa1');
    const st = { action: 'STATE_TRANSITION', userId: 'op1', afterValue: { state: 'WASH_OUT', filterName: 'F-1' }, beforeValue: { state: 'WASH_IN' } };
    expect(getAuditSummary(st, T)).toBe('Filter "F-1" advanced from "WASH_IN" to "WASH_OUT" by op1');
  });

  it('a remark that starts or ends with a quote, or holds $-patterns, is printed exactly as typed', () => {
    const row = { action: 'STAGE_APPROVAL_APPROVED', userId: 'qa1', afterValue: { filterName: 'F-1', stageKey: 'WASH_OUT', remarks: '"OK"' } };
    expect(getAuditSummary(row, T)).toBe('Cleaning stage "Wash Out" approved for filter "F-1" by qa1 — remarks: ""OK""');
    const dollars = { ...row, afterValue: { ...row.afterValue, remarks: 'cost $& and $1  twice' } };
    expect(getAuditSummary(dollars, T)).toBe('Cleaning stage "Wash Out" approved for filter "F-1" by qa1 — remarks: "cost $& and $1  twice"');
  });

  it('STATE_TRANSITION carries the stage remarks typed by the operator', () => {
    const st = { action: 'STATE_TRANSITION', userId: 'op1', afterValue: { state: 'WASH_OUT', filterName: 'F-1' }, beforeValue: { state: 'WASH_IN' }, reason: 'Water pressure normal' };
    expect(getAuditSummary(st, T)).toBe('Filter "F-1" advanced from "WASH_IN" to "WASH_OUT" by op1 — remarks: "Water pressure normal"');
  });

  it('CYCLE_STARTED keeps the CLEANING reason in {reason}; the typed justification is not swapped in', () => {
    const row = { action: 'CYCLE_STARTED', userId: 'op1', afterValue: { filterName: 'F-1', cleaningReasonLabel: 'Breakdown' }, reason: 'Fan motor tripped twice today' };
    expect(getAuditSummary(row, T)).toBe('Cleaning cycle started for filter "F-1" with reason "Breakdown" by op1');
  });

  it('a block-change decision never shows the REQUESTER\'s reason as the approver\'s', () => {
    const row = { action: 'BLOCK_CHANGE_APPROVED', userId: 'qa1', afterValue: { status: 'APPROVED', comment: null, reason: 'Moved to block B for repair' } };
    expect(getAuditSummary(row, T)).toBe('Block change for filter approved by qa1');
    expect(getAuditSummary({ ...row, afterValue: { status: 'APPROVED', comment: 'Checked trolley' } }, T))
      .toBe('Block change for filter approved by qa1 — remarks: "Checked trolley"');
    expect(getAuditSummary({ ...row, afterValue: { status: 'APPROVED' }, reason: 'Checked trolley' }, T))
      .toBe('Block change for filter approved by qa1 — remarks: "Checked trolley"');
  });

  it('REPORT_REVIEW_APPROVED shows the APPROVER\'s remarks, not the reviewer\'s', () => {
    const row = { action: 'REPORT_REVIEW_APPROVED', userId: 'qa2', afterValue: { status: 'APPROVED', reviewRemarks: 'fine', approvalRemarks: 'signed off' } };
    expect(getAuditSummary(row, T)).toBe('Report approved by qa2 — remarks: "signed off"');
    const rejectedAtReview = { action: 'REPORT_REVIEW_REJECTED', userId: 'qa1', afterValue: { status: 'REJECTED', reviewRemarks: 'wrong block', approvalRemarks: null } };
    expect(getAuditSummary(rejectedAtReview, T)).toBe('Report rejected by qa1 — reason: "wrong block"');
  });

  it('retire / replace prefer the afterValue remarks over a console change reason in the column', () => {
    // A record keyed in on Filter Data Management writes the SA's change reason
    // in the column and the record's remarks in afterValue.
    const row = { action: 'FILTER_RETIRED', userId: 'sa', afterValue: { filterName: 'F-9', remarks: 'damaged frame' }, reason: 'back-filling paper record' };
    expect(getAuditSummary(row, T)).toBe('Filter "F-9" retired by sa — remarks: "damaged frame"');
    expect(getAuditSummary({ ...row, afterValue: { filterName: 'F-9' } }, T)).toBe('Filter "F-9" retired by sa — remarks: "back-filling paper record"');
  });

  it('every default template with {reason} renders without a literal placeholder, with and without the text', () => {
    for (const [action, tpl] of Object.entries(T)) {
      if (!tpl.includes('{reason}')) continue;
      const bare = { action, userId: 'u1', afterValue: {}, beforeValue: {} };
      expect(getAuditSummary(bare, T), action).not.toMatch(NO_PLACEHOLDER);
      expect(getAuditSummary(bare, T), action).not.toMatch(/(reason|remarks|justification):\s*$/);
      expect(getAuditSummary({ ...bare, reason: 'typed text' }, T), action).not.toMatch(NO_PLACEHOLDER);
    }
  });

  it('typedAuditReason is empty for actions whose reason column is not typed text', () => {
    expect(typedAuditReason({ action: 'LOGOUT', reason: 'Session ended by server' })).toBe('');
    expect(typedAuditReason({ action: 'ROLE_UPDATED', reason: '  coverage clear all  ' })).toBe('coverage clear all');
  });
});

describe('Audit Trail export row', () => {
  const fmt = (s: string) => `@${s}`;

  it('has a Reason column after Description, and the description is not cut', () => {
    expect(AUDIT_EXPORT_COLS).toEqual(['timestamp', 'action', 'user', 'role', 'targetType', 'description', 'reason', 'ipAddress']);
    const long = 'x'.repeat(150);
    const row = { timestamp: 'T', action: 'FILTER_RETIRED', userId: 'sa', userRole: 'SUPER_ADMIN', targetType: 'filter', afterValue: { filterName: 'F-1', remarks: long }, reason: `  ${long}  `, ipAddress: '10.0.0.1' };
    const cells = auditExportRow(row, T, fmt);
    expect(cells).toHaveLength(AUDIT_EXPORT_COLS.length);
    expect(cells[5]).toBe(`Filter "F-1" retired by sa — remarks: "${long}"`);
    expect(cells[5].length).toBeGreaterThan(80);
    expect(cells[6]).toBe(long);
    expect(cells[7]).toBe('10.0.0.1');
  });

  it('a row without a reason exports "-", and a redacted row still leads with its note', () => {
    const row = { timestamp: 'T', action: 'LOGIN_SUCCESS', userId: 'u1', redactedAt: 'R', redactedByName: 'sa', redactionReason: 'PII' };
    const cells = auditExportRow(row, T, fmt);
    expect(cells[6]).toBe('-');
    expect(cells[5]).toMatch(/^\[REDACTED by sa: PII\]/);
  });
});
