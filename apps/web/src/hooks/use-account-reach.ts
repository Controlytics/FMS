import { useMemo } from 'react';
import { canManageAccount } from '@digilog/shared';
import { useAuth } from './use-auth';
import { useRoleColors } from './use-role-colors';

/**
 * Which accounts the signed-in user may MANAGE (edit, enable / disable, lock / unlock, reset the password, decide its
 * requests): WAPT-07, operator 2026-12-16, "only super admin can manage an admin" (DECISIONS #86). The Super Admin
 * manages every account; anyone else only an account ranked strictly BELOW their own (`canManageAccount`, the rule the
 * API applies), so an Admin manages neither another Admin nor their own account here (My Profile is separate).
 *
 * Returns `reaches(targetRole)`. When either rank is not known yet (roles still loading, an inactive role) it answers
 * true and the page keeps its buttons: the server decides, and its refusal is shown.
 */
export function useAccountReach(): (targetRole: string | null | undefined) => boolean {
  const { user } = useAuth();
  const { rolesData } = useRoleColors();
  return useMemo(() => {
    const role = user?.role;
    if (!role || role === 'SUPER_ADMIN') return () => true;
    const levels = new Map((rolesData ?? []).map((r) => [r.name, r.hierarchyLevel]));
    const mine = levels.get(role);
    return (targetRole) => {
      const theirs = targetRole ? levels.get(targetRole) : undefined;
      if (typeof mine !== 'number' || typeof theirs !== 'number') return true;
      return canManageAccount(role, mine, theirs);
    };
  }, [user?.role, rolesData]);
}

/** The note shown where the actions of an account out of reach would be. */
export const OUT_OF_REACH_NOTE = 'Managed by a higher role';
