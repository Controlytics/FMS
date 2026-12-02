/**
 * F-05 page cap (operator decision 2026-12-02; reverses, for these two lists only,
 * the 2026-09-04 "callers get whatever limit they ask for").
 *
 * `GET /api/filters/cycles?limit=1000000&includeEvents=true` over 30 days of
 * one-year data built a 424 MB answer in 57-69 s and took the API to 2.5 GB
 * (delta report D1). No page asks for that today, but any CYCLE_READ holder - or a
 * tablet APK built before 2026-10-23, whose Cycles view asked `limit=1000000` -
 * could. One answer of `/api/filters/cycles` or `/api/filters/events` may now
 * carry at most LIST_ANSWER_ROW_CAP rows.
 *
 * Only an answer that would ACTUALLY send more is refused: a big `limit` over few
 * matching rows still works (an old tablet on a small site keeps working), and a
 * normal page (10-100) never even runs the check. Nothing else is capped: the
 * cleaning record (which reuses getCycles internally), PM entries, users,
 * profiles keep ALL_ROWS.
 */
import { AppError } from '../../lib/errors.js';

export const LIST_ANSWER_ROW_CAP = 5_000;

/**
 * Refuse with 400 PAGE_TOO_LARGE when this page would send more than `cap` rows,
 * i.e. min(limit, matching - offset) > cap. Runs only when limit > cap, and then
 * counts at most cap + 1 rows from the page's offset - a bounded probe on the SAME
 * filter as the read, never the full total (which is capped at 10,000 and so
 * cannot answer it once the offset passes 5,000).
 *
 * `countWindow(skip, take)` must count the rows of the list's own `where` with
 * that skip/take (Prisma `count({ where, skip, take })`).
 */
export async function assertAnswerWithinCap(
  cap: number | undefined,
  page: number,
  limit: number,
  countWindow: (skip: number, take: number) => Promise<number>,
): Promise<void> {
  if (!cap || limit <= cap) return;
  const rowsInAnswer = await countWindow((page - 1) * limit, cap + 1);
  if (rowsInAnswer > cap) {
    throw new AppError(
      400,
      'PAGE_TOO_LARGE',
      `This list asked for more than ${cap.toLocaleString('en-US')} records at once. Ask for a smaller page `
      + `(at most ${cap.toLocaleString('en-US')}) or a shorter date range. On a tablet, install the current FMS app: `
      + 'tablet apps built before 23 Oct 2026 ask for every record at once.',
      { maxRows: cap },
    );
  }
}
