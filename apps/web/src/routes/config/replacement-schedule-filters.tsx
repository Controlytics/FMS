import { useEffect, useMemo, useState } from 'react';
import { useReauth, isReauthCancelled } from '@/hooks/use-reauth';
import { ReauthPrompt } from '@/components/reauth-prompt';
import useSWR from 'swr';
import { apiClient } from '@/lib/api-client';
import { useToast } from '@/hooks/use-toast';
import { LoadError, formLoadGate } from '@/components/ui/load-error';

type Matrix = Record<string, boolean>; // role -> enabled

interface Role { name: string; displayName: string; }

/**
 * One on/off toggle. Module-level on purpose (2026-10-21): it used to be
 * declared inside the page, so every render made a NEW component type and
 * React replaced the button on each toggle - keyboard focus was lost after
 * every press. It also had no accessible name, so a screen reader announced
 * eight identical unnamed buttons.
 */
function Switch({ on, onClick, label }: { on: boolean; onClick: () => void; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={onClick}
      className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${on ? 'bg-emerald-500' : 'bg-slate-300'}`}>
      <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${on ? 'translate-x-5' : 'translate-x-0.5'}`} />
    </button>
  );
}

/**
 * Schedule AHU Filters — ONE page, BOTH matrices. Per role, two independent
 * toggles: "PM Schedule" and "Replacement Schedule" decide whether that role
 * may expand an AHU to see its filters on the respective page. Stored under two
 * separate config keys (pm-schedule-filters / replacement-schedule-filters) and
 * gated independently on each page; only this editing UI is unified.
 */
export function ReplacementScheduleFiltersPage() {
  const { toast } = useToast();
  const reauth = useReauth();
  const { data: pmData, error: pmError, mutate: mutatePm } = useSWR<Matrix>('/api/config/pm-schedule-filters');
  const { data: repData, error: repError, mutate: mutateRep } = useSWR<Matrix>('/api/config/replacement-schedule-filters');
  const { data: rolesData, error: rolesError, mutate: mutateRoles } = useSWR<Role[]>('/api/roles/active', { revalidateOnMount: true, dedupingInterval: 0 });
  // A failed read shows the error, never the built-in defaults, and Save waits
  // for the saved settings: on a failed load the form held the defaults with Save
  // enabled, and one click wrote them over the real settings (2026-12-02).
  const gate = formLoadGate([{ data: pmData, error: pmError, mutate: mutatePm }, { data: repData, error: repError, mutate: mutateRep }, { data: rolesData, error: rolesError, mutate: mutateRoles }]);

  const [pmDraft, setPmDraft] = useState<Matrix>({});
  const [repDraft, setRepDraft] = useState<Matrix>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => { if (pmData) setPmDraft(pmData); }, [pmData]);
  useEffect(() => { if (repData) setRepDraft(repData); }, [repData]);

  // SUPER_ADMIN always sees the filters — not editable here.
  const roles = useMemo(() => (rolesData ?? []).filter((r) => r.name !== 'SUPER_ADMIN'), [rolesData]);

  // Save enabled only when EITHER matrix differs from its saved copy.
  //
  // The comparison must be normalised over the role list, NOT a raw
  // JSON.stringify of the two objects: an unset role is absent from the stored
  // map but becomes an explicit `false` in the draft the moment it is toggled
  // on and back off. A raw compare would leave the button enabled forever
  // after such a no-op round trip.
  const sameMatrix = (draft: Matrix, saved: Matrix | undefined) =>
    roles.every((r) => !!draft[r.name] === !!saved?.[r.name]);
  const dirty = !sameMatrix(pmDraft, pmData) || !sameMatrix(repDraft, repData);

  const togglePm = (role: string) => setPmDraft((d) => ({ ...d, [role]: !d[role] }));
  const toggleRep = (role: string) => setRepDraft((d) => ({ ...d, [role]: !d[role] }));

  const save = async () => {
    setSaving(true);
    try {
      // One signature for both writes — UPDATE_CONFIG_PAGE (2026-09-24).
      await reauth.executeWithResult('UPDATE_CONFIG_PAGE', (pw) => Promise.all([
        pw ? apiClient.putWithReauth('/api/config/pm-schedule-filters', pmDraft, pw) : apiClient.put('/api/config/pm-schedule-filters', pmDraft),
        pw ? apiClient.putWithReauth('/api/config/replacement-schedule-filters', repDraft, pw) : apiClient.put('/api/config/replacement-schedule-filters', repDraft),
      ]));
      await Promise.all([mutatePm(pmDraft, false), mutateRep(repDraft, false)]);
      toast.success('Saved', 'AHU filter visibility updated for PM and Replacement schedules.');
    } catch (err: any) {
      if (!isReauthCancelled(err)) toast.error('Save failed', err?.message ?? 'Could not save.');
    } finally {
      setSaving(false);
    }
  };

  if (gate.failed) return <div className="p-6 max-w-[760px] mx-auto"><LoadError error={gate.failed} onRetry={gate.retry} what="the schedule filter settings" /></div>;

  return (
    <div className="p-6 max-w-[760px] mx-auto">
      <ReauthPrompt reauth={reauth} />
      <div className="flex items-start justify-between gap-4 mb-5">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900">Schedule AHU Filters</h1>
          <p className="text-sm text-slate-500 mt-1">
            For each role, choose whether it can expand an AHU to see the filters under it — set
            independently for the PM Schedule and Replacement Schedule pages. Disabled (default) hides them.
            SUPER_ADMIN always sees them.
          </p>
        </div>
        <button onClick={save} disabled={saving || !dirty || !gate.ready}
          className="shrink-0 inline-flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-semibold text-white bg-brand-600 hover:bg-brand-700 shadow-xs disabled:opacity-50">
          {saving ? 'Saving…' : 'Save Changes'}
        </button>
      </div>

      {roles.length === 0 ? (
        <div className="text-sm text-slate-400 py-12 text-center">No roles to configure.</div>
      ) : (
        <div className="border border-slate-200 rounded-xl bg-white overflow-hidden">
          <div className="flex items-center px-4 py-2.5 bg-slate-50 border-b border-slate-100 text-xs font-semibold text-slate-500">
            <div className="flex-1">Role</div>
            <div className="w-28 text-center">PM Schedule</div>
            <div className="w-28 text-center">Replacement</div>
          </div>
          <div className="divide-y divide-slate-100">
            {roles.map((r) => {
              const roleLabel = r.displayName || r.name;
              return (
                <div key={r.name} className="flex items-center px-4 py-3">
                  <div className="flex-1 text-[14px] font-medium text-slate-700">{roleLabel}</div>
                  <div className="w-28 flex justify-center"><Switch on={!!pmDraft[r.name]} onClick={() => togglePm(r.name)} label={`PM Schedule filters for ${roleLabel}`} /></div>
                  <div className="w-28 flex justify-center"><Switch on={!!repDraft[r.name]} onClick={() => toggleRep(r.name)} label={`Replacement Schedule filters for ${roleLabel}`} /></div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
