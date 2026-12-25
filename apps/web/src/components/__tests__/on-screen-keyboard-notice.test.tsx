import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';

const native = vi.hoisted(() => ({ status: vi.fn(), openSettings: vi.fn(async () => {}) }));
vi.mock('@capacitor/core', () => ({ registerPlugin: () => native }));
import { OnScreenKeyboardNotice } from '../on-screen-keyboard-notice';

const setNative = (on: boolean) => { (window as any).Capacitor = on ? { isNativePlatform: () => true } : undefined; };
const show = () => render(<><OnScreenKeyboardNotice /><input aria-label="Remarks" /><input aria-label="Scan" readOnly /><input aria-label="Tick" type="checkbox" /></>);
const focus = async (name: string) => { fireEvent.focusIn(screen.getByLabelText(name)); await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); };

describe('OnScreenKeyboardNotice', () => {
  beforeEach(() => { vi.clearAllMocks(); setNative(true); native.status.mockResolvedValue({ hardKeyboard: true, onScreenAllowed: false }); });
  afterEach(() => { cleanup(); setNative(false); });

  it('a typing field with the reader connected: explains and opens the setting', async () => {
    show();
    await focus('Remarks');
    expect(await screen.findByRole('alert')).toHaveTextContent('it hides the on-screen one');
    fireEvent.click(screen.getByRole('button', { name: 'Open keyboard setting' }));
    await waitFor(() => expect(native.openSettings).toHaveBeenCalledTimes(1));
  });

  it('says "may hide" when the tablet does not tell', async () => {
    native.status.mockResolvedValue({ hardKeyboard: true });
    show();
    await focus('Remarks');
    expect(screen.getByRole('alert')).toHaveTextContent('it may hide');
  });

  it('nothing without a reader, with the setting on, for a field nobody types in, or in a browser', async () => {
    show();
    await focus('Scan'); await focus('Tick');
    expect(native.status).not.toHaveBeenCalled();
    native.status.mockResolvedValue({ hardKeyboard: false, onScreenAllowed: false });
    await focus('Remarks');
    expect(screen.queryByRole('alert')).toBeNull();
    native.status.mockResolvedValue({ hardKeyboard: true, onScreenAllowed: true });
    await focus('Remarks');
    expect(screen.queryByRole('alert')).toBeNull();
    cleanup(); setNative(false); native.status.mockClear();
    show();
    await focus('Remarks');
    expect(native.status).not.toHaveBeenCalled();
  });

  it('"Not now" keeps it away until the app is opened again', async () => {
    show();
    await focus('Remarks');
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    await focus('Remarks');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
