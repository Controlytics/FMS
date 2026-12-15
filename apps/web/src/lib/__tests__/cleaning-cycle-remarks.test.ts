import { describe, it, expect } from 'vitest';
import {
  CC_COL_KEYS, CC_REMARK_KEYS, cycleTerminationText, cycleJustificationText, cycleStageRemarks,
  cycleRemarkCells, cycleRemarkSummary, manualStatusUpdateRows, MSU_COL_KEYS,
  cycleLateEntryText, cycleLateEntryNote, cycleStageRemarksWithLateEntry, formatDelayMinutes,
} from '../cleaning-cycle-report';
import { REPORT_DEFS } from '../report-labels';

/**
 * 2026-12-01 (operator: every remark and reason must appear in the reports):
 * the Cleaning Record, the cycle detail, Filter Traceability and the lifecycle
 * report show a cycle's start justification, why it ended, and its stage
 * remarks, all from these builders.
 */
const tr = (to: string, at: string, remarks?: string, eventType = 'STATE_TRANSITION') =>
  ({ id: `${to}-${at}`, eventType, toState: to, performedAt: at, remarks });

describe('cycleTerminationText', () => {
  it('an operator terminate: the column (set since 2026-12-01)', () => {
    expect(cycleTerminationText({ status: 'TERMINATED', terminationReason: '  Frame cracked  ' })).toBe('Frame cracked');
  });

  it('an older operator terminate (column empty): the CYCLE_TERMINATED event\'s justification', () => {
    const cycle = { status: 'TERMINATED', terminationReason: null, events: [
      tr('WASH_IN', '2026-10-01T08:00:00Z'),
      { eventType: 'CYCLE_TERMINATED', performedAt: '2026-10-01T09:00:00Z', attributes: { justification: 'Cycle abandoned after bypass' }, remarks: 'Cycle abandoned after bypass' },
    ] };
    expect(cycleTerminationText(cycle)).toBe('Cycle abandoned after bypass');
  });

  it('RETIRED / REPLACED in the column are the status, not a reason: the retire remarks are read from the event', () => {
    expect(cycleTerminationText({ status: 'TERMINATED', terminationReason: 'RETIRED', events: [] })).toBe('');
    expect(cycleTerminationText({ status: 'TERMINATED', terminationReason: 'REPLACED', events: [
      { eventType: 'CYCLE_TERMINATED', attributes: { terminationReason: 'REPLACED', justification: 'Torn media' } },
    ] })).toBe('Torn media');
  });

  it('a manual "broken" cycle: attributes.reason', () => {
    expect(cycleTerminationText({ status: 'TERMINATED', events: [{ eventType: 'CYCLE_TERMINATED', attributes: { manual: true, broken: true, reason: 'Moved by Edit Filter Status' } }] }))
      .toBe('Moved by Edit Filter Status');
  });

  it('a completed cycle has none', () => {
    expect(cycleTerminationText({ status: 'COMPLETED', events: [tr('WASH_IN', 'T')] })).toBe('');
    expect(cycleTerminationText(null)).toBe('');
  });
});

describe('cycleStageRemarks / cycleRemarkCells / cycleRemarkSummary', () => {
  const cycle = {
    status: 'COMPLETED', cleaningJustification: ' Breakdown of the fan ',
    events: [
      tr('DRY_OUT', '2026-10-01T12:00:00Z', 'Dry and clean'),
      tr('WASH_IN', '2026-10-01T08:00:00Z', 'Water pressure normal'),
      tr('WASH_OUT', '2026-10-01T09:00:00Z', '   '),
      tr('DRY_IN', '2026-10-01T10:00:00Z', 'Dryer skipped', 'BYPASS_DEVIATION'),
      { eventType: 'CHECKLIST_COMPLETED', performedAt: '2026-10-01T12:30:00Z', remarks: 'Checklist completed after DRY_OUT' },
    ],
  };

  it('lists every stage remark oldest first as "Stage: remark", skipping blanks and non-stage events', () => {
    expect(cycleStageRemarks(cycle.events)).toBe('Wash In: Water pressure normal; Dry In (bypass): Dryer skipped; Dry Out: Dry and clean');
  });

  // Exactly three: the approved OQ scripts list the Cleaning Record's columns (DECISIONS #72).
  it('the three cells, in CC_REMARK_KEYS order, "-" when empty', () => {
    expect(CC_REMARK_KEYS).toEqual(['justification', 'terminationReason', 'stageRemarks']);
    expect(cycleRemarkCells(cycle)).toEqual(['Breakdown of the fan', '-', 'Wash In: Water pressure normal; Dry In (bypass): Dryer skipped; Dry Out: Dry and clean']);
    expect(cycleRemarkCells({ status: 'COMPLETED', events: [] })).toEqual(['-', '-', '-']);
    expect(cycleJustificationText({ cleaningJustification: null })).toBe('');
  });

  it('one-cell summary for single free-text columns; empty when there is nothing', () => {
    expect(cycleRemarkSummary({ cleaningJustification: 'Urgent', terminationReason: 'Stopped by QA' }))
      .toBe('Justification: Urgent; Terminated: Stopped by QA');
    expect(cycleRemarkSummary({ status: 'COMPLETED' })).toBe('');
  });

  // Security audit LOG-11, operator 2026-12-14: the server sends lateEntryMinutes
  // (largest delay of a replayed step, 4 h or more) and every surface shows it.
  it('Entered late: the cell, the summary, and nothing when the server sent none', () => {
    expect(cycleLateEntryText({ lateEntryMinutes: 310 })).toBe('5 h 10 min after the recorded time');
    expect(cycleLateEntryText({ lateEntryMinutes: 240 })).toBe('4 h after the recorded time');
    expect(cycleLateEntryText({ lateEntryMinutes: 3060 })).toBe('2 d 3 h after the recorded time');
    expect(cycleLateEntryText({ lateEntryMinutes: null })).toBe('');
    expect(cycleLateEntryText({})).toBe('');
    expect(cycleLateEntryText({ lateEntryMinutes: '300' })).toBe('');
    expect(cycleLateEntryNote({ lateEntryMinutes: 300 })).toBe('Entered late: 5 h after the recorded time');
    expect(cycleLateEntryNote({})).toBe('');
    // inside Stage Remarks: alone, or after the remarks with the remarks' own separator
    expect(cycleRemarkCells({ events: [], lateEntryMinutes: 300 })).toEqual(['-', '-', 'Entered late: 5 h after the recorded time']);
    expect(cycleStageRemarksWithLateEntry({ ...cycle, lateEntryMinutes: 300 }))
      .toBe('Wash In: Water pressure normal; Dry In (bypass): Dryer skipped; Dry Out: Dry and clean; Entered late: 5 h after the recorded time');
    expect(cycleStageRemarksWithLateEntry(cycle)).toBe(cycleStageRemarks(cycle.events));
    expect(cycleRemarkSummary({ cleaningJustification: 'Urgent', lateEntryMinutes: 300 }))
      .toBe('Justification: Urgent; Entered late: 5 h after the recorded time');
  });

  it('formatDelayMinutes: days and hours, or hours and minutes', () => {
    expect(formatDelayMinutes(45)).toBe('45 min');
    expect(formatDelayMinutes(60)).toBe('1 h');
    expect(formatDelayMinutes(1440)).toBe('1 d');
    expect(formatDelayMinutes(1441)).toBe('1 d');
    expect(formatDelayMinutes(0)).toBe('0 min');
    expect(formatDelayMinutes(-5)).toBe('0 min');
  });

  it('stay OUT of the 14-column PDF grid (CC_COL_KEYS is measured to the millimetre)', () => {
    for (const k of CC_REMARK_KEYS) expect(CC_COL_KEYS as readonly string[]).not.toContain(k);
  });
});

describe('manualStatusUpdateRows', () => {
  it('fills the report-labels manual-status-updates columns, remarks included', () => {
    const def = REPORT_DEFS.find((d) => d.key === 'manual-status-updates')!;
    expect(def.columns.map((c) => c.key)).toEqual([...MSU_COL_KEYS]);
    const rows = manualStatusUpdateRows([
      { filterName: 'F-1', fromState: 'WASH_IN', toState: 'DRY_IN', performedAt: 'T1', performedByName: 'admin1', remarks: ' fix ' },
      { filterName: null, fromState: null, toState: 'CLEANING_CYCLE_COMPLETED', performedAt: null, performedBy: 'deadbeef-0000' },
    ], (s) => `@${s}`);
    expect(rows).toEqual([
      ['1', 'F-1', 'Wash In -> Dry In', '@T1', 'admin1', 'fix'],
      ['2', '-', 'To Be Cleaned -> Cleaning Cycle Completed', '-', 'deadbeef', '-'],
    ]);
  });
});
