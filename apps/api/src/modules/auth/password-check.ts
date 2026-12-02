import { verifyPassword } from '../../lib/password.js';
import { getLogger } from '../../lib/logger.js';
import { AppError } from '../../lib/errors.js';
import { ldapService, type LdapAuthResult, type LdapConfig } from '../ldap/ldap.service.js';

/** Log type 7, the channel login has always written this failure to. */
const checkLog = getLogger('auth', 'security');

/**
 * Directory (LDAP) accounts and "is this the user's password?" — ONE place for
 * both rules (2026-12-02, operator decisions A + B).
 *
 * ## isDirectoryManaged — whose password is it?
 * `authSource: 'ldap'`, not SUPER_ADMIN, LDAP switched on. Such an account's
 * password belongs to the company directory: the app checks it there and never
 * stores, resets, expires or forces a change of it. Everything that would asks
 * this one rule — the password decision below, change-password, the
 * administrator's reset / unlock (users/ and admin requests), the auth plugin's
 * expiry and forced-change gates, the expiry reminders, /api/auth/me. With LDAP
 * switched off the account is treated as a local one again (login falls back to
 * the stored hash the same way).
 *
 * ## checkUserPassword — the password decision
 * Login, every re-authentication (lib/reauth-check.ts: enforceReauth /
 * enforceReauthAlways), POST /api/auth/verify, POST /api/auth/offline-grant and
 * change-password's current-password check all ask it. Until 2026-12-02 only
 * LOGIN knew about directory accounts: the signature paths compared the typed
 * password with the stored hash — for an LDAP account the `LDAP_EXTERNAL_AUTH`
 * sentinel — so an LDAP user could never sign anything, and every try counted
 * toward a lock that no longer lifts by itself. The rule is login's, unchanged
 * (audit C1): a directory-managed account → a directory bind decides; otherwise
 * the stored bcrypt hash — and the sentinel is never a free pass.
 *
 * It only DECIDES; what a refusal costs (count, audit row, reply) stays with
 * each caller, through `countsTowardLock`.
 */

/** passwordHash of an account that has no local password (directory-only). */
export const LDAP_SENTINEL_HASH = 'LDAP_EXTERNAL_AUTH';

/** A real bcrypt hash of nothing in particular — compared against to keep timing constant. */
export const DUMMY_HASH = '$2b$12$7fXFzVUc/0SLHtxesM41PODN09mcQBJ0QB/uy7BQHDWzsklxK9yh6';

/** The refusal for anything that would set or change a directory account's password here. */
export const DIRECTORY_MANAGED_CODE = 'PASSWORD_MANAGED_BY_DIRECTORY';
export const DIRECTORY_MANAGED_MESSAGE = 'This password is managed by the company directory. Change or reset it there.';

type DirectoryRuleUser = { role: string; authSource?: string | null };

export type PasswordCheckUser = DirectoryRuleUser & {
  username: string;
  passwordHash: string;
};

/** THE rule: is this account's password decided by the company directory? */
export function isDirectoryManaged(user: DirectoryRuleUser, ldapConfig: Pick<LdapConfig, 'enabled'>): boolean {
  return user.authSource === 'ldap' && user.role !== 'SUPER_ADMIN' && ldapConfig.enabled === true;
}

/** Could this account be directory-managed at all? (No config read for the common local case.) */
function mayBeDirectoryManaged(user: DirectoryRuleUser): boolean {
  return user.authSource === 'ldap' && user.role !== 'SUPER_ADMIN';
}

/** The rule against the LIVE LDAP config. Local accounts and SUPER_ADMIN never read it. */
export async function isDirectoryManagedNow(user: DirectoryRuleUser): Promise<boolean> {
  if (!mayBeDirectoryManaged(user)) return false;
  return isDirectoryManaged(user, await ldapService.getConfig());
}

/** Refuse a write of a directory account's password (409 PASSWORD_MANAGED_BY_DIRECTORY). */
export async function assertNotDirectoryManaged(user: DirectoryRuleUser): Promise<void> {
  if (await isDirectoryManagedNow(user)) throw new AppError(409, DIRECTORY_MANAGED_CODE, DIRECTORY_MANAGED_MESSAGE);
}

export type PasswordCheck =
  /** The directory accepted the bind. Login syncs attributes from `ldapResult`. */
  | { ok: true; via: 'directory'; ldapResult: LdapAuthResult; ldapConfig: LdapConfig }
  /** The stored hash matched. */
  | { ok: true; via: 'local' }
  /** The stored hash did not match. */
  | { ok: false; reason: 'WRONG_PASSWORD' }
  /**
   * The directory said no. ldapService.authenticateUser answers null for a wrong
   * password, an unknown user, a refused server address AND a stalled or
   * unreachable directory alike — it is not read as "wrong password".
   */
  | { ok: false; reason: 'DIRECTORY_REFUSED' }
  /** Asking the directory threw. */
  | { ok: false; reason: 'DIRECTORY_ERROR'; err: unknown }
  /** Only the sentinel is stored and no directory bind is possible (LDAP off, or a SUPER_ADMIN). */
  | { ok: false; reason: 'NO_LOCAL_PASSWORD' };

export async function checkUserPassword(user: PasswordCheckUser, password: string): Promise<PasswordCheck> {
  if (mayBeDirectoryManaged(user)) {
    try {
      const ldapConfig = await ldapService.getConfig();
      if (isDirectoryManaged(user, ldapConfig)) {
        const ldapResult = await ldapService.authenticateUser(user.username, password);
        return ldapResult
          ? { ok: true, via: 'directory', ldapResult, ldapConfig }
          : { ok: false, reason: 'DIRECTORY_REFUSED' };
      }
    } catch (err) {
      // Logged here, once, for every caller; no caller sends it to the client.
      checkLog.error({ err, username: user.username }, 'LDAP authentication failed');
      return { ok: false, reason: 'DIRECTORY_ERROR', err };
    }
  }
  if (user.passwordHash === LDAP_SENTINEL_HASH) {
    await verifyPassword(password, DUMMY_HASH); // keep the timing shape constant
    return { ok: false, reason: 'NO_LOCAL_PASSWORD' };
  }
  return (await verifyPassword(password, user.passwordHash))
    ? { ok: true, via: 'local' }
    : { ok: false, reason: 'WRONG_PASSWORD' };
}

export type PasswordRefusal = Extract<PasswordCheck, { ok: false }>;

/**
 * Does this refusal count toward the account lock? ONE answer for every
 * signature path (re-auth, /verify, offline-grant, change-password).
 *
 * Only a wrong STORED password counts (operator decision A, 2026-12-02 — final).
 * The app never counts a directory failure, on login (as always) or on a
 * signature: the directory's own lockout policy protects that password, a
 * refusal cannot be told from an outage, and a lock here never lifts by itself —
 * counting would lock every LDAP user who tried to sign during an outage. A
 * sentinel-only account (no password can ever match) does not count either.
 * The caller's ANSWER stays the same "incorrect password" whatever the reason
 * (no oracle, SEC-08); the reason goes only to the audit row and the log.
 */
export function countsTowardLock(refusal: PasswordRefusal): boolean {
  return refusal.reason === 'WRONG_PASSWORD';
}
