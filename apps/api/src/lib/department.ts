import { DEPARTMENT_MAX } from '@digilog/shared';
import { AppError } from './errors.js';

/**
 * Department is MANDATORY for user accounts (operator 2026-12-01), on creation
 * and on every edit — the admin's Edit User (PUT /api/users/:id) and the user's
 * own My Profile (PUT /api/auth/profile) alike. Same rule as the shared
 * `departmentSchema`: trimmed, 1–DEPARTMENT_MAX characters, stored trimmed.
 *
 * LDAP just-in-time provisioning (ldap.service provisionUser) is deliberately
 * exempt: the directory may not supply a department, and blocking a sign-in is
 * worse. Such an account gets one on its first edit (assertDepartmentForEdit).
 */
export function checkDepartment(value: unknown): string {
  const department = typeof value === 'string' ? value.trim() : '';
  if (!department) throw new AppError(400, 'DEPARTMENT_REQUIRED', 'Department is required.');
  if (department.length > DEPARTMENT_MAX) {
    throw new AppError(400, 'DEPARTMENT_TOO_LONG', `Department must be ${DEPARTMENT_MAX} characters or fewer.`);
  }
  return department;
}

/**
 * An edit may omit the department but never blank it; an edit that omits it is
 * refused while the account has none on record (so an old account gets one on
 * its next edit). Returns the trimmed department to store, or undefined when the
 * edit leaves it as it is. `missingMessage` is the refusal text for the
 * omitted-with-none-on-record case.
 */
export function assertDepartmentForEdit(sent: unknown, onRecord: string | null | undefined, missingMessage: string): string | undefined {
  if (sent !== undefined) return checkDepartment(sent);
  if (!(typeof onRecord === 'string' && onRecord.trim())) {
    throw new AppError(400, 'DEPARTMENT_REQUIRED', missingMessage);
  }
  return undefined;
}
