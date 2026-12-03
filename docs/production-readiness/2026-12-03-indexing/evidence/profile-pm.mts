// Time every database statement of one GET /pending-tasks-map (getPendingPmTasksMap) and one PM export on a *_perf DB.
//   cd apps/api && NODE_ENV=development DATABASE_URL=.../digilog_perf npx tsx <this> [map|export]
import { pathToFileURL } from 'node:url';
const dbName = new URL(process.env.DATABASE_URL ?? 'x://h/none').pathname.slice(1);
if (!/_perf\d*$/.test(dbName)) { console.error(`refusing database "${dbName}" - only *_perf`); process.exit(2); }
const REPO = 'C:/Users/hello/OneDrive - CONTROLYTICS AI PRIVATE LIMITED/SIVA_M_WORK/21cfrlogbook-DigitalFMS/apps/api/src';
const { prisma } = await import(pathToFileURL(`${REPO}/lib/prisma.ts`).href);
const what = process.argv[2] ?? 'map';
const queries: Array<{ ms: number; q: string; nParams: number }> = [];
(prisma as any).$on('query', (e: any) => {
  let n = 0; try { const p = JSON.parse(e.params); n = Array.isArray(p) ? p.reduce((a: number, x: unknown) => a + (Array.isArray(x) ? x.length : 1), 0) : 0; } catch { /* */ }
  queries.push({ ms: e.duration, q: String(e.query).replace(/\s+/g, ' ').slice(0, 150), nParams: n });
});
async function run() {
  if (what === 'map') {
    const m = await import(pathToFileURL(`${REPO}/modules/pm-schedules/pm-pending-tasks.ts`).href);
    const r = await m.getPendingPmTasksMap();
    return `AHUs in map: ${Object.keys((r as any).map ?? r).length}`;
  }
  const m = await import(pathToFileURL(`${REPO}/modules/pm-schedules/pm-export.ts`).href);
  const t0 = performance.now();
  const buf = await m.exportEntriesXlsx({} as any, 2026);
  return `xlsx ${buf.length} bytes, export call ${Math.round(performance.now() - t0)} ms`;
}
for (const pass of ['first', 'repeat']) {
  queries.length = 0;
  const t0 = performance.now();
  const info = await run();
  const total = performance.now() - t0;
  const dbMs = queries.reduce((a, q) => a + q.ms, 0);
  console.log(`\n=== ${what} ${pass}: ${Math.round(total)} ms total, ${queries.length} statements, ${dbMs} ms in the database (sum), ${info}`);
  for (const q of [...queries].sort((a, b) => b.ms - a.ms).slice(0, 8)) console.log(`  ${String(q.ms).padStart(6)} ms  params=${q.nParams}  ${q.q}`);
}
await prisma.$disconnect();
