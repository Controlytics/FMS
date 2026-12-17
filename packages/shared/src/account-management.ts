/**
 * WHO may manage WHICH account: the one rule (WAPT-07, operator 2026-12-16: "only super admin can manage an admin",
 * apps/api/DECISIONS.md #86).
 *
 * "Manage" = edit, enable / disable, lock / unlock, reset the password, decide its password-reset request, approve an
 * admin request about it, set its per-user overrides. A Super Admin manages every account. Anyone else manages only an
 * account whose role ranks strictly BELOW their own role (`hierarchyLevel`): never a peer of the same rank, never a
 * higher one. Until 2026-12-16 only a HIGHER rank was refused, so one ADMIN could reset another ADMIN's password, learn
 * the temporary password and sign records as them. Role management already refused a peer (role.service.ts).
 *
 * The API (users/user.service.ts `assertCanManageTarget`) refuses with it; the web hides the buttons with the same
 * function. A level that is not known (a role not found) is NOT manageable: the API fails closed.
 */
export function canManageAccount(
  callerRole: string | null | undefined,
  callerLevel: number | null | undefined,
  targetLevel: number | null | undefined,
): boolean {
  if (callerRole === 'SUPER_ADMIN') return true;
  if (typeof callerLevel !== 'number' || typeof targetLevel !== 'number') return false;
  return targetLevel < callerLevel;
}

/** The refusal every account-management route gives for an account the caller may not manage (403). */
export const ACCOUNT_OUT_OF_REACH_MESSAGE =
  'Only a higher role can manage this account: an Admin account is managed by the Super Admin';
