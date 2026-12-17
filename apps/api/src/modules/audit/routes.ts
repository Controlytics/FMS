import { type FastifyInstance } from 'fastify';
import { prisma } from '../../lib/prisma.js';
import { verifyAuditChecksum } from '../../lib/hash-chain.js';
import { auditVisibilityScope } from '../../lib/audit-visibility.js';
import { auditLog, lockAuditChain } from '../../lib/audit.js';
import { auditQuerySchema, REPORT_EXPORT_ACTIONS, hasEffectivePermission } from '@digilog/shared';
import { getRolePerms } from '../../plugins/rbac.js';
import { errorResponses } from '../../lib/error-schemas.js';
import { verifyAuditChain } from '../../lib/audit-verify.js';
import { evidenceFor, redactionSnapshot, isRedactionMetaAction, deletedRowCopy, type RawAuditRow } from '../../lib/audit-redaction.js';
import { loadAuditChangeIndex, verifyRowWithRecords, assertAuditRowUnchanged } from '../../lib/audit-recorded-changes.js';

/**
 * Why one row may not be redacted, or null. Applied BEFORE the signature
 * (D03-09) and again to the row locked inside the transaction (P1).
 */
function redactRefusal(action: unknown, redactedAt: unknown): AppError | null {
  // A record of a change to the audit trail (edit, delete, redact) is not
  // rewritable - a redaction record is the only evidence for the row it masked,
  // a deletion record the only copy of the row it deleted.
  if (isRedactionMetaAction(action as string | null | undefined)) {
    return new AppError(409, 'META_AUDIT_IMMUTABLE', 'This row records a previous change to the audit trail and cannot itself be redacted.');
  }
  if (redactedAt) return new AppError(409, 'ALREADY_REDACTED', 'Record was already redacted');
  return null;
}

/** The bulk form of redactRefusal: any meta row refuses the batch; nothing left to redact refuses it too. */
function bulkRedactRefusal(rows: ReadonlyArray<{ action?: unknown; redacted_at?: unknown }>): AppError | null {
  if (rows.some((r) => isRedactionMetaAction(r.action as string | null | undefined))) {
    return new AppError(409, 'META_AUDIT_IMMUTABLE', 'The selection includes a row that records a previous change to the audit trail; such rows cannot themselves be redacted.');
  }
  if (!rows.some((r) => r.redacted_at == null)) return new AppError(409, 'ALREADY_REDACTED_OR_MISSING', 'No matching un-redacted records');
  return null;
}
import { AppError } from '../../lib/errors.js';
import { rangeStartOrThrow, rangeEndOrThrow } from '../../lib/date-range-guard.js';
import { cappedCount, cappedTotalPages, type CappedTotal } from '../../lib/capped-count.js';
import { isPiecedPage, pagePieceRows, sendPiecedPage } from '../../lib/page-pieces.js';
import { enforceReauth, enforceReauthAlways } from '../../lib/reauth-check.js';
import { checkReportCopyTarget, detectReportFormat, withReportCopyUpload, saveReportCopy, auditReportCopy, REPORT_COPY_MAX_PARTS } from '../../lib/report-copy.js';

/** An export id (a REPORT_GENERATED row id) is a uuid. */
const EXPORT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** How long after signing an export its file may still be copied to the server. */
const REPORT_COPY_TICKET_MS = 15 * 60 * 1000;
import { requireRemark, remarkSchemaProp } from '../../lib/remarks.js';

/**
 * The reason an audit row is edited, redacted or deleted (2026-12-01): a change
 * reason, at least 5 characters AFTER trimming, at most 500. The schema keeps
 * only the upper bound - AJV counts spaces, so five spaces used to pass a
 * `minLength: 5` - and `auditChangeReason` is the one rule, applied before the
 * row lookup and the re-auth gate (D03-09), giving one error code.
 */
const AUDIT_REASON_MAX = 500;
const AUDIT_REASON_SCHEMA = remarkSchemaProp('Why the audit row is changed. At least 5 characters after trimming.', AUDIT_REASON_MAX);
const auditChangeReason = (value: unknown): string =>
  requireRemark(value, { kind: 'changeReason', label: 'A reason', max: AUDIT_REASON_MAX });
import { entryLabel as replacementEntryLabel } from '../replacement-schedule/workflow.js';
import { canSeeQnn } from '../pm-schedules/qnn.js';

// 2026-10-17 load test (operator decision): the dashboard card asks for the
// audit total every 30 s per user, and COUNT(*) over 7.4 M rows took 1.8–2.0 s
// every time. Identical filters reuse the count for 60 s. The total may lag by up
// to a minute; the rows returned never do (only the count is cached).
//
// 2026-10-22 (operator decision, "10,000+"): even the cached exact count cost
// 68–73 s cold on the first request of each new filter. The list now counts up to
// LIST_TOTAL_CAP (lib/capped-count.ts); `exactTotal=true` (exports) counts exactly.
const AUDIT_COUNT_TTL_MS = 60_000;
const auditCountCache = new Map<string, { total: CappedTotal; at: number }>();

/**
 * One row of GET /api/audit. ONE schema for both deliveries (DB-06, 2026-12-10): the
 * route's response schema, and the serializer of a page sent in pieces
 * (lib/page-pieces.ts), so the two can never send a row differently.
 */
const AUDIT_LIST_ITEM_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    userId: { type: 'string', nullable: true },
    // 2026-09-05: the Audit Trail page's SUPER_ADMIN edit prefills
    // the performer from it (PUT /:id edits userName, not userId).
    userName: { type: 'string', nullable: true },
    userRole: { type: 'string', nullable: true },
    action: { type: 'string' },
    targetType: { type: 'string', nullable: true },
    targetId: { type: 'string', nullable: true },
    beforeValue: { type: 'object', additionalProperties: true, nullable: true },
    afterValue: { type: 'object', additionalProperties: true, nullable: true },
    reason: { type: 'string', nullable: true },
    signatureMeaning: { type: 'string', nullable: true },
    // 2026-09-25: id of the REAUTH_SUCCESS row (the e-signature) this
    // row was written under; null for unsigned actions.
    signatureAuditId: { type: 'string', nullable: true },
    ipAddress: { type: 'string', nullable: true },
    timestamp: { type: 'string', format: 'date-time' },
    integrityValid: { type: 'boolean', description: 'Whether the checksum integrity verification passed' },
    // 2026-10-23: the Audit Record Detail window renders a row of THIS
    // list and shows its checksum; without the key here Fastify
    // stripped it and the box was always empty. GET /:id already
    // returns it to the same readers.
    checksum: { type: 'string', nullable: true, description: 'SHA-256 / HMAC checksum of the row (hash chain)' },
    // Redaction stamps. The handler already spread these off the row,
    // but Fastify strips any field absent from this schema — so the
    // frontend received none of them and rendered a redacted §11
    // record as an ordinary one. Redaction is the VISIBLE,
    // chain-preserving alternative to deletion; invisible, it does
    // neither job. Must stay in sync with the redact handler below.
    redactedAt: { type: 'string', format: 'date-time', nullable: true, description: 'Set when the payload was redacted (chain link preserved)' },
    redactedBy: { type: 'string', nullable: true, description: 'User id of the redactor' },
    redactedByName: { type: 'string', nullable: true, description: 'Resolved username of the redactor (read-time enrichment; falls back to the raw id)' },
    redactionReason: { type: 'string', nullable: true, description: 'Operator-supplied reason for the redaction' },
  },
} as const;

/**
 * The Audit Trail list's ORDER BY: the chosen column, then a TOTAL order
 * (2026-12-02). Sorting by timestamp / action / userId / userRole alone ties
 * (rows written in the same millisecond, every row of one action or role), and
 * Postgres returns tied rows in no fixed order, so LIMIT/OFFSET paging - the page
 * AND the export, which reads it 200 rows at a time - could repeat a row on two
 * pages and skip another.
 *   chain_position - the order the rows were written (BIGSERIAL, indexed): among
 *     rows of one timestamp the trail reads in the order of its own chain;
 *   id - the primary key, last: chain_position is not declared UNIQUE and is
 *     nullable, so it alone cannot promise a total order.
 * Same direction as the chosen column. EXPLAIN on the default sort (2026-12-02,
 * worker clone): the timestamp index still drives it, with an Incremental Sort
 * over the presorted timestamp - no full sort, no plan change.
 */
export function auditListOrderBy(field: string, dir: 'asc' | 'desc'): Array<Record<string, 'asc' | 'desc'>> {
  return [{ [field]: dir }, { chainPosition: dir }, { id: dir }];
}
async function cachedAuditCount(where: unknown, exact: boolean, cacheKey: unknown = where): Promise<CappedTotal> {
  const key = `${exact ? 'exact' : 'capped'}:${JSON.stringify(cacheKey)}`;
  const hit = auditCountCache.get(key);
  if (hit && Date.now() - hit.at < AUDIT_COUNT_TTL_MS) return hit.total;
  // The EXACT count (exports) - 6.3 s for 10 months, 7.8 s and 3.6 GB read at one
  // year - runs UNDER the database time limits (DB-05, security audit 2026-12-10).
  // It was lifted from 2026-12-02, so ten requests at once could hold the whole
  // connection pool with no end. Past the statement limit it answers 503
  // QUERY_TIMEOUT: narrow the date range. Only an Audit Trail exporter may ask
  // for it (the list handler refuses everyone else).
  const total = exact
    ? { total: await prisma.auditTrail.count({ where: where as any }), totalCapped: false }
    // orderBy: P-4 (2026-12-03) - see lib/capped-count.ts. Without it Prisma orders the capped subquery
    // by the uuid `id`, and Postgres walked the primary key in random order: 115,377 pages read, 2.6-13 s,
    // for the first view of one month; by timestamp it reads 646 pages, 86 ms. A count does not depend on
    // the order.
    : await cappedCount((take) => prisma.auditTrail.count({ where: where as any, take, orderBy: { timestamp: 'desc' } }));
  if (auditCountCache.size >= 200) auditCountCache.clear();
  auditCountCache.set(key, { total, at: Date.now() });
  return total;
}

/**
 * Audit Trail search over what a row SAYS, not only its key columns (functional
 * test, 2026-10-22). A filter / AHU / person name lives in the stored payload
 * (afterValue / beforeValue: name, filterName, ahuName, username, ... about 30
 * keys) or in user_name, so searching "QA03-F1" found nothing although the row's
 * description names it.
 *
 * One scan, bounded: every STRING VALUE of after_value / before_value (never a
 * key - "name" must not match every row), case-insensitive and literal (jsonpath
 * like_regex flag "q": no pattern semantics), only inside a requested date range
 * of at most VALUE_SEARCH_MAX_DAYS (below), newest first, at most PAYLOAD_SEARCH_CAP row ids, cached briefly so an export
 * paging through the same search does not rescan per page. The ids join the
 * column matches as one more OR branch, so the visibility scope and every other
 * filter still apply. A redacted row has no payload, so search cannot expose
 * what a redaction masked. Names that exist only through read-time enrichment
 * (rows that stored just an id) are not in the row and are not searched.
 */
const PAYLOAD_SEARCH_CAP = 10_000;
/**
 * The value match runs only inside a date range of at most this many days
 * (measured 2026-10-22 on digilog_perf, one year = 7,407,366 rows: no range =
 * a 37 s whole-table scan; 30 days = 2.6 s through the timestamp index). The
 * column match (user, user name, action, target, role) still covers all time.
 * The list response says which applied (`valueSearch`), and the page says so.
 */
export const VALUE_SEARCH_MAX_DAYS = 31;
const PAYLOAD_SEARCH_TTL_MS = 30_000;
const payloadSearchCache = new Map<string, { ids: string[]; at: number }>();

async function payloadSearchIds(term: string, from?: Date, to?: Date): Promise<string[]> {
  const key = `${term}|${from?.toISOString() ?? ''}|${to?.toISOString() ?? ''}`;
  const hit = payloadSearchCache.get(key);
  if (hit && Date.now() - hit.at < PAYLOAD_SEARCH_TTL_MS) return hit.ids;
  // JSON string escaping is valid jsonpath string-literal escaping; the whole
  // path is a bound parameter, never spliced into the SQL.
  const path = `$.** ? (@.type() == "string" && @ like_regex ${JSON.stringify(term)} flag "iq")`;
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM audit_trail
    WHERE (jsonb_path_exists(after_value, ${path}::jsonpath) OR jsonb_path_exists(before_value, ${path}::jsonpath))
      AND timestamp >= ${from ?? new Date(0)} AND timestamp <= ${to ?? new Date('9999-12-31T23:59:59.999Z')}
    ORDER BY chain_position DESC NULLS LAST
    LIMIT ${PAYLOAD_SEARCH_CAP}
  `;
  const ids = rows.map((r) => r.id);
  if (payloadSearchCache.size >= 50) payloadSearchCache.clear();
  payloadSearchCache.set(key, { ids, at: Date.now() });
  return ids;
}

/** Report names the web app records on export - the only values report-export-log accepts. */
/**
 * Permissions (any one) a role needs before it may log - and so perform - an
 * export of that report. Empty = any authenticated user.
 *
 * QA Phase 4, P4-02 (2026-10-21): these were the reports' READ permissions, so
 * the dedicated export toggles (Audit Trail, Filters, Retirement List,
 * Replacement List, the cleaning reports) only hid the button: an ADMIN without
 * AUDIT_EXPORT got 200 here. Each entry is now the SAME gate the page's Export
 * button checks (PERMISSION_TREE `<page>.export` node, read via useCan). Reports
 * whose Export button has no gate of its own keep the page's read gate.
 * Quality Notifications is not here: it has no permission at all (see
 * REPORT_EXPORT_ROLE_RULES). Locked by e2e/report-export-gates.test.ts against the tree.
 */
const REPORT_EXPORT_GATES: Record<string, string[]> = {
  'Audit Trail': ['AUDIT_EXPORT'],                                  // audit.export
  'Cleaning Cycle Detail': ['REPORT_EXPORT', 'REPORT_GENERATE'],    // timeline.tsx canExportPdf
  'Cleaning Lifecycle': ['REPORT_EXPORT', 'REPORT_GENERATE'],       // lifecycle.export
  'Cleaning Record': ['REPORT_EXPORT', 'REPORT_GENERATE'],          // cleaning_record.export
  'Deviations': ['PM_READ', 'PM_APPROVE'],
  'Filters': ['FILTER_LIST_EXPORT'],                                // filters.export
  'PM Schedule': ['PM_READ', 'PM_CREATE', 'PM_UPDATE', 'PM_DELETE', 'PM_APPROVE', 'PM_EXECUTE'],
  'RFID Track Record': ['ASSET_VIEW', 'ASSET_READ', 'FILTER_RFID_MANAGE'],
  'Replacement List': ['REPLACEMENT_LIST_EXPORT'],                  // replacement_list.export
  'Replacement Schedule': ['REPLACEMENT_SCHEDULE_VIEW', 'REPLACEMENT_SCHEDULE_UPLOAD', 'REPLACEMENT_SCHEDULE_REVIEW', 'REPLACEMENT_SCHEDULE_APPROVE'],
  'Retirement List': ['RETIREMENT_LIST_EXPORT'],                    // retirement_list.export
  // 2026-12-01 (AHU ON / OFF + FCR): the request histories export from their
  // pages, which any holder of the page's view permission sees.
  'AHU State Requests': ['AHU_STATE_VIEW', 'AHU_STATE_REQUEST', 'AHU_STATE_APPROVE'],
  'FCR Requests': ['FCR_VIEW', 'FCR_REQUEST', 'FCR_APPROVE'],
};

/**
 * Reports whose page is gated by a ROLE rule rather than a permission: the export
 * uses the very same predicate as the page's data route, never a copy.
 *
 * D04-01 (deliverable 04, 2026-10-22): Quality Notifications is visible to the
 * roles in config `qnn-notifications.visibleRoles` (+ SUPER_ADMIN), checked by
 * canSeeQnn on GET /api/pm-schedules/qnn. Its export was gated on PM_READ, so a
 * role refused the page (OPERATOR) could log an export, and a role shown the
 * page but without PM_READ could not.
 */
const REPORT_EXPORT_ROLE_RULES: Record<string, (role?: string | null) => Promise<boolean>> = {
  'Quality Notifications': canSeeQnn,
};

export const REPORT_EXPORT_NAMES = [
  'Audit Trail', 'Cleaning Cycle Detail', 'Cleaning Lifecycle', 'Cleaning Record', 'Deviations',
  'Filters', 'PM Schedule', 'Quality Notifications', 'RFID Track Record', 'Replacement List',
  'Replacement Schedule', 'Retirement List', 'AHU State Requests', 'FCR Requests',
] as const;

/**
 * Audit list rows as the page shows them: stored row + read-time enrichment
 * (names the row only refers to by id) + integrityValid. One piece of a pieced
 * page or a whole ordinary page (DB-06, 2026-12-10). `changeIndexOnce` is
 * read at most once per request.
 */
async function toAuditListRows(
  records: any[],
  changeIndexOnce: () => ReturnType<typeof loadAuditChangeIndex>,
): Promise<Record<string, unknown>[]> {
  // 2026-05-20 enrichment fix: many older audit rows stored only IDs in
  // afterValue (e.g. CYCLE_STARTED had {cycleCode, cleaningReasonKey,
  // filterId} but no filterName). The audit-templates substitution on the
  // FE looks for `name` / `filterName` / `equipmentName` and falls through
  // to "" when none are present — so the rendered row reads
  //   `cycle started for filter "" with reason "FILTER" by 101114`
  // Backfilling stored payloads is impossible without a chain-breaking
  // UPDATE. Instead, enrich at read time by batch-looking up filters and
  // cycles that the audit row references, then attaching `_enriched`
  // fields to afterValue (NOT modifying the original — the checksum still
  // verifies). FE merges these in for rendering.
  // Common shapes for asset-instance ID across audit row variants:
  //   - afterValue.filterId           (cycle-write events)
  //   - afterValue.assetId            (identifier service)
  //   - afterValue.assetInstanceId    (legacy)
  //   - afterValue.entityId           (legacy + some queries)
  //   - targetId when targetType='filter' OR 'asset_instance'
  const filterIds = new Set<string>();
  const cycleIds = new Set<string>();
  const pmEntryIds = new Set<string>();
  // Replacement-schedule workflow rows (reviewed/approved/rejected/resubmitted/
  // modified) written before the 2026-07-18 descriptor fix stored only the
  // comment/remarks in afterValue — no AHU/filter name. Resolve the entry at
  // read time (same non-destructive pattern as the PM rows above).
  const replEntryIds = new Set<string>();
  // redacted_by stores a user UUID. Same read-time enrichment idea as the
  // filter names above: an inspector needs a username, not a UUID. The
  // redactor may since have been hard-deleted (user delete is physical), so
  // the render falls back to the raw id rather than dropping the attribution.
  const redactorIds = new Set<string>();
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  for (const r of records as any[]) {
    const af = (r.afterValue ?? {}) as Record<string, unknown>;
    const bf = (r.beforeValue ?? {}) as Record<string, unknown>;
    if (typeof r.redactedBy === 'string' && UUID_RE.test(r.redactedBy)) redactorIds.add(r.redactedBy);
    for (const key of ['filterId', 'assetId', 'assetInstanceId', 'entityId']) {
      const v = af[key] || bf[key];
      if (typeof v === 'string' && UUID_RE.test(v)) filterIds.add(v);
    }
    if (typeof r.targetId === 'string' && UUID_RE.test(r.targetId)) {
      if (r.targetType === 'filter' || r.targetType === 'asset_instance') {
        filterIds.add(r.targetId);
      }
      if (r.targetType === 'cleaning_cycle') cycleIds.add(r.targetId);
      // PM schedule entry rows (reviewed/approved/rejected): rows written
      // before AHU capture lack afterValue.ahuName. Resolve the AHU at read
      // time via the entry's schedule (entityId = AHU asset instance) — the
      // stored row is never modified (checksum still verifies vs. the original).
      if (r.targetType === 'pm_schedule_entry' && !af.ahuName) pmEntryIds.add(r.targetId);
      if (r.targetType === 'replacement_schedule_entry' && !af.name) replEntryIds.add(r.targetId);
    }
  }
  // Resolve PM entries -> their schedule's AHU id, and fold those AHU ids into
  // the asset-instance name lookup below so we get the AHU's display name.
  const pmEntries = pmEntryIds.size > 0
    ? await prisma.pmScheduleEntry.findMany({
        where: { id: { in: Array.from(pmEntryIds) } },
        select: { id: true, schedule: { select: { entityId: true } } },
      })
    : [];
  const ahuIdByPmEntry = new Map<string, string>();
  for (const e of pmEntries) {
    if (e.schedule?.entityId) { ahuIdByPmEntry.set(e.id, e.schedule.entityId); filterIds.add(e.schedule.entityId); }
  }
  // Replacement entries carry ahuName/filterSize/filterMicron/qty directly
  // (no join needed). Build the same titled descriptor the workflow now writes.
  const replEntries = replEntryIds.size > 0
    ? await prisma.replacementScheduleEntry.findMany({
        where: { id: { in: Array.from(replEntryIds) } },
        select: { id: true, ahuName: true, filterSize: true, filterMicron: true, qty: true },
      })
    : [];
  const replEntryById = new Map(replEntries.map((e) => [e.id, e]));
  const [filters, cycles] = await Promise.all([
    filterIds.size > 0
      ? prisma.assetInstance.findMany({
          where: { id: { in: Array.from(filterIds) } },
          select: { id: true, name: true },
        })
      : Promise.resolve([] as Array<{ id: string; name: string }>),
    cycleIds.size > 0
      ? prisma.cleaningCycle.findMany({
          where: { id: { in: Array.from(cycleIds) } },
          select: { id: true, cycleCode: true, filterId: true, cleaningReasonLabel: true },
        })
      : Promise.resolve([] as Array<{ id: string; cycleCode: string; filterId: string; cleaningReasonLabel: string | null }>),
  ]);
  const filterNameById = new Map(filters.map((f) => [f.id, f.name]));
  const cycleById = new Map(cycles.map((c) => [c.id, c]));
  const redactors = redactorIds.size > 0
    ? await prisma.user.findMany({ where: { id: { in: Array.from(redactorIds) } }, select: { id: true, username: true } })
    : [];
  const redactorNameById = new Map(redactors.map((u) => [u.id, u.username]));
  // Second-pass filter lookup for cycles → their referenced filterIds
  const extraFilterIds = new Set<string>();
  for (const c of cycles) if (c.filterId && !filterNameById.has(c.filterId)) extraFilterIds.add(c.filterId);
  if (extraFilterIds.size > 0) {
    const extra = await prisma.assetInstance.findMany({
      where: { id: { in: Array.from(extraFilterIds) } },
      select: { id: true, name: true },
    });
    for (const f of extra) filterNameById.set(f.id, f.name);
  }

  // A redacted row's integrity is judged against its redaction record (P1,
  // 2026-10-22), and a row that does not verify as it is against the records
  // of a Super Admin's edits (WAPT-10, 2026-12-16). Verify against the ORIGINAL
  // stored afterValue, not the enriched copy below. The change records are read
  // once for the request, and only when a row of the page needs them.
  let changeIndex = records.some((r: any) => r.redactedAt != null) ? await changeIndexOnce() : null;
  const plainValid = records.map((record: any) => verifyAuditChecksum(
    record,
    changeIndex && record.redactedAt != null ? evidenceFor(changeIndex.redactions, record.id, record.chainPosition) : null,
  ));
  if (plainValid.some((v) => !v)) changeIndex ??= await changeIndexOnce();
  const integrityValid = plainValid.map((ok, i) =>
    ok || verifyRowWithRecords(records[i], records[i].id, records[i].chainPosition, changeIndex).valid);
  const data = records.map((record: any, i: number) => {
    const af = (record.afterValue ?? {}) as Record<string, unknown>;
    const bf = (record.beforeValue ?? {}) as Record<string, unknown>;
    const enriched: Record<string, unknown> = { ...af };

    // Any of the common ID-keys map to the same asset_instances row;
    // stamp filterName on the enriched payload so the FE's targetName
    // resolver (after.name || filterName || ...) picks it up.
    const fid = (af.filterId as string)
      || (bf.filterId as string)
      || (af.assetId as string)
      || (bf.assetId as string)
      || (af.assetInstanceId as string)
      || (bf.assetInstanceId as string)
      || (af.entityId as string)
      || (bf.entityId as string)
      || ((record.targetType === 'filter' || record.targetType === 'asset_instance')
          ? record.targetId
          : null);
    if (fid && filterNameById.has(fid)) {
      enriched.filterName = enriched.filterName ?? filterNameById.get(fid);
    }
    if (record.targetType === 'cleaning_cycle' && typeof record.targetId === 'string') {
      const c = cycleById.get(record.targetId);
      if (c) {
        if (c.filterId && filterNameById.has(c.filterId)) {
          enriched.filterName = enriched.filterName ?? filterNameById.get(c.filterId);
        }
        if (c.cleaningReasonLabel) {
          enriched.cleaningReasonLabel = enriched.cleaningReasonLabel ?? c.cleaningReasonLabel;
        }
        if (c.cycleCode) {
          enriched.cycleCode = enriched.cycleCode ?? c.cycleCode;
        }
      }
    }
    // Old PM review/approve rows: resolve AHU name from the entry's schedule.
    if (record.targetType === 'pm_schedule_entry' && !enriched.ahuName) {
      const ahuId = ahuIdByPmEntry.get(record.targetId);
      if (ahuId && filterNameById.has(ahuId)) enriched.ahuName = filterNameById.get(ahuId);
    }
    // Old replacement-schedule rows: stamp the titled descriptor into `name`
    // (fills {targetName} in the summary) plus the structured fields (so the
    // detail modal itemizes them). Only when the entry still exists.
    if (record.targetType === 'replacement_schedule_entry' && !enriched.name) {
      const e = replEntryById.get(record.targetId);
      if (e) {
        enriched.name = replacementEntryLabel(e);
        enriched.ahuName = enriched.ahuName ?? e.ahuName;
        enriched.filterSize = enriched.filterSize ?? e.filterSize;
        enriched.filterMicron = enriched.filterMicron ?? e.filterMicron;
        enriched.qty = enriched.qty ?? e.qty;
      }
    }

    return {
      ...record,
      // Redactor username for display; null when the row isn't redacted, the
      // raw id when the redactor's account no longer exists.
      redactedByName: record.redactedBy
        ? (redactorNameById.get(record.redactedBy) ?? record.redactedBy)
        : null,
      // Override afterValue with enriched fields so the FE template
      // substitution picks them up without any FE-side fetches. Original
      // checksum is computed against ORIGINAL afterValue — recompute
      // verification against THAT, not the enriched copy.
      afterValue: enriched,
      // Judged above on the ORIGINAL stored row (record.afterValue), not the
      // enriched copy AND not `af` (= `?? {}`, which would canonicalize a null
      // afterValue to '{}' instead of 'null' → false mismatch).
      integrityValid: integrityValid[i],
    };
  });
  return data;
}

export default async function auditRoutes(app: FastifyInstance) {
  // GET /api/audit — query audit trail (requires AUDIT_READ permission)
  app.get('/', {
    preHandler: [app.requirePermission('AUDIT_READ')],
    schema: {
      tags: ['Audit'],
      summary: 'Query audit trail',
      description: 'Retrieve paginated audit trail records with optional filtering by date period, user, action, and target type.',
      querystring: {
        type: 'object',
        properties: {
          page: { type: 'integer', minimum: 1, default: 1, description: 'Page number' },
          limit: { type: 'integer', minimum: 1, default: 20, description: 'Records per page (no cap - operator decision 2026-09-04)' },
          period: { type: 'string', enum: ['today', 'week', 'month', 'quarter', 'year', 'all'], description: 'Predefined date period filter' },
          startDate: { type: 'string', description: 'Start date for custom range (ISO 8601)' },
          endDate: { type: 'string', description: 'End date for custom range (ISO 8601)' },
          search: { type: 'string', description: 'Search across userId, action, targetType, and targetId fields' },
          userId: { type: 'string', description: 'Filter by user ID' },
          action: { type: 'string', description: 'Filter by audit action type' },
          targetType: { type: 'string', description: 'Filter by target entity type' },
          targetId: { type: 'string', description: 'Filter by target entity ID' },
          exactTotal: { type: 'boolean', description: 'Count the total exactly instead of stopping at 10,000 (exports). Only for a role that can export the Audit Trail (AUDIT_EXPORT; else 403 EXACT_TOTAL_EXPORT_ONLY). Runs under the statement time limit: 503 QUERY_TIMEOUT on a very large range.' },
          sortBy: { type: 'string', enum: ['timestamp', 'action', 'userId', 'userRole'], default: 'timestamp', description: 'Field to sort by' },
          sortOrder: { type: 'string', enum: ['asc', 'desc'], default: 'desc', description: 'Sort direction' },
        },
      },
      response: {
        200: {
          type: 'object',
          properties: {
            data: {
              type: 'array',
              items: AUDIT_LIST_ITEM_SCHEMA,
            },
            total: { type: 'integer' },
            totalCapped: { type: 'boolean', description: 'true = more than `total` records match ("10,000+"); page on until a short page' },
            valueSearch: { type: 'string', enum: ['applied', 'skipped'], description: 'With a search: were names inside the records matched too? Only within a date range of at most valueSearchMaxDays; otherwise user / action / target / role only' },
            valueSearchMaxDays: { type: 'integer' },
            page: { type: 'integer' },
            limit: { type: 'integer' },
            totalPages: { type: 'integer' },
          },
        },
        ...errorResponses,
      },
    },
  }, async (req, reply) => {
    const query = auditQuerySchema.parse(req.query);
    const exactTotal = (req.query as { exactTotal?: boolean }).exactTotal === true;
    // DB-05 (security audit 2026-12-10): the exact count is part of an export,
    // so only a role that may export the Audit Trail asks for it - the same gate
    // as its Export button (audit.export) and POST /report-export-log.
    if (exactTotal && req.user.role !== 'SUPER_ADMIN' && !hasEffectivePermission(await getRolePerms(req.user.role), 'AUDIT_EXPORT')) {
      throw new AppError(403, 'EXACT_TOTAL_EXPORT_ONLY', 'Only a role that can export the Audit Trail can ask for the exact record count.');
    }
    const where: Record<string, unknown> = {
      AND: [
        // A SUPER_ADMIN viewer sees everything — a complete 21 CFR §11 audit
        // trail, including their own login/logout. Lower roles are scoped by
        // `auditVisibilityScope`: no SUPER_ADMIN-authored rows, and no
        // super-admin-console actions whoever wrote them. One definition,
        // shared with the detail/delete reads below and with /api/debug/traces.
        ...(auditVisibilityScope(req.user.role) ? [auditVisibilityScope(req.user.role)!] : []),
      ],
    };

    // Date filtering by period
    if (query.period && query.period !== 'all') {
      const now = new Date();
      let startDate: Date;

      switch (query.period) {
        case 'today':
          startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
          break;
        case 'week':
          startDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
          break;
        case 'month':
          startDate = new Date(now.getFullYear(), now.getMonth(), 1);
          break;
        case 'quarter':
          startDate = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
          break;
        case 'year':
          startDate = new Date(now.getFullYear(), 0, 1);
          break;
        default:
          startDate = new Date(0);
      }

      where.timestamp = { gte: startDate };
    } else if (query.startDate || query.endDate) {
      where.timestamp = {};
      // A bare date is the local day at both ends (lib/date-range-guard.ts): a bare
      // end used to be that day's midnight, so "to = today" listed nothing from
      // today, and a bare start UTC midnight.
      if (query.startDate) (where.timestamp as Record<string, unknown>).gte = rangeStartOrThrow(query.startDate, 'startDate');
      if (query.endDate) (where.timestamp as Record<string, unknown>).lte = rangeEndOrThrow(query.endDate, 'endDate');
    }
    let valueSearch: 'applied' | 'skipped' | undefined;
    if (query.search) {
      const term = query.search;
      const range = where.timestamp as { gte?: Date; lte?: Date } | undefined;
      // Names inside the records are matched only within a bounded range
      // (VALUE_SEARCH_MAX_DAYS); a period chip sets only its start (to = now).
      const spanMs = range?.gte ? (range.lte ?? new Date()).getTime() - range.gte.getTime() : Infinity;
      valueSearch = spanMs <= VALUE_SEARCH_MAX_DAYS * 86_400_000 ? 'applied' : 'skipped';
      const payloadIds = valueSearch === 'applied' ? await payloadSearchIds(term, range?.gte, range?.lte) : [];
      where.OR = [
        { userId: { contains: term, mode: 'insensitive' } },
        { userName: { contains: term, mode: 'insensitive' } },
        { action: { contains: term, mode: 'insensitive' } },
        { targetType: { contains: term, mode: 'insensitive' } },
        { targetId: { contains: term, mode: 'insensitive' } },
        { userRole: { contains: term, mode: 'insensitive' } },
        // The typed reason / remarks (2026-12-01): every one the app asks for is
        // written to this column, and the Audit Trail shows it as its own column.
        { reason: { contains: term, mode: 'insensitive' } },
        // Names in the stored payload (see payloadSearchIds).
        ...(payloadIds.length > 0 ? [{ id: { in: payloadIds } }] : []),
      ];
    }
    if (query.userId) where.userId = query.userId;
    if (query.action) where.action = query.action;
    if (query.targetType) where.targetType = query.targetType;
    if (query.targetId) where.targetId = query.targetId;

    const sortField = (req.query as any).sortBy || 'timestamp';
    const sortDir = (req.query as any).sortOrder || 'desc';
    const validSortFields = ['timestamp', 'action', 'userId', 'userRole'];
    const orderByField = validSortFields.includes(sortField) ? sortField : 'timestamp';
    const orderByDir = sortDir === 'asc' ? 'asc' : 'desc';

    // No page-size cap (operator decision 2026-09-04). A page larger than one piece
    // is read and sent in pieces (DB-06, below), so its size no longer decides the
    // memory the API process needs.
    const effectiveLimit = Math.max(query.limit ?? 20, 1); // no page-size cap (operator decision 2026-09-04)

    const orderBy = auditListOrderBy(orderByField, orderByDir);
    const offset = (query.page - 1) * effectiveLimit;
    const count = () => cachedAuditCount(where, exactTotal,
      query.search ? { ...where, OR: undefined, search: query.search } : where);
    let changeIndexP: ReturnType<typeof loadAuditChangeIndex> | null = null;
    const changeIndexOnce = () => (changeIndexP ??= loadAuditChangeIndex());
    const totals = (counted: CappedTotal, rowsOnPage: number) => ({
      total: counted.total,
      totalCapped: counted.totalCapped,
      page: query.page,
      limit: effectiveLimit,
      totalPages: cappedTotalPages(counted, query.page, effectiveLimit, rowsOnPage),
      ...(valueSearch ? { valueSearch, valueSearchMaxDays: VALUE_SEARCH_MAX_DAYS } : {}),
    });

    // DB-06 (2026-12-10, DECISIONS #62; operator: "Send in pieces, no cap"): a page
    // larger than one piece is read and sent 1,000 rows at a time, so a huge
    // `limit` never holds the whole page in memory (lib/page-pieces.ts). The
    // first piece and the count are read before anything is sent.
    if (isPiecedPage(effectiveLimit)) {
      const firstTake = pagePieceRows();
      const [first, counted] = await Promise.all([
        prisma.auditTrail.findMany({ where: where as any, orderBy, skip: offset, take: firstTake }),
        count(),
      ]);
      const serialize = reply.compileSerializationSchema(AUDIT_LIST_ITEM_SCHEMA);
      return sendPiecedPage(reply, {
        first,
        firstTake,
        limit: effectiveLimit,
        next: (last, take) => prisma.auditTrail.findMany({ where: where as any, orderBy, cursor: { id: last.id }, skip: 1, take }),
        render: async (rows) => (await toAuditListRows(rows, changeIndexOnce)).map((row) => serialize(row)),
        tail: (sent) => totals(counted, sent),
      });
    }

    const [records, counted] = await Promise.all([
      prisma.auditTrail.findMany({ where: where as any, orderBy, skip: offset, take: effectiveLimit }),
      count(),
    ]);
    return { data: await toAuditListRows(records, changeIndexOnce), ...totals(counted, records.length) };
  });

  // GET /api/audit/:id — detail (requires AUDIT_READ permission)
  app.get('/:id', {
    preHandler: [app.requirePermission('AUDIT_READ')],
    schema: {
      tags: ['Audit'],
      summary: 'Get audit record by ID',
      description: 'Retrieve a single audit trail record with full details including before/after values.',
      params: {
        type: 'object',
        required: ['id'],
        properties: {
          id: { type: 'string', format: 'uuid', description: 'Audit record ID' },
        },
      },
      response: {
        200: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            userId: { type: 'string' },
            userRole: { type: 'string' },
            action: { type: 'string' },
            targetType: { type: 'string', nullable: true },
            targetId: { type: 'string', nullable: true },
            beforeValue: { type: 'object', additionalProperties: true, nullable: true },
            afterValue: { type: 'object', additionalProperties: true, nullable: true },
            reason: { type: 'string', nullable: true },
            ipAddress: { type: 'string', nullable: true },
            userAgent: { type: 'string', nullable: true },
            sessionId: { type: 'string', nullable: true },
            checksum: { type: 'string' },
            signatureMeaning: { type: 'string', nullable: true },
            signatureAuditId: { type: 'string', nullable: true },
            previousChecksum: { type: 'string', nullable: true },
            timestamp: { type: 'string', format: 'date-time' },
            integrityValid: { type: 'boolean', description: 'Whether the checksum integrity verification passed' },
            // See the list route: absent from the schema means stripped from the
            // response, however faithfully the handler spreads the row.
            redactedAt: { type: 'string', format: 'date-time', nullable: true, description: 'Set when the payload was redacted (chain link preserved)' },
            redactedBy: { type: 'string', nullable: true, description: 'User id of the redactor' },
            redactedByName: { type: 'string', nullable: true, description: 'Resolved username of the redactor (read-time enrichment; falls back to the raw id)' },
            redactionReason: { type: 'string', nullable: true, description: 'Operator-supplied reason for the redaction' },
          },
        },
        ...errorResponses,
      },
    },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    // Mirror the list policy exactly, so a non-SUPER_ADMIN who knows a UUID
    // cannot pull directly what the list refuses to show them.
    const record = await prisma.auditTrail.findFirst({
      where: {
        id,
        ...(auditVisibilityScope(req.user.role) ?? {}),
      },
    });
    if (!record) return reply.code(404).send({ error: 'Audit record not found' });
    // Resolve the redactor id → username, as the list route does. redacted_by is
    // a varchar, so guard the shape before handing it to a uuid column — a
    // non-uuid value would make findUnique throw rather than just miss.
    const DETAIL_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const redactor = record.redactedBy && DETAIL_UUID_RE.test(record.redactedBy)
      ? await prisma.user.findUnique({ where: { id: record.redactedBy }, select: { username: true } })
      : null;
    // A redacted row is valid only against its redaction record (P1, 2026-10-22);
    // a row a Super Admin edited, against the record of the edit (WAPT-10).
    const changeIndex = record.redactedAt != null ? await loadAuditChangeIndex() : null;
    const redaction = changeIndex ? evidenceFor(changeIndex.redactions, record.id, record.chainPosition) : null;
    const integrityValid = verifyAuditChecksum(record, redaction)
      || verifyRowWithRecords(record, record.id, record.chainPosition, changeIndex ?? await loadAuditChangeIndex()).valid;
    return {
      ...record,
      redactedByName: record.redactedBy ? (redactor?.username ?? record.redactedBy) : null,
      integrityValid,
    };
  });

  // POST /api/audit/report-export-log — record ANY report download/generation
  // (audit trail, filters, PM schedule, cleaning records, etc.) as an auditable
  // 21 CFR §11 event. These exports are client-side (jsPDF / Excel over fetched
  // rows), so this is the ONLY place the download is captured. The frontend calls
  // this BEFORE saving the file and blocks the download if it fails (fail-closed),
  // so a successful download is always logged.
  //
  // Auth-only (no specific permission): any authenticated user may record their
  // own report generation — the per-report export permission is already enforced
  // by that report's own view/export gate + data endpoints. The write only
  // attributes a REPORT_GENERATED row to the caller.
  // Audit 2026-09-04 (Low #2): `reportType` used to be free text, so any caller
  // could plant an arbitrary report name in the §11 trail. It is now the fixed
  // list of report names the web app sends (lib/report-export-log.ts callers).
  // Add a name here when a new report page gets an export.
  app.post('/report-export-log', {
    schema: {
      tags: ['Audit'],
      summary: 'Record a report download/generation as an auditable event',
      description: 'Writes a REPORT_GENERATED audit row capturing who generated which report, the format, the record count, and any active filters.',
      body: {
        type: 'object',
        required: ['reportType', 'format', 'recordCount'],
        properties: {
          reportType: { type: 'string', enum: REPORT_EXPORT_NAMES, description: 'Human report name, e.g. "Audit Trail", "Filters", "PM Schedule"' },
          format: { type: 'string', enum: ['PDF', 'Excel'] },
          recordCount: { type: 'integer', minimum: 0 },
          period: { type: 'string' },
          search: { type: 'string' },
          startDate: { type: 'string' },
          endDate: { type: 'string' },
          // 2026-10-22: every filter that produced the export, label -> value, as
          // the operator saw it (block / area / AHU / filter / status / search ...).
          // Flat and bounded: it is written into a permanent audit row.
          filters: {
            type: 'object',
            maxProperties: 40,
            additionalProperties: {
              // Text only (and lists of text): the body is type-coerced, so a
              // number/boolean branch would silently turn "5" or "true" into another
              // type. String first, or the array branch would wrap every value in a list.
              anyOf: [
                { type: 'string', maxLength: 500 },
                { type: 'array', maxItems: 100, items: { type: 'string', maxLength: 500 } },
              ],
            },
          },
        },
      },
      response: {
        200: { type: 'object', properties: { success: { type: 'boolean' }, exportId: { type: 'string', description: 'The ticket for POST /api/audit/report-copy (the REPORT_GENERATED row id).' } }, additionalProperties: false },
        ...errorResponses,
      },
    },
  }, async (req, reply) => {
    // Audit 2026-09-24 (api #13): the route had no permission gate, so any role
    // could write a REPORT_GENERATED row for any report — including ones it
    // cannot read. Each report is gated on the permission its Export button
    // requires (REPORT_EXPORT_GATES above, P4-02) - or, for a page gated by a
    // role rule, by that same rule (REPORT_EXPORT_ROLE_RULES, D04-01).
    const reportName = (req.body as { reportType: string }).reportType;
    const refuse = () => reply.code(403).send({ error: 'FORBIDDEN', message: `You cannot export the ${reportName} report.` });
    const roleRule = REPORT_EXPORT_ROLE_RULES[reportName];
    if (roleRule) {
      // The page's own rule, SUPER_ADMIN included (canSeeQnn admits it).
      if (!(await roleRule(req.user.role))) return refuse();
    } else {
      const required = REPORT_EXPORT_GATES[reportName];
      if (req.user.role !== 'SUPER_ADMIN' && required && required.length > 0) {
        const perms = await getRolePerms(req.user.role);
        if (!required.some((p) => hasEffectivePermission(perms, p))) return refuse();
      }
    }
    const { ok: reauthOk } = await enforceReauth((REPORT_EXPORT_ACTIONS as Record<string, string>)[reportName] ?? 'EXPORT_AUDIT_TRAIL', req, reply);
    if (!reauthOk) return;
    const { reportType, format, recordCount, period, search, startDate, endDate, filters } =
      req.body as { reportType: string; format: string; recordCount: number; period?: string; search?: string; startDate?: string; endDate?: string; filters?: Record<string, string | string[]> };
    // The record names what produced the file (2026-10-22): an inspector reading
    // "Cleaning Record exported, 3 records" must be able to tell which 3.
    const filterSet = filters ?? {};
    const filterText = Object.entries(filterSet)
      .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : String(v)}`)
      .join('; ');
    // The row id is the ticket the browser sends back with the file it saved, so
    // the server keeps a copy of exactly this download (POST /report-copy, 2026-12-08).
    const exportId = await auditLog({
      userId: req.user.username, userRole: req.user.role,
      action: 'REPORT_GENERATED',
      // targetType carries the human report name so the audit template renders
      // "<reportType> report generated by <username>".
      targetType: reportType,
      afterValue: {
        reportType, format, recordCount,
        period: period ?? 'All Time',
        search: search ?? null,
        startDate: startDate ?? null,
        endDate: endDate ?? null,
        filters: filterSet,
      },
      reason: `Report generated: ${reportType} (${recordCount} record(s)) as ${format}; ${filterText ? `filters - ${filterText}` : 'no filters'}`,
      signatureMeaning: `${req.user.username} generated the ${reportType} report (${recordCount} record(s)) as ${format}`,
      ipAddress: req.ip, userAgent: req.headers['user-agent'], sessionId: req.user.sessionId,
    });
    return { success: true, exportId };
  });

  // POST /api/audit/report-copy — the server's copy of a report the user just
  // downloaded (operator 2026-12-08). Reports are built in the browser, so it sends
  // the bytes it saved, with the exportId report-export-log returned. The ticket
  // proves this user, in this session, signed this export minutes ago; the file
  // must be what that export was (PDF / Excel, by its bytes). Folder and name come
  // from the audit row, never from the client (lib/report-copy.ts). A failure here
  // never takes the file away from the user: the browser warns "Server copy not saved".
  app.post('/report-copy', {
    schema: {
      tags: ['Audit'],
      summary: 'Keep the server copy of a report download',
      description: 'multipart/form-data: `exportId` (the id `POST /report-export-log` returned), optional `part` (1-20, the n-th file of one export) and then the file. Written to REPORT_COPY_DIR\\<report type>\\, never overwritten, never deleted by FMS. 404 EXPORT_NOT_FOUND unless the export is this user\'s, in this session, at most 15 minutes old.',
      consumes: ['multipart/form-data'],
      response: {
        200: { type: 'object', properties: { saved: { type: 'boolean' }, file: { type: 'string' } }, additionalProperties: false },
        ...errorResponses,
      },
    },
  }, async (req) => withReportCopyUpload(req, async ({ fields, readBytes }) => {
    // INJ-02 (security audit 2026-12-10): everything that can refuse the copy is
    // checked from the fields sent BEFORE the file, and the file is read last. A
    // fake or expired ticket, a part already kept, a missing folder or a nearly
    // full drive now costs no memory: the upload is drained and dropped.
    const exportId = (fields.exportId ?? '').trim();
    if (!EXPORT_ID_RE.test(exportId)) throw new AppError(400, 'VALIDATION', 'exportId is missing or not an export id.');
    const part = fields.part ? Number(fields.part) : 1;
    if (!Number.isInteger(part) || part < 1 || part > REPORT_COPY_MAX_PARTS) {
      throw new AppError(400, 'VALIDATION', `part must be a whole number from 1 to ${REPORT_COPY_MAX_PARTS}.`);
    }
    const row = await prisma.auditTrail.findUnique({
      where: { id: exportId },
      select: { action: true, userId: true, sessionId: true, timestamp: true, targetType: true, afterValue: true },
    });
    // One answer for "no such row" and "not yours": the id names nobody else's export.
    if (!row || row.action !== 'REPORT_GENERATED' || row.userId !== req.user.username || row.sessionId !== req.user.sessionId || !row.targetType) {
      throw new AppError(404, 'EXPORT_NOT_FOUND', 'This download was not signed by you in this session.');
    }
    if (Date.now() - row.timestamp.getTime() > REPORT_COPY_TICKET_MS) {
      throw new AppError(410, 'EXPORT_TICKET_EXPIRED', 'This download was signed more than 15 minutes ago.');
    }
    const signedFormat = (row.afterValue as { format?: unknown } | null)?.format;
    if (signedFormat !== 'PDF' && signedFormat !== 'Excel') {
      throw new AppError(400, 'REPORT_COPY_FORMAT', `The file is not the ${String(signedFormat ?? 'report')} file this download signed.`);
    }
    const target = { reportType: row.targetType, format: signedFormat, username: req.user.username, at: row.timestamp, key: exportId, part } as const;
    await checkReportCopyTarget(target);
    const bytes = await readBytes();
    const format = detectReportFormat(bytes);
    if (!format || format !== signedFormat) {
      throw new AppError(400, 'REPORT_COPY_FORMAT', `The file is not the ${String(signedFormat ?? 'report')} file this download signed.`);
    }
    const saved = await saveReportCopy({ ...target, bytes });
    // AZ-06: the copy and its SHA-256 on an audit row bound to this export.
    await auditReportCopy(req, { reportType: row.targetType, targetId: exportId, saved, format: signedFormat, details: { exportId, part } });
    return { saved: true, file: saved.file };
  }));

  // DELETE /api/audit/:id — delete single audit record (SUPER_ADMIN only)
  // POST /api/audit/:id/redact — redact a single audit record (SUPER_ADMIN only).
  // Replaces DELETE per delta-audit §C1 / May 16 §1.2: physical deletion broke
  // the hash chain at the gap point. REDACT preserves checksum + chain link,
  // NULLs the beforeValue/afterValue payload, and stamps redactedAt/redactedBy.
  // verifyAuditChecksum() treats redactedAt != null rows as "valid (redacted)"
  // — chain integrity preserved, payload contents withheld.
  app.post('/:id/redact', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['Audit'],
      summary: 'Redact audit record',
      description: 'Redact the payload of a single audit trail record while preserving the chain link. SUPER_ADMIN only. Replaces the prior DELETE endpoint per 21 CFR §11.10(e).',
      params: {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'string', format: 'uuid', description: 'Audit record ID' } },
      },
      body: {
        type: 'object',
        required: ['reason'],
        properties: { reason: AUDIT_REASON_SCHEMA },
      },
      response: {
        200: { type: 'object', properties: { success: { type: 'boolean' }, redactedAt: { type: 'string' } } },
        ...errorResponses,
      },
    },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    // Trimmed: the SAME string goes to redaction_reason, the redaction record's
    // snapshot and the meta row, which verifyRedactedRow compares field by field.
    const reason = auditChangeReason((req.body as { reason?: unknown }).reason);

    // D03-09 / F-42 (2026-10-22): every refusal BEFORE the signature — a refused
    // request costs no password and leaves no REAUTH_* row.
    // The same rule is applied again to the row LOCKED inside the transaction.
    const record = await prisma.auditTrail.findUnique({ where: { id }, select: { id: true, action: true, redactedAt: true } });
    if (!record) return reply.code(404).send({ error: 'Audit record not found' });
    const refusal = redactRefusal(record.action, record.redactedAt);
    if (refusal) throw refusal;
    const { ok } = await enforceReauthAlways('REDACT_AUDIT_RECORD', req, reply);
    if (!ok) return;

    const now = new Date();
    await prisma.$transaction(async (tx) => {
      // F-24 (2026-12-02): the audit-chain lock FIRST, before any audit_trail row
      // lock - the order hard delete and edit use (chain lock, then the table).
      // Locking the row first and waiting for the chain lock in auditLog below let
      // a redact and a hard delete deadlock.
      await lockAuditChain(tx);
      // 2026-10-22 (security assessment P1): the record of this redaction is now
      // what a redacted row is VERIFIED against, so it is taken from the row
      // LOCKED inside this transaction - a concurrent redaction or edit cannot
      // slip between the read and the write, and two simultaneous redactions can
      // no longer both succeed and leave two conflicting records.
      const locked = (await tx.$queryRaw<RawAuditRow[]>`
        SELECT id, chain_position, timestamp, user_id, user_name, user_role, action, target_type, target_id,
               reason, ip_address, user_agent, session_id, signature_meaning, signature_audit_id,
               checksum, previous_checksum, checksum_version, redacted_at
        FROM audit_trail WHERE id = ${id}::uuid FOR UPDATE
      `)[0];
      if (!locked) throw new AppError(404, 'NOT_FOUND', 'Audit record not found');
      // A record of a change to the audit trail (edit, delete, redact) is not
      // rewritable - same five actions as the edit refusal: a redaction record is
      // the only evidence for the row it masked, a deletion record the only copy
      // of the row it deleted.
      const lockedRefusal = redactRefusal(locked.action, locked.redacted_at);
      if (lockedRefusal) throw lockedRefusal;
      const updated = await tx.$executeRaw`
        UPDATE audit_trail
        SET before_value = NULL,
            after_value = NULL,
            redacted_at = ${now},
            redacted_by = ${req.user.sub},
            redaction_reason = ${reason}
        WHERE id = ${id}::uuid AND redacted_at IS NULL
      `;
      if (updated !== 1) throw new AppError(409, 'ALREADY_REDACTED', 'Record was already redacted');
      // Meta-audit row records the redaction itself (same tx, so it cannot be
      // lost) - and every non-payload field of the row it masked, which is what
      // verifyRedactedRow checks the row against from now on.
      await auditLog({
        userId: req.user.username, userRole: req.user.role,
        action: 'AUDIT_RECORD_REDACTED',
        targetType: 'audit_trail', targetId: id,
        beforeValue: redactionSnapshot(locked, { redactedAt: now, redactedBy: req.user.sub, redactionReason: reason }),
        reason,
        signatureMeaning: `Audit record ${id} payload redacted; chain link preserved`,
        ipAddress: req.ip, sessionId: req.user.sessionId,
      }, tx);
    });

    return { success: true, redactedAt: now.toISOString() };
  });

  // POST /api/audit/bulk-redact — redact multiple audit records (SUPER_ADMIN only).
  app.post('/bulk-redact', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['Audit'],
      summary: 'Redact selected audit records',
      description: 'Redact the payloads of multiple audit trail records by ID. SUPER_ADMIN only. Replaces bulk-delete per 21 CFR §11.10(e).',
      body: {
        type: 'object',
        required: ['ids', 'reason'],
        properties: {
          ids: { type: 'array', items: { type: 'string', format: 'uuid' }, minItems: 1 },
          reason: AUDIT_REASON_SCHEMA,
        },
      },
      response: {
        200: { type: 'object', properties: { success: { type: 'boolean' }, count: { type: 'integer' }, redactedAt: { type: 'string' } } },
        ...errorResponses,
      },
    },
  }, async (req, reply) => {
    const { ids } = req.body as { ids: string[] };
    // Trimmed, and the same string everywhere it is written (see the single redact).
    const reason = auditChangeReason((req.body as { reason?: unknown }).reason);
    // D03-09 / F-42 (2026-10-22): every refusal BEFORE the signature — a refused
    // request costs no password and leaves no REAUTH_* row.
    // Same rule as on the LOCKED rows inside the transaction.
    const current = await prisma.auditTrail.findMany({ where: { id: { in: ids } }, select: { action: true, redactedAt: true } });
    const bulkRefusal = bulkRedactRefusal(current.map((r) => ({ action: r.action, redacted_at: r.redactedAt })));
    if (bulkRefusal) throw bulkRefusal;
    const { ok } = await enforceReauthAlways('BULK_REDACT_AUDIT_RECORDS', req, reply);
    if (!ok) return;

    const now = new Date();
    const result = await prisma.$transaction(async (tx) => {
      // F-24 (2026-12-02): chain lock first - see the single redact above.
      await lockAuditChain(tx);
      // Lock the requested rows, then decide (P1, 2026-10-22): see the single
      // redact above. The redacted_at filter ensures we never re-redact (which
      // would overwrite the prior redactor's name + reason).
      const locked = await tx.$queryRaw<RawAuditRow[]>`
        SELECT id, chain_position, timestamp, user_id, user_name, user_role, action, target_type, target_id,
               reason, ip_address, user_agent, session_id, signature_meaning, signature_audit_id,
               checksum, previous_checksum, checksum_version, redacted_at
        FROM audit_trail WHERE id = ANY(${ids}::uuid[])
        ORDER BY id -- one lock order for every caller: two overlapping bulk redactions cannot deadlock
        FOR UPDATE
      `;
      const lockedRefusal = bulkRedactRefusal(locked);
      if (lockedRefusal) throw lockedRefusal;
      const unredacted = locked.filter((r) => r.redacted_at == null);
      const matchedIds = unredacted.map((r) => r.id as string);
      const updated = await tx.$executeRaw`
        UPDATE audit_trail
        SET before_value = NULL,
            after_value = NULL,
            redacted_at = ${now},
            redacted_by = ${req.user.sub},
            redaction_reason = ${reason}
        WHERE id = ANY(${matchedIds}::uuid[]) AND redacted_at IS NULL
      `;
      await auditLog({
        userId: req.user.username, userRole: req.user.role,
        action: 'AUDIT_RECORDS_BULK_REDACTED',
        // targetId is varchar(255); joining UUIDs overflowed at 7+ records
        // (37n-1 > 255) and Postgres raised 22001 inside the transaction, so
        // the whole bulk op rolled back with a 500. The full id list already
        // lives in the unbounded JSONB beforeValue.records below.
        targetType: 'audit_trail', targetId: undefined,
        // Each entry is the full record a redacted row is verified against.
        beforeValue: { recordCount: unredacted.length, records: unredacted.map((r) =>
          redactionSnapshot(r, { redactedAt: now, redactedBy: req.user.sub, redactionReason: reason })) },
        reason,
        signatureMeaning: `${unredacted.length} audit record payloads redacted; chain links preserved`,
        ipAddress: req.ip, sessionId: req.user.sessionId,
      }, tx);
      return updated;
    });

    return { success: true, count: result, redactedAt: now.toISOString() };
  });

  // ─────────────────────────────────────────────────────────────────────────
  // PHYSICAL HARD-DELETE (AUDIT_DELETE) — re-added 2026-07-01 at explicit
  // operator request. This is the endpoint that was REMOVED in 2026-05 (see
  // the redact block above) precisely because physical deletion BREAKS the
  // tamper-evident hash chain: it leaves a chain_position gap and orphans the
  // next row's previous_checksum, so GET /api/audit/verify-chain reports the
  // downstream chain INVALID, permanently. REDACT (POST /:id/redact) is the
  // 21 CFR §11.10(e)-compliant alternative that preserves the chain.
  //
  // A meta-audit row (AUDIT_RECORD_DELETED) records who deleted what + why
  // BEFORE the target row is destroyed, so the deletion itself is never silent;
  // since DB-04 (2026-12-10) it keeps the whole row. Until 2026-12-16 the
  // breakage stayed loud on purpose. WAPT-10 (operator: "dont consider
  // superadmin to part 11", DECISIONS #87): a SUPER ADMIN's deletion is now
  // accepted by verify-chain and the backup check when its record's copies
  // verify and fit the gap exactly (lib/audit-recorded-changes.ts), reported as
  // a note. Anyone else's deletion (AUDIT_DELETE can be granted) still reads as
  // broken, and so does any gap with no such record.
  // ─────────────────────────────────────────────────────────────────────────

  // PUT /api/audit/:id — edit an audit record IN PLACE (2026-08-27).
  //
  // The Audit Trail tab of Config → Filter Data Management needs a correction
  // path for rows that are factually wrong (a mis-keyed name, a wrong date on a
  // manually-entered record). REDACT masks a row, DELETE destroys it; neither
  // corrects one.
  //
  // Every editable field here is inside the hashed canonical payload, so the
  // row's stored checksum no longer matches it. We deliberately do NOT recompute
  // the checksum: repairing one row means recomputing every downstream row,
  // which is precisely the rewrite the hash chain exists to make impossible.
  // Instead the AUDIT_RECORD_UPDATED row (chained) records exactly what was
  // written and what was there before, and since WAPT-10 (2026-12-16, DECISIONS
  // #87) verify-chain and the backup check undo the recorded edits and verify
  // the original against the stored checksum (lib/audit-recorded-changes.ts):
  // reported as a note, not a break. A field changed with no record still fails.
  //
  // SUPER_ADMIN-only (no new permission constant): the one surface that reaches
  // this is already SUPER_ADMIN-gated. Reauth key is UPDATE_AUDIT_RECORD, held
  // separately from DELETE_AUDIT_RECORD so "may correct" never implies
  // "may destroy".
  app.put('/:id', {
    preHandler: [app.requireRole('SUPER_ADMIN')],
    schema: {
      tags: ['Audit'],
      summary: 'Edit an audit record in place (checked against the record of the edit)',
      description: 'Edit a single audit trail record. SUPER_ADMIN only, reauth + reason required. The row keeps its old checksum; the AUDIT_RECORD_UPDATED record holds the values written and the values replaced, and verify-chain + the backup check verify the row against it (WAPT-10). `chainBroken` is false since 2026-12-16. A redacted record cannot be edited (409 REDACTED); a row changed while the edit was saved answers 409 CONCURRENT_CHANGE.',
      params: {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'string', format: 'uuid', description: 'Audit record ID' } },
      },
      body: {
        type: 'object',
        required: ['reason'],
        properties: {
          reason: AUDIT_REASON_SCHEMA,
          timestamp: { type: 'string' },
          userName: { type: 'string', maxLength: 100 },
          userRole: { type: 'string', maxLength: 50 },
          action: { type: 'string', maxLength: 100 },
          targetType: { type: 'string', maxLength: 100 },
          targetId: { type: 'string', maxLength: 100 },
          signatureMeaning: { type: 'string', maxLength: 500 },
          beforeValue: {},
          afterValue: {},
        },
      },
      response: {
        200: { type: 'object', properties: { success: { type: 'boolean' }, chainBroken: { type: 'boolean' } } },
        ...errorResponses,
      },
    },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = req.body as Record<string, unknown>;
    // D03-09 / F-42 (2026-10-22): every refusal BEFORE the signature — a refused
    // request costs no password and leaves no REAUTH_* row. The reason first:
    // trimmed, at least 5 characters (2026-12-01; five spaces used to pass).
    const reason = auditChangeReason(body.reason);

    const record = await prisma.auditTrail.findFirst({ where: { id } });
    if (!record) return reply.code(404).send({ error: 'Audit record not found' });

    // A meta-audit row is itself an audit row. Letting one be edited would let
    // an operator rewrite the record of their own earlier edit, which is the
    // one thing this whole mechanism exists to prevent.
    const META_AUDIT_ACTIONS = new Set([
      'AUDIT_RECORD_UPDATED', 'AUDIT_RECORD_DELETED', 'AUDIT_RECORDS_BULK_DELETED',
      // Redactions belong here too: the record of a masking is as much a record
      // of a change to the audit trail as the record of an edit or a deletion.
      'AUDIT_RECORD_REDACTED', 'AUDIT_RECORDS_BULK_REDACTED',
    ]);
    if (META_AUDIT_ACTIONS.has(record.action)) {
      return reply.code(409).send({
        error: 'META_AUDIT_IMMUTABLE',
        message: 'This row records a previous change to the audit trail and cannot itself be edited.',
      });
    }
    if (record.redactedAt) {
      return reply.code(409).send({ error: 'REDACTED', message: 'A redacted record cannot be edited.' });
    }

    // `checksum`, `previousChecksum`, `chainPosition` and `checksumVersion` are
    // NOT editable: allowing them would let an operator hand-forge a chain link
    // and hide the very break this edit creates.
    const data: Record<string, unknown> = {};
    for (const f of ['userName', 'userRole', 'action', 'targetType', 'targetId', 'signatureMeaning']) {
      if (body[f] !== undefined) data[f] = body[f] === '' ? null : body[f];
    }
    for (const f of ['beforeValue', 'afterValue']) {
      if (body[f] !== undefined) data[f] = body[f];
    }
    if (body.timestamp !== undefined) {
      const ts = new Date(String(body.timestamp));
      if (Number.isNaN(ts.getTime())) return reply.code(400).send({ error: 'INVALID', message: 'Timestamp is not a valid date.' });
      data.timestamp = ts;
    }
    if (Object.keys(data).length === 0) {
      return reply.code(400).send({ error: 'NO_CHANGES', message: 'No editable fields were supplied.' });
    }
    const { ok } = await enforceReauthAlways('UPDATE_AUDIT_RECORD', req, reply);
    if (!ok) return;

    await prisma.$transaction(async (tx) => {
      // The meta-audit row keeps the ORIGINAL field values (read above) of the
      // edit that overwrites them. DB-08 (security audit 2026-12-10): the edit
      // first and the meta row LAST, so a failed edit uses up no chain
      // position; the audit-chain lock before the audit_trail row (F-24 order).
      await lockAuditChain(tx);
      // The record below is built from the row read before the signature: it must
      // still be that row (two edits close together; WAPT-10, 409 CONCURRENT_CHANGE).
      await assertAuditRowUnchanged(tx, id, record);
      await tx.auditTrail.update({ where: { id }, data });
      await auditLog({
        userId: req.user.username, // username, not uuid (compliance F3)
        userName: req.user.username,
        userRole: req.user.role,
        action: 'AUDIT_RECORD_UPDATED',
        targetType: 'audit_trail',
        targetId: id,
        beforeValue: {
          timestamp: record.timestamp, userName: record.userName, userRole: record.userRole,
          action: record.action, targetType: record.targetType, targetId: record.targetId,
          beforeValue: record.beforeValue, afterValue: record.afterValue, signatureMeaning: record.signatureMeaning,
        },
        afterValue: data,
        reason,
        signatureMeaning: `Audit record ${id} edited in place; this record holds the values written and the values replaced`,
        ipAddress: req.ip,
        userAgent: req.headers['user-agent'],
        sessionId: req.user.sessionId,
      }, tx);
    });

    // Since WAPT-10 (2026-12-16) Verify Chain checks the row against this record: not broken.
    return { success: true, chainBroken: false };
  });

  // DELETE /api/audit/:id — physically delete a single audit record (AUDIT_DELETE).
  app.delete('/:id', {
    preHandler: [app.requirePermission('AUDIT_DELETE')],
    schema: {
      tags: ['Audit'],
      summary: 'Permanently delete an audit record',
      description: 'PHYSICALLY delete a single audit trail record. Requires AUDIT_DELETE (SUPER_ADMIN bypasses) + reauth. The AUDIT_RECORD_DELETED record keeps a full copy of the deleted row. A Super Admin\'s deletion is accepted by verify-chain and the backup check against that copy (WAPT-10); anyone else\'s reads as a broken chain. Prefer POST /:id/redact.',
      params: {
        type: 'object',
        required: ['id'],
        properties: { id: { type: 'string', format: 'uuid', description: 'Audit record ID' } },
      },
      body: {
        type: 'object',
        required: ['reason'],
        properties: { reason: AUDIT_REASON_SCHEMA },
      },
      response: {
        200: { type: 'object', properties: { success: { type: 'boolean' } } },
        ...errorResponses,
      },
    },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    // D03-09 / F-42 (2026-10-22): every refusal BEFORE the signature — a refused
    // request costs no password and leaves no REAUTH_* row. The reason first:
    // trimmed, at least 5 characters (2026-12-01; five spaces used to pass).
    const reason = auditChangeReason((req.body as { reason?: unknown }).reason);

    // Scope the lookup exactly like the list/detail reads: a non-SUPER_ADMIN must
    // not be able to destroy accountability records it isn't even allowed to SEE.
    // Unscoped, an ADMIN granted `audit.delete` could permanently erase
    // SUPER_ADMIN audit rows — and the meta-audit row written first would echo
    // the hidden row's contents straight back to them in beforeValue.
    const record = await prisma.auditTrail.findFirst({
      where: {
        id,
        ...(auditVisibilityScope(req.user.role) ?? {}),
      },
    });
    if (!record) return reply.code(404).send({ error: 'Audit record not found' });
    const { ok } = await enforceReauthAlways('DELETE_AUDIT_RECORD', req, reply);
    if (!ok) return;

    await prisma.$transaction(async (tx) => {
      // DB-04 (security audit 2026-12-10): the record of the deletion keeps the
      // WHOLE row (deletedRowCopy), taken from the row LOCKED here - the audit
      // chain lock first, then the row, the order redact and edit use (F-24).
      // A Super Admin may delete any row, a deletion record included (operator
      // decision 2026-12-10): deleting one keeps it whole inside the new record.
      await lockAuditChain(tx);
      const locked = (await tx.$queryRaw<RawAuditRow[]>`SELECT * FROM audit_trail WHERE id = ${id}::uuid FOR UPDATE`)[0];
      if (!locked) throw new AppError(404, 'NOT_FOUND', 'Audit record not found');
      // Meta-audit FIRST (same tx) so the deletion is recorded even though the
      // target row is about to vanish.
      await auditLog({
        userId: req.user.username, userRole: req.user.role,
        action: 'AUDIT_RECORD_DELETED',
        targetType: 'audit_trail', targetId: id,
        beforeValue: deletedRowCopy(locked),
        reason,
        signatureMeaning: `Audit record ${id} PERMANENTLY DELETED; this record keeps it whole`,
        ipAddress: req.ip, sessionId: req.user.sessionId,
      }, tx);
      // The audit_trail_no_delete trigger blocks physical deletes. Disable it for
      // the scope of this tx (ALTER TABLE takes an ACCESS EXCLUSIVE lock, so no
      // other connection can slip an unguarded delete through the window), then
      // re-enable. Query first so a DB without the trigger still deletes cleanly.
      const triggers = await tx.$queryRawUnsafe<Array<{ tgname: string }>>(
        `SELECT tgname FROM pg_trigger WHERE tgrelid = '"audit_trail"'::regclass AND tgname = 'audit_trail_no_delete'`,
      );
      for (const t of triggers) await tx.$executeRawUnsafe(`ALTER TABLE "audit_trail" DISABLE TRIGGER "${t.tgname}"`);
      await tx.auditTrail.delete({ where: { id } });
      for (const t of triggers) await tx.$executeRawUnsafe(`ALTER TABLE "audit_trail" ENABLE TRIGGER "${t.tgname}"`);
    });

    return { success: true };
  });

  // POST /api/audit/bulk-delete — physically delete multiple audit records (AUDIT_DELETE).
  app.post('/bulk-delete', {
    preHandler: [app.requirePermission('AUDIT_DELETE')],
    schema: {
      tags: ['Audit'],
      summary: 'Permanently delete selected audit records',
      description: 'PHYSICALLY delete multiple audit trail records by ID. Requires AUDIT_DELETE (SUPER_ADMIN bypasses) + reauth. The AUDIT_RECORDS_BULK_DELETED record keeps a full copy of every deleted row (beforeValue.records). A Super Admin\'s deletion is accepted by verify-chain and the backup check against those copies (WAPT-10); anyone else\'s reads as a broken chain. Prefer POST /bulk-redact.',
      body: {
        type: 'object',
        required: ['ids', 'reason'],
        properties: {
          ids: { type: 'array', items: { type: 'string', format: 'uuid' }, minItems: 1 },
          reason: AUDIT_REASON_SCHEMA,
        },
      },
      response: {
        200: { type: 'object', properties: { success: { type: 'boolean' }, count: { type: 'integer' } } },
        ...errorResponses,
      },
    },
  }, async (req, reply) => {
    const { ids } = req.body as { ids: string[] };
    // D03-09 / F-42 (2026-10-22): every refusal BEFORE the signature — a refused
    // request costs no password and leaves no REAUTH_* row. The reason first:
    // trimmed, at least 5 characters (2026-12-01; five spaces used to pass).
    const reason = auditChangeReason((req.body as { reason?: unknown }).reason);

    // Same role scoping as the single delete above — ids the caller may not read
    // simply don't match, so they are neither deleted nor echoed back.
    const records = await prisma.auditTrail.findMany({
      where: {
        id: { in: ids },
        ...(auditVisibilityScope(req.user.role) ?? {}),
      },
    });
    if (records.length === 0) return reply.code(404).send({ error: 'NO_MATCHING_RECORDS', message: 'No matching audit records' });
    const { ok } = await enforceReauthAlways('BULK_DELETE_AUDIT_RECORDS', req, reply);
    if (!ok) return;
    const matchedIds = records.map((r) => r.id);

    const result = await prisma.$transaction(async (tx) => {
      // DB-04 (security audit 2026-12-10): each deleted row is recorded WHOLE,
      // from the rows LOCKED here (chain lock first, then the rows in id order,
      // as bulk-redact does). A row deleted meanwhile is neither recorded nor
      // counted.
      await lockAuditChain(tx);
      const locked = await tx.$queryRaw<RawAuditRow[]>`
        SELECT * FROM audit_trail WHERE id = ANY(${matchedIds}::uuid[]) ORDER BY id FOR UPDATE
      `;
      if (locked.length === 0) throw new AppError(404, 'NO_MATCHING_RECORDS', 'No matching audit records');
      await auditLog({
        userId: req.user.username, userRole: req.user.role,
        action: 'AUDIT_RECORDS_BULK_DELETED',
        // targetId is varchar(255) — see bulk-redact above. Ids are recorded in
        // beforeValue.records, which is JSONB and unbounded.
        targetType: 'audit_trail', targetId: undefined,
        beforeValue: { recordCount: locked.length, records: locked.map(deletedRowCopy) },
        reason,
        signatureMeaning: `${locked.length} audit records PERMANENTLY DELETED; this record keeps each one whole`,
        ipAddress: req.ip, sessionId: req.user.sessionId,
      }, tx);
      // Disable the immutability trigger for this tx (see single-delete above).
      const triggers = await tx.$queryRawUnsafe<Array<{ tgname: string }>>(
        `SELECT tgname FROM pg_trigger WHERE tgrelid = '"audit_trail"'::regclass AND tgname = 'audit_trail_no_delete'`,
      );
      for (const t of triggers) await tx.$executeRawUnsafe(`ALTER TABLE "audit_trail" DISABLE TRIGGER "${t.tgname}"`);
      const del = await tx.auditTrail.deleteMany({ where: { id: { in: locked.map((r) => r.id as string) } } });
      for (const t of triggers) await tx.$executeRawUnsafe(`ALTER TABLE "audit_trail" ENABLE TRIGGER "${t.tgname}"`);
      return del.count;
    });

    return { success: true, count: result };
  });

  // GET /api/audit/verify-chain — audit 2026-05-04 fix C3.
  //
  // Walks the audit chain in chain_position order and reports any per-row
  // checksum mismatch, chain-link mismatch, or chain_position gap. SUPER_ADMIN
  // only — exposes the full integrity surface and should not be operator-
  // accessible by default.
  //
  // The chain itself is built into the audit_trail schema; this endpoint is
  // the auditor-facing read view. See apps/api/src/lib/audit-verify.ts for
  // detection semantics.
  app.get('/verify-chain', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['Audit'],
      summary: 'Verify audit chain integrity',
      description: 'Walk the audit_trail hash chain and report any tampering. SUPER_ADMIN only. Optional fromPosition/toPosition narrow the scope; default is the full table.',
      querystring: {
        type: 'object',
        properties: {
          fromPosition: { type: 'integer', minimum: 0 },
          toPosition: { type: 'integer', minimum: 0 },
          maxAnomalies: { type: 'integer', minimum: 1 }, // no default cap (2026-09-04): the whole chain is walked
        },
      },
      response: {
        200: {
          type: 'object',
          properties: {
            intact: { type: 'boolean' },
            totalRowsChecked: { type: 'integer' },
            preChainRows: { type: 'integer' },
            chainedRows: { type: 'integer' },
            highestPosition: { type: 'integer', nullable: true },
            // 2026-09-04: pre-cut-over V1 rows whose payload keys JSONB re-ordered - not tampering.
            legacyKeyOrderRows: { type: 'object', properties: { proven: { type: 'integer' }, unverifiable: { type: 'integer' } } },
            // WAPT-10 (2026-12-16): rows a Super Admin edited / positions deleted that verify against their record
            // (notes), and rows with no chain position (counted against `intact`). Declared, or Fastify drops them.
            recordedChanges: { type: 'object', properties: { edited: { type: 'integer' }, deleted: { type: 'integer' } } },
            unchainedRows: { type: 'integer' },
            anomalies: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  position: { type: 'integer' },
                  id: { type: 'string' },
                  kind: { type: 'string' },
                  informational: { type: 'boolean' },
                  message: { type: 'string' },
                  expected: { type: 'string', nullable: true },
                  actual: { type: 'string', nullable: true },
                },
              },
            },
          },
        },
        ...errorResponses,
      },
    },
  }, async (req) => {
    const q = req.query as { fromPosition?: number; toPosition?: number; maxAnomalies?: number };
    const result = await verifyAuditChain({
      fromPosition: q.fromPosition,
      toPosition: q.toPosition,
      maxAnomalies: q.maxAnomalies,
    });
    return result;
  });
}
