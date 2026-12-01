/**
 * useScanBurstRedirect (2026-12-01): a keyboard-wedge reader burst that lands in
 * the mandatory stage-remarks box goes to the scan, never into the remark; a
 * person's typing — even a fast run — stays in the remark, whole.
 *
 * jsdom never inserts a character on keydown, so the "leaked" first keys are
 * modelled by the remark state the test holds; what matters is what the hook
 * calls: setRemark (back to the text before the run) and onScan (the tag).
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { useRef, useState } from 'react';
import { render, fireEvent, act, screen } from '@testing-library/react';
import { useScanBurstRedirect, SCAN_BURST_END_MS } from '../use-scan-burst-redirect';

let t = 1_000_000;
const clock = () => vi.spyOn(Date, 'now').mockImplementation(() => t);
afterEach(() => { vi.restoreAllMocks(); });

function Host({ onScan, initial = 'Washed', enabled = true }: { onScan: (tag: string) => void; initial?: string; enabled?: boolean }) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [remark, setRemark] = useState(initial);
  const now = useRef(remark);
  now.current = remark;
  useScanBurstRedirect({ boxRef, getRemark: () => now.current, setRemark, onScan, enabled });
  return (
    <>
      <div ref={boxRef}><textarea data-testid="remark" value={remark} onChange={(e) => setRemark(e.target.value)} /></div>
      <input data-testid="other" />
    </>
  );
}

/** keydowns `gap` ms apart, on `el`. */
function type(el: HTMLElement, text: string, gap: number) {
  for (const k of text) { t += gap; fireEvent.keyDown(el, { key: k }); }
}
const quiet = () => act(async () => { await new Promise((r) => setTimeout(r, SCAN_BURST_END_MS + 50)); });

describe('useScanBurstRedirect', () => {
  it('a reader burst ending in Enter is scanned; the remark keeps what it held before the burst', async () => {
    clock();
    const onScan = vi.fn();
    render(<Host onScan={onScan} />);
    const box = screen.getByTestId('remark');
    // The first two keys of a burst land before it can be recognised: model that
    // (a browser inserts each character right after its keydown).
    t += 8; fireEvent.keyDown(box, { key: 'E' }); fireEvent.change(box, { target: { value: 'WashedE' } });
    t += 8; fireEvent.keyDown(box, { key: '2' }); fireEvent.change(box, { target: { value: 'WashedE2' } });
    type(box, '001122', 8);
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    box.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(onScan).toHaveBeenCalledWith('E2001122');
    expect(box).toHaveValue('Washed');
  });

  it('a burst without Enter is scanned after the quiet period', async () => {
    clock();
    const onScan = vi.fn();
    render(<Host onScan={onScan} />);
    type(screen.getByTestId('remark'), 'ABCDEF1234', 5);
    expect(onScan).not.toHaveBeenCalled();
    await quiet();
    expect(onScan).toHaveBeenCalledWith('ABCDEF1234');
    expect(screen.getByTestId('remark')).toHaveValue('Washed');
  });

  it('keys from the third of a burst are swallowed (never reach the box or the page)', () => {
    clock();
    render(<Host onScan={vi.fn()} />);
    const box = screen.getByTestId('remark');
    const seen: string[] = [];
    const listen = (e: KeyboardEvent) => { seen.push(e.key); };
    document.addEventListener('keydown', listen);
    try {
      type(box, 'XYZW', 5);
    } finally { document.removeEventListener('keydown', listen); }
    expect(seen).toEqual(['X', 'Y']);
  });

  it('a person typing (slow keys) is left alone', async () => {
    clock();
    const onScan = vi.fn();
    render(<Host onScan={onScan} />);
    type(screen.getByTestId('remark'), 'dusty filter', 150);
    await quiet();
    expect(onScan).not.toHaveBeenCalled();
    expect(screen.getByTestId('remark')).toHaveValue('Washed');
  });

  it('a short fast run (a quick typist, < 6 characters) is put back into the remark, whole', async () => {
    clock();
    const onScan = vi.fn();
    render(<Host onScan={onScan} initial="Wash" />);
    type(screen.getByTestId('remark'), 'ed!', 20);
    await quiet();
    expect(onScan).not.toHaveBeenCalled();
    expect(screen.getByTestId('remark')).toHaveValue('Washed!');
  });

  it('keys typed into another field, or while disabled, are not touched', async () => {
    clock();
    const onScan = vi.fn();
    const { unmount } = render(<Host onScan={onScan} />);
    type(screen.getByTestId('other'), 'E2001122', 5);
    await quiet();
    expect(onScan).not.toHaveBeenCalled();
    unmount();
    render(<Host onScan={onScan} enabled={false} />);
    type(screen.getByTestId('remark'), 'E2001122', 5);
    await quiet();
    expect(onScan).not.toHaveBeenCalled();
  });
});
