/**
 * The filters a My Tasks "Clean" link is about, on Filter Operations (operator
 * 2026-12-25: "click on show all filters, then nothing was showing"). The
 * Cleaning view had no filter list at all, so the banner named an AHU whose
 * filters could not be seen. Read-only: cleaning still starts at a stage.
 */
import { useState } from 'react';

const STEP = 50;

export function TaskFilterList({ filters, loading, failed, ahuNameOf, stageLabelOf }: {
  filters: any[];
  loading: boolean;
  /** The filters could not be loaded: never say there are none. */
  failed: boolean;
  ahuNameOf: (ahuId: string) => string | undefined;
  stageLabelOf: (key: string) => string;
}) {
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(STEP);
  const q = search.trim().toLowerCase();
  const rows = filters
    .map((f) => ({
      id: f.id as string, name: f.name as string,
      ahu: (f.ahuId && ahuNameOf(f.ahuId)) || '—',
      stage: f.currentLifecycleState ? stageLabelOf(f.currentLifecycleState) : 'To be cleaned',
    }))
    .filter((r) => !q || r.name.toLowerCase().includes(q) || r.ahu.toLowerCase().includes(q))
    .sort((a, b) => a.ahu.localeCompare(b.ahu, undefined, { numeric: true }) || a.name.localeCompare(b.name, undefined, { numeric: true }));

  return (
    <div data-testid="task-filter-list" className="bg-white border border-slate-200 rounded-2xl p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <h3 className="text-sm font-semibold text-slate-700">Filters ({rows.length})</h3>
        <input type="search" aria-label="Search filters" placeholder="Search filter or AHU" value={search}
          onChange={(e) => { setSearch(e.target.value); setLimit(STEP); }}
          className="w-56 max-w-full px-3 py-1.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-brand-500" />
      </div>
      {rows.length === 0 ? (
        <p className="py-6 text-center text-sm text-slate-400">{loading ? 'Loading filters…' : failed && filters.length === 0 ? 'The filters could not be loaded. Check the connection and open the page again.' : q ? 'No matching filters' : 'No filters found'}</p>
      ) : (
        <div className="max-h-80 overflow-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-white text-left text-xs text-slate-500">
              <tr><th className="py-2 pr-3 font-medium">Filter</th><th className="py-2 pr-3 font-medium">AHU</th><th className="py-2 font-medium">Current stage</th></tr>
            </thead>
            <tbody>
              {rows.slice(0, limit).map((r) => (
                <tr key={r.id} className="border-t border-slate-100">
                  <td className="py-2 pr-3 font-medium text-slate-800">{r.name}</td>
                  <td className="py-2 pr-3 text-slate-600">{r.ahu}</td>
                  <td className="py-2 text-slate-600">{r.stage}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length > limit && (
            <button type="button" onClick={() => setLimit((n) => n + STEP)} className="mt-2 w-full py-2 text-xs font-medium text-brand-700 hover:bg-brand-50 rounded-lg">
              Show more ({rows.length - limit} left)
            </button>
          )}
        </div>
      )}
    </div>
  );
}
