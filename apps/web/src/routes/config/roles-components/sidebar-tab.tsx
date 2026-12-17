import { useState, useEffect, useCallback, forwardRef, useImperativeHandle, type ReactNode } from 'react';
import useSWR, { useSWRConfig } from 'swr';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { api } from '@/lib/api-client';
import { useReauth, isReauthCancelled } from '@/hooks/use-reauth';
import { ReauthPrompt } from '@/components/reauth-prompt';
import { useToast } from '@/hooks/use-toast';
import { useAccountReach } from '@/hooks/use-account-reach';
import { useCan } from '@/hooks/use-can';
import { useAuth } from '@/hooks/use-auth';
import { SIDEBAR_ITEMS } from '@digilog/shared';
import type { RoleData } from '@digilog/shared';
import { RemarksField, isRemarkValid } from '@/components/ui/remarks-field';

/** The role/user-config change reason cap (API `lib/change-reason.ts` MAX_CHANGE_REASON). */
const CONFIG_REASON_MAX = 500;

interface User {
  id: string;
  username: string;
  fullName: string;
  role: string;
  status: string;
}

export interface SidebarTabHandle {
  save: () => Promise<void>;
}

interface SidebarTabProps {
  activeRoles: RoleData[];
  /** reasonOk: the change reason meets the rule, so Save may be enabled. */
  onStateChange: (state: { dirty: boolean; saving: boolean; canSave: boolean; reasonOk: boolean }) => void;
}

type SidebarConfig = { sidebarItems?: string[] | null } & Record<string, unknown>;
const ALL_ITEM_IDS = SIDEBAR_ITEMS.map(i => i.id);
const NO_ITEMS: string[] = [];

export const SidebarTab = forwardRef<SidebarTabHandle, SidebarTabProps>(
  function SidebarTab({ activeRoles, onStateChange }, ref) {
    const { toast } = useToast();
    const reauth = useReauth();

    const [sidebarSubTab, setSidebarSubTab] = useState<'role' | 'user'>('role');
    const [sidebarSelectedRole, setSidebarSelectedRole] = useState<string>('');
    const [selectedUser, setSelectedUser] = useState<User | null>(null);
    // The unsaved menu edit, tagged with the config key (role or user) it belongs
    // to. The menu shown is DERIVED: this draft for the open key, else that key's
    // stored items. It used to be copied into state from SWR `onSuccess`, which
    // never runs for a failed load (the tab spun forever with the role picker
    // disabled) and runs on every background revalidation (silently dropping
    // unsaved edits) - 2026-10-21.
    const [draft, setDraft] = useState<{ key: string; items: string[] } | null>(null);
    const [searchQuery, setSearchQuery] = useState('');
    const [sidebarSaving, setSidebarSaving] = useState(false);
    // P4-10 (2026-10-21): a role's sidebar save can GRANT permissions (each enabled
    // item adds its page's primary permission), so the API requires a reason.
    // Operator 2026-12-01: EVERY save needs one - a per-user override and its
    // reset too (PUT /api/config/users/:userId). One box per open role / user;
    // Save and Reset stay disabled until it meets the rule (no toast-only check).
    const [changeReason, setChangeReason] = useState('');
    const reasonValid = isRemarkValid(changeReason, 'changeReason', CONFIG_REASON_MAX);

    const allRoles = activeRoles || [];

    useEffect(() => {
      if (allRoles.length > 0 && !sidebarSelectedRole) {
        const admin = allRoles.find(r => r.name === 'ADMIN');
        setSidebarSelectedRole(admin?.name || allRoles[0].name);
      }
    }, [allRoles, sidebarSelectedRole]);

    // The user list is GET /api/users (USER_READ, "View Users"). "Manage Roles" grants only ROLE_MANAGE, so a role
    // given it without View Users got a 403 here on every visit and an empty picker reading "No users found"
    // (found 2026-12-16 in the WAPT-20 page check). Not read then; the picker says why - once the signed-in user is
    // known (until then it reads "Loading users...", never the note).
    const { user: signedIn } = useAuth();
    const canListUsers = useCan()('users.view');
    const { data: usersData, isLoading: fetchingUsers } = useSWR(canListUsers ? '/api/users' : null);
    const loadingUsers = !signedIn || fetchingUsers;

    const { mutate } = useSWRConfig();
    const roleKey = sidebarSubTab === 'role' && sidebarSelectedRole ? `/api/config/roles/${sidebarSelectedRole}` : null;
    // WAPT-07 (2026-12-16): an account ranked at or above the signed-in user (another Admin's, for an Admin) is
    // configured by a higher role; the server refuses its overrides (403), so they are not read or offered here.
    const reaches = useAccountReach();
    const userInReach = !selectedUser || reaches(selectedUser.role);
    const userKey = sidebarSubTab === 'user' && selectedUser && userInReach ? `/api/config/users/${selectedUser.id}` : null;
    const { data: sidebarRoleConfig, error: roleConfigError, isValidating: validatingSidebarRoleConfig, mutate: reloadRoleConfig } = useSWR<SidebarConfig>(
      roleKey, { revalidateOnMount: true, dedupingInterval: 0 },
    );
    const { data: userConfig, error: userConfigError, isValidating: validatingUserConfig, mutate: reloadUserConfig } = useSWR<SidebarConfig>(
      userKey, { revalidateOnMount: true, dedupingInterval: 0 },
    );

    // The open config (role or user) and what it stores. A role with no saved
    // menu gets every item; a user with none falls back to the role (empty list).
    const activeKey = sidebarSubTab === 'role' ? roleKey : userKey;
    const activeConfig = sidebarSubTab === 'role' ? sidebarRoleConfig : userConfig;
    const activeError = sidebarSubTab === 'role' ? roleConfigError : userConfigError;
    const activeValidating = sidebarSubTab === 'role' ? validatingSidebarRoleConfig : validatingUserConfig;
    const storedItems = !activeConfig ? NO_ITEMS
      : sidebarSubTab === 'role' ? (activeConfig.sidebarItems || ALL_ITEM_IDS) : (activeConfig.sidebarItems || NO_ITEMS);
    const sidebarDirty = !!activeKey && draft?.key === activeKey;
    const enabledItems = draft && sidebarDirty ? draft.items : storedItems;
    // Nothing arrived for this key: show the error, offer nothing to edit or save.
    const loadFailed = !!activeKey && !activeConfig && !!activeError;
    // Spin while the key has no data yet, or while it re-validates with no
    // unsaved edit on screen (an edit is never replaced by a refetch).
    const sidebarIsLoading = !!activeKey && !loadFailed && (!activeConfig || (activeValidating && !sidebarDirty));
    const canEdit = !!activeKey && !!activeConfig;

    const handleSidebarRoleChange = useCallback((role: string) => {
      if (role !== sidebarSelectedRole) { setDraft(null); setChangeReason(''); setSidebarSelectedRole(role); }
    }, [sidebarSelectedRole]);

    const handleUserChange = useCallback((u: User) => {
      if (u.id !== selectedUser?.id) { setDraft(null); setChangeReason(''); setSelectedUser(u); }
    }, [selectedUser]);

    const handleSidebarSubTabChange = useCallback((tab: 'role' | 'user') => {
      if (tab !== sidebarSubTab) { setDraft(null); setChangeReason(''); setSidebarSubTab(tab); if (tab === 'role') setSelectedUser(null); }
    }, [sidebarSubTab]);

    // Every edit starts from the open key's current draft, else its stored items.
    const edit = (change: (prev: string[]) => string[]) => {
      if (!canEdit || !activeKey) return;
      const key = activeKey;
      const base = storedItems;
      setDraft(d => ({ key, items: change(d?.key === key ? d.items : base) }));
    };
    const toggleSidebarItem = (itemId: string) => {
      edit(prev => prev.includes(itemId) ? prev.filter(id => id !== itemId) : [...prev, itemId]);
    };
    const enableAllSidebar = () => { edit(() => ALL_ITEM_IDS); };
    const disableAllSidebar = () => { edit(() => []); };

    // Store what was saved (the server's row when it returns one) BEFORE
    // dropping the draft, so the menu never flashes back to the old items.
    const storeSaved = async (key: string, items: string[], res: { data?: SidebarConfig } | undefined) => {
      const saved = res?.data;
      await mutate(key, (cur: SidebarConfig | undefined) => ({
        ...(cur ?? {}), ...(saved ?? {}), sidebarItems: saved?.sidebarItems ?? items,
      }), { revalidate: false });
      setDraft(d => (d?.key === key ? null : d));
    };

    const handleSaveSidebarRole = useCallback(async () => {
      if (!draft || !roleKey || draft.key !== roleKey) return;
      // Save is disabled without a valid reason; this only refuses a programmatic save.
      if (!isRemarkValid(changeReason, 'changeReason', CONFIG_REASON_MAX)) return;
      const key = roleKey;
      const body = { sidebarItems: draft.items, reason: changeReason.trim() };
      setSidebarSaving(true);
      try {
        // UPDATE_ROLE_CONFIG / UPDATE_USER_CONFIG were enforced by the API but
        // never prompted for here (2026-09-24).
        const res = await reauth.executeWithResult<{ data?: SidebarConfig } | undefined>('UPDATE_ROLE_CONFIG', (pw) => pw
          ? api.putWithReauth(key, body, pw)
          : api.put(key, body));
        await storeSaved(key, body.sidebarItems, res);
        setChangeReason('');
      } catch (error: any) { if (!isReauthCancelled(error)) toast.error('Save Failed', error.message || 'Failed to save sidebar configuration'); } finally { setSidebarSaving(false); }
    }, [draft, roleKey, toast, changeReason, reauth, mutate]);

    const handleSaveSidebarUser = useCallback(async () => {
      if (!draft || !userKey || draft.key !== userKey) return;
      if (!isRemarkValid(changeReason, 'changeReason', CONFIG_REASON_MAX)) return;
      const key = userKey;
      // Captured BEFORE the signed call: UPDATE_USER_CONFIG is always-on (OD-01),
      // so the callback can run twice.
      const body = { sidebarItems: draft.items, reason: changeReason.trim() };
      setSidebarSaving(true);
      try {
        const res = await reauth.executeWithResult<{ data?: SidebarConfig } | undefined>('UPDATE_USER_CONFIG', (pw) => pw
          ? api.putWithReauth(key, body, pw)
          : api.put(key, body));
        await storeSaved(key, body.sidebarItems, res);
        setChangeReason('');
      } catch (error: any) { if (!isReauthCancelled(error)) toast.error('Save Failed', error.message || 'Failed to save user sidebar configuration'); } finally { setSidebarSaving(false); }
    }, [draft, userKey, toast, changeReason, reauth, mutate]);

    const resetUserToRoleDefault = async () => {
      if (!userKey) return;
      if (!isRemarkValid(changeReason, 'changeReason', CONFIG_REASON_MAX)) return;
      const key = userKey;
      const body = { sidebarItems: [] as string[], reason: changeReason.trim() };
      setSidebarSaving(true);
      try {
        const res = await reauth.executeWithResult<{ data?: SidebarConfig } | undefined>('UPDATE_USER_CONFIG', (pw) => pw
          ? api.putWithReauth(key, body, pw)
          : api.put(key, body));
        await storeSaved(key, [], res);
        setChangeReason('');
      } catch (error: any) { if (!isReauthCancelled(error)) toast.error('Reset Failed', error.message || 'Failed to reset user to role defaults'); } finally { setSidebarSaving(false); }
    };

    const filteredUsers = usersData?.data?.filter((u: User) =>
      u.username.toLowerCase().includes(searchQuery.toLowerCase()) || u.fullName.toLowerCase().includes(searchQuery.toLowerCase())
    ) || [];

    const handleSaveSidebar = sidebarSubTab === 'role' ? handleSaveSidebarRole : handleSaveSidebarUser;
    const canSave = sidebarSubTab === 'role' || (!!selectedUser && userInReach);

    useEffect(() => {
      onStateChange({ dirty: sidebarDirty, saving: sidebarSaving, canSave, reasonOk: reasonValid });
    }, [sidebarDirty, sidebarSaving, canSave, reasonValid, onStateChange]);

    useImperativeHandle(ref, () => ({
      save: handleSaveSidebar,
    }), [handleSaveSidebar]);

    // Group-aware rendering: items with a `group` (e.g. all report pages under
    // "Reports") render nested under a group header so admins can see + pick
    // which reports to grant; ungrouped items render at the top level.
    const ungroupedItems = SIDEBAR_ITEMS.filter(i => !i.group);
    const groupNames = [...new Set(SIDEBAR_ITEMS.filter(i => i.group).map(i => i.group as string))];
    const itemsInGroup = (g: string) => SIDEBAR_ITEMS.filter(i => i.group === g);
    const enableGroup = (g: string, on: boolean) => {
      const ids = itemsInGroup(g).map(i => i.id);
      edit(prev => on ? [...new Set([...prev, ...ids])] : prev.filter(id => !ids.includes(id)));
    };

    const renderRoleCard = (item: typeof SIDEBAR_ITEMS[number]) => {
      const isEnabled = enabledItems.includes(item.id);
      return (
        <div key={item.id} onClick={() => toggleSidebarItem(item.id)} className={`relative p-4 rounded-xl border-2 transition-all cursor-pointer ${
          isEnabled ? 'bg-brand-50 border-brand-300 shadow-md' : 'bg-white border-slate-200 hover:border-slate-300 hover:shadow-sm'
        }`}>
          <div className={`absolute top-3 right-3 w-6 h-6 rounded-full flex items-center justify-center transition-all ${isEnabled ? 'bg-brand-600 text-white' : 'bg-slate-200 text-slate-400'}`}>
            {isEnabled ? (
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" /></svg>
            ) : (
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6v6m0 0v6m0-6h6m-6 0H6" /></svg>
            )}
          </div>
          <div className="flex items-start gap-3">
            <span className="text-2xl">{item.icon}</span>
            <div>
              <h4 className={`font-semibold ${isEnabled ? 'text-brand-800' : 'text-slate-800'}`}>{item.label}</h4>
              <p className={`text-sm mt-1 ${isEnabled ? 'text-brand-700' : 'text-slate-500'}`}>{item.description}</p>
            </div>
          </div>
        </div>
      );
    };

    const renderUserCard = (item: typeof SIDEBAR_ITEMS[number]) => {
      const isEnabled = enabledItems.includes(item.id);
      return (
        <div key={item.id} onClick={() => toggleSidebarItem(item.id)} className={`flex items-center gap-3 p-3 rounded-xl border-2 transition-all cursor-pointer ${
          isEnabled ? 'bg-brand-50 border-brand-300 shadow-sm' : 'bg-white border-slate-200 hover:border-slate-300'
        }`}>
          <span className="text-xl">{item.icon}</span>
          <span className={`flex-1 font-medium text-sm ${isEnabled ? 'text-brand-800' : 'text-slate-600'}`}>{item.label}</span>
          <div className={`w-5 h-5 rounded-full flex items-center justify-center ${isEnabled ? 'bg-brand-600 text-white' : 'bg-slate-200 text-slate-400'}`}>
            {isEnabled ? (
              <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" /></svg>
            ) : (
              <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6v6m0 0v6m0-6h6m-6 0H6" /></svg>
            )}
          </div>
        </div>
      );
    };

    const renderGroupSection = (g: string, renderCard: (item: typeof SIDEBAR_ITEMS[number]) => ReactNode, gridCols: string) => {
      const items = itemsInGroup(g);
      const enabledInGroup = items.filter(i => enabledItems.includes(i.id)).length;
      return (
        <div key={g} className="rounded-xl border border-slate-200 bg-slate-50/60 p-4">
          <div className="flex items-center justify-between mb-3">
            <h3 className="font-bold text-slate-700 flex items-center gap-2">
              <span className="text-lg">📊</span> {g}
              <span className="text-xs font-normal text-slate-400">({enabledInGroup}/{items.length})</span>
            </h3>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => enableGroup(g, true)} disabled={enabledInGroup === items.length}>Enable All</Button>
              <Button variant="outline" size="sm" onClick={() => enableGroup(g, false)} disabled={enabledInGroup === 0}>Disable All</Button>
            </div>
          </div>
          <div className={`grid ${gridCols} gap-3`}>
            {items.map(renderCard)}
          </div>
        </div>
      );
    };

    // ── Display-order ("Arrange Order") support ──────────────────────────────
    // The saved `enabledItems` array IS the order (the sidebar renders in this
    // order). Grouped items (e.g. all reports) move as one unit, with their own
    // internal order. buildOrderUnits derives the structured view; flattenUnits
    // serialises it back to the flat array, keeping each group contiguous.
    type SItem = typeof SIDEBAR_ITEMS[number];
    type OrderUnit = { kind: 'item'; item: SItem } | { kind: 'group'; name: string; children: SItem[] };
    const buildOrderUnits = (enabled: string[]): OrderUnit[] => {
      const units: OrderUnit[] = [];
      const groupUnits = new Map<string, { kind: 'group'; name: string; children: SItem[] }>();
      for (const id of enabled) {
        const item = SIDEBAR_ITEMS.find(i => i.id === id);
        if (!item) continue;
        if (item.group) {
          let gu = groupUnits.get(item.group);
          if (!gu) { gu = { kind: 'group', name: item.group, children: [] }; groupUnits.set(item.group, gu); units.push(gu); }
          gu.children.push(item);
        } else {
          units.push({ kind: 'item', item });
        }
      }
      return units;
    };
    const flattenUnits = (units: OrderUnit[]): string[] =>
      units.flatMap(u => u.kind === 'item' ? [u.item.id] : u.children.map(c => c.id));
    const moveUnit = (index: number, dir: -1 | 1) => {
      const units = buildOrderUnits(enabledItems);
      const j = index + dir;
      if (j < 0 || j >= units.length) return;
      [units[index], units[j]] = [units[j], units[index]];
      const next = flattenUnits(units);
      edit(() => next);
    };
    const moveChild = (groupName: string, ci: number, dir: -1 | 1) => {
      const units = buildOrderUnits(enabledItems);
      const gu = units.find(u => u.kind === 'group' && u.name === groupName) as { kind: 'group'; name: string; children: SItem[] } | undefined;
      if (!gu) return;
      const j = ci + dir;
      if (j < 0 || j >= gu.children.length) return;
      [gu.children[ci], gu.children[j]] = [gu.children[j], gu.children[ci]];
      const next = flattenUnits(units);
      edit(() => next);
    };
    const arrowBtn = (onClick: () => void, disabled: boolean, dir: 'up' | 'down') => (
      <button type="button" onClick={onClick} disabled={disabled}
        className="w-7 h-7 rounded-lg border border-slate-200 bg-white text-slate-500 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-30 disabled:cursor-not-allowed flex items-center justify-center">
        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d={dir === 'up' ? 'M5 15l7-7 7 7' : 'M19 9l-7 7-7-7'} /></svg>
      </button>
    );
    const renderOrderPanel = () => {
      const units = buildOrderUnits(enabledItems);
      if (units.length === 0) return null;
      return (
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex items-center gap-2">
            <svg className="w-5 h-5 text-brand-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h7" /></svg>
            <h3 className="font-bold text-slate-700">Display Order</h3>
          </div>
          <p className="text-xs text-slate-500 mt-1 mb-3">Arrange how the enabled menu items appear in the sidebar for this role. Reports stay grouped — reorder the group as a whole, or its reports inside.</p>
          <div className="space-y-1.5">
            {units.map((u, idx) => (
              <div key={u.kind === 'item' ? u.item.id : `group:${u.name}`}>
                <div className="flex items-center gap-2 p-2.5 rounded-lg border border-slate-200 bg-slate-50">
                  <span className="text-lg w-6 text-center">{u.kind === 'item' ? u.item.icon : '📊'}</span>
                  <span className="flex-1 text-sm font-medium text-slate-700">
                    {u.kind === 'item' ? u.item.label : `${u.name}`}
                    {u.kind === 'group' && <span className="ml-1.5 text-[11px] font-normal text-slate-400">({u.children.length} reports)</span>}
                  </span>
                  {arrowBtn(() => moveUnit(idx, -1), idx === 0, 'up')}
                  {arrowBtn(() => moveUnit(idx, 1), idx === units.length - 1, 'down')}
                </div>
                {u.kind === 'group' && (
                  <div className="ml-7 mt-1 space-y-1 border-l border-slate-200 pl-3">
                    {u.children.map((c, ci) => (
                      <div key={c.id} className="flex items-center gap-2 p-2 rounded-lg border border-slate-100 bg-white">
                        <span className="text-base w-5 text-center">{c.icon}</span>
                        <span className="flex-1 text-xs font-medium text-slate-600">{c.label}</span>
                        {arrowBtn(() => moveChild(u.name, ci, -1), ci === 0, 'up')}
                        {arrowBtn(() => moveChild(u.name, ci, 1), ci === u.children.length - 1, 'down')}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      );
    };

    const renderLoadError = (what: 'role' | 'user') => (
      <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
        <p className="font-semibold">Could not load this {what}&apos;s sidebar configuration.</p>
        <p className="mt-1">{(activeError as { message?: string })?.message || 'The server did not return the stored menu.'} Nothing can be changed until it loads.</p>
        <Button size="sm" variant="outline" className="mt-3" onClick={() => (what === 'role' ? reloadRoleConfig() : reloadUserConfig())}>Retry</Button>
      </div>
    );

    return (
      <div className="bg-white rounded-2xl border border-slate-200/60 shadow-soft overflow-hidden">
        <ReauthPrompt reauth={reauth} actionLabel="Save sidebar configuration" />
        {/* Inner tabs: Role / User */}
        <div className="flex border-b border-slate-200">
          <button onClick={() => handleSidebarSubTabChange('role')} className={`flex-1 px-6 py-4 text-sm font-medium transition-all flex items-center justify-center gap-2 ${
            sidebarSubTab === 'role' ? 'bg-brand-50 text-brand-700 border-b-2 border-brand-600' : 'text-slate-600 hover:bg-slate-50'
          }`}>
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" /></svg>
            Configure by Role
          </button>
          <button onClick={() => handleSidebarSubTabChange('user')} className={`flex-1 px-6 py-4 text-sm font-medium transition-all flex items-center justify-center gap-2 ${
            sidebarSubTab === 'user' ? 'bg-brand-50 text-brand-700 border-b-2 border-brand-600' : 'text-slate-600 hover:bg-slate-50'
          }`}>
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" /></svg>
            Configure by User
          </button>
        </div>

        <div className="p-6">
          {sidebarSubTab === 'role' ? (
            <div className="space-y-6">
              <div>
                <label className="block text-xs font-semibold text-slate-500 mb-3">Select Role</label>
                <div className="flex flex-wrap gap-2">
                  {allRoles.map((role) => (
                    <button key={role.name} onClick={() => handleSidebarRoleChange(role.name)} disabled={sidebarSaving}
                      className={`px-4 py-2 rounded-xl text-sm font-medium transition-all text-white shadow-md disabled:opacity-50 disabled:cursor-wait ${
                        sidebarSelectedRole === role.name ? role.color + ' ring-2 ring-offset-2 ring-brand-500' : 'bg-slate-100 !text-slate-600 hover:bg-slate-200 !shadow-none'
                      }`}>
                      {role.displayName}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between p-4 bg-slate-50 rounded-xl border border-slate-200">
                <div className="text-sm text-slate-600">
                  <span className="font-semibold text-brand-700">{enabledItems.length}</span>
                  <span> / {SIDEBAR_ITEMS.length} items enabled for </span>
                  <span className="font-semibold">{allRoles.find(r => r.name === sidebarSelectedRole)?.displayName || sidebarSelectedRole}</span>
                </div>
                <div className="flex gap-2">
                  <Button variant="outline" size="sm" onClick={enableAllSidebar} disabled={!canEdit}>Enable All</Button>
                  <Button variant="outline" size="sm" onClick={disableAllSidebar} disabled={!canEdit}>Disable All</Button>
                </div>
              </div>

              {loadFailed ? renderLoadError('role') : sidebarIsLoading ? (
                <div className="p-8 text-center">
                  <svg className="w-6 h-6 animate-spin mx-auto mb-2 text-brand-600" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" /><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" /></svg>
                  <p className="text-slate-500">Loading configuration...</p>
                </div>
              ) : (
                <div className="space-y-5">
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {ungroupedItems.map(renderRoleCard)}
                  </div>
                  {groupNames.map(g => renderGroupSection(g, renderRoleCard, 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3'))}
                </div>
              )}

              {!sidebarIsLoading && !loadFailed && renderOrderPanel()}

              {sidebarDirty && (
                <RemarksField value={changeReason} onChange={setChangeReason}
                  label="Reason for this change" kind="changeReason" max={CONFIG_REASON_MAX} className="mt-4"
                  placeholder="Why is this role's menu changing?"
                  hint="Required to save: enabling a menu item also grants that page's view permission. Recorded on the audit trail." />
              )}
            </div>
          ) : (
            /* User-wise Configuration */
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              {/* User Selection Panel */}
              <div className="bg-slate-50 rounded-xl border border-slate-200 overflow-hidden">
                <div className="p-4 border-b border-slate-200 bg-white">
                  <h3 className="font-semibold text-slate-800 flex items-center gap-2 mb-3">
                    <svg className="w-5 h-5 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
                    Select User
                  </h3>
                  <div className="relative">
                    <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
                    <Input placeholder="Search users..." value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} className="pl-9 text-sm" />
                  </div>
                </div>
                <div className="max-h-80 overflow-y-auto">
                  {signedIn && !canListUsers ? (
                    <div className="p-6 text-center text-slate-500 text-sm" data-testid="user-list-needs-view-users">
                      Listing users needs the &quot;View Users&quot; permission.
                    </div>
                  ) : loadingUsers ? (
                    <div className="p-6 text-center text-slate-500">
                      <svg className="w-5 h-5 animate-spin mx-auto mb-2" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" /><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" /></svg>
                      Loading users...
                    </div>
                  ) : filteredUsers.length === 0 ? (
                    <div className="p-6 text-center text-slate-400 text-sm">No users found</div>
                  ) : (
                    <div className="divide-y divide-slate-200">
                      {filteredUsers.map((u: User) => (
                        <div key={u.id} onClick={() => handleUserChange(u)} className={`p-3 cursor-pointer transition-colors ${
                          selectedUser?.id === u.id ? 'bg-brand-100' : 'bg-white hover:bg-slate-50'
                        }`}>
                          <div className="flex items-center gap-3">
                            <div className={`w-9 h-9 rounded-full flex items-center justify-center text-sm font-bold ${
                              selectedUser?.id === u.id ? 'bg-brand-600 text-white' : 'bg-slate-200 text-slate-600'
                            }`}>{u.fullName.charAt(0).toUpperCase()}</div>
                            <div className="flex-1 min-w-0">
                              <p className="font-medium text-slate-800 truncate text-sm">{u.fullName}</p>
                              <p className="text-xs text-slate-500 truncate">{u.username}</p>
                            </div>
                            <Badge variant="secondary" className="text-xs">{allRoles.find(r => r.name === u.role)?.displayName || u.role}</Badge>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* User Configuration Panel */}
              <div className="lg:col-span-2">
                {!selectedUser ? (
                  <div className="h-full flex items-center justify-center p-12 bg-slate-50 rounded-xl border border-slate-200 border-dashed">
                    <div className="text-center">
                      <div className="p-4 rounded-2xl bg-slate-100 inline-block mb-4">
                        <svg className="w-8 h-8 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" /></svg>
                      </div>
                      <p className="text-slate-600 font-medium">Select a user to configure</p>
                      <p className="text-sm text-slate-400 mt-1">Choose a user from the list to customize their sidebar</p>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-4">
                    <div className="p-4 bg-brand-50 rounded-xl border border-brand-200 flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-full bg-brand-600 text-white flex items-center justify-center font-bold">{selectedUser.fullName.charAt(0).toUpperCase()}</div>
                        <div>
                          <p className="font-semibold text-brand-800">{selectedUser.fullName}</p>
                          <p className="text-sm text-brand-700">{selectedUser.username} &bull; {allRoles.find(r => r.name === selectedUser.role)?.displayName || selectedUser.role}</p>
                        </div>
                      </div>
                      <div className="flex gap-2">
                        <Button variant="outline" size="sm" onClick={enableAllSidebar} disabled={!canEdit || !userInReach}>Enable All</Button>
                        <Button variant="outline" size="sm" onClick={disableAllSidebar} disabled={!canEdit || !userInReach}>Disable All</Button>
                        <Button variant="outline" size="sm" onClick={resetUserToRoleDefault} disabled={!canEdit || !userInReach || sidebarSaving || !reasonValid} className="text-amber-600 hover:text-amber-700">Reset to Role Default</Button>
                      </div>
                    </div>

                    {/* One reason for this user's override: Save (header) and Reset to Role
                        Default both send it and stay disabled until it meets the rule. */}
                    {!loadFailed && userInReach && (
                      <RemarksField value={changeReason} onChange={setChangeReason}
                        label="Reason for this change" kind="changeReason" max={CONFIG_REASON_MAX} className="mt-0"
                        placeholder="Why is this user's menu changing?"
                        hint="Required to save or reset this user's menu. Recorded on the audit trail." />
                    )}

                    {!userInReach ? (
                      <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600" data-testid="user-config-out-of-reach">
                        Managed by a higher role: this account&apos;s menu is set by the Super Admin.
                      </div>
                    ) : loadFailed ? renderLoadError('user') : (<>
                    {sidebarIsLoading ? (
                      <div className="p-8 text-center">
                        <svg className="w-6 h-6 animate-spin mx-auto mb-2 text-brand-600" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" /><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" /></svg>
                        <p className="text-slate-500">Loading configuration...</p>
                      </div>
                    ) : (
                      <div className="space-y-4">
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          {ungroupedItems.map(renderUserCard)}
                        </div>
                        {groupNames.map(g => renderGroupSection(g, renderUserCard, 'grid-cols-1 md:grid-cols-2'))}
                      </div>
                    )}

                    {!sidebarIsLoading && renderOrderPanel()}

                    <div className="p-4 rounded-xl bg-amber-50 border border-amber-200">
                      <div className="flex items-start gap-3">
                        <svg className="w-5 h-5 text-amber-600 flex-shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                        <div className="text-sm text-amber-800">
                          <p className="font-medium">User-specific override</p>
                          <p className="mt-1 text-amber-700">This configuration will override the role-based defaults for this user.{enabledItems.length === 0 && ' Currently using role defaults.'}</p>
                        </div>
                      </div>
                    </div>

                    <div className="text-sm text-slate-600">
                      <span className="font-semibold text-brand-700">{enabledItems.length}</span>
                      <span> / {SIDEBAR_ITEMS.length} items enabled</span>
                      {enabledItems.length === 0 && <span className="text-slate-400 ml-2">(Using role defaults)</span>}
                    </div>
                    </>)}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }
);
