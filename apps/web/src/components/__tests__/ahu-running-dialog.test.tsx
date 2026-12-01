import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup, within } from '@testing-library/react';
import { AhuRunningDialog, closeAhuRunningDialog } from '../ahu-running-dialog';
import { announceAhuRunning, AHU_RUNNING_MESSAGE, isAhuRunningError, ahuRunningError } from '@/lib/ahu-running-events';
import { announceSessionEnded } from '@/lib/session-events';

/**
 * The "AHU is ON" popup (2026-12-01). One instance per shell (AppLayout, tablet
 * wrapper), driven only by lib/ahu-running-events.ts: the api-client on a 409
 * AHU_RUNNING, the tablet on an offline refusal.
 */
afterEach(() => cleanup());

const names = () => within(screen.getByRole('list', { name: 'AHUs that are ON' })).getAllByRole('listitem').map((li) => li.textContent);

describe('AhuRunningDialog', () => {
  it('renders nothing until a refusal is announced', () => {
    render(<AhuRunningDialog />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it("shows the operator's message and the AHU names", () => {
    render(<AhuRunningDialog />);
    act(() => announceAhuRunning({ message: AHU_RUNNING_MESSAGE, ahus: [{ id: 'a1', name: 'AHU-01' }] }));
    const dialog = screen.getByRole('dialog', { name: 'AHU is ON' });
    expect(within(dialog).getByText(AHU_RUNNING_MESSAGE)).toBeInTheDocument();
    expect(names()).toEqual(['AHU-01']);
    expect(within(dialog).getByText('AHU switched ON')).toBeInTheDocument();
    // Online refusal: no "checked against this device's copy" line.
    expect(within(dialog).queryByText(/last received/)).not.toBeInTheDocument();
  });

  it('merges refusals that arrive while it is open, without duplicates, and OK clears it', () => {
    render(<AhuRunningDialog />);
    act(() => announceAhuRunning({ ahus: [{ id: 'a1', name: 'AHU-01' }] }));
    act(() => announceAhuRunning({ ahus: [{ id: 'a1', name: 'AHU-01' }, { id: 'a2', name: 'AHU-02' }], offline: true }));
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(names()).toEqual(['AHU-01', 'AHU-02']);
    expect(screen.getByText('AHUs switched ON (2)')).toBeInTheDocument();
    expect(screen.getByText(/last received/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // A later refusal starts a fresh list.
    act(() => announceAhuRunning({ ahus: [{ id: 'a3', name: 'AHU-03' }] }));
    expect(names()).toEqual(['AHU-03']);
  });

  it('falls back to the standard message and the id when the server sends neither', () => {
    render(<AhuRunningDialog />);
    act(() => announceAhuRunning({ message: '  ', ahus: [{ id: 'a9', name: '' }, null as any, { name: 'no id' } as any] }));
    expect(screen.getByText(AHU_RUNNING_MESSAGE)).toBeInTheDocument();
    expect(names()).toEqual(['a9']);
  });

  it('Escape closes it, and so does the session ending', () => {
    render(<AhuRunningDialog />);
    act(() => announceAhuRunning({ ahus: [{ id: 'a1', name: 'AHU-01' }] }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    act(() => announceAhuRunning({ ahus: [{ id: 'a1', name: 'AHU-01' }] }));
    act(() => announceSessionEnded());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('closeAhuRunningDialog (Android back): closes an open popup and says so; false when none is open or mounted', () => {
    expect(closeAhuRunningDialog()).toBe(false); // nothing mounted
    const { unmount } = render(<AhuRunningDialog />);
    expect(closeAhuRunningDialog()).toBe(false); // mounted, closed
    act(() => announceAhuRunning({ ahus: [{ id: 'a1', name: 'AHU-01' }] }));
    let closed = false;
    act(() => { closed = closeAhuRunningDialog(); });
    expect(closed).toBe(true);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(closeAhuRunningDialog()).toBe(false); // a second back press passes through
    unmount();
    expect(closeAhuRunningDialog()).toBe(false);
  });

  it('the OK button is a 44 px touch target (tablet)', () => {
    render(<AhuRunningDialog />);
    act(() => announceAhuRunning({ ahus: [] }));
    expect(screen.getByRole('button', { name: 'OK' }).className).toContain('min-h-[44px]');
  });
});

describe('ahu-running-events helpers', () => {
  it('isAhuRunningError reads the code on .code or .error, like the api-client error', () => {
    expect(isAhuRunningError({ code: 'AHU_RUNNING' })).toBe(true);
    expect(isAhuRunningError({ error: 'AHU_RUNNING' })).toBe(true);
    expect(isAhuRunningError({ code: 'CYCLE_ACTIVE' })).toBe(false);
    expect(isAhuRunningError(null)).toBe(false);
  });

  it('ahuRunningError has the api-client error shape', () => {
    const e = ahuRunningError([{ id: 'a1', name: 'AHU-01' }]);
    expect(e).toBeInstanceOf(Error);
    expect(e).toMatchObject({ status: 409, code: 'AHU_RUNNING', error: 'AHU_RUNNING', message: AHU_RUNNING_MESSAGE, connectionInfo: { ahus: [{ id: 'a1', name: 'AHU-01' }] } });
  });
});
