import { describe, it, expect } from 'vitest';
import { enumValuesContaining } from '../enum-search.js';

/** lib/enum-search.ts (2026-12-02, F-21): a text search over an enum column names the matching values. */
describe('enumValuesContaining', () => {
  const STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'PENDING_REVIEW', 'PENDING_APPROVAL'] as const;

  it('every value whose name contains the term, any case, trimmed', () => {
    expect(enumValuesContaining(STATUSES, 'pend')).toEqual(['PENDING', 'PENDING_REVIEW', 'PENDING_APPROVAL']);
    expect(enumValuesContaining(STATUSES, '  Approv ')).toEqual(['APPROVED', 'PENDING_APPROVAL']);
    expect(enumValuesContaining(STATUSES, 'review')).toEqual(['PENDING_REVIEW']);
  });

  it('nothing for a blank term or no match (the caller adds no enum branch)', () => {
    expect(enumValuesContaining(STATUSES, '   ')).toEqual([]);
    expect(enumValuesContaining(STATUSES, 'zzz')).toEqual([]);
  });
});
