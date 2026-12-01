/**
 * The cleaning-stage remark (operator decision D1, 2026-12-01): every stage
 * scan - web and tablet, single filter or a 50-100 tag batch, the dryer start
 * and the drying panel - carries the operator's remark. One remark per scan; a
 * batch applies its one remark to every tag. The auto-generated fallback text
 * is gone from both clients.
 *
 * ONE function, called twice (D03-09): by the route BEFORE the re-auth gate,
 * so a request that will be refused costs no signature, and by `prepareAdvance`
 * for every other caller (bulk items, the composed advance + checklist). Both
 * calls see the same input, so they cannot disagree.
 *
 * The length rule (`@digilog/shared` remarks.ts, `remark` >= 3 after trimming)
 * is measured on what the operator TYPED, as the web and tablet measure it;
 * the stored text is the sanitised copy (stripHtml, unchanged contract), which
 * must still be non-empty.
 *
 * Offline replay is EXEMPT (rule 3 of the plan): a tablet built before this
 * change queued its stage scans without a remark, and refusing them on replay
 * would lose recorded work. The skip is recorded as `REMARKS` in
 * `replayExemptGates`, so it is a visible fact on the event and the audit row.
 */
import { isRemarkValid, remarkRequiredMessage, trimRemark } from '@digilog/shared';
import { requireRemark } from '../../lib/remarks.js';
import { stripHtml } from '../../lib/sanitize.js';
import { AppError } from '../../lib/errors.js';

export const STAGE_REMARK_LABEL = 'Remarks';

/**
 * The stored stage remark, or null on a replay that carried none.
 * Online: 400 REMARKS_REQUIRED (blank / spaces / < 3) or REMARKS_TOO_LONG.
 * Replay: never throws; pushes 'REMARKS' onto `replayExemptGates` when the
 * remark is missing or short.
 */
export function stageRemarkFor(
  raw: unknown,
  isOfflineReplay: boolean,
  replayExemptGates?: string[],
): string | null {
  if (isOfflineReplay) {
    const typed = trimRemark(raw);
    const stored = typed ? stripHtml(typed) : '';
    if (!isRemarkValid(typed) || !stored) replayExemptGates?.push('REMARKS');
    return stored || null;
  }
  const typed = requireRemark(raw, { kind: 'remark', label: STAGE_REMARK_LABEL });
  const stored = stripHtml(typed);
  // Markup only (e.g. a lone <script>…</script>): nothing readable survives.
  if (!stored) throw new AppError(400, 'REMARKS_REQUIRED', remarkRequiredMessage('remark', STAGE_REMARK_LABEL));
  return stored;
}

/** The bulk-operate items whose write enters a stage: the remark rides on these payloads. */
export function stageRemarkPayloads(items: Array<{ kind: string; payload?: any; advancePayload?: any }>): unknown[] {
  const out: unknown[] = [];
  for (const it of items) {
    if (it.kind === 'advance' || it.kind === 'advance-with-checklist') out.push(it.payload?.remarks);
    else if (it.kind === 'start-and-advance') out.push(it.advancePayload?.remarks);
  }
  return out;
}
