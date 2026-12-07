import { z } from 'zod';

export const brandingConfigSchema = z.object({
  // Logo & App Identity
  appName: z.string().min(1).max(50).default('DigiLog'),
  appTagline: z.string().max(100).default('21 CFR Part 11 Compliant Digital Logbook'),
  logoText: z.string().min(1).max(5).default('DL'),
  logoUrl: z.string().max(3000000).default(''), // URL or data URI for logo image; ~3M chars ≈ a 2MB base64 image (raised from 500k 2026-06-29)

  // Browser tab (2026-09-03). Deliberately SEPARATE from appName: appName
  // ("DigiLog") names the product in the sidebar and on report headers, while
  // the tab names the system the plant staff actually recognise. One field,
  // one source — a blank browserTitle is rejected rather than silently
  // falling back to appName, so the tab never changes for a reason the
  // operator did not choose.
  browserTitle: z.string().min(1).max(60).default('Filter Management System'),
  // Data URI (or path) for the tab icon. '' = fall back to the bundled
  // /pwa-192x192.png. Capped ~10x below logoUrl on purpose: updateConfig writes
  // BOTH beforeValue and afterValue of every branding save into the immutable,
  // hash-chained audit_trail, so a fat icon is permanent weight in a table that
  // cannot be pruned. 300k chars ≈ a 200KB image — generous for a 32-256px icon.
  faviconUrl: z.string().max(300000).default(''),

  // Company Info
  companyName: z.string().min(1).max(100).default('Controlytics AI Pvt Ltd'),
  version: z.string().min(1).max(20).default('1.0'),

  // Colors
  primaryColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).default('#1e3a5f'),
  secondaryColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).default('#3b82f6'),
  accentColor: z.string().regex(/^#[0-9A-Fa-f]{6}$/).default('#8b5cf6'),

  // Gradient colors for decorative elements
  gradientStart: z.string().regex(/^#[0-9A-Fa-f]{6}$/).default('#3b82f6'),
  gradientMiddle: z.string().regex(/^#[0-9A-Fa-f]{6}$/).default('#8b5cf6'),
  gradientEnd: z.string().regex(/^#[0-9A-Fa-f]{6}$/).default('#ec4899'),

  // Background colors
  loginBgStart: z.string().regex(/^#[0-9A-Fa-f]{6}$/).default('#0f172a'),
  loginBgEnd: z.string().regex(/^#[0-9A-Fa-f]{6}$/).default('#1e3a5f'),
  // Color theme preset
  colorTheme: z.string().default('ocean'),
});

/**
 * The shortest password any setting may ask for (operator 2026-12-03: "minimum and
 * maximum length should be settable down to 4-8"; was 8, and the maximum started at 32).
 * Every hard floor in the API route schemas and the shared form schemas is this
 * number; the stored policy's own minLength is the real rule above it.
 */
export const PASSWORD_LENGTH_FLOOR = 4;

const passwordPolicyFields = z.object({
  // Password Settings
  minLength: z.number().min(PASSWORD_LENGTH_FLOOR).max(32).default(8),
  maxLength: z.number().min(PASSWORD_LENGTH_FLOOR).max(128).default(128),
  requireUppercase: z.boolean().default(true),
  requireLowercase: z.boolean().default(true),
  requireNumbers: z.boolean().default(true),
  requireSpecialChars: z.boolean().default(true),
  minUppercase: z.number().min(0).default(1),
  minLowercase: z.number().min(0).default(1),
  minNumbers: z.number().min(0).default(1),
  minSpecialChars: z.number().min(0).default(1),
  preventReuseCount: z.number().min(1).max(24).default(12),
  cannotBeUserId: z.boolean().default(true),
  cannotContainUserId: z.boolean().default(true),

  // Login security: the failed-attempt threshold. A lock it triggers lasts
  // until an administrator unlocks the account (2026-12-02); there is no
  // lockout type or duration to configure.
  maxFailedAttempts: z.number().min(3).max(10).default(5),

  // Password Expiry
  passwordExpiryDays: z.number().min(0).max(365).default(90), // 0 = disabled
  // Days before expiry to start warning the affected user (one notification per
  // day for the last N days, plus a one-time notice on the expiry day). 0 = off.
  expiryNotificationDays: z.number().min(0).max(90).default(0),

  // Session Settings (moved from sessionConfigSchema)
  autoLogoutEnabled: z.boolean().default(true),
  // 2 minutes allowed since 2026-12-07 (operator: auto logout 2 min, warning 1 min); was 5.
  idleTimeoutMinutes: z.number().min(2).max(60).default(15),
  warningMinutes: z.number().min(1).max(5).default(2),
});

// The two ranges used to be 8-32 and 32-128, so the maximum could never be below the
// minimum. Since both start at PASSWORD_LENGTH_FLOOR they can cross, and a policy whose
// maximum is under its minimum, or under the characters it requires, accepts no password.
export const passwordPolicySchema = passwordPolicyFields.superRefine((p, ctx) => {
  if (p.maxLength < p.minLength) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['maxLength'],
      message: `Maximum length cannot be less than the minimum length (${p.minLength})` });
    return;
  }
  const required = (p.requireUppercase ? p.minUppercase : 0) + (p.requireLowercase ? p.minLowercase : 0)
    + (p.requireNumbers ? p.minNumbers : 0) + (p.requireSpecialChars ? p.minSpecialChars : 0);
  if (required > p.maxLength) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['maxLength'],
      message: `Maximum length (${p.maxLength}) is less than the ${required} characters the policy requires` });
  }
  // The warning is shown that many minutes BEFORE the auto logout, so it must be shorter than the idle timeout
  // (2026-12-07: with a 2-minute idle timeout a 2..5-minute warning would start at once).
  if (p.autoLogoutEnabled && p.warningMinutes >= p.idleTimeoutMinutes) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['warningMinutes'],
      message: `The warning must be shorter than the idle timeout (${p.idleTimeoutMinutes} minutes)` });
  }
});

// loginSecuritySchema (lockoutType TEMPORARY|PERMANENT + lockoutDurationMinutes)
// removed 2026-12-02, operator decision: a locked account ALWAYS stays locked
// until an administrator unlocks it, so neither setting may exist. A stored
// `login-security` system_config row is no longer read by anything.

// Kept for backward compatibility with existing data
export const sessionConfigSchema = z.object({
  sessionDurationHours: z.number().min(1).max(24).default(8),
  autoLogoutEnabled: z.boolean().default(true),
  idleTimeoutMinutes: z.number().min(2).max(60).default(15),
  warningMinutes: z.number().min(1).max(5).default(2),
});

export const datetimeConfigSchema = z.object({
  dateFormat: z.enum(['DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD', 'DD-MMM-YYYY', 'MMM DD, YYYY']).default('DD/MM/YYYY'),
  timeFormat: z.enum(['12-hour', '24-hour']).default('24-hour'),
  timezone: z.literal('Asia/Kolkata').default('Asia/Kolkata'),
});

// User ID Configuration Schema
export const userIdConfigSchema = z.object({
  // Format type
  format: z.enum([
    'NUMBERS_ONLY',           // e.g., 12345
    'LETTERS_ONLY',           // e.g., ABCDE
    'LETTERS_NUMBERS',        // e.g., ABC123
    'PREFIX_NUMBERS',         // e.g., EMP001
    'PREFIX_LETTERS',         // e.g., USR-ABC
    'PREFIX_LETTERS_NUMBERS', // e.g., EMP-AB12
    'CUSTOM_PATTERN',         // Custom regex pattern
  ]).default('LETTERS_NUMBERS'),

  // Length settings (fixed length)
  length: z.number().min(3).max(20).default(6),

  // Prefix settings (when format includes PREFIX_*)
  prefix: z.string().max(10).default(''),
  prefixSeparator: z.enum(['-', '_', '', '/']).default('-'),

  // Case settings for letters
  letterCase: z.enum(['UPPERCASE', 'LOWERCASE', 'MIXED']).default('UPPERCASE'),

  // Auto-generation settings
  autoGenerate: z.boolean().default(false),
  startNumber: z.number().min(1).default(1),

  // Custom pattern (regex) - only used when format is CUSTOM_PATTERN
  customPattern: z.string().max(100).default(''),
  customPatternExample: z.string().max(50).default(''),
  customPatternDescription: z.string().max(200).default(''),
});

// Audit Templates Configuration Schema
export const auditTemplatesSchema = z.record(z.string(), z.string());

// Pagination Configuration Schema
export const paginationConfigSchema = z.object({
  limit: z.number().min(1).default(100), // no upper bound (operator decision 2026-09-04)
  count: z.number().min(2).max(10).default(3),
  options: z.array(z.number().min(5)).min(2).max(10).default([10, 25, 50]),
}).refine(data => data.options.every(opt => opt <= data.limit), {
  message: 'All option values must be less than or equal to the limit',
  path: ['options'],
});

// Export Limit Configuration Schema (SUPER_ADMIN-only).
//
// Guards report/export size. Client-side PDF (jsPDF) / Excel (xlsx) generation
// builds the whole file in the browser tab's memory and OOMs past tens of
// thousands of rows. `maxRecords` is the configurable SOFT limit; the zod
// `.max()` is the HARD ceiling the admin can never exceed (set below the
// observed ~50–60k failure point). `message` is the user-facing text shown when
// an export is blocked — `{count}` (attempted rows) and `{max}` (the limit) are
// substituted at render time; either placeholder may be omitted safely.
export const EXPORT_LIMIT_DEFAULT_MAX = 10000;
export const EXPORT_LIMIT_DEFAULT_MESSAGE =
  'The current filters match {count} records, which exceeds the maximum export limit of {max}. Please narrow your date range or filters and try again.';

export const exportLimitConfigSchema = z.object({
  maxRecords: z.number().int().min(1).default(EXPORT_LIMIT_DEFAULT_MAX), // no ceiling (operator decision 2026-09-04)
  message: z.string().min(1).max(500).default(EXPORT_LIMIT_DEFAULT_MESSAGE),
});
export type ExportLimitConfig = z.infer<typeof exportLimitConfigSchema>;

// Backup Format Configuration Schema (SUPER_ADMIN-only).
//
// Default file format preselected on the Backup & Restore page. Restricted to
// the two formats `POST /api/backup/restore` can actually read back: SQL and
// CSV exports are analysis/out-of-band artifacts, and defaulting to one would
// silently produce backups the application cannot restore. The operator can
// still choose any of the four formats ad hoc on the page — this sets the
// starting selection, it does not lock it.
// 2026-08-08: `dump` (pg_dump -Fc custom archive) added and made the default.
// It is the only format that carries the SCHEMA as well as the data, the only
// one that can rebuild the database from nothing, and the only one pgAdmin's
// Restore dialog can read. json/bak remain data-only, in-app restorable.
export const BACKUP_FORMATS = ['dump', 'json', 'bak'] as const;
export type BackupFormatValue = (typeof BACKUP_FORMATS)[number];
export const BACKUP_FORMAT_DEFAULT: BackupFormatValue = 'dump';

export const backupFormatConfigSchema = z.object({
  defaultFormat: z.enum(BACKUP_FORMATS).default(BACKUP_FORMAT_DEFAULT),
});
export type BackupFormatConfig = z.infer<typeof backupFormatConfigSchema>;

// Offline Cache Configuration Schema (SUPER_ADMIN-only).
//
// `cacheStalenessHours` — TTL applied to client-side snapshot caches
// (filter state, templates, cleaning reasons, equipment groups, etc.). After
// this many hours since the entry was written, the client treats the entry as
// stale and forces a refetch on next read. Mobile previously hardcoded 24h;
// desktop had no TTL. The configured value now applies to both.
//
// `cacheHardCutoffHours` — defense-in-depth read-only-lockout threshold. If
// the client has had NO successful server contact for this many hours, the
// UI enters a read-only mode (banner + blocker; mutations refused). Designed
// for the 21 CFR Part 11 posture where an operator on a tablet must not
// continue producing records against a server they can no longer verify
// against.
export const offlineCacheConfigSchema = z.object({
  cacheStalenessHours: z.number().min(0.01).max(168).default(24),
  cacheHardCutoffHours: z.number().min(0.01).max(168).default(24),
});

export type BrandingConfig = z.infer<typeof brandingConfigSchema>;
export type PasswordPolicyConfig = z.infer<typeof passwordPolicySchema>;
export type SessionConfig = z.infer<typeof sessionConfigSchema>;
export type DatetimeConfig = z.infer<typeof datetimeConfigSchema>;
export type UserIdConfig = z.infer<typeof userIdConfigSchema>;
export type AuditTemplatesConfig = z.infer<typeof auditTemplatesSchema>;
export type PaginationConfig = z.infer<typeof paginationConfigSchema>;
export type OfflineCacheConfig = z.infer<typeof offlineCacheConfigSchema>;
