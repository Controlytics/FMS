/**
 * The most items one request may carry in a list (SEC-15, security audit 2026-12-10; operator 2026-12-14:
 * "Limit to 5,000 per request"). Every item of a bulk decision / delete writes an audit record under the one audit
 * lock, so a list of any length let one request stall every other save. The API refuses a longer list with 400
 * TOO_MANY_ITEMS before any password is asked (apps/api/src/lib/list-size-guard.ts); a page whose selection can be
 * longer sends it in pieces of this size under one password (`inPieces`). The same number as the list-answer limit
 * (DECISIONS #44). Only the tablet's batch scan (`/api/filters/bulk-operate`) is exempt (operator 2026-09-04).
 */
export const MAX_LIST_ITEMS = 5000;

/** `items` cut into consecutive pieces of at most `size` (one piece for an empty list, so a caller still sends once). */
export function inPieces<T>(items: readonly T[], size: number = MAX_LIST_ITEMS): T[][] {
  if (!Number.isInteger(size) || size < 1) throw new RangeError(`inPieces: size must be a positive whole number, got ${size}`);
  if (items.length === 0) return [[]];
  const pieces: T[][] = [];
  for (let i = 0; i < items.length; i += size) pieces.push(items.slice(i, i + size));
  return pieces;
}
