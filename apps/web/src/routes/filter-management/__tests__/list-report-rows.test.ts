import { describe, it, expect } from 'vitest';
import {
  retirementStatus, retiredByLabel, retirementReportRows, RETIREMENT_REPORT_COLS,
} from '../retirement-list';
import { replacementReportRows, REPLACEMENT_REPORT_COLS } from '../replacement-list';
import { resolveReportLabels } from '@/lib/report-labels';
import { lifecycleExcelRows, LIFECYCLE_EXCEL_HEAD } from '../../cleaning-cycles/filter-lifecycle';

/**
 * 2026-12-01 (operator: remarks must appear on the replacement list, the
 * retirement list and the reports). The PDF and the Excel of each page share
 * one row builder, so these lock both.
 */
const fmt = (s: string) => `@${s}`;

describe('Retirement List rows', () => {
  it('Retired vs Replaced from terminationReason (it read "Retired" for every row)', () => {
    expect(retirementStatus({ terminationReason: 'REPLACED' })).toBe('Replaced');
    expect(retirementStatus({ terminationReason: 'RETIRED' })).toBe('Retired');
    expect(retirementStatus({ terminationReason: null })).toBe('Retired');
    expect(retirementStatus({})).toBe('Retired');
  });

  it('Retired by = the performer\'s name, else the login id', () => {
    expect(retiredByLabel({ retiredByName: 'Ravi Kumar', retiredBy: '101014' })).toBe('Ravi Kumar');
    expect(retiredByLabel({ retiredBy: '101014' })).toBe('101014');
    expect(retiredByLabel({})).toBe('-');
  });

  it('columns: AHU / Block, Retired By, Status and the remarks in full', () => {
    const L = resolveReportLabels('retirement-list', undefined);
    expect(RETIREMENT_REPORT_COLS.map((k) => L.columns[k]))
      .toEqual(['S.No', 'AHU / Block', 'Filter', 'Set', 'Retired On', 'Retired By', 'Status', 'Remarks']);
    const long = 'Frame bent and media torn on the upstream side, found at the quarterly inspection. '.repeat(3).trim();
    const rows = retirementReportRows([
      { name: 'F-1', filterSet: 'SET_A', ahuName: 'AHU-1', blockName: 'B1', retiredAt: 'T1', retiredBy: 'opr1', terminationReason: 'REPLACED', remarks: ` ${long} ` },
      { name: null, filterSet: null, ahuName: null, updatedAt: null, remarks: '   ' },
    ], fmt);
    expect(rows[0]).toEqual(['1', 'AHU-1 / B1', 'F-1', 'Set A', '@T1', 'opr1', 'Replaced', long]);
    expect(rows[1]).toEqual(['2', '-', '-', '-', '-', '-', 'Retired', '-']);
  });
});

describe('Replacement List rows', () => {
  it('carries the AHU / Block and the remarks in full', () => {
    const L = resolveReportLabels('replacement-list', undefined);
    expect(REPLACEMENT_REPORT_COLS.map((k) => L.columns[k]))
      .toEqual(['S.No', 'AHU / Block', 'Old Filter ID', 'New Filter ID', 'Replaced On', 'Performed By', 'Remarks']);
    const rows = replacementReportRows([
      { oldFilterName: 'F-1', newFilterName: 'F-9', ahuName: 'AHU-1', replacedAt: 'T', performedBy: 'opr1', remarks: 'Media torn' },
    ], fmt);
    expect(rows).toEqual([['1', 'AHU-1', 'F-1', 'F-9', '@T', 'opr1', 'Media torn']]);
  });
});

describe('Filter Lifecycle Excel rows', () => {
  it('cycles with their justification / termination, manual updates with their remarks, and the retire / replace events', () => {
    expect(LIFECYCLE_EXCEL_HEAD).toEqual(['Filter', 'S.No', 'Cycle', 'Start Time', 'End Time', 'By', 'Status', 'Reason', 'Remarks']);
    const rows = lifecycleExcelRows(
      'F-1',
      [{ cycleCode: 'CC-1', status: 'TERMINATED', cleaningReasonLabel: 'Breakdown', cleaningJustification: 'Fan tripped', terminationReason: 'Frame cracked', startedAt: 'S', terminatedAt: 'E', completedByUsername: 'qa1' }],
      [{ fromState: 'WASH_IN', toState: 'DRY_IN', performedAt: 'M', performedByName: 'admin', remarks: 'forced', attributes: { cleaningReasonLabel: 'PM' } }],
      [{ at: 'R', by: 'qa2', label: 'Retired', remarks: 'end of life', kind: 'retired' }],
      fmt,
      {},
    );
    expect(rows).toEqual([
      ['F-1', '1', 'CC-1', '@S', '@E', 'qa1', 'Terminated', 'Breakdown', 'Justification: Fan tripped; Terminated: Frame cracked'],
      ['F-1', '', 'Manual: Wash In → Dry In', '@M', '', 'admin', 'Manual Update', 'PM', 'forced'],
      ['F-1', '', 'Retired', '@R', '', 'qa2', 'Retired', '-', 'end of life'],
    ]);
  });

  // Security audit LOG-11 (2026-12-14): the summaries come from GET /api/filters/cycles
  // (fetchAllCycleSummaries), which carries the server's lateEntryMinutes.
  it('a cycle with a late offline step says "Entered late" in its remarks', () => {
    const rows = lifecycleExcelRows(
      'F-2',
      [{ cycleCode: 'CC-2', status: 'COMPLETED', cleaningReasonLabel: 'PM', startedAt: 'S', completedAt: 'E', lateEntryMinutes: 310 }],
      [], [], fmt, {},
    );
    expect(rows[0][8]).toBe('Entered late: 5 h 10 min after the recorded time');
  });
});
