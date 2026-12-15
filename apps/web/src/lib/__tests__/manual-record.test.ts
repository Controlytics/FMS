import { describe, it, expect } from 'vitest';
import { manualRecordNote, withManualNote, cycleEndFallback } from '../manual-record';

// LOG-08 (2026-12-15): the note a hand-entered / hand-changed record carries.
describe('manual-record', () => {
  it('names the two kinds and nothing else', () => {
    expect(manualRecordNote('ENTERED')).toBe('Entered manually');
    expect(manualRecordNote('CHANGED')).toBe('Changed manually');
    expect(manualRecordNote(null)).toBeNull();
    expect(manualRecordNote(undefined)).toBeNull();
    expect(manualRecordNote('SOMETHING')).toBeNull();
  });

  it('adds the note after a performer, never to a missing one', () => {
    expect(withManualNote('jdoe', 'ENTERED')).toBe('jdoe (entered manually)');
    expect(withManualNote('jdoe', 'CHANGED')).toBe('jdoe (changed manually)');
    expect(withManualNote('jdoe', null)).toBe('jdoe');
    expect(withManualNote(null, 'ENTERED')).toBeNull();
    expect(withManualNote(undefined, 'ENTERED')).toBeNull();
    expect(withManualNote('-', 'ENTERED')).toBe('-');
  });

  it('builds the cycle-end fallback from the two feeds', () => {
    expect(cycleEndFallback({ performedBy: 'a', manualRecord: 'ENTERED' }, { retiredBy: 'b', manualRecord: null }))
      .toEqual({ replacedBy: 'a (entered manually)', retiredBy: 'b' });
    expect(cycleEndFallback(undefined, undefined)).toEqual({ replacedBy: null, retiredBy: null });
  });
});
