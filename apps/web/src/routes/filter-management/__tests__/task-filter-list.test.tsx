/** The filter list under the My Tasks banner on Filter Operations (2026-12-25). */
import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { TaskFilterList } from '../components/task-filter-list';

const props = { loading: false, failed: false, ahuNameOf: () => 'AHU-01', stageLabelOf: (k: string) => k };
const many = Array.from({ length: 60 }, (_, i) => ({ id: `f${i}`, name: `F-${i + 1}`, ahuId: 'h1', currentLifecycleState: null }));

describe('TaskFilterList', () => {
  it('says loading, failed or none: a failed load is never "no filters"', () => {
    const { rerender } = render(<TaskFilterList {...props} filters={[]} loading />);
    expect(screen.getByText('Loading filters…')).toBeInTheDocument();
    rerender(<TaskFilterList {...props} filters={[]} failed />);
    expect(screen.getByText(/could not be loaded/)).toBeInTheDocument();
    expect(screen.queryByText('No filters found')).toBeNull();
    rerender(<TaskFilterList {...props} filters={[]} />);
    expect(screen.getByText('No filters found')).toBeInTheDocument();
  });

  it('shows 50 at a time', () => {
    render(<TaskFilterList {...props} filters={many} />);
    expect(screen.getAllByText('To be cleaned')).toHaveLength(50);
    fireEvent.click(screen.getByRole('button', { name: 'Show more (10 left)' }));
    expect(screen.getAllByText('To be cleaned')).toHaveLength(60);
  });
});
