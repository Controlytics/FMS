import { Fragment, useEffect, useMemo, useState } from 'react';
import useSWR from 'swr';
import { apiClient, api } from '@/lib/api-client';
import { useToast } from '@/hooks/use-toast';
import { useReauth } from '@/hooks/use-reauth';
import { ReauthDialog } from '@/components/reauth-dialog';
import { PageHeader } from '@/components/ui/page-header';
import { LoadError, formLoadGate } from '@/components/ui/load-error';

type Matrix = Record<string, string[]>;

interface Role {
  name: string;
  displayName: string;
}

interface Module {
  moduleKey: string;
  moduleName: string;
  description: string;
  category: string;
}

// Modules edited only on the consolidated Role Assignments page — they have no
// standalone config page and are all SUPER_ADMIN-only, so a per-role access grant
// here would do nothing. Hidden from the matrix. Keep in sync with
// roleAssignmentKeys in routes/config/index.tsx.
const HIDDEN_MODULE_KEYS = new Set([
  'pm-schedule-approval', 'replacement-schedule-approval', 'qnn-notifications',
  'block-change-approval', 'stage-interlock', 'pm-schedule-settings',
  // 2026-09-03: `datetime` became SUPER_ADMIN-only (requireSuperAdmin() on both
  // /api/config/datetime endpoints + a roles={['SUPER_ADMIN']} route guard), so
  // granting it to a role can no longer do anything. Same call as the 2026-08-27
  // `filter-data-management` removal below: offering a grant that cannot work is
  // worse than not offering it.
  // NOTE the live matrix still holds `datetime -> ['ADMIN']`. Hiding the row does
  // NOT drop it — `save()` sends the whole `draft`, seeded from `matrixData` — so
  // the record of the old grant survives for anyone reading the config.
  'datetime',
  // 2026-10-22 (D03-15): every page behind /config/dynamic/:moduleKey is
  // SUPER_ADMIN-only - the API has always refused these (def requiredRole
  // SUPER_ADMIN) and now the route does too - so a grant here can do nothing.
  'ahu-completion-process', 'backup-format', 'export-limit',
  // 2026-12-16 (WAPT-02, DECISIONS #84): the AHU Filter Set page is opened by its own permissions (Roles & Access),
  // and its card here is SUPER_ADMIN-only (def requiredRole), so a grant on this page would do nothing.
  'ahu-filter-set-config',
  // 2026-12-16 (WAPT-06, DECISIONS #85): Notification Rules (with user groups) and Notification Logs are
  // SUPER_ADMIN-only pages and, since then, SUPER_ADMIN-only on the API too; E-mail and SMS settings have been both
  // since 2026-12-10 (FE-02). The shipped matrix lists ADMIN on all four, a grant that never opened anything.
  'notification-rules', 'notification-logs', 'notification-email', 'notification-sms',
]);

// Modules that have a hardcoded page (no config def → not in the manifest) but
// should still be grantable per-role here. Injected as synthetic matrix rows.
//
// 2026-08-27: `filter-data-management` was removed. It was offered here as a
// grantable module, but every endpoint behind that page is
// requireRole('SUPER_ADMIN') — so granting it produced a card that opened a page
// where every list 403'd and every button failed. Listing a grant that cannot
// work is worse than not offering it. The page, its route and the audit rows it
// writes are all SUPER_ADMIN-only; see `lib/audit-visibility.ts`.
const EXTRA_MODULES: Module[] = [];

export function AccessMatrixPage() {
  const { toast } = useToast();
  const reauth = useReauth();
  const { data: matrixData, error: matrixError, mutate } = useSWR<Matrix>('/api/config/access-matrix');
  const { data: rolesData, error: rolesError, mutate: mutateRoles } = useSWR<Role[]>('/api/roles/active', { revalidateOnMount: true, dedupingInterval: 0 });
  const { data: manifest, error: manifestError, mutate: mutateManifest } = useSWR<any[]>('/api/config/registry/manifest');
  // A failed read shows the error, never the built-in defaults, and Save waits
  // for the saved settings: on a failed load the form held the defaults with Save
  // enabled, and one click wrote them over the real settings (2026-12-02).
  const gate = formLoadGate([{ data: matrixData, error: matrixError, mutate }, { data: rolesData, error: rolesError, mutate: mutateRoles }, { data: manifest, error: manifestError, mutate: mutateManifest }]);

  const [draft, setDraft] = useState<Matrix>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (matrixData) setDraft(matrixData);
  }, [matrixData]);

  // Filter out SUPER_ADMIN — it implicitly has access to everything
  const roles = useMemo(
    () => (rolesData ?? []).filter(r => r.name !== 'SUPER_ADMIN'),
    [rolesData],
  );

  // Group modules by category, exclude the access-matrix module itself and the
  // consolidated modules that no longer have a standalone page (see HIDDEN_MODULE_KEYS).
  const modulesByCategory = useMemo(() => {
    const groups = new Map<string, Module[]>();
    const all = [...((manifest ?? []) as Module[]), ...EXTRA_MODULES];
    for (const m of all) {
      if (m.moduleKey === 'access-matrix' || HIDDEN_MODULE_KEYS.has(m.moduleKey)) continue;
      const cat = m.category || 'other';
      if (!groups.has(cat)) groups.set(cat, []);
      groups.get(cat)!.push(m);
    }
    for (const arr of groups.values()) arr.sort((a, b) => a.moduleName.localeCompare(b.moduleName));
    return groups;
  }, [manifest]);

  const isAssigned = (moduleKey: string, role: string) =>
    (draft[moduleKey] ?? []).includes(role);

  const toggle = (moduleKey: string, role: string) => {
    setDraft(prev => {
      const current = prev[moduleKey] ?? [];
      const next = current.includes(role)
        ? current.filter(r => r !== role)
        : [...current, role];
      return { ...prev, [moduleKey]: next };
    });
  };

  const toggleRowAll = (moduleKey: string) => {
    setDraft(prev => {
      const allRoles = roles.map(r => r.name);
      const current = prev[moduleKey] ?? [];
      const allChecked = current.length >= allRoles.length
        && allRoles.every(r => current.includes(r));
      return { ...prev, [moduleKey]: allChecked ? [] : allRoles };
    });
  };

  const toggleColumnAll = (role: string) => {
    setDraft(prev => {
      const next: Matrix = { ...prev };
      const allModuleKeys = [...modulesByCategory.values()].flat().map(m => m.moduleKey);
      const allChecked = allModuleKeys.every(k => (next[k] ?? []).includes(role));
      for (const k of allModuleKeys) {
        const cur = next[k] ?? [];
        next[k] = allChecked ? cur.filter(r => r !== role) : [...new Set([...cur, role])];
      }
      return next;
    });
  };

  // Audit 2026-05-04 fix #5 (web-routes review H1): the access matrix is the
  // role↔config-module source of truth. Saving it without reauth meant any
  // user with CONFIG_UPDATE could rebind every config tab to every role.
  // Wrap in UPDATE_ROLE_CONFIG (existing — same audit category as the
  // role-edit page so config-access edits and role-edits share an audit
  // bucket the operator already monitors).
  const save = () => {
    setSaving(true);
    reauth.execute(
      'UPDATE_ROLE_CONFIG',
      async (password?: string) => {
        if (password) await api.putWithReauth('/api/config/access-matrix', draft, password);
        else await apiClient.put('/api/config/access-matrix', draft);
      },
      {
        onSuccess: async () => {
          await mutate(draft, false);
          toast.success('Saved', 'Configuration access matrix updated.');
          setSaving(false);
        },
        onError: (err: any) => {
          toast.error('Save failed', err?.message ?? 'Could not save access matrix');
          setSaving(false);
        },
        // Dismissing the password prompt is a choice, not a failure: no dialog.
        onCancel: () => setSaving(false),
      },
    );
  };

  const reset = () => {
    setDraft(matrixData ?? {});
  };

  const dirty = JSON.stringify(draft) !== JSON.stringify(matrixData ?? {});

  if (gate.failed) return <div className="space-y-6 animate-fade-in"><LoadError error={gate.failed} onRetry={gate.retry} what="the configuration access settings" /></div>;

  return (
    <div className="space-y-6 animate-fade-in">
      <PageHeader
        title="Configuration Access"
        subtitle="Assign configuration modules to roles. SUPER_ADMIN always has access to all modules."
        icon={<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />}
        actions={<>
          <button
            type="button"
            onClick={reset}
            disabled={!dirty || saving || !gate.ready}
            className="px-4 py-2 rounded-lg text-sm font-medium text-slate-600 border border-slate-200 hover:bg-slate-50 disabled:opacity-50 transition-colors"
          >
            Reset
          </button>
          <button
            type="button"
            onClick={save}
            disabled={!dirty || saving || !gate.ready}
            className="px-5 py-2 rounded-lg text-sm font-semibold text-white bg-brand-600 hover:bg-brand-700 disabled:opacity-50 transition-colors"
          >
            {saving ? 'Saving...' : 'Save Changes'}
          </button>
        </>}
      />

      {roles.length === 0 ? (
        <div className="bg-white rounded-xl border border-slate-200 p-8 text-center text-slate-500">
          No assignable roles found. SUPER_ADMIN always has access.
        </div>
      ) : (
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-slate-50 z-10">
                <tr>
                  <th className="h-10 px-4 text-left text-xs font-semibold text-slate-600 whitespace-nowrap">Module</th>
                  {roles.map(r => (
                    <th key={r.name} className="h-10 px-3 py-2 text-center text-xs font-semibold text-slate-600 whitespace-nowrap">
                      <div className="flex flex-col items-center gap-1">
                        <span>{r.displayName}</span>
                        <button
                          type="button"
                          onClick={() => toggleColumnAll(r.name)}
                          className="text-[11px] font-semibold text-brand-700 hover:text-brand-800"
                        >
                          toggle all
                        </button>
                      </div>
                    </th>
                  ))}
                  <th className="h-10 px-3 text-center text-xs font-semibold text-slate-600 whitespace-nowrap">Row</th>
                </tr>
              </thead>
              <tbody>
                {[...modulesByCategory.entries()].map(([category, modules]) => (
                  <Fragment key={category}>
                    <tr className="bg-slate-50/50">
                      <td colSpan={roles.length + 2} className="px-4 py-2 text-xs font-semibold text-slate-600">
                        {category}
                      </td>
                    </tr>
                    {modules.map(m => (
                      <tr key={m.moduleKey} className="hover:bg-slate-50">
                        <td className="px-4 py-2.5 text-slate-700">
                          <div className="font-semibold text-[13px] text-slate-800">{m.moduleName}</div>
                          <div className="text-[12px] text-slate-400 mt-0.5">{m.description}</div>
                        </td>
                        {roles.map(r => (
                          <td key={r.name} className="px-3 py-2.5 text-center">
                            <input
                              type="checkbox"
                              checked={isAssigned(m.moduleKey, r.name)}
                              onChange={() => toggle(m.moduleKey, r.name)}
                              className="w-4 h-4 rounded border-slate-300 text-brand-700 focus:ring-brand-600/15"
                            />
                          </td>
                        ))}
                        <td className="px-3 py-2.5 text-center whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => toggleRowAll(m.moduleKey)}
                            className="text-[11px] font-semibold text-brand-700 hover:text-brand-800"
                          >
                            all
                          </button>
                        </td>
                      </tr>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <ReauthDialog
        open={reauth.isOpen}
        password={reauth.password}
        error={reauth.error}
        isVerifying={reauth.isVerifying}
        onPasswordChange={reauth.setPassword}
        onConfirm={reauth.confirm}
        onCancel={() => { reauth.cancel(); setSaving(false); }}
        actionLabel={reauth.pendingActionLabel ?? 'Save Configuration Access'}
      />
    </div>
  );
}
