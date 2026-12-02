/**
 * SuperAdminRecordEditDialog `date` fields (2026-12-02).
 *
 * A `@db.Date` column (a deviation's scheduled date and window) is a CALENDAR
 * DAY stored at UTC midnight. As a `datetime` field it went through the
 * configured zone both ways: in India the picked midnight went out as 18:30Z of
 * the day before (the column saved the PREVIOUS day), in New York the box opened
 * on the day before at 19:00. A `date` field is seeded with the stored day and
 * sends the bare yyyy-mm-dd it holds, whatever the zone. The process zone and the
 * configured zone are pinned together, as on a real PC.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { screen, fireEvent, waitFor, act } from '@testing-library/react';
import { renderPage, mockApi } from '@/test-utils/page-harness';
import { pinTimeZone } from '@/test-utils/pin-time-zone';
import { SuperAdminRecordEditDialog, type EditFieldSpec, type SuperAdminRecordEditDialogProps } from '../super-admin-record-edit';

const FIELDS: EditFieldSpec[] = [
  { key: 'day', label: 'Scheduled date', type: 'date', required: true },
  { key: 'from', label: 'Window start', type: 'date' },
  { key: 'note', label: 'Note', type: 'text' },
];

const ZONES = [
  { tz: 'Asia/Kolkata', dateFormat: 'DD/MM/YYYY', typed: '11/03/2026', shown: '10/03/2026' },
  { tz: 'America/New_York', dateFormat: 'MM/DD/YYYY', typed: '03/11/2026', shown: '03/10/2026' },
];

for (const z of ZONES) {
  describe(`date fields — ${z.tz}`, () => {
    let restore: () => void = () => {};
    let consoleError: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      restore = pinTimeZone(z.tz);
      consoleError = vi.spyOn(console, 'error');
    });
    afterEach(() => {
      expect(consoleError).not.toHaveBeenCalled();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      sessionStorage.clear();
      localStorage.clear();
      restore();
    });

    function open(initial: Record<string, any> = { day: '2026-03-10T00:00:00.000Z', from: null, note: 'n' }) {
      const api = mockApi([
        { path: '/api/config/datetime/current', body: { dateFormat: z.dateFormat, timeFormat: '24-hour', timezone: z.tz } },
        { path: '/api/config/action-reauth/my-actions', body: { actions: [] } },
      ]);
      const props: SuperAdminRecordEditDialogProps = {
        open: true, title: 'Edit deviation', fields: FIELDS, initial,
        onSave: vi.fn(async () => ({ ok: true })), onSaved: vi.fn(), onClose: vi.fn(),
      };
      renderPage(<SuperAdminRecordEditDialog {...props} />, { api, user: { role: 'SUPER_ADMIN' } });
      return { api, props };
    }
    async function settle(api: ReturnType<typeof mockApi>) {
      await waitFor(() => expect(api.calls('GET', '/api/config/datetime/current')).toHaveLength(1));
      await waitFor(() => expect(api.calls('GET', '/api/config/action-reauth/my-actions')).toHaveLength(1));
      await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    }
    const box = (label: RegExp) => screen.getByLabelText(label);
    const save = () => screen.getByRole('button', { name: 'Save changes' });
    const reason = () => screen.getByLabelText(/Reason for this change/);

    it('opens on the stored calendar day (never the day before), in the configured format; a null day is blank', async () => {
      const { api } = open();
      await settle(api);
      expect(box(/^Scheduled date/)).toHaveAttribute('data-value', '2026-03-10');
      expect(box(/^Scheduled date/)).toHaveValue(z.shown);
      expect(box(/^Window start/)).toHaveAttribute('data-value', '');
    });

    it('a picked day goes out as exactly that bare yyyy-mm-dd', async () => {
      const { api, props } = open();
      await settle(api);
      fireEvent.change(box(/^Scheduled date/), { target: { value: z.typed } });
      expect(box(/^Scheduled date/)).toHaveAttribute('data-value', '2026-03-11');
      fireEvent.change(reason(), { target: { value: 'Moved by QA' } });
      fireEvent.click(save());
      await waitFor(() => expect(props.onClose).toHaveBeenCalledTimes(1));
      expect(props.onSave).toHaveBeenCalledWith({ day: '2026-03-11' }, 'Moved by QA', undefined);
    });

    it('unchanged round trip: editing another field sends no day at all (the box does not re-write its value on mount)', async () => {
      const { api, props } = open();
      await settle(api);
      fireEvent.change(box(/^Note/), { target: { value: 'm' } });
      fireEvent.change(reason(), { target: { value: 'Note only' } });
      fireEvent.click(save());
      await waitFor(() => expect(props.onClose).toHaveBeenCalledTimes(1));
      expect(props.onSave).toHaveBeenCalledWith({ note: 'm' }, 'Note only', undefined);
    });

    it('a stored bare yyyy-mm-dd seeds the same day and also round-trips untouched', async () => {
      const { api, props } = open({ day: '2026-03-10', from: '2026-03-08', note: 'n' });
      await settle(api);
      expect(box(/^Scheduled date/)).toHaveAttribute('data-value', '2026-03-10');
      expect(box(/^Window start/)).toHaveAttribute('data-value', '2026-03-08');
      fireEvent.change(box(/^Note/), { target: { value: 'x' } });
      fireEvent.change(reason(), { target: { value: 'Note only' } });
      fireEvent.click(save());
      await waitFor(() => expect(props.onClose).toHaveBeenCalledTimes(1));
      expect(props.onSave).toHaveBeenCalledWith({ note: 'x' }, 'Note only', undefined);
    });

    it('clearing an optional day sends ""; clearing a required one disables Save', async () => {
      const { api, props } = open({ day: '2026-03-10T00:00:00.000Z', from: '2026-03-08T00:00:00.000Z', note: 'n' });
      await settle(api);
      fireEvent.change(box(/^Scheduled date/), { target: { value: '' } });
      fireEvent.change(reason(), { target: { value: 'Clear it' } });
      expect(save()).toBeDisabled();
      expect(save()).toHaveAttribute('title', 'Required: Scheduled date');
      fireEvent.change(box(/^Scheduled date/), { target: { value: '2026-03-10' } });
      fireEvent.change(box(/^Window start/), { target: { value: '' } });
      expect(save()).toBeEnabled();
      fireEvent.click(save());
      await waitFor(() => expect(props.onClose).toHaveBeenCalledTimes(1));
      expect(props.onSave).toHaveBeenCalledWith({ from: '' }, 'Clear it', undefined);
    });
  });
}
