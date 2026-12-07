import { describe, it, expect } from 'vitest';
import { getDefaultTemplates } from '@digilog/shared';
import { getAuditSummary, typedAuditReason } from '../audit-helpers';

/**
 * 2026-12-07 (DECISIONS #58): APPROVED_RECORD_CHANGED is written for a filter, a PM visit and a replacement schedule
 * row. Each row must read with the record's NAME — never a blank or a uuid — and the typed reason. The afterValue
 * shapes below are the ones the API writes (filter-approval.service.ts editFilter, pm-approval.ts editApprovedEntry,
 * replacement-schedule/workflow.ts editApprovedEntry).
 */
const T = getDefaultTemplates();
const NO_PLACEHOLDER = /\{[a-zA-Z]+\}/;
const UUID = '3f1c2a9e-7b4d-4c1e-9a2f-5d6e7f8a9b0c';
const base = { action: 'APPROVED_RECORD_CHANGED', userId: '100501', targetId: UUID, reason: 'Corrected after the site survey' };

describe('APPROVED_RECORD_CHANGED renders the record name and the reason', () => {
  const rows = [
    { ...base, targetType: 'asset_instance', afterValue: { recordType: 'Filter', filterName: 'GR01-PRE-A1X', name: 'GR01-PRE-A1X', mode: 'REAPPROVE', approvalStatus: 'PENDING_REVIEW' } },
    { ...base, targetType: 'pm_schedule_entry', afterValue: { recordType: 'PM visit', name: 'AHU-FL-01 PM visit', ahuName: 'AHU-FL-01', mode: 'REAPPROVE', approvalStatus: 'PENDING_REVIEW' } },
    { ...base, targetType: 'replacement_schedule_entry', afterValue: { name: 'AHU: AHU-GR-01 · Micron: 10µ · Qty: 3', ahuName: 'AHU-GR-01', recordType: 'Replacement schedule row', mode: 'DIRECT', approvalStatus: 'APPROVED' } },
  ];
  const names = ['GR01-PRE-A1X', 'AHU-FL-01 PM visit', 'AHU: AHU-GR-01 · Micron: 10µ · Qty: 3'];

  rows.forEach((row, i) => {
    it(`${row.targetType}: names "${names[i]}", the editor and the reason`, () => {
      const text = getAuditSummary(row, T);
      expect(text).toBe(`Approved record "${names[i]}" details changed by 100501 — reason: "Corrected after the site survey"`);
      expect(text).not.toMatch(NO_PLACEHOLDER);
      expect(text).not.toContain(UUID);
      expect(typedAuditReason(row)).toBe('Corrected after the site survey');
    });
  });
});
