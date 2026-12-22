import fp from 'fastify-plugin';
import { getRequestStore, runWithRequestStore } from '../lib/request-store.js';
import { type FastifyInstance, type FastifyRequest, type FastifyReply } from 'fastify';
import { verifyToken, type JwtPayload } from '../lib/jwt.js';
import { prisma } from '../lib/prisma.js';
import {
  verifyOfflineReplayToken,
  OfflineReplayTokenError,
  OFFLINE_REPLAY_TOKEN_HEADER,
  LEGACY_OFFLINE_REPLAY_HEADER,
} from '../lib/offline-replay-token.js';
import { isPasswordExpired, passwordExpiryFloor } from '../lib/password-expiry.js';
import { readPasswordExpiryClock } from '../lib/password-expiry-clock.js';
import { isSuperAdminApiEnabled } from '../lib/super-admin-lock.js';
import { isApiDocsEnabled } from '../lib/swagger.js';
import { getSessionDurationHours } from '../lib/session-length.js';

declare module 'fastify' {
  interface FastifyRequest {
    user: JwtPayload;
    /** True only after a verified offline-replay grant token has been
     * presented for the current request. Audit 2026-05-04 fix C1. */
    offlineReplayVerified?: boolean;
  }
}

// The session length (sliding expiry): one rule + one cache, cleared on save (SEC-20, lib/session-length.ts).

// Password-policy cache (1-min TTL). Read on every authenticated request
// to derive password expiry from the LIVE policy + each user's
// passwordChangedAt + the expiry floor (lib/password-expiry.ts passwordExpiryFloor:
// the clock row, else the policy's own updatedAt; DECISIONS #109).
// invalidatePasswordPolicyCache() is called from config.service.ts when
// the admin saves a new password policy so the new window applies
// immediately instead of after up to 60s of TTL lag.
type CachedPasswordPolicy = { passwordExpiryDays: number; expiryFloor: Date | null };
let passwordPolicyCache: { policy: CachedPasswordPolicy; cachedAt: number } | null = null;
const PASSWORD_POLICY_CACHE_TTL = 60_000;

async function getPasswordPolicy(): Promise<CachedPasswordPolicy> {
  const now = Date.now();
  if (passwordPolicyCache && (now - passwordPolicyCache.cachedAt) < PASSWORD_POLICY_CACHE_TTL) {
    return passwordPolicyCache.policy;
  }
  const config = await prisma.systemConfig.findUnique({ where: { configKey: 'password-policy' } });
  const policy: CachedPasswordPolicy = {
    passwordExpiryDays: ((config?.configValue as { passwordExpiryDays?: number })?.passwordExpiryDays) ?? 90,
    expiryFloor: passwordExpiryFloor(config?.updatedAt ?? null, await readPasswordExpiryClock()),
  };
  passwordPolicyCache = { policy, cachedAt: now };
  return policy;
}

export function invalidatePasswordPolicyCache(): void {
  passwordPolicyCache = null;
}

/**
 * Audit §1.7 (2026-05-16). Caches the per-request user + session reads
 * so every authenticated request doesn't pay 2 DB round-trips before the
 * route logic runs. With Prisma's default pool size (`physical_cpus * 2 + 1`,
 * typically 9 on a 4-core dev box), 50 concurrent users at 1 req/s × 3-4
 * queries each saturated the pool with auth overhead alone.
 *
 * TTL = 30s. Trade-off: a user disabled / locked / role-changed via a
 * SUPER_ADMIN action has up to 30s of zombie access before the cache
 * expires. Matches the same posture as `sessionConfigCache` above.
 *
 * Invalidation: callers that mutate user.status / user.role / session
 * lifecycle should call `invalidateUserAuthCache(userId)` /
 * `invalidateSessionAuthCache(sessionId)` to take effect immediately.
 * (Wire-up across user.service.ts + auth.service.ts is a follow-up PR.)
 *
 * NOT INCLUDED in this PR: debouncing the session.update for lastActiveAt
 * + expiresAt (the row-lock-serialising write). That requires careful
 * coordination with the expiresAt enforcement check below — separate PR.
 */
type CachedSession = { id: string; createdAt: Date; expiresAt: Date; isActive: boolean };
type CachedUser = {
  role: string;
  username: string;
  status: string;
  forcePasswordChange: boolean;
  passwordChangedAt: Date | null;
  createdAt: Date;
  /** Legacy snapshot column — no longer used to gate expiry (isPasswordExpired
   * derives from passwordChangedAt + live policy). Retained for back-compat
   * with any caller that still reads from req-attached user. */
  passwordExpiresAt: Date | null;
  authSource: string;
  /**
   * The password belongs to the company directory (password-check.ts
   * isDirectoryManaged: LDAP account, LDAP on, not SUPER_ADMIN; 2026-12-02).
   * Decided when the row is read, so it follows an LDAP on/off switch within
   * the same 30 s TTL as every other cached field.
   */
  directoryManaged: boolean;
};

const userAuthCache = new Map<string, { user: CachedUser; cachedAt: number }>();
const sessionAuthCache = new Map<string, { session: CachedSession; cachedAt: number }>();
const AUTH_CACHE_TTL_MS = 30_000;

// Debounce the sliding-window session write (lastActiveAt + expiresAt). Writing
// the session row on EVERY authenticated request is a per-request DB write that
// saturates the pool under a tablet fleet. We write at most once per
// SESSION_TOUCH_INTERVAL_MS per session. Safe: an active user still gets a write
// every ~60s, each extending expiresAt by hours, so an active session never
// expires mid-use; an idle session (no requests) still ages out normally.
// See the 2026-07-09 auth review.
const sessionTouchTimes = new Map<string, number>();
const SESSION_TOUCH_INTERVAL_MS = 60_000;

async function getCachedSession(sessionId: string): Promise<CachedSession | null> {
  const cached = sessionAuthCache.get(sessionId);
  if (cached && Date.now() - cached.cachedAt < AUTH_CACHE_TTL_MS) return cached.session;
  const session = await prisma.session.findFirst({
    where: { id: sessionId, isActive: true },
    select: { id: true, createdAt: true, expiresAt: true, isActive: true },
  });
  if (session) sessionAuthCache.set(sessionId, { session, cachedAt: Date.now() });
  return session;
}

async function getCachedUser(userId: string): Promise<CachedUser | null> {
  const cached = userAuthCache.get(userId);
  if (cached && Date.now() - cached.cachedAt < AUTH_CACHE_TTL_MS) return cached.user;
  const row = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      role: true, username: true, status: true, forcePasswordChange: true,
      passwordChangedAt: true, createdAt: true, passwordExpiresAt: true,
      authSource: true,
    },
  });
  if (!row) return row;
  // Imported at call time: ldap.service imports this module (invalidateUserAuthCache).
  // A local account or a SUPER_ADMIN never reads the LDAP config here.
  const { isDirectoryManagedNow } = await import('../modules/auth/password-check.js');
  const user: CachedUser = { ...row, directoryManaged: await isDirectoryManagedNow(row) };
  // Do NOT cache users mid-password-change. Temp-password / expired-password
  // operators flip forcePasswordChange false the moment they submit a new
  // password; if we cache the stale `true`, dashboard SWR queries after the
  // redirect see 403 FORCE_PASSWORD_CHANGE for up to 30s and the FE
  // window.location-redirects back to /change-password (operator perceives
  // it as "page refreshed, new password didn't take"). They go through
  // change-password exactly once — paying one extra DB read per request
  // during that brief window is cheap; the cache is for steady-state users.
  // A directory account is cached whatever its flag says: the forced-change gate
  // never applies to it, so a stale `true` must not cost it a read per request.
  if (user.forcePasswordChange && !user.directoryManaged) return user;
  userAuthCache.set(userId, { user, cachedAt: Date.now() });
  return user;
}

/** Evict a user from the auth cache. Call from user.service.ts mutation paths
 * (status change, role change, force-password-change toggle, delete). */
export function invalidateUserAuthCache(userId: string): void {
  userAuthCache.delete(userId);
}

/** Evict a session from the auth cache. Call from auth.service.ts logout +
 * force-logout + session-expiry + password-reset paths. */
/**
 * Forget every cached session and user (2026-12-03, A12). A database restore ends
 * every session in the database; a cached one would still be honoured for up to
 * AUTH_CACHE_TTL_MS, and a cached user would keep the role / status of before.
 */
export function clearAuthCaches(): void {
  sessionAuthCache.clear();
  userAuthCache.clear();
  sessionTouchTimes.clear();
}

export function invalidateSessionAuthCache(sessionId: string): void {
  sessionAuthCache.delete(sessionId);
  sessionTouchTimes.delete(sessionId);
}

/**
 * Drop every auth-cache entry that can no longer change an answer (F-25,
 * 2026-12-02). The TTL was checked only on READ, so an entry for a session or
 * user that was never asked about again — a session that idled out, ended by a
 * role change, a user delete cascade — stayed in the maps for the life of the
 * process. Called by the 5-minute session sweep. Behaviour is unchanged by
 * construction: an expired cache entry is re-read from the database anyway, and
 * a touch time older than the debounce interval writes on the next request
 * exactly as a missing one does.
 */
export function pruneAuthCaches(now: number = Date.now()): { sessions: number; users: number; touches: number } {
  let sessions = 0;
  let users = 0;
  let touches = 0;
  for (const [id, e] of sessionAuthCache) if (now - e.cachedAt >= AUTH_CACHE_TTL_MS) { sessionAuthCache.delete(id); sessions++; }
  for (const [id, e] of userAuthCache) if (now - e.cachedAt >= AUTH_CACHE_TTL_MS) { userAuthCache.delete(id); users++; }
  for (const [id, t] of sessionTouchTimes) if (now - t >= SESSION_TOUCH_INTERVAL_MS) { sessionTouchTimes.delete(id); touches++; }
  return { sessions, users, touches };
}

/** Test seam (2026-12-02): how many entries each auth cache holds, and whether one session is cached. */
export function authCacheStats(sessionId?: string): { sessions: number; users: number; touches: number; sessionCached: boolean } {
  return {
    sessions: sessionAuthCache.size,
    users: userAuthCache.size,
    touches: sessionTouchTimes.size,
    sessionCached: sessionId ? sessionAuthCache.has(sessionId) || sessionTouchTimes.has(sessionId) : false,
  };
}

/**
 * Match a request URL against a public-path allowlist with a SEGMENT BOUNDARY,
 * not a bare prefix. `startsWith('/api/health')` would wrongly make
 * `/api/health-evil` public; this matches only when the path equals the prefix,
 * is a true sub-path (prefix + '/'), or — for directory prefixes already ending
 * in '/' — starts with it. Query string is ignored. Exported for unit testing.
 */
export function matchesPublicPath(url: string, prefixes: string[]): boolean {
  const path = url.split('?')[0];
  return prefixes.some((p) => {
    if (p.endsWith('/')) return path.startsWith(p);
    return path === p || path.startsWith(p + '/');
  });
}


/**
 * A path the API itself answers (never handed out as a web asset): /api,
 * /uploads, and /docs while the docs are served. Prefix test, as before the
 * AZ-03 fix; it is now applied to the matched route pattern too.
 */
function isServerSurface(path: string): boolean {
  return (
    path.startsWith('/api') ||
    path.startsWith('/uploads') ||
    (isApiDocsEnabled() && path.startsWith('/docs'))
  );
}

const PUBLIC_PATHS = [
  '/api/auth/login', '/api/auth/forgot-password', '/api/auth/beacon-logout',
  '/api/health',
  // ('/api/guest/cleaning-request' - the guest filter cleaning request - removed 2026-12-03 with the feature.)

  '/api/notification-settings/email/oauth2/code', // OAuth2 callback (no JWT - redirect from Microsoft/Google)
  // 2026-07-03: removed 6 stale JWT-skip entries whose routes were deleted in the
  // Phase 7 data-ingestion + MQTT tear-out — no route is registered for any of
  // them, so the allowlist entries were dead cruft:
  //   /api/internal/mqtt (EMQX), /api/ws (WS transport module),
  //   /api/data/{telemetry,attributes,binary,event} (data-ingestion module).
];

// Paths that are public only for GET requests.
// `/uploads/branding/` stays: the sign-in page shows the logo before anyone is signed in.
// `/uploads/photos/` LEFT 2026-12-14 (S9, DECISIONS #75): a profile photo is shown only to a signed-in user
// (header + My Profile), which loads it with the token (web `hooks/use-photo-src.ts`); before, anyone who had a
// photo's address could fetch it with no sign-in, the random name being its only protection.
// `/api/backup/restore-outcome/` (2026-12-17, DECISIONS #91): a large restore ends every session, so the page that
// started it asks how it ended with no session. Only the state, keyed by the restore's random id
// (modules/backup/large-backup.routes.ts).
const PUBLIC_GET_PATHS = ['/api/config/branding', '/api/config/datetime/current', '/uploads/branding/', '/api/roles/active', '/api/admin-requests/user-lookup', '/api/backup/restore-outcome/'];

async function authPlugin(app: FastifyInstance) {
  // Per-request ambient store (2026-09-25): carries the e-signature row id from
  // the re-auth gate to every audit row the handler writes (lib/request-store.ts).
  // Lives in THIS plugin, not app.ts, so every composed app that authenticates —
  // the production app and each e2e test app — gets it. `als.run(store, done)`
  // in a callback-style hook is what makes the context reach later hooks and
  // the handler (verified for both inject and real HTTP).
  app.addHook('onRequest', (_req, _reply, done) => {
    runWithRequestStore({}, done);
  });

  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    // Fully public paths (all methods). Segment-boundary match, not bare prefix.
    if (matchesPublicPath(req.url, PUBLIC_PATHS)) return;

    // Swagger UI. Checked per-request (not baked into PUBLIC_PATHS) so it can
    // never be evaluated before dotenv has populated process.env, and so tests
    // can flip API_DOCS without reloading the module. Fail-closed: the same
    // helper decides whether the /docs routes exist at all (see swagger.ts), so
    // when docs are off this branch is unreachable AND there is nothing to hit.
    if (isApiDocsEnabled() && matchesPublicPath(req.url, ['/docs'])) return;

    // Paths that are public only for GET requests
    if (req.method === 'GET' && matchesPublicPath(req.url, PUBLIC_GET_PATHS)) return;

    // M1 (SERVE_WEB): when the API also serves the built web UI, static assets
    // and SPA navigations must load WITHOUT a token — the login page itself is
    // served by this process. Allow GET/HEAD for any path that is not a server
    // surface (/api, /uploads, /docs). The SPA's own data calls hit /api/* and
    // still go through full auth below; protected uploads + Swagger are excluded
    // so this never widens their existing access rules. See EXE-PACKAGING §5.
    //
    // The /docs carve-out is conditional on the docs actually being served. With
    // API_DOCS unset (the shipped installer config, which also sets
    // SERVE_WEB=true) an unconditional carve-out would answer /docs with a 401
    // while every other unknown path fell through to the SPA — a difference that
    // tells an attacker this server knows about /docs, reintroducing the very
    // leak the fail-closed gate removed. Gated, /docs is just another SPA path.
    //
    // AZ-03 (security audit 2026-12-10): the decision is taken on the route the
    // router MATCHED as well as on the raw URL. find-my-way decodes the path
    // before matching, so `GET /%61pi/ahu-state/running-map` IS
    // `/api/ahu-state/running-map`, yet its raw URL does not start with '/api':
    // every GET without a route-level permission answered with no user at all,
    // and `/%75ploads/...` reached the uploads route (only the file lookup, which
    // reads the raw URL, happened to fail). `routeOptions.url` is the matched
    // pattern, already set in onRequest; it is undefined when nothing matched,
    // and the not-found handler only ever answers index.html or a 404.
    if (
      process.env.SERVE_WEB === 'true' &&
      (req.method === 'GET' || req.method === 'HEAD') &&
      !isServerSurface(req.url) &&
      !(req.routeOptions?.url !== undefined && isServerSurface(req.routeOptions.url))
    ) {
      return;
    }

    // POST /api/admin-requests — public submit (but GET/other methods require auth)
    if (req.method === 'POST' && req.url === '/api/admin-requests') return;

    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) {
      return reply.code(401).send({ error: 'UNAUTHORIZED', message: 'Missing token' });
    }

    // ONLY the token verification is guarded. Everything below it does DB I/O,
    // and a catch-all here reported any Postgres fault — pool exhaustion, a
    // restart, a lock timeout — as "invalid or expired token", which logs the
    // operator out and hides the outage from the logs entirely. Infrastructure
    // errors now fall through to the global handler (app.ts setErrorHandler),
    // which logs them and returns 500. verifyToken is pure jose, no I/O.
    let payload: JwtPayload;
    try {
      payload = await verifyToken(header.slice(7));
    } catch {
      return reply.code(401).send({ error: 'TOKEN_EXPIRED', message: 'Invalid or expired token' });
    }
    req.user = payload;

    const session = await getCachedSession(payload.sessionId);

    if (!session) {
      return reply.code(401).send({ error: 'SESSION_INVALID', message: 'Session terminated' });
    }

    if (session.expiresAt < new Date()) {
      // Evict cache + persist invalidation in same step.
      invalidateSessionAuthCache(session.id);
      await prisma.session.update({
        where: { id: session.id },
        data: { isActive: false, terminationReason: 'expired' },
      });
      return reply.code(401).send({ error: 'SESSION_EXPIRED', message: 'Session expired' });
    }

    // Enforce absolute session timeout (max 24h regardless of activity)
    const MAX_ABSOLUTE_SESSION_MS = 24 * 60 * 60 * 1000;
    if (Date.now() - session.createdAt.getTime() > MAX_ABSOLUTE_SESSION_MS) {
      invalidateSessionAuthCache(session.id);
      await prisma.session.update({
        where: { id: session.id },
        data: { isActive: false, terminationReason: 'absolute_timeout' },
      });
      return reply.code(401).send({ error: 'SESSION_EXPIRED', message: 'Session exceeded maximum duration. Please log in again.' });
    }

    // Check user status and sync role from DB (cached)
    const user = await getCachedUser(payload.sub);
    if (!user || user.status !== 'ENABLED') {
      // If user was just disabled, evict so next request sees the change.
      invalidateUserAuthCache(payload.sub);
      return reply.code(401).send({ error: 'ACCOUNT_INACTIVE', message: 'Account is not active' });
    }

    // Patch req.user with authoritative DB values
    req.user = {
      ...req.user,
      role: user.role,
      username: user.username,
    };
    // WAPT-45 (DECISIONS #105): who is signed in, and in which session, for the audit rows this request writes.
    const requestStore = getRequestStore();
    if (requestStore) { requestStore.username = user.username; requestStore.sessionId = payload.sessionId; }

    // Paths allowed when forcePasswordChange is true
    // Audit 2026-09-24 (api #12): exact method + path. The old prefix match on
    // '/api/config/password-policy' also admitted PUT /api/config/password-policy,
    // so a forced-change ADMIN could still rewrite the policy.
    const PASSWORD_CHANGE_ALLOWED: Array<[string, string]> = [
      ['POST', '/api/auth/change-password'],
      ['POST', '/api/auth/logout'],
      ['GET', '/api/auth/me'],
      ['GET', '/api/config/password-policy/current'],
      // The tablet login gate (mobile-login.tsx checkTabletAccess) reads the
      // operator's OWN allowlist here before deciding whether to admit them.
      // Without this exemption it returned 403 for any forced-change user, the
      // fail-closed check read that as "no tablet access", and the operator
      // was bounced off login and never reached /change-password — i.e. a
      // temp-password / reset / expired user could not set a new password from
      // the tablet at all (reported 2026-05-30). Read-only, own-config only.
      ['GET', '/api/config/tablet-access/my-features'],
    ];

    // Check password expiry (server-side enforcement). Derived from
    // passwordChangedAt + the live policy + policy save time (which acts
    // as a grace-period floor — lowering the policy doesn't mass-lock
    // every account whose password is older than the new window). See
    // lib/password-expiry.ts.
    //
    // SUPER_ADMIN is exempt — same posture as the LOCKED / EXPIRED auto-
    // recovery in auth.service.login(). Weakens 21 CFR §11.10(g) for
    // privileged accounts; documented trade-off per user request 2026-05-25.
    //
    // A directory account (2026-12-02, operator decision B) is exempt from this
    // gate AND the forced-change gate below: its password belongs to the company
    // directory, which has its own expiry, and change-password refuses it — so
    // forcing a change here was a dead end (every request 403 with no way out;
    // after 90 days every LDAP user hit it). The stored flag is left as it is.
    let passwordExpired = false;
    if (user.role !== 'SUPER_ADMIN' && !user.directoryManaged) {
      const policy = await getPasswordPolicy();
      passwordExpired = isPasswordExpired(
        user.passwordChangedAt,
        user.createdAt,
        policy.passwordExpiryDays,
        policy.expiryFloor,
      );
    }

    if (passwordExpired && !user.forcePasswordChange) {
      await prisma.user.update({
        where: { id: payload.sub },
        data: { forcePasswordChange: true },
      });
      // Mutate the cached object in place so this request sees the new state,
      // and evict so the next request re-reads from DB.
      user.forcePasswordChange = true;
      invalidateUserAuthCache(payload.sub);
    }

    // Enforce forcePasswordChange server-side (§11.10(f)) — not for a directory
    // account (see above).
    if (user.forcePasswordChange && !user.directoryManaged) {
      const reqPath = req.url.split('?')[0];
      const isAllowed = PASSWORD_CHANGE_ALLOWED.some(([m, p]) => req.method === m && reqPath === p);
      if (!isAllowed) {
        const errorCode = passwordExpired ? 'PASSWORD_EXPIRED' : 'FORCE_PASSWORD_CHANGE';
        return reply.code(403).send({
          error: errorCode,
          message: errorCode === 'PASSWORD_EXPIRED'
            ? 'Your password has expired. Please change your password.'
            : 'You must change your password before continuing.',
        });
      }
    }

    // Super Admin API kill-switch (2026-06-11). When the global
    // `super-admin-api-access` flag is OFF, a SUPER_ADMIN is frozen to the
    // SA_LOCK_ALLOWED allowlist below. This neutralises the all-powerful
    // SUPER_ADMIN account on demand; ADMIN/operator users are unaffected
    // (the check only runs for role === SUPER_ADMIN, so it adds zero DB reads
    // for everyone else). Login is in PUBLIC_PATHS and never reaches here, so
    // the SA can always log back in; logout + me + refresh + change-password +
    // the toggle endpoint stay reachable so he can re-enable it. Default ON /
    // fail-open — see lib/super-admin-lock.ts.
    if (user.role === 'SUPER_ADMIN') {
      const enabled = await isSuperAdminApiEnabled();
      if (!enabled) {
        // Audit 2026-09-24 (B-F5): exact path + method. The old prefix match on
        // '/api/config/password-policy' also admitted PUT /api/config/password-policy,
        // so a locked SUPER_ADMIN could still rewrite the password policy.
        const path = req.url.split('?')[0];
        const SA_LOCK_ALLOWED: Array<[string, string]> = [
          ['GET', '/api/auth/me'],
          ['POST', '/api/auth/logout'],
          ['POST', '/api/auth/refresh'],
          ['POST', '/api/auth/change-password'],
          ['GET', '/api/config/password-policy/current'], // public policy read used by the shell
          ['GET', '/api/super-admin/api-lock'],           // read state
          ['PUT', '/api/super-admin/api-lock'],           // flip the switch (reauth on flip)
        ];
        if (!SA_LOCK_ALLOWED.some(([m, p]) => req.method === m && path === p)) {
          return reply.code(403).send({
            error: 'SUPER_ADMIN_API_LOCKED',
            message: 'Super Admin API access is currently disabled. Re-enable it to continue.',
          });
        }
      }
    }

    // Update last active + extend session expiry (sliding window), DEBOUNCED
    // to at most once per SESSION_TOUCH_INTERVAL_MS per session (see the map
    // declaration above for why this is safe).
    const lastTouch = sessionTouchTimes.get(session.id) ?? 0;
    if (Date.now() - lastTouch >= SESSION_TOUCH_INTERVAL_MS) {
      sessionTouchTimes.set(session.id, Date.now());
      const durationHours = await getSessionDurationHours();
      await prisma.session.update({
        where: { id: session.id },
        data: {
          lastActiveAt: new Date(),
          expiresAt: new Date(Date.now() + durationHours * 60 * 60 * 1000),
        },
      });
    }

    // Audit 2026-05-04 fix C1: verify offline-replay grant token (if any).
    //
    // Tablets in offline-replay mode send `x-offline-replay-token: <jwt>`.
    // We verify it here in onRequest so the result is available to ALL
    // downstream code (buildContext, enforceReauth, route handlers, the
    // offlinePerformedAt validator) without making 146 buildContext sites
    // async. Rejecting bare `x-offline-replay: true` (the legacy boolean
    // header) here makes the upgrade fail loud, not silent.
    const replayToken = req.headers[OFFLINE_REPLAY_TOKEN_HEADER];
    if (replayToken) {
      // Audit 2026-09-24 (F1): the grant is an e-signature SUBSTITUTE for
      // operations the tablet queued while offline — nothing else. It used to
      // be honoured on EVERY route, so one 24h grant (minted once with the
      // password at tablet login) silently satisfied every re-auth gate in the
      // system: DELETE user, role edits, password policy, even the
      // `enforceReauthAlways` gates that "cannot be turned off". Only the
      // replay-capable filter-operation routes may see it as verified; on any
      // other route the header is ignored and the normal password gate runs.
      const routeUrl = req.routeOptions?.url ?? req.url;
      if (!isOfflineReplayRoute(routeUrl)) {
        req.offlineReplayVerified = false;
        return;
      }
      try {
        await verifyOfflineReplayToken(
          Array.isArray(replayToken) ? replayToken[0] : replayToken,
          req.user.sub,
          req.user.sessionId,
        );
        req.offlineReplayVerified = true;
      } catch (err: any) {
        if (err instanceof OfflineReplayTokenError) {
          return reply.code(401).send({ error: err.code, message: err.message });
        }
        throw err;
      }
    } else if (req.headers[LEGACY_OFFLINE_REPLAY_HEADER] === 'true') {
      return reply.code(401).send({
        error: 'OFFLINE_REPLAY_HEADER_DEPRECATED',
        message: 'Bare `x-offline-replay: true` is no longer accepted. Obtain an offline-replay grant via POST /api/auth/offline-grant and send it as `x-offline-replay-token`.',
      });
    }
  });
}

/**
 * Routes on which a verified offline-replay grant may stand in for the
 * re-auth password. Keep this list to what `apps/web/src/lib/sync-engine.ts`
 * actually replays: the per-filter cycle-write endpoints. Everything else —
 * config, users, roles, audit, backup — is never performed offline and must
 * always take a live password.
 *
 * QA Phase 5 (P5-02, 2026-10-21): this was `startsWith('/api/filters/')`, which
 * also let the grant replace the password on `/:id/retire`, `/:id/replace`,
 * `/bulk-operate` and every other filter route — none of which the tablet ever
 * queues, and retire/replace never call `assertOfflineReplayPayload`, so the
 * substitution was silent (no offlinePerformedAt / clientOpId, no
 * replayExemptGates). Exact route PATTERNS now, matched against
 * `req.routeOptions.url`; a raw URL (fallback) never matches, so it fails closed.
 */
export const OFFLINE_REPLAY_ROUTES: ReadonlySet<string> = new Set([
  '/api/filters/:id/start-cycle',
  '/api/filters/:id/advance',
  '/api/filters/:id/advance-with-checklist',
  '/api/filters/:id/submit-checklist',
  '/api/filters/:id/bypass',
  '/api/filters/:id/terminate-cycle',
]);

export function isOfflineReplayRoute(routeUrl: string | undefined): boolean {
  if (!routeUrl) return false;
  return OFFLINE_REPLAY_ROUTES.has(routeUrl);
}

export default fp(authPlugin, { name: 'auth' });
