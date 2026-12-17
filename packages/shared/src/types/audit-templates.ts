export interface AuditTemplateDefinition {
  label: string;
  category: string;
  template: string;
  placeholders: string[];
}

export const AUDIT_TEMPLATE_CATEGORIES = [
  'User Management',
  'Authentication',
  'Configuration',
  'Role Management',
  'Backup',
  'Data & Approvals',
  'Hierarchy & Filters',
  'Filter Management',
  'Filter Operations',
  'Cleaning Profiles',
  'Filter Profiles',
  'Equipment Groups',
  'PM Schedules',
] as const;

export type AuditTemplateCategory = (typeof AUDIT_TEMPLATE_CATEGORIES)[number];

export const AUDIT_TEMPLATE_DEFAULTS: Record<string, AuditTemplateDefinition> = {
  // User Management
  USER_CREATED: {
    label: 'User Created',
    category: 'User Management',
    template: 'User "{targetUser}" created by {actor}',
    placeholders: ['actor', 'targetUser'],
  },
  USER_UPDATED: {
    label: 'User Updated',
    category: 'User Management',
    template: 'User "{targetUser}" updated by {actor}',
    placeholders: ['actor', 'targetUser'],
  },
  USER_UPDATED_SELF: {
    label: 'User Updated (Self)',
    category: 'User Management',
    template: 'User "{actor}" updated their own account',
    placeholders: ['actor'],
  },
  USER_DELETED: {
    label: 'User Deleted',
    category: 'User Management',
    template: 'User "{targetUser}" disabled by {actor}',
    placeholders: ['actor', 'targetUser'],
  },
  BULK_USER_DELETED: {
    label: 'Bulk User Delete',
    category: 'User Management',
    template: 'Multiple users deleted in bulk by {actor}',
    placeholders: ['actor'],
  },
  USER_ENABLED: {
    label: 'User Enabled',
    category: 'User Management',
    template: 'User "{targetUser}" enabled by {actor}',
    placeholders: ['actor', 'targetUser'],
  },
  USER_DISABLED: {
    label: 'User Disabled',
    category: 'User Management',
    template: 'User "{targetUser}" disabled by {actor}',
    placeholders: ['actor', 'targetUser'],
  },
  ACCOUNT_LOCKED: {
    label: 'Account Locked',
    category: 'User Management',
    template: 'Account "{targetUser}" locked due to failed login attempts',
    placeholders: ['targetUser'],
  },
  ACCOUNT_LOCKED_BY_ADMIN: {
    label: 'Account Locked by Administrator',
    category: 'User Management',
    template: 'Account "{targetUser}" locked by {actor}',
    placeholders: ['actor', 'targetUser'],
  },
  ACCOUNT_UNLOCKED: {
    label: 'Account Unlocked',
    category: 'User Management',
    template: 'Account "{targetUser}" unlocked by {actor}',
    placeholders: ['actor', 'targetUser'],
  },
  // 2026-12-04: status changes the system makes at sign-in.
  ACCOUNT_AUTO_UNLOCKED: {
    label: 'Account Unlocked at Sign-in',
    category: 'User Management',
    template: 'Account "{targetUser}" unlocked automatically at sign-in (exempt from lockout)',
    placeholders: ['targetUser'],
  },
  ACCOUNT_EXPIRY_AUTO_CLEARED: {
    label: 'Expired Status Cleared at Sign-in',
    category: 'User Management',
    template: 'Expired status of account "{targetUser}" cleared automatically at sign-in (exempt from password expiry)',
    placeholders: ['targetUser'],
  },
  ACCOUNT_ENABLED_AT_LOGIN: {
    label: 'Account Enabled at Sign-in',
    category: 'User Management',
    template: 'Account "{targetUser}" enabled at sign-in with its temporary password (password change required)',
    placeholders: ['targetUser'],
  },

  // Password actions
  PROFILE_UPDATED: {
    label: 'Profile Updated',
    category: 'User Management',
    template: 'Profile updated for "{targetUser}" by {actor}',
    placeholders: ['actor', 'targetUser'],
  },
  PROFILE_UPDATED_SELF: {
    label: 'Profile Updated (Self)',
    category: 'User Management',
    template: 'User "{actor}" updated their own profile',
    placeholders: ['actor'],
  },
  PASSWORD_CHANGED: {
    label: 'Password Changed',
    category: 'User Management',
    template: 'Password changed for "{targetUser}" by {actor}',
    placeholders: ['actor', 'targetUser'],
  },
  PASSWORD_CHANGED_SELF: {
    label: 'Password Changed (Self)',
    category: 'User Management',
    template: 'User "{actor}" changed their own password',
    placeholders: ['actor'],
  },
  PASSWORD_RESET: {
    label: 'Password Reset',
    category: 'User Management',
    template: 'Password reset for "{targetUser}" by {actor}',
    placeholders: ['actor', 'targetUser'],
  },
  PASSWORD_EXPIRED: {
    label: 'Password Expired',
    category: 'User Management',
    template: 'Password expired for "{targetUser}"',
    placeholders: ['targetUser'],
  },

  // Authentication
  LOGIN_SUCCESS: {
    label: 'Login Success',
    category: 'Authentication',
    template: 'User "{actor}" logged in successfully',
    placeholders: ['actor'],
  },
  LOGIN: {
    label: 'Login',
    category: 'Authentication',
    template: 'User "{actor}" logged in successfully',
    placeholders: ['actor'],
  },
  // {signedAction} names WHAT was signed — "Re-authentication successful" with
  // no object is unreadable to an inspector. Resolved from
  // afterValue.reauthAction in audit-helpers.ts.
  REAUTH_SUCCESS: {
    label: 'Re-authentication Successful',
    category: 'Authentication',
    template: 'User "{actor}" re-authenticated to sign {signedAction}',
    placeholders: ['actor', 'signedAction'],
  },
  REAUTH_FAILED: {
    label: 'Re-authentication Failed',
    category: 'Authentication',
    template: 'User "{actor}" failed re-authentication for {signedAction}',
    placeholders: ['actor', 'signedAction'],
  },
  LOGIN_FAILED: {
    label: 'Login Failed',
    category: 'Authentication',
    template: 'Failed login attempt for "{actor}"',
    placeholders: ['actor'],
  },
  LOGOUT: {
    label: 'Logout',
    category: 'Authentication',
    template: 'User "{actor}" logged out',
    placeholders: ['actor'],
  },
  FORCED_LOGOUT: {
    label: 'Forced Logout',
    category: 'Authentication',
    template: 'Previous sessions terminated for "{targetUser}"',
    placeholders: ['targetUser', 'actor'],
  },
  // AUTH-04 (security audit 2026-12-10): afterValue { username, wrongPasswords, attemptedFor }.
  SESSION_ENDED_PASSWORD_FAILURES: {
    label: 'Session Ended After Wrong Passwords',
    category: 'Authentication',
    template: 'Session of "{actor}" ended by the system after repeated wrong passwords',
    placeholders: ['actor'],
  },

  // Configuration
  CONFIG_CHANGED: {
    label: 'Config Changed',
    category: 'Configuration',
    template: 'Configuration "{configKey}" updated by {actor}',
    placeholders: ['actor', 'configKey'],
  },

  // Role Management
  ROLE_CREATED: {
    label: 'Role Created',
    category: 'Role Management',
    template: 'Role "{targetName}" created by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  ROLE_UPDATED: {
    label: 'Role Updated',
    category: 'Role Management',
    template: 'Role "{targetName}" updated by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  ROLE_DELETED: {
    label: 'Role Deleted',
    category: 'Role Management',
    template: 'Role "{targetName}" deleted by {actor}',
    placeholders: ['actor', 'targetName'],
  },

  // Backup
  BACKUP_CREATED: {
    label: 'Backup Created',
    category: 'Backup',
    template: 'Database backup created by {actor}',
    placeholders: ['actor'],
  },
  BACKUP_RESTORED: {
    label: 'Backup Restored',
    category: 'Backup',
    template: 'Database restored from backup by {actor}',
    placeholders: ['actor'],
  },
  // 2026-12-17 (DECISIONS #91): the signed request for a large restore; BACKUP_RESTORED follows when the server is done.
  BACKUP_RESTORE_REQUESTED: {
    label: 'Backup Restore Requested',
    category: 'Backup',
    template: 'Restore of a large backup requested by {actor} with reason "{reason}"',
    placeholders: ['actor', 'reason'],
  },

  // Data & Approvals
  DATA_EXPORTED: {
    label: 'Data Exported',
    category: 'Data & Approvals',
    template: '{targetType} exported by {actor}',
    placeholders: ['actor', 'targetType'],
  },
  REPORT_GENERATED: {
    label: 'Report Generation',
    category: 'Data & Approvals',
    template: '{targetType} report generated by {actor}',
    placeholders: ['actor', 'targetType'],
  },
  // AZ-06 (security audit 2026-12-10): the server copy of a downloaded report was saved. targetType = the report
  // type (a report review: "Report Reviews"); target_id = the export's REPORT_GENERATED row or the review; the
  // afterValue holds the file and the SHA-256 of the bytes the browser sent.
  REPORT_COPY_SAVED: {
    label: 'Report Server Copy Saved',
    category: 'Data & Approvals',
    template: 'Server copy of the {targetType} report saved by {actor}',
    placeholders: ['actor', 'targetType'],
  },

  // Template Management (Block / Area / AHU / Filter type definitions)
  ASSET_TEMPLATE_CREATED: {
    label: 'Template Created',
    category: 'Hierarchy & Filters',
    template: 'New template "{targetName}" created with its fields and settings by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  ASSET_TEMPLATE_UPDATED: {
    label: 'Template Updated',
    category: 'Hierarchy & Filters',
    template: 'Template "{targetName}" updated (new version {version}) by {actor}',
    placeholders: ['actor', 'targetName', 'version'],
  },
  ASSET_TEMPLATE_DELETED: {
    label: 'Template Deactivated',
    category: 'Hierarchy & Filters',
    template: 'Template "{targetName}" deactivated by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  ASSET_TEMPLATE_VERSION_CREATED: {
    label: 'Template Version Created',
    category: 'Hierarchy & Filters',
    template: 'Version {version} snapshot of template "{targetName}" created by {actor}',
    placeholders: ['actor', 'targetName', 'version'],
  },

  // Block / Area / AHU / Filter records. {entityKind} resolves to the specific
  // kind (Block / Area / AHU / Filter) from the row's data; older rows without
  // a kind fall back to a neutral word.
  ASSET_CREATED: {
    label: 'Created',
    category: 'Hierarchy & Filters',
    // {parentClause} is ' under <ParentKind> "<ParentName>"' when created under a
    // parent, else empty — a create-under-parent is ONE audit row (no separate
    // relationship row). E.g. 'New AHU "L8" created under Block "B1" by EMP-004'.
    template: 'New {entityKind} "{targetName}" created{parentClause} by {actor}',
    placeholders: ['actor', 'entityKind', 'targetName', 'parentClause'],
  },
  ASSET_UPDATED: {
    label: 'Updated',
    category: 'Hierarchy & Filters',
    template: '{entityKind} "{targetName}" updated by {actor}',
    placeholders: ['actor', 'entityKind', 'targetName'],
  },
  ASSET_STATUS_CHANGED: {
    label: 'Status Changed',
    category: 'Hierarchy & Filters',
    template: '{entityKind} "{targetName}" status changed from "{beforeStatus}" to "{afterStatus}" by {actor}',
    placeholders: ['actor', 'entityKind', 'targetName', 'beforeStatus', 'afterStatus'],
  },
  ASSET_DELETED: {
    label: 'Deactivated',
    category: 'Hierarchy & Filters',
    template: '{entityKind} "{targetName}" and everything under it deactivated by {actor}',
    placeholders: ['actor', 'entityKind', 'targetName'],
  },

  // Hierarchy links (a child placed under its parent). {sourceName}/{sourceKind}
  // is the parent; {targetName}/{targetKind} is the child that was placed under it.
  ASSET_RELATIONSHIP_CREATED: {
    label: 'Placed Under Parent',
    category: 'Hierarchy & Filters',
    template: '{targetKind} "{targetName}" placed under {sourceKind} "{sourceName}" by {actor}',
    placeholders: ['actor', 'sourceKind', 'sourceName', 'targetKind', 'targetName'],
  },
  ASSET_RELATIONSHIP_DELETED: {
    label: 'Removed From Parent',
    category: 'Hierarchy & Filters',
    template: '{targetKind} "{targetName}" removed from under {sourceKind} "{sourceName}" by {actor}',
    placeholders: ['actor', 'sourceKind', 'sourceName', 'targetKind', 'targetName'],
  },

  // Entity Identifiers
  ASSET_IDENTIFIER_CREATED: {
    label: 'Filter Identifier Added',
    category: 'Filter Management',
    template: 'New identifier ({identifierType}: {identifierValue}) added to filter "{targetName}" by {actor}',
    placeholders: ['actor', 'targetName', 'identifierType', 'identifierValue'],
  },
  ASSET_IDENTIFIER_DELETED: {
    label: 'Filter Identifier Removed',
    category: 'Filter Management',
    template: 'Identifier ({identifierType}: {identifierValue}) removed from filter "{targetName}" by {actor}',
    placeholders: ['actor', 'targetName', 'identifierType', 'identifierValue'],
  },

  // Alarm Management
  ALARM_ACKNOWLEDGED: {
    label: 'Alarm Acknowledged',
    category: 'Hierarchy & Filters',
    template: 'Alarm "{targetName}" acknowledged by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  ALARM_CLEARED: {
    label: 'Alarm Cleared',
    category: 'Hierarchy & Filters',
    template: 'Alarm "{targetName}" cleared by {actor}',
    placeholders: ['actor', 'targetName'],
  },

  // Phase 2: Filter Operations
  CYCLE_STARTED: {
    label: 'Cleaning Cycle Started',
    category: 'Filter Operations',
    template: 'Cleaning cycle started for filter "{targetName}" with reason "{reason}" by {actor}',
    placeholders: ['actor', 'targetName', 'reason'],
  },
  // Audit 2026-09-24 (F13): completion used to leave only the last stage's
  // STATE_TRANSITION / CHECKLIST_COMPLETED row; it now has its own record.
  CYCLE_COMPLETED: {
    label: 'Cleaning Cycle Completed',
    category: 'Filter Operations',
    template: 'Cleaning cycle completed for filter "{targetName}" by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  STATE_TRANSITION: {
    label: 'Filter Stage Advanced',
    category: 'Filter Operations',
    // 2026-05-20: include the previous stage so operators can audit
    // movement direction (advance vs. rewind on bypass). Genesis transitions
    // out of a null fromState render the "from" half as "(start)".
    // 2026-12-01 (remarks mandatory): the operator's stage remarks are on the
    // row's reason column. A row with none (before that date, or an offline
    // replay exempt from the rule) drops the whole "— remarks" clause.
    template: 'Filter "{targetName}" advanced from "{fromStage}" to "{stage}" by {actor} — remarks: "{reason}"',
    placeholders: ['actor', 'targetName', 'fromStage', 'stage', 'reason'],
  },
  // Checklist profile questions — {targetName} is the owning profile's name,
  // since the question row itself has no name an inspector would recognise.
  CHECKLIST_QUESTION_ADDED: {
    label: 'Checklist Question Added',
    category: 'Data & Approvals',
    template: 'Question added to checklist "{targetName}" by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  CHECKLIST_QUESTION_UPDATED: {
    label: 'Checklist Question Updated',
    category: 'Data & Approvals',
    template: 'Question updated on checklist "{targetName}" by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  CHECKLIST_QUESTION_DELETED: {
    label: 'Checklist Question Deleted',
    category: 'Data & Approvals',
    template: 'Question deleted from checklist "{targetName}" by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  CHECKLIST_QUESTIONS_REORDERED: {
    label: 'Checklist Questions Reordered',
    category: 'Data & Approvals',
    template: 'Questions reordered on checklist "{targetName}" by {actor}',
    placeholders: ['actor', 'targetName'],
  },

  CHECKLIST_COMPLETED: {
    label: 'Checklist Completed',
    category: 'Filter Operations',
    template: 'Checklist "{targetName}" completed for filter by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  BYPASS_DEVIATION: {
    label: 'Stage Bypassed (Deviation)',
    category: 'Filter Operations',
    template: 'Stage "{stage}" bypassed for filter "{targetName}" by {actor} — deviation recorded; justification: "{reason}"',
    placeholders: ['actor', 'targetName', 'stage', 'reason'],
  },
  CYCLE_TERMINATED: {
    label: 'Cleaning Cycle Terminated',
    category: 'Filter Operations',
    template: 'Cleaning cycle terminated for filter "{targetName}" by {actor} — reason: "{reason}"',
    placeholders: ['actor', 'targetName', 'reason'],
  },
  STAGE_APPROVAL_APPROVED: {
    label: 'Cleaning Stage Approved (Interlock)',
    category: 'Filter Operations',
    template: 'Cleaning stage "{stageKey}" approved for filter "{filterName}" by {actor} — remarks: "{reason}"',
    placeholders: ['actor', 'stageKey', 'filterName', 'reason'],
  },
  STAGE_APPROVAL_REJECTED: {
    label: 'Cleaning Stage Rejected (Interlock)',
    category: 'Filter Operations',
    template: 'Cleaning stage "{stageKey}" rejected for filter "{filterName}" by {actor} — restart from "{rejectToStateKey}"; reason: "{reason}"',
    placeholders: ['actor', 'stageKey', 'filterName', 'rejectToStateKey', 'reason'],
  },
  STAGE_APPROVAL_SUPERSEDED: {
    label: 'Cleaning Stage Approval Superseded (Closed Undecided)',
    category: 'Filter Operations',
    template: 'Cleaning stage "{stageKey}" approval request for filter "{filterName}" closed without a decision — the filter had already moved on to "{currentState}" ({reason})',
    placeholders: ['stageKey', 'filterName', 'currentState', 'reason'],
  },

  // Cleaning Profiles
  CLEANING_PROFILE_CREATED: {
    label: 'Cleaning Profile Created',
    category: 'Cleaning Profiles',
    template: 'Cleaning profile "{targetName}" created by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  CLEANING_PROFILE_UPDATED: {
    label: 'Cleaning Profile Updated',
    category: 'Cleaning Profiles',
    template: 'Cleaning profile "{targetName}" updated (new version) by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  CLEANING_PROFILE_DELETED: {
    label: 'Cleaning Profile Archived',
    category: 'Cleaning Profiles',
    template: 'Cleaning profile "{targetName}" archived by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  CLEANING_PROFILE_STATUS_CHANGED: {
    label: 'Cleaning Profile Status Changed',
    category: 'Cleaning Profiles',
    template: 'Cleaning profile "{targetName}" status changed to "{status}" by {actor}',
    placeholders: ['actor', 'targetName', 'status'],
  },

  // Filter Profiles
  FILTER_PROFILE_CREATED: {
    label: 'Filter Profile Created',
    category: 'Filter Profiles',
    template: 'Filter profile created for "{targetName}" by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  FILTER_PROFILE_UPDATED: {
    label: 'Filter Profile Updated',
    category: 'Filter Profiles',
    template: 'Filter profile updated for "{targetName}" by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  FILTER_PROFILE_ASSIGNED: {
    label: 'Filter Profile Assigned',
    category: 'Filter Profiles',
    template: 'Cleaning profile assigned to filter "{targetName}" by {actor}',
    placeholders: ['actor', 'targetName'],
  },

  // Equipment Groups
  EQUIPMENT_GROUP_CREATED: {
    label: 'Equipment Group Created',
    category: 'Equipment Groups',
    template: 'Equipment group "{targetName}" created for block by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  EQUIPMENT_GROUP_UPDATED: {
    label: 'Equipment Group Updated',
    category: 'Equipment Groups',
    template: 'Equipment group "{targetName}" instruments updated by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  // Audit 2026-09-24: live rows exist for both, no template.
  EQUIPMENT_GROUP_ENABLED: {
    label: 'Equipment Group Enabled',
    category: 'Equipment Groups',
    template: 'Equipment group "{targetName}" enabled by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  EQUIPMENT_GROUP_DISABLED: {
    label: 'Equipment Group Disabled',
    category: 'Equipment Groups',
    template: 'Equipment group "{targetName}" disabled by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  EQUIPMENT_GROUP_DELETED: {
    label: 'Equipment Group Deleted',
    category: 'Equipment Groups',
    template: 'Equipment group "{targetName}" deactivated by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  // INJ-04 (security audit 2026-12-10): "Get Latest Values" on the equipment group page fetches a TYPED address.
  // {targetName} = the address (target_id; user name, password and credential parameters removed);
  // {testOutcome} = succeeded / failed.
  INSTRUMENT_URL_TESTED: {
    label: 'Instrument Reading Address Tested',
    category: 'Equipment Groups',
    template: 'Instrument reading address "{targetName}" tested by {actor} — {testOutcome}',
    placeholders: ['targetName', 'actor', 'testOutcome'],
  },

  // PM Schedules
  PM_SCHEDULE_CREATED: {
    label: 'PM Schedule Created',
    category: 'PM Schedules',
    template: 'PM schedule created for "{targetName}" by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  PM_SCHEDULE_UPDATED: {
    label: 'PM Schedule Updated',
    category: 'PM Schedules',
    template: 'PM schedule updated for "{targetName}" by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  PM_SCHEDULE_DELETED: {
    label: 'PM Schedule Deleted',
    category: 'PM Schedules',
    template: 'PM schedule deleted for "{targetName}" by {actor} — reason: "{reason}"',
    placeholders: ['actor', 'targetName', 'reason'],
  },

  // Admin Requests
  // 2026-09-02: these three showed the requester only inside the quoted
  // {targetName} and never their ROLE — the submit path did not even pass
  // userRole, so audit_trail.user_role was blank on every submission. An
  // inspector could see WHO asked for an account change but not the authority
  // they held. {requesterClause} carries "requested by <id> (<ROLE>)" and
  // degrades to the id alone on rows predating this change (no stored role).
  ADMIN_REQUEST_SUBMITTED: {
    label: 'Admin Request Submitted',
    category: 'Data & Approvals',
    template: 'Admin request submitted — "{targetName}" {requesterClause}',
    placeholders: ['targetName', 'requesterClause'],
  },
  ADMIN_REQUEST_APPROVED: {
    label: 'Admin Request Approved',
    category: 'Data & Approvals',
    template: 'Admin request approved — "{targetName}" {requesterClause}, approved by {actor} ({actorRole}){outcomeClause}',
    placeholders: ['actor', 'actorRole', 'targetName', 'requesterClause', 'outcomeClause'],
  },
  // The rejection REASON is on the line, not just in the detail modal. An
  // approval's outcome says what happened; a rejection's entire content is why
  // it was refused, and that is what the requester and an inspector need. It is
  // deliberately not added to the approval template — there the remark is
  // usually "ok" and the outcome clause already carries the substance.
  ADMIN_REQUEST_REJECTED: {
    label: 'Admin Request Rejected',
    category: 'Data & Approvals',
    template: 'Admin request rejected — "{targetName}" {requesterClause}, rejected by {actor} ({actorRole}){remarksClause}',
    placeholders: ['actor', 'actorRole', 'targetName', 'requesterClause', 'remarksClause'],
  },

  // ── 2026-07-08 reconciliation: templates for actions the app emits but that
  // previously had none (they were rendering as bare title-case). ──

  // Record CRUD — generic verbs disambiguated by record type. {recordType} is the
  // human record type from targetType (Cleaning Profile / Filter Profile /
  // Checklist Profile / PM Schedule). Also renders historical rows.
  CREATED: {
    label: 'Created',
    category: 'Data & Approvals',
    template: 'New {recordType} "{targetName}" created by {actor}',
    placeholders: ['actor', 'recordType', 'targetName'],
  },
  UPDATED: {
    label: 'Updated',
    category: 'Data & Approvals',
    template: '{recordType} "{targetName}" updated by {actor}',
    placeholders: ['actor', 'recordType', 'targetName'],
  },
  DELETED: {
    label: 'Deleted',
    category: 'Data & Approvals',
    template: '{recordType} "{targetName}" deleted by {actor}',
    placeholders: ['actor', 'recordType', 'targetName'],
  },
  ARCHIVED: {
    label: 'Archived',
    category: 'Data & Approvals',
    template: '{recordType} "{targetName}" archived by {actor}',
    placeholders: ['actor', 'recordType', 'targetName'],
  },
  // Audit 2026-09-24: cleaning-profile.service.ts emits the bare
  // ACTIVATED / DEACTIVATED on a cleaning-profile status change.
  ACTIVATED: {
    label: 'Activated',
    category: 'Data & Approvals',
    template: '{recordType} "{targetName}" activated by {actor}',
    placeholders: ['actor', 'recordType', 'targetName'],
  },
  DEACTIVATED: {
    label: 'Deactivated',
    category: 'Data & Approvals',
    template: '{recordType} "{targetName}" deactivated by {actor}',
    placeholders: ['actor', 'recordType', 'targetName'],
  },
  ASSIGNED: {
    label: 'Assigned',
    category: 'Data & Approvals',
    template: '{recordType} assignment updated for "{targetName}" by {actor}',
    placeholders: ['actor', 'recordType', 'targetName'],
  },

  // PM Schedules — deviations + approval workflow
  DEVIATION_OPENED: {
    label: 'PM Deviation Opened',
    category: 'PM Schedules',
    template: 'Overdue-PM deviation opened for AHU "{targetName}" by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  DEVIATION_CLOSED: {
    label: 'PM Deviation Closed',
    category: 'PM Schedules',
    template: 'Overdue-PM deviation closed for AHU "{targetName}" by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  // 2026-10-24: a deviation follows its visit's date ("Update the same
  // deviation"); before/after on the row carries the old and new date.
  DEVIATION_UPDATED: {
    label: 'PM Deviation Updated',
    category: 'PM Schedules',
    template: 'Overdue-PM deviation for AHU "{targetName}" moved to the visit\'s new date by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  DEVIATION_OPEN_BLOCKED: {
    label: 'PM Deviation Could Not Be Opened',
    category: 'PM Schedules',
    template: 'Overdue-PM deviation for AHU "{targetName}" could NOT be opened — a closed deviation already occupies this PM task',
    // No {actor}: this row is written by the overdue-PM sweep, not a person, so
    // the template names no actor. The placeholder list previously claimed one,
    // which is what the "every placeholder appears in the template" test caught.
    // Fixed by correcting the metadata — the rendered string is an inspector
    // contract and is left byte-identical.
    placeholders: ['targetName'],
  },
  ACKNOWLEDGE_PM_OVERDUE: {
    label: 'Overdue PM Acknowledged',
    category: 'PM Schedules',
    template: 'Overdue PM task acknowledged for "{targetName}" by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  PM_STARTED: {
    label: 'PM Started',
    category: 'PM Schedules',
    template: 'PM started for "{targetName}" by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  AHU_PM_FILTER_SET_MODE_UPDATED: {
    label: 'AHU PM Filter-Set Mode Updated',
    category: 'PM Schedules',
    template: 'PM filter-set mode updated for AHU "{targetName}" by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  // A scheduled PM that was NOT performed, written off with a reason at the
  // start of a later cleaning (2026-08-27). Deliberately worded as "not
  // performed" — this is the opposite of a completion record.
  PM_TASK_SKIPPED: {
    label: 'PM Task Not Performed',
    category: 'PM Schedules',
    template: 'Scheduled PM was NOT performed — written off by {actor} with reason: "{reason}"',
    placeholders: ['actor', 'reason'],
  },
  PM_SCHEDULE_APPROVED: {
    label: 'PM Schedule Approved',
    category: 'PM Schedules',
    template: 'PM schedule "{targetName}" approved by {actor} — remarks: "{reason}"',
    placeholders: ['actor', 'targetName', 'reason'],
  },
  PM_SCHEDULE_REJECTED: {
    label: 'PM Schedule Rejected',
    category: 'PM Schedules',
    template: 'PM schedule "{targetName}" rejected by {actor} — reason: "{reason}"',
    placeholders: ['actor', 'targetName', 'reason'],
  },
  PM_SCHEDULE_REVIEWED: {
    label: 'PM Schedule Reviewed',
    category: 'PM Schedules',
    template: 'PM schedule "{targetName}" reviewed by {actor} — remarks: "{reason}"',
    placeholders: ['actor', 'targetName', 'reason'],
  },
  PM_SCHEDULE_REVIEW_MODIFIED: {
    label: 'PM Schedule Revised in Review',
    category: 'PM Schedules',
    template: 'PM schedule "{targetName}" modified during review by {actor} — reason: "{reason}"',
    placeholders: ['actor', 'targetName', 'reason'],
  },
  PM_SCHEDULE_EDIT_REQUESTED: {
    label: 'PM Schedule Edit Requested',
    category: 'PM Schedules',
    template: 'Edit requested for PM schedule "{targetName}" by {actor} — reason: "{reason}"',
    placeholders: ['actor', 'targetName', 'reason'],
  },
  PM_SCHEDULE_RESUBMITTED: {
    label: 'PM Schedule Resubmitted',
    category: 'PM Schedules',
    template: 'PM schedule "{targetName}" resubmitted by {actor} — remarks: "{reason}"',
    placeholders: ['actor', 'targetName', 'reason'],
  },
  PM_SCHEDULE_IMPORTED: {
    label: 'PM Schedule Imported',
    category: 'PM Schedules',
    template: 'PM schedule imported for "{targetName}" by {actor}',
    placeholders: ['actor', 'targetName'],
  },

  // Filter Operations
  DRYER_STARTED: {
    label: 'Dryer Started',
    category: 'Filter Operations',
    template: 'Dryer started for filter "{targetName}" by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  DRYER_READINGS_SUBMITTED: {
    label: 'Dryer Readings Submitted',
    category: 'Filter Operations',
    template: 'Dryer readings submitted for filter "{targetName}" by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  FILTER_LIFECYCLE_STATE_CHANGED: {
    label: 'Filter Lifecycle State Changed',
    category: 'Filter Operations',
    template: 'Filter "{targetName}" lifecycle state changed by {actor}',
    placeholders: ['actor', 'targetName'],
  },

  // Filter Management — replacement / retirement / bulk / block change
  // 2026-08-10: the old template named only the filter being replaced, so the
  // audit line ("Filter X replaced by superadmin") never said what replaced it —
  // the one fact an inspector needs to follow the chain to the successor record.
  // Both names have always been in afterValue (oldFilterName / newFilterName,
  // written together at the single FILTER_REPLACED site in
  // filter-operations.service.ts), so this is a display change only: no audit row
  // is rewritten and no checksum is touched. The full UUIDs are shown in the
  // detail modal's Replacement panel rather than here — two 36-char ids would
  // make the table row unreadable.
  FILTER_REPLACED: {
    label: 'Filter Replaced',
    category: 'Filter Management',
    template: 'Filter "{oldFilterName}" replaced with "{newFilterName}" by {actor} — remarks: "{reason}"',
    placeholders: ['actor', 'oldFilterName', 'newFilterName', 'reason'],
  },
  FILTER_RETIRED: {
    label: 'Filter Retired',
    category: 'Filter Management',
    template: 'Filter "{targetName}" retired by {actor} — remarks: "{reason}"',
    placeholders: ['actor', 'targetName', 'reason'],
  },
  // Filter creation workflow (2026-09-04). One row per FILTER, not per batch —
  // an inspector asks who approved THIS filter, and a batch-level row cannot
  // answer that. Mirrors the PM_SCHEDULE_* workflow entries above.
  FILTER_REVIEWED: {
    label: 'Filter Reviewed',
    category: 'Filter Management',
    template: 'New filter "{targetName}" reviewed by {actor} — remarks: "{reason}"',
    placeholders: ['actor', 'targetName', 'reason'],
  },
  FILTER_APPROVED: {
    label: 'Filter Approved',
    category: 'Filter Management',
    template: 'New filter "{targetName}" approved for use by {actor} — remarks: "{reason}"',
    placeholders: ['actor', 'targetName', 'reason'],
  },
  FILTER_REJECTED: {
    label: 'Filter Rejected',
    category: 'Filter Management',
    template: 'New filter "{targetName}" rejected by {actor} with reason: "{reason}"',
    placeholders: ['actor', 'targetName', 'reason'],
  },
  FILTER_RESUBMITTED: {
    label: 'Filter Resubmitted',
    category: 'Filter Management',
    template: 'Rejected filter "{targetName}" corrected and resubmitted by {actor} — remarks: "{reason}"',
    placeholders: ['actor', 'targetName', 'reason'],
  },
  BULK_FILTER_UPLOAD: {
    label: 'Filters Bulk Uploaded',
    category: 'Filter Management',
    template: 'Filters bulk-uploaded by {actor}',
    placeholders: ['actor'],
  },
  BLOCK_CHANGE_REQUESTED: {
    label: 'Block Change Requested',
    category: 'Filter Management',
    template: 'Block change requested for filter "{targetName}" by {actor} — reason: "{reason}"',
    placeholders: ['actor', 'targetName', 'reason'],
  },
  // Audit 2026-09-24: emitted by block-change.service.ts but never templated,
  // so the Audit Trail rendered the raw action key + a UUID.
  BLOCK_CHANGE_APPROVED: {
    label: 'Block Change Approved',
    category: 'Filter Management',
    template: 'Block change for filter "{targetName}" approved by {actor} — remarks: "{reason}"',
    placeholders: ['actor', 'targetName', 'reason'],
  },
  BLOCK_CHANGE_REJECTED: {
    label: 'Block Change Rejected',
    category: 'Filter Management',
    template: 'Block change for filter "{targetName}" rejected by {actor} — reason: "{reason}"',
    placeholders: ['actor', 'targetName', 'reason'],
  },
  REPLACEMENT_SCHEDULE_UPLOADED: {
    label: 'Replacement Schedule Uploaded',
    category: 'Filter Management',
    template: 'Replacement schedule uploaded by {actor}',
    placeholders: ['actor'],
  },
  REPLACEMENT_SCHEDULE_APPROVED: {
    label: 'Replacement Schedule Approved',
    category: 'Filter Management',
    template: 'Replacement schedule "{targetName}" approved by {actor} — remarks: "{reason}"',
    placeholders: ['actor', 'targetName', 'reason'],
  },
  REPLACEMENT_SCHEDULE_REJECTED: {
    label: 'Replacement Schedule Rejected',
    category: 'Filter Management',
    template: 'Replacement schedule "{targetName}" rejected by {actor} — reason: "{reason}"',
    placeholders: ['actor', 'targetName', 'reason'],
  },
  REPLACEMENT_SCHEDULE_REVIEWED: {
    label: 'Replacement Schedule Reviewed',
    category: 'Filter Management',
    template: 'Replacement schedule "{targetName}" reviewed by {actor} — remarks: "{reason}"',
    placeholders: ['actor', 'targetName', 'reason'],
  },
  REPLACEMENT_SCHEDULE_REVIEW_MODIFIED: {
    label: 'Replacement Schedule Revised in Review',
    category: 'Filter Management',
    template: 'Replacement schedule "{targetName}" modified during review by {actor} — reason: "{reason}"',
    placeholders: ['actor', 'targetName', 'reason'],
  },
  REPLACEMENT_SCHEDULE_RESUBMITTED: {
    label: 'Replacement Schedule Resubmitted',
    category: 'Filter Management',
    template: 'Replacement schedule "{targetName}" resubmitted by {actor} — remarks: "{reason}"',
    placeholders: ['actor', 'targetName', 'reason'],
  },

  // 2026-12-07 (DECISIONS #58)
  APPROVED_RECORD_CHANGED: {
    label: 'Approved Record Changed',
    category: 'Filter Management',
    template: 'Approved record "{targetName}" details changed by {actor} — reason: "{reason}"',
    placeholders: ['actor', 'targetName', 'reason'],
  },

  // Data & Approvals
  // (GUEST_CLEANING_REQUEST_SUBMITTED removed 2026-12-03 with the feature; its records are deleted too.)
  REPORT_REVIEW_SUBMITTED: {
    label: 'Report Sent for Review',
    category: 'Data & Approvals',
    template: 'Report "{targetName}" sent for review by {actor} — remarks: "{reason}"',
    placeholders: ['actor', 'targetName', 'reason'],
  },
  // Audit 2026-09-24: the other three report-review outcomes were emitted
  // (report-reviews/service.ts) but untemplated.
  REPORT_REVIEW_REVIEWED: {
    label: 'Report Reviewed',
    category: 'Data & Approvals',
    template: 'Report "{targetName}" reviewed and sent for approval by {actor} — remarks: "{reason}"',
    placeholders: ['actor', 'targetName', 'reason'],
  },
  REPORT_REVIEW_APPROVED: {
    label: 'Report Approved',
    category: 'Data & Approvals',
    template: 'Report "{targetName}" approved by {actor} — remarks: "{reason}"',
    placeholders: ['actor', 'targetName', 'reason'],
  },
  REPORT_REVIEW_REJECTED: {
    label: 'Report Rejected',
    category: 'Data & Approvals',
    template: 'Report "{targetName}" rejected by {actor} — reason: "{reason}"',
    placeholders: ['actor', 'targetName', 'reason'],
  },

  // User Management
  USER_GROUP_CREATED: {
    label: 'User Group Created',
    category: 'User Management',
    template: 'User group "{targetName}" created by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  USER_GROUP_UPDATED: {
    label: 'User Group Updated',
    category: 'User Management',
    template: 'User group "{targetName}" updated by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  USER_GROUP_DELETED: {
    label: 'User Group Deleted',
    category: 'User Management',
    template: 'User group "{targetName}" deleted by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  USER_GROUP_MEMBERS_ADDED: {
    label: 'User Group Members Added',
    category: 'User Management',
    template: 'Members added to user group "{targetName}" by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  USER_GROUP_MEMBER_REMOVED: {
    label: 'User Group Member Removed',
    category: 'User Management',
    template: 'Member removed from user group "{targetName}" by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  PASSWORD_RESET_REQUESTED: {
    label: 'Password Reset Requested',
    category: 'User Management',
    template: 'Password reset requested for "{targetUser}" via Forgot Password',
    placeholders: ['targetUser'],
  },
  PASSWORD_RESET_REQUEST_APPROVED: {
    label: 'Password Reset Approved',
    category: 'User Management',
    template: 'Password reset request approved for "{targetUser}" by {actor}',
    placeholders: ['actor', 'targetUser'],
  },
  PASSWORD_RESET_REQUEST_REJECTED: {
    label: 'Password Reset Rejected',
    category: 'User Management',
    template: 'Password reset request rejected for "{targetUser}" by {actor}',
    placeholders: ['actor', 'targetUser'],
  },

  // Configuration — help, notifications, integrations, audit self-admin
  HELP_ARTICLE_CREATED: {
    label: 'Help Article Created',
    category: 'Configuration',
    template: 'Help article "{targetName}" created by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  HELP_ARTICLE_UPDATED: {
    label: 'Help Article Updated',
    category: 'Configuration',
    template: 'Help article "{targetName}" updated by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  HELP_ARTICLE_DELETED: {
    label: 'Help Article Deleted',
    category: 'Configuration',
    template: 'Help article "{targetName}" deleted by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  NOTIFICATION_RULE_CREATED: {
    label: 'Notification Rule Created',
    category: 'Configuration',
    template: 'Notification rule "{targetName}" created by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  NOTIFICATION_RULE_UPDATED: {
    label: 'Notification Rule Updated',
    category: 'Configuration',
    template: 'Notification rule "{targetName}" updated by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  NOTIFICATION_RULE_DELETED: {
    label: 'Notification Rule Deleted',
    category: 'Configuration',
    template: 'Notification rule "{targetName}" deleted by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  NOTIFICATION_DELETED: {
    label: 'Notification Deleted',
    category: 'Configuration',
    template: 'Notification "{targetName}" permanently deleted by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  NOTIFICATIONS_BULK_DELETED: {
    label: 'Notifications Bulk Deleted',
    category: 'Configuration',
    template: 'Multiple notifications permanently deleted by {actor}',
    placeholders: ['actor'],
  },
  NOTIFICATION_LOG_DELETED: {
    label: 'Notification Delivery Log Deleted',
    category: 'Configuration',
    template: 'Notification delivery log "{targetName}" permanently deleted by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  LDAP_CONFIG_UPDATED: {
    label: 'LDAP Configuration Updated',
    category: 'Configuration',
    template: 'LDAP configuration updated by {actor}',
    placeholders: ['actor'],
  },
  NOTIFICATION_TEMPLATE_CREATED: {
    label: 'Notification Template Created',
    category: 'Configuration',
    template: 'Notification template "{targetName}" created by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  NOTIFICATION_TEMPLATE_UPDATED: {
    label: 'Notification Template Updated',
    category: 'Configuration',
    template: 'Notification template "{targetName}" updated by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  NOTIFICATION_TEMPLATE_DELETED: {
    label: 'Notification Template Deleted',
    category: 'Configuration',
    template: 'Notification template "{targetName}" deleted by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  UPDATE_EMAIL_CONFIG: {
    label: 'Email Settings Updated',
    category: 'Configuration',
    template: 'Email (SMTP) settings updated by {actor}',
    placeholders: ['actor'],
  },
  UPDATE_SMS_CONFIG: {
    label: 'SMS Settings Updated',
    category: 'Configuration',
    template: 'SMS gateway settings updated by {actor}',
    placeholders: ['actor'],
  },
  // DB-10 (security audit 2026-12-10): plain stored passwords of the e-mail / SMS / directory settings scrambled
  // by the system (actor `system`) at API start or after a restore. target_id = the settings rows; the afterValue
  // names the fields, never a value.
  CONFIG_SECRETS_SCRAMBLED: {
    label: 'Stored Passwords Scrambled',
    category: 'Configuration',
    template: 'Stored passwords of the e-mail, SMS and directory settings scrambled by the system',
    placeholders: [],
  },
  // DECISIONS #83 (2026-12-15): the one-time restore, at the upgrade, of text the removed HTML cleaner saved as
  // &amp; / &lt; / &gt; (actor `system`). beforeValue / afterValue: `<table>.<id>.<field>` -> the text.
  TYPED_TEXT_RESTORED: {
    label: 'Saved Text Restored As Typed',
    category: 'Configuration',
    template: 'Text saved with &amp; / &lt; / &gt; restored to the characters typed (& < >) by the system',
    placeholders: [],
  },
  // SEC-03 (2026-10-22). {testClause} = "Test email to <recipient>" / "Test SMS to
  // <recipient>" / "SMTP connection test"; {testOutcome} = succeeded / failed.
  NOTIFICATION_TEST_SENT: {
    label: 'Test Notification Sent',
    category: 'Configuration',
    template: '{testClause} by {actor} — {testOutcome}',
    placeholders: ['testClause', 'actor', 'testOutcome'],
  },
  DASHBOARD_CREATED: {
    label: 'Dashboard Created',
    category: 'Configuration',
    template: 'Dashboard "{targetName}" created by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  // Audit 2026-09-24 (compliance F1): the other eight dashboard mutations now audit.
  DASHBOARD_UPDATED: {
    label: 'Dashboard Updated',
    category: 'Configuration',
    template: 'Dashboard "{targetName}" updated by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  DASHBOARD_DELETED: {
    label: 'Dashboard Deleted',
    category: 'Configuration',
    template: 'Dashboard "{targetName}" deactivated by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  DASHBOARD_WIDGET_CREATED: {
    label: 'Dashboard Widget Added',
    category: 'Configuration',
    template: 'Dashboard widget "{targetName}" added by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  DASHBOARD_WIDGET_UPDATED: {
    label: 'Dashboard Widget Updated',
    category: 'Configuration',
    template: 'Dashboard widget "{targetName}" updated by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  DASHBOARD_WIDGET_DELETED: {
    label: 'Dashboard Widget Removed',
    category: 'Configuration',
    template: 'Dashboard widget "{targetName}" removed by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  DASHBOARD_LAYOUT_UPDATED: {
    label: 'Dashboard Layout Updated',
    category: 'Configuration',
    template: 'Dashboard "{targetName}" layout rearranged by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  DASHBOARD_ASSIGNED: {
    label: 'Dashboard Assigned',
    category: 'Configuration',
    template: 'Dashboard "{targetName}" assigned by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  DASHBOARD_UNASSIGNED: {
    label: 'Dashboard Unassigned',
    category: 'Configuration',
    template: 'Dashboard "{targetName}" assignment removed by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  SUPER_ADMIN_API_ACCESS_CHANGED: {
    label: 'Super Admin API Access Changed',
    category: 'Configuration',
    template: 'Super Admin API access changed by {actor}',
    placeholders: ['actor'],
  },
  // NO LONGER EMITTED (2026-08-27). The write was removed from
  // POST /api/auth/offline-grant — every tablet offline window minted one, making
  // it the highest-volume action in the trail (1,585 rows across all 8 roles).
  // RETAINED per the never-delete policy in audit-actions.ts: the historic rows
  // still render through this template. They are visible to SUPER_ADMIN only
  // (apps/api/src/lib/audit-visibility.ts).
  GRANT_OFFLINE_REPLAY: {
    label: 'Offline Replay Granted',
    category: 'Configuration',
    template: 'Offline replay window granted by {actor}',
    placeholders: ['actor'],
  },
  AUDIT_RECORD_DELETED: {
    label: 'Audit Record Deleted',
    category: 'Configuration',
    template: 'Audit record permanently deleted by {actor} — reason: "{reason}"',
    placeholders: ['actor', 'reason'],
  },
  AUDIT_RECORD_REDACTED: {
    label: 'Audit Record Redacted',
    category: 'Configuration',
    template: 'Audit record redacted by {actor} — reason: "{reason}"',
    placeholders: ['actor', 'reason'],
  },
  AUDIT_RECORDS_BULK_DELETED: {
    label: 'Audit Records Bulk Deleted',
    category: 'Configuration',
    template: 'Multiple audit records permanently deleted by {actor} — reason: "{reason}"',
    placeholders: ['actor', 'reason'],
  },
  AUDIT_RECORDS_BULK_REDACTED: {
    label: 'Audit Records Bulk Redacted',
    category: 'Configuration',
    template: 'Multiple audit records redacted by {actor} — reason: "{reason}"',
    placeholders: ['actor', 'reason'],
  },
  AUDIT_RECORD_UPDATED: {
    label: 'Audit Record Edited',
    category: 'Configuration',
    template: 'Audit record edited in place by {actor} — reason: "{reason}"',
    placeholders: ['actor', 'reason'],
  },

  // Manual record management — Config → Filter Data Management.
  // {recordType} is derived from the row's targetType, so one template renders
  // "Cleaning Cycle record manually created…", "Notification record…", etc.
  MANUAL_RECORD_CREATED: {
    label: 'Record Manually Created',
    category: 'Data & Approvals',
    template: '{recordType} record manually created by {actor} — reason: "{reason}"',
    placeholders: ['actor', 'recordType', 'reason'],
  },
  MANUAL_RECORD_UPDATED: {
    label: 'Record Manually Edited',
    category: 'Data & Approvals',
    template: '{recordType} record manually edited by {actor} — reason: "{reason}"',
    placeholders: ['actor', 'recordType', 'reason'],
  },
  MANUAL_RECORD_DELETED: {
    label: 'Record Manually Deleted',
    category: 'Data & Approvals',
    template: '{recordType} record manually deleted by {actor} — reason: "{reason}"',
    placeholders: ['actor', 'recordType', 'reason'],
  },

  // ── AHU ON/OFF + FCR (2026-12-01, tasks/AHU-ONOFF-AND-FCR-PLAN.md) ──
  // The typed remarks / decision remarks are in the row's `reason` column (the
  // Audit Trail's Reason column), so the lines below do not repeat them.
  // {targetName} = afterValue.name (the AHU, or the FCR number);
  // {status} on AHU_STATE_CHANGED = the AHU's new running state.
  AHU_STATE_REQUESTED: {
    label: 'AHU ON/OFF Requested',
    category: 'Filter Management',
    template: 'AHU ON/OFF change requested for "{targetName}" by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  // Written until 2026-12-05 (kept for those rows); since then AHU_STATE_REQUEST_DONE.
  AHU_STATE_APPROVED: {
    label: 'AHU ON/OFF Request Approved',
    category: 'Filter Management',
    template: 'AHU ON/OFF request for "{targetName}" approved by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  // 2026-12-05: the user receiving the request switches the AHU (no approval step).
  AHU_STATE_REQUEST_DONE: {
    label: 'AHU ON/OFF Request Done',
    category: 'Filter Management',
    template: 'AHU ON/OFF request for "{targetName}" carried out by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  AHU_STATE_REJECTED: {
    label: 'AHU ON/OFF Request Rejected',
    category: 'Filter Management',
    template: 'AHU ON/OFF request for "{targetName}" rejected by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  AHU_STATE_CHANGED: {
    label: 'AHU Switched ON/OFF',
    category: 'Filter Management',
    template: 'AHU "{targetName}" switched {status} by {actor}',
    placeholders: ['actor', 'targetName', 'status'],
  },
  // Since 2026-12-05 the request is open at once (its cleaning in My Tasks); no
  // acknowledge row follows it.
  FCR_REQUESTED: {
    label: 'Filter Cleaning Requested (FCR)',
    category: 'Filter Management',
    template: 'Filter cleaning request {targetName} raised by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  // Written until 2026-12-03 (kept for those rows); since then FCR_ACKNOWLEDGED.
  FCR_APPROVED: {
    label: 'Filter Cleaning Request Approved',
    category: 'Filter Management',
    template: 'Filter cleaning request {targetName} approved by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  // Written 2026-12-03 .. 2026-12-04, and since then only when a request raised
  // before 2026-12-05 is opened.
  FCR_ACKNOWLEDGED: {
    label: 'Filter Cleaning Request Acknowledged',
    category: 'Filter Management',
    template: 'Filter cleaning request {targetName} acknowledged by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  FCR_REJECTED: {
    label: 'Filter Cleaning Request Rejected',
    category: 'Filter Management',
    template: 'Filter cleaning request {targetName} rejected by {actor}',
    placeholders: ['actor', 'targetName'],
  },
  // Written once per ITEM (a filter, or an AHU's covered filters) when it is done —
  // by cleaning, or by every covered filter being retired / deleted. Neutral on
  // purpose: which item, how it completed and whether the whole request is now
  // complete are in the row's `reason`.
  FCR_TASK_COMPLETED: {
    label: 'Filter Cleaning Task Completed',
    category: 'Filter Management',
    template: 'Filter cleaning task of {targetName} completed',
    placeholders: ['targetName'],
  },
  // Services page (2026-12-04, Super Admin only).
  SERVICE_RESTART_REQUESTED: {
    label: 'Service Restart Requested',
    category: 'Configuration',
    template: 'Restart of "{targetName}" requested by {actor} with reason "{reason}"',
    placeholders: ['actor', 'targetName', 'reason'],
  },
  SCHEDULED_JOB_STOPPED: {
    label: 'Background Job / Task Stopped',
    category: 'Configuration',
    template: '"{targetName}" stopped by {actor} with reason "{reason}"',
    placeholders: ['actor', 'targetName', 'reason'],
  },
  SCHEDULED_JOB_STARTED: {
    label: 'Background Job / Task Started',
    category: 'Configuration',
    template: '"{targetName}" started by {actor} with reason "{reason}"',
    placeholders: ['actor', 'targetName', 'reason'],
  },
  SCHEDULED_JOB_RUN_REQUESTED: {
    label: 'Background Job / Task Run Now',
    category: 'Configuration',
    template: '"{targetName}" run now by {actor} with reason "{reason}"',
    placeholders: ['actor', 'targetName', 'reason'],
  },
};

/** Extract just the template strings as defaults for the config schema */
export function getDefaultTemplates(): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, def] of Object.entries(AUDIT_TEMPLATE_DEFAULTS)) {
    result[key] = def.template;
  }
  return result;
}
