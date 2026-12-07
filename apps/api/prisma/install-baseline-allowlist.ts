/**
 * The system settings a fresh install starts with (prisma/install-baseline.json).
 * Everything else stays at the app default. Shared by export-install-baseline.ts
 * (what it copies) and src/__tests__/install-baseline.test.ts (every setting the
 * baseline ships must be on this list, or the next re-export silently drops it).
 *
 * The list is the guard against shipping credentials (SMTP / SMS / LDAP) or this
 * PC's paths: a new key stays out until someone decides it belongs in a new install.
 */
export const SETTINGS_ALLOWLIST = [
  // Access + e-signature (what the OQ scripts verify)
  'access-matrix', 'action-reauth', 'tablet-access', 'dashboard-cards', 'export-options',
  'super-admin-api-access',
  // Security ('login-security' dropped 2026-12-02: the setting no longer exists —
  // a lock lasts until an administrator unlocks the account.)
  'password-policy', 'session', 'user-id',
  // Workflows. 'guest-cleaning-requests' dropped 2026-12-03 with the guest request.
  // 'fcr-approval' / 'ahu-state-approval' added 2026-12-06: the baseline has shipped
  // fcr-approval since 2026-12-03 (hand-added), so a re-export used to drop it.
  'filter-approval', 'pm-schedule-approval', 'replacement-schedule-approval', 'stage-interlock',
  'block-change-approval', 'pm-schedule-settings', 'qnn-notifications',
  'ahu-completion-process', 'ahu-state-approval', 'fcr-approval',
  // 2026-12-07 (DECISIONS #58): editing approved records, default REAPPROVE.
  'approved-record-edit',
  // Display / reports
  'branding', 'datetime', 'pagination', 'export-limit', 'backup-format', 'offline-cache',
  'report-page-titles', 'report-settings', 'report-signatories',
  // Dropdown lists
  'filter-cleaning-reasons', 'filter-field-options',
] as const;
