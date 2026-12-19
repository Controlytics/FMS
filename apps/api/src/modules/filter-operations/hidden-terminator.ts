/**
 * Who a "cycle terminated" step names, per viewer (WAPT-37 follow-up, DECISIONS #99, operator 2026-12-19:
 * "hide the Super Admin's name on cycle terminated").
 *
 * For a viewer who is not the Super Admin, a CYCLE_TERMINATED step performed by a Super Admin account carries no
 * performer: no user id (the web prints its first 8 characters when the name is missing), no names, no IP address.
 * The step itself, its time and its remarks (the reason) stay: they are the cleaning record. A missing viewer role
 * hides it (fails closed). "Super Admin account" = the performer's CURRENT users.role: filter_events stores no role
 * (the audit-trail rules, #97 / #98, use the role stored with the row). A performer whose account no longer exists is
 * shown as before.
 *
 * Not covered on purpose (the operator asked about "cycle terminated" only): a Super Admin's CYCLE_COMPLETED (a
 * manual force-complete) and a Super Admin's stage steps.
 *
 * ONE rule for the three reads that send a step's performer: getCycles (the cycle list, the Cleaning Record, the
 * Lifecycle Report, the tablet), getCycleById and getEvents (Filter Traceability, the AHU dashboard).
 */

export const HIDDEN_TERMINATOR_EVENT = 'CYCLE_TERMINATED';

/** True when this viewer must not see who performed this step. */
export function hidesStepPerformer(
  viewerRole: string | undefined | null,
  eventType: string | undefined | null,
  performerRole: string | undefined | null,
): boolean {
  return viewerRole !== 'SUPER_ADMIN' && eventType === HIDDEN_TERMINATOR_EVENT && performerRole === 'SUPER_ADMIN';
}

/** The step as such a viewer receives it: every field that names or places the person is empty. */
export function withoutPerformer<T extends Record<string, any>>(e: T): T & { performerHidden: true } {
  return { ...e, performedBy: null, performedByName: null, performedByUsername: null, ipAddress: null, performerHidden: true };
}
