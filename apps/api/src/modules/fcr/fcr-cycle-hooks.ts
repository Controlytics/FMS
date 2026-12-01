/**
 * The FCR hooks other modules call (names agreed 2026-12-01). The rules live in
 * fcr-cycle.ts.
 *  - CLEANING, filter-operations: start-cycle with reason FCR looks up the open
 *    item to link (cleaning_cycles.fcr_item_id) and refuses / exempts itself;
 *    completeCycleTx reports a completed FCR-linked cycle.
 *  - retire / delete / replace (CLEANING, FILTERS): after the write COMMITS, call
 *    reconcileFcrForAhus([ahuId], actor), so an item whose remaining places are
 *    done, or which has none left (all retired), completes.
 */
export {
  findOpenFcrItemForFilter, recordFcrCycleCompleted, reconcileFcrForAhus,
  FCR_REASON_KEY, FCR_TASK_REQUIRED_MESSAGE, type FcrCompletionArgs, type FcrActor,
} from './fcr-cycle.js';
