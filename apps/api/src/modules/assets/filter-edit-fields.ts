/**
 * The fields the FILTER_EDIT dialog edits (PUT /api/hierarchy/filters/:id):
 * name, set, the four field options and the last-cleaning date. One definition
 * of the request shape for every route that edits them, so the filter edit and
 * the edit-and-resubmit of a rejected filter (2026-12-01) accept exactly the
 * same body. Validation is NOT here: both routes run filterService's
 * assertCanUpdate / prepareUpdate, the one rule.
 */
import type { FilterFieldInput } from './services/filter-fields.service.js';

export type FilterEditFields = FilterFieldInput & { name?: string; filterSet?: 'A' | 'B' };

export const FILTER_EDIT_FIELDS = ['name', 'filterSet', 'ahuType', 'filterType', 'micronSize', 'filterSize', 'lastCleaningDate'] as const;

/** JSON-schema properties for those fields (spread into a route's body schema). */
export const filterEditBodyProperties = {
  name: { type: 'string', minLength: 1, maxLength: 255 },
  filterSet: { type: 'string', enum: ['A', 'B'] },
  ahuType: { type: 'string' },
  filterType: { type: 'string' },
  micronSize: { type: 'string' },
  filterSize: { type: 'string' },
  lastCleaningDate: { type: 'string' },
} as const;

/** Only the edit fields of a body (never `reason`, `_currentPassword` or anything else); undefined when none was sent. */
export function pickFilterEditFields(body: unknown): FilterEditFields | undefined {
  const src = (body ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of FILTER_EDIT_FIELDS) if (src[k] !== undefined) out[k] = src[k];
  return Object.keys(out).length > 0 ? (out as FilterEditFields) : undefined;
}
