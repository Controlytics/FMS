import { useState, useEffect } from 'react';
import { useReauth, isReauthCancelled } from '@/hooks/use-reauth';
import { ReauthPrompt } from '@/components/reauth-prompt';
import useSWR from 'swr';
import { apiClient } from '@/lib/api-client';
import { useAuth } from '@/hooks/use-auth';
import { useToast } from '@/hooks/use-toast';
import { REPORT_DEFS, type ReportLabelsConfig } from '@/lib/report-labels';
import { Input } from '@/components/ui/input';
import { LoadError, formLoadGate } from '@/components/ui/load-error';

export function ReportLabelsPage() {
  const { user } = useAuth();
  const perms = (user?.permissions as string[] | undefined) ?? [];
  const isSuperAdmin = user?.role === 'SUPER_ADMIN';
  const canWrite = isSuperAdmin || perms.includes('CONFIG_UPDATE');
  const { toast } = useToast();
  const reauth = useReauth();
  const { data, error, mutate } = useSWR<ReportLabelsConfig>('/api/config/report-labels/current', { revalidateOnMount: true });
  // A failed read shows the error, never the built-in defaults, and Save waits
  // for the saved settings: on a failed load the form held the defaults with Save
  // enabled, and one click wrote them over the real settings (2026-12-02).
  const gate = formLoadGate([{ data, error, mutate }]);
  const [config, setConfig] = useState<ReportLabelsConfig>({});
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (data && typeof data === 'object') setConfig(data);
  }, [data]);

  const setTitle = (reportKey: string, value: string) => {
    setConfig(prev => ({ ...prev, [reportKey]: { ...prev[reportKey], title: value } }));
    setDirty(true);
  };
  const setSubtitle = (reportKey: string, value: string) => {
    setConfig(prev => ({ ...prev, [reportKey]: { ...prev[reportKey], subtitle: value } }));
    setDirty(true);
  };
  const setColumn = (reportKey: string, colKey: string, value: string) => {
    setConfig(prev => ({
      ...prev,
      [reportKey]: { ...prev[reportKey], columns: { ...prev[reportKey]?.columns, [colKey]: value } },
    }));
    setDirty(true);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      // UPDATE_CONFIG_PAGE gates every configuration save (2026-09-24).
      await reauth.executeWithResult('UPDATE_CONFIG_PAGE', (pw) => pw
        ? apiClient.putWithReauth('/api/config/report-labels', config, pw)
        : apiClient.put('/api/config/report-labels', config));
      mutate();
      setDirty(false);
      toast.success('Saved', 'Report labels updated');
    } catch (e: any) {
      if (!isReauthCancelled(e)) toast.error('Error', e.message || 'Failed to save');
    }
    setSaving(false);
  };

  const handleReset = () => {
    setConfig({});
    setDirty(true);
  };

  if (gate.failed) return <LoadError error={gate.failed} onRetry={gate.retry} what="the report labels" />;

  return (
    <div className="space-y-5">
      <ReauthPrompt reauth={reauth} />
      {/* Panel toolbar */}
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <p className="text-sm text-slate-500 max-w-2xl">Customize report titles, subtitles, and table column headers — applied to both the on-screen view and the PDF. Leave a field blank to keep the built-in label. (Logo &amp; company name are set on the Identity tab / Branding.)</p>
        <div className="flex items-center gap-2 shrink-0">
          <button onClick={handleReset} disabled={!canWrite || !gate.ready}
            className="px-4 py-2 rounded-lg text-sm font-semibold text-slate-600 border border-slate-200 hover:bg-slate-50 transition-colors disabled:opacity-50">
            Reset all
          </button>
          <button onClick={handleSave} disabled={saving || !dirty || !canWrite || !gate.ready}
            title={!canWrite ? 'CONFIG_UPDATE permission required' : undefined}
            className="px-4 py-2.5 rounded-xl text-sm font-semibold text-white bg-brand-600 hover:bg-brand-700 shadow-sm disabled:opacity-40 disabled:cursor-not-allowed">
            {saving ? 'Saving…' : 'Save Changes'}
          </button>
        </div>
      </div>

      {REPORT_DEFS.map((def) => {
        const ov = config[def.key] ?? {};
        return (
          <div key={def.key} className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-4">
            <h2 className="text-lg font-bold text-slate-800">{def.name}</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-500 mb-1">Report Title / Heading</label>
                <Input type="text" value={ov.title ?? ''} placeholder={def.defaultTitle}
                  onChange={(e) => setTitle(def.key, e.target.value)} />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-500 mb-1">Subtitle <span className="font-normal text-slate-400">(blank = auto period/totals)</span></label>
                <Input type="text" value={ov.subtitle ?? ''} placeholder="Auto-generated"
                  onChange={(e) => setSubtitle(def.key, e.target.value)} />
              </div>
            </div>
            <div>
              <p className="text-xs font-semibold text-slate-500 mb-2">Table Column Headers</p>
              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
                {def.columns.map((col) => (
                  <div key={col.key}>
                    <label className="block text-[11px] text-slate-400 mb-1">{col.default}</label>
                    <Input type="text" value={ov.columns?.[col.key] ?? ''} placeholder={col.default}
                      onChange={(e) => setColumn(def.key, col.key, e.target.value)} />
                  </div>
                ))}
              </div>
            </div>
          </div>
        );
      })}

      <div className="flex justify-end">
        <button onClick={handleSave} disabled={saving || !dirty || !canWrite || !gate.ready}
          className="px-5 py-2.5 rounded-xl text-sm font-semibold text-white bg-brand-600 hover:bg-brand-700 shadow-sm disabled:opacity-40 disabled:cursor-not-allowed">
          {saving ? 'Saving…' : 'Save Changes'}
        </button>
      </div>
    </div>
  );
}
