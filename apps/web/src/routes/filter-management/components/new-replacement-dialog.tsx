/**
 * New Schedule: add ONE replacement row without a file (operator 2026-12-25), the
 * counterpart of the PM page's New Schedule. One row = AHU + micron + date. The
 * Qty and dimensions are the AHU's own (the server reads them again), and the
 * row goes through the same checks and approval workflow as an uploaded one.
 */
import { useState } from 'react';
import useSWR from 'swr';
import type { useReauth } from '@/hooks/use-reauth';
import { apiClient } from '@/lib/api-client';
import { useDateColumnFormat } from '@/lib/date-column';
import { DateInput } from '@/components/ui/date-input';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { RemarksField, isRemarkValid } from '@/components/ui/remarks-field';
import { LoadError, loadFailure } from '@/components/ui/load-error';

interface AhuOption { id: string; name: string; microns: Array<{ micron: string; qty: number; dimensions: string }> }
type Added = { entry?: { approvalStatus?: string } };

export function NewReplacementDialog({ reauth, onAdded, onClose }: {
  reauth: Pick<ReturnType<typeof useReauth>, 'execute'>;
  onAdded: (message: string) => void;
  onClose: () => void;
}) {
  const { data, error, isLoading, mutate: reload } = useSWR<{ data: AhuOption[] }>('/api/replacement-schedules/new-entry-options');
  const { formatDateColumn } = useDateColumnFormat();
  const failedLoad = loadFailure(error, data);
  const [ahuId, setAhuId] = useState('');
  const [micron, setMicron] = useState('');
  const [date, setDate] = useState('');
  const [tolerance, setTolerance] = useState('0');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState('');

  const ahus = data?.data ?? [];
  const ahu = ahus.find((a) => a.id === ahuId);
  const picked = ahu?.microns.find((m) => m.micron === micron);
  const toleranceOk = /^\d+$/.test(tolerance.trim()) && Number(tolerance) <= 365;
  const ready = !!ahu && !!picked && !!date && toleranceOk && isRemarkValid(reason);

  const submit = () => {
    if (!ahu || !picked || !ready) return;
    // Captured before execute: the callback can run twice (prompt, then retry).
    const body = { ahuId: ahu.id, filterMicron: picked.micron, scheduleDate: date, toleranceDays: Number(tolerance), reason: reason.trim() };
    const url = '/api/replacement-schedules/entries';
    setBusy(true);
    setRefusal('');
    let status: string | undefined;
    reauth.execute('UPLOAD_REPLACEMENT_SCHEDULE', async (password?: string) => {
      const res = password ? await apiClient.postWithReauth<Added>(url, body, password) : await apiClient.post<Added>(url, body);
      status = res?.entry?.approvalStatus;
    }, {
      onSuccess: () => onAdded(`${ahu.name}, micron ${picked.micron}, ${formatDateColumn(date)}: ${status === 'APPROVED' ? 'approved' : 'sent for review'}.`),
      onError: (e: unknown) => { setBusy(false); setRefusal((e as { message?: string })?.message || 'The row was not added.'); },
      onCancel: () => setBusy(false),
    });
  };

  const label = 'block text-xs font-semibold text-slate-600 mb-1';
  return (
    <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center z-[56] p-4">
      <div role="dialog" aria-modal="true" aria-labelledby="new-replacement-title" className="bg-white border border-slate-200 rounded-2xl w-full max-w-md p-5 shadow-2xl max-h-[90vh] overflow-y-auto space-y-4">
        <div>
          <h3 id="new-replacement-title" className="text-lg font-bold text-slate-800">New Replacement Schedule</h3>
          <p className="text-xs text-slate-500 mt-1">Adds one replacement for the AHU's filters of one micron. Rows already on the schedule are not changed.</p>
        </div>
        {failedLoad ? <LoadError compact error={failedLoad} onRetry={() => reload()} what="the AHUs" /> : (
          <>
            <div>
              <label htmlFor="nr-ahu" className={label}>AHU</label>
              <Select id="nr-ahu" value={ahuId} disabled={isLoading || busy} onChange={(e) => { setAhuId(e.target.value); setMicron(''); }}>
                <option value="">{isLoading ? 'Loading…' : 'Select an AHU…'}</option>
                {ahus.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </Select>
              {ahu && ahu.microns.length === 0 && <p className="text-xs text-amber-700 mt-1">This AHU has no approved filters with a micron size.</p>}
            </div>
            <div>
              <label htmlFor="nr-micron" className={label}>Filter micron</label>
              <Select id="nr-micron" value={micron} disabled={!ahu || busy} onChange={(e) => setMicron(e.target.value)}>
                <option value="">Select a micron…</option>
                {ahu?.microns.map((m) => <option key={m.micron} value={m.micron}>{m.micron}</option>)}
              </Select>
              {picked && <p className="text-xs text-slate-500 mt-1" data-testid="nr-qty">Qty {picked.qty}{picked.dimensions ? ` · Dimensions ${picked.dimensions}` : ''}</p>}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="nr-date" className={label}>Schedule date</label>
                <DateInput id="nr-date" containerClassName="w-full" value={date} disabled={busy} onChange={setDate} />
              </div>
              <div>
                <label htmlFor="nr-tolerance" className={label}>Tolerance days</label>
                <Input id="nr-tolerance" type="number" min={0} max={365} step={1} value={tolerance} disabled={busy} aria-invalid={!toleranceOk} onChange={(e) => setTolerance(e.target.value)} />
                {!toleranceOk && <p className="text-[11px] text-red-500 mt-1">A whole number from 0 to 365.</p>}
              </div>
            </div>
            <RemarksField value={reason} onChange={setReason} label="Reason" rows={2} placeholder="Why is this replacement added? (required)" testId="nr-reason" className="" />
          </>
        )}
        {refusal && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{refusal}</p>}
        <div className="flex gap-2">
          <button type="button" onClick={onClose} disabled={busy} className="flex-1 py-2 bg-slate-100 text-slate-600 rounded-lg text-sm font-medium hover:bg-slate-200 disabled:opacity-50">Cancel</button>
          <button type="button" onClick={submit} disabled={busy || !ready} className="flex-1 py-2 bg-brand-600 text-white rounded-lg text-sm font-semibold hover:bg-brand-700 disabled:opacity-50 disabled:cursor-not-allowed">{busy ? 'Adding…' : 'Add replacement'}</button>
        </div>
      </div>
    </div>
  );
}
