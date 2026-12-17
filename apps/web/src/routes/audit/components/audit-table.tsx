import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table';
import { formatActionLabel, diffAuditValues, isRedacted, redactionDetail, canRedactRecord, AUDIT_META_ACTIONS, type AuditValueFormat } from '../audit-helpers';

type SortField = 'timestamp' | 'action' | 'userId' | 'userRole';

// Actions that mean "a record's fields were edited" — for these the summary
// ("… updated") doesn't say WHAT changed, so we show the inline old -> new diff.
// Self-descriptive status/workflow actions (account unlock/lock, enable/disable,
// status/lifecycle changes, retire/replace, cycle steps, approvals) are NOT
// listed: their summary line already tells the whole story, so no field diff.
const FIELD_DIFF_ACTIONS = new Set([
  'ASSET_UPDATED',
  'ASSET_TEMPLATE_UPDATED',
  'USER_UPDATED',
  'ROLE_UPDATED',
  'PROFILE_UPDATED',
  'CONFIG_CHANGED',
  'EQUIPMENT_GROUP_UPDATED',
  'UPDATED',
  'EDITED',
]);

interface AuditTableProps {
  data: any;
  isLoading: boolean;
  // Gates the SELECTION column only (the checkboxes that feed bulk redact /
  // delete). Reading a record is NOT gated on it — the whole page already
  // requires AUDIT_READ, and the backend row-scopes what a reader may fetch.
  canDestroy: boolean;
  selectedIds: Set<string>;
  toggleSelect: (id: string) => void;
  toggleSelectAll: () => void;
  isAllSelected: boolean;
  sortBy: SortField;
  sortOrder: 'asc' | 'desc';
  toggleSort: (field: SortField) => void;
  formatDate: (value: string) => string;
  formatTime: (value: string) => string;
  /** Dates inside the inline old -> new changes, in the configured format (auditDateFormatter). */
  formatValue?: AuditValueFormat;
  getAuditSummary: (record: any, templates: Record<string, string>) => string;
  getAuditStatus: (action: string) => 'Success' | 'Fail';
  templates: Record<string, string>;
  ACTION_COLORS: Record<string, string>;
  onViewRecord: (record: any) => void;
  onDeleteRecord: (id: string) => void;
  // Per-row destructive affordances. `canRedact` shows the chain-preserving
  // redact button; `canHardDelete` shows the physical-delete button (breaks chain).
  canRedact?: boolean;
  canHardDelete?: boolean;
  /** SUPER_ADMIN row edit (2026-09-05) - PUT /api/audit/:id. Hidden on redacted and meta-audit rows, which the API refuses. */
  canEdit?: boolean;
  onEditRecord?: (record: any) => void;
  onHardDeleteRecord?: (id: string) => void;
}

export function AuditTable({
  data,
  isLoading,
  canDestroy,
  selectedIds,
  toggleSelect,
  toggleSelectAll,
  isAllSelected,
  sortBy,
  sortOrder,
  toggleSort,
  formatDate,
  formatTime,
  formatValue,
  getAuditSummary,
  getAuditStatus,
  templates,
  ACTION_COLORS,
  onViewRecord,
  onDeleteRecord,
  canRedact = true,
  canHardDelete = false,
  canEdit = false,
  onEditRecord,
  onHardDeleteRecord,
}: AuditTableProps) {
  // Timestamp, Description, Reason, Action, Performed By, Status, Details — plus
  // the selection checkbox when the viewer can destroy. Counted rather than
  // hardcoded; the previous literals (8 / 5) over-spanned the empty state.
  const columnCount = 7 + (canDestroy ? 1 : 0);
  return (
    <Card className="border-slate-200/60 shadow-soft overflow-hidden">
      <CardContent className="p-0">
        {isLoading ? (
          <div className="p-12 text-center">
            <svg className="w-8 h-8 animate-spin mx-auto mb-3 text-brand-600" fill="none" viewBox="0 0 24 24">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"></path>
            </svg>
            <p className="text-slate-500">Loading audit records...</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  {canDestroy && (
                    <TableHead className="w-10">
                      <input
                        type="checkbox"
                        aria-label="Select all audit records on this page"
                        checked={isAllSelected}
                        onChange={toggleSelectAll}
                        className="w-4 h-4 rounded border-slate-300 text-brand-700 focus:ring-brand-600/15"
                      />
                    </TableHead>
                  )}
                  <TableHead>
                    <button onClick={() => toggleSort('timestamp')} className="flex items-center gap-1.5 font-semibold text-slate-600 hover:text-brand-700 transition-colors group">
                      Timestamp
                      <span className={`transition-colors ${sortBy === 'timestamp' ? 'text-brand-700' : 'text-slate-300 group-hover:text-slate-400'}`}>
                        {sortBy === 'timestamp' ? (sortOrder === 'asc' ? '\u2191' : '\u2193') : '\u2195'}
                      </span>
                    </button>
                  </TableHead>
                  <TableHead className="font-semibold text-slate-600">Description</TableHead>
                  {/* The row's own reason COLUMN, for every action (2026-12-01:
                      every remark / reason typed in the app lands there). Shown
                      verbatim — a system sentence on older rows reads as written. */}
                  <TableHead className="font-semibold text-slate-600">Reason</TableHead>
                  <TableHead>
                    <button onClick={() => toggleSort('action')} className="flex items-center gap-1.5 font-semibold text-slate-600 hover:text-brand-700 transition-colors group">
                      Action
                      <span className={`transition-colors ${sortBy === 'action' ? 'text-brand-700' : 'text-slate-300 group-hover:text-slate-400'}`}>
                        {sortBy === 'action' ? (sortOrder === 'asc' ? '\u2191' : '\u2193') : '\u2195'}
                      </span>
                    </button>
                  </TableHead>
                  <TableHead>
                    <button onClick={() => toggleSort('userId')} className="flex items-center gap-1.5 font-semibold text-slate-600 hover:text-brand-700 transition-colors group">
                      Performed By
                      <span className={`transition-colors ${sortBy === 'userId' ? 'text-brand-700' : 'text-slate-300 group-hover:text-slate-400'}`}>
                        {sortBy === 'userId' ? (sortOrder === 'asc' ? '\u2191' : '\u2193') : '\u2195'}
                      </span>
                    </button>
                  </TableHead>
                  <TableHead className="font-semibold text-slate-600">Status</TableHead>
                  {/* Always shown: opening a record is a READ, available to anyone
                      who can see the trail. Only the buttons inside are gated. */}
                  <TableHead className="font-semibold text-slate-600 text-right whitespace-nowrap">Details</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data?.data?.map((record: any) => {
                  const status = getAuditStatus(record.action);
                  const redacted = isRedacted(record);
                  return (
                  <TableRow key={record.id} className={`hover:bg-slate-50/50 transition-colors ${canDestroy && selectedIds.has(record.id) ? 'bg-red-50/40' : ''}`}>
                    {canDestroy && (
                      <TableCell className="w-10">
                        <input
                          type="checkbox"
                          aria-label={`Select audit record: ${formatActionLabel(record.action, record.afterValue, record.beforeValue)}, ${formatDate(record.timestamp)} ${formatTime(record.timestamp)}`}
                          checked={selectedIds.has(record.id)}
                          onChange={() => toggleSelect(record.id)}
                          className="w-4 h-4 rounded border-slate-300 text-brand-700 focus:ring-brand-600/15 cursor-pointer"
                        />
                      </TableCell>
                    )}
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <div className="p-1.5 rounded-lg bg-slate-100">
                          <svg className="w-3.5 h-3.5 text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                          </svg>
                        </div>
                        <div>
                          <p className="text-sm font-medium text-slate-800">
                            {formatDate(record.timestamp)}
                          </p>
                          <p className="text-xs text-slate-500">
                            {formatTime(record.timestamp)}
                          </p>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell>
                      {(() => {
                        const desc = getAuditSummary(record, templates);
                        // 2026-09-02: budget raised 70 -> 180 and the text allowed
                        // to wrap to two lines. At 70 characters the admin-request
                        // summaries were cut mid-attribution — an approval reads
                        // ~115 chars before its outcome clause, so the approver and
                        // the "no action taken" reason were only reachable by
                        // hovering. Attribution an auditor has to hover for is
                        // attribution they will miss. Two lines keeps row height
                        // bounded; anything longer still gets the hover popup.
                        // 230 is roughly what the two clamped lines actually hold
                        // at desktop width, so the JS cut lands where the space
                        // runs out instead of before it. Below that the text was
                        // being trimmed while the row still had room — a rejection
                        // would read "reason: Supervisor role..." with the rest
                        // only on hover. Longer than this still gets the popup;
                        // line-clamp-2 keeps row height fixed either way.
                        const isTruncated = desc.length > 230;
                        const shown = isTruncated ? desc.slice(0, 227) + '...' : desc;
                        // Inline field changes (old -> new) shown directly in the
                        // description for edits, so operators see WHAT changed
                        // without opening the detail popup. Only when both before
                        // and after exist (a real edit) — creates/deletes skip it.
                        const changes = FIELD_DIFF_ACTIONS.has(record.action) && record.beforeValue && record.afterValue
                          ? diffAuditValues(record.beforeValue, record.afterValue, formatValue)
                          : [];
                        // AHU context for records that don't name a record in the
                        // summary (e.g. PM schedule review/approve/upload) — surface
                        // the AHU(s) captured in afterValue so operators see which
                        // AHUs the action covered.
                        const av = record.afterValue || {};
                        const ahus: string[] = av.ahuName
                          ? [av.ahuName]
                          : Array.isArray(av.ahuNames) ? av.ahuNames.filter(Boolean) : [];
                        // Styled hover popup for truncated descriptions.
                        // The native `title` tooltip is OS-themed and slow
                        // (~1s delay on most platforms); the custom popup
                        // fires immediately and uses the app's color scheme.
                        return (
                          <div className="min-w-[15rem]">
                            {/* A redacted row's payload was masked, so the summary
                                below is built from an empty before/after and reads
                                like an ordinary record. Say so, and name the
                                redactor + reason — that visibility is the whole
                                reason redaction exists instead of deletion. */}
                            {redacted && (
                              <div className="mb-1.5 flex items-start gap-1.5 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2 py-1">
                                <svg className="w-3.5 h-3.5 shrink-0 mt-px" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21" />
                                </svg>
                                <span className="break-words">
                                  <span className="font-semibold">Payload redacted</span>
                                  {' by '}{redactionDetail(record).by}
                                  {': '}{redactionDetail(record).reason}
                                </span>
                              </div>
                            )}
                            <span className="relative inline-block group">
                              <span className="text-sm text-slate-700 cursor-default line-clamp-2">
                                {shown}
                              </span>
                              {isTruncated && (
                                <span
                                  className="pointer-events-none absolute left-0 bottom-full mb-2 z-50 hidden group-hover:block w-[28rem] max-w-[36rem] bg-white text-slate-800 text-xs leading-snug rounded-lg border border-slate-200 shadow-xl px-3 py-2 whitespace-normal break-words"
                                  role="tooltip"
                                >
                                  {desc}
                                </span>
                              )}
                            </span>
                            {changes.length > 0 && (
                              <div className="mt-1.5 space-y-1 border-l-2 border-slate-200 pl-2.5">
                                {changes.map((c) => (
                                  <div key={c.field} className="text-xs flex items-center gap-1.5 flex-wrap">
                                    <span className="font-medium text-slate-500">{c.field}:</span>
                                    <span className="text-red-600 line-through break-all">{c.from}</span>
                                    <span className="text-slate-400">&rarr;</span>
                                    <span className="text-green-700 font-medium break-all">{c.to}</span>
                                  </div>
                                ))}
                              </div>
                            )}
                            {ahus.length > 0 && (
                              <div className="mt-1 text-xs">
                                <span className="font-medium text-slate-500">AHU{ahus.length > 1 ? 's' : ''}:</span>{' '}
                                <span className="text-slate-700 break-all">{ahus.join(', ')}</span>
                              </div>
                            )}
                          </div>
                        );
                      })()}
                    </TableCell>
                    <TableCell className="align-top">
                      {/* Wrapped in full, never cut: a tablet has no hover, so a
                          title-only remainder would be unreachable there. */}
                      {record.reason?.trim()
                        ? <p className="min-w-[10rem] max-w-[22rem] text-sm text-slate-700 whitespace-pre-wrap break-words" data-testid="audit-reason">{record.reason}</p>
                        : <span className="text-xs text-slate-300">—</span>}
                    </TableCell>
                    <TableCell>
                      <span
                        className={`inline-flex px-2.5 py-1 rounded-lg text-xs font-medium border ${ACTION_COLORS[record.action] || 'bg-slate-100 text-slate-700 border-slate-200'}`}
                        title={record.action}
                      >
                        {formatActionLabel(record.action, record.afterValue, record.beforeValue)}
                      </span>
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <div className="w-7 h-7 rounded-full bg-slate-200 flex items-center justify-center text-xs font-semibold text-slate-600">
                          {record.userId?.charAt(0)?.toUpperCase() || '?'}
                        </div>
                        <span className="text-sm font-medium text-slate-700">{record.userId}</span>
                      </div>
                    </TableCell>
                    <TableCell>
                      {status === 'Success' ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-green-100 text-green-700 border border-green-200">
                          <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 20 20">
                            <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
                          </svg>
                          Success
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-red-100 text-red-700 border border-red-200">
                          <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 20 20">
                            <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
                          </svg>
                          Fail
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="text-right whitespace-nowrap">
                      <div className="flex items-center justify-end gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => onViewRecord(record)}
                          title="View record details"
                          className="text-brand-700 hover:text-brand-700 hover:bg-slate-50"
                        >
                          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                          </svg>
                        </Button>
                        {/* Rows that record a previous change to the audit trail: the API
                            refuses to edit them (409 META_AUDIT_IMMUTABLE). */}
                        {canEdit && onEditRecord && !redacted && !AUDIT_META_ACTIONS.has(record.action) && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => onEditRecord(record)}
                            title="Edit record (Super Admin - rewrites this audit row; Verify Chain checks it against the record of the edit)"
                            className="text-amber-600 hover:text-amber-700 hover:bg-amber-50"
                          >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                            </svg>
                          </Button>
                        )}
                        {/* Already-redacted rows drop the redact button: the payload
                            is gone, and a second click cost a prompt + a reauth
                            round-trip only to 409 ALREADY_REDACTED. So does every record
                            of an audit-trail change: the API refuses it (409 META_AUDIT_IMMUTABLE).
                            Hard-delete stays available — a redacted row can still be removed. */}
                        {canRedact && canRedactRecord(record) && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => onDeleteRecord(record.id)}
                            title="Redact record (mask contents, keep hash chain)"
                            className="text-amber-600 hover:text-amber-700 hover:bg-amber-50"
                          >
                            {/* eye-off — redaction */}
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21" />
                            </svg>
                          </Button>
                        )}
                        {canHardDelete && onHardDeleteRecord && (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => onHardDeleteRecord(record.id)}
                            title="Delete permanently (removes the row; a Super Admin's deletion keeps a full copy in its record)"
                            className="text-red-500 hover:text-red-700 hover:bg-red-50"
                          >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                            </svg>
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                  );
                })}
                {(!data?.data || data.data.length === 0) && (
                  <TableRow>
                    <TableCell colSpan={columnCount} className="text-center py-12">
                      <div className="p-4 rounded-2xl bg-slate-100 inline-block mb-4">
                        <svg className="w-8 h-8 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                        </svg>
                      </div>
                      <p className="text-slate-600 font-medium">No audit records found</p>
                      <p className="text-sm text-slate-400 mt-1">Try adjusting your filters</p>
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
