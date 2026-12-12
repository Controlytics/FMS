/**
 * G-06 (security audit 2026-12-10): the web build's source maps (*.js.map: the original TypeScript, comments
 * included) shipped in Setup and the tablet APK, and every install served them without sign-in
 * (`GET /assets/<chunk>.js.map` → 200). Four layers, each tested here on its own:
 *   1. the API refuses a .map file still on disk (lib/web-static-options.ts, used by app.ts);
 *   2. Setup's staging copies no .map of ours (scripts/stage-runtime.ps1 `Copy-Tree … '/XF *.map'`);
 *   3. Setup's leak scan refuses one that gets through anyway (scripts/build-installer.ps1 step 8b).
 * (The web build itself and the APK checker are tested in apps/web release-apk.test.ts.)
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import { webStaticOptions, isServableWebPath } from '../web-static-options.js';

const repo = resolve(__dirname, '../../../../..');
const MAP_BODY = '{"version":3,"sources":["../../src/secret-source.tsx"],"mappings":"AAAA"}';

describe('G-06: the API never serves a source map', () => {
  let dir: string;
  let app: FastifyInstance;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'fms-web-'));
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>FMS</title>');
    writeFileSync(join(dir, 'assets', 'app-x1.js'), 'console.log("app")');
    writeFileSync(join(dir, 'assets', 'app-x1.js.map'), MAP_BODY);
    writeFileSync(join(dir, 'sw.js'), 'self.x=1');
    writeFileSync(join(dir, 'sw.js.map'), MAP_BODY);
    app = Fastify();
    await app.register(fastifyStatic, webStaticOptions(dir)); // what app.ts registers when SERVE_WEB=true
    await app.ready();
  });
  afterAll(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });

  it('the app files are served', async () => {
    expect((await app.inject({ url: '/assets/app-x1.js' })).statusCode).toBe(200);
    expect((await app.inject({ url: '/sw.js' })).statusCode).toBe(200);
    const index = await app.inject({ url: '/' });
    expect(index.statusCode).toBe(200);
    expect(index.body).toContain('<title>FMS</title>');
  });

  it.each([
    '/assets/app-x1.js.map', '/sw.js.map', '/assets/app-x1.js.map?v=1', '/assets/app-x1.js.MAP',
    '/assets/app-x1.js%2Emap', '/assets/app-x1.js%2emap', '/assets/app-x1.js.ma%70', '/%61ssets/app-x1.js.map',
  ])('%s → 404, the map is never sent', async (url) => {
    for (const method of ['GET', 'HEAD'] as const) {
      const res = await app.inject({ method, url });
      expect(res.statusCode, `${method} ${url}`).toBe(404);
      expect(res.body).not.toContain('mappings');
    }
  });

  it('isServableWebPath refuses any .map, in any case, and nothing else', () => {
    for (const p of ['/a.js.map', '/assets/A.JS.MAP', '/x.css.map', '/x.d.ts.map']) expect(isServableWebPath(p), p).toBe(false);
    for (const p of ['/index.html', '/assets/a.js', '/sitemap.xml', '/assets/map.js', '/maps/x.png']) expect(isServableWebPath(p), p).toBe(true);
  });

  it('app.ts serves the web build through webStaticOptions (one definition)', () => {
    const src = readFileSync(join(repo, 'apps/api/src/app.ts'), 'utf8');
    const block = src.slice(src.indexOf("if (process.env.SERVE_WEB === 'true')"));
    expect(block).toMatch(/await app\.register\(fastifyStatic, webStaticOptions\(webDir\)\);/);
    expect(block.slice(0, block.indexOf('setNotFoundHandler'))).not.toMatch(/root:\s*webDir/);
  });
});

const onWindows = process.platform === 'win32';

/** Runs a PowerShell script file and returns its standard output. */
function runPs(script: string): string {
  const d = mkdtempSync(join(tmpdir(), 'fms-ps-'));
  try {
    const f = join(d, 'run.ps1');
    writeFileSync(f, script, 'utf8');
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', f], { encoding: 'utf8', windowsHide: true });
  } finally { rmSync(d, { recursive: true, force: true }); }
}
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

describe.skipIf(!onWindows)('G-06: Setup ships no source map (Windows: runs the scripts\' own code)', () => {
  it('stage-runtime.ps1: every copy of OUR code (API, web, shared package) leaves the .map files behind', () => {
    const ps = readFileSync(join(repo, 'scripts/stage-runtime.ps1'), 'utf8');
    const fn = ps.match(/function Copy-Tree[\s\S]*?\r?\n\}\r?\n/)?.[0];
    expect(fn, 'Copy-Tree function').toBeTruthy();
    const lines = ps.split(/\r?\n/).filter((l) => /^\s*Copy-Tree \$(apiDist|webDist|w\.d)\s/.test(l));
    expect(lines.map((l) => l.trim().split(/\s+/)[1])).toEqual(['$apiDist', '$webDist', '$w.d']);
    for (const line of lines) {
      const extra = line.match(/'([^']*)'\s*(#.*)?$/)?.[1] ?? '';
      const root = mkdtempSync(join(tmpdir(), 'fms-stage-'));
      try {
        const src = join(root, 'src'), dst = join(root, 'dst');
        mkdirSync(join(src, 'sub'), { recursive: true });
        writeFileSync(join(src, 'app.js'), 'x');
        writeFileSync(join(src, 'sub', 'b.js'), 'x');
        writeFileSync(join(src, 'app.js.map'), MAP_BODY);
        writeFileSync(join(src, 'sub', 'b.d.ts.map'), MAP_BODY);
        runPs(`$DryRun = $false\n${fn}\nCopy-Tree ${q(src)} ${q(dst)} ${q(extra)}\n`);
        expect(existsSync(join(dst, 'app.js')), line).toBe(true);
        expect(existsSync(join(dst, 'sub', 'b.js')), line).toBe(true);
        expect(existsSync(join(dst, 'app.js.map')), line).toBe(false);
        expect(readdirSync(join(dst, 'sub')), line).toEqual(['b.js']);
      } finally { rmSync(root, { recursive: true, force: true }); }
    }
  }, 60_000);

  it('build-installer.ps1 leak scan: refuses a map of our code, leaves third-party packages\' maps alone', () => {
    const ps = readFileSync(join(repo, 'scripts/build-installer.ps1'), 'utf8');
    const scan = ps.match(/\$leaks \+= Get-ChildItem \$ownTrees -Recurse -File -Force \| Where-Object \{[\s\S]*?\} \| ForEach-Object \{ "file: \$\(\$_\.FullName\)" \}/)?.[0];
    expect(scan, 'leak scan file rule').toBeTruthy();
    const root = mkdtempSync(join(tmpdir(), 'fms-leak-'));
    try {
      const rt = join(root, 'runtime');
      const files = {
        'web/dist/assets/app.js.map': true, 'api/dist/app.js.map': true, 'node_modules/@digilog/shared/dist/index.js.map': true,
        'web/dist/assets/app.js': false, 'node_modules/pino/lib/tools.js.map': false,
      };
      for (const f of Object.keys(files)) { mkdirSync(join(rt, f, '..'), { recursive: true }); writeFileSync(join(rt, f), 'x'); }
      const out = runPs(`$leaks = @()\n$ownTrees = @(${q(rt)})\n${scan}\n$leaks | ForEach-Object { $_ }\n`);
      const refusedLines = new Set(out.split(/\r?\n/).map((l) => l.trim()));
      for (const [f, refused] of Object.entries(files)) {
        expect(refusedLines.has(`file: ${join(rt, f)}`), `${f} refused`).toBe(refused);
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 60_000);
});
