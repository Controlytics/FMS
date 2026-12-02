/** components/ui/load-error.tsx (2026-12-02, F-07): one failed-load panel for every list page. */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { LoadError, loadFailure, describeLoadError, refreshFailure, StaleDataNotice, formLoadGate } from '../load-error';

const httpError = (status: number, message?: string) => Object.assign(new Error(message ?? ''), { status });

describe('loadFailure', () => {
  it('is the error only when the read failed AND nothing loaded', () => {
    const e = httpError(500, 'boom');
    expect(loadFailure(e, undefined)).toBe(e);
    // a failed background refresh keeps the rows already shown
    expect(loadFailure(e, { data: [] })).toBeUndefined();
    expect(loadFailure(e, [])).toBeUndefined();
    expect(loadFailure(undefined, undefined)).toBeUndefined();
    // a literal JSON null is an answer, not a failure
    expect(loadFailure(e, null)).toBeUndefined();
  });
});

describe('describeLoadError', () => {
  it('names a refusal, a dropped connection and a server message', () => {
    expect(describeLoadError(httpError(403, 'Insufficient permissions'))).toBe('You do not have permission to view this.');
    expect(describeLoadError(httpError(401, 'Missing token'))).toBe('Your session has ended. Sign in again to continue.');
    expect(describeLoadError(new TypeError('Failed to fetch'))).toBe('The server could not be reached. Check the connection and try again.');
    // any status-less TypeError is a request that never got an answer
    expect(describeLoadError(new TypeError('Load failed'))).toMatch(/could not be reached/);
    expect(describeLoadError(Object.assign(new TypeError('x'), { name: 'TypeError' }))).toMatch(/could not be reached/);
    expect(describeLoadError(httpError(503, 'The server is busy. Try again in a moment.'))).toBe('The server is busy. Try again in a moment.');
    // a server answer that relays a connection failure of ITS own is still the server's message
    expect(describeLoadError(httpError(502, 'LDAP bind failed: connect ECONNREFUSED'))).toBe('LDAP bind failed: connect ECONNREFUSED');
  });

  it('falls back when there is no message', () => {
    expect(describeLoadError(httpError(500, '   '))).toBe('The server answered with an error (500).');
    expect(describeLoadError(new Error(''))).toBe('The server did not answer.');
    expect(describeLoadError(undefined)).toBe('The server did not answer.');
    expect(describeLoadError('weird')).toBe('The server did not answer.');
  });
});

describe('<LoadError>', () => {
  it('is an alert that names what failed and why, with Retry', () => {
    const onRetry = vi.fn();
    render(<LoadError error={httpError(500, 'db timeout')} onRetry={onRetry} what="the audit trail" />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Could not load the audit trail');
    expect(alert).toHaveTextContent('db timeout');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('a 403 offers no Retry (retrying cannot grant access); no handler, no button', () => {
    const { unmount } = render(<LoadError error={httpError(403)} onRetry={() => {}} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load this data');
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    unmount();
    render(<LoadError error={httpError(500, 'x')} compact />);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.getByRole('alert').className).toMatch(/py-8/);
  });
});

describe('a failed refresh (rows already on screen)', () => {
  it('refreshFailure is the error only when rows from an earlier read are still there', () => {
    const e = httpError(503, 'busy');
    expect(refreshFailure(e, { data: [] })).toBe(e);
    expect(refreshFailure(e, undefined)).toBeUndefined(); // that is a load failure, not a refresh one
    expect(refreshFailure(undefined, { data: [] })).toBeUndefined();
  });

  it('<StaleDataNotice> says the list is the last one loaded and why, with Retry (none for a 403)', () => {
    const onRetry = vi.fn();
    const { unmount } = render(<StaleDataNotice error={httpError(503, 'Busy, try again')} onRetry={onRetry} what="the PM tasks" />);
    const notice = screen.getByRole('status');
    expect(notice).toHaveTextContent('Could not refresh the PM tasks');
    expect(notice).toHaveTextContent('Showing the last loaded list. Busy, try again');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    unmount();
    render(<StaleDataNotice error={httpError(403)} onRetry={onRetry} />);
    expect(screen.getByRole('status')).toHaveTextContent('Could not refresh this list');
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });
});

describe('formLoadGate (settings forms, 2026-12-02)', () => {
  it('failed = the first read that failed with nothing loaded; ready only when every read has data', () => {
    const e1 = httpError(500, 'a'); const e2 = httpError(503, 'b');
    expect(formLoadGate([{ data: {} }, { data: [] }])).toMatchObject({ failed: undefined, ready: true });
    expect(formLoadGate([{ data: undefined }, { data: [] }])).toMatchObject({ failed: undefined, ready: false }); // still loading
    expect(formLoadGate([{ data: undefined, error: e1 }, { data: undefined, error: e2 }]).failed).toBe(e1);
    // a failed REFRESH of loaded settings does not hide the form
    expect(formLoadGate([{ data: { a: 1 }, error: e1 }])).toMatchObject({ failed: undefined, ready: true });
    expect(formLoadGate([]).ready).toBe(true);
  });

  it('retry re-reads every read that has no data, and only those', () => {
    const a = vi.fn(); const b = vi.fn(); const c = vi.fn();
    formLoadGate([{ data: undefined, error: httpError(500), mutate: a }, { data: {}, mutate: b }, { data: undefined, mutate: c }, { data: undefined }]).retry();
    expect([a.mock.calls.length, b.mock.calls.length, c.mock.calls.length]).toEqual([1, 0, 1]);
  });
});
