/**
 * Report label registry — the single source of truth for every configurable
 * report title, subtitle, and table column header. Consumed by BOTH:
 *   - the /config/report-labels admin page (renders an editor per report), and
 *   - each report page (on-screen table + PDF) via useReportLabels().
 *
 * The admin config (systemConfig key 'report-labels') stores only OVERRIDES;
 * resolveReportLabels() merges them over these defaults, so a blank config means
 * "use the built-in labels". Logo + company name are NOT here — they remain in
 * the Branding config and already render on every PDF + report header.
 */

export interface ReportColumnDef {
  /** Stable key the report code references (never changes). */
  key: string;
  /** Built-in label, used when the admin hasn't overridden it. */
  default: string;
}

export interface ReportDef {
  /** Stable report key (config + useReportLabels lookups). */
  key: string;
  /** Human name shown in the config editor. */
  name: string;
  /** Built-in report title / heading. */
  defaultTitle: string;
  /** Ordered configurable columns. */
  columns: ReportColumnDef[];
}

/** Per-report override the admin can set; all fields optional. */
export interface ReportLabelOverride {
  title?: string;
  /** Optional static subtitle. Blank ⇒ the report keeps its auto subtitle
   *  (period / totals). */
  subtitle?: string;
  columns?: Record<string, string>;
}
export type ReportLabelsConfig = Record<string, ReportLabelOverride>;

/** Resolved labels handed to a report. */
export interface ResolvedReportLabels {
  title: string;
  /** '' ⇒ caller should fall back to its auto-generated subtitle. */
  subtitle: string;
  /** colKey → label (override ?? default). */
  columns: Record<string, string>;
  /** Ordered label list for a quick PDF `head` array. */
  orderedLabels: (keys?: string[]) => string[];
}

export const REPORT_DEFS: ReportDef[] = [
  {
    key: 'audit-trail',
    name: 'Audit Trail',
    defaultTitle: 'Audit Trail',
    columns: [
      { key: 'timestamp', default: 'Timestamp' },
      { key: 'action', default: 'Action' },
      { key: 'user', default: 'User' },
      { key: 'role', default: 'Role' },
      { key: 'targetType', default: 'Target Type' },
      { key: 'description', default: 'Description' },
      // 2026-12-01: the row's reason column (every remark / reason typed in the app).
      { key: 'reason', default: 'Reason' },
      { key: 'ipAddress', default: 'IP Address' },
    ],
  },
  {
    key: 'cleaning-cycles',
    // OQ-15 (operator decision 2026-10-19): the sidebar item and permission
    // tree have called this page "Filter Cleaning Record" for months, but the
    // page heading + PDF/Excel title still said "Cleaning Cycles". A title
    // saved on Config -> Report Labels still overrides this default.
    name: 'Filter Cleaning Record',
    defaultTitle: 'Filter Cleaning Record',
    columns: [
      { key: 'sNo', default: 'S.No' },
      { key: 'filter', default: 'Filter' },
      { key: 'size', default: 'Filter Dimensions' },
      { key: 'airPressure', default: 'Air Pressure' },
      { key: 'roWater', default: 'RO Water' },
      { key: 'washIn', default: 'Wash In' },
      { key: 'washOut', default: 'Wash Out' },
      { key: 'washBy', default: 'Wash By' },
      // 'duration' now = the dryer duration the operator selected at DRY_IN
      // (cycle.dryerDurationMinutes), NOT the full cycle duration. Header text
      // is unchanged ("Duration") so admin overrides on this key still apply.
      { key: 'duration', default: 'Duration' },
      // 'dryIn' time now = when the operator submitted the dryer-duration
      // record (cycle.dryerStartedAt), not the temperature-submission time.
      { key: 'dryIn', default: 'Dry In' },
      { key: 'dryerTemp', default: 'Dryer Temp' },
      { key: 'dryOut', default: 'Dry Out' },
      { key: 'dryBy', default: 'Dry By' },
      { key: 'status', default: 'Status' },
      // 2026-12-01: the cycle's typed text. NOT part of the 14-column PDF grid
      // (CC_COL_KEYS): the screen and the Excel append them, the PDF prints them
      // as a second table (CC_REMARK_KEYS in lib/cleaning-cycle-report.ts).
      { key: 'justification', default: 'Justification' },
      { key: 'terminationReason', default: 'Termination Reason' },
      { key: 'stageRemarks', default: 'Stage Remarks' },
    ],
  },
  {
    key: 'manual-status-updates',
    name: 'Manual Status Updates',
    defaultTitle: 'Manual Status Updates',
    columns: [
      { key: 'sNo', default: 'S.No' },
      { key: 'filter', default: 'Filter' },
      { key: 'statusChange', default: 'Status Change' },
      { key: 'dateTime', default: 'Date & Time' },
      { key: 'updatedBy', default: 'Updated By' },
      { key: 'remarks', default: 'Remarks' },
    ],
  },
  {
    key: 'filter-traceability',
    name: 'Filter Traceability',
    defaultTitle: 'Filter Traceability',
    columns: [
      { key: 'code', default: 'Code' },
      { key: 'reason', default: 'Reason' },
      { key: 'status', default: 'Status' },
      { key: 'started', default: 'Started' },
      { key: 'completed', default: 'Completed' },
      // 2026-12-01: start justification + why the cycle ended.
      { key: 'justification', default: 'Justification' },
      { key: 'termination', default: 'Termination Reason' },
      { key: 'lateEntry', default: 'Entered Late' },
      { key: 'seq', default: '#' },
    ],
  },
  {
    key: 'rfid-track-record',
    name: 'RFID Track Record',
    defaultTitle: 'RFID Track Record',
    columns: [
      { key: 'sNo', default: 'S.No' },
      { key: 'dateTime', default: 'Date & Time' },
      { key: 'event', default: 'Event' },
      { key: 'rfid', default: 'RFID Number' },
      { key: 'filter', default: 'Filter' },
      { key: 'ahu', default: 'AHU' },
      { key: 'user', default: 'User' },
      { key: 'reason', default: 'Reason' },
    ],
  },
  {
    key: 'replacement-list',
    name: 'Replacement List',
    defaultTitle: 'Filter Replacement List',
    columns: [
      { key: 'sNo', default: 'S.No' },
      // 2026-12-01: the AHU / Block the screen shows, now in the export too.
      { key: 'ahu', default: 'AHU / Block' },
      { key: 'oldFilter', default: 'Old Filter ID' },
      { key: 'newFilter', default: 'New Filter ID' },
      { key: 'replacedOn', default: 'Replaced On' },
      { key: 'performedBy', default: 'Performed By' },
      { key: 'remarks', default: 'Remarks' },
    ],
  },
  {
    key: 'retirement-list',
    name: 'Retirement List',
    defaultTitle: 'Filter Retirement List',
    columns: [
      { key: 'sNo', default: 'S.No' },
      // 2026-12-01: AHU / Block and Retired vs Replaced, on the export too.
      { key: 'ahu', default: 'AHU / Block' },
      { key: 'filter', default: 'Filter' },
      { key: 'set', default: 'Set' },
      { key: 'retiredOn', default: 'Retired On' },
      { key: 'retiredBy', default: 'Retired By' },
      { key: 'status', default: 'Status' },
      { key: 'remarks', default: 'Remarks' },
    ],
  },
  // 2026-12-01: the AHU ON / OFF and FCR request histories (routes/ahu-state, routes/fcr).
  {
    key: 'ahu-state-requests',
    name: 'AHU State Requests',
    defaultTitle: 'AHU ON / OFF Requests',
    columns: [
      { key: 'sNo', default: 'S.No' },
      { key: 'ahu', default: 'AHU' },
      { key: 'location', default: 'Block / Area' },
      { key: 'requestedState', default: 'Requested' },
      { key: 'status', default: 'Status' },
      { key: 'requestedBy', default: 'Requested By' },
      { key: 'requestedAt', default: 'Requested On' },
      { key: 'requestRemarks', default: 'Request Remarks' },
      // 2026-12-05: no approval step; the receiver switches the AHU (a site's own labels are kept).
      { key: 'decidedBy', default: 'Switched / Rejected By' },
      { key: 'decidedAt', default: 'Switched / Rejected On' },
      { key: 'decisionRemarks', default: 'Switch / Rejection Remarks' },
    ],
  },
  {
    key: 'fcr-requests',
    name: 'FCR Requests',
    defaultTitle: 'Filter Cleaning Requests (FCR)',
    columns: [
      { key: 'sNo', default: 'S.No' },
      { key: 'requestNumber', default: 'FCR No.' },
      { key: 'items', default: 'AHUs / Filters' },
      // 2026-12-05: an FCR is open at once (no acknowledgement): Status is Open /
      // Done / Rejected; the decision is a rejection (or, for a request from
      // before that day, its acknowledgement).
      { key: 'progress', default: 'Cleaning' },
      { key: 'status', default: 'Status' },
      { key: 'requestedBy', default: 'Requested By' },
      { key: 'requestedAt', default: 'Requested On' },
      { key: 'requestRemarks', default: 'Request Remarks' },
      { key: 'decidedBy', default: 'Decided By' },
      { key: 'decidedAt', default: 'Decided On' },
      { key: 'decisionRemarks', default: 'Decision Remarks' },
    ],
  },
  {
    key: 'quality-notifications',
    name: 'Quality Notifications (QNN)',
    defaultTitle: 'Quality Notifications',
    columns: [
      { key: 'sNo', default: 'S.No' },
      { key: 'qnn', default: 'QNN' },
      { key: 'action', default: 'Action' },
      { key: 'ahu', default: 'AHU' },
      { key: 'message', default: 'Message' },
      { key: 'by', default: 'By' },
      { key: 'dateTime', default: 'Date & Time' },
    ],
  },
];

const DEF_BY_KEY = new Map(REPORT_DEFS.map((d) => [d.key, d]));

/** Merge an admin override over the built-in defaults for one report. */
export function resolveReportLabels(
  reportKey: string,
  config: ReportLabelsConfig | undefined,
): ResolvedReportLabels {
  const def = DEF_BY_KEY.get(reportKey);
  const override = config?.[reportKey] ?? {};
  const columns: Record<string, string> = {};
  for (const c of def?.columns ?? []) {
    columns[c.key] = override.columns?.[c.key]?.trim() || c.default;
  }
  return {
    title: override.title?.trim() || def?.defaultTitle || reportKey,
    subtitle: override.subtitle?.trim() || '',
    columns,
    orderedLabels: (keys?: string[]) => {
      const order = keys ?? (def?.columns ?? []).map((c) => c.key);
      return order.map((k) => columns[k] ?? k);
    },
  };
}
