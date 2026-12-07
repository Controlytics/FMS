import { REAUTH_ACTIONS } from '@digilog/shared';

export const ACTION_COLORS: Record<string, string> = {
  // Authentication
  LOGIN_SUCCESS: 'bg-green-100 text-green-700 border-green-200',
  LOGIN: 'bg-green-100 text-green-700 border-green-200',
  LOGOUT: 'bg-slate-100 text-slate-700 border-slate-200',
  LOGIN_FAILED: 'bg-red-100 text-red-700 border-red-200',
  // Re-authentication = the §11 electronic signature. Teal, not the login
  // green, so an inspector can tell a signature from a session at a glance.
  REAUTH_SUCCESS: 'bg-teal-100 text-teal-700 border-teal-200',
  REAUTH_FAILED: 'bg-red-100 text-red-700 border-red-200',
  SESSION_TIMEOUT: 'bg-slate-100 text-slate-700 border-slate-200',
  FORCED_LOGOUT: 'bg-orange-100 text-orange-700 border-orange-200',

  // User Management
  USER_CREATED: 'bg-blue-100 text-blue-700 border-blue-200',
  USER_UPDATED: 'bg-cyan-100 text-cyan-700 border-cyan-200',
  USER_DELETED: 'bg-red-100 text-red-700 border-red-200',
  BULK_USER_DELETED: 'bg-red-100 text-red-700 border-red-200',
  USER_ENABLED: 'bg-green-100 text-green-700 border-green-200',
  USER_DISABLED: 'bg-orange-100 text-orange-700 border-orange-200',
  ACCOUNT_LOCKED: 'bg-red-100 text-red-700 border-red-200',
  // 2026-12-02: an administrator's Lock (reason in the reason column).
  ACCOUNT_LOCKED_BY_ADMIN: 'bg-red-100 text-red-700 border-red-200',
  ACCOUNT_UNLOCKED: 'bg-green-100 text-green-700 border-green-200',
  // 2026-12-04: status changes the system makes at sign-in.
  ACCOUNT_AUTO_UNLOCKED: 'bg-green-100 text-green-700 border-green-200',
  ACCOUNT_EXPIRY_AUTO_CLEARED: 'bg-green-100 text-green-700 border-green-200',
  ACCOUNT_ENABLED_AT_LOGIN: 'bg-green-100 text-green-700 border-green-200',
  PASSWORD_CHANGED: 'bg-amber-100 text-amber-700 border-amber-200',
  PASSWORD_RESET: 'bg-amber-100 text-amber-700 border-amber-200',
  PASSWORD_EXPIRED: 'bg-orange-100 text-orange-700 border-orange-200',
  PROFILE_UPDATED: 'bg-cyan-100 text-cyan-700 border-cyan-200',
  ROLE_ASSIGNED: 'bg-violet-100 text-violet-700 border-violet-200',

  // Configuration
  CONFIG_CHANGED: 'bg-purple-100 text-purple-700 border-purple-200',

  // Role Management
  ROLE_CREATED: 'bg-violet-100 text-violet-700 border-violet-200',
  ROLE_UPDATED: 'bg-violet-100 text-violet-700 border-violet-200',
  ROLE_DELETED: 'bg-red-100 text-red-700 border-red-200',

  // Backup
  BACKUP_CREATED: 'bg-teal-100 text-teal-700 border-teal-200',
  BACKUP_RESTORED: 'bg-teal-100 text-teal-700 border-teal-200',

  // Services page (2026-12-04): a change to what runs on the server.
  SERVICE_RESTART_REQUESTED: 'bg-red-100 text-red-700 border-red-200',
  SCHEDULED_JOB_STOPPED: 'bg-red-100 text-red-700 border-red-200',
  SCHEDULED_JOB_STARTED: 'bg-emerald-100 text-emerald-700 border-emerald-200',
  SCHEDULED_JOB_RUN_REQUESTED: 'bg-amber-100 text-amber-700 border-amber-200',

  // Data & Approvals
  DATA_VIEWED: 'bg-slate-100 text-slate-700 border-slate-200',
  DATA_EXPORTED: 'bg-slate-100 text-slate-700 border-slate-200',
  APPROVAL_REQUESTED: 'bg-amber-100 text-amber-700 border-amber-200',
  APPROVAL_GRANTED: 'bg-green-100 text-green-700 border-green-200',
  APPROVAL_REJECTED: 'bg-red-100 text-red-700 border-red-200',
  UNAUTHORIZED_ACTION_ATTEMPT: 'bg-red-100 text-red-700 border-red-200',

  // Entity Template Management
  ASSET_TEMPLATE_CREATED: 'bg-indigo-100 text-indigo-700 border-indigo-200',
  ASSET_TEMPLATE_UPDATED: 'bg-indigo-100 text-indigo-700 border-indigo-200',
  ASSET_TEMPLATE_DELETED: 'bg-red-100 text-red-700 border-red-200',
  ASSET_TEMPLATE_VERSION_CREATED: 'bg-indigo-100 text-indigo-700 border-indigo-200',

  // Entity Instance Management
  ASSET_CREATED: 'bg-emerald-100 text-emerald-700 border-emerald-200',
  ASSET_UPDATED: 'bg-emerald-100 text-emerald-700 border-emerald-200',
  ASSET_STATUS_CHANGED: 'bg-amber-100 text-amber-700 border-amber-200',
  ASSET_DELETED: 'bg-red-100 text-red-700 border-red-200',

  // Entity Relationships
  ASSET_RELATIONSHIP_CREATED: 'bg-sky-100 text-sky-700 border-sky-200',
  ASSET_RELATIONSHIP_DELETED: 'bg-red-100 text-red-700 border-red-200',

  // Entity Identifiers
  ASSET_IDENTIFIER_CREATED: 'bg-lime-100 text-lime-700 border-lime-200',
  ASSET_IDENTIFIER_DELETED: 'bg-red-100 text-red-700 border-red-200',

  // Manual data management (Config → Filter Data Management, 2026-08-27).
  // Amber/red rather than the usual green-for-create: every one of these is a
  // hand-keyed change to operational history and should catch an inspector's
  // eye in a list of workflow-generated rows.
  MANUAL_RECORD_CREATED: 'bg-amber-100 text-amber-700 border-amber-200',
  MANUAL_RECORD_UPDATED: 'bg-amber-100 text-amber-700 border-amber-200',
  MANUAL_RECORD_DELETED: 'bg-red-100 text-red-700 border-red-200',
  AUDIT_RECORD_UPDATED: 'bg-red-100 text-red-700 border-red-200',

  // Alarm Management — RETAINED per 21 CFR Part 11. The alarm subsystem
  // was retired 2026-05-17, but historic audit rows with these actions may
  // still exist and must continue to render with their original badge.
  // Do NOT delete these entries on dead-code sweeps.
  ALARM_ACKNOWLEDGED: 'bg-amber-100 text-amber-700 border-amber-200',
  ALARM_CLEARED: 'bg-emerald-100 text-emerald-700 border-emerald-200',
};

// Actions that represent failures
export const FAIL_ACTIONS = new Set([
  'LOGIN_FAILED',
  'UNAUTHORIZED_ACTION_ATTEMPT',
  'ACCOUNT_LOCKED',
  // Drives the Status column: a rejected signature must read "Fail", not
  // "Success", wherever the row appears.
  'REAUTH_FAILED',
]);

export function getAuditStatus(action: string): 'Success' | 'Fail' {
  return FAIL_ACTIONS.has(action) ? 'Fail' : 'Success';
}

/**
 * 2026-05-20: human-friendly action badge label.
 *
 * The audit table previously rendered the raw constant (ASSET_IDENTIFIER_CREATED)
 * which is operator-unfriendly. This formatter returns a short title-cased
 * label, with dynamic specialisation for identifier rows where the type
 * (RFID / QR / BARCODE) is the meaningful detail.
 *
 * For unknown / generic actions it falls back to title-casing the snake_case
 * key (STATE_TRANSITION → "State Transition") so badges always render
 * presentably even when a new action key lands without an explicit override.
 */
// Block / Area / AHU / Filter kind → display label. Rows carry the kind on
// afterValue.templateKind (new rows) or afterValue.kind (typed filter rows).
const KIND_LABELS: Record<string, string> = { BLOCK: 'Block', AREA: 'Area', AHU: 'AHU', FILTER: 'Filter' };
const kindLabel = (k: unknown): string => (typeof k === 'string' && KIND_LABELS[k]) || '';

// Human record type for {recordType} (generic CREATED/UPDATED/DELETED rows).
// Title-cases the targetType (cleaning_profile → "Cleaning Profile") with a few
// acronym overrides so PM/AHU read correctly.
const RECORD_TYPE_OVERRIDES: Record<string, string> = {
  pm_schedule: 'PM Schedule',
  // 2026-08-27: targetTypes written by the Filter Data Management retrofit.
  // {recordType} is what makes three generic MANUAL_RECORD_* actions read
  // specifically, so every targetType they emit needs a presentable label.
  pm_schedule_entry: 'PM Entry',
  block_change_request: 'Block Change Request',
  retired_filter: 'Retired Filter',
  audit_trail: 'Audit',
  // 2026-09-05: Stage Approvals page SUPER_ADMIN edit.
  cleaning_stage_approval: 'Stage Approval',
};

/**
 * Actions whose `{reason}` is the operator's typed justification, held in the
 * audit row's own `reason` COLUMN rather than in before/afterValue.
 *
 * The generic `{reason}` resolution below reads before/afterValue only, so for
 * these actions it produced an empty string — the AUDIT_RECORD_DELETED /
 * _REDACTED templates have shipped a blank `reason: ""` since 2026-07-01. The
 * column takes priority only for this set, so no existing row's rendering
 * changes (a BlockChangeRequest snapshot, for instance, has its own unrelated
 * `reason` field in afterValue).
 */
const JUSTIFICATION_ACTIONS = new Set([
  // A written-off PM: the operator's reason is the whole point of the row.
  'PM_TASK_SKIPPED',
  'MANUAL_RECORD_CREATED', 'MANUAL_RECORD_UPDATED', 'MANUAL_RECORD_DELETED',
  'AUDIT_RECORD_UPDATED', 'AUDIT_RECORD_DELETED', 'AUDIT_RECORD_REDACTED',
  'AUDIT_RECORDS_BULK_DELETED', 'AUDIT_RECORDS_BULK_REDACTED',
  // 2026-12-01 (operator: every remark and reason is mandatory and goes into the
  // audit trail): these rows now carry the typed text in the reason column.
  // CYCLE_STARTED is deliberately NOT here: its {reason} is the cleaning REASON
  // (PM / Breakdown); its typed justification shows in the Reason column.
  // STAGE_APPROVAL_SUPERSEDED is not here either: the system writes it, and its
  // {reason} is a system sentence in afterValue.
  'STATE_TRANSITION', 'BYPASS_DEVIATION', 'CYCLE_TERMINATED',
  'FILTER_RETIRED', 'FILTER_REPLACED',
  'STAGE_APPROVAL_APPROVED', 'STAGE_APPROVAL_REJECTED',
  'PM_SCHEDULE_CREATED', 'PM_SCHEDULE_UPDATED', 'PM_SCHEDULE_DELETED', 'PM_SCHEDULE_IMPORTED',
  'PM_SCHEDULE_REVIEWED', 'PM_SCHEDULE_APPROVED', 'PM_SCHEDULE_REJECTED',
  'PM_SCHEDULE_REVIEW_MODIFIED', 'PM_SCHEDULE_EDIT_REQUESTED', 'PM_SCHEDULE_RESUBMITTED',
  'REPLACEMENT_SCHEDULE_UPLOADED', 'REPLACEMENT_SCHEDULE_REVIEWED', 'REPLACEMENT_SCHEDULE_APPROVED',
  'REPLACEMENT_SCHEDULE_REJECTED', 'REPLACEMENT_SCHEDULE_REVIEW_MODIFIED', 'REPLACEMENT_SCHEDULE_RESUBMITTED',
  'APPROVED_RECORD_CHANGED', // 2026-12-07: an approved filter / PM visit / replacement row edited (reason column)
  'REPORT_REVIEW_SUBMITTED', 'REPORT_REVIEW_REVIEWED', 'REPORT_REVIEW_APPROVED', 'REPORT_REVIEW_REJECTED',
  'BLOCK_CHANGE_REQUESTED', 'BLOCK_CHANGE_APPROVED', 'BLOCK_CHANGE_REJECTED',
  // AHU ON / OFF + FCR (2026-12-01): request and decision remarks are in the
  // reason column (AHU_STATE_CHANGED carries the switch remarks; AHU_STATE_REQUEST_DONE
  // since 2026-12-05, when the receiver switches the AHU with no approval step).
  // FCR_TASK_COMPLETED is NOT here: the system writes it, its reason is a
  // system sentence naming the item.
  'AHU_STATE_REQUESTED', 'AHU_STATE_APPROVED', 'AHU_STATE_REQUEST_DONE', 'AHU_STATE_REJECTED', 'AHU_STATE_CHANGED',
  'FCR_REQUESTED', 'FCR_APPROVED', 'FCR_ACKNOWLEDGED', 'FCR_REJECTED',
  'FILTER_REVIEWED', 'FILTER_APPROVED', 'FILTER_REJECTED', 'FILTER_RESUBMITTED',
  'ADMIN_REQUEST_SUBMITTED', 'ADMIN_REQUEST_APPROVED', 'ADMIN_REQUEST_REJECTED',
  'ASSET_IDENTIFIER_CREATED', 'ASSET_IDENTIFIER_DELETED',
  'PASSWORD_RESET', 'PASSWORD_RESET_REQUESTED', 'PASSWORD_RESET_REQUEST_APPROVED', 'PASSWORD_RESET_REQUEST_REJECTED',
  'USER_CREATED', 'USER_UPDATED', 'USER_DELETED', 'BULK_USER_DELETED', 'USER_ENABLED', 'USER_DISABLED',
  'ACCOUNT_LOCKED_BY_ADMIN', 'ACCOUNT_UNLOCKED', 'ROLE_ASSIGNED', 'ROLE_CREATED', 'ROLE_UPDATED', 'ROLE_DELETED',
  'FILTER_LIFECYCLE_STATE_CHANGED',
  // Services page (2026-12-04): the typed reason is in the reason column.
  'SERVICE_RESTART_REQUESTED', 'SCHEDULED_JOB_STOPPED', 'SCHEDULED_JOB_STARTED', 'SCHEDULED_JOB_RUN_REQUESTED',
]);

/**
 * Where a row's typed text lived in afterValue BEFORE 2026-12-01, per action,
 * checked from each writer. Rows written before the text reached the reason
 * column keep their meaning through these; new rows keep the afterValue copy too
 * (contract rule 2), so the two agree. Read FIRST, before the column, because a
 * record keyed in on the Filter Data Management console writes its own change
 * reason in the column while afterValue.remarks holds the record's remarks.
 *
 * Per action on purpose, never one generic chain: a REPORT_REVIEW_APPROVED row
 * carries both reviewRemarks and approvalRemarks, and a block-change decision's
 * snapshot would otherwise hand the REQUESTER's reason to the approver.
 */
const LEGACY_REASON_KEYS: Readonly<Record<string, readonly string[]>> = {
  CYCLE_TERMINATED: ['justification'],
  BYPASS_DEVIATION: ['justification'],
  FILTER_RETIRED: ['remarks'],
  FILTER_REPLACED: ['remarks'],
  STAGE_APPROVAL_APPROVED: ['remarks'],
  STAGE_APPROVAL_REJECTED: ['remarks'],
  FILTER_REVIEWED: ['reviewRemarks'],
  FILTER_APPROVED: ['approvalRemarks'],
  FILTER_REJECTED: ['rejectionRemarks'],
  PM_SCHEDULE_REVIEWED: ['remarks'],
  PM_SCHEDULE_APPROVED: ['comment'],
  PM_SCHEDULE_REJECTED: ['remarks'],
  REPLACEMENT_SCHEDULE_REVIEWED: ['remarks'],
  REPLACEMENT_SCHEDULE_APPROVED: ['comment'],
  REPLACEMENT_SCHEDULE_REJECTED: ['remarks'],
  REPORT_REVIEW_REVIEWED: ['reviewRemarks'],
  REPORT_REVIEW_APPROVED: ['approvalRemarks'],
  // Rejected at review: only reviewRemarks is set. At approval: approvalRemarks
  // is the rejection, reviewRemarks the earlier review.
  REPORT_REVIEW_REJECTED: ['approvalRemarks', 'reviewRemarks'],
  BLOCK_CHANGE_APPROVED: ['comment'],
  BLOCK_CHANGE_REJECTED: ['comment'],
  PASSWORD_RESET_REQUEST_REJECTED: ['notes'],
};

const nonBlank = (v: unknown): string => (typeof v === 'string' && v.trim() ? v.trim() : '');

/**
 * The operator's typed reason / remarks for a row, or '' when it has none.
 * Only for JUSTIFICATION_ACTIONS: the afterValue copy for that action, then the
 * reason column.
 */
export function typedAuditReason(record: any): string {
  const action = record?.action as string;
  if (!JUSTIFICATION_ACTIONS.has(action)) return '';
  const after = record?.afterValue || {};
  for (const key of LEGACY_REASON_KEYS[action] ?? []) {
    const v = nonBlank(after[key]);
    if (v) return v;
  }
  return nonBlank(record?.reason);
}

const ACTION_BADGE_OVERRIDES: Record<string, (after: any, before: any) => string> = {
  ASSET_IDENTIFIER_CREATED: (after) => {
    const t = (after?.identifierType as string) || '';
    return t ? `${t} Added` : 'Identifier Added';
  },
  ASSET_IDENTIFIER_DELETED: (after, before) => {
    const t = (after?.identifierType as string) || (before?.identifierType as string) || '';
    return t ? `${t} Removed` : 'Identifier Removed';
  },
  // Block / Area / AHU / Filter lifecycle — badge names the specific kind when known.
  ASSET_CREATED: (after) => `${kindLabel(after?.templateKind ?? after?.kind) || 'Record'} Created`,
  ASSET_UPDATED: (after) => `${kindLabel(after?.templateKind ?? after?.kind) || 'Record'} Updated`,
  ASSET_STATUS_CHANGED: (after, before) => `${kindLabel(after?.templateKind ?? before?.templateKind ?? after?.kind) || 'Record'} Status Changed`,
  ASSET_DELETED: (after, before) => `${kindLabel(after?.templateKind ?? before?.templateKind ?? after?.kind) || 'Record'} Deactivated`,
  ASSET_RELATIONSHIP_CREATED: () => 'Placed Under Parent',
  ASSET_RELATIONSHIP_DELETED: () => 'Removed From Parent',
};

function titleCase(snake: string): string {
  return snake
    .split('_')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
}

export function formatActionLabel(action: string, afterValue?: any, beforeValue?: any): string {
  const override = ACTION_BADGE_OVERRIDES[action];
  if (override) return override(afterValue ?? {}, beforeValue ?? {});
  return titleCase(action);
}

/**
 * Human-friendly "target" label for a row (used in the exported report column),
 * avoiding internal words like "asset_instance". Names the Block / Area / AHU /
 * Filter kind when the row carries it; hierarchy links read as "Hierarchy Link".
 */
export function friendlyTargetType(record: any): string {
  const tt = record?.targetType;
  const after = record?.afterValue || {};
  const before = record?.beforeValue || {};
  if (tt === 'asset_instance') return kindLabel(after.templateKind ?? after.kind ?? before.templateKind) || 'Record';
  if (tt === 'asset_relationship') return 'Hierarchy Link';
  return tt ? titleCase(String(tt)) : '-';
}

export function getAuditSummary(record: any, templates: Record<string, string>): string {
  const actor = record.userId || 'System';
  const before = record.beforeValue || {};
  const after = record.afterValue || {};
  const targetType = record.targetType || '';

  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const nonUuid = (v: unknown): string => (typeof v === 'string' && !UUID_RE.test(v) ? v : '');
  const targetUser = after.username || before.username || nonUuid(record.targetId) || '';
  const isSelf = targetUser === actor;
  // 2026-05-20 fix: targetName falls through to filterName (CYCLE_STARTED +
  // other filter-scoped events store filterName, not name) and equipmentName.
  const targetName = after.name || before.name || after.label || before.label
    || after.filterName || before.filterName
    || after.equipmentName || before.equipmentName
    || nonUuid(record.targetId) || '';
  const configKey = nonUuid(record.targetId) || targetType || '';
  const version = after.versionNumber || after.version || before.versionNumber || before.version || '';
  const sourceName = after.sourceName || before.sourceName || '';
  // Block / Area / AHU / Filter kind labels. entityKind = this record's kind;
  // sourceKind = the parent in a hierarchy link; targetKind = the child. Older
  // rows lack these → fall back to neutral, jargon-free words.
  const entityKind = kindLabel(after.templateKind ?? before.templateKind ?? after.kind ?? before.kind) || 'record';
  const sourceKind = kindLabel(after.sourceKind ?? before.sourceKind) || 'parent';
  const targetKind = kindLabel(after.targetKind ?? before.targetKind ?? after.templateKind ?? after.kind) || 'item';
  // A create-under-parent is a single ASSET_CREATED row carrying the parent:
  // {parentClause} => ' under <ParentKind> "<ParentName>"' (or '' when no parent).
  const parentName = after.parentName || before.parentName || '';
  const parentClause = parentName ? ` under ${kindLabel(after.parentKind ?? before.parentKind) || 'parent'} "${parentName}"` : '';
  const recordType = targetType ? (RECORD_TYPE_OVERRIDES[targetType] || titleCase(targetType)) : 'record';
  const beforeStatus = before.status || '';
  const afterStatus = after.status || '';
  // {signedAction} — what a re-authentication actually signed. The raw constant
  // (UPDATE_DATETIME_CONFIG) is not inspector-readable, so prefer the operator-
  // facing label the Action Re-auth config page already shows for it.
  const rawSigned = (after.reauthAction as string) || '';
  const signedAction = rawSigned
    ? ((REAUTH_ACTIONS as Record<string, { label: string }>)[rawSigned]?.label || titleCase(rawSigned))
    : 'a sensitive action';
  const identifierType = after.identifierType || before.identifierType || '';
  const identifierValue = after.identifierValue || before.identifierValue || '';
  // 2026-05-20 fix: {reason} was in the CYCLE_STARTED template (per
  // packages/shared/src/types/audit-templates.ts:342) but had no substitution
  // here — rendered as literal "{reason}" on every cycle-start row. Read
  // cleaningReasonLabel (human-readable) with fallback to the key.
  // For JUSTIFICATION_ACTIONS {reason} is the typed text ONLY: a payload's own
  // `reason` field there is something else (a block-change snapshot carries the
  // REQUESTER's reason, which must never read as the approver's).
  const reason = JUSTIFICATION_ACTIONS.has(record.action) ? typedAuditReason(record) : (after.cleaningReasonLabel || before.cleaningReasonLabel
    || after.cleaningReasonKey || before.cleaningReasonKey
    || after.reason || before.reason || '');

  // 2026-05-20 fix: add {stage} (checklist/state-transition rows have
  // afterValue.stage / afterValue.state) and generic {status} (many flows
  // store status without before/after split). These were used by templates
  // but had no substitution → rendered as literal "{stage}".
  const stage = (after.stage as string) || (after.state as string) || '';
  // 2026-05-20: explicit "from" stage for STATE_TRANSITION rows, reads only
  // beforeValue so it never collides with the post-transition stage. Genesis
  // transitions (state-machine entry, e.g. WASH_IN with no prior state) are
  // the operator scanning a filter that's awaiting its first cleaning cycle,
  // so render the "from" half as "To Be Cleaned" — the user-facing label
  // for that pre-cycle lifecycle state.
  const fromStageRaw = (before.stage as string) || (before.state as string) || '';
  const fromStage = fromStageRaw || 'To Be Cleaned';
  const status = (after.status as string) || (before.status as string) || afterStatus || beforeStatus || '';

  // 2026-06-22 fix: the stage-interlock templates (STAGE_APPROVAL_APPROVED /
  // _REJECTED) use {stageKey}, {filterName}, {rejectToStateKey}. The audit rows
  // carry them in afterValue, but they had no substitution here → rendered as
  // literal "{stageKey}" / "{filterName}". Prettify the stage keys for display
  // (WASH_OUT → "Wash Out") to match the rest of the cleaning UI.
  const stageKeyRaw = (after.stageKey as string) || (before.stageKey as string) || '';
  const stageKey = stageKeyRaw ? titleCase(stageKeyRaw) : '';
  const rejectToStateKeyRaw = (after.rejectToStateKey as string) || (before.rejectToStateKey as string) || '';
  const rejectToStateKey = rejectToStateKeyRaw ? titleCase(rejectToStateKeyRaw) : '';
  const filterName = (after.filterName as string) || (before.filterName as string) || '';
  // 2026-07-15: {currentState} for STAGE_APPROVAL_SUPERSEDED — the lifecycle state
  // the filter had already reached when its approval request was closed undecided.
  // Prettified like the other stage keys (CLEANING_CYCLE_COMPLETED → "Cleaning Cycle
  // Completed"). Same omission as the 2026-05-20 / 2026-06-22 fixes above: a template
  // placeholder with no substitution here renders literally.
  const currentStateRaw = (after.currentState as string) || (before.currentState as string) || '';
  const currentState = currentStateRaw ? titleCase(currentStateRaw) : '';

  // 2026-08-10: {oldFilterName} / {newFilterName} for FILTER_REPLACED. Same
  // omission class as the 2026-05-20 / 06-22 / 07-15 fixes above — a template
  // placeholder with no substitution here renders literally. `oldFilterName`
  // falls back to targetName because the read-time enrichment in audit/routes.ts
  // stamps the OLD filter's name (targetId IS oldFilterId), so a row predating
  // the stored field still reads correctly.
  const oldFilterName = (after.oldFilterName as string) || (before.oldFilterName as string) || targetName || '';
  const newFilterName = (after.newFilterName as string) || (before.newFilterName as string) || '';

  // 2026-09-02 — admin-request attribution. A placeholder with no substitution
  // here renders LITERALLY (same omission class as the 2026-05-20 / 06-22 /
  // 07-15 / 08-10 fixes above), so every one of these must stay registered.
  //
  // Built as clauses rather than bare fields so rows written before this change
  // — which have a requesterEmployeeId but no requesterRole — read correctly
  // instead of trailing an empty "()".
  const requesterId = (after.requesterEmployeeId as string) || (before.requesterEmployeeId as string) || '';
  const requesterRole = (after.requesterRole as string) || (before.requesterRole as string) || '';
  const requesterClause = requesterId
    ? `requested by ${requesterId}${requesterRole ? ` (${requesterRole})` : ''}`
    : 'requested by an unidentified user';
  const actorRole = record.userRole || 'unknown role';
  // Only present on an approval whose action was a deliberate no-op — the
  // account was already in the requested state. Silence on every other row.
  const outcomeClause = after.actionTaken === false && after.outcome
    ? ` — ${after.outcome}`
    : '';
  // Why a request was refused. Rejections carry no outcome, so without this the
  // scanned line said only THAT it was rejected, never why — the one fact the
  // requester needs. Rows predating the field render with no trailing clause.
  const rejectionRemarks = (after.adminRemarks as string) || '';
  const remarksClause = rejectionRemarks ? ` — reason: ${rejectionRemarks}` : '';

  // 2026-10-22 (SEC-03) — NOTIFICATION_TEST_SENT. Registered for the same reason
  // as every clause above: an unsubstituted placeholder renders literally.
  const testClause = after.mode === 'CONNECTION_CHECK'
    ? 'SMTP connection test'
    : `Test ${after.channel === 'SMS' ? 'SMS' : 'email'}${after.recipient ? ` to ${after.recipient}` : ''}`;
  const testOutcome = after.success === true ? 'succeeded' : after.success === false ? 'failed' : 'outcome not recorded';

  const replacePlaceholders = (tpl: string) => {
    // {reason} is the operator's typed text (2026-12-01). With none, its LABELLED
    // segment leaves the template (` — remarks: "{reason}"`, `; justification:
    // "{reason}"`, ` with reason "{reason}"`), so an older row ends cleanly
    // instead of on a dangling "remarks:". With text, it is substituted LAST,
    // after the empty-quote clean-up below, so a remark that itself starts or
    // ends with a quote is printed exactly as typed.
    const shaped = reason
      ? tpl
      : tpl.replace(/\s*(?:[—–;,]\s*)?(?:with\s+)?(?:reason|remarks|justification|comment)\s*:?\s*"\{reason\}"/gi, '')
        .replace(/\s*"\{reason\}"/g, '');
    const filled = shaped
      .replace(/\{requesterClause\}/g, requesterClause)
      .replace(/\{actorRole\}/g, actorRole)
      .replace(/\{outcomeClause\}/g, outcomeClause)
      .replace(/\{remarksClause\}/g, remarksClause)
      .replace(/\{testClause\}/g, testClause)
      .replace(/\{testOutcome\}/g, testOutcome)
      .replace(/\{actor\}/g, actor)
      .replace(/\{targetUser\}/g, targetUser || actor)
      .replace(/\{targetName\}/g, targetName)
      .replace(/\{configKey\}/g, configKey)
      .replace(/\{targetType\}/g, targetType || 'Data')
      .replace(/\{version\}/g, String(version))
      .replace(/\{entityKind\}/g, entityKind)
      .replace(/\{recordType\}/g, recordType)
      .replace(/\{parentClause\}/g, parentClause)
      .replace(/\{sourceKind\}/g, sourceKind)
      .replace(/\{targetKind\}/g, targetKind)
      .replace(/\{sourceName\}/g, sourceName)
      .replace(/\{beforeStatus\}/g, beforeStatus)
      .replace(/\{afterStatus\}/g, afterStatus)
      .replace(/\{signedAction\}/g, signedAction)
      .replace(/\{identifierType\}/g, identifierType)
      .replace(/\{identifierValue\}/g, identifierValue)
      .replace(/\{stage\}/g, stage)
      .replace(/\{fromStage\}/g, fromStage)
      .replace(/\{status\}/g, status)
      .replace(/\{stageKey\}/g, stageKey)
      .replace(/\{filterName\}/g, filterName)
      .replace(/\{rejectToStateKey\}/g, rejectToStateKey)
      .replace(/\{currentState\}/g, currentState)
      .replace(/\{oldFilterName\}/g, oldFilterName)
      .replace(/\{newFilterName\}/g, newFilterName);
    // Drop empty quoted placeholders: an unnamed record (e.g. a PM schedule
    // review/approve row carries no name — the AHU is shown separately) would
    // otherwise render 'PM schedule "" reviewed by EMP-123'. An empty "" is
    // always a missing-value artifact, never intentional, so collapse it and
    // tidy the resulting whitespace.
    return filled
      .replace(/\s*""/g, '').replace(/[ \t]{2,}/g, ' ').trim()
      // A function, so a `$&` / `$1` typed in a remark is not read as a pattern.
      .replace(/\{reason\}/g, () => reason);
  };

  // Self-action handling: check for _SELF variant
  const selfActions = ['USER_UPDATED', 'PROFILE_UPDATED', 'PASSWORD_CHANGED'];
  if (isSelf && selfActions.includes(record.action)) {
    const selfKey = record.action + '_SELF';
    const selfTemplate = templates[selfKey];
    if (selfTemplate) {
      return replacePlaceholders(selfTemplate);
    }
  }

  const template = templates[record.action];
  if (template) {
    return replacePlaceholders(template);
  }

  // Fallback for unknown actions — avoid showing UUIDs as "names"
  // A sparse row with no action (Filter Data Management lists raw rows) must
  // not throw while rendering its description.
  const label = String(record.action ?? 'unknown action').replace(/_/g, ' ').toLowerCase();
  const name = nonUuid(targetName) || nonUuid(targetUser);
  return name ? `${label} — "${name}" by ${actor}` : `${label} by ${actor}`;
}

/**
 * Redaction display helpers.
 *
 * Redaction is this system's VISIBLE, chain-preserving alternative to physically
 * deleting an audit row: the payload is NULLed but the checksum + chain link
 * survive, and redactedAt/redactedBy/redactionReason record who masked it and why.
 * Rendered identically to a live row it does neither job — an inspector sees a
 * record with an empty before/after and no hint that anything was removed. So the
 * marker goes on every surface that shows a record: the table, the detail modal,
 * and the PDF/Excel exports (the export is the artifact an inspector receives).
 */
export function isRedacted(record: any): boolean {
  return !!record?.redactedAt;
}

export interface RedactionDetail { by: string; reason: string; }

/** Who masked the payload and why, with fallbacks. Check isRedacted() first. */
export function redactionDetail(record: any): RedactionDetail {
  return {
    // redactedByName is the backend's read-time username lookup; it falls back to
    // the raw id when the redactor's account was since deleted.
    by: record?.redactedByName || record?.redactedBy || 'unknown user',
    reason: record?.redactionReason || 'no reason recorded',
  };
}

/** One-line note for flat surfaces (PDF / Excel cells) that can't render markup. */
export function redactionNote(record: any): string {
  const { by, reason } = redactionDetail(record);
  return `[REDACTED by ${by}: ${reason}]`;
}

/**
 * Audit Trail PDF / Excel columns, in order (report-labels keys). `reason` is
 * the row's reason COLUMN (2026-12-01): every remark and reason the app asks for
 * lands there, and an export without it carried none of them.
 */
export const AUDIT_EXPORT_COLS = ['timestamp', 'action', 'user', 'role', 'targetType', 'description', 'reason', 'ipAddress'] as const;

/**
 * One export row per record, in AUDIT_EXPORT_COLS order. The description is the
 * FULL summary: it used to be cut to 80 characters, which dropped the end of
 * every long line - the reason clause, an approver, an outcome - from the
 * document an inspector receives. A redacted record leads with its note.
 */
export function auditExportRow(
  r: any,
  templates: Record<string, string>,
  formatDateTime: (s: string) => string,
): string[] {
  const summary = getAuditSummary(r, templates);
  const description = isRedacted(r) ? `${redactionNote(r)} ${summary}`.trim() : summary;
  return [
    formatDateTime(r.timestamp), r.action?.replace(/_/g, ' ') ?? '-', r.userId ?? '-',
    r.userRole ?? '-', friendlyTargetType(r), description,
    typeof r.reason === 'string' && r.reason.trim() ? r.reason.trim() : '-',
    r.ipAddress ?? '-',
  ];
}

/**
 * Rows that record a change to the audit trail itself: an edit, a deletion or a
 * redaction. The API refuses to EDIT or REDACT any of them (409
 * META_AUDIT_IMMUTABLE): the record of a change to the audit trail must not
 * itself be rewritable. A redacted row is verified against its redaction record
 * (security assessment P1, 2026-10-22), and an AUDIT_RECORD_DELETED row holds
 * the only surviving copy of what was deleted. Same list as AUDIT_META_ACTIONS
 * in apps/api/src/lib/audit-redaction.ts; a test keeps the two equal.
 */
export const AUDIT_META_ACTIONS: ReadonlySet<string> = new Set([
  'AUDIT_RECORD_UPDATED', 'AUDIT_RECORD_DELETED', 'AUDIT_RECORDS_BULK_DELETED',
  'AUDIT_RECORD_REDACTED', 'AUDIT_RECORDS_BULK_REDACTED',
]);

/**
 * Whether Redact may be offered for (or sent with) a row: everything the API
 * would redact, nothing it refuses or skips. A row already redacted is skipped
 * (bulk) or refused (single, 409 ALREADY_REDACTED); an audit-change record is refused.
 */
export function canRedactRecord(record: any): boolean {
  return !isRedacted(record) && !AUDIT_META_ACTIONS.has(record?.action);
}

// Sensitive audit keys — kept in sync with apps/api/src/lib/audit-diff.ts.
const SENSITIVE_KEY_RE = /password|secret|token|apikey|api[_-]?key|private[_-]?key|credential/i;
const DIFF_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Keys whose on-screen name differs from their spelling: the `username` column IS the User ID. */
const FIELD_NAME_OVERRIDES: Record<string, string> = { username: 'User ID', userName: 'User ID' };

export function prettyFieldName(key: string): string {
  if (FIELD_NAME_OVERRIDES[key]) return FIELD_NAME_OVERRIDES[key];
  return key.replace(/([A-Z])/g, ' $1').replace(/[_-]/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * How a date inside an audit payload is shown: the configured format, or null
 * when the value is not a date (2026-12-01, operator: "whatever format is
 * configured must come in all pages"). The change lists and the full record
 * printed `2026-10-08T00:00:00.000Z` as stored.
 */
export type AuditValueFormat = (value: unknown) => string | null;

/**
 * Build the AuditValueFormat. `formatDay` formats a CALENDAR DAY: pass
 * `useDateColumnFormat().formatDateColumn` (lib/date-column), never the hook's
 * formatDate, which reads UTC midnight in the configured zone - west of UTC the
 * day before (2026-12-02, A14). `formatDateTime` is useDatetimeFormat's.
 *   - a bare `yyyy-mm-dd` is a calendar day: formatDay;
 *   - an ISO instant at EXACTLY UTC midnight is a DATE column serialised as an
 *     instant (PM `plannedDate` is stored that way): formatDay. formatDateTime
 *     would print "08/10/2026 05:30 AM" on an inspector screen, a time nobody
 *     recorded;
 *   - any other ISO instant: formatDateTime;
 *   - anything else: null (shown as stored).
 * By VALUE, not key name: payload keys are open-ended (`rescheduledTo`, …).
 */
export function auditDateFormatter(
  formatDay: (v: string) => string,
  formatDateTime: (v: string) => string,
): AuditValueFormat {
  return (value) => {
    if (typeof value !== 'string') return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return formatDay(value) || null;
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) {
      if (/T00:00(:00(\.0+)?)?(Z|\+00:00)$/.test(value)) return formatDay(value) || null;
      return formatDateTime(value) || null;
    }
    return null;
  };
}

/**
 * One audit value as text. `formatValue` (auditDateFormatter) renders dates in
 * the configured format; a sensitive key is masked BEFORE it is consulted.
 */
export function maskAuditValue(key: string, value: unknown, formatValue?: AuditValueFormat): string {
  if (SENSITIVE_KEY_RE.test(key)) return '••••••';
  if (value === null || value === undefined) return '-';
  const asDate = formatValue?.(value);
  if (asDate) return asDate;
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/**
 * null / undefined / '' all mean "no value" in these payloads, so a write that
 * normalises one into another is not a change worth reporting (USER_UPDATED
 * stores `department: null` before and `''` after on EVERY save).
 *
 * Deliberately NOT a falsy check: `false` and `0` are real values, and
 * `true → false` or `5 → 0` are real changes that a truthiness test would swallow.
 */
function isBlankAuditValue(value: unknown): boolean {
  return value === null || value === undefined || value === '';
}

export interface AuditFieldChange { field: string; from: string; to: string; }

/**
 * Fields whose VALUE CHANGED, old → new. Nothing else.
 *
 * A key must be present on BOTH sides to be compared. Audit payloads are
 * routinely one-sided — a delete has a before and little after, and several
 * writers build the two halves from different field sets (USER_UPDATED's
 * `beforeValue` is a fixed 5-key snapshot while its `afterValue` is whatever the
 * caller submitted plus `username`, which the summary's {targetUser} placeholder
 * depends on). Live count 2026-09-03: ~1,200 rows across 12 actions carry a key
 * on one side only.
 *
 * Those used to be emitted as `ENABLED → -` and `- → 101020`, which read as
 * "the field was cleared" and "the field was set" — claims the record does not
 * make. They are now excluded: the payload has nothing to say about what that
 * field was on the other side. The complete pair is still shown verbatim in the
 * detail dialog's "Full record (previous / new)" panel.
 *
 * Also skips id/uuid keys and masks sensitive values.
 */
/**
 * An identifier key: `id`, `snake_id` / `kebab-id`, or camelCase `somethingId`.
 * Case-sensitive on purpose, so `paid`, `valid` or `idleMinutes` are not ids.
 * ONE rule for the change list (below) and the detail dialog's full record: the
 * dialog had its own `/(^|[^a-z])id$/i`, whose `i` flag made `[^a-z]` reject
 * capitals too, so `ownerId` was never recognised there (D4, 2026-10-22).
 */
export function isIdKey(key: string): boolean {
  return /^id$|[_-]id$|Id$/.test(key);
}

export function diffAuditValues(before: any, after: any, formatValue?: AuditValueFormat): AuditFieldChange[] {
  const b = before && typeof before === 'object' ? before : {};
  const a = after && typeof after === 'object' ? after : {};
  const has = (o: any, k: string) => Object.prototype.hasOwnProperty.call(o, k);
  const keys = Array.from(new Set([...Object.keys(b), ...Object.keys(a)]));
  const changes: AuditFieldChange[] = [];
  for (const key of keys) {
    if (isIdKey(key)) continue;
    if (!has(b, key) || !has(a, key)) continue; // one-sided — not a change
    const bv = b[key];
    const av = a[key];
    if (typeof bv === 'string' && DIFF_UUID_RE.test(bv)) continue;
    if (typeof av === 'string' && DIFF_UUID_RE.test(av)) continue;
    if (JSON.stringify(bv) === JSON.stringify(av)) continue;
    // null → '' and friends: a normalisation, not an edit.
    if (isBlankAuditValue(bv) && isBlankAuditValue(av)) continue;
    if (bv && av && typeof bv === 'object' && typeof av === 'object' && !Array.isArray(bv) && !Array.isArray(av)) {
      const subKeys = Array.from(new Set([...Object.keys(bv), ...Object.keys(av)]));
      for (const sk of subKeys) {
        if (/^id$|[_-]id$|Id$/.test(sk)) continue;
        if (!has(bv, sk) || !has(av, sk)) continue;
        const sbv = (bv as any)[sk];
        const sav = (av as any)[sk];
        if (typeof sbv === 'string' && DIFF_UUID_RE.test(sbv)) continue;
        if (typeof sav === 'string' && DIFF_UUID_RE.test(sav)) continue;
        if (JSON.stringify(sbv) === JSON.stringify(sav)) continue;
        if (isBlankAuditValue(sbv) && isBlankAuditValue(sav)) continue;
        changes.push({ field: prettyFieldName(sk), from: maskAuditValue(sk, sbv, formatValue), to: maskAuditValue(sk, sav, formatValue) });
      }
      continue;
    }
    changes.push({ field: prettyFieldName(key), from: maskAuditValue(key, bv, formatValue), to: maskAuditValue(key, av, formatValue) });
  }
  return changes;
}
