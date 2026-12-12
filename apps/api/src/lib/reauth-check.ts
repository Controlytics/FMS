import type { FastifyRequest, FastifyReply } from 'fastify';
import { prisma } from './prisma.js';
import { applyFailedPasswordAttempt } from '../modules/auth/auth.service.js';
import { countsTowardLock } from '../modules/auth/password-check.js';
import { checkSessionPassword, endSessionAfterPasswordFailures, SESSION_ENDED_PASSWORD_FAILURES, SESSION_ENDED_MESSAGE } from './session-password-guard.js';
import type { ActionReauthConfig } from '@digilog/shared';
import { getLogger } from './logger.js';
import { auditLog } from './audit.js';
import { getRequestStore } from './request-store.js';

const reauthLog = getLogger('reauth', 'security');

/**
 * Reauth password verification shared by enforceReauth / enforceReauthAlways.
 * Runs the SAME account-lockout policy as login (2026-07-09 security review) so
 * a valid-session attacker can't grind the password via reauth without locking.
 * Returns null on success (streak reset if any), or a REAUTH_FAILED reply payload
 * on failure (with a LOCKED code once the threshold trips).
 *
 * ## It audits (2026-09-03)
 *
 * A re-authentication IS the 21 CFR §11 electronic signature, and until this
 * change it wrote **nothing** to the audit trail — success or failure. A failed
 * signature attempt left no record at all; only the fifth one surfaced, as
 * ACCOUNT_LOCKED. `applyFailedPasswordAttempt`'s own docstring has always said
 * "the caller owns its own action-specific audit (LOGIN_FAILED / reauth)" —
 * login implemented its half, reauth never did.
 *
 * 🔴 **Only an actual password comparison is audited.** The "no password
 * supplied" 401 (REAUTH_REQUIRED) below is NOT a failed signature — it is the
 * first leg of the handshake. `useReauth.execute` deliberately fires a
 * passwordless request first and pops the dialog on that 401, so auditing it
 * would write a REAUTH_FAILED for every single re-auth taken on that path.
 *
 * `action` names WHAT was signed; a bare "Re-authentication successful" tells an
 * inspector nothing.
 *
 * ## Whose password (2026-12-02)
 *
 * The decision is `checkUserPassword` — the one login uses — so a directory
 * (LDAP) account signs with its directory password. This compared the typed
 * password with the stored hash, which for an LDAP account is the sentinel: an
 * LDAP user could never sign anything, and each try counted toward a lock that
 * no longer lifts by itself. Only a wrong STORED password counts
 * (`countsTowardLock`, operator decision 2026-12-02); every refusal is still
 * audited, and every refusal answers the same "incorrect password".
 */
async function verifyReauthPassword(
  req: FastifyRequest,
  password: string,
  action: string,
): Promise<{ error: string; message: string } | null> {
  const user = await prisma.user.findUnique({ where: { id: req.user.sub } });
  if (!user) return { error: 'REAUTH_FAILED', message: 'User not found.' };
  const userAgent = req.headers['user-agent'];
  // AUTH-04 (security audit 2026-12-10): the session ends after the policy's number of
  // wrong passwords in a row, a Super Admin's too (lib/session-password-guard.ts).
  const guard = await checkSessionPassword(user, password, req.user.sessionId);
  if (guard.kind === 'ended' || guard.kind === 'accepted-but-ended') {
    return { error: SESSION_ENDED_PASSWORD_FAILURES, message: SESSION_ENDED_MESSAGE };
  }
  if (guard.kind === 'refused') {
    const check = guard.check;
    const { locked } = countsTowardLock(check)
      ? await applyFailedPasswordAttempt(user, req.ip, userAgent)
      : { locked: false };
    // Written whether or not the attempt locked the account: the lock row says
    // the threshold tripped, not which signature was being attempted. A refusal
    // that is not a wrong local password names its kind (e.g. DIRECTORY_REFUSED).
    await auditLog({
      userId: user.username, userRole: user.role, action: 'REAUTH_FAILED',
      targetType: 'user', targetId: user.id,
      afterValue: {
        username: user.username, reauthAction: action, accountLocked: locked,
        ...(check.reason === 'WRONG_PASSWORD' ? {} : { refusal: check.reason }),
      },
      signatureMeaning: `Electronic signature attempt FAILED for ${action}`,
      ipAddress: req.ip, userAgent, sessionId: req.user.sessionId,
    });
    reauthLog.warn(
      {
        username: user.username, role: user.role, reauthAction: action, locked, ip: req.ip, refusal: check.reason,
        ...(check.reason === 'DIRECTORY_ERROR' ? { err: check.err } : {}),
      },
      'Re-authentication FAILED',
    );
    if (guard.endsSessionNow) {
      await endSessionAfterPasswordFailures({
        sessionId: req.user.sessionId, user, failures: guard.failures, attemptedFor: action, ipAddress: req.ip, userAgent,
      });
    }
    if (locked) return { error: 'ACCOUNT_LOCKED', message: 'Account locked due to multiple failed attempts. Contact administrator.' };
    if (guard.sessionEnded) return { error: SESSION_ENDED_PASSWORD_FAILURES, message: SESSION_ENDED_MESSAGE };
    // One answer whatever the reason (no oracle, SEC-08); the reason is on the audit row.
    return { error: 'REAUTH_FAILED', message: 'Incorrect password. Please try again.' };
  }
  // Clear the consecutive-failure streak on a successful password proof
  // (guarded so the common already-zero case pays no write). failedLoginAttempts
  // is not an auth-cache field, so no cache invalidation is needed.
  if (user.failedLoginAttempts > 0) {
    await prisma.user.update({ where: { id: user.id }, data: { failedLoginAttempts: 0 } });
  }
  const signatureAuditId = await auditLog({
    userId: user.username, userRole: user.role, action: 'REAUTH_SUCCESS',
    targetType: 'user', targetId: user.id,
    afterValue: { username: user.username, reauthAction: action },
    signatureMeaning: `Electronic signature applied for ${action}`,
    ipAddress: req.ip, userAgent, sessionId: req.user.sessionId,
  });
  // 2026-09-25 (audit compliance F2): publish the signature row's id to the
  // request's ambient store, so every audit row the gated handler now writes
  // carries `signature_audit_id` = this row — the signed record points at its
  // signature instead of merely sitting next to it in the chain.
  const store = getRequestStore();
  if (store) store.reauthAuditId = signatureAuditId;
  (req as any)._reauthAuditId = signatureAuditId;
  return null;
}

// In-memory cache with TTL to avoid DB hit on every mutation
let configCache: { data: ActionReauthConfig; fetchedAt: number } | null = null;
const CACHE_TTL_MS = 10_000; // 10 seconds
// Warn at most once per process when the legacy (reauth-OFF) config shape is seen.
let legacyShapeWarned = false;
// Health signal: true when the on-disk config was the legacy nested shape, which
// silently disables ALL reauth (see normalizeActionReauthConfig). Surfaced via
// getReauthHealth() on the SUPER_ADMIN deployment-check so a bad restore/migration
// that voids §11 e-signature enforcement is VISIBLE, not just a one-time console.warn.
let lastConfigWasLegacy = false;

export async function getActionReauthConfig(): Promise<ActionReauthConfig> {
  const now = Date.now();
  if (configCache && (now - configCache.fetchedAt) < CACHE_TTL_MS) {
    return configCache.data;
  }
  const row = await prisma.systemConfig.findUnique({ where: { configKey: 'action-reauth' } });
  const raw = (row?.configValue as unknown) ?? {};
  const config = normalizeActionReauthConfig(raw);
  configCache = { data: config, fetchedAt: now };
  return config;
}

/**
 * Operational health of the reauth (electronic-signature) policy. Lets the
 * deployment-check surface the "reauth silently disabled" state to operators.
 * `effectivelyDisabled` is true when NO action has any roles configured — either
 * because the on-disk config is the legacy nested shape (`legacyShape`) or the
 * policy is genuinely empty. On a 21 CFR Part 11 system that is a compliance red flag.
 */
/**
 * The stored policy as the Action Re-auth page should see it: only actions the
 * code still knows (2026-10-21). Ten removed actions (reports / templates)
 * linger in older databases; the page echoed them back on every save, so they
 * could never be refused. They are now hidden on read and refused on write, and
 * drop out of storage at the next save.
 */
export async function getEditableActionReauthConfig(known: ReadonlySet<string>): Promise<ActionReauthConfig> {
  const config = await getActionReauthConfig();
  return Object.fromEntries(Object.entries(config).filter(([action]) => known.has(action)));
}

export async function getReauthHealth(): Promise<{
  actionsConfigured: number;
  legacyShape: boolean;
  effectivelyDisabled: boolean;
}> {
  const config = await getActionReauthConfig();
  const actionsConfigured = Object.values(config).filter((roles) => Array.isArray(roles) && roles.length > 0).length;
  return {
    actionsConfigured,
    legacyShape: lastConfigWasLegacy,
    effectivelyDisabled: actionsConfigured === 0,
  };
}

/**
 * Defensive shape normalization. Historical seeds stored this config as
 *   { actions: [{ action: 'DELETE_USER', roles: ['ADMIN'] }, ...] }
 * but every reader (frontend page, isReauthRequired, getMyActions, the Zod
 * schema in @digilog/shared) expects the flat record shape
 *   { DELETE_USER: ['ADMIN'], ... }
 *
 * Two consequences of the legacy shape:
 *   (a) Reauth was silently OFF for every action — `config[action]` was
 *       always undefined under the nested data, so no caller could resolve
 *       a roles list. Production effectively ran with no reauth policy.
 *   (b) PUT /api/config/action-reauth was un-saveable: GET returned the
 *       nested data verbatim, the frontend (and this test) spread it into
 *       the body of the next save, and the Zod schema rejected
 *       `actions: [{...}, ...]` with "Expected string, received object".
 *
 * Fix: when we detect the legacy shape, return `{}` (the de-facto state).
 * That preserves the historical reauth-OFF behavior, lets the PUT endpoint
 * work for the first time, and signals to operators that the on-disk
 * policy needs to be re-saved via the action-reauth page to take effect.
 * Already-flat data is returned as-is (with non-string-array values dropped
 * defensively).
 */
function normalizeActionReauthConfig(raw: unknown): ActionReauthConfig {
  lastConfigWasLegacy = false;
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  // Detect the legacy nested shape: a single `actions` key whose value is an
  // array of { action, roles } objects.
  const legacyActions = obj.actions;
  const looksLegacy = Array.isArray(legacyActions)
    && legacyActions.length > 0
    && typeof legacyActions[0] === 'object'
    && legacyActions[0] !== null
    && 'action' in (legacyActions[0] as object)
    && 'roles' in (legacyActions[0] as object);
  if (looksLegacy) {
    lastConfigWasLegacy = true;
    // BR-086 (operator decision 2026-10-21): CONVERT, don't disable. The legacy
    // entries name the action and the roles that must sign it - that IS the
    // policy, just in the old shape. Treating it as {} (the previous behaviour)
    // silently switched off every §11 re-authentication gate after, e.g., a
    // restore of an old backup. Fail closed: enforce what the data says, and
    // still log it (once) so the operator re-saves it in the current shape.
    const converted: ActionReauthConfig = {};
    for (const entry of legacyActions as Array<Record<string, unknown>>) {
      const action = entry?.action;
      const roles = entry?.roles;
      if (typeof action === 'string' && Array.isArray(roles) && roles.every((r) => typeof r === 'string')) {
        converted[action] = [...new Set([...(converted[action] ?? []), ...(roles as string[])])];
      }
    }
    if (!legacyShapeWarned) {
      legacyShapeWarned = true;
      reauthLog.warn(
        { actions: Object.keys(converted).length },
        'action-reauth config is in the legacy nested shape — it was CONVERTED and is enforced. Re-save the policy on the Action Re-auth page to store it in the current shape.',
      );
    }
    return converted;
  }
  // Already in flat shape (or empty). Drop any non-array values defensively.
  const flat: ActionReauthConfig = {};
  for (const [key, value] of Object.entries(obj)) {
    if (Array.isArray(value) && value.every((v) => typeof v === 'string')) {
      flat[key] = value as string[];
    }
  }
  return flat;
}

export function invalidateReauthCache(): void {
  configCache = null;
}

/**
 * Check if re-auth is required for the given action and role.
 */
export async function isReauthRequired(action: string, role: string): Promise<boolean> {
  const config = await getActionReauthConfig();
  const roles = config[action];
  if (!roles || roles.length === 0) return false;
  return roles.includes(role);
}

/**
 * Enforce re-authentication on a request.
 * Accepts one or more action keys — reauth is required if ANY of them is
 * configured to require reauth for the user's current role. This supports
 * routes that serve multiple logical actions (e.g., POST /instances handles
 * both CREATE_ASSET and CREATE_FILTER semantics).
 */
export async function enforceReauth(
  action: string | string[],
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<{ ok: boolean }> {
  // Audit 2026-05-04 fix C1 — offline-replay bypass.
  //
  // The previous implementation returned ok==true on a bare boolean header
  // (`x-offline-replay: true`) — anyone with a valid JWT could set the header
  // and bypass every reauth gate. Now the auth plugin (plugins/auth.ts)
  // verifies an HMAC-signed grant token at onRequest time and decorates
  // `req.offlineReplayVerified` only when the token is valid + bound to the
  // current user+session. Bare boolean header is rejected upstream.
  // Audit 2026-09-24 (F2): strip `_currentPassword` FIRST, before every early
  // return. The web client injects it into the body on any re-auth-capable
  // call; when the caller's role was not in the action's policy this function
  // returned at `!needed` with the field still in place, and three static
  // config PUTs then upserted `req.body` verbatim into system_config AND the
  // immutable audit trail — four live CONFIG_CHANGED rows carry a plaintext
  // SUPER_ADMIN password. The handlers are not the place to remember this;
  // the gate is.
  const bodyPw = takeBodyPassword(req);
  if (req.offlineReplayVerified === true) return { ok: true };

  const role = req.user.role;
  const actions = Array.isArray(action) ? action : [action];
  const needed = (await Promise.all(actions.map(a => isReauthRequired(a, role)))).some(Boolean);
  if (!needed) return { ok: true };
  const primaryAction = actions[0];

  // Extract password from body field (already removed from the body above) or custom header
  const password = bodyPw ?? (req.headers['x-reauth-password'] as string);

  if (!password) {
    reply.code(401).send({
      error: 'REAUTH_REQUIRED',
      message: 'This action requires password re-authentication.',
      action: primaryAction,
    });
    return { ok: false };
  }

  const failure = await verifyReauthPassword(req, password, primaryAction);
  if (failure) {
    reply.code(failure.error === 'ACCOUNT_LOCKED' ? 403 : 401).send(failure);
    return { ok: false };
  }

  // Mark request as already verified so hardcoded re-auth can skip
  (req as any)._reauthVerified = true;

  return { ok: true };
}

/**
 * The body password a gate has already taken, per request, for the request's later gates.
 * 2026-12-12 (operator report: Password Policy refused the correct password as "Password is
 * required"): a handler with TWO gates (config/routes.ts: the policy-driven `enforceReauth`, then
 * the always-on `enforceReauthAlways`) lost a body-only password, because the first gate removed it
 * from the body and returned at `!needed`, and the second then found none. Kept off the body and
 * off `req` (a WeakMap), so no handler can read or persist it.
 */
const takenBodyPasswords = new WeakMap<FastifyRequest, string>();

/**
 * Remove `_currentPassword` from the request body and return it. Runs at the
 * top of BOTH gates, unconditionally, so no handler downstream can ever see —
 * let alone persist — the field. A later gate in the same request gets the
 * password an earlier gate took.
 */
function takeBodyPassword(req: FastifyRequest): string | undefined {
  const body = req.body as Record<string, unknown> | undefined;
  if (body && typeof body === 'object' && body._currentPassword !== undefined) {
    const pw = body._currentPassword;
    delete body._currentPassword;
    if (typeof pw === 'string') takenBodyPasswords.set(req, pw);
    else takenBodyPasswords.delete(req);
  }
  return takenBodyPasswords.get(req);
}

/**
 * ALWAYS-ON reauth for compliance-mandated gates (e.g. acknowledging an overdue
 * PM cleaning task before completion). Identical password verification to
 * `enforceReauth`, but NOT gated on the admin-managed action-reauth config — the
 * password confirmation is intrinsic to the action, not an opt-in policy, so it
 * cannot be turned off. Still honors a verified offline-replay grant.
 *
 * Accepts one action or several, like `enforceReauth`, for a route that serves
 * more than one logical action (e.g. DELETE /instances/:id deletes a Block, an
 * AHU or a filter). Every listed action is required; the signature is recorded
 * under the first.
 */
export async function enforceReauthAlways(
  actionOrActions: string | string[],
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<{ ok: boolean }> {
  const action = Array.isArray(actionOrActions) ? actionOrActions[0] : actionOrActions;
  const bodyPw = takeBodyPassword(req);
  if (req.offlineReplayVerified === true) return { ok: true };
  const password = bodyPw ?? (req.headers['x-reauth-password'] as string);
  if (!password) {
    reply.code(401).send({ error: 'REAUTH_REQUIRED', message: 'This action requires password re-authentication.', action });
    return { ok: false };
  }
  const failure = await verifyReauthPassword(req, password, action);
  if (failure) {
    reply.code(failure.error === 'ACCOUNT_LOCKED' ? 403 : 401).send(failure);
    return { ok: false };
  }
  (req as any)._reauthVerified = true;
  return { ok: true };
}
