/**
 * WAPT-45 (2026-12-19, DECISIONS #105): an audit row the signed-in user writes in their own request records that
 * request's session even when the caller left it off, so Verify Chain can hold the row's link to its signature to the
 * session too. Before: 26 of 199 signed rows on dev had no session (PM review / approval, retirement, equipment
 * groups, filter create), while their signature row had one.
 *
 * Only the requester's OWN rows take it (a row under another name never does), a session the caller named is kept,
 * and a row written outside a request (cron, boot) has none. The session goes into the checksum, so every row here
 * must still verify.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { loginAs } from './test-helper.js';
import authPlugin from '../plugins/auth.js';
import rbacPlugin from '../plugins/rbac.js';
import authRoutes from '../modules/auth/routes.js';
import { buildErrorHandler } from '../lib/error-handler.js';
import { prisma } from '../lib/prisma.js';
import { auditLog } from '../lib/audit.js';
import { verifyAuditChain } from '../lib/audit-verify.js';

const USERNAME = 'wapt45_session_user';
const PASSWORD = 'Wapt45Session@Test1';

let app: FastifyInstance;
let token: string;

async function ensureUser() {
  const { hashPassword } = await import('../lib/password.js');
  const passwordHash = await hashPassword(PASSWORD);
  await prisma.user.upsert({
    where: { username: USERNAME },
    update: { passwordHash, role: 'SUPER_ADMIN', status: 'ENABLED', forcePasswordChange: false, isTemporaryPassword: false, failedLoginAttempts: 0, lockedAt: null, lockoutUntil: null },
    create: { username: USERNAME, passwordHash, fullName: 'WAPT-45 Session', email: 'wapt45-session@test.example', department: 'QA', role: 'SUPER_ADMIN', status: 'ENABLED', forcePasswordChange: false, isTemporaryPassword: false },
  });
}

beforeAll(async () => {
  app = Fastify({ logger: false, ajv: { customOptions: { keywords: ['example'] } } });
  await app.register(authPlugin);
  await app.register(rbacPlugin);
  app.setErrorHandler(buildErrorHandler({ log: app.log }));
  await app.register(authRoutes, { prefix: '/api/auth' });
  // A handler that writes audit rows the way the modules that left the session off do.
  app.post('/api/test/wapt45-audit', async (req) => {
    const user = req.user as { username: string; sessionId: string };
    const own = await auditLog({ userId: user.username, action: 'W45_OWN_ROW', targetType: 'test', targetId: 'own' });
    const named = await auditLog({ userId: user.username, action: 'W45_NAMED_SESSION', targetType: 'test', targetId: 'named', sessionId: 'a-session-the-caller-named' });
    const other = await auditLog({ userId: 'someone_else', action: 'W45_OTHER_NAME', targetType: 'test', targetId: 'other' });
    return { own, named, other, sessionId: user.sessionId };
  });
  await app.ready();
  await ensureUser();
  token = await loginAs(app, USERNAME, PASSWORD);
});

afterAll(async () => {
  await app?.close();
});

const sessionOf = async (id: string) => (await prisma.auditTrail.findUnique({ where: { id }, select: { sessionId: true } }))?.sessionId ?? null;

describe('WAPT-45: the session goes on the signed-in user\'s own audit rows', () => {
  it("fills the request's session on the requester's own row, keeps a named one, and leaves another name's row alone", async () => {
    const res = await app.inject({ method: 'POST', url: '/api/test/wapt45-audit', headers: { authorization: `Bearer ${token}` } });
    expect(res.statusCode).toBe(200);
    const { own, named, other, sessionId } = res.json() as { own: string; named: string; other: string; sessionId: string };
    expect(sessionId).toBeTruthy();
    expect(await sessionOf(own)).toBe(sessionId);
    expect(await sessionOf(named)).toBe('a-session-the-caller-named');
    expect(await sessionOf(other)).toBeNull();

    // The session is inside the checksum: all three still verify.
    const positions = await prisma.auditTrail.findMany({ where: { id: { in: [own, named, other] } }, select: { chainPosition: true } });
    const ps = positions.map((p) => Number(p.chainPosition));
    const walked = await verifyAuditChain({ fromPosition: Math.min(...ps), toPosition: Math.max(...ps) });
    expect(walked.anomalies.filter((a) => [own, named, other].includes(a.id) && !a.informational)).toEqual([]);
  });

  it('a row written outside a request (a scheduled job, the start-up) has no session', async () => {
    const id = await auditLog({ userId: USERNAME, action: 'W45_NO_REQUEST', targetType: 'test', targetId: 'cron' });
    expect(await sessionOf(id)).toBeNull();
  });
});
