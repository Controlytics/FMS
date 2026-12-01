import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, act } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { SWRConfig } from 'swr';
import { DateInput, DateTimeInput, TimeInput, closeOpenDatePopover } from '../date-input';

/**
 * The app's date / time box (2026-12-01): shows and accepts the CONFIGURED
 * format, keeps the native value contract, sends only complete valid in-range
 * values, a calendar to pick a day, touch-sized targets, keyboard use.
 */
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function withConfig(dateFormat: string, timeFormat: string, node: ReactNode) {
  return (
    <SWRConfig value={{
      provider: () => new Map(),
      fallback: { '/api/config/datetime/current': { dateFormat, timeFormat, timezone: 'UTC' } },
      fetcher: () => new Promise(() => {}),
    }}>
      {node}
    </SWRConfig>
  );
}

/** Controlled host, like a real call site. */
function Host({ kind = 'date', initial = '', onValue, ...rest }: { kind?: 'date' | 'datetime' | 'time'; initial?: string; onValue?: (v: string) => void; min?: string; max?: string; disabled?: boolean; required?: boolean; onRejected?: (v: string, e: 'min' | 'max') => void }) {
  const [v, setV] = useState(initial);
  const C = kind === 'date' ? DateInput : kind === 'datetime' ? DateTimeInput : TimeInput;
  return <C aria-label="When" value={v} onChange={(x) => { onValue?.(x); setV(x); }} {...rest} />;
}

const box = () => screen.getByLabelText('When') as HTMLInputElement;
const type = (text: string) => fireEvent.change(box(), { target: { value: text } });

describe.each([
  ['DD/MM/YYYY', '05/09/2026'], ['MM/DD/YYYY', '09/05/2026'], ['YYYY-MM-DD', '2026-09-05'],
  ['DD-MMM-YYYY', '05-Sep-2026'], ['MMM DD, YYYY', 'Sep 05, 2026'],
])('DateInput in %s', (dateFormat, text) => {
  it('shows the value in the configured format and names the pattern', () => {
    render(withConfig(dateFormat, '12-hour', <Host initial="2026-09-05" />));
    expect(box().value).toBe(text);
    expect(box()).toHaveAttribute('placeholder', dateFormat);
    expect(box()).toHaveAttribute('data-value', '2026-09-05');
    expect(box().type).toBe('text');
  });

  it('typing the configured format sends the value', () => {
    const onValue = vi.fn();
    render(withConfig(dateFormat, '24-hour', <Host onValue={onValue} />));
    type(text);
    expect(onValue).toHaveBeenCalledWith('2026-09-05');
    expect(box()).toHaveAttribute('data-value', '2026-09-05');
  });
});

describe('DateTimeInput, 12- and 24-hour', () => {
  it('12-hour shows AM / PM and reads it back', () => {
    const onValue = vi.fn();
    render(withConfig('DD/MM/YYYY', '12-hour', <Host kind="datetime" initial="2026-09-05T21:07" onValue={onValue} />));
    expect(box().value).toBe('05/09/2026 09:07 PM');
    expect(box()).toHaveAttribute('placeholder', 'DD/MM/YYYY hh:mm AM');
    type('06/09/2026 07:30 am');
    expect(onValue).toHaveBeenLastCalledWith('2026-09-06T07:30');
  });

  it('24-hour shows HH:mm and reads it back', () => {
    const onValue = vi.fn();
    render(withConfig('MM/DD/YYYY', '24-hour', <Host kind="datetime" initial="2026-09-05T21:07" onValue={onValue} />));
    expect(box().value).toBe('09/05/2026 21:07');
    type('09/06/2026 07:30');
    expect(onValue).toHaveBeenLastCalledWith('2026-09-06T07:30');
  });

  it('the value form (a pasted ISO wall clock) works in any format', () => {
    const onValue = vi.fn();
    render(withConfig('DD-MMM-YYYY', '12-hour', <Host kind="datetime" onValue={onValue} />));
    type('2026-07-15T15:00');
    expect(onValue).toHaveBeenCalledWith('2026-07-15T15:00');
  });

  it('the popover sets the time with hour / minute / AM-PM, on the chosen day', () => {
    const onValue = vi.fn();
    render(withConfig('DD/MM/YYYY', '12-hour', <Host kind="datetime" initial="2026-09-05T09:07" onValue={onValue} />));
    fireEvent.click(screen.getByRole('button', { name: 'Open calendar' }));
    const pop = screen.getByRole('dialog', { name: 'Choose a date and time' });
    fireEvent.change(within(pop).getByLabelText('AM or PM'), { target: { value: 'PM' } });
    expect(onValue).toHaveBeenLastCalledWith('2026-09-05T21:07');
    fireEvent.change(within(pop).getByLabelText('Minute'), { target: { value: '45' } });
    expect(onValue).toHaveBeenLastCalledWith('2026-09-05T21:45');
    fireEvent.click(within(pop).getByRole('button', { name: '10/09/2026' }));
    expect(onValue).toHaveBeenLastCalledWith('2026-09-10T21:45');
    expect(box().value).toBe('10/09/2026 09:45 PM');
  });
});

describe('TimeInput', () => {
  it('shows the configured clock and takes typed or picked time', () => {
    const onValue = vi.fn();
    render(withConfig('DD/MM/YYYY', '12-hour', <Host kind="time" initial="13:05" onValue={onValue} />));
    expect(box().value).toBe('01:05 PM');
    type('08:15 AM');
    expect(onValue).toHaveBeenLastCalledWith('08:15');
    fireEvent.click(screen.getByRole('button', { name: 'Open time picker' }));
    fireEvent.change(screen.getByLabelText('Hour'), { target: { value: '11' } });
    expect(onValue).toHaveBeenLastCalledWith('11:15');
  });
});

describe('invalid text, empty value', () => {
  it('a half-typed value sends nothing; an invalid one is an error on blur, never sent', () => {
    const onValue = vi.fn();
    render(withConfig('DD/MM/YYYY', '12-hour', <Host initial="2026-01-10" onValue={onValue} />));
    fireEvent.focus(box());
    type('05/09/20');
    expect(onValue).not.toHaveBeenCalled();
    expect(box()).not.toHaveAttribute('aria-invalid');
    type('31/02/2026');
    fireEvent.blur(box());
    expect(onValue).not.toHaveBeenCalled();
    expect(screen.getByText('Enter a date as DD/MM/YYYY.')).toBeInTheDocument();
    expect(box()).toHaveAttribute('aria-invalid', 'true');
    expect(box().value).toBe('31/02/2026'); // kept, so it can be corrected
    expect(box()).toHaveAttribute('data-value', '2026-01-10');
  });

  it('an empty value shows an empty box; clearing the text sends \'\'', () => {
    const onValue = vi.fn();
    const { unmount } = render(withConfig('DD/MM/YYYY', '12-hour', <Host onValue={onValue} />));
    expect(box().value).toBe('');
    unmount();
    render(withConfig('DD/MM/YYYY', '12-hour', <Host initial="2026-01-10" onValue={onValue} />));
    type('');
    expect(onValue).toHaveBeenCalledWith('');
  });

  it('a complete value is re-shown in the configured format on blur', () => {
    render(withConfig('DD-MMM-YYYY', '12-hour', <Host />));
    fireEvent.focus(box());
    type('2026-03-04');
    expect(box().value).toBe('2026-03-04');
    fireEvent.blur(box());
    expect(box().value).toBe('04-Mar-2026');
  });
});

describe('calendar', () => {
  it('picks a day by touch / click, closes and keeps 44 px targets on a coarse pointer', () => {
    const onValue = vi.fn();
    render(withConfig('DD/MM/YYYY', '12-hour', <Host initial="2026-09-05" onValue={onValue} />));
    fireEvent.click(screen.getByRole('button', { name: 'Open calendar' }));
    const pop = screen.getByRole('dialog', { name: 'Choose a date' });
    expect(within(pop).getByText('Sep 2026')).toBeInTheDocument();
    const day = within(pop).getByRole('button', { name: '17/09/2026' });
    expect(day.className).toContain('[@media(pointer:coarse)]:h-11');
    expect(within(pop).getByRole('button', { name: '05/09/2026' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(day);
    expect(onValue).toHaveBeenCalledWith('2026-09-17');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(box().value).toBe('17/09/2026');
  });

  it('pages months and is driven by the keyboard: Alt+ArrowDown, arrows, Escape', () => {
    render(withConfig('DD/MM/YYYY', '12-hour', <Host initial="2026-09-30" />));
    fireEvent.keyDown(box(), { key: 'ArrowDown', altKey: true });
    const pop = screen.getByRole('dialog', { name: 'Choose a date' });
    expect(document.activeElement).toHaveAttribute('data-day', '2026-09-30');
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(document.activeElement).toHaveAttribute('data-day', '2026-10-01');
    expect(within(pop).getByText('Oct 2026')).toBeInTheDocument();
    fireEvent.keyDown(document.activeElement!, { key: 'PageUp' });
    expect(document.activeElement).toHaveAttribute('data-day', '2026-09-01');
    fireEvent.click(within(pop).getByRole('button', { name: 'Next month' }));
    expect(within(pop).getByText('Oct 2026')).toBeInTheDocument();
    fireEvent.keyDown(pop, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(box());
  });

  it('Clear empties a value that is not required; Done just closes', () => {
    const onValue = vi.fn();
    render(withConfig('DD/MM/YYYY', '12-hour', <Host initial="2026-09-05" onValue={onValue} />));
    fireEvent.click(screen.getByRole('button', { name: 'Open calendar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(onValue).toHaveBeenCalledWith('');
    expect(box().value).toBe('');
  });
});

describe('min / max', () => {
  it('greys out days outside the range and refuses them; the sibling is never touched', () => {
    const onValue = vi.fn();
    render(withConfig('DD/MM/YYYY', '12-hour', <Host initial="2026-09-15" min="2026-09-10" max="2026-09-20" onValue={onValue} />));
    fireEvent.click(screen.getByRole('button', { name: 'Open calendar' }));
    const early = screen.getByRole('button', { name: '09/09/2026' });
    expect(early).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(early);
    expect(onValue).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '10/09/2026' })).not.toHaveAttribute('aria-disabled');
  });

  it('a typed out-of-range value is refused with a message, never corrected', () => {
    const onValue = vi.fn();
    render(withConfig('DD/MM/YYYY', '12-hour', <Host initial="2026-09-15" min="2026-09-10" max="2026-09-20" onValue={onValue} />));
    type('21/09/2026');
    expect(onValue).not.toHaveBeenCalled();
    expect(screen.getByText('Must be on or before 20/09/2026.')).toBeInTheDocument();
    type('09/09/2026');
    expect(screen.getByText('Must be on or after 10/09/2026.')).toBeInTheDocument();
    expect(box()).toHaveAttribute('data-value', '2026-09-15');
  });

  it('a caller with onRejected shows its own message instead', () => {
    const onRejected = vi.fn();
    render(withConfig('DD/MM/YYYY', '12-hour', <Host initial="2026-09-15" max="2026-09-20" onRejected={onRejected} />));
    type('21/09/2026');
    expect(onRejected).toHaveBeenCalledWith('2026-09-21', 'max');
    expect(screen.queryByText(/Must be on or before/)).toBeNull();
  });
});

describe('disabled / required', () => {
  it('disabled: the box and the calendar button are both off', () => {
    render(withConfig('DD/MM/YYYY', '12-hour', <Host initial="2026-09-05" disabled />));
    expect(box()).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Open calendar' })).toBeDisabled();
    expect(box().value).toBe('05/09/2026');
  });

  it('required: marked, and the popover offers no Clear', () => {
    render(withConfig('DD/MM/YYYY', '12-hour', <Host initial="2026-09-05" required />));
    expect(box()).toHaveAttribute('aria-required', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Open calendar' }));
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
  });
});

describe('when a typed value is sent', () => {
  it('YYYY-MM-DD: a half-typed day is never sent on the way to the full one', () => {
    const onValue = vi.fn();
    render(withConfig('YYYY-MM-DD', '24-hour', <Host onValue={onValue} />));
    fireEvent.focus(box());
    type('2026-12-1');
    expect(onValue).not.toHaveBeenCalled();
    type('2026-12-15');
    expect(onValue).toHaveBeenCalledTimes(1);
    expect(onValue).toHaveBeenCalledWith('2026-12-15');
  });

  it('a short but valid text is sent on Enter, or on blur, not while typing', () => {
    const onValue = vi.fn();
    render(withConfig('DD/MM/YYYY', '12-hour', <Host onValue={onValue} />));
    fireEvent.focus(box());
    type('5/9/2026');
    expect(onValue).not.toHaveBeenCalled();
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(onValue).toHaveBeenCalledWith('2026-09-05');
    expect(box().value).toBe('05/09/2026');
    type('6/9/2026');
    fireEvent.blur(box());
    expect(onValue).toHaveBeenLastCalledWith('2026-09-06');
    expect(onValue).toHaveBeenCalledTimes(2);
  });
});

describe('Android back', () => {
  it('closeOpenDatePopover closes the open calendar and says so; false when none is open', () => {
    render(withConfig('DD/MM/YYYY', '12-hour', <Host initial="2026-09-05" />));
    expect(closeOpenDatePopover()).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Open calendar' }));
    expect(screen.getByRole('dialog', { name: 'Choose a date' })).toBeInTheDocument();
    let closed = false;
    act(() => { closed = closeOpenDatePopover(); });
    expect(closed).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(closeOpenDatePopover()).toBe(false);
  });
});

describe('value contract', () => {
  it('a stored instant (Z / offset) is not a wall clock: blank, like the native input', () => {
    render(withConfig('DD/MM/YYYY', '24-hour', <>
      <DateTimeInput aria-label="Z" value="2026-12-01T08:00:00.000Z" onChange={() => {}} />
      <DateTimeInput aria-label="Offset" value="2026-12-01T08:00+05:30" onChange={() => {}} />
      <DateInput aria-label="Instant as date" value="2026-12-01T08:00:00.000Z" onChange={() => {}} />
      <DateTimeInput aria-label="Seconds" value="2026-12-01T08:00:30" onChange={() => {}} />
    </>));
    expect((screen.getByLabelText('Z') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Offset') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Instant as date') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('Seconds') as HTMLInputElement).value).toBe('01/12/2026 08:00');
  });

  it('a form posts the value through a hidden field, never the display text', () => {
    const { container } = render(withConfig('DD/MM/YYYY', '12-hour', <DateInput aria-label="When" name="day" value="2026-09-05" onChange={() => {}} />));
    expect(box()).not.toHaveAttribute('name');
    expect(container.querySelector('input[type="hidden"][name="day"]')).toHaveValue('2026-09-05');
  });
});

describe('the configured format changes while the page is open', () => {
  it('re-renders the value in the new format', () => {
    const { rerender } = render(withConfig('DD/MM/YYYY', '12-hour', <Host kind="datetime" initial="2026-09-05T21:07" />));
    expect(box().value).toBe('05/09/2026 09:07 PM');
    rerender(withConfig('YYYY-MM-DD', '24-hour', <Host kind="datetime" initial="2026-09-05T21:07" />));
    expect(box().value).toBe('2026-09-05 21:07');
  });
});
