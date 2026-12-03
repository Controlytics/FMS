// Before/after table of two sweep JSON files: every URL whose first or repeat time changed by >= 100 ms or whose
// status changed, plus totals. Prints markdown.
//   node compare.cjs before.json after.json
const [a, b] = process.argv.slice(2).map((f) => require(f));
const before = new Map(a.results.map((r) => [r.url, r]));
const rows = [];
let n = 0; let sumBefore = 0; let sumAfter = 0; let over1s = [0, 0]; let failed = [0, 0];
for (const r of b.results) {
  const o = before.get(r.url);
  if (!o) { rows.push({ url: r.url, o: null, r }); continue; }
  n++;
  sumBefore += o.first.ms; sumAfter += r.first.ms;
  if (o.first.ms >= 1000) over1s[0]++; if (r.first.ms >= 1000) over1s[1]++;
  if (o.first.status >= 400) failed[0]++; if (r.first.status >= 400) failed[1]++;
  const changed = o.first.status !== r.first.status || Math.abs(o.first.ms - r.first.ms) >= 100 || Math.abs(o.repeat.ms - r.repeat.ms) >= 100;
  if (changed) rows.push({ url: r.url, o, r });
}
for (const r of a.results) if (!b.results.find((x) => x.url === r.url)) rows.push({ url: r.url, o: r, r: null });
const cell = (x) => (x ? `${x.first.status} · ${x.first.ms} / ${x.repeat.ms} ms${x.first.code ? ` ${x.first.code}` : ''}` : '—');
console.log('| Endpoint | Before: status · first / repeat | After: status · first / repeat |');
console.log('|---|---|---|');
for (const { url, o, r } of rows.sort((x, y) => (y.o?.first.ms ?? 0) - (x.o?.first.ms ?? 0))) {
  console.log(`| \`${url.replace(/\|/g, '%7C')}\` | ${cell(o)} | ${cell(r)} |`);
}
console.log(`\nSame ${n} URLs: first-call total ${sumBefore} ms -> ${sumAfter} ms; calls >= 1 s: ${over1s[0]} -> ${over1s[1]}; errors: ${failed[0]} -> ${failed[1]}.`);
