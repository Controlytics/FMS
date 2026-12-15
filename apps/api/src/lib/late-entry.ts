/**
 * "Entered late" — security audit 2026-12-10 LOG-11, operator decision 2026-12-14
 * ("Flag late entries", with "Shorter limit (72 h)" in offline-time-window.ts).
 *
 * A step the tablet did offline is recorded with the time the operator did it
 * (offlinePerformedAt) — that is the point of offline work, and it is right. The
 * server cannot prove that time, though: it is what the client sends. So the
 * Cleaning Record shows, per cycle, how long after its recorded time the
 * server received the latest-arriving step, when that delay is
 * LATE_ENTRY_THRESHOLD_HOURS or more. Nothing is refused here.
 *
 * Only REPLAYED steps count. `created_at - performed_at` alone is not the
 * signal: the Super Admin console edits an event's performed time, a manual
 * status change and a manual cycle store a chosen time, and none of those is
 * an offline entry. A replayed step is one of:
 *   - `attributes.__offlineReplay = true`  start / complete / terminate (since 2026-12-14)
 *   - `attributes.__offlineEntry = true`   advance / bypass (since 2026-07-10)
 *   - `attributes.offlinePerformedAt`      submit-checklist
 * (all three are written only when `offlineTime` is set, i.e. on a replay).
 * Replays recorded before those markers existed are not flagged.
 *
 * `created_at` is the moment the server stored the step (column default, never
 * written by the replay). A JSON/BAK restore carries it over unchanged.
 */
import { prisma } from './prisma.js';

/** A replayed step this many hours (or more) after its recorded time is flagged. */
export const LATE_ENTRY_THRESHOLD_HOURS = 4;

/**
 * For each cycle with at least one replayed step that reached the server
 * LATE_ENTRY_THRESHOLD_HOURS or more after its recorded time: the largest such
 * delay, in whole minutes. Cycles without one are absent from the map.
 *
 * One bind parameter for the whole page and one `cycle_id` index probe per
 * cycle (the getCycles performer pattern, P-5), so a long page costs no scan of
 * filter_events.
 */
export async function loadLateEntryMinutes(cycleIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (cycleIds.length === 0) return out;
  const rows = await prisma.$queryRaw<Array<{ cycle_id: string; late_minutes: number | null }>>`
    SELECT c.id::text AS cycle_id,
      (SELECT floor(max(extract(epoch FROM (fe.created_at - fe.performed_at))) / 60)::int
         FROM filter_events fe
        WHERE fe.cycle_id = c.id
          AND fe.created_at - fe.performed_at >= make_interval(hours => ${LATE_ENTRY_THRESHOLD_HOURS}::int)
          AND (fe.attributes->>'__offlineReplay' = 'true'
            OR fe.attributes->>'__offlineEntry' = 'true'
            OR fe.attributes ? 'offlinePerformedAt')) AS late_minutes
    FROM unnest(${cycleIds}::uuid[]) AS c(id)`;
  for (const r of rows) {
    if (r.late_minutes !== null && r.late_minutes !== undefined) out.set(r.cycle_id, Number(r.late_minutes));
  }
  return out;
}
