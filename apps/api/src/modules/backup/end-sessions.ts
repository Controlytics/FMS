import { prisma } from '../../lib/prisma.js';

/**
 * A12 (2026-12-03): a restore ends EVERY session, the restorer's included.
 *
 * The backup carries the `sessions` table, so a restore brought back the
 * sessions that were open when the backup was taken - including ones that were
 * signed out or timed out since - and a token of that time worked again. The
 * restored users, roles and permissions also differ from what the live sessions
 * were opened under. Everyone signs in again.
 *
 * `termination_reason` 'restore' records why. The caller clears the auth cache
 * (plugins/auth.ts clearAuthCaches), or a cached session would be honoured for
 * up to 30 s more. scripts/restore-database.ps1 does the same in its postlude.
 */
export const END_ALL_SESSIONS_SQL =
  `UPDATE "sessions" SET "is_active" = false, "termination_reason" = 'restore' WHERE "is_active"`;

type SqlRunner = { $executeRawUnsafe(query: string): Promise<number> };

/** Ends every active session; returns how many were active. */
export async function endAllSessionsAfterRestore(db: SqlRunner = prisma): Promise<number> {
  return db.$executeRawUnsafe(END_ALL_SESSIONS_SQL);
}
