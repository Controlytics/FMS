/**
 * A free-text search over an ENUM column (2026-12-02, F-21).
 *
 * Prisma has no `contains` for an enum, so a list that searches "status
 * contains 'pend'" has to name the matching values: every value whose NAME
 * contains the term, case-insensitive. This is exactly what the Filter Data
 * Management console used to do in the browser (`status.toLowerCase()
 * .includes(q)`) on the rows of ONE page; on the server it covers every page.
 */
export function enumValuesContaining<T extends string>(values: readonly T[], term: string): T[] {
  const q = term.trim().toLowerCase();
  if (!q) return [];
  return values.filter((v) => v.toLowerCase().includes(q));
}
