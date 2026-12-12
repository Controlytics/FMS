/**
 * Wrong passwords typed INSIDE a signed-in session (AUTH-04, security audit
 * 2026-12-10).
 *
 * A signed-in user types their password again in four places: every re-auth gate
 * (lib/reauth-check.ts), POST /api/auth/verify, POST /api/auth/change-password
 * and POST /api/auth/offline-grant. A wrong one counts toward the account lock -
 * except for a Super Admin, who is never locked (S6), and the re-auth gates and
 * offline-grant have no rate limit. So whoever held a Super Admin's session (an
 * unattended browser, a stolen token) could guess that password without end.
 *
 * Now a session that has had `limit` wrong passwords in a row is ENDED: the
 * session row is closed, the record SESSION_ENDED_PASSWORD_FAILURES is written,
 * and the request answers 401 SESSION_ENDED_PASSWORD_FAILURES, which the web app
 * and the tablet treat like any ended session (back to the sign-in page). To go
 * on, the holder must sign in again - with the password. This is not a lockout:
 * the account stays usable, a Super Admin included.
 *
 *   - `limit` is the Password Policy's "Max failed attempts" (3-10, default 5): one
 *     number for the operator. A local non-Super-Admin account usually reaches its
 *     account lock at the same count first; then the lock's answer stands.
 *   - Only what counts toward the lock counts here (`countsTowardLock`: a wrong
 *     STORED password). A directory refusal cannot be told from an outage
 *     (operator decision A, 2026-12-02), and the directory's own lockout protects
 *     that password.
 *   - A correct password clears the count.
 *   - Kept in memory, per session id: the API is one process, and a holder of the
 *     session cannot restart it (Restart is an always-on signature). A restart
 *     starts every count again.
 *   - Parallel guesses: the count is raised synchronously right after each
 *     compare, so exactly one request reaches `limit` (it ends the session) and
 *     every later one - a correct password included - answers "session ended".
 *     Each request also checks first and skips the compare when the session is
 *     already at its limit. A burst learns at most `limit` answers.
 */
import { prisma } from './prisma.js';
import { auditLog } from './audit.js';
import { getLogger } from './logger.js';
import { invalidateSessionAuthCache } from '../plugins/auth.js';
import { checkUserPassword, countsTowardLock, type PasswordCheck, type PasswordRefusal } from '../modules/auth/password-check.js';

const log = getLogger('session-password-guard', 'security');

export const SESSION_ENDED_PASSWORD_FAILURES = 'SESSION_ENDED_PASSWORD_FAILURES';
export const SESSION_ENDED_MESSAGE = 'Too many wrong passwords. You have been signed out. Sign in again to continue.';
/** `user_sessions.termination_reason` is VarChar(50). */
export const SESSION_TERMINATION_REASON = 'password_failures';

const DEFAULT_LIMIT = 5; // the policy's default, as applyFailedPasswordAttempt
const ENTRY_TTL_MS = 25 * 60 * 60 * 1000; // a session lives at most 24 h

const failures = new Map<string, { count: number; touched: number }>();

/** The Password Policy's "Max failed attempts". */
export async function sessionPasswordLimit(): Promise<number> {
  const row = await prisma.systemConfig.findUnique({ where: { configKey: 'password-policy' } });
  const n = Number((row?.configValue as Record<string, unknown> | null)?.maxFailedAttempts);
  return Number.isInteger(n) && n >= 1 ? n : DEFAULT_LIMIT;
}

function countOf(sessionId: string): number {
  return failures.get(sessionId)?.count ?? 0;
}

function prune(now: number): void {
  if (failures.size < 1000) return;
  for (const [id, e] of failures) if (now - e.touched > ENTRY_TTL_MS) failures.delete(id);
}

export type SessionPasswordCheck =
  /** The session had already reached its limit: no compare was made, nothing is recorded. */
  | { kind: 'ended' }
  /** The password is right, but the session reached its limit meanwhile (a parallel request): refuse it. */
  | { kind: 'accepted-but-ended' }
  | { kind: 'accepted'; check: Extract<PasswordCheck, { ok: true }> }
  /**
   * The password was refused. `endsSessionNow`: this refusal was the one that reached
   * the limit - the caller ends the session (`endSessionAfterPasswordFailures`) after
   * recording the refusal. `sessionEnded`: answer "session ended" (now or earlier).
   */
  | { kind: 'refused'; check: PasswordRefusal; sessionEnded: boolean; endsSessionNow: boolean; failures: number };

/**
 * `checkUserPassword` for a signed-in session, with the count of wrong passwords.
 * Every in-session password check goes through here; login (no session) does not.
 */
export async function checkSessionPassword(
  user: Parameters<typeof checkUserPassword>[0],
  password: string,
  sessionId: string,
): Promise<SessionPasswordCheck> {
  const limit = await sessionPasswordLimit();
  if (countOf(sessionId) >= limit) return { kind: 'ended' };

  const check = await checkUserPassword(user, password);

  // No await from here to the decision: the count and its verdict are one step.
  if (check.ok) {
    if (countOf(sessionId) >= limit) return { kind: 'accepted-but-ended' };
    failures.delete(sessionId);
    return { kind: 'accepted', check };
  }
  if (!countsTowardLock(check)) {
    const ended = countOf(sessionId) >= limit;
    return { kind: 'refused', check, sessionEnded: ended, endsSessionNow: false, failures: countOf(sessionId) };
  }
  const now = Date.now();
  const count = countOf(sessionId) + 1;
  failures.set(sessionId, { count, touched: now });
  prune(now);
  return { kind: 'refused', check, sessionEnded: count >= limit, endsSessionNow: count === limit, failures: count };
}

/**
 * Close the session and write its record, together (audit row last, DB-08). Only
 * a session still open is closed, so a second caller writes nothing. The auth
 * cache is evicted after the commit.
 */
export async function endSessionAfterPasswordFailures(ctx: {
  sessionId: string;
  user: { id: string; username: string; role: string };
  failures: number;
  /** What the password was typed for (a re-auth action, VERIFICATION_TOKEN, CHANGE_PASSWORD, GRANT_OFFLINE_REPLAY). */
  attemptedFor: string;
  ipAddress?: string;
  userAgent?: string;
}): Promise<boolean> {
  const ended = await prisma.$transaction(async (tx) => {
    const closed = await tx.session.updateMany({
      where: { id: ctx.sessionId, isActive: true },
      data: { isActive: false, terminationReason: SESSION_TERMINATION_REASON },
    });
    if (closed.count === 0) return false;
    await auditLog({
      userId: ctx.user.username, userRole: ctx.user.role, action: 'SESSION_ENDED_PASSWORD_FAILURES',
      targetType: 'session', targetId: ctx.sessionId,
      afterValue: { username: ctx.user.username, wrongPasswords: ctx.failures, attemptedFor: ctx.attemptedFor },
      signatureMeaning: `Session of "${ctx.user.username}" ended by the system after ${ctx.failures} wrong passwords in a row`,
      ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
    }, tx);
    return true;
  });
  invalidateSessionAuthCache(ctx.sessionId);
  if (ended) {
    log.warn({ username: ctx.user.username, role: ctx.user.role, wrongPasswords: ctx.failures, attemptedFor: ctx.attemptedFor, ip: ctx.ipAddress },
      'Session ended after repeated wrong passwords');
  }
  return ended;
}

/** Tests only. */
export function resetSessionPasswordFailuresForTests(): void {
  failures.clear();
}
