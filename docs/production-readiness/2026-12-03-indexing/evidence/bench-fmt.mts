// Micro-benchmark: cost of lib/format-datetime.ts formatters per call (hypothesis for I-6: a new Intl formatter each call).
import { pathToFileURL } from 'node:url';
const REPO = 'C:/Users/hello/OneDrive - CONTROLYTICS AI PRIVATE LIMITED/SIVA_M_WORK/21cfrlogbook-DigitalFMS/apps/api/src';
const f = await import(pathToFileURL(`${REPO}/lib/format-datetime.ts`).href);
const c = await import(pathToFileURL(`${REPO}/lib/format-date-column.ts`).href);
const N = 17_000;
for (const dateFormat of ['DD/MM/YYYY', 'YYYY-MM-DD', 'DD-MMM-YYYY']) {
  const cfg = { dateFormat, timeFormat: '24h', timezone: 'Asia/Kolkata' } as any;
  const d = new Date('2026-07-01T09:15:00Z');
  let t0 = performance.now(); for (let i = 0; i < N; i++) f.formatDateTimeWith(cfg, d); const dt = performance.now() - t0;
  t0 = performance.now(); for (let i = 0; i < N; i++) c.formatDateColumnWith(cfg, d); const dc = performance.now() - t0;
  console.log(`${dateFormat}: formatDateTimeWith ${N}x = ${Math.round(dt)} ms; formatDateColumnWith ${N}x = ${Math.round(dc)} ms; sample "${f.formatDateTimeWith(cfg, d)}" / "${c.formatDateColumnWith(cfg, d)}"`);
}
