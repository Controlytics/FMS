/**
 * "AHU is ON" gate (operator 2026-12-01, tasks/AHU-ONOFF-AND-FCR-PLAN.md § A).
 *
 * While an AHU is switched ON its filters are fixed in the air-handling unit:
 * no cleaning step, retirement, replacement, RFID change, manual status move or
 * filter move/delete may touch them until an approved request switches the AHU
 * OFF. Every such write calls `assertAhusNotRunning` BEFORE its signature
 * (validate before sign, D03-09) and again in the write where it can.
 *
 *  - Online: 409 `AHU_RUNNING`, the operator's message, `details.ahus = [{ id, name }]`.
 *    The web / tablet show it in one popup (components/ahu-running-dialog.tsx).
 *  - Offline replay: EXEMPT, like every other gate. The tablet already refused
 *    the scan from its cached running map; what it could not know (an AHU switched
 *    ON after its last refresh) is applied and recorded on the event and the audit
 *    row as `replayExemptGates: ['AHU_RUNNING']`, never silently.
 *
 * A filter's AHU is its containment parent (`asset_instances.parent_id`), the
 * same rule as `resolveAhuId` (ahu-completion-gate.ts) and the tablet's cache.
 * A retired filter has no parent and so is never gated (its retirement already
 * happened). AHU ids are shared between `asset_instances` and `ahus`.
 *
 * Under the FREEZE policy an AHU can go ON while one of its filters is mid-cycle;
 * this same gate is what freezes that cycle — no advance, checklist, bypass or
 * terminate until the AHU is OFF again. Under REFUSE such a cycle cannot exist:
 * the ON request and its approval are refused while any filter of the AHU is in
 * a cycle (ahu-state.service.ts), and a cycle START takes a share lock on the
 * AHU row (`assertAhuNotRunningTx`) so the two cannot interleave.
 */
import type { Prisma } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { AppError } from '../../lib/errors.js';

export const AHU_RUNNING_CODE = 'AHU_RUNNING';
/** The name recorded in `replayExemptGates` when a replay was let through. */
export const AHU_RUNNING_GATE = 'AHU_RUNNING';
/** The operator's wording (2026-12-01). */
export const AHU_RUNNING_MESSAGE =
  'AHU is ON — filters are fixed to the AHU in the area now. To do any action, raise a request to switch the AHU OFF.';

export interface RunningAhu {
  id: string;
  name: string;
}

/** Filter ids (each resolved to its AHU), or AHU ids directly. */
export type AhuGateTarget = readonly string[] | { ahuIds: readonly string[] };

export interface AhuGateOpts {
  /** An offline replay: never refused; the skipped gate is recorded instead. */
  isOfflineReplay?: boolean;
  /** Where the replay's skipped gates are collected (event attributes + audit afterValue). */
  replayExemptGates?: string[];
  db?: Prisma.TransactionClient;
}

const uniq = (ids: readonly (string | null | undefined)[]) =>
  [...new Set(ids.filter((x): x is string => typeof x === 'string' && x.length > 0))];

/** The 409 every refused write throws. */
export function ahuRunningError(ahus: RunningAhu[]): AppError {
  return new AppError(409, AHU_RUNNING_CODE, AHU_RUNNING_MESSAGE, { ahus });
}

/** The AHUs of these filters (containment parent), unique. */
async function ahuIdsOfFilters(filterIds: readonly string[], db: Prisma.TransactionClient): Promise<string[]> {
  const ids = uniq(filterIds);
  if (ids.length === 0) return [];
  const rows = await db.assetInstance.findMany({
    where: { id: { in: ids }, parentId: { not: null } },
    select: { parentId: true },
  });
  return uniq(rows.map((r) => r.parentId));
}

/** The ON AHUs among the target's AHUs, by name. [] when none is ON. */
export async function findRunningAhus(target: AhuGateTarget, db: Prisma.TransactionClient = prisma): Promise<RunningAhu[]> {
  const ahuIds = Array.isArray(target)
    ? await ahuIdsOfFilters(target as readonly string[], db)
    : uniq((target as { ahuIds: readonly string[] }).ahuIds);
  if (ahuIds.length === 0) return [];
  return db.ahu.findMany({
    where: { id: { in: ahuIds }, runningState: 'ON' },
    select: { id: true, name: true },
    orderBy: { name: 'asc' },
  });
}

/** Record the exemption once on a replay's list. */
function recordReplayExemption(list: string[] | undefined): void {
  if (list && !list.includes(AHU_RUNNING_GATE)) list.push(AHU_RUNNING_GATE);
}

/**
 * Refuse (online) or record (offline replay) a write on filters of an ON AHU.
 * Resolves with the AHUs found ON (empty = nothing to refuse) and whether the
 * replay exemption was used.
 */
export async function assertAhusNotRunning(
  target: AhuGateTarget,
  opts: AhuGateOpts = {},
): Promise<{ running: RunningAhu[]; exempt: boolean }> {
  const running = await findRunningAhus(target, opts.db ?? prisma);
  if (running.length === 0) return { running, exempt: false };
  if (opts.isOfflineReplay === true) {
    recordReplayExemption(opts.replayExemptGates);
    return { running, exempt: true };
  }
  throw ahuRunningError(running);
}

/**
 * The same check INSIDE a write transaction, holding a lock on the AHU row(s)
 * until the transaction ends. An approval that switches an AHU ON takes
 * `FOR UPDATE` on its row (ahu-state.service.ts) and so waits for this
 * transaction — and this one waits for it — so a write and an ON approval can
 * never both pass their checks: the write either commits before the AHU goes ON
 * or sees it ON here and is refused.
 *
 * `target`: a filter id, filter ids (each resolved to its AHU, the same rule as
 * the pre-check), or `{ ahuIds }`. Since 2026-12-02 (known limit "AHU check vs
 * transaction") every write the AHU gate refuses repeats it here — RFID
 * assign/remove, filter create/edit/move/status/delete, the cycle writes,
 * retire/replace and the stage-approval decisions — still also before the
 * signature (no password for a refused request).
 *
 * Lock order — the same in every transaction: the filter_details row first
 * (where the transaction locks one), then the AHU rows in id order, then
 * everything else, and always BEFORE the first audit row (the audit-chain lock):
 * the ON approval holds the AHU row and then audits, so a writer that audited
 * first and then waited here would deadlock with it.
 * `lock: 'update'` is for a write that will itself UPDATE the AHU rows (a delete
 * that deactivates them): two FOR SHARE holders that both upgrade deadlock.
 */
export async function assertAhuNotRunningTx(
  tx: Prisma.TransactionClient,
  target: string | AhuGateTarget,
  opts: Omit<AhuGateOpts, 'db'> & { lock?: 'share' | 'update' } = {},
): Promise<{ running: RunningAhu[]; exempt: boolean }> {
  const t: AhuGateTarget = typeof target === 'string' ? [target] : target;
  const ahuIds = Array.isArray(t)
    ? await ahuIdsOfFilters(t as readonly string[], tx)
    : uniq((t as { ahuIds: readonly string[] }).ahuIds);
  if (ahuIds.length === 0) return { running: [], exempt: false };
  const sorted = [...ahuIds].sort();
  const rows = opts.lock === 'update'
    ? await tx.$queryRaw<Array<{ id: string; name: string; running_state: string }>>`
        SELECT id, name, running_state FROM ahus WHERE id = ANY(${sorted}::uuid[]) ORDER BY id FOR UPDATE`
    : await tx.$queryRaw<Array<{ id: string; name: string; running_state: string }>>`
        SELECT id, name, running_state FROM ahus WHERE id = ANY(${sorted}::uuid[]) ORDER BY id FOR SHARE`;
  const running = rows
    .filter((r) => r.running_state === 'ON')
    .map((r) => ({ id: r.id, name: r.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (running.length === 0) return { running, exempt: false };
  if (opts.isOfflineReplay === true) {
    recordReplayExemption(opts.replayExemptGates);
    return { running, exempt: true };
  }
  throw ahuRunningError(running);
}
