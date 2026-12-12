// @vitest-environment node
/**
 * INF-04 + FE-01 (security assessment 2026-12-10): the tablet app is a RELEASE build
 * that keeps nothing in a backup, speaks https only, and has no WebView debugging.
 *
 * Until 2026-12-10 every APK was a debug build signed with this PC's Android debug
 * key: debuggable (with brief USB access `adb run-as` read the signed-in session and
 * the offline queue), backup allowed, plain http allowed, http content allowed inside
 * the app. The source checks keep each setting; the APK checks read the FILES that go
 * to tablets, through the same checker the build scripts use (scripts/apk-checks.ps1),
 * because a debug build is debuggable whatever the manifest says.
 */
import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const repo = resolve(__dirname, '../../../../../..');
const app = join(repo, 'apps/android/android/app');
const read = (rel: string) => readFileSync(join(repo, rel), 'utf8');

describe('tablet app settings (source)', () => {
  it('the manifest: no backup, no transfer, no http', () => {
    const m = read('apps/android/android/app/src/main/AndroidManifest.xml');
    expect(m).toContain('android:allowBackup="false"');
    expect(m).toContain('android:fullBackupContent="false"');
    expect(m).toContain('android:dataExtractionRules="@xml/data_extraction_rules"');
    expect(m).toContain('android:usesCleartextTraffic="false"');
    expect(m).not.toMatch(/android:debuggable="true"/);
    const rules = read('apps/android/android/app/src/main/res/xml/data_extraction_rules.xml');
    for (const part of ['cloud-backup', 'device-transfer']) {
      const block = rules.slice(rules.indexOf(`<${part}>`), rules.indexOf(`</${part}>`));
      for (const domain of ['root', 'file', 'database', 'sharedpref', 'external']) {
        expect(block, `${part} excludes ${domain}`).toContain(`<exclude domain="${domain}" path="." />`);
      }
    }
    expect(read('apps/android/android/app/src/main/res/xml/network_security_config.xml'))
      .toMatch(/<base-config cleartextTrafficPermitted="false">/);
  });

  // G-06 (security audit 2026-12-10): 'hidden' still wrote every *.js.map (the original source, comments included);
  // Setup and the APK shipped them and the API served them without sign-in.
  it('the web build writes no source map (app chunks and the service worker)', () => {
    const vite = read('apps/web/vite.config.ts');
    const build = vite.slice(vite.indexOf('  build: {'));
    expect(build).toMatch(/^ {2}build: \{\n(?: {4}\/\/.*\n)* {4}sourcemap: false,/);
    const workbox = vite.slice(vite.indexOf('workbox: {'), vite.indexOf('  resolve: {'));
    expect(workbox).toMatch(/\n {8}sourcemap: false,/);
    expect(vite).not.toMatch(/sourcemap:\s*(true|'hidden'|"hidden"|'inline'|"inline")/);
    // apk-checks.ps1 refuses an APK that carries one anyway (an older dist copied by `cap copy`).
    expect(read('scripts/apk-checks.ps1')).toMatch(/source map\(s\) in the web app/);
  });

  it('the app: no http content, WebView debugging only when a developer asks for it', () => {
    const cap = read('apps/android/capacitor.config.ts');
    expect(cap).toContain('allowMixedContent: false');
    expect(cap).toContain("webContentsDebuggingEnabled: process.env.FMS_WEBVIEW_DEBUG === '1'");
    const main = read('apps/android/android/app/src/main/java/com/digilog/filtermanagement/MainActivity.java');
    expect(main).toContain('MIXED_CONTENT_NEVER_ALLOW');
    expect(main).not.toContain('MIXED_CONTENT_ALWAYS_ALLOW');
  });

  it('release builds are signed with the FMS release key kept outside the repo, and never debuggable', () => {
    const g = read('apps/android/android/app/build.gradle');
    const release = g.slice(g.indexOf('    buildTypes {'));
    expect(release).toMatch(/release \{[\s\S]{0,80}debuggable false[\s\S]{0,40}signingConfig signingConfigs\.release/);
    expect(g).toContain("System.getenv('FMS_SIGNING_PROPERTIES') ?: \"${System.getProperty('user.home')}/fms-signing/fms-release.properties\"");
    expect(g).toMatch(/throw new GradleException\("FMS release signing key not found/);
    // No key material in the Android project.
    const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? (['build', 'node_modules', '.gradle'].includes(e.name) ? [] : walk(join(dir, e.name))) : [join(dir, e.name)]);
    expect(walk(join(repo, 'apps/android')).filter((f) => /\.(jks|keystore|p12|pfx)$|signing.*\.properties$/i.test(f))).toEqual([]);
    expect(existsSync(join(app, 'release'))).toBe(false);
  });

  it('build-apk.ps1 builds a release APK, refuses a baked server address, and checks the result', () => {
    const ps = read('scripts/build-apk.ps1');
    expect(ps).toContain('assembleRelease --no-daemon');
    expect(ps).not.toMatch(/assembleDebug/);
    expect(ps).toMatch(/VITE_API_URL\\s\*=\\s\*\(\\S\+\)/);
    expect(ps).toContain('Remove-Item Env:FMS_WEBVIEW_DEBUG');
    expect(ps).toMatch(/\$check = Get-FmsApkProblems -Apk \$builtApk/);
    expect(ps.indexOf('$check = Get-FmsApkProblems')).toBeLessThan(ps.indexOf('Copy-Item -LiteralPath $builtApk -Destination $OutFile'));
  });

  // FE-01: a site build killed mid-Gradle leaves the site's authority and the site-only
  // network rules in the Android project. The general APK (shipped in Setup.exe to every
  // customer) must refuse to build from them, before anything is built.
  it('build-apk.ps1 refuses a site authority or the site-only network rules left behind', () => {
    const ps = read('scripts/build-apk.ps1');
    const guard = ps.indexOf('# --- 0. no site\'s trust settings left behind');
    expect(guard).toBeGreaterThan(0);
    expect(guard).toBeLessThan(ps.indexOf('# --- 2. web app into the Android project'));
    expect(ps).toContain("$rawRel  = 'apps/android/android/app/src/main/res/raw/rootca.pem'");
    expect(ps).toMatch(/& git -C \$repoRoot diff --quiet -- \$rawRel\s*\n\s*if \(\$LASTEXITCODE -ne 0\) \{ Fail /);
    expect(ps).toContain("$siteNsc = Join-Path $repoRoot 'apps\\android\\site-apk\\network_security_config.xml'");
    expect(ps).toMatch(/Get-FileHash -LiteralPath \$nscFile[^\n]*-eq \(Get-FileHash -LiteralPath \$siteNsc[^\n]*\n\s*Fail "\$nscFile holds the SITE APK network rules/);
  });
});

/** The build scripts' own checker, run on an APK file. */
function checkApk(apk: string, siteOnlyTrust = false): Promise<{
  problems: string[]; signerDn: string | null; signerSha256: string | null; rootCaFile: string | null; nscFile: string | null;
}> {
  const cmd = `$ErrorActionPreference='Stop'; . '${join(repo, 'scripts', 'apk-checks.ps1')}';`
    + ` $r = Get-FmsApkProblems -Apk '${apk}' -AndroidHome $env:ANDROID_HOME -JavaHome $env:JAVA_HOME${siteOnlyTrust ? ' -SiteOnlyTrust' : ''};`
    + ' @{ problems = @($r.Problems); signerDn = $r.SignerDn; signerSha256 = $r.SignerSha256; rootCaFile = $r.RootCaFile; nscFile = $r.NscFile }'
    + ' | ConvertTo-Json -Compress';
  return new Promise((ok, fail) => {
    let out = '';
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', cmd], { windowsHide: true });
    p.stdout.on('data', (d) => { out += String(d); });
    p.stderr.on('data', (d) => { out += String(d); });
    p.on('close', (code) => {
      const line = out.trim().split(/\r?\n/).pop() ?? '';
      try { if (code !== 0) throw new Error(); ok(JSON.parse(line)); } catch { fail(new Error(`checker failed (${code}): ${out}`)); }
    });
  });
}

/** Bytes of a file at a commit, or null when this clone does not have it. */
function gitShow(spec: string): Promise<Buffer | null> {
  return new Promise((ok) => {
    const chunks: Buffer[] = [];
    const p = spawn('git', ['-C', repo, 'show', spec], { windowsHide: true });
    p.stdout.on('data', (d: Buffer) => chunks.push(d));
    p.on('error', () => ok(null));
    p.on('close', (code) => ok(code === 0 ? Buffer.concat(chunks) : null));
  });
}

const tools = process.platform === 'win32' && !!process.env.ANDROID_HOME && !!process.env.JAVA_HOME
  && existsSync(join(process.env.ANDROID_HOME ?? '', 'build-tools'));

describe.skipIf(!tools)('the APK files (needs the Android SDK and a JDK)', () => {
  it('the checker finds every problem in the last debug-built APK (f164fa7)', async () => {
    const old = await gitShow('f164fa7:DigiLog-FilterOps.apk');
    if (!old) return; // a clone without that commit
    const dir = mkdtempSync(join(tmpdir(), 'fms-apk-'));
    try {
      const apk = join(dir, 'debug.apk');
      writeFileSync(apk, old);
      const r = await checkApk(apk);
      expect(r.signerDn).toMatch(/CN=Android Debug/);
      const text = r.problems.join('\n');
      for (const p of [/^debuggable/m, /^allowBackup is not false/m, /^usesCleartextTraffic is not false/m, /^dataExtractionRules missing/m,
        /permits cleartext/, /allowMixedContent is true/, /DEBUG key/, /^\d+ source map\(s\) in the web app/m]) expect(text).toMatch(p);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 120_000);

  it('the APK that goes to tablets (DigiLog-FilterOps.apk) passes every check', async () => {
    const r = await checkApk(join(repo, 'DigiLog-FilterOps.apk'));
    expect(r.problems).toEqual([]);
    expect(r.signerDn).not.toMatch(/Android Debug/);
    expect(r.signerSha256).toMatch(/^[0-9a-f]{64}$/);
    // A release build shortens resource file names: the checker finds them in the resource table.
    expect(r.rootCaFile).toMatch(/^res\/\S+\.pem$/);
    expect(r.nscFile).toMatch(/^res\/\S+\.xml$/);
  }, 120_000);

  // FE-01: the general APK trusts Android's public authorities and a user-installed one on
  // purpose; the site-only check (what build-site-apk.ps1 applies to a site APK) must see that.
  it('the site-only check refuses the general APK\'s trust list (system + user + built-in)', async () => {
    const r = await checkApk(join(repo, 'DigiLog-FilterOps.apk'), true);
    const text = r.problems.join('\n');
    expect(text).toMatch(/trusts Android's public authorities \("system"\)/);
    expect(text).toMatch(/trusts authorities a user installs on the tablet \("user"\)/);
    expect(text).toMatch(/must trust exactly one authority, raw\/rootca/);
    expect(r.problems).toHaveLength(3);
  }, 120_000);
});
