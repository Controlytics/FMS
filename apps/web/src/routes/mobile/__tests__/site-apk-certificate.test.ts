/**
 * Per-site tablet app: the certificate authority the APK trusts is ONE file,
 * res/raw/rootca.pem, and `scripts/build-site-apk.ps1` swaps a site's
 * rootCA.pem into exactly that file (2026-10-19). These checks keep the pieces
 * pointing at each other: if the resource is renamed or the trust config stops
 * reading it, the script would build an APK that trusts nothing new.
 *
 * Source-level on purpose: the Android build cannot run inside vitest.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const repo = resolve(__dirname, '../../../../../..');
const rawRel = 'apps/android/android/app/src/main/res/raw/rootca.pem';
const nscPath = resolve(repo, 'apps/android/android/app/src/main/res/xml/network_security_config.xml');
const scriptPath = resolve(repo, 'scripts/build-site-apk.ps1');

describe('site APK certificate wiring', () => {
  it('the trust config reads @raw/rootca and keeps the manual-install fallback', () => {
    const nsc = readFileSync(nscPath, 'utf8');
    expect(nsc).toMatch(/<certificates\s+src="@raw\/rootca"\s*\/>/);
    expect(nsc).toMatch(/<certificates\s+src="user"\s*\/>/);
    expect(nsc).toMatch(/<certificates\s+src="system"\s*\/>/);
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

  // 2026-12-02: the repo is in OneDrive, which locks the folders Gradle creates, so an in-repo
  // `gradlew clean assembleDebug` failed ("Unable to delete directory"). Gradle must build into a
  // folder outside the repo (init script + project cache dir), never `clean` inside it.
  it('the script builds outside the OneDrive repo and still proves the APK', () => {
    const ps = readFileSync(scriptPath, 'utf8');
    expect(ps).toMatch(/\$buildRoot\s*=\s*Join-Path \$env:LOCALAPPDATA/);
    expect(ps).toMatch(/gradlew\.bat --init-script \$initScript --project-cache-dir/);
    expect(ps).not.toMatch(/gradlew\.bat[^\n]*\bclean\b/);
    expect(ps).toMatch(/\$builtApk\s*=\s*Join-Path \$buildRoot/);
    // the proof that only the certificate + signature differ is still there
    expect(ps).toMatch(/\$k -eq \$rawEntry -or \$k -like 'META-INF\/\*'/);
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
