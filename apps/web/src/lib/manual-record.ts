/**
 * The note a retirement / replacement record carries when it was keyed in or
 * changed by hand (LOG-08, security audit 2026-12-10; DECISIONS #78).
 *
 * `/api/filters/retirements` and `/api/filters/replacements` send `manualRecord`:
 * ENTERED (written by hand in Filter Data Management) or CHANGED (written by the
 * workflow, then edited in place). The note goes INSIDE the existing performer
 * cell, on screen, in the PDF and in the Excel sheet: the approved OQ documents
 * fix the column lists, so it is never a column of its own. It never names who
 * keyed the record in.
 */
export type ManualRecord = 'ENTERED' | 'CHANGED' | null | undefined;

/** "Entered manually" / "Changed manually", or null for a record as the workflow wrote it. */
export function manualRecordNote(m: ManualRecord | string): string | null {
  if (m === 'ENTERED') return 'Entered manually';
  if (m === 'CHANGED') return 'Changed manually';
  return null;
}

/**
 * The performer text with the note, for a report cell or a one-line label:
 * `jdoe (entered manually)`. A missing performer stays as it is (no note on "-").
 */
export function withManualNote(performer: string | null | undefined, m: ManualRecord | string): string | null {
  const note = manualRecordNote(m);
  if (!performer || performer === '-' || !note) return performer ?? null;
  return `${performer} (${note.toLowerCase()})`;
}

/**
 * A retired filter listed WITHOUT its retirement record (WAPT-37 follow-up, DECISIONS #98): for a viewer who is not
 * the Super Admin, `/api/filters/retirements` keeps a filter a Super Admin retired (the reports need the filter and
 * its cleaning cycles) but sends `retirementRecordHidden: true` and no who / when / remarks. Such a row is never shown
 * as a retirement: the Retirement List leaves it out, the Lifecycle Report and the cycle detail show no "Retired" line.
 */
export function isHiddenRetirement(r: { retirementRecordHidden?: boolean } | null | undefined): boolean {
  return r?.retirementRecordHidden === true;
}

/**
 * The "by" fallback for a cycle ended by a replacement / retirement (those write
 * no CYCLE_TERMINATED event, so the performer comes from the two feeds), with the
 * note: used by the cycle detail page and the Filter Lifecycle Report.
 */
export function cycleEndFallback(
  replacement: { performedBy?: string | null; manualRecord?: ManualRecord | string } | null | undefined,
  retirement: { retiredBy?: string | null; manualRecord?: ManualRecord | string } | null | undefined,
): { replacedBy: string | null; retiredBy: string | null } {
  return {
    replacedBy: withManualNote(replacement?.performedBy, replacement?.manualRecord),
    retiredBy: withManualNote(retirement?.retiredBy, retirement?.manualRecord),
  };
}
