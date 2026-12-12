import { describe, it, expect } from 'vitest';
import { getAuditSummary, formatActionLabel, friendlyTargetType, diffAuditValues, maskAuditValue, prettyFieldName, isRedacted, redactionDetail, redactionNote, getAuditStatus, auditDateFormatter } from './audit-helpers';
import { formatDateValue, formatTimeValue } from '@/hooks/use-datetime-format';
import { formatDateColumn } from '@/lib/date-column';
import { getDefaultTemplates } from '@digilog/shared';

const T = getDefaultTemplates();

// 2026-08-10: a FILTER_REPLACED row must name BOTH filters. The old template
// said only "Filter X replaced by Y", which never revealed what replaced it —
// the one fact an inspector needs to follow the chain to the successor record.
// The real row shape is taken verbatim from audit_trail (all 137 rows carry
// these four keys; filter-operations.service.ts writes them together).
describe('audit-helpers — FILTER_REPLACED names both filters', () => {
  const row = {
    action: 'FILTER_REPLACED',
    userId: 'superadmin',
    targetType: 'filter',
    targetId: '8eda96c6-809d-472b-a015-436167226626',
    afterValue: {
      oldFilterId: '8eda96c6-809d-472b-a015-436167226626',
      oldFilterName: 'L9/AHU-91/SB/00-05',
      newFilterId: '306012d7-2d41-4a93-aef2-6ee7dca27003',
      newFilterName: 'L9/AHU-91/SB/00-06',
      identifiersMoved: 1,
      remarks: 'Pcc',
    },
  };

  it('renders the old AND the new filter name, and the replace remarks', () => {
    // 2026-12-01: the remarks typed on the replace are on the line too.
    expect(getAuditSummary(row, T)).toBe(
      'Filter "L9/AHU-91/SB/00-05" replaced with "L9/AHU-91/SB/00-06" by superadmin — remarks: "Pcc"',
    );
  });

  it('leaves no literal placeholder in the output', () => {
    // The failure mode this guards: a template placeholder with no substitution
    // in getAuditSummary renders as the literal "{newFilterName}" — exactly what
    // happened historically to {reason}, {stage}, {stageKey} and {currentState}.
    expect(getAuditSummary(row, T)).not.toMatch(/\{[a-zA-Z]+\}/);
  });

  it('falls back to the enriched target name when oldFilterName is absent', () => {
    // Read-time enrichment (audit/routes.ts) stamps the OLD filter's name as
    // `filterName`, because targetId IS oldFilterId. A row predating the stored
    // oldFilterName must still read correctly.
    const legacy = {
      ...row,
      afterValue: { newFilterId: 'x', newFilterName: 'L9/AHU-91/SB/00-06', filterName: 'L9/AHU-91/SB/00-05' },
    };
    expect(getAuditSummary(legacy, T)).toBe(
      'Filter "L9/AHU-91/SB/00-05" replaced with "L9/AHU-91/SB/00-06" by superadmin',
    );
  });
});

// 2026-07-08: audit rows for Block/Area/AHU/Filter must name the specific kind
// and describe hierarchy links understandably — no "entity"/"asset" jargon.
describe('audit-helpers — Block/Area/AHU/Filter rendering', () => {
  it('names the kind on create (Filter), not "entity"', () => {
    const row = { action: 'ASSET_CREATED', userId: 'EMP-004', targetType: 'asset_instance', afterValue: { name: 'MF3', templateKind: 'FILTER' } };
    expect(getAuditSummary(row, T)).toBe('New Filter "MF3" created by EMP-004');
    expect(formatActionLabel(row.action, row.afterValue)).toBe('Filter Created');
  });

  it('folds the parent into the single create row (created under parent)', () => {
    const row = { action: 'ASSET_CREATED', userId: 'EMP-004', targetType: 'asset_instance',
      afterValue: { name: 'L8', templateKind: 'AHU', parentName: 'B1', parentKind: 'BLOCK' } };
    expect(getAuditSummary(row, T)).toBe('New AHU "L8" created under Block "B1" by EMP-004');
  });

  it('omits the parent clause when there is no parent', () => {
    const row = { action: 'ASSET_CREATED', userId: 'EMP-004', targetType: 'asset_instance', afterValue: { name: 'B1', templateKind: 'BLOCK' } };
    expect(getAuditSummary(row, T)).toBe('New Block "B1" created by EMP-004');
  });

  it('names Block / AHU too', () => {
    const block = { action: 'ASSET_CREATED', userId: 'EMP-004', targetType: 'asset_instance', afterValue: { name: 'B1', templateKind: 'BLOCK' } };
    expect(getAuditSummary(block, T)).toBe('New Block "B1" created by EMP-004');
    const ahu = { action: 'ASSET_CREATED', userId: 'EMP-004', targetType: 'asset_instance', afterValue: { name: 'L8', templateKind: 'AHU' } };
    expect(getAuditSummary(ahu, T)).toBe('New AHU "L8" created by EMP-004');
  });

  it('renders a hierarchy link as "child placed under parent" with kinds', () => {
    const row = { action: 'ASSET_RELATIONSHIP_CREATED', userId: 'EMP-004', targetType: 'asset_relationship',
      afterValue: { sourceName: 'L8', sourceKind: 'AHU', name: 'MF3', targetKind: 'FILTER' } };
    expect(getAuditSummary(row, T)).toBe('Filter "MF3" placed under AHU "L8" by EMP-004');
    expect(formatActionLabel(row.action, row.afterValue)).toBe('Placed Under Parent');
  });

  it('typed filter rows carrying `kind` (not templateKind) still resolve to Filter', () => {
    const row = { action: 'ASSET_CREATED', userId: 'EMP-004', targetType: 'asset_instance', afterValue: { name: 'MF3', kind: 'FILTER' } };
    expect(getAuditSummary(row, T)).toBe('New Filter "MF3" created by EMP-004');
  });

  it('falls back gracefully for old rows without a kind — no entity/asset words', () => {
    const row = { action: 'ASSET_CREATED', userId: 'EMP-004', targetType: 'asset_instance', afterValue: { name: 'MF3' } };
    const s = getAuditSummary(row, T);
    expect(s).toBe('New record "MF3" created by EMP-004');
    expect(s).not.toMatch(/entity|asset/i);
  });

  it('renders generic CREATED/UPDATED by record type from targetType', () => {
    const cp = { action: 'CREATED', userId: 'EMP-004', targetType: 'cleaning_profile', afterValue: { name: 'CP-1' } };
    expect(getAuditSummary(cp, T)).toBe('New Cleaning Profile "CP-1" created by EMP-004');
    const fp = { action: 'UPDATED', userId: 'EMP-004', targetType: 'filter_profile', afterValue: { name: 'FP-1' } };
    expect(getAuditSummary(fp, T)).toBe('Filter Profile "FP-1" updated by EMP-004');
    const pm = { action: 'DELETED', userId: 'EMP-004', targetType: 'pm_schedule', afterValue: { name: 'AHU-9' } };
    expect(getAuditSummary(pm, T)).toBe('PM Schedule "AHU-9" deleted by EMP-004');
  });

  it('omits empty quotes when a record has no name (PM review/approve)', () => {
    const rev = { action: 'PM_SCHEDULE_REVIEWED', userId: 'EMP-123', targetType: 'pm_schedule', afterValue: { ahuName: 'AHU-024' } };
    expect(getAuditSummary(rev, T)).toBe('PM schedule reviewed by EMP-123');
    expect(getAuditSummary(rev, T)).not.toContain('""');
    const app = { action: 'PM_SCHEDULE_APPROVED', userId: 'EMP-003', targetType: 'pm_schedule', afterValue: { ahuName: 'AHU-88' } };
    expect(getAuditSummary(app, T)).toBe('PM schedule approved by EMP-003');
  });

  it('renders newly-added specific templates (no more raw title-case)', () => {
    const dev = { action: 'DEVIATION_OPENED', userId: 'EMP-004', targetType: 'deviation', afterValue: { ahuName: 'L8', name: 'L8' } };
    expect(getAuditSummary(dev, T)).toBe('Overdue-PM deviation opened for AHU "L8" by EMP-004');
    const help = { action: 'HELP_ARTICLE_CREATED', userId: 'EMP-004', targetType: 'help_article', afterValue: { name: 'Getting Started' } };
    expect(getAuditSummary(help, T)).toBe('Help article "Getting Started" created by EMP-004');
  });

  it('friendlyTargetType avoids internal "asset" words', () => {
    expect(friendlyTargetType({ targetType: 'asset_instance', afterValue: { templateKind: 'BLOCK' } })).toBe('Block');
    expect(friendlyTargetType({ targetType: 'asset_instance', afterValue: {} })).toBe('Record');
    expect(friendlyTargetType({ targetType: 'asset_relationship' })).toBe('Hierarchy Link');
  });
});

describe('audit-helpers — before/after diff', () => {
  it('returns only the fields that changed, old → new', () => {
    expect(diffAuditValues({ name: 'A', filterSize: '10' }, { name: 'A', filterSize: '12' }))
      .toEqual([{ field: 'Filter Size', from: '10', to: '12' }]);
  });

  it('returns empty when nothing changed', () => {
    expect(diffAuditValues({ name: 'A' }, { name: 'A' })).toEqual([]);
  });

  it('masks sensitive values', () => {
    expect(diffAuditValues({ password: 'old' }, { password: 'new' }))
      .toEqual([{ field: 'Password', from: '••••••', to: '••••••' }]);
  });

  it('skips id / uuid-valued keys', () => {
    const before = { userId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', name: 'A' };
    const after = { userId: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', name: 'B' };
    expect(diffAuditValues(before, after)).toEqual([{ field: 'Name', from: 'A', to: 'B' }]);
  });

  it('maskAuditValue handles null and objects', () => {
    expect(maskAuditValue('name', null)).toBe('-');
    expect(maskAuditValue('meta', { a: 1 })).toBe('{"a":1}');
    expect(prettyFieldName('current_lifecycle_state')).toBe('Current Lifecycle State');
  });

  it('shows the username column as "User ID" — the name the app uses for it everywhere', () => {
    expect(prettyFieldName('username')).toBe('User ID');
    expect(prettyFieldName('userName')).toBe('User ID');
    expect(diffAuditValues({ username: 'a01' }, { username: 'b02' }))
      .toEqual([{ field: 'User ID', from: 'a01', to: 'b02' }]);
  });

  it('skips camelCase *Id keys even when the value is not a UUID', () => {
    // filterId is a non-UUID (numeric) id — must be skipped by key name, not just value.
    expect(diffAuditValues({ filterId: 5, name: 'A' }, { filterId: 6, name: 'A' })).toEqual([]);
    expect(diffAuditValues({ blockId: 'X1', name: 'A' }, { blockId: 'X2', name: 'B' }))
      .toEqual([{ field: 'Name', from: 'A', to: 'B' }]);
  });

  it('flattens object-valued fields one level (attributes → per-field)', () => {
    expect(diffAuditValues({ attributes: { micronSize: '3', filterSize: '10' } },
                           { attributes: { micronSize: '5', filterSize: '10' } }))
      .toEqual([{ field: 'Micron Size', from: '3', to: '5' }]);
  });

  // ── One-sided keys ─────────────────────────────────────────────────────────
  // A key present on only one side is NOT a change. It used to render as
  // `ENABLED → -` / `- → 101020`, claiming the field had been cleared or set —
  // claims the record does not make. ~1,200 live rows across 12 actions are
  // one-sided (2026-09-03). The full pair is still shown in the detail dialog's
  // "Full record (previous / new)" panel.

  it('excludes a key present only in the previous record', () => {
    expect(diffAuditValues({ status: 'ENABLED' }, {})).toEqual([]);
  });

  it('excludes a key present only in the new record', () => {
    expect(diffAuditValues({}, { username: '101020' })).toEqual([]);
  });

  it('still reports a field present on both sides', () => {
    expect(diffAuditValues({ status: 'ENABLED', email: 'a@x.io' }, { email: 'b@x.io' }))
      .toEqual([{ field: 'Email', from: 'a@x.io', to: 'b@x.io' }]);
  });

  // ── Blank equivalence ──────────────────────────────────────────────────────

  it('treats null / undefined / empty string as the same absence of a value', () => {
    // USER_UPDATED stores department as null before and '' after on EVERY save.
    expect(diffAuditValues({ department: null }, { department: '' })).toEqual([]);
    expect(diffAuditValues({ note: '' }, { note: null })).toEqual([]);
    expect(diffAuditValues({ note: undefined }, { note: '' })).toEqual([]);
  });

  it('does NOT swallow false or 0 — those are real values', () => {
    expect(diffAuditValues({ isActive: true }, { isActive: false }))
      .toEqual([{ field: 'Is Active', from: 'true', to: 'false' }]);
    expect(diffAuditValues({ count: 5 }, { count: 0 }))
      .toEqual([{ field: 'Count', from: '5', to: '0' }]);
    // …and a genuine clear-to-empty is still reported. maskAuditValue renders ''
    // as '' (its '-' is reserved for null/undefined).
    expect(diffAuditValues({ note: 'text' }, { note: '' }))
      .toEqual([{ field: 'Note', from: 'text', to: '' }]);
  });

  // ── The real record that prompted this (digilog_db cbd093e8, USER_UPDATED) ──

  it('reports ONE change on the live USER_UPDATED payload, not four', () => {
    // Pre-fix this rendered 4 rows, 3 of them false: status "cleared",
    // username "set", and department null → '' as an edit.
    const before = {
      role: 'ADMIN', email: 'siva@ccoontroollyyttiiccss.aaii',
      status: 'ENABLED', fullName: 'Siva', department: null,
    };
    const after = {
      role: 'ADMIN', email: 'siva@ccoontroollyyttiiccss.aai',
      fullName: 'Siva', username: '101020', department: '',
    };
    expect(diffAuditValues(before, after)).toEqual([
      { field: 'Email', from: 'siva@ccoontroollyyttiiccss.aaii', to: 'siva@ccoontroollyyttiiccss.aai' },
    ]);
  });
});

// 2026-07-15: STAGE_APPROVAL_SUPERSEDED — a §11 approval request closed WITHOUT a
// decision must render as a readable sentence for the inspector. {currentState} had
// no substitution when the template was added, which is the same defect the
// 2026-05-20 ({reason}) and 2026-06-22 ({stageKey}/{filterName}) fixes cleaned up.
describe('audit-helpers — stage approval superseded rendering', () => {
  // The exact afterValue shape stageApprovalService.supersedeOrphan writes.
  const row = {
    action: 'STAGE_APPROVAL_SUPERSEDED',
    userId: 'superadmin',
    targetType: 'cleaning_stage_approval',
    beforeValue: { status: 'PENDING' },
    afterValue: {
      status: 'SUPERSEDED',
      stageKey: 'DRY_OUT',
      filterName: 'L8/AHU-89/SA/00-01',
      currentState: 'CLEANING_CYCLE_COMPLETED',
      reason: 'the filter advanced past this gated stage before the approval was decided, so it can no longer be approved or rejected',
    },
  };

  it('renders every placeholder — no literal {token} reaches the inspector', () => {
    const s = getAuditSummary(row, T);
    expect(s).not.toMatch(/\{[a-zA-Z]+\}/);
    expect(s).toContain('L8/AHU-89/SA/00-01');
    expect(s).toContain('Dry Out');
    // Prettified, not the raw enum key.
    expect(s).toContain('Cleaning Cycle Completed');
    expect(s).not.toContain('CLEANING_CYCLE_COMPLETED');
    expect(s).toContain('closed without a decision');
  });

  it('says WHY the request ended undecided', () => {
    expect(getAuditSummary(row, T)).toContain('can no longer be approved or rejected');
  });

  it('degrades cleanly when an older row carries no currentState', () => {
    const partial = { ...row, afterValue: { ...row.afterValue, currentState: undefined } };
    const s = getAuditSummary(partial, T);
    expect(s).not.toMatch(/\{[a-zA-Z]+\}/);
  });
});

// M72 (2026-07-15): 3 redacted rows existed in the live audit trail and every
// one rendered as an ordinary record — no badge, no reason, no redactor. These
// helpers back the badge/banner/export note that make a redaction visible.
describe('audit-helpers — redaction visibility', () => {
  const redacted = {
    action: 'LOGIN_SUCCESS',
    userId: 'EMP-004',
    beforeValue: null,
    afterValue: null,
    redactedAt: '2026-07-02T09:52:20.847Z',
    redactedBy: 'f8e5e6e9-db1b-4f87-99f4-dec13cb1cccb',
    redactedByName: 'superadmin',
    redactionReason: 'contained personal data',
  };

  it('flags a row carrying redactedAt', () => {
    expect(isRedacted(redacted)).toBe(true);
  });

  it('does not flag an ordinary row', () => {
    expect(isRedacted({ action: 'LOGIN_SUCCESS', redactedAt: null })).toBe(false);
    expect(isRedacted({ action: 'LOGIN_SUCCESS' })).toBe(false);
    expect(isRedacted(null)).toBe(false);
  });

  it('names the redactor and the reason', () => {
    expect(redactionDetail(redacted)).toEqual({ by: 'superadmin', reason: 'contained personal data' });
  });

  it('falls back to the raw id when the redactor account was deleted', () => {
    // User delete is a hard delete, so redactedByName can come back unresolved.
    // Attribution must degrade to the id, never vanish.
    const { redactedByName, ...noName } = redacted;
    expect(redactionDetail(noName).by).toBe('f8e5e6e9-db1b-4f87-99f4-dec13cb1cccb');
  });

  it('never renders an empty redactor or reason', () => {
    const bare = { redactedAt: '2026-07-02T09:52:20.847Z' };
    expect(redactionDetail(bare)).toEqual({ by: 'unknown user', reason: 'no reason recorded' });
  });

  it('builds a one-line note for flat PDF/Excel cells', () => {
    expect(redactionNote(redacted)).toBe('[REDACTED by superadmin: contained personal data]');
  });

  // The summary of a redacted row is built from a NULLed payload, so on its own
  // it reads exactly like a live record — this is what made the rows invisible.
  it('leaves the summary indistinguishable, which is why the note is required', () => {
    expect(getAuditSummary(redacted, T)).toBe(getAuditSummary({ action: 'LOGIN_SUCCESS', userId: 'EMP-004' }, T));
  });
});


/**
 * Re-authentication rows (2026-09-03). A re-auth is the §11 electronic
 * signature; before this it wrote no audit row at all, so an operator watching
 * the trail saw only the LOGIN rows around it and reasonably read those as the
 * re-auth result.
 */
describe('audit-helpers — re-authentication rows', () => {
  const row = (action: string, reauthAction?: string) => ({
    action, userId: 'oper7',
    afterValue: reauthAction ? { username: 'oper7', reauthAction } : { username: 'oper7' },
  });

  it('reads as a re-authentication, not a login', () => {
    expect(getAuditSummary(row('REAUTH_SUCCESS', 'UPDATE_DATETIME_CONFIG'), T))
      .toBe('User "oper7" re-authenticated to sign Update Date/Time Config');
    expect(getAuditSummary(row('REAUTH_FAILED', 'UPDATE_DATETIME_CONFIG'), T))
      .toBe('User "oper7" failed re-authentication for Update Date/Time Config');
  });

  it('names the signed action with its operator-facing label, not the raw constant', () => {
    // REAUTH_ACTIONS already carries the label the Action Re-auth config page
    // shows; reusing it keeps one name for the action across both screens.
    expect(getAuditSummary(row('REAUTH_SUCCESS', 'APPROVE_ADMIN_REQUEST'), T))
      .toContain('Approve / Reject Admin Request');
  });

  it('falls back to a title-cased key for an action with no label', () => {
    expect(getAuditSummary(row('REAUTH_SUCCESS', 'SOME_FUTURE_ACTION'), T))
      .toContain('Some Future Action');
  });

  it('stays a sentence when the row carries no action (the /auth/verify endpoint)', () => {
    expect(getAuditSummary(row('REAUTH_SUCCESS'), T))
      .toBe('User "oper7" re-authenticated to sign a sensitive action');
  });

  it('a rejected signature reports Fail, not Success', () => {
    expect(getAuditStatus('REAUTH_FAILED')).toBe('Fail');
    expect(getAuditStatus('REAUTH_SUCCESS')).toBe('Success');
  });

  it('has readable badge labels', () => {
    expect(formatActionLabel('REAUTH_SUCCESS')).toBe('Reauth Success');
    expect(formatActionLabel('REAUTH_FAILED')).toBe('Reauth Failed');
  });
});

// SEC-03 (2026-10-22): a test-send from Notification Settings is audited. Its two
// placeholders must be substituted, or the row reads "{testClause} by sa".
describe('audit-helpers — NOTIFICATION_TEST_SENT', () => {
  const row = (afterValue: Record<string, unknown>) => ({
    action: 'NOTIFICATION_TEST_SENT', userId: 'sa', targetType: 'system_config', targetId: 'notification-email', afterValue,
  });
  it('names the channel, the recipient and the outcome; a connection check sends nothing', () => {
    expect(getAuditSummary(row({ channel: 'EMAIL', recipient: 'qa@lab.test', mode: 'SEND', success: true }), T))
      .toBe('Test email to qa@lab.test by sa — succeeded');
    expect(getAuditSummary(row({ channel: 'SMS', recipient: '+919800000000', mode: 'SEND', success: false }), T))
      .toBe('Test SMS to +919800000000 by sa — failed');
    expect(getAuditSummary(row({ channel: 'EMAIL', recipient: null, mode: 'CONNECTION_CHECK', success: true }), T))
      .toBe('SMTP connection test by sa — succeeded');
    expect(getAuditSummary(row({ channel: 'EMAIL', recipient: 'x@y.z', mode: 'SEND', success: true }), T)).not.toMatch(/\{[a-zA-Z]+\}/);
  });
});

// INJ-04 (security audit 2026-12-10): "Get Latest Values" on the equipment group page records each typed address.
describe('audit-helpers — INSTRUMENT_URL_TESTED', () => {
  const row = (url: string, afterValue: Record<string, unknown>) => ({
    action: 'INSTRUMENT_URL_TESTED', userId: 'sup1', targetType: 'instrument_reading_url', targetId: url, afterValue,
  });
  it('names the address and the outcome, with no placeholder left', () => {
    const ok = getAuditSummary(row('http://10.0.0.9/r?api_key=[redacted]', { url: 'http://10.0.0.9/r?api_key=[redacted]', success: true, keys: 3 }), T);
    expect(ok).toBe('Instrument reading address "http://10.0.0.9/r?api_key=[redacted]" tested by sup1 — succeeded');
    const bad = getAuditSummary(row('http://10.0.0.9:81/x', { url: 'http://10.0.0.9:81/x', success: false }), T);
    expect(bad).toBe('Instrument reading address "http://10.0.0.9:81/x" tested by sup1 — failed');
    expect(bad).not.toMatch(/\{[a-zA-Z]+\}/);
  });
});

// AZ-06 (security audit 2026-12-10): every saved server copy of a downloaded report is recorded.
describe('audit-helpers — REPORT_COPY_SAVED', () => {
  it('names the report type and who saved the copy, with no placeholder left', () => {
    const exp = getAuditSummary({
      action: 'REPORT_COPY_SAVED', userId: 'qa1', targetType: 'Deviations', targetId: '6f1c…',
      afterValue: { file: 'Deviations/x.pdf', sha256: 'ab'.repeat(32), bytes: 120, format: 'PDF', exportId: '6f1c…', part: 1 },
    }, T);
    expect(exp).toBe('Server copy of the Deviations report saved by qa1');
    const rev = getAuditSummary({
      action: 'REPORT_COPY_SAVED', userId: 'qa1', targetType: 'Report Reviews', targetId: 'r1',
      afterValue: { file: 'Report Reviews/y.pdf', sha256: 'cd'.repeat(32), bytes: 99, format: 'PDF', reviewId: 'r1' },
    }, T);
    expect(rev).toBe('Server copy of the Report Reviews report saved by qa1');
    expect(rev).not.toMatch(/\{[a-zA-Z]+\}/);
  });
});

// AUTH-04 (security audit 2026-12-10): a session ended by the system after repeated wrong passwords.
describe('audit-helpers — SESSION_ENDED_PASSWORD_FAILURES', () => {
  it('says the system ended the session, not that the user logged out', () => {
    const text = getAuditSummary({
      action: 'SESSION_ENDED_PASSWORD_FAILURES', userId: 'sa1', targetType: 'session', targetId: 's-1',
      afterValue: { username: 'sa1', wrongPasswords: 3, attemptedFor: 'UPDATE_ROLE_CONFIG' },
    }, T);
    expect(text).toBe('Session of "sa1" ended by the system after repeated wrong passwords');
    expect(text).not.toMatch(/\{[a-zA-Z]+\}/);
  });
});

// 2026-12-01 (operator: "whatever date and time format is configured must come in
// all pages"). The inline changes, the detail modal's change list and its full
// record printed stored values: `2026-10-08T00:00:00.000Z`. Value shapes below are
// the ones digilog_db's audit_trail actually holds (createdAt/completedAt as
// instants; scheduledDate/windowStart as bare days; PM plannedDate as BOTH a bare
// day and a UTC-midnight instant).
describe('audit-helpers - dates inside audit values follow the configured format', () => {
  const D = (v: string) => `D(${v})`;
  const DT = (v: string) => `DT(${v})`;
  const fmt = auditDateFormatter(D, DT);

  it('an instant is a date and time; a bare day and a UTC-midnight instant are a date', () => {
    expect(fmt('2026-10-21T09:14:03.120Z')).toBe('DT(2026-10-21T09:14:03.120Z)');
    expect(fmt('2026-10-08')).toBe('D(2026-10-08)');
    expect(fmt('2026-10-08T00:00:00.000Z')).toBe('D(2026-10-08T00:00:00.000Z)');
    expect(fmt('2026-10-08T00:00:00Z')).toBe('D(2026-10-08T00:00:00Z)');
  });

  it('anything that is not a date is left alone', () => {
    for (const v of ['APPROVED', '2026', 'AHU-2026-10', '12', '', 5, true, null, undefined, { at: '2026-10-08' }]) {
      expect(fmt(v)).toBeNull();
    }
  });

  it('maskAuditValue: a sensitive key stays masked even when its value looks like a date', () => {
    expect(maskAuditValue('passwordChangedAt', '2026-10-21T09:14:03.120Z', fmt)).toBe('••••••');
    expect(maskAuditValue('completedAt', '2026-10-21T09:14:03.120Z', fmt)).toBe('DT(2026-10-21T09:14:03.120Z)');
    expect(maskAuditValue('status', 'CLOSED', fmt)).toBe('CLOSED');
    expect(maskAuditValue('completedAt', null, fmt)).toBe('-');
    // Without a formatter the value is shown as stored (older callers, exports).
    expect(maskAuditValue('completedAt', '2026-10-21T09:14:03.120Z')).toBe('2026-10-21T09:14:03.120Z');
  });

  it('diffAuditValues formats both sides of a changed date', () => {
    expect(diffAuditValues({ plannedDate: '2026-10-08T00:00:00.000Z', remarks: 'a' }, { plannedDate: '2026-10-21T00:00:00.000Z', remarks: 'a' }, fmt))
      .toEqual([{ field: 'Planned Date', from: 'D(2026-10-08T00:00:00.000Z)', to: 'D(2026-10-21T00:00:00.000Z)' }]);
  });

  it('with the real formatters: DD/MM/YYYY, 12-hour, Asia/Kolkata', () => {
    const real = auditDateFormatter(
      (v) => formatDateValue(new Date(v), 'DD/MM/YYYY', 'Asia/Kolkata'),
      (v) => `${formatDateValue(new Date(v), 'DD/MM/YYYY', 'Asia/Kolkata')} ${formatTimeValue(new Date(v), '12-hour', 'Asia/Kolkata')}`,
    );
    // A DATE column never gains the 05:30 AM that UTC midnight is in India.
    expect(real('2026-10-08T00:00:00.000Z')).toBe('08/10/2026');
    expect(real('2026-10-08')).toBe('08/10/2026');
    expect(real('2026-10-21T09:14:03.120Z')).toMatch(/^21\/10\/2026 0?2:44/);
  });
});

// 2026-12-02 (A14): the bare-day and UTC-midnight branches format a CALENDAR DAY
// (lib/date-column), so west of UTC a DATE value is not shown a day early.
describe('audit-helpers - a DATE value west of UTC keeps its day', () => {
  it('with the page formatters in New York: bare day and UTC midnight stay on their day; an instant moves to New York time', () => {
    const ny = auditDateFormatter(
      (v) => formatDateColumn(v, 'MM/DD/YYYY'),
      (v) => `${formatDateValue(new Date(v), 'MM/DD/YYYY', 'America/New_York')} ${formatTimeValue(new Date(v), '24-hour', 'America/New_York')}`,
    );
    expect(ny('2026-10-08')).toBe('10/08/2026');
    expect(ny('2026-10-08T00:00:00.000Z')).toBe('10/08/2026');
    expect(ny('2026-10-08T00:00:00Z')).toBe('10/08/2026');
    // a real instant is still a timestamp in the configured zone
    expect(ny('2026-10-08T03:00:00.000Z')).toBe('10/07/2026 23:00');
  });
});
