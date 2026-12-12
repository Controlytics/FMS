import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync, openSync, closeSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { X509Certificate } from 'node:crypto';

/**
 * scripts/set-certificate.ps1 - the Start-menu "Change SSL certificate" tool, and
 * since 2026-12-04 what Setup's certificate page runs at the end of a fresh
 * install. It must take every format IT hands over (operator: "pfx, crt, key and
 * whatever formats are there") and, run by Setup (-Yes, -NonInteractive), never
 * stop on a question.
 *
 * Runs the REAL script under `powershell -NonInteractive`. -CheckOnly for the
 * formats; -RestartWith (a throwaway HTTPS server instead of the Windows service)
 * for the real switch -> prove -> roll back path. Windows + OpenSSL only.
 */
const REPO = join(__dirname, '..', '..', '..', '..', '..');
const SCRIPT = join(REPO, 'scripts', 'set-certificate.ps1');
const OPENSSL = [
  join(REPO, 'dist', 'stage', 'openssl', 'openssl.exe'),
  'C:\\Program Files\\Git\\usr\\bin\\openssl.exe',
  'C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe',
].find((p) => existsSync(p));
const PW = 'Pfx#Pa$$:w0rd!';

let dir = '';
const f = (name: string) => join(dir, name);
const sslEnv = () => {
  const cnf = join(OPENSSL!, '..', 'openssl.cnf');
  const mods = join(OPENSSL!, '..', 'ossl-modules');
  return { ...process.env, ...(existsSync(cnf) ? { OPENSSL_CONF: cnf } : {}), ...(existsSync(mods) ? { OPENSSL_MODULES: mods } : {}), T_PW: PW };
};
const ssl = (...args: string[]) => execFileSync(OPENSSL!, args, { cwd: dir, stdio: 'pipe', env: sslEnv() });

function makeCa(name: string, subject: string, issuer?: string) {
  ssl('genrsa', '-out', `${name}.key`, '2048');
  if (!issuer) {
    ssl('req', '-x509', '-new', '-key', `${name}.key`, '-sha256', '-days', '3650', '-subj', subject,
      '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign', '-out', `${name}.pem`);
    return;
  }
  writeFileSync(f('ca.ext'), 'basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid,issuer\n');
  ssl('req', '-new', '-key', `${name}.key`, '-subj', subject, '-out', `${name}.csr`);
  ssl('x509', '-req', '-in', `${name}.csr`, '-CA', `${issuer}.pem`, '-CAkey', `${issuer}.key`, '-CAcreateserial', '-days', '1825', '-sha256', '-extfile', 'ca.ext', '-out', `${name}.pem`);
}
function makeLeaf(name: string, issuer: string, san: string) {
  ssl('genrsa', '-out', `${name}.key`, '2048');
  writeFileSync(f(`${name}.ext`), `basicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid,issuer\nsubjectAltName=${san}\n`);
  ssl('req', '-new', '-key', `${name}.key`, '-subj', `/CN=${name}`, '-out', `${name}.csr`);
  ssl('x509', '-req', '-in', `${name}.csr`, '-CA', `${issuer}.pem`, '-CAkey', `${issuer}.key`, '-CAcreateserial', '-days', '60', '-sha256', '-extfile', `${name}.ext`, '-out', `${name}.crt`);
}
const cat = (out: string, ...parts: string[]) => writeFileSync(f(out), parts.map((p) => readFileSync(f(p), 'utf8')).join(''));
const fp = (file: string) => new X509Certificate(readFileSync(file, 'utf8').match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/)![0]).fingerprint256;

type Result = {
  ok: boolean; reason?: string; subject?: string; names?: string[]; rootSubject?: string;
  tabletRoot?: string | null; checkOnly?: boolean; namesOnly?: boolean; openAt?: string;
};

/** A process, awaited: a blocked worker (spawnSync) cannot answer vitest's own messages. */
function spawnWait(cmd: string, args: string[], opts: Parameters<typeof spawn>[2], ms: number) {
  return new Promise<{ status: number | null; timedOut: boolean }>((resolve) => {
    const p = spawn(cmd, args, { ...opts, windowsHide: true });
    const t = setTimeout(() => { p.kill(); resolve({ status: null, timedOut: true }); }, ms);
    p.on('close', (status) => { clearTimeout(t); resolve({ status, timedOut: false }); });
  });
}

/**
 * set-certificate.ps1 the way install.ps1 calls it: -Yes, the password as a
 * SecureString built from the environment (never on a command line). Output goes
 * to a FILE: a server started by -RestartWith must not inherit a pipe.
 */
async function run(dataRoot: string, args: Record<string, string | true>, opts: { password?: boolean; env?: Record<string, string> } = {}) {
  const result = join(dataRoot, `result-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
  // InstallDir = the throwaway data root: the script's default is the folder above
  // scripts\, i.e. the repository (its DigiLog.url shortcut lives there on a server).
  const parts = Object.entries({ ...args, DataRoot: dataRoot, InstallDir: dataRoot, NodeExe: process.execPath, OpenSsl: OPENSSL!, Yes: true, ResultFile: result })
    .map(([k, v]) => (v === true ? `-${k}` : `-${k} '${v}'`));
  if (opts.password) parts.push('-Password (ConvertTo-SecureString $env:T_PW -AsPlainText -Force)');
  const log = join(dataRoot, 'run.log');
  const fd = openSync(log, 'w');
  let r;
  try {
    r = await spawnWait('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
      `& '${SCRIPT}' ${parts.join(' ')}; exit $LASTEXITCODE`],
    { stdio: ['ignore', fd, fd], env: { ...sslEnv(), ...opts.env } }, 240_000);
  } finally { closeSync(fd); }
  const out = readFileSync(log, 'utf8');
  const json: Result | null = existsSync(result) ? JSON.parse(readFileSync(result, 'utf8').replace(/^\uFEFF/, '')) : null;
  return { code: r.status, timedOut: r.timedOut, out, json };
}

function newDataRoot(name: string, port: number, addresses: string[], tls?: { key: string; cert: string }) {
  const root = f(name);
  mkdirSync(join(root, 'config'), { recursive: true });
  writeFileSync(join(root, 'config', 'digilog.env'), `PORT=${port}\r\n${tls ? `TLS_KEY_PATH=${tls.key}\r\nTLS_CERT_PATH=${tls.cert}\r\n` : ''}`);
  writeFileSync(join(root, 'config', 'digilog-addresses.ini'), `[server]\r\n${addresses.map((a) => `address = ${a}`).join('\r\n')}\r\n[ports]\r\napi = ${port}\r\n`);
  return root;
}
const freePort = () => new Promise<number>((res) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)); }); });

describe.skipIf(process.platform !== 'win32' || !OPENSSL)('set-certificate.ps1: every format IT hands over (Setup, 2026-12-04)', () => {
  let check = '';
  let legacyPfx = false;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'fms-setcert-'));
    makeCa('root', '/O=Test Co/CN=Test Root CA');
    makeCa('inter', '/O=Test Co/CN=Test Issuing CA', 'root');
    makeLeaf('leaf', 'inter', 'DNS:fms.example.test,IP:10.9.8.7');
    makeLeaf('fqdn', 'inter', 'DNS:fms.company.test');
    cat('chain.pem', 'leaf.crt', 'inter.pem');
    cat('bundle-with-key.pem', 'leaf.crt', 'inter.pem', 'leaf.key');
    cat('fqdn-chain.pem', 'fqdn.crt', 'inter.pem');
    ssl('x509', '-in', 'leaf.crt', '-outform', 'DER', '-out', 'leaf.cer');
    ssl('x509', '-in', 'inter.pem', '-outform', 'DER', '-out', 'inter.cer');
    ssl('x509', '-in', 'root.pem', '-outform', 'DER', '-out', 'root.cer');
    ssl('pkcs8', '-topk8', '-nocrypt', '-in', 'leaf.key', '-outform', 'DER', '-out', 'leaf-key.der');
    ssl('pkcs8', '-topk8', '-v2', 'aes-256-cbc', '-in', 'leaf.key', '-out', 'leaf-enc.key', '-passout', 'env:T_PW');
    ssl('pkcs8', '-topk8', '-v2', 'aes-256-cbc', '-in', 'leaf.key', '-outform', 'DER', '-out', 'leaf-enc.der', '-passout', 'env:T_PW');
    ssl('crl2pkcs7', '-nocrl', '-certfile', 'leaf.crt', '-certfile', 'inter.pem', '-out', 'chain.p7b');
    ssl('crl2pkcs7', '-nocrl', '-certfile', 'leaf.crt', '-certfile', 'inter.pem', '-outform', 'DER', '-out', 'chain-der.p7b');
    ssl('crl2pkcs7', '-nocrl', '-certfile', 'inter.pem', '-outform', 'DER', '-out', 'inter.p7b');
    ssl('pkcs12', '-export', '-in', 'leaf.crt', '-inkey', 'leaf.key', '-certfile', 'inter.pem', '-out', 'modern.pfx', '-passout', 'env:T_PW');
    ssl('pkcs12', '-export', '-in', 'leaf.crt', '-inkey', 'leaf.key', '-out', 'leaf-only.pfx', '-passout', 'env:T_PW');
    try {
      ssl('pkcs12', '-export', '-legacy', '-in', 'leaf.crt', '-inkey', 'leaf.key', '-certfile', 'inter.pem', '-out', 'legacy.pfx', '-passout', 'env:T_PW');
      legacyPfx = true;
    } catch { legacyPfx = false; }
    check = newDataRoot('check-root', 39999, ['10.9.8.7']);
  }, 120_000);
  afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

  async function accepted(args: Record<string, string | true>, password = false) {
    const r = await run(check, { CheckOnly: true, RootCa: f('root.pem'), ...args }, { password });
    expect(r.timedOut, r.out).toBe(false);
    expect(r.json, r.out).not.toBeNull();
    expect(r.json!.reason ?? '', r.out).toBe('');
    expect(r.json!.ok).toBe(true);
    expect(r.json!.subject).toMatch(/CN=leaf/);
    expect(r.json!.rootSubject).toMatch(/Test Root CA/);
    expect(r.code).toBe(0);
  }
  async function refused(args: Record<string, string | true>, opts: { password?: boolean; env?: Record<string, string> } = {}) {
    const r = await run(check, { CheckOnly: true, ...args }, opts);
    expect(r.timedOut, r.out).toBe(false);
    expect(r.code, r.out).toBe(1);
    expect(r.json, r.out).not.toBeNull();
    expect(r.json!.ok).toBe(false);
    return r.json!.reason ?? '';
  }

  it('.pfx with its password (modern encryption)', async () => {
    await accepted({ Pfx: f('modern.pfx') }, true);
  }, 60_000);
  it('.pfx in the old encryption (RC2 / 3DES)', async (ctx) => {
    if (!legacyPfx) ctx.skip();
    await accepted({ Pfx: f('legacy.pfx') }, true);
  }, 60_000);
  it('.pfx without its intermediate, plus a separate chain file', async () => {
    await accepted({ Pfx: f('leaf-only.pfx'), ChainFile: f('inter.pem') }, true);
  }, 60_000);
  it('.crt (PEM, with its chain) + .key', async () => {
    await accepted({ CertFile: f('chain.pem'), KeyFile: f('leaf.key') });
  }, 60_000);
  it('one PEM file holding certificate, chain AND key', async () => {
    await accepted({ CertFile: f('bundle-with-key.pem') });
  }, 60_000);
  it('.cer (DER) + DER key + DER intermediate as the chain file + DER root', async () => {
    await accepted({ CertFile: f('leaf.cer'), KeyFile: f('leaf-key.der'), ChainFile: f('inter.cer'), RootCa: f('root.cer') });
  }, 60_000);
  it('.crt + .key + intermediate as a .p7b chain file', async () => {
    await accepted({ CertFile: f('leaf.crt'), KeyFile: f('leaf.key'), ChainFile: f('inter.p7b') });
  }, 60_000);
  it('.p7b chain (PEM) + .key', async () => {
    await accepted({ CertFile: f('chain.p7b'), KeyFile: f('leaf.key') });
  }, 60_000);
  it('.p7b chain (DER) + .key', async () => {
    await accepted({ CertFile: f('chain-der.p7b'), KeyFile: f('leaf.key') });
  }, 60_000);
  it('a password-protected key, PEM and DER, with its password', async () => {
    await accepted({ CertFile: f('chain.pem'), KeyFile: f('leaf-enc.key') }, true);
    await accepted({ CertFile: f('chain.pem'), KeyFile: f('leaf-enc.der') }, true);
  }, 120_000);

  it('a password-protected key without its password: refused at once, no question asked', async () => {
    for (const key of ['leaf-enc.key', 'leaf-enc.der']) {
      expect(await refused({ RootCa: f('root.pem'), CertFile: f('chain.pem'), KeyFile: f(key) })).toMatch(/protected by a password/);
    }
  }, 120_000);

  it('a wrong password: refused at once, no question asked (.pfx and a protected key)', async () => {
    expect(await refused({ RootCa: f('root.pem'), Pfx: f('modern.pfx') }, { password: true, env: { T_PW: 'wrong-password' } }))
      .toMatch(/\.pfx password is wrong/);
    expect(await refused({ RootCa: f('root.pem'), CertFile: f('chain.pem'), KeyFile: f('leaf-enc.der') }, { password: true, env: { T_PW: 'wrong-password' } }))
      .toMatch(/password for the private key is wrong/);
  }, 120_000);

  it('a .p7b or .cer with no key file: refused before anything is read, naming the key', async () => {
    for (const cert of ['chain.p7b', 'leaf.cer']) {
      expect(await refused({ RootCa: f('root.pem'), CertFile: f(cert) })).toMatch(/No private key given/);
    }
  }, 120_000);

  it('a file that is no certificate at all: refused, naming the formats it reads', async () => {
    writeFileSync(f('junk.crt'), 'not a certificate');
    expect(await refused({ CertFile: f('junk.crt'), KeyFile: f('leaf.key') })).toMatch(/No certificate could be read .*PEM, DER/);
  }, 60_000);

  it('a certificate naming only a server NAME is refused until that name is one of the server addresses', async () => {
    expect(await refused({ RootCa: f('root.pem'), CertFile: f('fqdn-chain.pem'), KeyFile: f('fqdn.key') }))
      .toMatch(/fms\.company\.test.*Browsers and tablets would refuse it/);
    const named = newDataRoot('named-root', 39999, ['10.9.8.7', 'fms.company.test']);
    const r = await run(named, { CheckOnly: true, RootCa: f('root.pem'), CertFile: f('fqdn-chain.pem'), KeyFile: f('fqdn.key') });
    expect(r.json?.ok, r.out).toBe(true);
    expect(r.json!.names).toEqual(['fms.company.test']);
    expect(r.json!.namesOnly).toBe(true);
    // Where to open FMS: the server's own name, never the certificate's pattern
    // (2026-12-08: "https://*.granulesindia.com:443" was printed).
    expect(r.json!.openAt).toBe('https://fms.company.test:39999');
    expect(r.out).toMatch(/must use https:\/\/fms\.company\.test:39999 - not an IP address/);
  }, 120_000);

  it('a WILDCARD certificate: FMS opens at the server name it covers, not at the pattern', async () => {
    makeLeaf('wild', 'inter', 'DNS:*.company.test,DNS:company.test');
    cat('wild-chain.pem', 'wild.crt', 'inter.pem');
    const named = newDataRoot('wild-root', 39999, ['10.9.8.7', 'glsfms.company.test']);
    const r = await run(named, { CheckOnly: true, RootCa: f('root.pem'), CertFile: f('wild-chain.pem'), KeyFile: f('wild.key') });
    expect(r.json?.ok, r.out).toBe(true);
    expect(r.json!.openAt).toBe('https://glsfms.company.test:39999');
    expect(r.out).toMatch(/must use https:\/\/glsfms\.company\.test:39999 - not an IP address/);
    expect(r.out).not.toMatch(/https:\/\/\*\./);
  }, 120_000);

  it('no copy of a certificate or key is left behind by a check (all of the above ran)', () => {
    const custom = join(check, 'custom-cert');
    const left = existsSync(custom) ? readdirSync(custom, { recursive: true }).map(String) : [];
    expect(left).toEqual([]);
  });
});

/**
 * The real switch: digilog.env is pointed at the new files, the "service" restarts
 * (a throwaway HTTPS server reading digilog.env, -RestartWith), and the script
 * proves the server SERVES the new certificate - or puts everything back.
 */
describe.skipIf(process.platform !== 'win32' || !OPENSSL)('set-certificate.ps1: switch, prove, roll back', () => {
  let port = 0;
  let dataRoot = '';
  let oldCert = '';
  const pidFile = () => join(dataRoot, 'fake-api.pid');

  beforeAll(async () => {
    if (!dir || !existsSync(dir)) dir = mkdtempSync(join(tmpdir(), 'fms-setcert-'));
    makeCa('oldroot', '/O=FMS/CN=Old Local CA');
    makeLeaf('old', 'oldroot', 'IP:127.0.0.1,DNS:localhost,IP:10.9.8.7');
    makeCa('root', '/O=Test Co/CN=Test Root CA');
    makeCa('inter', '/O=Test Co/CN=Test Issuing CA', 'root');
    makeLeaf('leaf', 'inter', 'DNS:fms.example.test,IP:10.9.8.7');
    cat('chain.pem', 'leaf.crt', 'inter.pem');
    port = await freePort();
    oldCert = f('old.crt');
    dataRoot = newDataRoot('switch-root', port, ['10.9.8.7'], { key: f('old.key'), cert: oldCert });
    // The stand-in for DigiLogAPI: serves /api/health with whatever digilog.env
    // names - or, with FAKE_STALE set, always the OLD certificate (a server that
    // "did not pick up" the new one).
    writeFileSync(join(dataRoot, 'fake-api.cjs'), `
const fs = require('fs'), https = require('https');
const env = Object.fromEntries(fs.readFileSync(process.argv[2], 'utf8').split(/\\r?\\n/).filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const key = process.env.FAKE_STALE ? ${JSON.stringify(f('old.key'))} : env.TLS_KEY_PATH;
const cert = process.env.FAKE_STALE ? ${JSON.stringify(oldCert)} : env.TLS_CERT_PATH;
https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"status":"ok"}'); })
  .listen(Number(env.PORT), '127.0.0.1', () => fs.writeFileSync(process.argv[3], String(process.pid)));
`);
    // -RestartWith: stop the previous server, start a new one, detached, no pipes.
    // FAKE_RESTART_THROW: the FIRST restart throws, as Restart-Service does when the
    // service does not stop in time; the next one (the roll-back) works.
    writeFileSync(join(dataRoot, 'restart.ps1'), `param([string]$EnvFile)
$pidFile = '${pidFile()}'
if ($env:FAKE_RESTART_THROW -and -not (Test-Path '${join(dataRoot, 'threw.marker')}')) { Set-Content '${join(dataRoot, 'threw.marker')}' 'x'; throw 'Service DigiLogAPI cannot be stopped (fake)' }
if (Test-Path $pidFile) { Stop-Process -Id ([int](Get-Content $pidFile)) -Force -ErrorAction SilentlyContinue; Remove-Item $pidFile -Force }
Start-Sleep -Milliseconds 300
Start-Process -FilePath '${process.execPath}' -ArgumentList @('"${join(dataRoot, 'fake-api.cjs')}"', ('"' + $EnvFile + '"'), '"${pidFile()}"') -WindowStyle Hidden
`);
    await spawnWait('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(dataRoot, 'restart.ps1'), '-EnvFile', join(dataRoot, 'config', 'digilog.env')], { stdio: 'ignore' }, 30_000);
    for (let i = 0; i < 50 && !existsSync(pidFile()); i++) await new Promise((r) => setTimeout(r, 200));
    expect(existsSync(pidFile())).toBe(true);
  }, 180_000);
  afterAll(() => {
    if (dataRoot && existsSync(pidFile())) { try { process.kill(Number(readFileSync(pidFile(), 'utf8'))); } catch { /* already gone */ } }
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  const envKey = (k: string) => readFileSync(join(dataRoot, 'config', 'digilog.env'), 'utf8').match(new RegExp(`^${k}=(.*)$`, 'm'))?.[1]?.trim();
  const args = () => ({ RestartWith: join(dataRoot, 'restart.ps1'), CertFile: f('chain.pem'), KeyFile: f('leaf.key'), RootCa: f('root.pem') });

  it('a server that keeps serving the old certificate: rolled back, digilog.env as before', async () => {
    const r = await run(dataRoot, args(), { env: { FAKE_STALE: '1' } });
    expect(r.timedOut, r.out).toBe(false);
    expect(r.code, r.out).toBe(1);
    expect(r.json!.ok).toBe(false);
    expect(r.json!.reason, r.out).toMatch(/previous certificate/);
    expect(envKey('TLS_CERT_PATH')).toBe(oldCert);
  }, 300_000);

  it('a restart that throws still rolls back (it used to stop with digilog.env switched)', async () => {
    const r = await run(dataRoot, args(), { env: { FAKE_RESTART_THROW: '1' } });
    expect(r.timedOut, r.out).toBe(false);
    expect(existsSync(join(dataRoot, 'threw.marker'))).toBe(true);
    expect(r.code, r.out).toBe(1);
    expect(r.json!.reason, r.out).toMatch(/could not be restarted \(Service DigiLogAPI cannot be stopped \(fake\)\).*back on the previous certificate/);
    expect(envKey('TLS_CERT_PATH')).toBe(oldCert);
  }, 300_000);

  it('switches, proves the server serves the new certificate, and names the root the tablets need', async () => {
    // The Start-menu / desktop shortcut Setup made (localhost: the FMS's own certificate names it).
    const urlFile = join(dataRoot, 'DigiLog.url');
    writeFileSync(urlFile, `[InternetShortcut]\r\nURL=https://localhost:${port}\r\n`);
    const r = await run(dataRoot, args());
    expect(r.timedOut, r.out).toBe(false);
    expect(r.code, r.out).toBe(0);
    expect(r.json!.ok).toBe(true);
    expect(r.json!.checkOnly).toBe(false);
    const newCert = envKey('TLS_CERT_PATH')!;
    // <time>-<8 random hex>: a name nobody can create in advance (INF-01, 2026-12-10).
    expect(newCert).toMatch(/custom-cert\\\d{8}-\d{6}-[0-9a-f]{8}\\server\.crt$/);
    expect(fp(newCert)).toBe(fp(f('leaf.crt')));
    expect(r.json!.tabletRoot).toBe(join(newCert, '..', 'root-ca.pem'));
    expect(fp(r.json!.tabletRoot!)).toBe(fp(f('root.pem')));
    // Only what FMS uses stays: the conversion's working copies are gone.
    expect(readdirSync(join(newCert, '..')).sort()).toEqual(['root-ca.pem', 'server.crt', 'server.key']);
    expect(readFileSync(join(dataRoot, 'logs', 'certificate-changes.log'), 'utf8')).toMatch(/result=OK/);
    // The new certificate does not name localhost: the shortcut follows it to an address it covers.
    expect(r.json!.openAt).toBe(`https://10.9.8.7:${port}`);
    expect(readFileSync(urlFile, 'utf8')).toMatch(new RegExp(`^URL=https://10\\.9\\.8\\.7:${port}\\r?$`, 'm'));
  }, 300_000);
});
