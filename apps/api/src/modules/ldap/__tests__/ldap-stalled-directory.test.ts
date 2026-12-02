/**
 * F-18 (production-readiness 2026-11-17, fixed 2026-12-02): a directory that
 * accepts the TCP connection and then goes silent must not hang a login.
 *
 * ldapts bounded only the TCP connect; its operation `timeout` defaults to "no
 * timeout", and the TLS handshake after a successful StartTLS has no timer at
 * all. Each case below is a REAL listener on this PC's LAN address (loopback is
 * refused by the SEC-08 destination check) that stalls at one step. Before the
 * fix every one of them hung until the test timed out. Now each answers null —
 * the caller's generic "User ID or password is incorrect." — within the
 * configured connection timeout per step, and the connection is released.
 *
 * The suite is skipped where the PC has no private LAN address (as
 * e2e/ldap-transport-mode.test.ts).
 */
import { describe, it, expect, afterAll, afterEach, vi } from 'vitest';
import net from 'node:net';
import { networkInterfaces } from 'node:os';
import type { FastifyInstance } from 'fastify';
import { ldapService, ldapOperationTimeoutMs } from '../ldap.service.js';
import { buildApp } from '../../../e2e/test-helper.js';

const lanIp = Object.values(networkInterfaces()).flat()
  .find((i) => i && i.family === 'IPv4' && !i.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(i.address))?.address;

/** Short enough to keep the suite quick; every step gets this long. */
const STEP_MS = 800;
const STARTTLS_OID = Buffer.from('1.3.6.1.4.1.1466.20037', 'ascii');
/** LDAPMessage { messageID, protocolOp } with a short-form length (all ours are < 128 bytes). */
const message = (id: number, op: number, body: Buffer) => Buffer.concat([
  Buffer.from([0x30, 3 + 2 + body.length, 0x02, 0x01, id, op, body.length]), body,
]);
/** LDAPResult { resultCode, matchedDN "", diagnosticMessage "" } (+ extra tail). */
const result = (code: number, tail = Buffer.alloc(0)) => Buffer.concat([Buffer.from([0x0a, 0x01, code, 0x04, 0x00, 0x04, 0x00]), tail]);
/** SearchResultEntry { objectName, attributes: [] }. */
const entry = (dn: string) => Buffer.concat([Buffer.from([0x04, dn.length]), Buffer.from(dn, 'ascii'), Buffer.from([0x30, 0x00])]);

/** Where each connection stops answering. `silent`: accepts, never says a word. */
type Stall = 'silent' | 'startTls-request' | 'startTls-handshake' | 'bind' | 'search' | 'none';

function serve(socket: net.Socket, stall: Stall, seen: string[]) {
  socket.on('error', () => undefined);
  // Read and drop everything, answer nothing. (Without reading, this end never
  // sees the client's close and the connection count stays at 1.)
  if (stall === 'silent') { socket.resume(); return; }
  socket.on('data', (buf: Buffer) => {
    if (buf[0] !== 0x30) return; // e.g. the TLS ClientHello after StartTLS: never answered
    let i = 1;
    const len = buf[i++];
    if (len & 0x80) i += len & 0x7f;
    const id = buf[i + 2];
    const op = buf[i + 3];
    if (op === 0x77) { // ExtendedRequest (StartTLS)
      seen.push('STARTTLS');
      if (stall === 'startTls-request') return;
      // 'startTls-handshake': say yes, then never complete the TLS handshake.
      socket.write(message(id, 0x78, result(0, Buffer.concat([Buffer.from([0x8a, STARTTLS_OID.length]), STARTTLS_OID]))));
    } else if (op === 0x60) { // BindRequest
      seen.push('BIND');
      if (stall === 'bind') return;
      socket.write(message(id, 0x61, result(0)));
    } else if (op === 0x63) { // SearchRequest
      seen.push('SEARCH');
      if (stall === 'search') return;
      socket.write(message(id, 0x64, entry('cn=jdoe,dc=cvl,dc=lan')));
      socket.write(message(id, 0x65, result(0)));
    } else if (op === 0x42) { // UnbindRequest
      seen.push('UNBIND');
      socket.end();
    }
  });
}

const servers: net.Server[] = [];
/** A listener whose n-th connection (0-based) stalls as `stalls[n]` (the last entry repeats). */
async function listen(...stalls: Stall[]): Promise<{ port: number; seen: string[]; server: net.Server }> {
  const seen: string[] = [];
  let n = 0;
  const server = net.createServer((s) => serve(s, stalls[Math.min(n++, stalls.length - 1)], seen));
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, lanIp, () => r()));
  return { port: (server.address() as net.AddressInfo).port, seen, server };
}
async function openConnections(server: net.Server): Promise<number> {
  let n = 0;
  for (let i = 0; i < 20; i++) {
    n = await new Promise<number>((r) => server.getConnections((_e, c) => r(c)));
    if (n === 0) return 0;
    await new Promise((r) => setTimeout(r, 50));
  }
  return n;
}

function useDirectory(serverUrl: string, extra: Record<string, unknown> = {}) {
  vi.spyOn(ldapService, 'getConfig').mockResolvedValue({
    enabled: true, serverUrl, bindDN: 'cn=svc,dc=cvl,dc=lan', bindPassword: 'svc-pw', searchBase: 'dc=cvl,dc=lan',
    searchFilter: '(sAMAccountName={{username}})', usernameAttribute: 'sAMAccountName', emailAttribute: 'mail',
    fullNameAttribute: 'displayName', departmentAttribute: 'department', groupAttribute: 'memberOf',
    tlsRejectUnauthorized: false, startTls: true, connectionTimeout: STEP_MS, roleMappings: [], defaultRole: 'OPERATOR',
    syncAttributes: false, ...extra,
  } as any);
}

/** Run, and return the answer with how long it took. */
async function timed<T>(fn: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const t0 = Date.now();
  const value = await fn();
  return { value, ms: Date.now() - t0 };
}

afterEach(() => { vi.restoreAllMocks(); });
afterAll(async () => { await Promise.all(servers.map((s) => new Promise((r) => s.close(() => r(null))))); });

describe('ldapOperationTimeoutMs', () => {
  it('is the configured connection timeout, 5 s when unset', () => {
    expect(ldapOperationTimeoutMs({ connectionTimeout: 2500 })).toBe(2500);
    expect(ldapOperationTimeoutMs({ connectionTimeout: 0 })).toBe(5000);
  });
});

describe.skipIf(!lanIp)('F-18: a stalled directory cannot hang a login', () => {
  it.each<[string, Stall, Record<string, unknown>, string[]]>([
    ['silent after TCP accept (ldap://, StartTLS request never answered)', 'silent', {}, []],
    ['StartTLS request never answered', 'startTls-request', {}, ['STARTTLS']],
    ['bind never answered (startTls: false)', 'bind', { startTls: false }, ['BIND']],
    ['search never answered', 'search', { startTls: false }, ['BIND', 'SEARCH']],
  ])('%s → null within one step timeout, connection released', async (_name, stall, extra, ops) => {
    const { port, seen, server } = await listen(stall);
    useDirectory(`ldap://${lanIp}:${port}`, extra);
    const { value, ms } = await timed(() => ldapService.authenticateUser('jdoe', 'pw'));
    expect(value).toBeNull();
    expect(ms).toBeGreaterThanOrEqual(STEP_MS - 50);
    expect(ms).toBeLessThan(STEP_MS + 1500);
    expect(seen.filter((o) => o !== 'UNBIND')).toEqual(ops);
    expect(await openConnections(server)).toBe(0);
  });

  it('StartTLS accepted but the TLS handshake never completes → null within the StartTLS deadline', async () => {
    const { port, seen, server } = await listen('startTls-handshake');
    useDirectory(`ldap://${lanIp}:${port}`);
    const { value, ms } = await timed(() => ldapService.authenticateUser('jdoe', 'pw'));
    expect(value).toBeNull();
    expect(seen).toEqual(['STARTTLS']);
    // connect + request + handshake: one step each at most.
    expect(ms).toBeLessThan(3 * STEP_MS + 1500);
    expect(await openConnections(server)).toBe(0);
  });

  it('ldaps:// to a port that never shakes hands → null within the connect timeout', async () => {
    const { port, server } = await listen('silent');
    useDirectory(`ldaps://${lanIp}:${port}`);
    const { value, ms } = await timed(() => ldapService.authenticateUser('jdoe', 'pw'));
    expect(value).toBeNull();
    expect(ms).toBeLessThan(STEP_MS + 1500);
    expect(await openConnections(server)).toBe(0);
  });

  it('the USER bind stalling (service bind + search fine) → null, both connections released', async () => {
    const { port, seen, server } = await listen('none', 'bind');
    useDirectory(`ldap://${lanIp}:${port}`, { startTls: false });
    const { value, ms } = await timed(() => ldapService.authenticateUser('jdoe', 'pw'));
    expect(value).toBeNull();
    expect(seen.filter((o) => o !== 'UNBIND')).toEqual(['BIND', 'SEARCH', 'BIND']);
    expect(ms).toBeLessThan(STEP_MS + 2000);
    expect(await openConnections(server)).toBe(0);
  });

  it('the same healthy directory still logs in (the timeout does not cut a normal exchange)', async () => {
    const { port, server } = await listen('none');
    useDirectory(`ldap://${lanIp}:${port}`, { startTls: false });
    const res = await ldapService.authenticateUser('jdoe', 'pw');
    expect(res).toMatchObject({ success: true, userDn: 'cn=jdoe,dc=cvl,dc=lan' });
    expect(await openConnections(server)).toBe(0);
  });

  it('test-connection against a silent directory answers the generic message after the SEC-08 floor, not never', async () => {
    const { port, server } = await listen('silent');
    useDirectory(`ldap://${lanIp}:${port}`);
    const { value, ms } = await timed(() => ldapService.testConnection());
    expect(value).toEqual({
      success: false,
      message: 'LDAP connection failed: could not reach the LDAP server. Check the address and port, and that the server is reachable from this machine.',
    });
    expect(ms).toBeGreaterThanOrEqual(5000 - 50);
    expect(ms).toBeLessThan(5000 + 1500);
    expect(await openConnections(server)).toBe(0);
  }, 15_000);

  describe('POST /api/auth/login', () => {
    let app: FastifyInstance;
    afterAll(async () => { await app?.close(); });

    it('an unknown user with LDAP enabled and the directory silent → 401 generic message, in bounded time', async () => {
      app = await buildApp([]);
      const { port } = await listen('silent');
      useDirectory(`ldap://${lanIp}:${port}`);
      const { value: res, ms } = await timed(() => app.inject({
        method: 'POST', url: '/api/auth/login', payload: { username: `ldapstall_${Date.now().toString(36)}`, password: 'Whatever@123' },
      }));
      expect(res.statusCode).toBe(401);
      expect(res.json()).toMatchObject({ error: 'INVALID_CREDENTIALS', message: 'User ID or password is incorrect.' });
      expect(ms).toBeLessThan(STEP_MS + 3000);
    });
  });
});
