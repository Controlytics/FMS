import { useState, useRef, useCallback, useEffect } from 'react';
import { apiClient } from '@/lib/api-client';
import { getCachedData } from '@/lib/offline-store';
import { normalizeRfidScan } from '@/lib/rfid-scan';
import { Select } from '@/components/ui/select';
import { RemarksField, isRemarkValid } from '@/components/ui/remarks-field';
import { useScanBurstRedirect } from '@/lib/filter-ops/use-scan-burst-redirect';

interface QueueItem {
  filterId: string;
  filterName: string;
  tagId: string;
}

interface StageScanDialogProps {
  activeStage: {
    key: string;
    label: string;
    icon: string;
    color: string;
    border: string;
    needsBlock: boolean;
  } | null;
  step: 'block' | 'scan';
  blocks: any[];
  selectedBlock: any;
  scanValue: string;
  remarks: string;
  error: string;
  loading: boolean;
  queue: QueueItem[];
  addingToQueue: boolean;
  onScanValueChange: (value: string) => void;
  onRemarksChange: (value: string) => void;
  onClearError: () => void;
  onBlockSelect: (block: any) => void;
  onChangeBlock: () => void;
  onAddToQueue: (tagOrName: string) => void;
  onRemoveFromQueue: (filterId: string) => void;
  onSubmitBatch: () => void;
  // Dry In multi-select (2026-09-04): which queued filters the Submit acts on,
  // and the ONE dryer duration applied to every selected filter on DRY_IN.
  selectedIds?: Set<string>;
  onToggleSelect?: (filterId: string) => void;
  onSelectAll?: (all: boolean) => void;
  dryerDuration?: number;
  onDryerDurationChange?: (minutes: number) => void;
  onClose: () => void;
  fullPage?: boolean;
  instances?: any[]; // cached instances for offline parent name lookup
}

export function StageScanDialog({
  activeStage,
  step,
  blocks,
  selectedBlock,
  scanValue,
  remarks,
  error,
  loading,
  queue,
  addingToQueue,
  onScanValueChange,
  onRemarksChange,
  onClearError,
  onBlockSelect,
  onChangeBlock,
  onAddToQueue,
  onRemoveFromQueue,
  onSubmitBatch,
  selectedIds,
  onToggleSelect,
  onSelectAll,
  dryerDuration = 30,
  onDryerDurationChange,
  onClose,
  fullPage = false,
  instances = [],
}: StageScanDialogProps) {
  // RFID: detected tag waiting for Continue/Remove
  const [rfidDetected, setRfidDetected] = useState<string | null>(null);
  const [filterInfo, setFilterInfo] = useState<{ name: string; parentName: string } | null>(null);
  const [lookingUp, setLookingUp] = useState(false);
  const rfidTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scanInputRef = useRef<HTMLInputElement | null>(null);
  const remarksBoxRef = useRef<HTMLDivElement | null>(null);
  // Cancel a pending "tag complete" timer. Every path that consumes or discards
  // the typed value must call this: a manual Add left it armed, so 300 ms later
  // the same text came back as a "Tag Detected" with its own Add button and
  // could be queued twice (2026-10-21, D9).
  const disarmScanTimer = useCallback(() => {
    if (rfidTimerRef.current) clearTimeout(rfidTimerRef.current);
    rfidTimerRef.current = null;
  }, []);
  useEffect(() => disarmScanTimer, [disarmScanTimer]);

  // Reset RFID state when dialog opens/closes
  useEffect(() => {
    if (!activeStage) {
      disarmScanTimer();
      setRfidDetected(null);
      setFilterInfo(null);
    }
  }, [activeStage, disarmScanTimer]);

  // When tag is detected, look up filter details (API first, then cached identifier map)
  const lookupFilter = useCallback(async (tagId: string) => {
    setLookingUp(true);
    setFilterInfo(null);
    // 1. Try API
    try {
      const lookup = await apiClient.get<any>(`/api/assets/identifiers/lookup/${encodeURIComponent(tagId)}`);
      if (lookup?.asset) {
        setFilterInfo({
          name: lookup.asset.name || 'Unknown',
          parentName: lookup.asset.parent?.name || '—',
        });
        setLookingUp(false);
        return;
      }
    } catch { /* offline or network error — fall through */ }
    // 2. Try cached identifier map from IndexedDB
    try {
      const identifierMap = await getCachedData<Record<string, { filterId: string; filterName: string }>>('identifier-map');
      if (identifierMap) {
        const entry = identifierMap[tagId] || identifierMap[tagId.toUpperCase()] || identifierMap[tagId.toLowerCase()];
        if (entry) {
          // Look up parent (AHU) name from cached instances
          let parentName = '—';
          const filterInstance = instances.find((i: any) => i.id === entry.filterId);
          if (filterInstance?.parentId) {
            const parent = instances.find((i: any) => i.id === filterInstance.parentId);
            if (parent) parentName = parent.name;
          }
          setFilterInfo({ name: entry.filterName, parentName });
          setLookingUp(false);
          return;
        }
      }
    } catch { /* IndexedDB error — fall through */ }
    // 3. Try matching by filter name in cached instances
    const match = instances.find((i: any) => i.name?.toLowerCase() === tagId.toLowerCase());
    if (match) {
      let parentName = '—';
      if (match.parentId) {
        const parent = instances.find((i: any) => i.id === match.parentId);
        if (parent) parentName = parent.name;
      }
      setFilterInfo({ name: match.name, parentName });
      setLookingUp(false);
      return;
    }
    setFilterInfo(null);
    setLookingUp(false);
  }, [instances]);

  // Handle input — detect RFID burst (input stops for 300ms = one tag complete)
  const handleScanInput = useCallback((value: string) => {
    if (rfidDetected) return; // already have a tag, ignore

    onScanValueChange(value);
    onClearError();

    // After 300ms of no new input, tag is complete
    if (rfidTimerRef.current) clearTimeout(rfidTimerRef.current);
    rfidTimerRef.current = setTimeout(() => {
      // Upper-case + de-duplicate the reader burst — ONE rule for every scan path (lib/rfid-scan.ts).
      const tag = normalizeRfidScan(value);
      if (tag.length < 3) return;

      setRfidDetected(tag);
      onScanValueChange(tag);
      lookupFilter(tag);
    }, 300);
  }, [rfidDetected, onScanValueChange, onClearError, lookupFilter]);

  const handleContinue = () => {
    if (rfidDetected) {
      onAddToQueue(rfidDetected);
      // Reset local scanner state for next scan
      setRfidDetected(null);
      setFilterInfo(null);
      onScanValueChange('');
    }
  };

  const handleManualAdd = () => {
    if (scanValue.trim()) {
      disarmScanTimer();
      onAddToQueue(scanValue.trim());
      setRfidDetected(null);
      setFilterInfo(null);
      onScanValueChange('');
      // Back to the scan field, so the next tag is read there and not lost on
      // the Add button.
      scanInputRef.current?.focus();
    }
  };

  // The stage remark is mandatory (2026-12-01) and always on screen beside the
  // scan field. A tag read while the remarks box has focus is taken out of the
  // remark and scanned (lib/filter-ops/use-scan-burst-redirect.ts).
  const remarksNow = useRef(remarks);
  remarksNow.current = remarks;
  useScanBurstRedirect({
    boxRef: remarksBoxRef,
    getRemark: () => remarksNow.current,
    setRemark: onRemarksChange,
    onScan: handleScanInput,
    enabled: !!activeStage && step === 'scan',
  });
  const remarkOk = isRemarkValid(remarks);

  const handleRemove = () => {
    setRfidDetected(null);
    setFilterInfo(null);
    onScanValueChange('');
    onClearError();
  };

  if (!activeStage) return null;

  const wrapperClass = fullPage
    ? 'w-full'
    : 'fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4';
  const cardClass = fullPage
    ? 'bg-white border border-slate-200 rounded-2xl w-full max-w-2xl mx-auto overflow-hidden'
    : 'bg-white border border-slate-200 rounded-2xl w-full max-w-md overflow-hidden';

  return (
    <div className={wrapperClass} onClick={fullPage ? undefined : onClose}>
      <div className={cardClass} onClick={e => e.stopPropagation()}>
        <div className={`bg-gradient-to-r ${activeStage.color} px-6 py-4 flex items-center gap-3`}>
          <span className="text-3xl">{activeStage.icon}</span>
          <div>
            <h2 className="text-xl font-bold text-white">{activeStage.label}</h2>
            <p className="text-white/60 text-sm">
              {step === 'block' ? 'Step 1: Select Block' : selectedBlock ? `Block: ${selectedBlock.name}` : 'Scan filter to proceed'}
            </p>
          </div>
        </div>
        <div className="p-6 space-y-4">
          {step === 'block' && (
            <>
              <div className="text-sm text-slate-500 mb-2">Select the block:</div>
              <div className="space-y-2">
                {blocks.length === 0 && <div className="text-center py-6 text-slate-400">No blocks found</div>}
                {blocks.map((block: any) => (
                  <button key={block.id} onClick={() => onBlockSelect(block)}
                    className="w-full text-left px-4 py-4 bg-slate-100 hover:bg-slate-100 border-2 border-transparent hover:border-cyan-600 rounded-xl transition-all">
                    <div className="text-slate-800 font-semibold">{block.name}</div>
                    {block.attributes?.grade && <div className="text-xs text-slate-500 mt-0.5">{block.attributes.grade}</div>}
                  </button>
                ))}
              </div>
              <button onClick={onClose} className="w-full py-3 bg-slate-100 text-slate-600 rounded-xl mt-2">Cancel</button>
            </>
          )}
          {step === 'scan' && (
            <>
              {selectedBlock && (
                <div className="flex items-center gap-2 px-3 py-2 bg-cyan-50 border border-cyan-200 rounded-xl text-sm">
                  <span className="text-cyan-700">{selectedBlock.name}</span>
                  <button onClick={onChangeBlock} className="ml-auto text-xs text-cyan-600">Change</button>
                </div>
              )}

              {/* Tag detected — show filter info + Continue / Remove */}
              {rfidDetected ? (
                <div className="p-4 border-2 border-brand-300 bg-brand-50 rounded-xl space-y-3">
                  <div>
                    <p className="text-xs text-brand-600 font-medium">Tag Detected</p>
                    <p className="text-lg font-mono font-bold text-brand-800 mt-0.5">{rfidDetected}</p>
                  </div>

                  {/* Filter details from lookup */}
                  {lookingUp && (
                    <div className="flex items-center gap-2 text-xs text-slate-400">
                      <div className="w-3 h-3 border border-slate-300 border-t-transparent rounded-full animate-spin" />
                      Looking up filter...
                    </div>
                  )}
                  {filterInfo && (
                    <div className="bg-white rounded-lg p-3 border border-brand-200 space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="text-xs text-slate-500">Filter</span>
                        <span className="text-sm font-semibold text-slate-800">{filterInfo.name}</span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-xs text-slate-500">AHU</span>
                        <span className="text-sm font-medium text-slate-600">{filterInfo.parentName}</span>
                      </div>
                    </div>
                  )}
                  {!lookingUp && !filterInfo && (
                    <p className="text-xs text-amber-600">No filter found for this tag. You can still continue with manual lookup.</p>
                  )}

                  <div className="flex gap-3">
                    <button onClick={handleRemove}
                      className="flex-1 py-2.5 text-sm font-medium text-red-600 bg-white border border-red-200 rounded-xl hover:bg-red-50">
                      Remove
                    </button>
                    <button onClick={handleContinue} disabled={addingToQueue}
                      className="flex-1 py-2.5 text-sm font-medium text-white bg-green-600 rounded-xl hover:bg-green-700 disabled:opacity-50 flex items-center justify-center gap-2">
                      {addingToQueue ? (
                        <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      ) : (
                        <>
                          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" /></svg>
                          Add to Queue
                        </>
                      )}
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div>
                    <label className="text-sm font-medium text-slate-500 mb-1 block">Scan or Enter Filter Identifier</label>
                    <input type="text"
                      ref={scanInputRef}
                      className="w-full bg-slate-50 border-2 border-slate-300 rounded-xl px-4 py-4 text-slate-800 text-center font-mono text-xl placeholder:text-slate-300 focus:border-brand-600 outline-none"
                      placeholder="Scan tag or type filter name"
                      value={scanValue}
                      onChange={e => handleScanInput(e.target.value)}
                      data-rfid="true"
                      autoFocus
                      autoComplete="off"
                      spellCheck={false} />
                  </div>
                  <p className="text-xs text-slate-400 text-center">Hold RFID tag near reader, or type filter name and press Submit</p>
                </>
              )}

              {/* Remarks — mandatory (2026-12-01): one remark per scan, applied to
                  every filter in the batch. Shown while a tag is detected too. */}
              <div ref={remarksBoxRef}>
                <RemarksField
                  value={remarks}
                  onChange={onRemarksChange}
                  label="Remarks"
                  kind="remark"
                  className="mt-0"
                  testId="stage-remarks"
                  hint="Applied to every filter in this submit. Recorded in the audit trail."
                />
              </div>

              {error && <div className="px-4 py-3 bg-red-50 border border-red-200 rounded-xl text-sm text-red-700">{error}</div>}

              {/* Manual add to queue — only when no RFID tag detected */}
              {!rfidDetected && (
                <button onClick={handleManualAdd} disabled={addingToQueue || !scanValue.trim()}
                  className="w-full py-3 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl font-medium disabled:opacity-40 flex items-center justify-center gap-2 transition-colors">
                  {addingToQueue ? <div className="w-5 h-5 border-2 border-slate-500 border-t-transparent rounded-full animate-spin" /> :
                    <><svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 4v16m8-8H4" /></svg>Add to Queue</>}
                </button>
              )}

              {/* Queue display */}
              {queue.length > 0 && (
                <div className="border border-slate-200 rounded-xl overflow-hidden">
                  <div className="px-4 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-3">
                    <label className="flex items-center gap-2 text-xs font-semibold text-slate-600">
                      {selectedIds && onSelectAll && (
                        <input type="checkbox" className="w-4 h-4 accent-green-600"
                          checked={queue.length > 0 && queue.every(q => selectedIds.has(q.filterId))}
                          onChange={(e) => onSelectAll(e.target.checked)} title="Select all" />
                      )}
                      Queue ({queue.length}){selectedIds ? ` · ${queue.filter(q => selectedIds.has(q.filterId)).length} selected` : ''}
                    </label>
                    {/* Dry In multi-select (2026-09-04): ONE duration for every selected filter. */}
                    {activeStage?.key === 'DRY_IN' && onDryerDurationChange && (
                      <label className="flex items-center gap-2 text-xs text-slate-600">
                        Dryer duration for selected
                        <Select selectSize="sm" className="w-auto" value={dryerDuration} onChange={(e) => onDryerDurationChange(Number(e.target.value))}>
                          {[5, 10, 15, 30, 45, 60, 90, 120, 180, 240].map(m => <option key={m} value={m}>{m < 60 ? `${m} min` : `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}`}</option>)}
                        </Select>
                      </label>
                    )}
                  </div>
                  <div className="max-h-40 overflow-y-auto divide-y divide-slate-100">
                    {queue.map((item, idx) => (
                      <div key={item.filterId} className="px-4 py-2 flex items-center gap-2 text-sm">
                        {selectedIds && onToggleSelect && (
                          <input type="checkbox" className="w-4 h-4 accent-green-600" checked={selectedIds.has(item.filterId)} onChange={() => onToggleSelect(item.filterId)} />
                        )}
                        <span className="text-slate-400 text-xs w-5">{idx + 1}.</span>
                        <span className="flex-1 font-medium text-slate-700 truncate">{item.filterName}</span>
                        <button onClick={() => onRemoveFromQueue(item.filterId)}
                          className="text-red-500 hover:text-red-700 text-xs font-medium px-2 py-1 rounded hover:bg-red-50">
                          Remove
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Action buttons */}
              <div className="flex gap-3">
                <button onClick={onClose} className="flex-1 py-3 bg-slate-100 text-slate-600 rounded-xl">Close</button>
                <button onClick={onSubmitBatch} disabled={loading || queue.length === 0 || !remarkOk || (selectedIds ? queue.every(q => !selectedIds.has(q.filterId)) : false)}
                  title={remarkOk ? undefined : 'Enter the remarks first'}
                  className="flex-1 py-3 bg-green-600 text-white rounded-xl font-bold disabled:opacity-40 flex items-center justify-center gap-2 hover:bg-green-500 transition-colors">
                  {loading ? <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" /> :
                    <><svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" /></svg>Submit {selectedIds ? `Selected (${queue.filter(q => selectedIds.has(q.filterId)).length})` : `All (${queue.length})`}</>}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
