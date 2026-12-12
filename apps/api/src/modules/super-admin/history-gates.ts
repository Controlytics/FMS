/**
 * DB-12 deletes (operator 2026-12-12, "Refuse them"): the four Filter Data Management deletes that
 * could leave history pointing to nothing, or destroy it with the record, are refused while history
 * still points to the record (409 HAS_HISTORY, `lib/history-links.ts`). Each check runs twice with the
 * same code: as a preHandler BEFORE the signature (D03-09: a refusal costs no password and writes no
 * REAUTH_* row), and inside the write's transaction after its locks (`db` = the transaction).
 * A record that does not exist passes here; the handler answers 404 as before.
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { assertNoHistoryLinks, sendHistoryLinksError, HISTORY_LINKS_REASON } from '../../lib/history-links.js';
import { formatDateColumnWith } from '../../lib/format-date-column.js';
import { getDatetimeConfig } from '../../lib/format-datetime.js';

type Db = Prisma.TransactionClient;

/** A retired filter (the retirement record's delete removes the filter itself). */
export async function assertRetiredFilterHasNoHistory(id: string, db: Db = prisma): Promise<void> {
  const filter = await db.assetInstance.findFirst({ where: { id, status: 'Retired' }, select: { name: true } });
  if (!filter) return;
  // The wording kept from the 2026-08-27 refusal, which named cycles, events, tags and children.
  await assertNoHistoryLinks('asset_instances', [id],
    (linked) => `"${filter.name}" cannot be deleted — it still has ${linked}. Delete or reassign those first, or use Unretire instead.`,
    db);
}

/** Unretire deletes the replacement filter fitted in the retired filter's place. */
export async function assertReplacementFilterHasNoHistory(
  retiredFilterId: string,
  replacementFilterId: string | null,
  db: Db = prisma,
): Promise<void> {
  if (!replacementFilterId) return;
  const [retired, replacement] = await Promise.all([
    db.assetInstance.findUnique({ where: { id: retiredFilterId }, select: { name: true } }),
    db.assetInstance.findUnique({ where: { id: replacementFilterId }, select: { name: true } }),
  ]);
  if (!replacement) return;
  await assertNoHistoryLinks('asset_instances', [replacementFilterId],
    (linked) => `"${retired?.name ?? retiredFilterId}" cannot be unretired — Unretire deletes its replacement filter `
      + `"${replacement.name}", which still has ${linked}. ${HISTORY_LINKS_REASON}`,
    db);
}

/** A cleaning cycle: its own filter events (steps) are history too, like its stage approvals. */
export async function assertCycleHasNoHistory(id: string, db: Db = prisma): Promise<void> {
  const cycle = await db.cleaningCycle.findUnique({ where: { id }, select: { cycleCode: true } });
  if (!cycle) return;
  await assertNoHistoryLinks('cleaning_cycles', [id],
    (linked) => `Cleaning cycle ${cycle.cycleCode} cannot be deleted — it still has ${linked}. ${HISTORY_LINKS_REASON} `
      + 'A filter event can be deleted on its own, in the Lifecycle panel of its cycle.',
    db);
}

/** A PM visit (schedule entry). */
export async function assertPmVisitHasNoHistory(id: string, db: Db = prisma): Promise<void> {
  const visit = await db.pmScheduleEntry.findUnique({
    where: { id },
    select: { plannedDate: true, schedule: { select: { entityId: true } } },
  });
  if (!visit) return;
  const ahuId = visit.schedule?.entityId;
  const ahu = ahuId ? await db.assetInstance.findUnique({ where: { id: ahuId }, select: { name: true } }) : null;
  const day = formatDateColumnWith(await getDatetimeConfig(), visit.plannedDate);
  await assertNoHistoryLinks('pm_schedule_entries', [id],
    (linked) => `The PM visit of ${day} for "${ahu?.name ?? ahuId ?? 'unknown AHU'}" cannot be deleted — it still has `
      + `${linked}. ${HISTORY_LINKS_REASON}`,
    db);
}

/**
 * The preHandler form: placed BEFORE requireDataEditReauth. Sends the 409 itself (the one HAS_HISTORY
 * shape, `blockers` at the top); any other error goes on to the error handler.
 */
export function historyGatePreHandler(check: (req: FastifyRequest) => Promise<void>) {
  return async (req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | void> => {
    try {
      await check(req);
    } catch (e) {
      if (sendHistoryLinksError(reply, e)) return reply;
      throw e;
    }
  };
}
