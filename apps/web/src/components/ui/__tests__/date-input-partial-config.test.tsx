import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

// A page test that mocks the hook partially (no `config`), or a config still
// loading, must not crash a page holding a date box: the box falls back to the
// hook's defaults (DD/MM/YYYY, 12-hour).
vi.mock('@/hooks/use-datetime-format', () => ({ useDatetimeFormat: () => ({ formatDateTime: () => 'dt' }) }));
import { DateInput, DateTimeInput } from '../date-input';

describe('DateInput without a config', () => {
  it('renders in the default format instead of throwing', () => {
    render(<>
      <DateInput aria-label="D" value="2026-09-05" onChange={() => {}} />
      <DateTimeInput aria-label="DT" value="2026-09-05T21:07" onChange={() => {}} />
    </>);
    expect((screen.getByLabelText('D') as HTMLInputElement).value).toBe('05/09/2026');
    expect((screen.getByLabelText('DT') as HTMLInputElement).value).toBe('05/09/2026 09:07 PM');
  });
});
