// @vitest-environment node
/**
 * Per-site tablet app: the certificate authority the APK trusts is ONE file,
 * res/raw/rootca.pem, and `scripts/build-site-apk.ps1` swaps a site's
 * rootCA.pem into exactly that file (2026-10-19). These checks keep the pieces
 * pointing at each other: if the resource is renamed or the trust config stops
 * reading it, the script would build an APK that trusts nothing new.
 *
 * FE-01 (security assessment 2026-12-10, operator: "Site APK trusts only its site"):
 * a site APK also swaps in apps/android/site-apk/network_security_config.xml, which
 * trusts ONLY @raw/rootca - not Android's public authorities, not one a user installs.
 * A public authority is refused (scripts/is-public-root.mjs).
 *
 * Source-level on purpose: the Android build cannot run inside vitest.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { rootCertificates } from 'node:tls';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const repo = resolve(__dirname, '../../../../../..');
const rawRel = 'apps/android/android/app/src/main/res/raw/rootca.pem';
const nscRel = 'apps/android/android/app/src/main/res/xml/network_security_config.xml';
const nscPath = resolve(repo, nscRel);
const siteNscPath = resolve(repo, 'apps/android/site-apk/network_security_config.xml');
const scriptPath = resolve(repo, 'scripts/build-site-apk.ps1');
const publicRootCheck = resolve(repo, 'scripts/is-public-root.mjs');

/** The <certificates src="..."> values of a network_security_config.xml, comments removed. */
const anchors = (xml: string) => [...xml.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<certificates\s+src="([^"]+)"/g)].map((m) => m[1]);

describe('site APK certificate wiring', () => {
  it('the GENERAL trust config reads @raw/rootca and keeps the manual-install fallback', () => {
    const nsc = readFileSync(nscPath, 'utf8');
    expect(nsc).toMatch(/<certificates\s+src="@raw\/rootca"\s*\/>/);
    expect(nsc).toMatch(/<certificates\s+src="user"\s*\/>/);
    expect(nsc).toMatch(/<certificates\s+src="system"\s*\/>/);
  });

  it('the SITE trust config trusts only @raw/rootca, https only, nothing else', () => {
    const site = readFileSync(siteNscPath, 'utf8');
    expect(anchors(site)).toEqual(['@raw/rootca']);
    const body = site.replace(/<!--[\s\S]*?-->/g, '');
    expect(body).toMatch(/<base-config cleartextTrafficPermitted="false">/);
    expect(body.match(/<trust-anchors>/g)).toHaveLength(1);
    expect(body).not.toMatch(/domain-config|debug-overrides|cleartextTrafficPermitted="true"/);
    // It sits outside the Android project's resources: only the site build swaps it in.
    expect(siteNscPath).not.toContain(`${join('app', 'src')}`);
    expect(readFileSync(nscPath, 'utf8')).not.toBe(site);
  });

  it('the built-in file is exactly one certificate and never a key', () => {
    expect(existsSync(resolve(repo, rawRel))).toBe(true);
    const pem = readFileSync(resolve(repo, rawRel), 'utf8');
    expect(pem).not.toMatch(/PRIVATE KEY/);
    expect(pem.match(/-----BEGIN CERTIFICATE-----/g)?.length).toBe(1);
  });

  // 2026-10-21 (operator): the general APK and Setup.exe must not trust this dev
  // PC's mkcert authority. The tracked file is an inert placeholder whose key was
  // destroyed; a dev tablet gets a site APK built from the mkcert authority.
  it('the repo ships the placeholder authority, never a mkcert dev authority', () => {
    const pem = readFileSync(resolve(repo, rawRel), 'utf8');
    const der = Buffer.from(pem.replace(/-----[^-]+-----|\s/g, ''), 'base64').toString('latin1');
    expect(der).not.toMatch(/mkcert/i);
    expect(der).toContain('FMS placeholder CA - no private key exists');
  });

  it('the script swaps that same file, refuses keys, and restores it', () => {
    const ps = readFileSync(scriptPath, 'utf8');
    expect(ps).toContain(`$rawRel     = '${rawRel}'`);
    expect(ps).toMatch(/-match 'PRIVATE KEY'/);
    expect(ps).toMatch(/CA:TRUE/);
    expect(ps).toMatch(/finally \{[\s\S]*WriteAllBytes\(\$rawFile, \$original\)/);
  });

  it('the script swaps in the site-only network rules and always puts the general ones back', () => {
    const ps = readFileSync(scriptPath, 'utf8');
    expect(ps).toContain(`$nscRel     = '${nscRel}'`);
    expect(ps).toContain("$siteNscFile = Join-Path $repoRoot 'apps\\android\\site-apk\\network_security_config.xml'");
    // Both originals are read before either file is written.
    const swap = ps.slice(ps.indexOf('# --- 2. swap in, build'));
    const readNsc = swap.indexOf('$originalNsc = [System.IO.File]::ReadAllBytes($nscFile)');
    const readRaw = swap.indexOf('$original = [System.IO.File]::ReadAllBytes($rawFile)');
    expect(readNsc).toBeGreaterThan(0);
    expect(readRaw).toBeGreaterThan(0);
    for (const write of ['WriteAllBytes($rawFile, $caBytes)', 'WriteAllBytes($nscFile, $siteNscBytes)']) {
      expect(swap.indexOf(write), write).toBeGreaterThan(Math.max(readNsc, readRaw));
    }
    const fin = ps.slice(ps.lastIndexOf('finally {'));
    expect(fin).toContain('[System.IO.File]::WriteAllBytes($nscFile, $originalNsc)');
    // Restored is checked against the bytes read before the swap (the file may hold
    // uncommitted changes), and a run that died before restoring is caught next time.
    expect(fin).toMatch(/Get-Sha256Hex \(\[System\.IO\.File\]::ReadAllBytes\(\$nscFile\)\)\) -ne \(Get-Sha256Hex \$originalNsc\)/);
    expect(ps).toMatch(/holds the SITE APK network rules \(a previous run may have died\)/);
    // Gradle's copy carries the site's authority: deleted whether the build passed or not.
    expect(fin).toMatch(/if \(\$gradleRan -and \(Test-Path -LiteralPath \$builtApk\)\) \{\s*Remove-Item -LiteralPath \$builtApk/);
  });

  it('the script refuses a public authority and checks the built APK trusts only the site', () => {
    const ps = readFileSync(scriptPath, 'utf8');
    expect(ps).toContain("$publicRootCheck = Join-Path $PSScriptRoot 'is-public-root.mjs'");
    expect(ps).toMatch(/\$pub = Invoke-Captured \$node\.Source @\(\$publicRootCheck, \$RootCa\)\s*\n\s*if \(\$LASTEXITCODE -eq 3\) \{\s*\n\s*Fail /);
    expect(ps).toMatch(/if \(\$LASTEXITCODE -ne 0\) \{ Fail "Could not check whether/);
    // The public check runs in a check-only run too: before the `if ($CheckOnly)` branch.
    expect(ps.indexOf('$pub = Invoke-Captured')).toBeLessThan(ps.indexOf('if ($CheckOnly) {'));
    expect(ps).toMatch(/Get-FmsApkProblems -Apk \$builtApk [^\n]*-SiteOnlyTrust/);
  });

  // An authority issued by a public root (a public intermediate given instead of the root)
  // is public too. A throwaway CA named exactly like a public root stands in for that root.
  const openssl = [process.env.OPENSSL, 'openssl', 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe', 'C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe']
    .find((exe) => !!exe && spawnSync(exe, ['version'], { encoding: 'utf8' }).status === 0);
  it.skipIf(!openssl)('is-public-root.mjs: an authority issued by a public root is PUBLIC; one issued by a private root is not', () => {
    const now = Date.now();
    const root = rootCertificates.map((p) => new X509Certificate(p))
      .find((c) => Date.parse(c.validTo) > now && /^[A-Z]+=[\w .,-]+(\n[A-Z]+=[\w .,-]+)*$/.test(c.subject) && !c.subject.includes(','));
    expect(root).toBeTruthy();
    const subj = '/' + root!.subject.split('\n').join('/');
    const dir = mkdtempSync(join(tmpdir(), 'fms-public-int-'));
    const ossl = (...args: string[]) => {
      const r = spawnSync(openssl!, args, { encoding: 'utf8', cwd: dir });
      expect(r.status, `openssl ${args.join(' ')}: ${r.stderr}`).toBe(0);
    };
    try {
      writeFileSync(join(dir, 'ext.cnf'), 'basicConstraints=critical,CA:TRUE\n');
      ossl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'named.key', '-out', 'named.pem', '-days', '2', '-subj', subj);
      ossl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'site.key', '-out', 'site.pem', '-days', '2', '-subj', '/CN=FMS Site CA');
      ossl('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'int.key', '-out', 'int.csr', '-subj', '/CN=Issuing CA');
      ossl('x509', '-req', '-in', 'int.csr', '-CA', 'named.pem', '-CAkey', 'named.key', '-set_serial', '1', '-out', 'public-int.pem', '-days', '2', '-extfile', 'ext.cnf');
      ossl('x509', '-req', '-in', 'int.csr', '-CA', 'site.pem', '-CAkey', 'site.key', '-set_serial', '2', '-out', 'private-int.pem', '-days', '2', '-extfile', 'ext.cnf');
      const run = (f: string) => spawnSync(process.execPath, [publicRootCheck, join(dir, f)], { encoding: 'utf8' });
      const pub = run('public-int.pem');
      expect(pub.status, pub.stdout + pub.stderr).toBe(3);
      expect(pub.stdout).toMatch(/^PUBLIC CN=Issuing CA \(issued by the public authority /);
      for (const f of ['private-int.pem', 'site.pem']) {
        const p = run(f);
        expect(p.status, `${f}: ${p.stdout}${p.stderr}`).toBe(0);
        expect(p.stdout.trim()).toBe('PRIVATE');
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('is-public-root.mjs: a public authority is PUBLIC (exit 3); the placeholder and a non-certificate are not', () => {
    const now = Date.now();
    const pub = rootCertificates.find((p) => {
      const c = new X509Certificate(p);
      return Date.parse(c.validTo) > now && Date.parse(c.validFrom) < now;
    });
    expect(pub).toBeTruthy();
    const dir = mkdtempSync(join(tmpdir(), 'fms-public-root-'));
    try {
      const file = join(dir, 'public.pem');
      writeFileSync(file, pub!);
      const run = (f: string) => spawnSync(process.execPath, [publicRootCheck, f], { encoding: 'utf8' });
      const p = run(file);
      expect(p.status, p.stdout + p.stderr).toBe(3);
      expect(p.stdout).toMatch(/^PUBLIC /);
      const placeholder = run(resolve(repo, rawRel));
      expect(placeholder.status, placeholder.stdout + placeholder.stderr).toBe(0);
      expect(placeholder.stdout.trim()).toBe('PRIVATE');
      const junk = join(dir, 'not-a-cert.pem');
      writeFileSync(junk, 'hello');
      const j = run(junk);
      expect(j.status).toBe(2);
      expect(j.stdout).toMatch(/^UNREADABLE /);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  // 2026-12-02: the repo is in OneDrive, which locks the folders Gradle creates, so an in-repo
  // `gradlew clean assembleDebug` failed ("Unable to delete directory"). Gradle must build into a
  // folder outside the repo (init script + project cache dir), never `clean` inside it.
  it('the script builds outside the OneDrive repo and still proves the APK', () => {
    const ps = readFileSync(scriptPath, 'utf8');
    expect(ps).toMatch(/\$buildRoot\s*=\s*Join-Path \$env:LOCALAPPDATA/);
    expect(ps).toMatch(/gradlew\.bat --init-script \$initScript --project-cache-dir/);
    expect(ps).not.toMatch(/gradlew\.bat[^\n]*\bclean\b/);
    expect(ps).toMatch(/\$builtApk\s*=\s*Join-Path \$buildRoot/);
    // the proof that only the certificate, the network rules + signature differ is still
    // there. A release build shortens resource names (res/raw/rootca.pem -> res/Kx.pem),
    // so both files come from each APK's resource table, never a fixed path (the fixed
    // 'res/raw/rootca.pem' failed every release build, 2026-12-10).
    expect(ps).not.toContain("$rawEntry = 'res/raw/rootca.pem'");
    expect(ps).toContain('$rawEntry = $siteCheck.RootCaFile');
    expect(ps).toContain('$nscEntry = $siteCheck.NscFile');
    expect(ps).toContain('$allowed = @($rawEntry, $nscEntry, $baseCheck.RootCaFile, $baseCheck.NscFile)');
    expect(ps).toMatch(/\$allowed -contains \$k -or \$k -like 'META-INF\/\*'/);
    expect(ps).toMatch(/if \(\$siteMap\[\$nscEntry\] -eq \$baseMap\[\$baseCheck\.NscFile\]\) \{ Fail /);
  });

  // 2026-12-10 (INF-04): a debug build is debuggable (adb run-as reads the app data). The site
  // APK is a RELEASE build, checked after the build, and must carry the same key as a base APK
  // that is itself a release build - or it would not install over the general app.
  it('the script builds a release APK, checks it, and refuses a debug-built base', () => {
    const ps = readFileSync(scriptPath, 'utf8');
    expect(ps).toContain('assembleRelease --no-daemon');
    expect(ps).not.toMatch(/gradlew\.bat[^\n]*assembleDebug/);
    expect(ps).toContain("outputs\\apk\\release\\app-release.apk'");
    expect(ps).toContain(". (Join-Path $PSScriptRoot 'apk-checks.ps1')");
    expect(ps).toMatch(/\$baseCheck = Get-FmsApkProblems -Apk \$baseApk/);
    expect(ps).toMatch(/Get-FmsApkProblems -Apk \$builtApk [^\n]*-ExpectedSignerSha256 \$baseCheck\.SignerSha256/);
    expect(ps).not.toMatch(/debug key - installs/);
  });

  // 2026-12-08: the previous build leaves a .dex path of 265 characters under $buildRoot, which
  // Remove-Item (Windows PowerShell 5.1) cannot delete, so every build after the first failed
  // before Gradle ran. The folder is emptied with rd and the \\?\ long-path prefix.
  it('the script empties its build folder with a long-path delete', () => {
    const ps = readFileSync(scriptPath, 'utf8');
    expect(ps).not.toMatch(/Remove-Item \$buildRoot/);
    expect(ps).toContain('rd /s /q `"\\\\?\\$buildRoot`"');
    expect(ps).toMatch(/if \(Test-Path \$buildRoot\) \{ Fail /);
  });
});
