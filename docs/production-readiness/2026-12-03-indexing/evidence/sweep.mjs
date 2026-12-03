// Read-only endpoint sweep against a perf API (default https://localhost:3100; PERF_USER + PERF_PASS = a perf account): every URL twice (first view,
// then repeat), status + time + size. Signs in as the throwaway perf_sa_idx (SUPER_ADMIN on the *_perf copy).
//   NODE_TLS_REJECT_UNAUTHORIZED=0 node sweep.mjs <urls.txt> <out.json>
import { readFileSync, writeFileSync } from 'node:fs';
const [urlsFile, outFile] = process.argv.slice(2);
const target = process.env.PERF_TARGET ?? 'https://localhost:3100';
const login = await fetch(`${target}/api/auth/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: process.env.PERF_USER ?? 'perf_sa_idx', password: process.env.PERF_PASS, force: true, client: 'web' }),
});
const { token } = await login.json();
if (!token) { console.error('login failed', login.status); process.exit(1); }
const urls = readFileSync(urlsFile, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
const results = [];
async function one(url) {
  const t0 = performance.now();
  const r = await fetch(`${target}${url}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(60_000) }).catch((e) => ({ status: 0, err: e }));
  const body = r.status ? await r.arrayBuffer() : new ArrayBuffer(0);
  return { status: r.status, ms: Math.round(performance.now() - t0), kb: Math.round(body.byteLength / 1024), code: r.status >= 400 ? (() => { try { return JSON.parse(Buffer.from(body).toString()).error; } catch { return ''; } })() : '' };
}
for (const url of urls) {
  const first = await one(url);
  const repeat = await one(url);
  results.push({ url, first, repeat });
  console.log(`${String(first.status).padEnd(4)} ${String(first.ms).padStart(6)} ms  ${String(repeat.ms).padStart(6)} ms  ${String(first.kb).padStart(6)} KB  ${url}${first.code ? '  ' + first.code : ''}`);
}
writeFileSync(outFile, JSON.stringify({ at: new Date().toISOString(), target, results }, null, 2));
