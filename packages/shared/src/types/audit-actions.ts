/**
 * 21 CFR Part 11 inspector contracts — audit action enum.
 *
 * **Deprecation policy:** entries are NEVER deleted, even if no production
 * code currently emits them. The audit-template editor at
 * `/config/audit-templates` renders one row per entry so operators can
 * customise the human-readable description for each action. Inspectors
 * reference the enum by name as the controlled vocabulary of audit-able
 * events; removing an entry would orphan any operator-customised template
 * tied to it and would force a regulatory documentation update.
 *
 * **Not recorded today:** `NOT_EMITTED_AUDIT_ACTIONS` below is the exact list
 * of entries the API no longer writes (kept for older rows and their
 * templates). `lib/__tests__/audit-actions-not-emitted.test.ts` keeps it true:
 * wiring one up, or leaving one unwritten, fails the test until the list is
 * changed with it (security audit LOG-10, 2026-12-15).
 *
 * Future code reviewers: do NOT delete unemitted entries on dead-code
 * cleanup grounds. See tasks/CLEANUP-ANALYSIS-2026-05-16.md §3.7 + Tier 3
 * "Deliberate Keep" items.
 */
export const AUDIT_ACTIONS = {
  USER_CREATED: 'USER_CREATED',
  USER_UPDATED: 'USER_UPDATED',
  USER_DELETED: 'USER_DELETED',
  USER_ENABLED: 'USER_ENABLED',
  USER_DISABLED: 'USER_DISABLED',
  PASSWORD_RESET: 'PASSWORD_RESET',
  PASSWORD_CHANGED: 'PASSWORD_CHANGED',
  ROLE_ASSIGNED: 'ROLE_ASSIGNED',
  LOGIN_SUCCESS: 'LOGIN_SUCCESS',
  LOGIN_FAILED: 'LOGIN_FAILED',
  // Re-authentication = the 21 CFR §11 electronic signature. Distinct from
  // LOGIN_*: the operator is already authenticated and is SIGNING one specific
  // action. Added 2026-09-03 — before that a re-auth wrote NOTHING at all, so a
  // failed signature attempt left no record whatsoever.
  REAUTH_SUCCESS: 'REAUTH_SUCCESS',
  REAUTH_FAILED: 'REAUTH_FAILED',
  LOGOUT: 'LOGOUT',
  SESSION_TIMEOUT: 'SESSION_TIMEOUT',
  ACCOUNT_LOCKED: 'ACCOUNT_LOCKED',
  // 2026-12-02: an administrator's Lock (with its reason). ACCOUNT_LOCKED stays
  // the lock from failed attempts — the sign-in answer is the same for both.
  ACCOUNT_LOCKED_BY_ADMIN: 'ACCOUNT_LOCKED_BY_ADMIN',
  ACCOUNT_UNLOCKED: 'ACCOUNT_UNLOCKED',
  // 2026-12-04: status changes the SYSTEM makes at sign-in (they used to leave no
  // record): a Super Admin's lock / expired status lifted (exempt from both), and
  // an EXPIRED account re-enabled by signing in with its temporary password.
  ACCOUNT_AUTO_UNLOCKED: 'ACCOUNT_AUTO_UNLOCKED',
  ACCOUNT_EXPIRY_AUTO_CLEARED: 'ACCOUNT_EXPIRY_AUTO_CLEARED',
  ACCOUNT_ENABLED_AT_LOGIN: 'ACCOUNT_ENABLED_AT_LOGIN',
  PASSWORD_EXPIRED: 'PASSWORD_EXPIRED',
  CONFIG_CHANGED: 'CONFIG_CHANGED',
  APPROVAL_REQUESTED: 'APPROVAL_REQUESTED',
  APPROVAL_GRANTED: 'APPROVAL_GRANTED',
  APPROVAL_REJECTED: 'APPROVAL_REJECTED',
  // Cleaning stage interlock — QA approve/reject signature (2026-06-12)
  STAGE_APPROVAL_APPROVED: 'STAGE_APPROVAL_APPROVED',
  STAGE_APPROVAL_REJECTED: 'STAGE_APPROVAL_REJECTED',
  // Closed WITHOUT a decision — the filter left the gate before the approver acted,
  // so no e-signature was ever given. Not a decision; the inspector's record of WHY
  // a §11 approval request ended undecided (2026-07-15).
  STAGE_APPROVAL_SUPERSEDED: 'STAGE_APPROVAL_SUPERSEDED',
  DATA_VIEWED: 'DATA_VIEWED',
  DATA_EXPORTED: 'DATA_EXPORTED',
  UNAUTHORIZED_ACTION_ATTEMPT: 'UNAUTHORIZED_ACTION_ATTEMPT',
  BULK_USER_DELETED: 'BULK_USER_DELETED',
  BACKUP_CREATED: 'BACKUP_CREATED',
  BACKUP_RESTORED: 'BACKUP_RESTORED',
  // 2026-12-17 (DECISIONS #91): a backup over 100 MB restored from the Backup page. The app records the signed
  // request; the server tool (restore-database.ps1 -FromApp) then restores with the application stopped and writes
  // BACKUP_RESTORED as the same person.
  BACKUP_RESTORE_REQUESTED: 'BACKUP_RESTORE_REQUESTED',

  // Entity Management
  ASSET_TEMPLATE_CREATED: 'ASSET_TEMPLATE_CREATED',
  ASSET_TEMPLATE_UPDATED: 'ASSET_TEMPLATE_UPDATED',
  ASSET_TEMPLATE_DELETED: 'ASSET_TEMPLATE_DELETED',
  ASSET_TEMPLATE_VERSION_CREATED: 'ASSET_TEMPLATE_VERSION_CREATED',
  ASSET_CREATED: 'ASSET_CREATED',
  ASSET_UPDATED: 'ASSET_UPDATED',
  ASSET_STATUS_CHANGED: 'ASSET_STATUS_CHANGED',
  ASSET_DELETED: 'ASSET_DELETED',
  ASSET_RELATIONSHIP_CREATED: 'ASSET_RELATIONSHIP_CREATED',
  ASSET_RELATIONSHIP_DELETED: 'ASSET_RELATIONSHIP_DELETED',
  ASSET_IDENTIFIER_CREATED: 'ASSET_IDENTIFIER_CREATED',
  ASSET_IDENTIFIER_DELETED: 'ASSET_IDENTIFIER_DELETED',

  // Data Ingestion & Integration (Phase A)
  DATA_ATTRIBUTES_UPDATED: 'DATA_ATTRIBUTES_UPDATED',
  DATA_CHECKLIST_SUBMITTED: 'DATA_CHECKLIST_SUBMITTED',

  // Alarms — retained per 21 CFR §11 — no longer emitted as of 2026-05-17
  ALARM_CREATED: 'ALARM_CREATED',
  ALARM_ACKNOWLEDGED: 'ALARM_ACKNOWLEDGED',
  ALARM_CLEARED: 'ALARM_CLEARED',
  ALARM_ESCALATED: 'ALARM_ESCALATED',

  // Checklist profile questions — profile-level create/update/delete use the
  // generic CREATED / UPDATED / DELETED verbs (targetType disambiguates them).
  CHECKLIST_QUESTION_ADDED: 'CHECKLIST_QUESTION_ADDED',
  CHECKLIST_QUESTION_UPDATED: 'CHECKLIST_QUESTION_UPDATED',
  CHECKLIST_QUESTION_DELETED: 'CHECKLIST_QUESTION_DELETED',
  CHECKLIST_QUESTIONS_REORDERED: 'CHECKLIST_QUESTIONS_REORDERED',

  // Checklist workflow
  CHECKLIST_REVIEWED: 'CHECKLIST_REVIEWED',
  CHECKLIST_APPROVED: 'CHECKLIST_APPROVED',
  CHECKLIST_REJECTED: 'CHECKLIST_REJECTED',
  CHECKLIST_REOPENED: 'CHECKLIST_REOPENED',
  SEPARATION_OF_DUTIES_DISABLED: 'SEPARATION_OF_DUTIES_DISABLED',

  // Rule chain — retained per 21 CFR §11 — no longer emitted as of 2026-05-17
  RULE_CHAIN_CREATED: 'RULE_CHAIN_CREATED',
  RULE_CHAIN_UPDATED: 'RULE_CHAIN_UPDATED',
  RULE_CHAIN_DELETED: 'RULE_CHAIN_DELETED',
  RULE_CHAIN_SET_ROOT: 'RULE_CHAIN_SET_ROOT',
  RULE_CHAIN_IMPORTED: 'RULE_CHAIN_IMPORTED',

  // Auth (additional)
  FORCED_LOGOUT: 'FORCED_LOGOUT',
  PROFILE_UPDATED: 'PROFILE_UPDATED',

  // Password Reset Requests
  PASSWORD_RESET_REQUESTED: 'PASSWORD_RESET_REQUESTED',
  PASSWORD_RESET_REQUEST_APPROVED: 'PASSWORD_RESET_REQUEST_APPROVED',
  PASSWORD_RESET_REQUEST_REJECTED: 'PASSWORD_RESET_REQUEST_REJECTED',

  // Audit Record Management
  AUDIT_RECORD_DELETED: 'AUDIT_RECORD_DELETED',
  AUDIT_RECORDS_BULK_DELETED: 'AUDIT_RECORDS_BULK_DELETED',
  // In-place edit of an audit row (Config -> Filter Data Management, and the
  // Replacements tab, whose records ARE audit rows). Written BEFORE the edit so
  // the original field values survive in beforeValue. Editing a chained row
  // invalidates its checksum; since WAPT-10 (2026-12-16) verify-chain checks the
  // row against this record when a Super Admin wrote it (a note, not a break).
  AUDIT_RECORD_UPDATED: 'AUDIT_RECORD_UPDATED',

  // Manual record management (Config -> Filter Data Management)
  // One action per verb rather than one per table: the audit-template renderer
  // resolves {recordType} from targetType (audit-helpers.ts), so a single
  // template still reads "Cleaning Cycle ... " / "Notification ... " per row.
  MANUAL_RECORD_CREATED: 'MANUAL_RECORD_CREATED',
  MANUAL_RECORD_UPDATED: 'MANUAL_RECORD_UPDATED',
  MANUAL_RECORD_DELETED: 'MANUAL_RECORD_DELETED',

  // Credentials
  DEVICE_CREDENTIAL_REGENERATED: 'DEVICE_CREDENTIAL_REGENERATED',

  // UNS
  UNS_PATH_OVERRIDDEN: 'UNS_PATH_OVERRIDDEN',
  UNS_CONFIG_UPDATED: 'UNS_CONFIG_UPDATED',

  // User Groups — membership drives notification recipient resolution
  // (notification-dispatcher.ts), so every mutation is a record change.
  USER_GROUP_CREATED: 'USER_GROUP_CREATED',
  USER_GROUP_UPDATED: 'USER_GROUP_UPDATED',
  USER_GROUP_DELETED: 'USER_GROUP_DELETED',
  USER_GROUP_MEMBERS_ADDED: 'USER_GROUP_MEMBERS_ADDED',
  USER_GROUP_MEMBER_REMOVED: 'USER_GROUP_MEMBER_REMOVED',

  // Notification rules
  NOTIFICATION_RULE_CREATED: 'NOTIFICATION_RULE_CREATED',
  NOTIFICATION_RULE_UPDATED: 'NOTIFICATION_RULE_UPDATED',
  NOTIFICATION_RULE_DELETED: 'NOTIFICATION_RULE_DELETED',

  // Notification records — physical deletes, no soft-delete fallback.
  NOTIFICATION_DELETED: 'NOTIFICATION_DELETED',
  NOTIFICATIONS_BULK_DELETED: 'NOTIFICATIONS_BULK_DELETED',
  // Delivery log (who was emailed/SMS'd about what) — destroying a row destroys
  // the evidence of the dispatch it recorded.
  NOTIFICATION_LOG_DELETED: 'NOTIFICATION_LOG_DELETED',
  // A test-send from Notification Settings (/email/test, /sms/test): who, which
  // channel, to whom, whether it worked - never the error or a config value.
  // SEC-03, 2026-10-22 (the manual POST /send was removed the same day).
  NOTIFICATION_TEST_SENT: 'NOTIFICATION_TEST_SENT',
  // An instrument reading address typed on the equipment group page was test-fetched: who, which address, whether
  // it answered (INJ-04, security audit 2026-12-10).
  INSTRUMENT_URL_TESTED: 'INSTRUMENT_URL_TESTED',
  // The server copy of a downloaded report was saved: who sent it, for which export (REPORT_GENERATED row) or
  // report review, the file and the SHA-256 of the bytes kept (AZ-06, security audit 2026-12-10).
  REPORT_COPY_SAVED: 'REPORT_COPY_SAVED',
  // A signed-in session was ended by the system after the Password Policy's number of wrong passwords in a row
  // (re-auth, /verify, change-password, offline-grant), a Super Admin's too: how many, typed for what (AUTH-04,
  // security audit 2026-12-10). Not a lock: the account stays usable.
  SESSION_ENDED_PASSWORD_FAILURES: 'SESSION_ENDED_PASSWORD_FAILURES',
  // The stored passwords of the e-mail, SMS and directory settings that were still plain text were scrambled
  // with this server's CONFIG_SECRET_KEY, at API start or after a restore, by the system: which settings and
  // fields, never a value (DB-10, security audit 2026-12-10).
  CONFIG_SECRETS_SCRAMBLED: 'CONFIG_SECRETS_SCRAMBLED',
  // Text saved before 2026-12-15 with &amp; / &lt; / &gt; where & < > were typed (the removed HTML cleaner) was
  // restored as typed, ONCE, at the upgrade, by the system: user names / departments, equipment groups and their
  // instruments, pending admin requests; every value before and after (DECISIONS #83).
  TYPED_TEXT_RESTORED: 'TYPED_TEXT_RESTORED',

  // Help
  HELP_ARTICLE_CREATED: 'HELP_ARTICLE_CREATED',
  HELP_ARTICLE_UPDATED: 'HELP_ARTICLE_UPDATED',
  HELP_ARTICLE_DELETED: 'HELP_ARTICLE_DELETED',

  // Retention
  RETENTION_POLICY_UPDATED: 'RETENTION_POLICY_UPDATED',
  DATA_ARCHIVED: 'DATA_ARCHIVED',
  RETENTION_EXECUTED: 'RETENTION_EXECUTED',

  // System Config
  SYSTEM_CONFIG_UPDATED: 'SYSTEM_CONFIG_UPDATED',
  SERVER_RESTART_TRIGGERED: 'SERVER_RESTART_TRIGGERED',

  // (GUEST_CLEANING_REQUEST_SUBMITTED removed 2026-12-03 with the guest filter cleaning request feature.
  //  Unlike other retired actions it is NOT kept for historic rows: the operator decided its records are
  //  deleted too - modules/audit/purge-removed-guest-records.ts.)

  // Report generation / export — emitted when a user downloads any report
  // (audit trail, filters, PM schedule, cleaning records, etc.) as PDF/Excel.
  REPORT_GENERATED: 'REPORT_GENERATED',

  // PM Schedules — emitted by the overdue-deviation sweep when a PM task goes
  // overdue AGAIN but its deviation row is already CLOSED, so the re-occurrence
  // cannot be recorded (one deviation per task). Surfaces what would otherwise
  // be a silently missing §11 deviation. NOTE: this subsystem's sibling actions
  // (DEVIATION_OPENED / DEVIATION_CLOSED / ACKNOWLEDGE_PM_OVERDUE) predate this
  // entry and are registered only in `audit-templates.ts` — a pre-existing gap
  // in this file, not a signal that they are unaudited.
  DEVIATION_OPEN_BLOCKED: 'DEVIATION_OPEN_BLOCKED',

  // 2026-12-07 (DECISIONS #58): an APPROVED filter / PM visit / replacement row edited under the
  // approved-record-edit setting. afterValue: recordType, mode (REAPPROVE | DIRECT), approvalStatus, the changes.
  APPROVED_RECORD_CHANGED: 'APPROVED_RECORD_CHANGED',

  // AHU ON/OFF (2026-12-01, tasks/AHU-ONOFF-AND-FCR-PLAN.md). The typed remarks
  // are in the audit row's `reason` column; afterValue carries `name` (the AHU)
  // and, for AHU_STATE_CHANGED, `status` = the new running state ('ON' | 'OFF').
  AHU_STATE_REQUESTED: 'AHU_STATE_REQUESTED',
  AHU_STATE_APPROVED: 'AHU_STATE_APPROVED', // written until 2026-12-05; kept for those rows (21 CFR §11)
  AHU_STATE_REQUEST_DONE: 'AHU_STATE_REQUEST_DONE', // 2026-12-05: the receiver switches the AHU, no approval
  AHU_STATE_REJECTED: 'AHU_STATE_REJECTED',
  AHU_STATE_CHANGED: 'AHU_STATE_CHANGED',

  // FCR — Filter Cleaning Request (2026-12-01). afterValue carries `name` = the
  // request number (FCR-000001).
  FCR_REQUESTED: 'FCR_REQUESTED',
  FCR_APPROVED: 'FCR_APPROVED', // written until 2026-12-03; kept for those rows (21 CFR §11)
  FCR_ACKNOWLEDGED: 'FCR_ACKNOWLEDGED', // 2026-12-03: an FCR is acknowledged, not approved; since 2026-12-05 only a request from before that day
  FCR_REJECTED: 'FCR_REJECTED',
  FCR_TASK_COMPLETED: 'FCR_TASK_COMPLETED',

  // Services page (2026-12-04). targetType service / background-job /
  // scheduled-task; afterValue.name = what the page calls it; reason = typed text.
  SERVICE_RESTART_REQUESTED: 'SERVICE_RESTART_REQUESTED',
  SCHEDULED_JOB_STOPPED: 'SCHEDULED_JOB_STOPPED',
  SCHEDULED_JOB_STARTED: 'SCHEDULED_JOB_STARTED',
  SCHEDULED_JOB_RUN_REQUESTED: 'SCHEDULED_JOB_RUN_REQUESTED',
} as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS];

/**
 * Registry entries that NO code writes today (security audit LOG-10, 2026-12-15).
 * Kept for the rows written before (21 CFR §11, never-delete policy) and for their
 * templates, but nothing creates a new one, so their presence in the registry is
 * not coverage. In particular: a refused request (403) is NOT an audit row, only a
 * security-log line (`UNAUTHORIZED_ACTION_ATTEMPT`); an idle sign-out writes LOGOUT
 * (`SESSION_TIMEOUT`); a role change writes USER_UPDATED (`ROLE_ASSIGNED`); a report
 * download writes REPORT_GENERATED (`DATA_EXPORTED`).
 * `apps/api/src/lib/__tests__/audit-actions-not-emitted.test.ts` holds this list equal
 * to the API source: emit one and remove it here in the same change.
 */
export const NOT_EMITTED_AUDIT_ACTIONS: readonly AuditAction[] = [
  // Authentication / users
  'ROLE_ASSIGNED', 'SESSION_TIMEOUT', 'UNAUTHORIZED_ACTION_ATTEMPT',
  // Generic approvals and data events never wired to a feature
  'APPROVAL_REQUESTED', 'APPROVAL_GRANTED', 'APPROVAL_REJECTED',
  'DATA_VIEWED', 'DATA_EXPORTED',
  // Removed data-ingestion / checklist-review / alarm / rule-chain / UNS / retention features
  'DATA_ATTRIBUTES_UPDATED', 'DATA_CHECKLIST_SUBMITTED',
  'ALARM_CREATED', 'ALARM_ACKNOWLEDGED', 'ALARM_CLEARED', 'ALARM_ESCALATED',
  'CHECKLIST_REVIEWED', 'CHECKLIST_APPROVED', 'CHECKLIST_REJECTED', 'CHECKLIST_REOPENED',
  'SEPARATION_OF_DUTIES_DISABLED',
  'RULE_CHAIN_CREATED', 'RULE_CHAIN_UPDATED', 'RULE_CHAIN_DELETED', 'RULE_CHAIN_SET_ROOT', 'RULE_CHAIN_IMPORTED',
  'DEVICE_CREDENTIAL_REGENERATED', 'UNS_PATH_OVERRIDDEN', 'UNS_CONFIG_UPDATED',
  'RETENTION_POLICY_UPDATED', 'DATA_ARCHIVED', 'RETENTION_EXECUTED',
  // System
  'SYSTEM_CONFIG_UPDATED', 'SERVER_RESTART_TRIGGERED',
  // Replaced by a newer action (AHU switch 2026-12-05, FCR acknowledge 2026-12-03)
  'AHU_STATE_APPROVED', 'FCR_APPROVED',
];
