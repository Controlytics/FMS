import { type FastifyPluginAsync } from 'fastify';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { prisma } from '../../lib/prisma.js';
import { UPLOADS_ROOT } from '../../lib/uploads-dir.js';
import { getReauthHealth } from '../../lib/reauth-check.js';
import { getLogger } from '../../lib/logger.js';
import { isPublishedExampleSecret } from '../../lib/example-secrets.js';
// TimescaleDB + MQTT checks removed with data-ingestion removal.

const deployLog = getLogger('deployment-check', 'application');

/**
 * A failed probe's raw error text (driver / fs messages carry host paths, table
 * names, connection details) goes to the server error log ONLY; the response
 * carries a fixed, coded detail (A-04, 2026-10-21 - only AppError messages may
 * reach a client). Check names and PASS/WARN/FAIL statuses are unchanged.
 */
function failDetail(code: string, what: string, err: unknown, context: string): string {
  deployLog.error({ err, code, check: context }, `Deployment check: ${what}`);
  return `${code}: ${what}. Details are in the server error log.`;
}
// Phase 4 (2026-05-01): Redis fully retired from this codebase. The internal
// pub/sub bus + RPC TTL cache moved in-process. ioredis dependency dropped.

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ── Types ─────────────────────────────────────────────────────────────
interface SubCheck {
  name: string;
  status: 'PASS' | 'FAIL' | 'WARN';
  expected?: string;
  found?: string;
  message?: string;
}

interface CheckResult {
  category: string;
  name: string;
  status: 'PASS' | 'FAIL' | 'WARN' | 'SKIPPED';
  duration_ms: number;
  details?: string;
  subChecks: SubCheck[];
}

// ── Helper ────────────────────────────────────────────────────────────
async function runCheck(
  category: string,
  name: string,
  fn: () => Promise<SubCheck[]>,
): Promise<CheckResult> {
  const start = Date.now();
  try {
    const subChecks = await fn();
    const hasFail = subChecks.some((s) => s.status === 'FAIL');
    const hasWarn = subChecks.some((s) => s.status === 'WARN');
    return {
      category,
      name,
      status: hasFail ? 'FAIL' : hasWarn ? 'WARN' : 'PASS',
      duration_ms: Date.now() - start,
      subChecks,
    };
  } catch (err) {
    const detail = failDetail('CHECK_FAILED', 'the check could not complete', err, `${category}/${name}`);
    return {
      category,
      name,
      status: 'FAIL',
      duration_ms: Date.now() - start,
      details: detail,
      subChecks: [{ name: 'connection', status: 'FAIL', message: detail }],
    };
  }
}

// ── Check 1: PostgreSQL ───────────────────────────────────────────────
async function checkPostgresql(): Promise<SubCheck[]> {
  const checks: SubCheck[] = [];

  // Connection
  try {
    await prisma.$queryRaw`SELECT 1`;
    checks.push({ name: 'connection', status: 'PASS', message: 'Connected' });
  } catch (e) {
    checks.push({ name: 'connection', status: 'FAIL', message: failDetail('DB_UNREACHABLE', 'the database could not be reached', e, 'database/connection') });
    return checks;
  }

  // Migrations
  try {
    const pending = await prisma.$queryRaw<any[]>`
      SELECT "migration_name" FROM "_prisma_migrations"
      WHERE "finished_at" IS NULL AND "rolled_back_at" IS NULL
    `;
    checks.push(
      pending.length === 0
        ? { name: 'migrations', status: 'PASS', message: 'All applied' }
        : { name: 'migrations', status: 'FAIL', expected: '0 pending', found: `${pending.length} pending`, message: pending.map((m: any) => m.migration_name).join(', ') },
    );
  } catch {
    checks.push({ name: 'migrations', status: 'WARN', message: 'Could not query migrations table' });
  }

  // Roles
  const roleCount = await prisma.role.count();
  checks.push(
    roleCount >= 6
      ? { name: 'roles', status: 'PASS', expected: '>=6', found: String(roleCount) }
      : { name: 'roles', status: 'FAIL', expected: '>=6', found: String(roleCount), message: 'Run: npx prisma db seed' },
  );

  // Superadmin
  const admin = await prisma.user.findFirst({ where: { username: 'superadmin' } });
  checks.push(
    admin
      ? { name: 'superadmin_user', status: 'PASS', message: `Status: ${admin.status}` }
      : { name: 'superadmin_user', status: 'FAIL', message: 'Run: npx prisma db seed' },
  );

  // System configs
  const configCount = await prisma.systemConfig.count();
  checks.push(
    configCount >= 4
      ? { name: 'system_configs', status: 'PASS', expected: '>=4', found: String(configCount) }
      : { name: 'system_configs', status: 'FAIL', expected: '>=4', found: String(configCount), message: 'Run: npx prisma db seed' },
  );

  // Help articles
  const helpCount = await prisma.helpArticle.count();
  checks.push(
    helpCount >= 38
      ? { name: 'help_articles', status: 'PASS', expected: '>=38', found: String(helpCount) }
      : { name: 'help_articles', status: 'WARN', expected: '>=38', found: String(helpCount), message: 'Run: npx prisma db seed' },
  );

  // (ingestion_system_config check removed with data-ingestion removal.)

  return checks;
}

// (TimescaleDB + Redis + MQTT checks removed with data-ingestion removal.)

// ── Check 5: Prisma Models ────────────────────────────────────────────
async function checkPrismaModels(): Promise<SubCheck[]> {
  const checks: SubCheck[] = [];

  // Client generated
  checks.push({ name: 'client_generated', status: 'PASS', message: 'Prisma client loaded' });

  // Key model access
  const models = [
    { name: 'User', fn: () => prisma.user.count() },
    { name: 'Role', fn: () => prisma.role.count() },
    { name: 'AssetTemplate', fn: () => prisma.assetTemplate.count() },
    { name: 'SystemConfig', fn: () => prisma.systemConfig.count() },
    { name: 'FilterCleaningProfile', fn: () => prisma.filterCleaningProfile.count() },
    { name: 'ChecklistProfile', fn: () => prisma.checklistProfile.count() },
    { name: 'Notification', fn: () => prisma.notification.count() },
  ];

  for (const m of models) {
    try {
      const count = await m.fn();
      checks.push({ name: `model_${m.name}`, status: 'PASS', found: String(count) });
    } catch (e) {
      checks.push({ name: `model_${m.name}`, status: 'FAIL', message: failDetail('MODEL_QUERY_FAILED', 'the table could not be read', e, `model/${m.name}`) });
    }
  }

  return checks;
}

// ── Check 6: API Routes ──────────────────────────────────────────────
function checkApiRoutes(app: any): SubCheck[] {
  const checks: SubCheck[] = [];
  const routeTree = app.printRoutes({ commonPrefix: false });

  const criticalPrefixes = [
    '/api/auth', '/api/users', '/api/config', '/api/roles',
    '/api/audit', '/api/assets', '/api/system-health',
    // '/api/data' removed 2026-07-03 — the data-ingestion module was deleted in
    // Phase 7, so asserting it here made this check permanently FAIL.
    '/api/filters', '/api/help', '/api/notifications',
    '/api/filter-cleaning-profiles', '/api/pm-schedules',
  ];

  for (const prefix of criticalPrefixes) {
    checks.push(
      routeTree.includes(prefix)
        ? { name: prefix, status: 'PASS' }
        : { name: prefix, status: 'FAIL', message: `Route prefix not found. Check import in app.ts` },
    );
  }

  return checks;
}

// ── Check 7: Auth ─────────────────────────────────────────────────────
async function checkAuth(): Promise<SubCheck[]> {
  const checks: SubCheck[] = [];
  const admin = await prisma.user.findFirst({
    where: { username: 'superadmin' },
  });

  if (!admin) {
    return [{ name: 'superadmin', status: 'FAIL', message: 'User not found. Run: npx prisma db seed' }];
  }

  checks.push(
    admin.status === 'ENABLED'
      ? { name: 'status', status: 'PASS', found: 'ENABLED' }
      : { name: 'status', status: 'FAIL', expected: 'ENABLED', found: admin.status },
  );

  // 2026-12-02: a lock is the LOCKED status, not a time — a lock never expires
  // (applyFailedPasswordAttempt writes no lockoutUntil any more), so judging it
  // by `lockoutUntil > now` would read a lock as cleared, and a stale value
  // left by an older lock as a lock. No end time to print.
  checks.push(
    admin.status !== 'LOCKED'
      ? { name: 'not_locked', status: 'PASS' }
      : { name: 'not_locked', status: 'FAIL', message: 'Account is locked' },
  );

  checks.push(
    admin.role === 'SUPER_ADMIN'
      ? { name: 'role', status: 'PASS', found: 'SUPER_ADMIN' }
      : { name: 'role', status: 'FAIL', expected: 'SUPER_ADMIN', found: admin.role ?? 'none' },
  );

  return checks;
}

// ── Check 8: Frontend ─────────────────────────────────────────────────
function checkFrontend(): SubCheck[] {
  const checks: SubCheck[] = [];
  const distDir = path.resolve(__dirname, '..', '..', '..', '..', 'web', 'dist');

  if (!fs.existsSync(distDir)) {
    return [{ name: 'dist_directory', status: 'FAIL', message: `Not found: ${distDir}. Run: cd apps/web && npx vite build` }];
  }
  checks.push({ name: 'dist_directory', status: 'PASS' });

  const indexHtml = path.join(distDir, 'index.html');
  checks.push(
    fs.existsSync(indexHtml)
      ? { name: 'index_html', status: 'PASS' }
      : { name: 'index_html', status: 'FAIL', message: 'index.html missing in dist/' },
  );

  const assetsDir = path.join(distDir, 'assets');
  if (fs.existsSync(assetsDir)) {
    const files = fs.readdirSync(assetsDir);
    checks.push(
      files.length > 0
        ? { name: 'assets', status: 'PASS', found: `${files.length} files` }
        : { name: 'assets', status: 'FAIL', message: 'assets/ directory is empty' },
    );
  } else {
    checks.push({ name: 'assets', status: 'FAIL', message: 'assets/ directory missing' });
  }

  return checks;
}

// ── Check 9: Filesystem ──────────────────────────────────────────────
function checkFilesystem(): SubCheck[] {
  const checks: SubCheck[] = [];
  const uploadsDir = UPLOADS_ROOT;  // honors UPLOAD_DIR (customer install)

  if (!fs.existsSync(uploadsDir)) {
    // Try to create it
    try {
      fs.mkdirSync(uploadsDir, { recursive: true });
      checks.push({ name: 'uploads_directory', status: 'PASS', message: 'Created' });
    } catch (e) {
      checks.push({ name: 'uploads_directory', status: 'FAIL', message: failDetail('UPLOADS_CREATE_FAILED', 'the uploads directory could not be created', e, 'filesystem/uploads') });
      return checks;
    }
  } else {
    checks.push({ name: 'uploads_directory', status: 'PASS' });
  }

  // Writable
  try {
    fs.accessSync(uploadsDir, fs.constants.W_OK);
    checks.push({ name: 'uploads_writable', status: 'PASS' });
  } catch {
    checks.push({ name: 'uploads_writable', status: 'FAIL', message: 'Directory not writable' });
  }

  // Sub-directories
  for (const sub of ['photos', 'binary']) {
    const subDir = path.join(uploadsDir, sub);
    if (!fs.existsSync(subDir)) {
      try {
        fs.mkdirSync(subDir, { recursive: true });
        checks.push({ name: `uploads/${sub}`, status: 'PASS', message: 'Created' });
      } catch {
        checks.push({ name: `uploads/${sub}`, status: 'WARN', message: 'Could not create' });
      }
    } else {
      checks.push({ name: `uploads/${sub}`, status: 'PASS' });
    }
  }

  return checks;
}

// ── Check 10: Environment ─────────────────────────────────────────────
export function checkEnvironment(): SubCheck[] {
  const checks: SubCheck[] = [];
  const isProd = process.env.NODE_ENV === 'production';

  // The signing secrets and the audit-chain key (INF-12, security audit 2026-12-10): JWT_SECRET alone was checked,
  // and only for the two dev needles, so the examples published in `.env.example` and the setup guide (long enough,
  // no needle) passed with publicly known values. Values are never shown, only whether each one is usable.
  const secrets: Array<{ key: string; requiredInDev: boolean }> = [
    { key: 'JWT_SECRET', requiredInDev: true },
    { key: 'VERIFICATION_TOKEN_SECRET', requiredInDev: false },
    { key: 'OFFLINE_REPLAY_SECRET', requiredInDev: false },
    // Without it the audit trail is chained with no key: anyone with database access can rewrite it and recompute
    // every checksum (SEC-17). Setup always writes one.
    { key: 'AUDIT_CHAIN_KEY', requiredInDev: false },
    // DB-10: without it the e-mail, SMS and directory passwords are stored in the database as typed. Setup always
    // writes one; an upgrade adds it.
    { key: 'CONFIG_SECRET_KEY', requiredInDev: false },
  ];
  for (const { key, requiredInDev } of secrets) {
    const value = (process.env[key] ?? '').trim();
    if (!value || value.length < 32) {
      const fail = isProd || requiredInDev;
      checks.push({ name: key, status: fail ? 'FAIL' : 'WARN', message: value ? 'Too short (<32 chars)' : 'Not set' });
    } else if (isPublishedExampleSecret(value)) {
      checks.push(
        isProd
          ? { name: key, status: 'FAIL', message: 'An example value published in the FMS repository, in production!' }
          : { name: key, status: 'WARN', message: 'An example value published in the FMS repository (refused in production)' },
      );
    } else if (value.includes('LOCAL_DEV') || value.includes('CHANGE_IN_PRODUCTION')) {
      checks.push(
        isProd
          ? { name: key, status: 'FAIL', message: 'Using default dev secret in production!' }
          : { name: key, status: 'WARN', message: 'Using default dev secret (ok for dev)' },
      );
    } else {
      checks.push({ name: key, status: 'PASS' });
    }
  }
  if ((process.env.AUDIT_CHAIN_KEY ?? '').trim() && !/^\d+$/.test((process.env.AUDIT_CHAIN_KEYED_FROM ?? '').trim())) {
    checks.push({
      name: 'AUDIT_CHAIN_KEYED_FROM', status: 'FAIL',
      message: 'Not set: the audit trail cannot say where its keyed part starts, so verify-chain cannot detect rows removed before it',
    });
  }

  // Required env vars (Phase 4: REDIS_HOST removed — Redis retired)
  const required: Array<{ key: string; warn?: boolean }> = [
    { key: 'DATABASE_URL' },
  ];

  for (const { key, warn } of required) {
    const val = process.env[key];
    checks.push(
      val
        ? { name: key, status: 'PASS', found: key === 'DATABASE_URL' ? '***set***' : val }
        : { name: key, status: warn ? 'WARN' : 'FAIL', message: 'Not set' },
    );
  }

  // Listen port. app.ts binds `process.env.PORT ?? '3000'` — PORT is the only
  // variable that moves the port. API_PORT is read by nothing (it survives in
  // .env, and this check used to validate it), so checking API_PORT reported
  // PASS on an install that listens somewhere else entirely and WARN on a
  // correct one — scripts/install.ps1 writes PORT, not API_PORT.
  const portVal = process.env.PORT;
  const apiPortVal = process.env.API_PORT;
  if (portVal) {
    checks.push({ name: 'PORT', status: 'PASS', found: portVal });
  } else if (apiPortVal) {
    checks.push({
      name: 'PORT',
      status: 'WARN',
      found: '3000',
      message: `Not set — listening on the 3000 default. API_PORT=${apiPortVal} is set but nothing reads it; use PORT instead.`,
    });
  } else {
    checks.push({ name: 'PORT', status: 'WARN', found: '3000', message: 'Not set — listening on the 3000 default' });
  }

  // CORS check. Reads what app.ts reads: ALLOWED_ORIGINS only (INF-12). This check used to fall back to a legacy
  // CORS_ORIGIN that nothing else reads, and called an unset value "will default to *": the app refuses to start in
  // production without it, and dev uses its localhost list.
  const origins = process.env.ALLOWED_ORIGINS ?? '';
  if (isProd && (origins.includes('localhost') || origins.includes('5175') || origins.includes('5173'))) {
    checks.push({ name: 'ALLOWED_ORIGINS', status: 'WARN', message: 'Contains localhost — update for production', found: origins });
  } else if (origins) {
    checks.push({ name: 'ALLOWED_ORIGINS', status: 'PASS', found: origins });
  } else {
    checks.push({
      name: 'ALLOWED_ORIGINS', status: isProd ? 'FAIL' : 'WARN',
      message: isProd ? 'Not set — the API refuses to start in production without it' : 'Not set — dev uses the localhost defaults',
    });
  }

  // NODE_ENV
  checks.push({ name: 'NODE_ENV', status: 'PASS', found: process.env.NODE_ENV ?? 'undefined' });

  checks.push(checkStrayEnvFiles());

  return checks;
}

/**
 * G-07 (security audit 2026-12-10, closed 2026-12-15): a `.env` file other than the
 * configured settings file. The service names its file (DOTENV_CONFIG_PATH =
 * digilog.env) and the shipped Prisma client records no .env path, but a `.env`
 * left beside the API is read by Prisma's own tools (the CLI looks next to the
 * schema), by a client generated where one existed, and by the API when it is
 * started by hand: its settings are ADDED to the configured ones without a word
 * (the audit turned Swagger on that way). The values are never read here; only
 * whether such a file exists. Setup never stages one (build-installer.ps1 refuses).
 */
export function checkStrayEnvFiles(opts: { cwd?: string; apiDir?: string; configured?: string | undefined } = {}): SubCheck {
  const cwd = opts.cwd ?? process.cwd();
  const apiDir = opts.apiDir ?? path.resolve(__dirname, '..', '..', '..');
  const configuredRaw = 'configured' in opts ? opts.configured : process.env.DOTENV_CONFIG_PATH;
  // What `import 'dotenv/config'` reads: the named file, else .env in the working folder.
  const configured = configuredRaw?.trim() ? path.resolve(cwd, configuredRaw.trim()) : path.resolve(cwd, '.env');
  const same = (a: string, b: string) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
  const candidates = [path.resolve(cwd, '.env'), path.join(apiDir, '.env'), path.join(apiDir, 'prisma', '.env')];
  const strays: string[] = [];
  for (const c of candidates) {
    if (same(c, configured) || strays.some((s) => same(s, c))) continue;
    if (fs.existsSync(c)) strays.push(c);
  }
  return strays.length === 0
    ? { name: 'stray_env_files', status: 'PASS', message: 'No .env file besides the configured settings file' }
    : {
        name: 'stray_env_files', status: 'WARN', found: strays.join('; '),
        message: 'A .env file that is not the configured settings file: Prisma, or the API started by hand, can add its settings to the configured ones. Move its settings into the configured file and delete it.',
      };
}

// ── Check 11: Role Permissions ────────────────────────────────────────
async function checkRolePermissions(): Promise<SubCheck[]> {
  const checks: SubCheck[] = [];
  // Role.permissions is a JSON array of permission-string entries (schema.prisma
  // model Role line 166 — `permissions Json @default("[]")`). The deployment
  // check verifies each role has at least the minimum number expected.
  const roles = await prisma.role.findMany({ select: { name: true, permissions: true } });

  const minimums: Record<string, number> = {
    SUPER_ADMIN: 50,
    ADMIN: 50,
    SUPERVISOR: 8,
    OPERATOR: 8,
  };

  for (const [roleName, minCount] of Object.entries(minimums)) {
    const role = roles.find((r) => r.name === roleName);
    if (!role) {
      checks.push({ name: roleName, status: 'FAIL', message: 'Role not found. Run: npx prisma db seed' });
      continue;
    }
    const privCount = (role.permissions as string[])?.length ?? 0;
    checks.push(
      privCount >= minCount
        ? { name: roleName, status: 'PASS', expected: `>=${minCount}`, found: String(privCount) }
        : { name: roleName, status: 'WARN', expected: `>=${minCount}`, found: String(privCount), message: 'Fewer privileges than expected' },
    );
  }

  return checks;
}

// ── Check 12: Config Entries ──────────────────────────────────────────
async function checkConfigEntries(): Promise<SubCheck[]> {
  const checks: SubCheck[] = [];
  // 'login-security' dropped 2026-12-02 with the setting (no longer seeded or read).
  const requiredKeys = ['password-policy', 'session', 'datetime'];

  const configs = await prisma.systemConfig.findMany({
    where: { configKey: { in: requiredKeys } },
    select: { configKey: true },
  });
  const foundKeys = configs.map((c) => c.configKey);

  for (const key of requiredKeys) {
    checks.push(
      foundKeys.includes(key)
        ? { name: key, status: 'PASS' }
        : { name: key, status: 'FAIL', message: `Missing. Run: npx prisma db seed` },
    );
  }

  // Re-auth (electronic-signature) policy health — 21 CFR Part 11 control.
  // WARN loudly if reauth is effectively disabled so a bad restore/migration
  // (or an un-configured install) that voids e-signature enforcement is visible.
  try {
    const reauth = await getReauthHealth();
    if (reauth.legacyShape) {
      // BR-086 (2026-10-21): the legacy shape is converted and ENFORCED, so this is
      // housekeeping (re-save to store the current shape), not a disabled control.
      checks.push({ name: 'reauth-policy', status: 'WARN', expected: 'flat config with roles', found: `legacy nested shape (converted, ${reauth.actionsConfigured} actions enforced)`, message: 'The re-auth policy is stored in the old format. It is converted and enforced; re-save it on Config → Action Re-auth to store it in the current format.' });
    } else if (reauth.effectivelyDisabled) {
      checks.push({ name: 'reauth-policy', status: 'WARN', expected: '>=1 action with roles', found: '0 actions configured', message: 'No re-auth actions are configured — electronic-signature enforcement is OFF. Configure on Config → Action Re-auth.' });
    } else {
      checks.push({ name: 'reauth-policy', status: 'PASS', found: `${reauth.actionsConfigured} actions gated` });
    }
  } catch (e) {
    checks.push({ name: 'reauth-policy', status: 'WARN', message: failDetail('REAUTH_CONFIG_UNREADABLE', 'the re-auth policy could not be read', e, 'auth/reauth-policy') });
  }

  return checks;
}

// ── Route plugin ──────────────────────────────────────────────────────
const deploymentCheckRoutes: FastifyPluginAsync = async (app) => {
  app.get(
    '/',
    {
      preHandler: [app.requireRole('SUPER_ADMIN')],
      schema: {
        tags: ['Deployment'],
        summary: 'Run deployment verification checks',
        description: 'Runs 12 independent checks to verify all services, data, and configuration are correctly set up. Requires SUPER_ADMIN role.',
      },
    },
    async (_request, _reply) => {
      const results = await Promise.allSettled([
        runCheck('database', 'PostgreSQL', checkPostgresql),
        // TimescaleDB + MQTT checks removed with data-ingestion removal.
        runCheck('database', 'Prisma Models', checkPrismaModels),
        Promise.resolve(runCheck('api', 'API Routes', async () => checkApiRoutes(app))),
        runCheck('auth', 'Authentication', checkAuth),
        Promise.resolve(runCheck('frontend', 'Frontend Build', async () => checkFrontend())),
        Promise.resolve(runCheck('filesystem', 'File System', async () => checkFilesystem())),
        Promise.resolve(runCheck('environment', 'Environment Variables', async () => checkEnvironment())),
        runCheck('auth', 'Role Permissions', checkRolePermissions),
        runCheck('auth', 'Config Entries', checkConfigEntries),
      ]);

      const checks: CheckResult[] = results.map((r) =>
        r.status === 'fulfilled'
          ? r.value
          : { category: 'unknown', name: 'unknown', status: 'FAIL' as const, duration_ms: 0, details: failDetail('CHECK_FAILED', 'the check could not complete', r.reason, 'unknown'), subChecks: [] },
      );

      const passed = checks.filter((c) => c.status === 'PASS').length;
      const failed = checks.filter((c) => c.status === 'FAIL').length;
      const warnings = checks.filter((c) => c.status === 'WARN').length;

      return {
        summary: {
          total: checks.length,
          passed,
          failed,
          warnings,
          status: failed > 0 ? 'FAIL' : warnings > 0 ? 'WARN' : 'PASS',
        },
        checks,
        timestamp: new Date().toISOString(),
        serverInfo: {
          hostname: os.hostname(),
          nodeVersion: process.version,
          uptime: Math.floor(process.uptime()),
          platform: os.platform(),
        },
      };
    },
  );
};

export default deploymentCheckRoutes;
