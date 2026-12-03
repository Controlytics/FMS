// Time GET /api/stage-approvals' service on a *_perf DB: paged pages vs the unpaged (old-client) call.
//   cd apps/api && DATABASE_URL=.../digilog_perf npx tsx <this>
import { pathToFileURL } from 'node:url';
const dbName = new URL(process.env.DATABASE_URL ?? 'x://h/none').pathname.slice(1);
if (!/_perf\d*$/.test(dbName)) { console.error(`refusing database "${dbName}" - only *_perf`); process.exit(2); }
const REPO = 'C:/Users/hello/OneDrive - CONTROLYTICS AI PRIVATE LIMITED/SIVA_M_WORK/21cfrlogbook-DigitalFMS/apps/api/src';
const { stageApprovalService } = await import(pathToFileURL(`${REPO}/modules/stage-approvals/service.ts`).href);
const { prisma } = await import(pathToFileURL(`${REPO}/lib/prisma.ts`).href);
const sa = { userId: 'sa', userRole: 'SUPER_ADMIN', userSub: 'sa', ipAddress: '127.0.0.1', userAgent: 't', sessionId: 's' };
const qa = { ...sa, userRole: 'QA', userSub: '00000000-0000-0000-0000-000000000000' };
async function time(label: string, fn: () => Promise<any>) {
  for (const pass of ['first', 'repeat']) {
    const t0 = performance.now();
    let out: string;
    try { const r = await fn(); out = `${r.data.length} rows + ${r.pending?.length ?? 0} pinned pending, total ${r.total ?? "-"}${r.totalCapped ? "+" : ""}`; }
    catch (e: any) { out = `refused ${e.statusCode} ${e.code}`; }
    console.log(`${label.padEnd(44)} ${pass.padEnd(6)} ${String(Math.round(performance.now() - t0)).padStart(6)} ms  ${out}`);
  }
}
const M = '2026-09-17T00:00:00.000Z';
const Y = '2025-10-17T00:00:00.000Z';
await time('SA 30 days, page 1 x 50', () => stageApprovalService.list(sa, { from: M, page: 1, limit: 50 }));
await time('SA 30 days, page 100 x 50', () => stageApprovalService.list(sa, { from: M, page: 100, limit: 50 }));
await time('SA 1 year, page 1 x 50', () => stageApprovalService.list(sa, { from: Y, page: 1, limit: 50 }));
await time('SA 30 days, page 1 x 500', () => stageApprovalService.list(sa, { from: M, page: 1, limit: 500 }));
await time('QA 30 days, page 1 x 50 (role scope)', () => stageApprovalService.list(qa, { from: M, page: 1, limit: 50 }));
await time('SA 30 days, unpaged (old app)', () => stageApprovalService.list(sa, { from: M }));
await time('SA 1 year, unpaged (old app)', () => stageApprovalService.list(sa, { from: Y }));
await prisma.$disconnect();
