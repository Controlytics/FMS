import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { getDefaultTemplates } from '@digilog/shared';
import { AuditTable } from '../audit-table';
import { ACTION_COLORS, getAuditStatus, getAuditSummary } from '../../audit-helpers';

/**
 * 2026-12-01: every remark and reason typed in the app lands in the audit row's
 * `reason` column, and the Audit Trail shows that column for EVERY action - in
 * full and wrapped (a tablet has no hover to reveal a truncated tail).
 */
const long = 'The filter frame was found cracked on the upstream side during the quarterly inspection and was set aside for replacement. '.repeat(2).trim();
const rows = [
  { id: 'r1', timestamp: '2026-12-01T08:00:00Z', action: 'FILTER_RETIRED', userId: 'qa1', afterValue: { filterName: 'F-1' }, reason: long },
  { id: 'r2', timestamp: '2026-12-01T09:00:00Z', action: 'LOGIN_SUCCESS', userId: 'op1', afterValue: null, reason: null },
];

function renderTable() {
  return render(
    <AuditTable
      data={{ data: rows }} isLoading={false} canDestroy={false}
      selectedIds={new Set()} toggleSelect={vi.fn()} toggleSelectAll={vi.fn()} isAllSelected={false}
      sortBy="timestamp" sortOrder="desc" toggleSort={vi.fn()}
      formatDate={(s) => s.slice(0, 10)} formatTime={(s) => s.slice(11, 16)}
      getAuditSummary={getAuditSummary} getAuditStatus={getAuditStatus}
      templates={getDefaultTemplates()} ACTION_COLORS={ACTION_COLORS}
      onViewRecord={vi.fn()} onDeleteRecord={vi.fn()}
    />,
  );
}

describe('AuditTable — Reason column', () => {
  it('is a column of its own, after Description', () => {
    renderTable();
    const heads = screen.getAllByRole('columnheader').map((h) => h.textContent?.replace(/[↑↓↕]/g, '').trim());
    expect(heads.slice(0, 3)).toEqual(['Timestamp', 'Description', 'Reason']);
  });

  it('shows the whole reason, wrapped; a row without one reads "—"', () => {
    renderTable();
    const cells = screen.getAllByTestId('audit-reason');
    expect(cells).toHaveLength(1);
    expect(cells[0]).toHaveTextContent(long);
    expect(cells[0]).toHaveClass('whitespace-pre-wrap');
    expect(cells[0]).not.toHaveClass('truncate');
    const loginRow = screen.getByText('Login Success').closest('tr')!;
    expect(within(loginRow).getAllByRole('cell')[2]).toHaveTextContent('—');
  });
});
