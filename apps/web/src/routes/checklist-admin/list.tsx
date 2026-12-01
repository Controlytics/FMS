import { useEffect, useState } from 'react';
import { ALL_ROWS } from '@/lib/page-size';
import useSWR, { mutate } from 'swr';
import { useNavigate } from 'react-router-dom';
import { apiClient } from '../../lib/api-client';
import { useToast } from '@/hooks/use-toast';
import { useCan } from '@/hooks/use-can';
import { usePageSize } from '@/hooks/use-pagination-config';
import { useReauth } from '@/hooks/use-reauth';
import { ReauthDialog } from '@/components/reauth-dialog';
import { Pagination } from '@/components/ui/pagination';
import { PageHeader } from '@/components/ui/page-header';
import { StatCard } from '@/components/ui/stat-card';
import { Input } from '@/components/ui/input';
import type { PaginatedResponse } from '../../types/filter';
import { RemarksField, isRemarkValid } from '@/components/ui/remarks-field';
import { ReasonConfirmDialog } from './reason-confirm-dialog';

const TYPE_COLORS: Record<string, { bg: string; text: string; icon: string }> = {
  YES_NO: { bg: 'bg-emerald-50', text: 'text-emerald-700', icon: '' },
  PASS_FAIL: { bg: 'bg-blue-50', text: 'text-blue-700', icon: '' },
  TEXT: { bg: 'bg-cyan-50', text: 'text-cyan-700', icon: '' },
  NUMERIC: { bg: 'bg-amber-50', text: 'text-amber-700', icon: '' },
};

export function ChecklistProfileListPage() {
  const navigate = useNavigate();
  const { toast } = useToast();
  // Phase 5C: button gating via useCan(<node>) — resolves from PERMISSION_TREE gate,
  // which matches the real backend enforcement (no drift).
  const can = useCan();
  const canCreate = can('checklists.create'); // gate: ['CHECKLIST_CREATE'] — SAME as old CHECKLIST_CREATE check
  const canDelete = can('checklists.delete'); // gate: ['CHECKLIST_DELETE'] — SAME as old CHECKLIST_DELETE check
  // THEATER-FIX: old gate was CHECKLIST_TOGGLE (standalone theater perm never wired to a
  // real backend route). Node 'checklists.toggle' gate is ['CHECKLIST_EDIT'] — the real
  // backend enforcement (2026-10-21, P4-03: FCP_UPDATE no longer counts; it is shared with
  // Cleaning Profiles). Users holding only CHECKLIST_TOGGLE lose the toggle button.
  const canToggle = can('checklists.toggle');
  const reauth = useReauth();
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [creating, setCreating] = useState(false);
  // Operator 2026-12-01: create, activate / deactivate and delete each carry a
  // reason (>= 5 characters after trimming), recorded on the audit row.
  const [createReason, setCreateReason] = useState('');
  const [pending, setPending] = useState<{ kind: 'toggle' | 'delete'; id: string; name: string; isActive: boolean } | null>(null);
  const [pendingBusy, setPendingBusy] = useState(false);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const swrKey = `/api/checklist-profiles?limit=${ALL_ROWS}`;
  const { data, error: loadError, isLoading, mutate: reload } = useSWR(swrKey);

  // Failures are reported in onError, never inside the callback (2026-10-21,
  // D-OPS-7): the callback used to toast and re-throw, so a REAUTH_REQUIRED from
  // a stale re-auth config showed an error modal beside the password prompt the
  // hook was opening. REAUTH_* never reach onError; a dismissed prompt reaches
  // onCancel, which stays silent.
  const createOk = !!newName.trim() && isRemarkValid(createReason, 'changeReason');
  const handleCreate = async () => {
    if (!createOk) return;
    setCreating(true);
    const body = { name: newName, description: newDesc || undefined, reason: createReason.trim() };
    await reauth.execute('CREATE_CHECKLIST_PROFILE', async (password?: string) => {
      const result = password
        ? await apiClient.postWithReauth('/api/checklist-profiles', body, password)
        : await apiClient.post('/api/checklist-profiles', body);
      mutate(swrKey);
      setShowCreate(false); setNewName(''); setNewDesc(''); setCreateReason('');
      navigate(`/checklists/${(result as any).id}`);
    }, {
      onError: (e: any) => toast.error(e?.message || 'Failed to create checklist'),
      onCancel: () => {},
    });
    setCreating(false);
  };

  // The switch and the bin open a confirm carrying the reason box; the write is
  // sent from there (it replaced a bare click and a window.confirm).
  const toggleActive = (id: string, name: string, isActive: boolean, e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    setPending({ kind: 'toggle', id, name, isActive });
  };

  const deleteProfile = (id: string, name: string, e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    setPending({ kind: 'delete', id, name, isActive: false });
  };

  // `reason` arrives trimmed from the dialog, BEFORE execute (the callback can
  // run again after a password prompt).
  const confirmPending = (reason: string) => {
    if (!pending) return;
    const { kind, id, isActive } = pending;
    setPendingBusy(true);
    const finish = () => { setPending(null); setPendingBusy(false); };
    if (kind === 'toggle') {
      const body = { isActive: !isActive, reason };
      reauth.execute('UPDATE_CHECKLIST_PROFILE', async (password?: string) => {
        if (password) await apiClient.putWithReauth(`/api/checklist-profiles/${id}`, body, password);
        else await apiClient.put(`/api/checklist-profiles/${id}`, body);
        mutate(swrKey);
      }, {
        onSuccess: finish,
        onError: (e: any) => { toast.error(e?.message || 'Failed to update checklist'); finish(); },
        // A dismissed password prompt is not a failure: the confirm stays, re-enabled.
        onCancel: () => setPendingBusy(false),
      });
    } else {
      reauth.execute('DELETE_CHECKLIST_PROFILE', async (password?: string) => {
        if (password) await apiClient.deleteWithReauth(`/api/checklist-profiles/${id}`, password, { reason });
        else await apiClient.delete(`/api/checklist-profiles/${id}`, { reason });
        mutate(swrKey);
      }, {
        onSuccess: finish,
        onError: (e: any) => { toast.error(e?.message || 'Failed to delete checklist'); finish(); },
        // A dismissed password prompt is not a failure: the confirm stays, re-enabled.
        onCancel: () => setPendingBusy(false),
      });
    }
  };

  const allProfiles = (data?.data ?? []) as any[];
  const filtered = allProfiles.filter((p: any) => {
    if (filter === 'active' && !p.isActive) return false;
    if (filter === 'inactive' && p.isActive) return false;
    if (search && !p.name.toLowerCase().includes(search.toLowerCase())) return false;
    return true;
  });

  const activeCount = allProfiles.filter((p: any) => p.isActive).length;
  const inactiveCount = allProfiles.filter((p: any) => !p.isActive).length;
  const totalQuestions = allProfiles.reduce((s: number, p: any) => s + (p.questionCount ?? 0), 0);

  // Pagination — slice the filtered grid; stats above stay on `allProfiles`.
  const [page, setPage] = useState(1);
  // The configured page size until the operator picks one (Config → Pagination).
  const [pageSize, setPageSize] = usePageSize();
  useEffect(() => { setPage(1); }, [search, filter]);
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pagedProfiles = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);

  return (
    <div className="p-6 space-y-6">
      {/* Header */}
      <PageHeader
        title="Checklist Profiles"
        subtitle="Create and manage checklist templates with configurable questions"
        icon={<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />}
        actions={canCreate && (
          <button onClick={() => { setCreateReason(''); setShowCreate(true); }}
            className="h-10 px-4 bg-brand-600 hover:bg-brand-700 text-white rounded-lg transition-colors text-sm font-semibold flex items-center gap-2 shadow-xs">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" /></svg>
            Create Checklist
          </button>
        )}
      />

      {/* Stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <StatCard label="Total Checklists" value={allProfiles.length}
          icon={<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />} />
        <StatCard label="Active" value={activeCount} iconBg="bg-emerald-50" iconColor="text-emerald-600"
          icon={<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />} />
        <StatCard label="Inactive" value={inactiveCount} iconBg="bg-slate-100" iconColor="text-slate-500"
          icon={<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636" />} />
        <StatCard label="Total Questions" value={totalQuestions}
          icon={<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8.228 9c.549-1.165 2.03-2 3.772-2 2.21 0 4 1.343 4 3 0 1.4-1.278 2.575-3.006 2.907-.542.104-.994.54-.994 1.093m0 3h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />} />
      </div>

      {/* Search & Filter Bar */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
          </svg>
          <Input className="pl-10" aria-label="Search checklists"
            style={{ '--tw-ring-color': 'var(--theme-focus-ring)' } as React.CSSProperties}
            onFocus={e => { e.currentTarget.style.borderColor = 'var(--theme-primary)'; e.currentTarget.style.boxShadow = '0 0 0 2px var(--theme-focus-ring)'; }}
            onBlur={e => { e.currentTarget.style.borderColor = ''; e.currentTarget.style.boxShadow = ''; }}
            placeholder="Search checklists..." value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <div className="flex gap-1 bg-slate-100 rounded-lg p-1">
          {[
            { key: 'all' as const, label: 'All', count: allProfiles.length },
            { key: 'active' as const, label: 'Active', count: activeCount },
            { key: 'inactive' as const, label: 'Inactive', count: inactiveCount },
          ].map(f => (
            <button key={f.key} onClick={() => setFilter(f.key)}
              className={`px-4 py-1.5 rounded-md text-sm font-medium transition-colors ${filter === f.key
                ? 'bg-white shadow-xs text-brand-700'
                : 'text-slate-500 hover:text-slate-700'}`}>
              {f.label} <span className="text-xs opacity-60">({f.count})</span>
            </button>
          ))}
        </div>
      </div>

      {/* Card Grid */}
      {isLoading ? (
        <div className="flex justify-center py-20">
          <div className="w-8 h-8 border-3 border-t-transparent rounded-full animate-spin" style={{ borderColor: 'var(--theme-primary)', borderTopColor: 'transparent' }} />
        </div>
      ) : !data && loadError ? (
        // A failed read is an error with Retry, never "No checklists yet"
        // (2026-10-21, D-OPS-6; the PM pages' M79 pattern).
        <div role="alert" className="bg-white border border-red-200 rounded-xl p-8 text-center space-y-2">
          <p className="text-[14px] font-semibold text-red-700">
            {(loadError as any)?.status === 403 ? 'You do not have permission to view checklists' : 'Could not load the checklists'}
          </p>
          <p className="text-[13px] text-slate-500">{(loadError as any)?.message || 'The server did not answer.'}</p>
          {(loadError as any)?.status !== 403 && (
            <button onClick={() => reload()} className="mt-1 px-4 py-2 rounded-lg text-[13px] font-semibold text-white bg-brand-600 hover:bg-brand-700">Retry</button>
          )}
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {pagedProfiles.map((p: any) => (
            <div key={p.id}
              className="bg-white border border-slate-200 rounded-xl overflow-hidden shadow-xs hover:border-brand-300 hover:shadow-md transition-all duration-200 cursor-pointer group"
              onClick={() => navigate(`/checklists/${p.id}`)}>
              {/* Color strip */}
              <div className={`h-1.5 ${p.isActive ? 'bg-gradient-to-r from-emerald-400 to-green-500' : 'bg-gradient-to-r from-slate-300 to-slate-400'}`} />
              <div className="p-5">
                <div className="flex items-start justify-between mb-3">
                  <div className="flex items-center gap-3">
                    <div className={`w-10 h-10 rounded-lg flex items-center justify-center text-lg ${p.isActive ? 'bg-brand-50' : 'bg-slate-100'}`}>
                      <svg className={`w-5 h-5 ${p.isActive ? 'text-brand-600' : 'text-slate-400'}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
                      </svg>
                    </div>
                    <div className="flex-1 min-w-0">
                      <h3 className="text-sm font-semibold text-slate-900 truncate">{p.name}</h3>
                      {p.description && <p className="text-xs text-slate-500 truncate mt-0.5">{p.description}</p>}
                    </div>
                  </div>
                  {canDelete && (
                    <button onClick={(e) => deleteProfile(p.id, p.name, e)} aria-label={`Delete ${p.name}`}
                      // 2026-10-21: was hover-only (opacity-0 group-hover) - invisible on a touch screen
                      // and to keyboard users. Always shown on coarse pointers; shown on focus.
                      className="w-7 h-7 rounded-lg text-slate-300 hover:text-red-500 hover:bg-red-50 flex items-center justify-center opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(pointer:coarse)]:opacity-100 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:h-11 transition-all">
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                    </button>
                  )}
                </div>

                {/* Question count badge */}
                <div className="flex items-center gap-2 mb-4">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-blue-50 text-blue-700 text-xs font-semibold rounded-lg">
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8.228 9c.549-1.165 2.03-2 3.772-2 2.21 0 4 1.343 4 3 0 1.4-1.278 2.575-3.006 2.907-.542.104-.994.54-.994 1.093m0 3h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                    {p.questionCount} question{p.questionCount !== 1 ? 's' : ''}
                  </span>
                </div>

                {/* Footer */}
                <div className="flex items-center justify-between pt-3 border-t border-slate-100">
                  <div className="flex items-center gap-2">
                    <span className={`inline-flex items-center gap-1 px-2 py-0.5 text-xs font-semibold rounded-full ${p.isActive ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>
                      <span className={`w-1.5 h-1.5 rounded-full ${p.isActive ? 'bg-emerald-500' : 'bg-slate-400'}`} />
                      {p.isActive ? 'Active' : 'Inactive'}
                    </span>
                  </div>
                  {canToggle && (
                    <button onClick={(e) => toggleActive(p.id, p.name, p.isActive, e)}
                      aria-label={`${p.isActive ? 'Deactivate' : 'Activate'} ${p.name}`}
                      title={p.isActive ? 'Deactivate' : 'Activate'}
                      className={`relative w-11 h-6 rounded-full transition-colors duration-200 ${p.isActive ? 'bg-emerald-500' : 'bg-slate-300'}`}>
                      <span className={`absolute top-0.5 left-0.5 w-5 h-5 bg-white rounded-full shadow-md transition-transform duration-200 ${p.isActive ? 'translate-x-5' : 'translate-x-0'}`} />
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
          {filtered.length === 0 && (
            <div className="col-span-full text-center py-20">
              <div className="w-16 h-16 mx-auto mb-4 rounded-2xl bg-slate-100 flex items-center justify-center">
                <svg className="w-8 h-8 text-slate-300" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" /></svg>
              </div>
              <p className="text-slate-500 font-medium">{search ? 'No checklists match your search' : 'No checklists yet'}</p>
              <p className="text-sm text-slate-400 mt-1">Create your first checklist to get started</p>
            </div>
          )}
        </div>
      )}

      {!isLoading && filtered.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl shadow-xs">
          <Pagination
            page={safePage}
            pageSize={pageSize}
            totalItems={filtered.length}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
          />
        </div>
      )}

      {/* Create Modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50" onClick={() => setShowCreate(false)}>
          <div className="bg-white rounded-2xl w-full max-w-md shadow-2xl overflow-hidden" onClick={e => e.stopPropagation()}>
            <div className="h-1.5" style={{ background: 'linear-gradient(to right, var(--theme-gradient-from), var(--theme-gradient-to))' }} />
            <div className="p-6">
              <div className="flex items-center gap-3 mb-5">
                <div className="w-10 h-10 rounded-xl flex items-center justify-center text-white shadow-lg" style={{ background: 'linear-gradient(to bottom right, var(--theme-gradient-from), var(--theme-gradient-to))' }}>
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" /></svg>
                </div>
                <div>
                  <h2 className="text-lg font-bold text-slate-800">Create Checklist</h2>
                  <p className="text-xs text-slate-400">Add a new checklist profile template</p>
                </div>
              </div>
              <div className="space-y-4">
                <div>
                  <label htmlFor="checklist-create-name" className="text-xs font-semibold text-slate-500 mb-1.5 block">Name</label>
                  <Input id="checklist-create-name"
                    style={{ '--tw-ring-color': 'var(--theme-focus-ring)' } as React.CSSProperties}
                    onFocus={e => { e.currentTarget.style.borderColor = 'var(--theme-primary)'; e.currentTarget.style.boxShadow = '0 0 0 2px var(--theme-focus-ring)'; }}
                    onBlur={e => { e.currentTarget.style.borderColor = ''; e.currentTarget.style.boxShadow = ''; }}
                    value={newName} onChange={e => setNewName(e.target.value)} placeholder="e.g. HEPA Pre-Wash Checklist" autoFocus
                    onKeyDown={e => { if (e.key === 'Enter' && createOk) handleCreate(); }} />
                </div>
                <div>
                  <label htmlFor="checklist-create-description" className="text-xs font-semibold text-slate-500 mb-1.5 block">Description (optional)</label>
                  <textarea id="checklist-create-description" className="w-full bg-white border border-slate-300 rounded-lg px-3 py-2 text-slate-900 text-sm placeholder:text-slate-400 hover:border-slate-400 outline-none" rows={3}
                    onFocus={e => { e.currentTarget.style.borderColor = 'var(--theme-primary)'; e.currentTarget.style.boxShadow = '0 0 0 2px var(--theme-focus-ring)'; }}
                    onBlur={e => { e.currentTarget.style.borderColor = ''; e.currentTarget.style.boxShadow = ''; }}
                    value={newDesc} onChange={e => setNewDesc(e.target.value)} placeholder="Brief description of this checklist..." />
                </div>
                <RemarksField value={createReason} onChange={setCreateReason} label="Reason" kind="changeReason"
                  placeholder="Why is this checklist being created?" testId="checklist-create-reason" className="mt-0" />
              </div>
              <div className="flex gap-3 mt-6">
                <button onClick={() => setShowCreate(false)} className="flex-1 h-10 bg-white border border-slate-300 text-slate-700 rounded-lg text-sm font-medium hover:bg-slate-50 transition-colors">Cancel</button>
                <button onClick={handleCreate} disabled={creating || !createOk}
                  className="flex-1 h-10 bg-brand-600 hover:bg-brand-700 text-white rounded-lg text-sm font-semibold disabled:opacity-50 transition-colors shadow-xs">
                  {creating ? 'Creating...' : 'Create Checklist'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      <ReasonConfirmDialog
        open={!!pending}
        title={pending?.kind === 'delete' ? 'Delete checklist' : pending?.isActive ? 'Deactivate checklist' : 'Activate checklist'}
        message={pending?.kind === 'delete'
          ? `Delete "${pending?.name}"? This cannot be undone.`
          : `"${pending?.name}" will be ${pending?.isActive ? 'deactivated' : 'activated'}.`}
        confirmLabel={pending?.kind === 'delete' ? 'Delete' : pending?.isActive ? 'Deactivate' : 'Activate'}
        placeholder={pending?.kind === 'delete' ? 'Why is this checklist being deleted?' : 'Why is this checklist changing?'}
        danger={pending?.kind === 'delete'}
        busy={pendingBusy}
        onCancel={() => { setPending(null); setPendingBusy(false); }}
        onConfirm={confirmPending}
      />
      <ReauthDialog open={reauth.isOpen} password={reauth.password} error={reauth.error} isVerifying={reauth.isVerifying}
        onPasswordChange={reauth.setPassword} onConfirm={reauth.confirm} onCancel={reauth.cancel} />
    </div>
  );
}
