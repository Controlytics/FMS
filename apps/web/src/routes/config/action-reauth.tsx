import { useState, useMemo, useCallback } from 'react';
import { Link } from 'react-router-dom';
import useSWR, { mutate } from 'swr';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { PageHeader } from '@/components/ui/page-header';
import { StatCard } from '@/components/ui/stat-card';
import { api } from '@/lib/api-client';
import { useReauth } from '@/hooks/use-reauth';
import { ReauthDialog } from '@/components/reauth-dialog';
import { AlwaysRequiredBadge } from '@/components/always-required-badge';
import { REAUTH_ACTIONS, REAUTH_ACTION_CATEGORIES, isAlwaysReauth } from '@digilog/shared';
import type { ReauthAction, ReauthActionCategory } from '@digilog/shared';
import type { RoleData } from '@digilog/shared';

type ActionReauthConfig = Record<string, string[]>;

/* ── Visual constants ── */

const CATEGORY_META: Record<ReauthActionCategory, { gradient: string; bgLight: string; icon: string; description: string }> = {
  'User Management': {
    gradient: 'from-brand-600 to-brand-700',
    bgLight: 'bg-blue-50 border-blue-200 text-blue-700',
    icon: 'M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z',
    description: 'Account creation, modification, and access control',
  },
  'Configuration': {
    gradient: 'from-brand-600 to-brand-700',
    bgLight: 'bg-brand-50 border-brand-200 text-brand-700',
    icon: 'M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z',
    description: 'System policy and security settings',
  },
  'Role Management': {
    gradient: 'from-amber-500 to-orange-600',
    bgLight: 'bg-amber-50 border-amber-200 text-amber-700',
    icon: 'M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z',
    description: 'Role creation, editing, and deletion',
  },
  'Backup': {
    gradient: 'from-red-500 to-rose-600',
    bgLight: 'bg-red-50 border-red-200 text-red-700',
    icon: 'M4 7v10c0 2.21 3.582 4 8 4s8-1.79 8-4V7M4 7c0 2.21 3.582 4 8 4s8-1.79 8-4M4 7c0-2.21 3.582-4 8-4s8 1.79 8 4m0 5c0 2.21-3.582 4-8 4s-8-1.79-8-4',
    description: 'Database export and restore operations',
  },
  'Asset Management': {
    gradient: 'from-emerald-500 to-emerald-600',
    bgLight: 'bg-emerald-50 border-emerald-200 text-emerald-700',
    icon: 'M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4',
    description: 'Asset CRUD, relationships, and identifiers',
  },
  // 'Alarms' category removed 2026-05-17 (alarm subsystem retired).
  'Checklist': {
    gradient: 'from-brand-600 to-brand-700',
    bgLight: 'bg-cyan-50 border-cyan-200 text-cyan-700',
    icon: 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4',
    description: 'Checklist submission, review, and approval',
  },
  // 'Rule Chain' category removed 2026-05-17 (rule-chain subsystem retired).
  // 'UNS' + 'Retention' categories removed 2026-06-17 (data-ingestion subsystem retired).
  'Help': {
    gradient: 'from-lime-500 to-green-600',
    bgLight: 'bg-lime-50 border-lime-200 text-lime-700',
    icon: 'M8.228 9c.549-1.165 2.03-2 3.772-2 2.21 0 4 1.343 4 3 0 1.4-1.278 2.575-3.006 2.907-.542.104-.994.54-.994 1.093m0 3h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z',
    description: 'Help article management',
  },
  'Filter Management': {
    gradient: 'from-brand-600 to-brand-700',
    bgLight: 'bg-sky-50 border-sky-200 text-sky-700',
    icon: 'M3 4a1 1 0 011-1h16a1 1 0 011 1v2.586a1 1 0 01-.293.707l-6.414 6.414a1 1 0 00-.293.707V17l-4 4v-6.586a1 1 0 00-.293-.707L3.293 7.293A1 1 0 013 6.586V4z',
    description: 'Filter cleaning operations and cycle management',
  },
  'Cleaning Profiles': {
    gradient: 'from-emerald-500 to-emerald-600',
    bgLight: 'bg-teal-50 border-teal-200 text-teal-700',
    icon: 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2',
    description: 'Cleaning pipeline profile management',
  },
  'Filter Profiles': {
    gradient: 'from-brand-600 to-brand-700',
    bgLight: 'bg-brand-50 border-brand-200 text-brand-700',
    icon: 'M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10',
    description: 'Filter-to-profile assignment management',
  },
  'Equipment Groups': {
    gradient: 'from-gray-500 to-zinc-600',
    bgLight: 'bg-gray-50 border-gray-200 text-gray-700',
    icon: 'M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35',
    description: 'Equipment group and instrument management',
  },
  'PM Schedules': {
    gradient: 'from-rose-500 to-pink-600',
    bgLight: 'bg-rose-50 border-rose-200 text-rose-700',
    icon: 'M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z',
    description: 'Preventive maintenance schedule management',
  },
  'Reports': {
    gradient: 'from-brand-600 to-brand-700',
    bgLight: 'bg-sky-50 border-sky-200 text-sky-700',
    icon: 'M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z',
    description: 'Report template and generation management',
  },
  'Notifications': {
    gradient: 'from-rose-500 to-pink-600',
    bgLight: 'bg-rose-50 border-rose-200 text-rose-700',
    icon: 'M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9',
    description: 'Notification deletion',
  },
  'Super Admin': {
    gradient: 'from-red-600 to-rose-700',
    bgLight: 'bg-red-50 border-red-200 text-red-700',
    icon: 'M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z',
    description: 'Direct record edits in Filter Data Management, and the Services page',
  },
};

// Group actions by category
const actionsByCategory = REAUTH_ACTION_CATEGORIES.map((category) => ({
  category,
  actions: (Object.entries(REAUTH_ACTIONS) as [ReauthAction, { label: string; category: string }][])
    .filter(([, v]) => v.category === category)
    .map(([key, v]) => ({ key, label: v.label, always: isAlwaysReauth(key) })),
})).filter(g => g.actions.length > 0);

// The rows this policy actually controls. "Always required" rows (OD-01,
// 2026-10-22 — the server signs them with enforceReauthAlways) are shown, but
// never counted, selected or cleared: the server asks every role for the
// password on those, Super Admin included, whatever is stored here.
const SWITCHABLE_ACTIONS = Object.keys(REAUTH_ACTIONS).filter((a) => !isAlwaysReauth(a));

export function ActionReauthPage() {
  const { data: config, error: configError, isLoading: configLoading, mutate: reloadConfig } = useSWR<ActionReauthConfig>('/api/config/action-reauth', { revalidateOnMount: true, dedupingInterval: 0 });
  const { data: rolesData, isLoading: rolesLoading } = useSWR<RoleData[]>('/api/roles/active', { revalidateOnMount: true, dedupingInterval: 0 });

  const reauth = useReauth();
  const [localConfig, setLocalConfig] = useState<ActionReauthConfig | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [search, setSearch] = useState('');
  const [collapsedCategories, setCollapsedCategories] = useState<Set<string>>(new Set());
  const [selectedRole, setSelectedRole] = useState<string>('all');

  // Roles to show as columns (exclude SUPER_ADMIN)
  const roles = useMemo(() => {
    if (!rolesData) return [];
    return rolesData.filter(r => r.name !== 'SUPER_ADMIN').sort((a, b) => b.hierarchyLevel - a.hierarchyLevel);
  }, [rolesData]);

  const visibleRoles = useMemo(() => {
    if (selectedRole === 'all') return roles;
    return roles.filter(r => r.name === selectedRole);
  }, [roles, selectedRole]);

  // Current working config
  const currentConfig = localConfig ?? config ?? {};
  const hasChanges = localConfig !== null;

  // Filtered actions by search
  const filteredActionsByCategory = useMemo(() => {
    if (!search.trim()) return actionsByCategory;
    const q = search.toLowerCase();
    return actionsByCategory.map(g => ({
      ...g,
      actions: g.actions.filter(a => a.label.toLowerCase().includes(q) || a.key.toLowerCase().includes(q) || g.category.toLowerCase().includes(q)),
    })).filter(g => g.actions.length > 0);
  }, [search]);

  // Stats
  const stats = useMemo(() => {
    const totalActions = Object.keys(REAUTH_ACTIONS).length;
    const switchableActions = SWITCHABLE_ACTIONS.length;
    const alwaysActions = totalActions - switchableActions;
    const configuredActions = SWITCHABLE_ACTIONS.filter(k => (currentConfig[k]?.length ?? 0) > 0).length;
    const totalChecks = SWITCHABLE_ACTIONS.reduce((sum, k) => sum + (currentConfig[k]?.length ?? 0), 0);
    const categoryStats = actionsByCategory.map(g => {
      const switchable = g.actions.filter(a => !a.always);
      const configured = switchable.filter(a => (currentConfig[a.key]?.length ?? 0) > 0).length;
      return { category: g.category, total: switchable.length, configured };
    });
    return { totalActions, switchableActions, alwaysActions, configuredActions, totalChecks, categoryStats };
  }, [currentConfig]);

  const isChecked = useCallback((action: string, role: string): boolean => {
    return currentConfig[action]?.includes(role) ?? false;
  }, [currentConfig]);

  const toggleAction = useCallback((action: string, role: string) => {
    const updated = { ...currentConfig };
    const currentRoles = updated[action] ?? [];
    if (currentRoles.includes(role)) {
      updated[action] = currentRoles.filter(r => r !== role);
      if (updated[action].length === 0) delete updated[action];
    } else {
      updated[action] = [...currentRoles, role];
    }
    setLocalConfig(updated);
    setSaveMessage(null);
  }, [currentConfig]);

  const selectAllCategory = useCallback((category: ReauthActionCategory) => {
    const updated = { ...currentConfig };
    const categoryActions = actionsByCategory.find(c => c.category === category)?.actions ?? [];
    const targetRoles = visibleRoles.map(r => r.name);
    for (const { key, always } of categoryActions) {
      if (always) continue;
      const existing = new Set(updated[key] ?? []);
      targetRoles.forEach(r => existing.add(r));
      updated[key] = Array.from(existing);
    }
    setLocalConfig(updated);
    setSaveMessage(null);
  }, [currentConfig, visibleRoles]);

  const clearCategory = useCallback((category: ReauthActionCategory) => {
    const updated = { ...currentConfig };
    const categoryActions = actionsByCategory.find(c => c.category === category)?.actions ?? [];
    const targetRoles = new Set(visibleRoles.map(r => r.name));
    for (const { key, always } of categoryActions) {
      if (always) continue;
      if (updated[key]) {
        updated[key] = updated[key].filter(r => !targetRoles.has(r));
        if (updated[key].length === 0) delete updated[key];
      }
    }
    setLocalConfig(updated);
    setSaveMessage(null);
  }, [currentConfig, visibleRoles]);

  const selectAllRole = useCallback((roleName: string) => {
    const updated = { ...currentConfig };
    for (const action of SWITCHABLE_ACTIONS) {
      const existing = new Set(updated[action] ?? []);
      existing.add(roleName);
      updated[action] = Array.from(existing);
    }
    setLocalConfig(updated);
    setSaveMessage(null);
  }, [currentConfig]);

  const clearRole = useCallback((roleName: string) => {
    const updated = { ...currentConfig };
    for (const action of Object.keys(updated)) {
      if (isAlwaysReauth(action)) continue;
      updated[action] = (updated[action] ?? []).filter(r => r !== roleName);
      if (updated[action].length === 0) delete updated[action];
    }
    setLocalConfig(updated);
    setSaveMessage(null);
  }, [currentConfig]);

  const toggleCategory = useCallback((category: string) => {
    setCollapsedCategories(prev => {
      const next = new Set(prev);
      if (next.has(category)) next.delete(category);
      else next.add(category);
      return next;
    });
  }, []);

  // Audit 2026-05-04 fix (web-routes review C6): the action-reauth save
  // itself was unprotected — privilege escalation. Now goes through the
  // dedicated UPDATE_REAUTH_CONFIG action so the meta-policy edit is itself
  // password-challenged. Backend gate also enforces this independently
  // (apps/api/src/modules/config/static-routes/action-reauth.routes.ts).
  const handleSave = () => {
    // Never write a policy built on one that did not load (see the load-error view).
    if (!config) return;
    setSaving(true);
    setSaveMessage(null);
    reauth.execute(
      'UPDATE_REAUTH_CONFIG',
      async (password?: string) => {
        if (password) {
          await api.putWithReauth('/api/config/action-reauth', currentConfig, password);
        } else {
          await api.put('/api/config/action-reauth', currentConfig);
        }
      },
      {
        onSuccess: () => {
          mutate('/api/config/action-reauth');
          mutate('/api/config/action-reauth/my-actions');
          setLocalConfig(null);
          setSaveMessage({ type: 'success', text: 'Action re-authentication settings saved successfully.' });
          setSaving(false);
        },
        onError: (err: any) => {
          setSaveMessage({ type: 'error', text: err.message ?? 'Failed to save settings.' });
          setSaving(false);
        },
        // Dismissing the password prompt is a choice, not a failure: no banner.
        onCancel: () => setSaving(false),
      },
    );
  };

  const handleReset = () => {
    setLocalConfig(null);
    setSaveMessage(null);
  };

  const isLoading = configLoading || rolesLoading;

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="flex flex-col items-center gap-3 text-slate-500">
          <div className="relative">
            <div className="w-12 h-12 rounded-full border-4 border-slate-200 border-t-red-500 animate-spin" />
          </div>
          <p className="text-sm font-medium">Loading re-authentication configuration...</p>
        </div>
      </div>
    );
  }

  const getRoleConfiguredCount = (roleName: string) => {
    return SWITCHABLE_ACTIONS.filter(a => currentConfig[a]?.includes(roleName)).length;
  };

  const pageHeader = (actions?: React.ReactNode) => (
    <PageHeader
      title="Action Re-authentication"
      subtitle="Require password verification for sensitive actions per role"
      icon={<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />}
      back={
        <Link
          to="/config"
          aria-label="Back to configuration"
          className="p-2 rounded-xl bg-white border border-slate-200 text-slate-500 hover:text-slate-700 hover:border-slate-300 hover:shadow-md transition-all"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
          </svg>
        </Link>
      }
      actions={actions}
    />
  );

  // The stored policy did not load (2026-10-21, §11). It used to fall back to
  // `{}`: every action showed "no password", the matrix stayed editable, and one
  // tick + Save replaced the WHOLE stored policy - switching off every other
  // signature requirement. Nothing is editable until the real policy arrives.
  if (!config) {
    return (
      <div className="space-y-6 animate-fade-in">
        {pageHeader()}
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          <p className="font-semibold">Could not load the re-authentication policy.</p>
          <p className="mt-1">{(configError as { message?: string } | undefined)?.message || 'The server did not return the stored policy.'} Nothing can be changed until it loads - saving now would replace the stored policy.</p>
          <Button size="sm" variant="outline" className="mt-3" onClick={() => reloadConfig()}>Retry</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-fade-in pb-24">
      {/* ── Header ── */}
      {pageHeader(hasChanges && (
          <Badge className="bg-amber-100 text-amber-700 border border-amber-300 animate-pulse text-xs px-3 py-1">
            Unsaved Changes
          </Badge>
      ))}

      {/* ── Stats Cards ── */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <StatCard
          label="Total Actions"
          value={stats.totalActions}
          iconBg="bg-blue-50"
          iconColor="text-blue-600"
          icon={<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />}
        />
        <StatCard
          label="Actions Configured"
          value={<span className="text-emerald-700">{stats.configuredActions}</span>}
          iconBg="bg-emerald-50"
          iconColor="text-emerald-600"
          icon={<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />}
        />
        <StatCard
          label="Total Checks"
          value={<span className="text-brand-700">{stats.totalChecks}</span>}
          iconBg="bg-brand-50"
          iconColor="text-brand-700"
          icon={<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />}
        />
        <StatCard
          label="Roles"
          value={<span className="text-orange-700">{roles.length}</span>}
          iconBg="bg-orange-50"
          iconColor="text-orange-600"
          icon={<path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z" />}
        />
      </div>

      {/* ── Info Banner ── */}
      <div className="bg-brand-50 rounded-xl border border-brand-200/60 p-4">
        <div className="flex items-start gap-3">
          <div className="p-1.5 rounded-lg bg-blue-100 flex-shrink-0 mt-0.5">
            <svg className="w-4 h-4 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
          </div>
          <div className="text-sm text-blue-700">
            <p className="font-semibold">How it works</p>
            <p className="mt-1 text-blue-600">
              When a checked action is performed by a user with the corresponding role, they will be prompted to
              re-enter their password before the action executes. This adds an extra layer of security for sensitive operations.
            </p>
            <p className="mt-1 text-blue-600">
              Rows marked <span className="font-semibold">Always required</span> ({stats.alwaysActions}) ask every role for the
              password, Super Admin included, whatever is ticked here: deleting, editing or redacting records, role and
              re-authentication policy changes, approvals and the security settings. They cannot be switched off.
            </p>
          </div>
        </div>
      </div>

      {/* ── Save Message ── */}
      {saveMessage && (
        <div className={`rounded-xl border p-4 text-sm flex items-center gap-2 ${
          saveMessage.type === 'success'
            ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
            : 'bg-red-50 border-red-200 text-red-700'
        }`}>
          <svg className="w-5 h-5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
              d={saveMessage.type === 'success'
                ? 'M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z'
                : 'M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z'}
            />
          </svg>
          <span className="font-medium">{saveMessage.text}</span>
        </div>
      )}

      {/* ── Toolbar: Search + Role Filter ── */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <svg className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
          </svg>
          <Input
            type="text"
            placeholder="Search actions..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="pl-10 h-10 bg-white"
          />
          {search && (
            <button
              onClick={() => setSearch('')}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          )}
        </div>
        <div className="flex items-center gap-2">
          <label className="text-sm text-slate-500 whitespace-nowrap">Filter Role:</label>
          <Select
            value={selectedRole}
            onChange={e => setSelectedRole(e.target.value)}
            className="w-auto"
          >
            <option value="all">All Roles ({roles.length})</option>
            {roles.map(r => (
              <option key={r.name} value={r.name}>{r.displayName} ({getRoleConfiguredCount(r.name)} configured)</option>
            ))}
          </Select>
        </div>
      </div>

      {/* ── Matrix Table ── */}
      <div className="bg-white rounded-xl border border-slate-200">
        <div className="overflow-x-auto rounded-xl">
          <table className="w-full text-sm">
            <thead className="bg-slate-50">
              <tr>
                <th className="text-left px-4 pt-4 pb-3 text-xs font-semibold text-slate-600 whitespace-nowrap" style={{ minWidth: visibleRoles.length > 3 ? '240px' : '300px' }}>
                  Action
                </th>
                {visibleRoles.map(role => (
                  <th key={role.name} className="px-2 pt-4 pb-3 text-center" style={{ minWidth: visibleRoles.length > 3 ? '105px' : '140px' }}>
                    <div className="flex flex-col items-center gap-1">
                      <div
                        className={`inline-flex items-center rounded-lg font-bold text-white shadow-sm whitespace-nowrap ${visibleRoles.length > 3 ? 'px-2 py-1 text-[11px]' : 'px-3 py-1.5 text-[11px]'} ${role.color || 'bg-slate-500'}`}
                      >
                        {role.displayName}
                      </div>
                      <span className="text-[11px] text-slate-400 font-medium tabular-nums whitespace-nowrap">
                        {getRoleConfiguredCount(role.name)} / {stats.switchableActions}
                      </span>
                      <div className="flex gap-1">
                        <button
                          onClick={() => selectAllRole(role.name)}
                          className="text-[11px] leading-4 px-1.5 py-0.5 rounded bg-blue-50 text-blue-600 hover:bg-blue-100 font-medium transition-colors"
                        >
                          All
                        </button>
                        <button
                          onClick={() => clearRole(role.name)}
                          className="text-[11px] leading-4 px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 hover:bg-slate-200 font-medium transition-colors"
                        >
                          None
                        </button>
                      </div>
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filteredActionsByCategory.map(({ category, actions }) => {
                const meta = CATEGORY_META[category as ReauthActionCategory];
                const isCollapsed = collapsedCategories.has(category);
                const catStat = stats.categoryStats.find(s => s.category === category);

                return (
                  <CategorySection
                    key={category}
                    category={category as ReauthActionCategory}
                    actions={actions}
                    roles={visibleRoles}
                    meta={meta}
                    isCollapsed={isCollapsed}
                    onToggleCollapse={() => toggleCategory(category)}
                    isChecked={isChecked}
                    onToggle={toggleAction}
                    onSelectAll={() => selectAllCategory(category as ReauthActionCategory)}
                    onClear={() => clearCategory(category as ReauthActionCategory)}
                    configuredCount={catStat?.configured ?? 0}
                    totalCount={catStat?.total ?? 0}
                  />
                );
              })}
            </tbody>
          </table>
        </div>

        {filteredActionsByCategory.length === 0 && (
          <div className="text-center py-12 text-slate-400">
            <svg className="w-12 h-12 mx-auto mb-3 opacity-50" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
            </svg>
            <p className="font-medium">No actions match "{search}"</p>
            <p className="text-sm mt-1">Try a different search term</p>
          </div>
        )}
      </div>

      {/* ── Sticky Action Bar ── */}
      <div className="fixed bottom-0 left-0 right-0 z-50 pointer-events-none">
        <div className="max-w-[calc(100%-16rem)] ml-auto">
          <div className="mx-6 mb-4 pointer-events-auto">
            <div className="bg-white/95 backdrop-blur-sm rounded-xl border border-slate-200 shadow-lg px-5 py-3 flex items-center justify-between">
              <div className="flex items-center gap-3">
                {hasChanges ? (
                  <>
                    <div className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
                    <span className="text-sm text-slate-600 font-medium">You have unsaved changes</span>
                  </>
                ) : (
                  <>
                    <div className="w-2 h-2 rounded-full bg-emerald-400" />
                    <span className="text-sm text-slate-500">All changes saved</span>
                  </>
                )}
              </div>
              <div className="flex gap-2">
                {hasChanges && (
                  <Button variant="outline" size="sm" onClick={handleReset}>
                    Discard
                  </Button>
                )}
                <Button size="sm" onClick={handleSave} disabled={!hasChanges || saving} className="min-w-[140px]">
                  {saving ? (
                    <span className="flex items-center gap-2">
                      <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                      </svg>
                      Saving...
                    </span>
                  ) : (
                    <span className="flex items-center gap-2">
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                      </svg>
                      Save Configuration
                    </span>
                  )}
                </Button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <ReauthDialog
        open={reauth.isOpen}
        password={reauth.password}
        error={reauth.error}
        isVerifying={reauth.isVerifying}
        onPasswordChange={reauth.setPassword}
        onConfirm={reauth.confirm}
        onCancel={() => { reauth.cancel(); setSaving(false); }}
        actionLabel={reauth.pendingActionLabel ?? 'Update Re-auth Policy'}
      />
    </div>
  );
}

/* ── Category Section Component ── */

function CategorySection({
  category,
  actions,
  roles,
  meta,
  isCollapsed,
  onToggleCollapse,
  isChecked,
  onToggle,
  onSelectAll,
  onClear,
  configuredCount,
  totalCount,
}: {
  category: ReauthActionCategory;
  actions: { key: string; label: string; always: boolean }[];
  roles: RoleData[];
  meta: { gradient: string; bgLight: string; icon: string; description: string };
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  isChecked: (action: string, role: string) => boolean;
  onToggle: (action: string, role: string) => void;
  onSelectAll: () => void;
  onClear: () => void;
  configuredCount: number;
  totalCount: number;
}) {
  return (
    <>
      {/* Category Header Row */}
      <tr className="bg-slate-50">
        <td className="px-4 py-3 sticky left-0 bg-slate-50 z-10" colSpan={1}>
          <div className="flex items-center gap-3">
            <button
              onClick={onToggleCollapse}
              className="flex items-center gap-3 flex-1 text-left"
            >
              <div className={`p-1.5 rounded-lg bg-gradient-to-br ${meta.gradient} shadow-sm`}>
                <svg className="w-4 h-4 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d={meta.icon} />
                </svg>
              </div>
              <div className="flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-slate-700">{category}</span>
                  <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] leading-4 font-medium border ${meta.bgLight}`}>
                    {totalCount > 0 ? `${configuredCount}/${totalCount}` : 'Always required'}
                  </span>
                </div>
                <p className="text-[11px] text-slate-400 mt-0.5">{meta.description}</p>
              </div>
              <svg
                className={`w-4 h-4 text-slate-400 transition-transform duration-200 ${isCollapsed ? '' : 'rotate-180'}`}
                fill="none" stroke="currentColor" viewBox="0 0 24 24"
              >
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
              </svg>
            </button>
            {totalCount > 0 && <div className="flex gap-1">
              <button
                onClick={onSelectAll}
                className="text-[11px] px-2 py-1 rounded-md bg-blue-50 text-blue-600 hover:bg-blue-100 font-medium transition-colors border border-blue-100"
              >
                Select All
              </button>
              <button
                onClick={onClear}
                className="text-[11px] px-2 py-1 rounded-md bg-slate-50 text-slate-500 hover:bg-slate-100 font-medium transition-colors border border-slate-200"
              >
                Clear
              </button>
            </div>}
          </div>
        </td>
        <td colSpan={roles.length} />
      </tr>
      {/* Action Rows (collapsible) */}
      {!isCollapsed && actions.map(({ key, label, always }, idx) => (
        <tr
          key={key}
          className={`hover:bg-slate-50 transition-colors ${
            idx % 2 === 0 ? 'bg-white' : 'bg-slate-50/30'
          }`}
        >
          <td className="px-4 py-2.5 sticky left-0 z-10 text-slate-700" style={{ background: idx % 2 === 0 ? 'white' : 'rgb(248 250 252 / 0.3)' }}>
            <div className="flex items-center gap-2">
              <span className="w-1 h-1 rounded-full bg-slate-300" />
              <span className="text-sm text-slate-700 font-medium">{label}</span>
            </div>
          </td>
          {always ? (
            <td colSpan={Math.max(roles.length, 1)} className="px-2 py-2.5">
              <AlwaysRequiredBadge />
            </td>
          ) : roles.map(role => {
            const checked = isChecked(key, role.name);
            return (
              <td key={role.name} className="px-2 py-2.5 text-center">
                <label className="inline-flex items-center justify-center cursor-pointer group/check">
                  <div className="relative">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => onToggle(key, role.name)}
                      className="sr-only peer"
                    />
                    <div className={`w-5 h-5 rounded-md border-2 transition-all duration-150 flex items-center justify-center
                      ${checked
                        ? 'border-blue-500 bg-blue-500 shadow-sm'
                        : 'border-slate-300 bg-white group-hover/check:border-slate-400 group-hover/check:bg-slate-50'
                      }`}
                    >
                      {checked && (
                        <svg className="w-3 h-3 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
                        </svg>
                      )}
                    </div>
                  </div>
                </label>
              </td>
            );
          })}
        </tr>
      ))}
    </>
  );
}
