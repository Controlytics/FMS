import { useId } from 'react';
import type { LastCleaningDateState } from '../lib/lastCleaningDateState';
import { Input } from '@/components/ui/input';
import { Select } from '@/components/ui/select';
import { DateInput } from '@/components/ui/date-input';

export type FilterFieldOptions = {
  ahuType: string[];
  filterType: string[];
  micronSize: string[];
  filterSize: string[];
};

type Props = {
  options: FilterFieldOptions;
  ahuType: string;
  filterType: string;
  micronSize: string;
  filterSize: string;
  lastCleaning: LastCleaningDateState;
  onAhuTypeChange: (v: string) => void;
  onFilterTypeChange: (v: string) => void;
  onMicronSizeChange: (v: string) => void;
  onFilterSizeChange: (v: string) => void;
  onLastCleaningChange: (next: LastCleaningDateState) => void;
};

export function FilterFieldOptionsSection({
  options, ahuType, filterType, micronSize, filterSize, lastCleaning,
  onAhuTypeChange, onFilterTypeChange, onMicronSizeChange, onFilterSizeChange, onLastCleaningChange,
}: Props) {
  // Each visible label is bound to its control (D03-01, 2026-10-22); useId keeps
  // the ids unique between the Create and Edit dialogs that both render this.
  const id = useId();
  const select = (key: string, value: string, list: string[], onChange: (v: string) => void, emptyHint: string) => (
    <Select id={`${id}-${key}`} value={value} onChange={e => onChange(e.target.value)}>
      <option value="">{list.length === 0 ? emptyHint : 'Select…'}</option>
      {list.map(opt => <option key={opt} value={opt}>{opt}</option>)}
    </Select>
  );

  return (
    <div className="space-y-3 pt-1 border-t border-slate-100">
      <div className="text-xs font-bold text-slate-500 pt-2">Filter Details</div>

      <div>
        <label htmlFor={`${id}-ahuType`} className="block text-sm font-medium text-slate-700 mb-1">AHU Type</label>
        {select('ahuType', ahuType, options.ahuType, onAhuTypeChange, 'No options — configure in Settings')}
      </div>

      <div>
        <label htmlFor={`${id}-filterType`} className="block text-sm font-medium text-slate-700 mb-1">Filter Type</label>
        {select('filterType', filterType, options.filterType, onFilterTypeChange, 'No options — configure in Settings')}
      </div>

      <div>
        <label htmlFor={`${id}-micronSize`} className="block text-sm font-medium text-slate-700 mb-1">Micron Size <span className="text-slate-400 font-normal">(µm)</span></label>
        {select('micronSize', micronSize, options.micronSize, onMicronSizeChange, 'No options — configure in Settings')}
      </div>

      <div>
        <label htmlFor={`${id}-filterSize`} className="block text-sm font-medium text-slate-700 mb-1">Filter Dimensions</label>
        <Input id={`${id}-filterSize`} type="text" value={filterSize} onChange={e => onFilterSizeChange(e.target.value)}
          placeholder="e.g. 610×610×292mm" />
      </div>

      <div>
        <label htmlFor={`${id}-lastCleaning`} className="block text-sm font-medium text-slate-700 mb-1">Last Cleaning Date</label>
        <div className="flex items-center gap-3">
          {/* The configured date format (2026-12-01), not the device's; the value stays yyyy-mm-dd. */}
          <DateInput id={`${id}-lastCleaning`}
            value={lastCleaning.date}
            disabled={lastCleaning.na}
            onChange={v => onLastCleaningChange({ ...lastCleaning, date: v })}
            containerClassName="flex-1" className="w-full" />
          <label className="flex items-center gap-1.5 text-sm text-slate-600 cursor-pointer select-none">
            <input type="checkbox"
              checked={lastCleaning.na}
              onChange={e => onLastCleaningChange({ na: e.target.checked, date: e.target.checked ? '' : lastCleaning.date })}
              className="w-4 h-4 rounded border-slate-300 text-cyan-600 focus:ring-brand-600/15" />
            NA
          </label>
        </div>
      </div>
    </div>
  );
}
