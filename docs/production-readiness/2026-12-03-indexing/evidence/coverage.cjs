// Per-module coverage table from the before/after sweeps: endpoints called, worst first call before / after.
//   node coverage.cjs before.json after.json routes.tsv
const fs = require('fs');
const [a, b, tsv] = process.argv.slice(2);
const before = require(a).results; const after = require(b).results;
const mod = (u) => {
  const p = u.split('?')[0].split('/').filter(Boolean); // api, x, y
  if (p[1] === 'super-admin') return 'super-admin (Filter Data Management data API)';
  if (p[1] === 'debug') return 'debug-traces';
  return p[1];
};
const routes = fs.readFileSync(tsv, 'utf8').trim().split('\n').map((l) => l.split('\t'));
const getCount = new Map();
for (const r of routes) { const m = mod(r[2]); getCount.set(m, (getCount.get(m) ?? 0) + 1); }
const g = new Map();
for (const [list, key] of [[before, 'b'], [after, 'a']]) {
  for (const r of list) {
    const m = mod(r.url);
    const e = g.get(m) ?? { urls: new Set(), b: 0, a: 0, bErr: 0, aErr: 0 };
    e.urls.add(r.url);
    e[key] = Math.max(e[key], r.first.ms);
    if (r.first.status >= 500 || (r.first.status === 400 && r.first.code !== 'PAGE_TOO_LARGE')) e[key + 'Err']++;
    g.set(m, e);
  }
}
console.log('| Module (API prefix) | GET routes in code | Calls swept | Worst first call before | Worst first call after |');
console.log('|---|---|---|---|---|');
for (const [m, e] of [...g.entries()].sort((x, y) => y[1].b - x[1].b)) {
  console.log(`| ${m} | ${getCount.get(m) ?? '—'} | ${e.urls.size} | ${e.b} ms${e.bErr ? ` (${e.bErr} failed)` : ''} | ${e.a} ms${e.aErr ? ` (${e.aErr} failed)` : ''} |`);
}
const notSwept = [...getCount.keys()].filter((m) => !g.has(m));
console.log(`\nModules with GET routes not swept: ${notSwept.join(', ') || 'none'}`);
