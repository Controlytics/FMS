import { type FastifyPluginAsync } from 'fastify';
import os from 'node:os';
import { statfs } from 'node:fs/promises';
import { prisma } from '../../lib/prisma.js';
import { errorResponses } from '../../lib/error-schemas.js';
import { UPLOADS_ROOT } from '../../lib/uploads-dir.js';
import { getLogger } from '../../lib/logger.js';
import { servedCertificateInfo, CERTIFICATE_WARN_DAYS } from '../../lib/served-certificate.js';
import { lastHistoryReferenceCheck } from '../../lib/history-reference-check.js';
import { chainCheckStatus, chainProblemLabel } from '../../lib/nightly-chain-check.js';
import { isJobRunning } from '../../lib/background-jobs.js';
import { unreadableConfigSecrets } from '../../lib/config-secrets.js';
import { loosenedTlsChecks } from '../../lib/tls-check-status.js';
import { getEmailConfig } from '../notification-delivery/config-loader.js';
import { ldapService } from '../ldap/ldap.service.js';
import { nightlyBackupView, nightlyBackupViewSchema } from '../backup/nightly-backup-status.js';

const log = getLogger('system-health', 'services');

// ── In-memory request counter ──────────────────────────────────────────
let totalRequests = 0;
const requestTimestamps: number[] = [];

/** Call this from the onRequest hook to track API requests. */
export function trackRequest() {
  totalRequests++;
  const now = Date.now();
  requestTimestamps.push(now);
  // Keep only last 5 minutes of timestamps
  const fiveMinAgo = now - 5 * 60 * 1000;
  while (requestTimestamps.length > 0 && requestTimestamps[0] < fiveMinAgo) {
    requestTimestamps.shift();
  }
}

/** Get requests per minute (average over last 5 min). */
function getRequestsPerMinute(): number {
  const now = Date.now();
  const oneMinAgo = now - 60 * 1000;
  const recentCount = requestTimestamps.filter((t) => t >= oneMinAgo).length;
  return recentCount;
}

// ── Disk usage helper ──────────────────────────────────────────────────
// M51 (QA 2026-10-19): this used to shell out to the WMIC tool (deprecated, absent on
// Windows 11 24H2+) for a hard-coded C: drive, and on ANY failure returned zeros —
// so the health page showed a healthy 0 % disk exactly when it could not measure.
// Now: Node's statfs on the volume the application actually writes to (the
// uploads root — same volume as the data folder in an install), and a failure is
// reported as unavailable, never as a number.
export async function getDiskUsage(path: string = UPLOADS_ROOT): Promise<{
  total: number | null;
  used: number | null;
  free: number | null;
  usagePercent: number | null;
  available: boolean;
  path: string;
}> {
  try {
    const s = await statfs(path);
    const total = s.blocks * s.bsize;
    const free = s.bavail * s.bsize;
    const used = total - free;
    if (!Number.isFinite(total) || total <= 0) throw new Error(`statfs returned no size for ${path}`);
    return { total, used, free, usagePercent: Math.round((used / total) * 100), available: true, path };
  } catch (err) {
    log.warn({ err, path }, 'Disk usage could not be measured');
    return { total: null, used: null, free: null, usagePercent: null, available: false, path };
  }
}

// ── CPU usage helper (1-second sample) ─────────────────────────────────
async function getCpuUsage(): Promise<number> {
  const cpus1 = os.cpus();
  await new Promise((r) => setTimeout(r, 500));
  const cpus2 = os.cpus();

  let totalIdle = 0;
  let totalTick = 0;

  for (let i = 0; i < cpus1.length; i++) {
    const c1 = cpus1[i].times;
    const c2 = cpus2[i].times;

    const idle = c2.idle - c1.idle;
    const total =
      c2.user - c1.user + c2.nice - c1.nice + c2.sys - c1.sys + c2.idle - c1.idle + c2.irq - c1.irq;

    totalIdle += idle;
    totalTick += total;
  }

  return totalTick === 0 ? 0 : Math.round(((totalTick - totalIdle) / totalTick) * 100);
}

// ── Database stats helper ──────────────────────────────────────────────
async function getDbStats(): Promise<{
  connected: boolean;
  databaseSize: string;
  activeConnections: number;
  totalTables: number;
}> {
  try {
    const sizeResult = await prisma.$queryRawUnsafe<{ size: string }[]>(
      "SELECT pg_size_pretty(pg_database_size(current_database())) as size",
    );
    const connResult = await prisma.$queryRawUnsafe<{ count: bigint }[]>(
      "SELECT count(*) as count FROM pg_stat_activity WHERE datname = current_database()",
    );
    const tableResult = await prisma.$queryRawUnsafe<{ count: bigint }[]>(
      "SELECT count(*) as count FROM information_schema.tables WHERE table_schema = 'public'",
    );

    return {
      connected: true,
      databaseSize: sizeResult[0]?.size ?? 'unknown',
      activeConnections: Number(connResult[0]?.count ?? 0),
      totalTables: Number(tableResult[0]?.count ?? 0),
    };
  } catch {
    return { connected: false, databaseSize: 'unknown', activeConnections: 0, totalTables: 0 };
  }
}

// ── Route plugin ───────────────────────────────────────────────────────
const systemHealthRoutes: FastifyPluginAsync = async (app) => {
  // GET /api/system-health — Main system health endpoint (ADMIN+)
  app.get(
    '/',
    {
      preHandler: [app.requireRole('SUPER_ADMIN', 'ADMIN')],
      schema: {
        tags: ['System Health'],
        summary: 'Get system health metrics',
        description:
          'Returns OS, memory, CPU, disk, process, API request, and database metrics. Requires ADMIN role.',
        response: {
          200: {
            type: 'object',
            properties: {
              os: {
                type: 'object',
                properties: {
                  hostname: { type: 'string' },
                  platform: { type: 'string' },
                  arch: { type: 'string' },
                  release: { type: 'string' },
                  uptimeSeconds: { type: 'number' },
                  loadAvg: {
                    type: 'object',
                    properties: {
                      '1m': { type: 'number' },
                      '5m': { type: 'number' },
                      '15m': { type: 'number' },
                    },
                  },
                },
              },
              memory: {
                type: 'object',
                properties: {
                  totalBytes: { type: 'number' },
                  usedBytes: { type: 'number' },
                  freeBytes: { type: 'number' },
                  usagePercent: { type: 'number' },
                },
              },
              cpu: {
                type: 'object',
                properties: {
                  cores: { type: 'number' },
                  model: { type: 'string' },
                  usagePercent: { type: 'number' },
                },
              },
              disk: {
                type: 'object',
                properties: {
                  totalBytes: { type: 'number', nullable: true },
                  usedBytes: { type: 'number', nullable: true },
                  freeBytes: { type: 'number', nullable: true },
                  usagePercent: { type: 'number', nullable: true },
                  available: { type: 'boolean' },
                  path: { type: 'string' },
                },
              },
              process: {
                type: 'object',
                properties: {
                  nodeVersion: { type: 'string' },
                  pid: { type: 'number' },
                  uptimeSeconds: { type: 'number' },
                  memoryUsage: {
                    type: 'object',
                    properties: {
                      rss: { type: 'number' },
                      heapTotal: { type: 'number' },
                      heapUsed: { type: 'number' },
                      external: { type: 'number' },
                    },
                  },
                },
              },
              api: {
                type: 'object',
                properties: {
                  totalRequests: { type: 'number' },
                  requestsPerMinute: { type: 'number' },
                },
              },
              database: {
                type: 'object',
                properties: {
                  connected: { type: 'boolean' },
                  databaseSize: { type: 'string' },
                  activeConnections: { type: 'number' },
                  totalTables: { type: 'number' },
                },
              },
              timestamp: { type: 'string' },
            },
          },
          ...errorResponses,
        },
      },
    },
    async () => {
      const [cpuUsage, disk, dbStats] = await Promise.all([getCpuUsage(), getDiskUsage(), getDbStats()]);

      const totalMem = os.totalmem();
      const freeMem = os.freemem();
      const usedMem = totalMem - freeMem;
      const loadAvg = os.loadavg();
      const mem = process.memoryUsage();

      return {
        os: {
          hostname: os.hostname(),
          platform: os.platform(),
          arch: os.arch(),
          release: os.release(),
          uptimeSeconds: Math.round(os.uptime()),
          loadAvg: {
            '1m': Math.round(loadAvg[0] * 100) / 100,
            '5m': Math.round(loadAvg[1] * 100) / 100,
            '15m': Math.round(loadAvg[2] * 100) / 100,
          },
        },
        memory: {
          totalBytes: totalMem,
          usedBytes: usedMem,
          freeBytes: freeMem,
          usagePercent: Math.round((usedMem / totalMem) * 100),
        },
        cpu: {
          cores: os.cpus().length,
          model: os.cpus()[0]?.model ?? 'unknown',
          usagePercent: cpuUsage,
        },
        disk: {
          totalBytes: disk.total,
          usedBytes: disk.used,
          freeBytes: disk.free,
          usagePercent: disk.usagePercent,
          available: disk.available,
          path: disk.path,
        },
        process: {
          nodeVersion: process.version,
          pid: process.pid,
          uptimeSeconds: Math.round(process.uptime()),
          memoryUsage: {
            rss: mem.rss,
            heapTotal: mem.heapTotal,
            heapUsed: mem.heapUsed,
            external: mem.external,
          },
        },
        api: {
          totalRequests,
          requestsPerMinute: getRequestsPerMinute(),
        },
        database: dbStats,
        timestamp: new Date().toISOString(),
      };
    },
  );

  // GET /api/system-health/history-references — the last result of the daily history link check
  // (DB-12, security audit 2026-12-10; operator 2026-12-11 "Daily check + warning"). SUPER_ADMIN only,
  // like the dashboard banner that reads it. `result` is null until the first check of this API process
  // has finished (it runs at start and daily at 00:15; Services page: "History link check").
  app.get(
    '/history-references',
    {
      preHandler: [app.requireRole('SUPER_ADMIN')],
      schema: {
        tags: ['System Health'],
        summary: 'Last result of the daily history link check',
        description: 'History rows (cleaning, PM, FCR, replacement) that point to a filter, AHU, cleaning cycle or PM visit that no longer exists. `warning` is true when any were found. SUPER_ADMIN only.',
        response: {
          200: {
            type: 'object',
            properties: {
              result: {
                type: 'object',
                nullable: true,
                properties: {
                  checkedAt: { type: 'string' },
                  total: { type: 'integer' },
                  broken: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: { id: { type: 'string' }, label: { type: 'string' }, count: { type: 'integer' } },
                    },
                  },
                },
              },
              warning: { type: 'boolean' },
            },
          },
          ...errorResponses,
        },
      },
    },
    async () => {
      const result = lastHistoryReferenceCheck();
      return { result, warning: Boolean(result && result.total > 0) };
    },
  );

  // GET /api/system-health/audit-chain — the kept result of the nightly audit trail check (WAPT-46, WAPT review
  // 2026-12-15, operator 2026-12-22 "A", DECISIONS #106; lib/nightly-chain-check.ts). SUPER_ADMIN only, like the
  // dashboard banner that reads it. `state`: NOT_CHECKED (never run here), INTACT, PROBLEMS, or CHANGED_SINCE_CHECK
  // (the newest record the check verified has changed or is gone since: a restore, or a change to that record).
  // Every field is declared: Fastify drops what the schema does not name.
  const kindCount = {
    type: 'object',
    properties: { kind: { type: 'string' }, label: { type: 'string' }, count: { type: 'integer' } },
  } as const;
  app.get(
    '/audit-chain',
    {
      preHandler: [app.requireRole('SUPER_ADMIN')],
      schema: {
        tags: ['System Health'],
        summary: 'Last result of the nightly audit trail check',
        description: 'The whole audit trail checked by the Verify Chain rule, daily at 02:30 (Services page: "Audit trail check"). `warning` is true when the trail was not intact, or has changed since the check. SUPER_ADMIN only.',
        response: {
          200: {
            type: 'object',
            properties: {
              state: { type: 'string', enum: ['NOT_CHECKED', 'INTACT', 'PROBLEMS', 'CHANGED_SINCE_CHECK'] },
              warning: { type: 'boolean' },
              running: { type: 'boolean' },
              result: {
                type: 'object',
                nullable: true,
                properties: {
                  checkedAt: { type: 'string' },
                  durationSeconds: { type: 'number' },
                  intact: { type: 'boolean' },
                  problemCount: { type: 'integer' },
                  totalRows: { type: 'integer' },
                  highestPosition: { type: 'integer', nullable: true },
                  problems: { type: 'array', items: kindCount },
                  notes: { type: 'array', items: kindCount },
                  firstProblems: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: { position: { type: 'integer', nullable: true }, kind: { type: 'string' }, label: { type: 'string' } },
                    },
                  },
                },
              },
            },
          },
          ...errorResponses,
        },
      },
    },
    async () => {
      const { state, warning, result } = await chainCheckStatus();
      const label = <T extends { kind: string }>(x: T) => ({ ...x, label: chainProblemLabel(x.kind) });
      return {
        state,
        warning,
        running: isJobRunning('audit_chain_check'),
        result: result && {
          checkedAt: result.checkedAt,
          durationSeconds: result.durationSeconds,
          intact: result.intact,
          problemCount: result.problemCount,
          totalRows: result.totalRows,
          highestPosition: result.highestPosition,
          problems: result.problems.map(label),
          notes: result.notes.map(label),
          firstProblems: result.firstProblems.map(label),
        },
      };
    },
  );

  // GET /api/system-health/nightly-backup — what the last nightly backup and its copy to the second backup folder did
  // (WAPT-48, DECISIONS #108), from the task's status file, and the one warning the Super Admin dashboard shows:
  // the backup or the copy failed (red), or the last backup / copy is more than 36 hours old (amber). SUPER_ADMIN only.
  app.get(
    '/nightly-backup',
    {
      preHandler: [app.requireRole('SUPER_ADMIN')],
      schema: {
        tags: ['System Health'],
        summary: 'Last nightly backup and its second copy',
        description: 'Read from <BACKUP_DIR>\\LAST-BACKUP-STATUS.txt and the second backup folder setting. `warning` is null when there is nothing to warn about. SUPER_ADMIN only.',
        response: { 200: nightlyBackupViewSchema, ...errorResponses },
      },
    },
    async () => nightlyBackupView(),
  );

  // GET /api/system-health/config-secrets — the stored e-mail / SMS / directory passwords this server cannot read
  // (DB-10, security audit 2026-12-10): scrambled with another server's key (a backup restored here) or while
  // this server has none. Each counts as empty until it is typed again on its page. SUPER_ADMIN only, like the
  // dashboard banner that reads it. Names only, never a value.
  app.get(
    '/config-secrets',
    {
      preHandler: [app.requireRole('SUPER_ADMIN')],
      schema: {
        tags: ['System Health'],
        summary: 'Stored passwords this server cannot read',
        description: 'E-mail, SMS and directory (LDAP) passwords stored scrambled with a key this server does not have. `warning` is true when any were found; each `label` names what to type again, `page` where. SUPER_ADMIN only.',
        response: {
          200: {
            type: 'object',
            properties: {
              keyed: { type: 'boolean' },
              warning: { type: 'boolean' },
              unreadable: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: { configKey: { type: 'string' }, field: { type: 'string' }, label: { type: 'string' }, page: { type: 'string' } },
                },
              },
            },
          },
          ...errorResponses,
        },
      },
    },
    async () => {
      const { keyed, unreadable } = await unreadableConfigSecrets();
      return { keyed, warning: unreadable.length > 0, unreadable };
    },
  );

  // GET /api/system-health/tls-checks — the certificate / StartTLS checks of the e-mail and directory servers that
  // are switched off (S10, security audit 2026-12-10; operator 2026-12-14 "Keep switch + warning", DECISIONS #76).
  // Read through the readers the connections use (no new reader of those rows: config-secrets-boundary.test.ts).
  // SUPER_ADMIN only, like the dashboard banner that reads it and the two pages. Names only, never a value.
  app.get(
    '/tls-checks',
    {
      preHandler: [app.requireRole('SUPER_ADMIN')],
      schema: {
        tags: ['System Health'],
        summary: 'Server checks that are switched off (e-mail, directory)',
        description: 'Names each switched-off check: the e-mail (SMTP) server certificate, the directory (LDAP) server certificate, StartTLS on an ldap:// address. `warning` is true when any is off; `page` is where it is switched on again. SUPER_ADMIN only.',
        response: {
          200: {
            type: 'object',
            properties: {
              warning: { type: 'boolean' },
              off: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: { key: { type: 'string' }, label: { type: 'string' }, page: { type: 'string' } },
                },
              },
            },
          },
          ...errorResponses,
        },
      },
    },
    async () => {
      const off = loosenedTlsChecks(await getEmailConfig(), await ldapService.getConfig());
      return { warning: off.length > 0, off };
    },
  );

  // GET /api/system-health/certificate — the HTTPS certificate being served and
  // when it expires (2026-10-31). SUPER_ADMIN only, like the dashboard banner
  // that reads it: the remedy (Start menu "Change SSL certificate" on the server
  // PC) is a Super Admin's. The certificate itself is public (every TLS handshake
  // sends it); the gate is about who is shown the warning.
  app.get(
    '/certificate',
    {
      preHandler: [app.requireRole('SUPER_ADMIN')],
      schema: {
        tags: ['System Health'],
        summary: 'HTTPS certificate in use and its expiry',
        description: `The certificate this API process loaded at start. \`warning\` is true from ${CERTIFICATE_WARN_DAYS} days before it expires. SUPER_ADMIN only.`,
        response: {
          200: {
            type: 'object',
            properties: {
              certificate: {
                type: 'object',
                nullable: true,
                properties: {
                  subject: { type: 'string' },
                  issuer: { type: 'string' },
                  validFrom: { type: 'string' },
                  validTo: { type: 'string' },
                  daysLeft: { type: 'integer' },
                  fingerprint256: { type: 'string' },
                },
              },
              warnDays: { type: 'integer' },
              warning: { type: 'boolean' },
            },
          },
          ...errorResponses,
        },
      },
    },
    async () => {
      const certificate = servedCertificateInfo();
      return {
        certificate,
        warnDays: CERTIFICATE_WARN_DAYS,
        warning: !!certificate && certificate.daysLeft <= CERTIFICATE_WARN_DAYS,
      };
    },
  );
};

export default systemHealthRoutes;
