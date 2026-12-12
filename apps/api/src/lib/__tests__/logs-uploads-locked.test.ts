/**
 * INF-08 (security audit 2026-12-10): `logs\` and `uploads\` of an installed server were never locked. Every local
 * user read the logs (user names, addresses, refusal reasons, security events) and could drop a file into
 * uploads\photos, which `/uploads/photos/` served without sign-in on the FMS address, where the app's CSP lets
 * its scripts run (an `.html` there was a fake sign-in page on a real FMS URL).
 *   1. install.ps1 + upgrade.ps1 lock both folders to SYSTEM + Administrators (the helper itself, Protect-DigilogPath,
 *      is tested on real folders in setup-folder-locks.test.ts);
 *   2. `/uploads/` serves only the image types the upload route stores (lib/web-static-options.ts).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import { uploadsStaticOptions, isServableUploadPath } from '../web-static-options.js';

const repo = resolve(__dirname, '../../../../..');
const read = (rel: string) => readFileSync(join(repo, rel), 'utf8');
/** PowerShell source without its comment lines, so a comment cannot satisfy a test. */
const code = (rel: string) => read(rel).split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n');

describe('INF-08: install and upgrade lock logs\\ and uploads\\', () => {
  it('install.ps1 locks both, right after config\\, before any service is registered', () => {
    const install = code('scripts/install.ps1');
    const at = install.indexOf('foreach ($d in @($logDir, $uploadDir)) {');
    expect(at).toBeGreaterThan(0);
    expect(install.slice(at, at + 200)).toContain('Protect-DigilogPath -Path $d -Folder');
    expect(at).toBeGreaterThan(install.indexOf('Protect-DigilogPath -Path $configDir -Folder'));
    const services = install.indexOf('$regArgs = @{');
    expect(services).toBeGreaterThan(0);
    expect(at).toBeLessThan(services);
    expect(install).toContain("$uploadDir = Join-Path $DataRoot 'uploads'");
    expect(install).toContain("$logDir    = Join-Path $DataRoot 'logs'");
    // the env file the API reads points at exactly these two folders
    expect(install).toMatch(/UPLOAD_DIR=\$uploadDir/);
    expect(install).toMatch(/LOG_DIR=\$logDir/);
  });

  it('upgrade.ps1 locks both in the same loop as config\\, the keys and db\\', () => {
    const upgrade = code('scripts/upgrade.ps1');
    const loop = upgrade.slice(upgrade.indexOf('foreach ($p in @(@{ Path = $configDir; Folder = $true }'));
    const list = loop.slice(0, loop.indexOf(')) {') + 4);
    expect(list).toContain("@{ Path = (Join-Path $DataRoot 'logs'); Folder = $true }");
    expect(list).toContain("@{ Path = (Join-Path $DataRoot 'uploads'); Folder = $true }");
    expect(loop).toContain('Protect-DigilogPath -Path $p.Path -Folder:$p.Folder');
  });
});

describe('INF-08: /uploads/ serves images only', () => {
  let dir: string;
  let app: FastifyInstance;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'fms-uploads-'));
    mkdirSync(join(dir, 'photos'));
    mkdirSync(join(dir, 'binary'));
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    for (const f of ['a.png', 'b.jpg', 'c.jpeg', 'd.gif', 'e.webp']) writeFileSync(join(dir, 'photos', f), png);
    const page = '<html><script>fetch("/api/auth/login")</script>fake sign-in</html>';
    for (const f of ['evil.html', 'evil.htm', 'evil.js', 'evil.svg', 'evil.xhtml', 'evil.png.html', 'evil.txt']) writeFileSync(join(dir, 'photos', f), page);
    writeFileSync(join(dir, 'binary', 'x.bin'), page);
    app = Fastify();
    await app.register(fastifyStatic, uploadsStaticOptions(dir)); // what app.ts registers
    await app.ready();
  });
  afterAll(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });

  it.each(['a.png', 'b.jpg', 'c.jpeg', 'd.gif', 'e.webp'])('photos/%s is served', async (f) => {
    const res = await app.inject({ url: `/uploads/photos/${f}` });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^image\//);
  });

  it.each([
    '/uploads/photos/evil.html', '/uploads/photos/evil.htm', '/uploads/photos/evil.js', '/uploads/photos/evil.svg',
    '/uploads/photos/evil.xhtml', '/uploads/photos/evil.png.html', '/uploads/photos/evil.txt', '/uploads/binary/x.bin',
    '/uploads/photos/evil%2Ehtml', '/uploads/photos/evil.html?.png', '/uploads/photos/evil.html%3F.png',
  ])('%s → 404, never served', async (url) => {
    for (const method of ['GET', 'HEAD'] as const) {
      const res = await app.inject({ method, url });
      expect(res.statusCode, `${method} ${url}`).toBe(404);
      expect(res.body).not.toContain('fake sign-in');
    }
  });

  it('isServableUploadPath: the four stored types (and .jpeg), any case; nothing else', () => {
    for (const p of ['/photos/a.png', '/photos/a.JPG', '/photos/a.jpeg', '/photos/a.gif', '/photos/a.WebP']) expect(isServableUploadPath(p), p).toBe(true);
    for (const p of ['/photos/a.svg', '/photos/a.html', '/photos/a.png.html', '/photos/png', '/photos/a.pngx', '/photos/']) expect(isServableUploadPath(p), p).toBe(false);
  });

  it('app.ts serves /uploads/ through uploadsStaticOptions (one definition)', () => {
    const src = read('apps/api/src/app.ts');
    expect(src).toContain('await app.register(fastifyStatic, uploadsStaticOptions(UPLOADS_ROOT));');
    expect(src).not.toMatch(/root:\s*UPLOADS_ROOT/);
    // the upload route stores only those four extensions (a new type must be added to isServableUploadPath too)
    const route = read('apps/api/src/modules/uploads/routes.ts');
    expect([...route.matchAll(/ext: '(\.[a-z]+)'/g)].map((m) => m[1]).sort()).toEqual(['.gif', '.jpg', '.png', '.webp']);
  });
});
