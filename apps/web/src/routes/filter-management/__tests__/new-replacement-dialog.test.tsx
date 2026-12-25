/** Replacement Schedule page: New Schedule adds one row without a file (2026-12-25). */
import { describe, it, expect } from 'vitest';
import { screen, fireEvent, waitFor, within } from '@testing-library/react';
import { mockApi, renderPage, type MockRoute } from '@/test-utils/page-harness';
import { baseRoutes, usePageTestLifecycle, SA, role, passReauth, expectSigned } from './fm-test-kit';
import { ReplacementSchedulePage } from '../replacement-schedule';

usePageTestLifecycle();

const URL_ = '/api/replacement-schedules/entries';
const OPTIONS = { data: [
  { id: 'a1', name: 'AHU-1', microns: [{ micron: '5', qty: 1, dimensions: '' }, { micron: '10', qty: 4, dimensions: '610x610' }] },
  { id: 'a2', name: 'AHU-2', microns: [] },
] };
const setup = (extra: MockRoute[] = [], reauthActions: string[] = [], schedules: unknown[] = []) => mockApi([
  ...extra,
  { path: '/api/replacement-schedules/new-entry-options', body: OPTIONS },
  { path: '/api/replacement-schedules', body: { data: schedules } },
  { path: '/api/config/replacement-schedule-filters/current', body: { enabled: false } },
  { path: '/api/assets/identifiers', body: { data: [] } },
  ...baseRoutes({ reauthActions }),
]);
const dialog = () => screen.getByRole('dialog', { name: 'New Replacement Schedule' });
const set = (label: string | RegExp, value: string) => fireEvent.change(within(dialog()).getByLabelText(label), { target: { value } });
const addBtn = () => within(dialog()).getByRole('button', { name: 'Add replacement' });
async function fill() {
  fireEvent.click(await screen.findByRole('button', { name: 'New Schedule' }));
  await within(dialog()).findByRole('option', { name: 'AHU-1' });
  set('AHU', 'a1');
  set('Filter micron', '10');
  expect(screen.getByTestId('nr-qty')).toHaveTextContent('Qty 4 · Dimensions 610x610');
  set('Schedule date', '20/01/2030');
  fireEvent.blur(within(dialog()).getByLabelText('Schedule date'));
  set('Tolerance days', '3');
  expect(addBtn()).toBeDisabled(); // no reason yet
  set(/Reason/, '  yearly change ');
  await waitFor(() => expect(addBtn()).toBeEnabled());
}

describe('Replacement Schedule: New Schedule', () => {
  it('sends one signed row and closes', async () => {
    const api = setup([{ method: 'POST', path: URL_, status: 201, body: { entry: { approvalStatus: 'PENDING_REVIEW' } } }], ['UPLOAD_REPLACEMENT_SCHEDULE']);
    renderPage(<ReplacementSchedulePage />, { user: SA, api });
    await fill();
    fireEvent.click(addBtn());
    await passReauth();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'New Replacement Schedule' })).toBeNull());
    const sent = api.requests.filter((x) => x.method === 'POST' && x.url.includes(URL_));
    expect(sent).toHaveLength(1);
    expect(sent[0].json).toMatchObject({ ahuId: 'a1', filterMicron: '10', scheduleDate: '2030-01-20', toleranceDays: 3, reason: 'yearly change' });
    expectSigned(sent[0]);
    expect(api.unmatched).toEqual([]);
  });

  it('a refusal is shown in the dialog, which keeps what was typed', async () => {
    const api = setup([{ method: 'POST', path: URL_, status: 409, body: { error: 'REPLACEMENT_ROW_EXISTS', message: 'AHU-1 already has a replacement row' } }]);
    renderPage(<ReplacementSchedulePage />, { user: SA, api });
    await fill();
    fireEvent.click(addBtn());
    expect(await within(dialog()).findByRole('alert')).toHaveTextContent('AHU-1 already has a replacement row');
    expect(within(dialog()).getByLabelText('AHU')).toHaveValue('a1');
    expect(addBtn()).toBeEnabled();
  });

  it('an AHU with no approved filters says so; a role that cannot upload has no button', async () => {
    const one = renderPage(<ReplacementSchedulePage />, { user: SA, api: setup() });
    fireEvent.click(await screen.findByRole('button', { name: 'New Schedule' }));
    await within(dialog()).findByRole('option', { name: 'AHU-2' });
    set('AHU', 'a2');
    expect(within(dialog()).getByText('This AHU has no approved filters with a micron size.')).toBeInTheDocument();
    one.unmount();
    localStorage.clear();
    renderPage(<ReplacementSchedulePage />, { user: role('OPERATOR', ['REPLACEMENT_SCHEDULE_VIEW']), api: setup() });
    await screen.findByText('No schedule has been uploaded.');
    expect(screen.queryByRole('button', { name: 'New Schedule' })).toBeNull();
  });
});
