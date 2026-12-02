import { useEffect, useState } from 'react';
import { useReauth, isReauthCancelled } from '@/hooks/use-reauth';
import { ReauthPrompt } from '@/components/reauth-prompt';
import useSWR from 'swr';
import { apiClient } from '@/lib/api-client';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/hooks/use-auth';
import { useBranding } from '@/hooks/use-branding';
import { Input } from '@/components/ui/input';
import { LoadError, formLoadGate } from '@/components/ui/load-error';

type Draft = { companyName?: string; appName?: string };

/**
 * Identity tab of the combined Report Configuration page — company & application
 * name shown in every report header + footer (blank → Branding). Rendered as a
 * panel (no page chrome); the parent provides the title + tab bar.
 */
export function ReportPageTitlesPage() {
  const { toast } = useToast();
  const reauth = useReauth();
  const { user } = useAuth();
  const { branding } = useBranding();
  const perms = (user?.permissions as string[] | undefined) ?? [];
  const canWrite = user?.role === 'SUPER_ADMIN' || perms.includes('CONFIG_UPDATE');

  const { data, error, mutate } = useSWR<Draft>('/api/config/report-page-titles', { revalidateOnMount: true });
  // A failed read shows the error, never the built-in defaults, and Save waits
  // for the saved settings: on a failed load the form held the defaults with Save
  // enabled, and one click wrote them over the real settings (2026-12-02).
  const gate = formLoadGate([{ data, error, mutate }]);
  const [draft, setDraft] = useState<Draft>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => { if (data) setDraft(data); }, [data]);

  const dirty = JSON.stringify(draft) !== JSON.stringify(data ?? {});
  const set = (key: keyof Draft, value: string) => setDraft((d) => ({ ...d, [key]: value }));

  const save = async () => {
    setSaving(true);
    try {
      // UPDATE_CONFIG_PAGE gates every configuration save (2026-09-24).
      await reauth.executeWithResult('UPDATE_CONFIG_PAGE', (pw) => pw
        ? apiClient.putWithReauth('/api/config/report-page-titles', draft, pw)
        : apiClient.put('/api/config/report-page-titles', draft));
      await mutate(draft, false);
      toast.success('Saved', 'Report identity updated.');
    } catch (e: any) {
      if (!isReauthCancelled(e)) toast.error('Save failed', e?.message ?? 'Could not save report identity.');
    } finally { setSaving(false); }
  };

  const FIELDS = [
    { key: 'companyName' as const, label: 'Company name', brandingVal: branding.companyName },
    { key: 'appName' as const, label: 'Application name', brandingVal: branding.appName },
  ];

  if (gate.failed) return <LoadError error={gate.failed} onRetry={gate.retry} what="the report identity" />;

  return (
    <div className="space-y-5">
      <ReauthPrompt reauth={reauth} />
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <p className="text-sm text-slate-500 max-w-2xl">Company &amp; application name shown in the header and footer of every report. Leave blank to use the values from <span className="font-medium text-slate-600">Branding</span>; the logo always comes from Branding.</p>
        <button onClick={save} disabled={!canWrite || !dirty || saving || !gate.ready}
          title={!canWrite ? 'CONFIG_UPDATE permission required' : undefined}
          className="shrink-0 px-4 py-2.5 rounded-xl text-sm font-semibold text-white bg-brand-600 hover:bg-brand-700 shadow-sm disabled:opacity-40 disabled:cursor-not-allowed">
          {saving ? 'Saving…' : 'Save Changes'}
        </button>
      </div>

      <div className="bg-white border border-slate-200 rounded-2xl shadow-sm divide-y divide-slate-100">
        {FIELDS.map((f) => {
          const value = draft[f.key] ?? '';
          return (
            <div key={f.key} className="p-5 grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
              <div className="min-w-0">
                <label className="block text-[13px] font-semibold text-slate-700">{f.label}</label>
                <p className="text-xs text-slate-500 mt-0.5">Shown in the report header &amp; footer.</p>
              </div>
              <div>
                <Input type="text" value={value} disabled={!canWrite}
                  placeholder={f.brandingVal || '(from Branding)'}
                  onChange={(e) => set(f.key, e.target.value)} />
                <p className="text-[11px] text-slate-400 mt-1">
                  {value.trim()
                    ? <>Reports show: <span className="text-slate-600 font-medium">{value}</span></>
                    : <>Blank — using Branding: <span className="text-slate-600 font-medium">{f.brandingVal || '—'}</span></>}
                </p>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
