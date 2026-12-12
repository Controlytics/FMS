import { z } from 'zod';
import { PASSWORD_LENGTH_FLOOR } from './config.js';

/**
 * Department is MANDATORY (operator 2026-12-01), on creation and on every edit:
 * trimmed, non-blank, at most 50 characters (users.department VarChar(50)). On
 * an edit the field may be omitted (a role-only change), but it may never be
 * blanked; the API also refuses an edit of a user with no department on record
 * unless the edit supplies one (user.service assertCanUpdate). LDAP just-in-time
 * provisioning is exempt: it writes the directory's value, which may be empty.
 */
export const DEPARTMENT_MAX = 50;
export const departmentSchema = z.string({ required_error: 'Department is required' })
  .trim()
  .min(1, 'Department is required')
  .max(DEPARTMENT_MAX, `Maximum ${DEPARTMENT_MAX} characters`);
/** The same rule as `departmentSchema`, for a UI that checks a raw input value. */
export function isDepartmentValid(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length >= 1 && value.trim().length <= DEPARTMENT_MAX;
}

/** The longest User ID (username). The API refuses a longer one before any configured pattern runs on it (INJ-07). */
export const USERNAME_MAX_LENGTH = 50;

export const createUserSchema = z.object({
  username: z.string().min(6, 'Minimum 6 characters').max(USERNAME_MAX_LENGTH, `Maximum ${USERNAME_MAX_LENGTH} characters`),
  fullName: z.string().min(1, 'Full name is required').max(100),
  // Email is optional (not mandatory at creation). Must be a valid email when
  // provided; '' / omitted are both accepted.
  email: z.union([z.literal(''), z.string().email('Invalid email address').max(100)]).optional(),
  department: departmentSchema,
  role: z.string().min(1, 'Role is required'),
  password: z.string().min(PASSWORD_LENGTH_FLOOR, `Minimum ${PASSWORD_LENGTH_FLOOR} characters`), // the policy's minLength is checked by the server
  confirmPassword: z.string(),
  status: z.enum(["ENABLED", "DISABLED"]).default("ENABLED"),
}).refine((d) => d.password === d.confirmPassword, {
  message: 'Passwords must match',
  path: ['confirmPassword'],
});

export const updateUserSchema = z.object({
  fullName: z.string().min(1).max(100).optional(),
  // Email is optional on update (mirrors create). Must be a valid email when a
  // non-empty value is given; '' and null (an emailless user's edit form) are
  // both accepted so a role-only change isn't blocked by the email field.
  email: z.union([z.literal(''), z.string().email('Invalid email address').max(100)]).nullish(),
  // May be omitted (e.g. a role-only change) but never blanked (2026-12-01).
  department: departmentSchema.optional(),
  role: z.string().min(1).optional(),
  status: z.enum(["ENABLED", "DISABLED"]).optional(),
});

export const resetPasswordSchema = z.object({
  newPassword: z.string().min(PASSWORD_LENGTH_FLOOR, `Minimum ${PASSWORD_LENGTH_FLOOR} characters`),
});

export const userQuerySchema = z.object({
  role: z.string().optional(),
  status: z.enum(['ENABLED', 'DISABLED', 'LOCKED', 'EXPIRED']).optional(),
  search: z.string().optional(),
  page: z.coerce.number().min(1).default(1),
  // The `.default(20)` is what stops a MISSING limit pulling thousands of rows;
  // the `.max()` is the separate hard ceiling on an explicit request.
  //
  // Raised 100 → 1000 (2026-08-08). Recipient pickers legitimately need every
  // user in one page — the notification-rules rule/group editors and
  // SendForReviewButton all ask for `?limit=500`, and this install has 154
  // users. At the old ceiling those callers 500'd (zod threw past the error
  // handler); capping them at 100 instead would have been worse — 54 users
  // would silently vanish from a recipient picker with nothing on screen to
  // say so. The response carries only id/username/fullName/role/status-class
  // fields, so a 1000-row page is cheap.
  limit: z.coerce.number().min(1).default(20), // no record cap (operator decision 2026-09-04)
});

export const bulkDeleteUsersSchema = z.object({
  userIds: z.array(z.string().uuid()).min(1, 'At least one user ID is required').max(50, 'Maximum 50 users at once'),
});

export type CreateUserInput = z.infer<typeof createUserSchema>;
export type UpdateUserInput = z.infer<typeof updateUserSchema>;
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;
export type UserQueryInput = z.infer<typeof userQuerySchema>;
export type BulkDeleteUsersInput = z.infer<typeof bulkDeleteUsersSchema>;
