/**
 * AUTH-03 + DB-11 (security audit 2026-12-10, DECISIONS #62): one User ID per
 * spelling, whatever its case, and one account per directory (LDAP) entry.
 *
 * Before: usernames were compared exactly. `JDOE` was not `jdoe`, so
 *  - signing in as `JDOE` with LDAP on, while `jdoe` was DISABLED, created a
 *    second, ENABLED account and signed it in;
 *  - a directory that matches another typed name to the same entry did the same;
 *  - an administrator could create `JDOE` beside `jdoe`;
 *  - the database itself accepted both.
 * Now every typed name is looked up through lib/username.ts, LDAP provisioning
 * refuses a second account, and two unique indexes hold it in the database.
 *
 * Real routes, services and database. No directory exists here: the two
 * ldapService calls are spied, as in directory-accounts.e2e.test.ts.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp, internalErrors } from './test-helper.js';
import adminRequestRoutes from '../modules/admin-requests/routes.js';
import { prisma } from '../lib/prisma.js';
import { ldapService } from '../modules/ldap/ldap.service.js';
import { userService } from '../modules/users/user.service.js';
import { storedUsername } from '../lib/username.js';
import { cleanupAll, runSuffix, createUser, deleteUsers } from './support/owned-fixtures.js';
import { validUserId } from '../modules/users/__tests__/support/cva-fixtures.js';

const S = runSuffix().toLowerCase();
const PW = 'Auth03Case@2026x';
const DIRPW = 'Directory#Pass2031';
const SENTINEL = 'LDAP_EXTERNAL_AUTH';
const ROLLBACK = 'auth03 test: roll back';

let app: FastifyInstance;
const ids: string[] = [];
/** Usernames this file may have made through the app (old code made extra accounts). */
const madeNames: string[] = [];
let saCtx: { userId: string; userSub: string; userRole: string; ipAddress: string; userAgent: string; sessionId: string };

const loginReq = (username: string, password: string) =>
  app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password, force: true } });
const sameNameCount = async (name: string) =>
  (await prisma.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM users WHERE lower(username) = lower(${name})`)[0].n;

function directory(entryFor: (typed: string) => string) {
  vi.spyOn(ldapService, 'getConfig').mockResolvedValue({ enabled: true, syncAttributes: false, roleMappings: [], defaultRole: 'OPERATOR' } as any);
  return vi.spyOn(ldapService, 'authenticateUser').mockImplementation(async (typed: string, password: string) =>
    (password === DIRPW
      ? { success: true, userDn: entryFor(typed), attributes: { fullName: '', email: '', department: '' }, groups: [] }
      : null) as any);
}

beforeAll(async () => {
  app = await buildApp([{ plugin: adminRequestRoutes, prefix: '/api/admin-requests' }]);
  const sa = `auth03_sa_${S}`;
  const saId = await createUser(sa, 'SUPER_ADMIN', PW);
  ids.push(saId);
  saCtx = { userId: sa, userSub: saId, userRole: 'SUPER_ADMIN', ipAddress: '127.0.0.1', userAgent: 'vitest', sessionId: 'auth03' };
}, 60_000);

afterEach(() => { vi.restoreAllMocks(); internalErrors.length = 0; });

afterAll(async () => {
  const extra = madeNames.length
    ? (await prisma.$queryRaw<Array<{ id: string }>>`SELECT id FROM users WHERE lower(username) = ANY(${madeNames.map((n) => n.toLowerCase())})`).map((r) => r.id)
    : [];
  await cleanupAll([
    ['audit-free users', () => deleteUsers([...new Set([...ids, ...extra])])],
    ['app', async () => { await app?.close(); }],
  ]);
}, 60_000);

describe('AUTH-03: a typed User ID names one account whatever its case', () => {
  it('signing in with another case signs in the stored account (it used to answer "incorrect")', async () => {
    const name = `auth03_login_${S}`;
    ids.push(await createUser(name, 'OPERATOR', PW));
    const res = await loginReq(name.toUpperCase(), PW);
    expect(res.statusCode).toBe(200);
    expect(res.json().user.username).toBe(name);
  });

  it('LDAP on: `JDOE` while `jdoe` is DISABLED is refused as `jdoe` is; no second, enabled account', async () => {
    const name = `auth03_dis_${S}`;
    madeNames.push(name);
    ids.push(await createUser(name, 'OPERATOR', PW));
    await prisma.user.update({ where: { username: name }, data: { authSource: 'ldap', passwordHash: SENTINEL, status: 'DISABLED', ldapDn: `cn=${name}` } });
    directory(() => `cn=${name}`);

    const res = await loginReq(name.toUpperCase(), DIRPW);
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe('ACCOUNT_DISABLED');
    expect(await sameNameCount(name)).toBe(1n);
  });

  it('LDAP on: another typed name the directory matches to an entry that already has an account makes no second account', async () => {
    const owner = `auth03_dn_${S}`;
    const alias = `auth03_alias_${S}`;
    madeNames.push(owner, alias);
    ids.push(await createUser(owner, 'OPERATOR', PW));
    await prisma.user.update({ where: { username: owner }, data: { authSource: 'ldap', passwordHash: SENTINEL, status: 'DISABLED', ldapDn: `CN=Person ${S},DC=corp` } });
    // The directory answers the alias with the SAME entry, spelled in another case.
    directory(() => `cn=person ${S},dc=corp`);

    const res = await loginReq(alias, DIRPW);
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe('INVALID_CREDENTIALS');
    expect(await prisma.user.count({ where: { username: alias } })).toBe(0);
  });

  it('LDAP on: a first directory sign-in still makes its one account', async () => {
    const name = `auth03_new_${S}`;
    madeNames.push(name);
    directory((typed) => `cn=${typed},dc=corp`);
    const res = await loginReq(name, DIRPW);
    expect(res.statusCode).toBe(200);
    expect(await sameNameCount(name)).toBe(1n);
  });

  it('creating a User ID that differs only in case is refused, naming the existing one', async () => {
    const wanted = await validUserId(); // upper-case, as the User ID setting asks
    const stored = wanted.toLowerCase();
    expect(stored).not.toBe(wanted);
    ids.push(await createUser(stored, 'OPERATOR', PW)); // a row stored before the setting
    await expect(userService.assertCanCreate({ username: wanted, fullName: 'Case Twin', department: 'QA', role: 'OPERATOR', password: PW }, saCtx))
      .rejects.toMatchObject({ statusCode: 409, message: `User ID "${stored}" already exists` });
  });

  it('the database refuses two spellings of one User ID, and two accounts on one directory entry', async () => {
    const name = `auth03_db_${S}`;
    madeNames.push(name);
    ids.push(await createUser(name, 'OPERATOR', PW));
    await expect(createUser(name.toUpperCase(), 'OPERATOR', PW)).rejects.toMatchObject({ code: 'P2002' });

    const a = `auth03_dna_${S}`;
    const b = `auth03_dnb_${S}`;
    madeNames.push(a, b);
    ids.push(await createUser(a, 'OPERATOR', PW), await createUser(b, 'OPERATOR', PW));
    await prisma.user.update({ where: { username: a }, data: { ldapDn: `CN=Shared ${S}` } });
    await expect(prisma.user.update({ where: { username: b }, data: { ldapDn: `cn=shared ${S}` } })).rejects.toMatchObject({ code: 'P2002' });
  });

  it('the public employee lookup finds the account whatever its case; `_` and `%` match nothing', async () => {
    const name = `auth03_look_${S}`;
    ids.push(await createUser(name, 'OPERATOR', PW, 'Lookup Person'));
    const look = (u: string) => app.inject({ method: 'GET', url: `/api/admin-requests/user-lookup?username=${encodeURIComponent(u)}` });

    const upper = await look(name.toUpperCase());
    expect(upper.statusCode).toBe(200);
    expect(upper.json()).toMatchObject({ exists: true, username: name, fullName: 'Lookup Person' });
    for (const pattern of [name.replace('look', 'l__k'), `auth03_look_%`]) {
      expect((await look(pattern)).json()).toMatchObject({ exists: false });
    }
  });
});

describe('lib/username.ts storedUsername', () => {
  it('exact spelling first; one case variant; wildcards match nothing', async () => {
    const name = `auth03_helper_${S}`;
    ids.push(await createUser(name, 'OPERATOR', PW));
    expect(await storedUsername(prisma, name)).toBe(name);
    expect(await storedUsername(prisma, name.toUpperCase())).toBe(name);
    expect(await storedUsername(prisma, name.replace('helper', 'h_lper'))).toBeNull();
    expect(await storedUsername(prisma, 'auth03_helper_%')).toBeNull();
    expect(await storedUsername(prisma, '')).toBeNull();
  });

  it('two accounts differing only in case (a database the upgrade could not index): only an exact match answers', async () => {
    const name = `auth03_twin_${S}`;
    ids.push(await createUser(name, 'OPERATOR', PW));
    let seen: Array<string | null> = [];
    const err = await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('DROP INDEX users_username_lower_key');
      await tx.$executeRawUnsafe(`INSERT INTO users (id, username, email, password_hash, role, full_name, updated_at)
        SELECT gen_random_uuid(), upper(username), NULL, password_hash, role, full_name, now() FROM users WHERE username = '${name}'`);
      seen = [
        await storedUsername(tx, name),
        await storedUsername(tx, name.toUpperCase()),
        await storedUsername(tx, name.replace('twin', 'TWIN')),
      ];
      throw new Error(ROLLBACK);
    }).catch((e: Error) => e);
    expect((err as Error).message).toBe(ROLLBACK);
    expect(seen).toEqual([name, name.toUpperCase(), null]);
    expect(await sameNameCount(name)).toBe(1n);
    expect((await prisma.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM pg_indexes WHERE indexname = 'users_username_lower_key'`)[0].n).toBe(1n);
  });
});
