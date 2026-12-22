import 'dotenv/config';
import Fastify, { LogController, type FastifyBaseLogger } from 'fastify';
import fs from 'node:fs';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { webStaticOptions, uploadsStaticOptions } from './lib/web-static-options.js';
import { TLS_SERVER_OPTIONS } from './lib/tls-policy.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerSwagger, isApiDocsEnabled } from './lib/swagger.js';
import { rateLimitKeyGenerator } from './lib/rate-limit-key.js';
import { serverIdFromCertPem } from './lib/server-id.js';
import { recordServedCertificate, servedCertificateInfo, CERTIFICATE_WARN_DAYS } from './lib/served-certificate.js';
import { rootLogger, getLogger, initFileLogging, flushLogs, LOG_PATHS } from './lib/logger.js';
import { pruneAllLogs, retentionDays, logDirSizeBytes, formatBytes } from './lib/log-retention.js';
import { JWT_MAX_EXPIRY_HOURS } from './lib/jwt.js';
import { auditChainKeyProblem } from './lib/hash-chain.js';
import { configSecretKeyProblem, scrambleStoredSecrets } from './lib/config-secrets.js';
import { isProductionLikeEnv } from './lib/example-secrets.js';
import authPlugin from './plugins/auth.js';
import rbacPlugin from './plugins/rbac.js';
import superAdminRoutes from "./modules/super-admin/routes.js";
import reportReviewRoutes from "./modules/report-reviews/routes.js";
import stageApprovalRoutes from "./modules/stage-approvals/routes.js";
import debugTraceRoutes from "./modules/debug-traces/routes.js";
import ldapRoutes from "./modules/ldap/routes.js";
import dashboardRoutes from "./modules/dashboards/routes.js";
import authRoutes from './modules/auth/routes.js';
import userRoutes from './modules/users/routes.js';
import configRoutes from './modules/config/routes.js';
import { discoverAndRegisterConfigs } from './lib/config-discovery.js';
import dynamicConfigRoutes from './modules/config/dynamic-routes.js';
import auditRoutes from './modules/audit/routes.js';
import uploadRoutes from './modules/uploads/routes.js';
import { UPLOADS_ROOT } from './lib/uploads-dir.js';
import { MULTIPART_LIMITS } from './lib/upload-limits.js';
import notificationRoutes from './modules/notifications/routes.js';
import roleRoutes from './modules/roles/routes.js';
import backupRoutes from './modules/backup/routes.js';
import assetRoutes from './modules/assets/index.js';
import helpRoutes from './modules/help/routes.js';
import systemHealthRoutes, { trackRequest } from './modules/system-health/routes.js';
import servicesRoutes from './modules/services/routes.js';

// operation-tracer removed — wrote to ts_pipeline_traces which is being dropped.
// To be repurposed against filter_events / pm_executions / admin_requests in a
// dedicated TraceSource framework (see runbook Section 14).


import notificationDeliveryRoutes from './modules/notification-delivery/routes.js';
import userGroupRoutes from './modules/user-groups/routes.js';
import notificationRulesRoutes from './modules/notification-rules/routes.js';

// Scheduled maintenance now runs IN-PROCESS via node-cron (2026-07-25) — no
// Postgres job queue (graphile-worker) and no OS/Windows cron dependency. The
// former graphile-worker `notification` task was already dead (no producers
// since the 2026-05-17 rule-chain/alarm removal); notifications are dispatched
// directly in-process via dispatchNotification. We call the sweep SERVICE
// functions straight from cron ticks (the old *.worker.ts wrappers only added a
// graphile-worker `helpers.logger`, which we replace with app.log here).
//
// 2026-08-26: the `packages/queue` workspace and the `graphile-worker` dependency
// were DELETED. `startJobRunner` had no caller after the 2026-07-25 move, so the
// queue sat installed-but-never-started; its job types (ingestion, telemetry,
// device events) all belonged to the data-ingestion layer torn out in Phase 7.
// node-cron below is the ONLY in-app scheduler. The one scheduler outside the
// app is the Windows Scheduled Task the installer registers for DB backups.
import { registerJob, runJob, scheduleBackgroundJobs, stopBackgroundJobSchedules } from './lib/background-jobs.js';
import { runHistoryReferenceCheck } from './lib/history-reference-check.js';
import { runNightlyChainCheck, chainCheckDueAtStart } from './lib/nightly-chain-check.js';
import { sweepOverdueDeviations } from './modules/pm-schedules/pm-deviations.js';
import { sweepExpiredSessions } from './modules/auth/session-sweep.js';
import { sweepPasswordExpiryNotifications } from './modules/auth/password-expiry-sweep.js';
import { sweepOrphanPhotos } from './lib/photo-orphan-sweep.js';
import { sweepLargeUploads } from './modules/backup/large-backup.js';
import { failStrandedRetries } from './modules/notification-delivery/delivery.service.js';
import { supersedeExistingOrphans } from './modules/stage-approvals/supersede.js';
import { purgeRemovedGuestAuditRecords } from './modules/audit/purge-removed-guest-records.js';
import { restoreEscapedTypedText } from './lib/typed-text-restore.js';
import { buildErrorHandler } from './lib/error-handler.js';
import { systemErrorNoticeVariables } from './lib/system-error-notice.js';
import { registerRequestLogging } from './lib/request-logging.js';
import { dispatchNotification } from './modules/notification-delivery/notification-dispatcher.js';
import cleaningProfileRoutes from './modules/cleaning-profiles/routes.js';import checklistProfileRoutes from './modules/checklist-profiles/routes.js';import filterProfileRoutes from './modules/filter-profiles/routes.js';
import pmScheduleRoutes from './modules/pm-schedules/routes.js';import pmExecutionRoutes from './modules/pm-schedules/execution-routes.js';import filterOperationsRoutes from './modules/filter-operations/routes.js';import filterEventsRoutes from './modules/filter-operations/events-routes.js';
import { dateRangeGuard } from './lib/date-range-guard.js';
import { listSizeGuard } from './lib/list-size-guard.js';
import replacementScheduleRoutes from './modules/replacement-schedule/routes.js';
import equipmentGroupRoutes from './modules/equipment-groups/routes.js';
import syncRoutes from './modules/sync/routes.js';
import deploymentCheckRoutes from './modules/deployment-check/routes.js';
import adminRequestRoutes from './modules/admin-requests/routes.js';
import blockChangeRoutes from './modules/block-change-requests/routes.js';
import fcrRoutes from './modules/fcr/routes.js';
import ahuStateRoutes from './modules/ahu-state/routes.js';
import hierarchyRoutes from './modules/hierarchy/routes.js';
// reportRoutes imported dynamically below

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Open the rolling per-channel log files FIRST — before the TLS readFileSync
// below, which is a live failure mode on a customer box (a missing or unreadable
// cert). Initialised any later, that exact failure would produce nothing in
// logs/app/error/. This depends only on LOG_DIR + dotenv, both already loaded.
// Never throws: if the directory is unwritable the app still starts and logs to
// stdout, which the Windows service captures. See lib/logger.ts.
const fileLogging = await initFileLogging();

// TLS cert location is env-overridable so the customer install can point it at
// C:\ProgramData\DigiLog\certs (data dir → survives upgrades; regenerating the CA
// on upgrade would re-break the tablet's trust). Defaults to the dev repo's
// certs/server.{key,crt} so local dev is unchanged. See EXE-PACKAGING-PLAN.md §13.
const defaultCertDir = path.resolve(__dirname, '../../../certs');
const tlsKeyPath  = process.env.TLS_KEY_PATH  ?? path.join(defaultCertDir, 'server.key');
const tlsCertPath = process.env.TLS_CERT_PATH ?? path.join(defaultCertDir, 'server.crt');
// F-05 (security assessment 2026-08-17): pin the TLS floor in code rather than
// inheriting whatever the Node build defaults to. The scan found TLS 1.2/1.3
// already in effect here, but only because that is the current default — a Node
// upgrade, an OpenSSL config, or a different host could silently move it. On a
// validated system the floor must be an explicit, reviewable property of the
// app. TLS 1.0/1.1 are deprecated (RFC 8996); 1.2 is the floor, 1.3 is used
// whenever the client supports it. G-05 (security audit 2026-12-10): the cipher
// suites are pinned too, ECDHE + AEAD only. Both live in lib/tls-policy.ts.
const httpsOptions = process.env.API_HTTPS === 'true'
  ? {
      key: fs.readFileSync(tlsKeyPath),
      cert: fs.readFileSync(tlsCertPath),
      ...TLS_SERVER_OPTIONS,
    }
  : null;
const SERVER_ID = serverIdFromCertPem(httpsOptions?.cert);
// Same bytes, for the Super Admin's expiry warning (lib/served-certificate.ts).
recordServedCertificate(httpsOptions?.cert);

// May 16 H2 fix (2026-05-20): trustProxy was unconditionally 1. When the
// API serves browsers DIRECTLY (no reverse proxy in front — the local
// Windows dev setup; some appliance deployments), the "first hop" is the
// attacker's browser, and X-Forwarded-For becomes attacker-controlled.
// Result: audit-trail IP + rate-limit keys both spoofable.
//
// Only trust the X-Forwarded-* family when explicitly behind a known
// reverse proxy (set TRUST_PROXY=1 or TRUST_PROXY=<hop-count> in env).
// Default false → req.ip uses the raw socket address, attacker can't lie.
const trustProxyEnv = process.env.TRUST_PROXY;
// fastify 5.12 (npm audit fix 2026-09-24, GHSA X-Forwarded-* spoofing under
// trustProxy hop-count) dropped the numeric form from the option's type. A
// hop-count is expressed as the equivalent function instead — "trust the first
// N hops" — so TRUST_PROXY=<n> keeps its meaning.
const trustProxy: boolean | ((address: string, hop: number) => boolean) = trustProxyEnv
  ? (Number.isFinite(Number(trustProxyEnv))
      ? ((_address: string, hop: number) => hop < Number(trustProxyEnv))
      : trustProxyEnv === 'true')
  : false;

const app = Fastify({
  // Fastify 5 takes a ready-made logger under `loggerInstance` (`logger` only
  // accepts an options object). The root pino lives in lib/logger.ts so that
  // modules under lib/ — which have no Fastify instance to reach for — write to
  // the same files as everything else.
  // Annotated as FastifyBaseLogger so Fastify keeps its DEFAULT logger generic.
  // Handing it a concrete pino `Logger` narrows the instance type to
  // `Logger<never, boolean>`, and every plugin typed against the default
  // FastifyInstance (registerSwagger, the route modules) then fails to compile.
  loggerInstance: rootLogger.child({ module: 'api', channel: 'application' }) as FastifyBaseLogger,
  // We emit exactly ONE line per request from the onResponse hook below, into
  // the dedicated http channel. Fastify's built-in pair ("incoming request" +
  // "request completed") would double every request in the application log and
  // carries neither the user nor the duration.
  //
  // Via a LogController INSTANCE, not the top-level `disableRequestLogging` —
  // that spelling is deprecated in Fastify 5 (FSTDEP023) and removed in 6. A
  // plain object is rejected at runtime (FST_ERR_LOG_INVALID_LOG_CONTROLLER):
  // createLogController() accepts only `instanceof LogController`.
  logController: new LogController({ disableRequestLogging: true }),
  trustProxy,
  bodyLimit: 10 * 1024 * 1024, // 10 MB for base64 image uploads in checklists
  ajv: {
    customOptions: {
      keywords: ['example'],
    },
  },
  ...(httpsOptions ? { https: httpsOptions } : {}),
});

// Block dangerous HTTP methods early — before any route or plugin (audit S-11)
app.addHook('onRequest', async (req, reply) => {
  if (req.method === 'TRACE' || req.method === 'CONNECT') {
    return reply.code(405).send({ error: 'METHOD_NOT_ALLOWED' });
  }
});

// Swagger API docs (register before routes)
await registerSwagger(app);

// DB-09 (security audit 2026-12-10): the audit trail's key. Without it (or with the published
// example) the trail is chained so that anyone with database access can rewrite it; that used to
// be silent. Production refuses to start, like a missing JWT secret; development only warns.
const chainKeyProblem = auditChainKeyProblem();
if (chainKeyProblem) {
  if (isProductionLikeEnv()) {
    throw new Error(`FATAL: ${chainKeyProblem} Setup writes it; on an upgraded server, run Setup again: the upgrade adds it.`);
  }
  getLogger('startup', 'application').warn(`${chainKeyProblem} (refused in production)`);
}

// DB-10 (security audit 2026-12-10): the key the e-mail, SMS and directory passwords are stored scrambled with
// (lib/config-secrets.ts). Without it they would be stored as typed. Production refuses to start; development
// warns and keeps them as typed.
const configKeyProblem = configSecretKeyProblem();
if (configKeyProblem) {
  if (isProductionLikeEnv()) {
    throw new Error(`FATAL: ${configKeyProblem} Setup writes it; on an upgraded server, run Setup again: the upgrade adds it.`);
  }
  getLogger('startup', 'application').warn(`${configKeyProblem} (refused in production)`);
}

// Core middleware
const corsOrigins = process.env.ALLOWED_ORIGINS;
if (!corsOrigins && process.env.NODE_ENV === 'production') {
  throw new Error('FATAL: ALLOWED_ORIGINS env var must be set in production');
}
await app.register(cors, {
  origin: (corsOrigins ?? 'http://localhost:5173,http://localhost:5175,https://localhost,capacitor://localhost,http://localhost').split(','),
  credentials: true,
  methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'x-reauth-password'],
});
// F-04 (security assessment 2026-08-17): `'unsafe-inline'` in script-src
// substantially weakens the XSS defence — it is what lets an injected inline
// <script> actually execute. It was there for ONE reason: Swagger UI's inline
// bootstrap. Now that /docs is opt-in and off by default (see lib/swagger.ts),
// the relaxation can be scoped to the only configuration that needs it, so a
// customer install — where API_DOCS is never set — gets the strict policy.
//
// Both script-src and style-src are strict unless Swagger UI is actually being
// served. Verified in a real headless Chromium against the built SPA and against
// /docs, reading the browser's own `securitypolicyviolation` events:
//
//   The SPA needs NEITHER relaxation. With `script-src 'self'; style-src 'self'`
//   it renders fully — React mounts, the 10-theme system applies (it uses
//   `root.style.setProperty()`, i.e. CSSOM, which CSP does not govern), the
//   external stylesheets load, and the page reports ZERO <style> elements and
//   ZERO violations. Vite emits external hashed modules, so there are no inline
//   scripts either; the bundle's `createElement("script")` sites are React's
//   resource hoisting, which sets `src`.
//
//   Swagger UI DOES need both. Serving /docs under the strict policy produces a
//   `style-src-elem blocked=inline` violation from its bootstrap. So the
//   relaxation is scoped to exactly that case — and because API_DOCS is never set
//   on a customer install, a customer install is always strict.
//
// An earlier revision kept style-src relaxed unconditionally on the theory that
// React 19's stylesheet `precedence` feature and html2canvas inject <style>
// elements. Both turned out to be inert here: nothing in this app renders a
// `precedence` style, and html2canvas is only reachable through jsPDF's `.html()`,
// which pdf-report.ts never calls (it draws with text/rect/line/addImage).
//
// `'unsafe-eval'` was never granted and still isn't.
const docsNeedsInlineCsp = isApiDocsEnabled();
await app.register(helmet, {
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      // Only relaxed while Swagger UI is actually being served.
      scriptSrc: ["'self'", ...(docsNeedsInlineCsp ? ["'unsafe-inline'"] : [])],
      // Swagger UI's bootstrap needs this; the SPA does not (verified in-browser).
      styleSrc: ["'self'", ...(docsNeedsInlineCsp ? ["'unsafe-inline'"] : [])],
      // blob: (S9, 2026-12-14): a profile photo needs a sign-in, so the page loads it with the token and shows
      // it from a blob: address it made itself (web hooks/use-photo-src.ts). Nothing else uses blob: images.
      imgSrc: ["'self'", "data:", "blob:"],
      connectSrc: ["'self'"],
      fontSrc: ["'self'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'none'"],
      baseUri: ["'self'"],       // stop an injected <base> retargeting relative URLs
      formAction: ["'self'"],    // stop an injected form exfiltrating to another origin
    },
  },
  // F-11: `preload` asks the browser-vendor HSTS preload list to hard-pin this
  // host. That list only accepts public registrable domains — this deployment is
  // a LAN host / localhost, so the flag can never be honoured and advertising it
  // is noise that misleads a reviewer. Keep the 1-year max-age, drop the claim.
  strictTransportSecurity: {
    maxAge: 31536000,        // 1 year in seconds
    includeSubDomains: true,
  },
  // F-12: two headers stated different framing rules — CSP said frame-ancestors
  // 'none' while helmet's default X-Frame-Options said SAMEORIGIN. Modern
  // browsers prefer frame-ancestors, but a reviewer reading the headers saw a
  // contradiction. Align X-Frame-Options with the CSP rather than leave both.
  xFrameOptions: { action: 'deny' },
});
// Permissions-Policy — restrict browser feature APIs (audit S-10)
app.addHook('onSend', async (_req, reply, payload) => {
  reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  return payload;
});
// History: global limit was 500/min, raised to 5000/min 2026-07-03 (tablet SWR
// bursts hit 500 → 429s read as "offline" → retry storm → WebView OOM).
// DEP-5 (security assessment 2026-08-17): key on the /64 for IPv6 so an
// attacker rotating the host portion of their prefix cannot mint a fresh
// budget per request. IPv4 stays exact. See lib/rate-limit-key.ts.
// 2026-10-10 (operator decision): NO global limit and no per-route limits,
// EXCEPT the three password endpoints (/api/auth/login, /verify,
// /change-password), which keep their own `config.rateLimit`. `global: false`
// makes the plugin enforce only routes that declare one. Those three are the
// only brake on guessing the SUPER_ADMIN password — it is exempt from account
// lockout — so do not remove them without that decision being made again.
// 2026-12-10 (operator, G-03): a fourth, the public employee lookup
// (GET /api/admin-requests/user-lookup, 10/min), against harvesting names.
// 2026-12-16 (operator "b", WAPT-21): a fifth, the profile-photo upload
// (POST /api/uploads/photo, 30/hour per signed-in ACCOUNT), against filling the
// disk.
await app.register(rateLimit, {
  global: false,
  keyGenerator: rateLimitKeyGenerator,
});
await app.register(multipart, {
  // The one upload limit, MAX_FILE_SIZE (default 5 MB), plus the form-part limits
  // (SEC-16: one file, at most 10 fields of 16 KB). lib/upload-limits.ts.
  limits: { ...MULTIPART_LIMITS },
});

// Serve uploaded files. UPLOADS_ROOT honors UPLOAD_DIR (customer install points
// it at C:\ProgramData\DigiLog\uploads) — must match the photo writer in
// modules/uploads/routes.ts or served photos 404.
// INF-08: images only (lib/web-static-options.ts).
await app.register(fastifyStatic, uploadsStaticOptions(UPLOADS_ROOT));

// Plugins
await app.register(authPlugin);
await app.register(rbacPlugin);

// Rate limiter for error notifications (max 1 per minute)
let lastErrorNotification = 0;

// Global error handler: lib/error-handler.ts, the same function the e2e harness
// installs (A-05). Only the reaction to a genuine internal error lives here.
app.setErrorHandler(buildErrorHandler({
  log: app.log,
  exposeInternalMessage: process.env.NODE_ENV === 'development',
  // Dispatch SYSTEM_ERROR notification (fire-and-forget, rate-limited to 1 per minute)
  onInternalError: (err, _req) => {
    const now = Date.now();
    if (now - lastErrorNotification > 60000) {
      lastErrorNotification = now;
      dispatchNotification({
        eventType: 'SYSTEM_ERROR',
        context: {},
        // LOG-01: no error text and no query string go out by e-mail / SMS; a request id does.
        variables: systemErrorNoticeVariables(err, _req),
      }).catch((dispatchErr) => {
        // Log but do not rethrow — rethrowing would re-enter the error handler
        // and cause an infinite loop (the SYSTEM_ERROR notification itself
        // failing would generate another SYSTEM_ERROR notification).
        app.log.warn(
          { err: dispatchErr, originalErrType: err.constructor?.name ?? 'Error', reqId: _req.id, url: _req.url },
          'Failed to dispatch SYSTEM_ERROR notification — original error is still returned to the caller.',
        );
      });
    }
  },
}));

// Request tracking hook for system health metrics
app.addHook('onRequest', (_req, _reply, done) => {
  trackRequest();
  done();
});

// ─── Log types 3 + 7: one HTTP line per request, security lines for denials ───
// The onSend + onResponse hooks live in lib/request-logging.ts (moved 2026-10-22
// so they can be tested against the lines they write).
registerRequestLogging(app);

// (operation-tracer onResponse/onError hooks removed — see import comment above)

// Health check
// Job-runner state, reported by /api/health. Set once at boot (below). Without
// this the runner could die at startup and the API still reported itself
// healthy, so the notification / PM-overdue / password-expiry / session sweeps
// stopped with nothing to notice it — the session sweep writes the LOGOUT audit
// rows, so its silent death is a §11 gap.
let jobRunnerStatus: 'starting' | 'running' | 'failed' = 'starting';
// The in-process node-cron jobs live in lib/background-jobs.ts (stopped on graceful shutdown).

app.get('/api/health', {
  schema: {
    tags: ['Health'],
    summary: 'Health check',
    description: 'Returns API health status',
    security: [],
    response: {
      200: {
        type: 'object',
        properties: {
          status: { type: 'string', example: 'ok' },
          timestamp: { type: 'string', format: 'date-time' },
          // `db` was already being returned by the handler but was silently
          // dropped by fast-json-stringify because it wasn't declared here.
          db: { type: 'string', example: 'connected' },
          jobRunner: { type: 'string', example: 'running' },
          // Identity of this install (served cert's authorityKeyIdentifier). The
          // tablet uses it to rediscover the server after a DHCP address change
          // without switching to another DigiLog install. lib/server-id.ts.
          serverId: { type: 'string', nullable: true },
        },
      },
    },
  },
}, async (_req, reply) => {
  // F-03 (2026-12-02): probed on a connection of its OWN (lib/health-db.ts), not
  // the app's pool - a saturated pool made this wait up to 10 s while tablets give
  // up at 5 s and go offline. Never cached: a down database is reported down.
  const { probeDatabase } = await import('./lib/health-db.js');
  if (await probeDatabase()) {
    // Deliberately still 200 when the job runner is down: the HTTP surface is
    // fine, and the tablet treats a non-2xx /api/health as "server unreachable"
    // (apps/web/src/lib/connectivity.ts probeServer) — a 503 here would flip
    // every tablet into offline mode over a background-job fault.
    return { status: 'ok', db: 'connected', jobRunner: jobRunnerStatus, serverId: SERVER_ID };
  }
  return reply.code(503 as any).send({ status: 'error', db: 'disconnected' });
});

// Auto-discover config module definitions
await discoverAndRegisterConfigs();

// Routes
// Reject any date range whose end precedes its start, on every route.
//
// The UI stopped allowing it (components/ui/date-range-filter.tsx), but the API
// answered `from > to` with an empty list — a silent wrong answer that reads as
// "no matching records". One global hook rather than a check in each of the 13
// range-accepting endpoints, so routes added later are covered by default.
// Registered HERE, before the route plugins, because a Fastify hook only applies
// to routes registered after it.
app.addHook('preHandler', dateRangeGuard);
// At most 5,000 items in any list of a request body (SEC-15, operator 2026-12-14), checked before validation,
// permission and password. Global for the same reason: a route added later is covered by default.
app.addHook('preValidation', listSizeGuard);

await app.register(authRoutes, { prefix: '/api/auth' });
await app.register(userRoutes, { prefix: '/api/users' });
await app.register(configRoutes, { prefix: '/api/config' });
await app.register(dynamicConfigRoutes, { prefix: '/api/config' });
await app.register(auditRoutes, { prefix: '/api/audit' });
await app.register(uploadRoutes, { prefix: '/api/uploads' });
await app.register(notificationRoutes, { prefix: '/api/notifications' });
await app.register(roleRoutes, { prefix: '/api/roles' });
await app.register(backupRoutes, { prefix: '/api/backup' });
await app.register(assetRoutes, { prefix: '/api/assets' });

// (Data-ingestion / MQTT / transport routes were removed in Phase 7.)




await app.register(helpRoutes, { prefix: '/api/help' });
await app.register(systemHealthRoutes, { prefix: '/api/system-health' });
// Services page (2026-12-04): background jobs + FMS Windows services / tasks. SUPER_ADMIN only.
await app.register(servicesRoutes, { prefix: '/api/services' });

await app.register(notificationDeliveryRoutes, { prefix: '/api/notification-settings' });
await app.register(userGroupRoutes, { prefix: '/api/user-groups' });
await app.register(notificationRulesRoutes, { prefix: '/api/notification-rules' });

// Admin + assignment routes
await app.register(superAdminRoutes, { prefix: "/api/super-admin" });
await app.register(reportReviewRoutes, { prefix: "/api/report-reviews" });
await app.register(stageApprovalRoutes, { prefix: "/api/stage-approvals" });
await app.register(debugTraceRoutes, { prefix: "/api/debug/traces" });
await app.register(ldapRoutes, { prefix: "/api/ldap" });
await app.register(dashboardRoutes, { prefix: "/api/dashboards" });
await app.register(cleaningProfileRoutes, { prefix: '/api/filter-cleaning-profiles' });await app.register(checklistProfileRoutes, { prefix: '/api/checklist-profiles' });await app.register(filterProfileRoutes, { prefix: '/api/filter-profiles' });
await app.register(pmScheduleRoutes, { prefix: '/api/pm-schedules' });await app.register(pmExecutionRoutes, { prefix: '/api/pm-executions' });await app.register(filterOperationsRoutes, { prefix: '/api/filters' });await app.register(filterEventsRoutes, { prefix: '/api/filters' });
await app.register(equipmentGroupRoutes, { prefix: '/api/equipment-groups' });
await app.register(replacementScheduleRoutes, { prefix: '/api/replacement-schedules' });
await app.register(syncRoutes, { prefix: '/api/sync' });
await app.register(deploymentCheckRoutes, { prefix: '/api/deployment-check' });
await app.register(adminRequestRoutes, { prefix: '/api/admin-requests' });
await app.register(blockChangeRoutes, { prefix: '/api/block-change-requests' });
// FCR — Filter Cleaning Request (2026-12-01, tasks/AHU-ONOFF-AND-FCR-PLAN.md).
await app.register(fcrRoutes, { prefix: '/api/fcr' });
// AHU ON/OFF requests + the running map (2026-12-01, tasks/AHU-ONOFF-AND-FCR-PLAN.md).
await app.register(ahuStateRoutes, { prefix: '/api/ahu-state' });
await app.register(hierarchyRoutes, { prefix: '/api/hierarchy' });


// ─── M1: serve the built web UI from the API (single-process bundle) ─────────
// Behind SERVE_WEB so the normal dev loop (Vite on :5175) is unaffected. When
// enabled, the API serves apps/web/dist at '/', with an SPA fallback to
// index.html for client-side (React Router) routes. This is what the packaged
// Setup.exe uses at runtime — no Vite, one `node dist/app.js` process.
// Override the build location with WEB_DIST_DIR (the installer stages it under
// the program dir). See tasks/EXE-PACKAGING-PLAN.md §5.
if (process.env.SERVE_WEB === 'true') {
  const webDir = process.env.WEB_DIST_DIR
    ? path.resolve(process.env.WEB_DIST_DIR)
    : path.resolve(__dirname, '../../web/dist');

  if (!fs.existsSync(path.join(webDir, 'index.html'))) {
    app.log.warn(
      `SERVE_WEB=true but no web build found at ${webDir} ` +
      `(run 'vite build' or set WEB_DIST_DIR). The UI will not be served.`,
    );
  } else {
    // Second @fastify/static instance — this one OWNS reply.sendFile (the
    // uploads instance above set decorateReply:false precisely so this can).
    // G-06: never a source map (lib/web-static-options.ts).
    await app.register(fastifyStatic, webStaticOptions(webDir));

    // SPA fallback: a GET that didn't match an API/docs/uploads/health route and
    // isn't a real static file returns index.html so React Router can resolve
    // the client-side path. Anything else gets a clean JSON 404 (API contract
    // preserved — unknown /api routes must NOT receive HTML).
    app.setNotFoundHandler((req, reply) => {
      const isServerRoute =
        req.url.startsWith('/api') ||
        req.url.startsWith('/uploads') ||
        // Only a server route while the docs are actually served; otherwise
        // /docs must fall through to the SPA like any other unknown path so it
        // stays indistinguishable. See the matching gate in plugins/auth.ts.
        (isApiDocsEnabled() && req.url.startsWith('/docs')) ||
        req.url.startsWith('/health');
      const wantsHtml = (req.headers.accept ?? '').includes('text/html');
      if (req.method === 'GET' && !isServerRoute && wantsHtml) {
        return reply.sendFile('index.html');
      }
      return reply.code(404).send({
        error: 'NOT_FOUND',
        message: `Route ${req.method}:${req.url} not found`,
      });
    });

    app.log.info(`SERVE_WEB enabled — serving web UI from ${webDir}`);
  }
}

// Start
const port = parseInt(process.env.PORT ?? '3000', 10);
try {
  await app.listen({ port, host: '0.0.0.0' });
  const proto = httpsOptions ? 'https' : 'http';
  app.log.info(`DigiLog API running on ${proto}://localhost:${port}`);

  // ─── Log type 2: what this process actually resolved at boot ──────────────
  //
  // The point of these lines is that "it isn't working" is usually a config
  // question — wrong port, TLS off, the tablet's origin not in ALLOWED_ORIGINS,
  // uploads pointing somewhere the installer didn't create. Printing the
  // RESOLVED values (not the env vars) means the log answers that without
  // anyone opening digilog.env.
  app.log.info(
    {
      port,
      protocol: proto,
      nodeEnv: process.env.NODE_ENV ?? 'development',
      nodeVersion: process.version,
      pid: process.pid,
      trustProxy,
      tlsCert: httpsOptions ? tlsCertPath : 'disabled',
      allowedOrigins: corsOrigins ?? '(defaults)',
      uploadsDir: UPLOADS_ROOT,
      serveWeb: process.env.SERVE_WEB === 'true',
      apiDocs: isApiDocsEnabled(),
    },
    'Startup configuration',
  );
  // A warn line also lands in logs/app/error/, so collect-logs shows it.
  const servedCert = servedCertificateInfo();
  if (servedCert && servedCert.daysLeft <= CERTIFICATE_WARN_DAYS) {
    app.log.warn(
      { subject: servedCert.subject, validTo: servedCert.validTo, daysLeft: servedCert.daysLeft },
      servedCert.daysLeft < 0
        ? 'The HTTPS certificate has EXPIRED - browsers and tablets refuse this server. Start menu: FMS > Change SSL certificate.'
        : `The HTTPS certificate expires in ${servedCert.daysLeft} day(s). Start menu: FMS > Change SSL certificate.`,
    );
  }

  // Probe + record the DB connection at boot (log type 4). Non-fatal: DigiLogDB
  // and DigiLogAPI start together and the API must be able to come up and retry.
  const { logDatabaseConnection } = await import('./lib/prisma.js');
  await logDatabaseConnection();

  if (fileLogging.enabled) {
    const size = await logDirSizeBytes();
    app.log.info(
      { logDir: LOG_PATHS.app, retentionDays: retentionDays(), currentSize: formatBytes(size) },
      `Logging to ${LOG_PATHS.app} — keeping ${retentionDays()} days per channel`,
    );
  } else {
    app.log.warn(
      { logDir: LOG_PATHS.app, reason: fileLogging.error },
      'File logging is DISABLED — console output only',
    );
  }
  // API-15: state the real token ceiling at boot. The Session Settings page
  // can show a larger 'Session Duration'; this is what actually applies.
  app.log.info(`JWT lifetime ceiling: ${JWT_MAX_EXPIRY_HOURS}h (JWT_EXPIRY_HOURS)`);
  if (isApiDocsEnabled()) {
    app.log.info(`Swagger UI: ${proto}://localhost:${port}/docs`);
  }

  // In-process scheduler (node-cron). Runs inside this Node process — no
  // Postgres job queue and no OS/Windows cron. Each tick runs a sweep guarded so
  // it can't overlap itself (mirrors the old `max=1`) and swallows nothing (a
  // failure is logged, per CLAUDE.md). Cron fields use the server's LOCAL time
  // (set process.env.TZ to change). Missed runs while the process is down are
  // NOT backfilled — same as the old `fill=0s`.
  try {
    // Log type 6 — background work goes to its own file, so "did the nightly
    // job run?" is one short file rather than a search through request traffic.
    // Since 2026-12-04 the jobs live in lib/background-jobs.ts (one registry: the
    // in-flight guard, last run / result / next run, and the STOPPED switch the
    // Services page sets). Same jobs, same times, same order as before.
    const servicesLog = getLogger('cron', 'services');

    // ─── Retention: keep the newest N days per channel ────────────────────────
    //
    // Runs at BOOT and daily at 00:05. Both are needed:
    //   - boot covers the machine that is powered off overnight, where the
    //     00:05 tick never fires while the process is alive. Without it, logs
    //     would accumulate forever on exactly the deployment we ship to.
    //   - the daily tick covers the server that stays up for months.
    // pino-roll's own `limit` does neither reliably — see lib/log-retention.ts.
    const pruneLogs = async () => {
      const r = await pruneAllLogs();
      if (r.errors.length > 0) {
        servicesLog.warn(
          { deleted: r.deleted, failed: r.errors.length, firstError: r.errors[0]?.message },
          `Log retention: deleted ${r.deleted} file(s), ${r.errors.length} could not be removed`,
        );
      }
      return {
        deletedFiles: r.deleted,
        removedDates: r.removedDates,
        keptDays: retentionDays(),
      };
    };
    // PM scheduling switched off is not a failed sweep (2026-12-02): checkPmEnabled
    // throws PM_DISABLED, which logged "pm_overdue_check FAILED" into logs/app/error
    // every night on a site without PM - and now at every boot too.
    const pmOverdueSweep = async () => {
      try {
        return await sweepOverdueDeviations();
      } catch (e) {
        if ((e as { code?: unknown })?.code === 'PM_DISABLED') return { skipped: 'PM scheduling is not enabled' };
        throw e;
      }
    };
    registerJob('log_retention', pruneLogs, fileLogging.enabled ? undefined : 'File logging is off on this server');
    registerJob('session_sweep', sweepExpiredSessions);
    registerJob('password_expiry_check', sweepPasswordExpiryNotifications);
    registerJob('pm_overdue_check', pmOverdueSweep);
    // M55 (QA 2026-10-19): remove profile-photo files nothing references (replaced
    // or never-saved uploads). Only generator-named files older than 24 h.
    // + large backup uploads nobody restored (2026-12-17, DECISIONS #91): same kind of clean-up, same 24 h.
    registerJob('photo_orphan_sweep', async () => ({ photos: await sweepOrphanPhotos(), largeBackupUploads: await sweepLargeUploads() }));
    // DB-12 (security audit 2026-12-10): counts history rows that point to a missing record; changes nothing.
    registerJob('history_reference_check', runHistoryReferenceCheck);
    // WAPT-46 (DECISIONS #106): the whole audit trail, the Verify Chain rule; the Super Admin dashboard warns.
    registerJob('audit_chain_check', runNightlyChainCheck);
    registerJob('notification_retry_recovery', failStrandedRetries);
    registerJob('stage_approval_orphans', supersedeExistingOrphans);
    registerJob('removed_guest_audit_purge', purgeRemovedGuestAuditRecords);
    registerJob('config_secret_scramble', () => scrambleStoredSecrets('start-up'));
    registerJob('typed_text_restore', restoreEscapedTypedText);

    // Log retention runs at BOOT and daily at 00:05 (see pruneLogs above).
    if (fileLogging.enabled) await runJob('log_retention', 'start-up');
    // C-11 (QA 2026-10-19): once at boot — close notification retries a dead
    // process left RETRYING (their timers died with it). Not a recurring job.
    await runJob('notification_retry_recovery', 'start-up');
    // 2026-12-02: stage approvals whose cycle ended before the cycle-ending
    // writes closed them themselves (stage-approvals/supersede.ts). The queue GET
    // writes nothing now. Once at boot; per row, idempotent.
    await runJob('stage_approval_orphans', 'start-up');
    // 2026-12-03: the removed "Guest filter cleaning request" feature's audit records are deleted ONCE, with a
    // chained AUDIT_RECORDS_BULK_DELETED record, when migration 20261203120000 left its marker (operator
    // decision; modules/audit/purge-removed-guest-records.ts). No marker = nothing to do.
    await runJob('removed_guest_audit_purge', 'start-up');
    // DB-10 (security audit 2026-12-10): stored e-mail / SMS / directory passwords still in plain text (an older
    // install, a restored older backup) are scrambled with this server's CONFIG_SECRET_KEY, with one audit row.
    // Nothing to do = nothing written. Without a key (development only) it only warns.
    await runJob('config_secret_scramble', 'start-up');
    // DECISIONS #83 (2026-12-15): ONCE, when migration 20261215100000 left its marker, the text still in use that the
    // removed HTML cleaner saved as &amp; / &lt; / &gt; is put back as typed, with one TYPED_TEXT_RESTORED row
    // (lib/typed-text-restore.ts; operator: "yes correct the Granules rows at next upgrade"). No marker = nothing.
    await runJob('typed_text_restore', 'start-up');

    // session_sweep */5 min, password_expiry_check 00:00, pm_overdue_check 03:00,
    // log_retention 00:05, photo_orphan_sweep 00:10, history_reference_check 00:15, audit_chain_check 02:30
    // (BACKGROUND_JOB_DEFS).
    scheduleBackgroundJobs();
    // F-25 (2026-12-02): password_expiry_check and pm_overdue_check also run once at
    // BOOT, like log_retention - on a PC that is off at 00:00 / 03:00 they otherwise
    // never run (deviations never opened, expiry warnings never sent). Safe to
    // repeat: a deviation is unique per PM visit (pm-deviations.ts, P2002) and its
    // notice goes out only when it is opened; an expiry warning is one per user per
    // calendar day and the expired notice one per password change
    // (password-expiry-sweep.ts checks for an existing notification first), so five
    // restarts in a day send one warning. runJob's in-flight guard keeps a boot run
    // and a cron tick from overlapping. NOT awaited: a slow sweep must not hold up
    // serving after a restart. A STOPPED job is skipped here too.
    // history_reference_check (DB-12, 2026-12-11) runs at boot too, so the dashboard has a result after a restart.
    for (const id of ['password_expiry_check', 'pm_overdue_check', 'history_reference_check'] as const) {
      runJob(id, 'start-up').catch((e) => servicesLog.error({ job: id, err: e }, `${id} boot run FAILED`));
    }
    // WAPT-46 (DECISIONS #106): the audit trail check walks the whole trail (minutes at a year of data), so at boot it
    // runs only when its kept result is missing, more than a day old, or no longer about this trail (a restore by the
    // server tool, which runs with the API stopped). Not awaited, like the runs above; a STOPPED job is skipped.
    chainCheckDueAtStart()
      .catch(() => true) // cannot read the last result: check
      .then((due) => (due ? runJob('audit_chain_check', 'start-up') : undefined))
      .catch((e) => servicesLog.error({ job: 'audit_chain_check', err: e }, 'audit_chain_check boot run FAILED'));

    jobRunnerStatus = 'running';
    servicesLog.info(
      { jobs: ['session_sweep (*/5m)', 'password_expiry_check (00:00 + boot)', 'pm_overdue_check (03:00 + boot)', 'log_retention (00:05 + boot)', 'photo_orphan_sweep (00:10)', 'history_reference_check (00:15 + boot)', 'audit_chain_check (02:30 + boot when due)'] },
      'in-process node-cron scheduler started',
    );
  } catch (runnerErr) {
    // Not fatal — the HTTP surface is still usable. But every scheduled job (the
    // PM-overdue sweep, password-expiry warnings, the LOGOUT-writing session
    // sweep) is dead until this is fixed. /api/health reports `jobRunner`.
    jobRunnerStatus = 'failed';
    app.log.error(
      { err: runnerErr },
      'node-cron scheduler FAILED to start — scheduled jobs (PM overdue, password expiry, session sweep) will not run. Server continuing.',
    );
  }
} catch (err) {
  // The server could not bind. This is the "application not starting" case the
  // logs exist for — flush before exiting or the reason never reaches disk.
  app.log.fatal({ err, port }, `FAILED TO START — could not listen on port ${port}`);
  flushLogs();
  process.exit(1);
}

// ─── Crash capture (log type 2) ──────────────────────────────────────────────
//
// Without these, a crash leaves NOTHING in the app log — the process is gone
// before any handler runs, and the operator sees only that the service
// restarted. flushSync is essential here: the default buffered write would lose
// the very line that explains the crash.
process.on('uncaughtException', (err) => {
  app.log.fatal({ err }, 'UNCAUGHT EXCEPTION — process is exiting');
  flushLogs();
  process.exit(1);
});
process.on('unhandledRejection', (reason) => {
  app.log.fatal(
    { err: reason instanceof Error ? reason : new Error(String(reason)) },
    'UNHANDLED PROMISE REJECTION — process is exiting',
  );
  flushLogs();
  // EXIT, do not swallow. Node's default since v15 is
  // `--unhandled-rejections=throw`, so before this handler existed an unhandled
  // rejection already killed the process and WinSW restarted it clean
  // (onfailure restart, 10s). Merely REGISTERING a handler suppresses that
  // default — the process would limp on in whatever broken state produced the
  // rejection. Changing crash semantics is not a logging task's business, so we
  // add the evidence and keep the old outcome.
  process.exit(1);
});

// Graceful shutdown
const shutdown = async (signal: string) => {
  app.log.info(`Received ${signal}, shutting down gracefully...`);
  const shutdownTimeout = setTimeout(() => {
    // A hung shutdown is a real fault (an open handle, a stuck DB call) and the
    // service manager will just restart us — so this must land on disk, not
    // only on a console nobody is watching. flushLogs() before exit is what
    // makes that true.
    app.log.fatal({ signal }, 'Shutdown timed out after 15s — forcing exit');
    flushLogs();
    process.exit(1);
  }, 15000);
  shutdownTimeout.unref();

  try {
    // Stop the in-process node-cron schedules (lib/background-jobs.ts).
    await stopBackgroundJobSchedules((cErr) => app.log.error({ err: cErr }, 'Shutdown: stopping a cron task failed'));

    await app.close();
    // Close the DB pool explicitly and record it. Without this line the database
    // log shows a connect with no matching disconnect, so a clean stop and a
    // process that was killed look identical in the file.
    const { disconnectDatabase } = await import('./lib/prisma.js');
    await disconnectDatabase();
    // The health probe's own connection (2026-12-02, lib/health-db.ts).
    const { disconnectHealthDatabase } = await import('./lib/health-db.js');
    await disconnectHealthDatabase();
    app.log.info(`Shutdown complete (${signal})`);
  } catch (err) {
    app.log.error(err as Error, 'Error during shutdown');
  }
  // Last act: push every buffered line to disk. Without this the shutdown lines
  // themselves — the record of WHY the service stopped — are lost.
  flushLogs();
  process.exit(0);
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
