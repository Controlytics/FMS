/**
 * One-time restore of the text the removed HTML cleaner escaped (DECISIONS #83; operator 2026-12-15:
 * "yes correct the Granules rows at next upgrade").
 *
 * Until 2026-12-15, `lib/sanitize.ts` (sanitize-html, `recursiveEscape`) stored `&`, `<` and `>` as `&amp;`,
 * `&lt;` and `&gt;` (measured: it first DECODED every entity, then escaped only those three; quotes untouched).
 * Text is now stored as typed. On a server that saved such text, the rows that are still in use keep showing
 * (or, for a gateway Reading URL, calling) the escaped form. This step puts back the characters typed in:
 *   - users: full name, department;
 *   - equipment groups: name, Reading URL, and their instruments' description, serial number, instrument ID,
 *     unit and response key (the old cleaner escaped the whole saved object, instruments included). Each changed
 *     group gets a version snapshot first, like every other group change (Phase A.4);
 *   - PENDING admin requests: requester name and the requested department, which an approval copies into the
 *     new account (`newAccountFrom`).
 * Records stay as saved: filter events, cycles, remarks, replacement rows and executions, decided requests,
 * the audit trail and old version snapshots.
 *
 * ONCE, never at every start: text is saved as typed now, so a later "&amp;" may be exactly what someone typed.
 * Migration 20261215100000_typed_text_restore_marker leaves the marker `TYPED_TEXT_RESTORE_MARKER_KEY` only when
 * such text exists; this step (app.ts start-up step `typed_text_restore`) does the work and removes the marker in
 * the same transaction. Without the marker nothing happens, so a later restore of an older backup is not changed
 * behind anyone's back (as the guest purge, modules/audit/purge-removed-guest-records.ts).
 *
 * One TYPED_TEXT_RESTORED audit row (as `system`) holds every value before and after, written LAST (DB-08).
 * Nothing found = marker removed, nothing written.
 */
import { prisma } from './prisma.js';
import { auditLog } from './audit.js';
import { getLogger } from './logger.js';
import { snapshotAndBump } from '../modules/equipment-groups/equipment-groups.service.js';

const log = getLogger('typed-text', 'services');

export const TYPED_TEXT_RESTORE_MARKER_KEY = 'pending-fix:typed-text-restore';

export const TYPED_TEXT_RESTORE_REASON =
  'Text saved before 2026-12-15 held &amp; / &lt; / &gt; where & < > were typed (the removed HTML cleaner, '
  + 'DECISIONS #83). Restored once, at the upgrade, as decided by the operator; records stay as saved.';

/** The three escapes the old cleaner wrote, as a SQL regular expression (same as HOLDS_ESCAPE). */
const SQL_ESCAPED = '&(amp|lt|gt);';
const HOLDS_ESCAPE = /&(amp|lt|gt);/;
const ESCAPES = /&(amp|lt|gt);/g;
const CHARACTER: Record<string, string> = { amp: '&', lt: '<', gt: '>' };

/**
 * The text as the old cleaner read it, in ONE pass: a stored "&amp;lt;" (typed "&amp;lt;", which the cleaner
 * decoded to "&lt;" and escaped back to "&amp;lt;") comes back as "&lt;", never "<".
 */
export function restoreEscapedText(value: string): string {
  return value.replace(ESCAPES, (_match, name: string) => CHARACTER[name]);
}

export function holdsEscapedText(value: unknown): value is string {
  return typeof value === 'string' && HOLDS_ESCAPE.test(value);
}

export interface RestoredValue { table: string; id: string; field: string; before: string; after: string }

const INSTRUMENT_FIELDS = ['description', 'serialNumber', 'instrumentId', 'uom', 'responseKey'] as const;

/** Every changed field of one row: `{ field: after }`, and the change recorded in `restored`. */
function restoredFields(
  table: string, id: string, values: Record<string, unknown>, restored: RestoredValue[],
): Record<string, string> {
  const data: Record<string, string> = {};
  for (const [field, value] of Object.entries(values)) {
    if (!holdsEscapedText(value)) continue;
    const after = restoreEscapedText(value);
    data[field] = after;
    restored.push({ table, id, field, before: value, after });
  }
  return data;
}

export async function restoreEscapedTypedText(): Promise<{ marker: boolean; restored: number }> {
  const marker = await prisma.systemConfig.findUnique({
    where: { configKey: TYPED_TEXT_RESTORE_MARKER_KEY }, select: { id: true },
  });
  if (!marker) return { marker: false, restored: 0 };

  const restored: RestoredValue[] = [];
  await prisma.$transaction(async (tx) => {
    // Lock order as the app's own writes: admin request -> user (an approval claims its request, then writes the
    // account) -> equipment group -> the audit chain (auditLog, last). The API is already listening.

    // 1. PENDING admin requests: what an approval copies into the account.
    const requests = await tx.$queryRaw<Array<{ id: string; requester_name: string; request_data: unknown }>>`
      SELECT id, requester_name, request_data FROM admin_requests
      WHERE status = 'PENDING'
        AND (requester_name ~ ${SQL_ESCAPED} OR request_data->>'department' ~ ${SQL_ESCAPED})
      ORDER BY id FOR UPDATE`;
    for (const r of requests) {
      const requestData = (r.request_data && typeof r.request_data === 'object' && !Array.isArray(r.request_data))
        ? { ...(r.request_data as Record<string, unknown>) } : {};
      const top = restoredFields('admin_requests', r.id, { requesterName: r.requester_name }, restored);
      const inner = restoredFields('admin_requests', r.id, { 'requestData.department': requestData.department }, restored);
      if (inner['requestData.department'] !== undefined) requestData.department = inner['requestData.department'];
      await tx.adminRequest.update({
        where: { id: r.id },
        data: {
          ...(top.requesterName !== undefined ? { requesterName: top.requesterName } : {}),
          ...(inner['requestData.department'] !== undefined ? { requestData: requestData as never } : {}),
        },
      });
    }

    // 2. Users: full name, department.
    const users = await tx.$queryRaw<Array<{ id: string; full_name: string; department: string | null }>>`
      SELECT id, full_name, department FROM users
      WHERE full_name ~ ${SQL_ESCAPED} OR department ~ ${SQL_ESCAPED}
      ORDER BY id FOR UPDATE`;
    for (const u of users) {
      const data = restoredFields('users', u.id, { fullName: u.full_name, department: u.department }, restored);
      await tx.user.update({ where: { id: u.id }, data: { ...data, updatedBy: 'system' } });
    }

    // 3. Equipment groups and their instruments: a version snapshot first, then the live rows.
    const groups = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT g.id FROM equipment_groups g
      WHERE g.name ~ ${SQL_ESCAPED} OR g.reading_url ~ ${SQL_ESCAPED}
         OR EXISTS (
           SELECT 1 FROM equipment_group_instruments i
           WHERE i.group_id = g.id
             AND (i.description ~ ${SQL_ESCAPED} OR i.serial_number ~ ${SQL_ESCAPED} OR i.instrument_id ~ ${SQL_ESCAPED}
                  OR i.uom ~ ${SQL_ESCAPED} OR i.response_key ~ ${SQL_ESCAPED}))
      ORDER BY g.id FOR UPDATE OF g`;
    for (const { id } of groups) {
      await snapshotAndBump(tx, id, 'Text restored as typed: &amp; &lt; &gt; back to & < > (DECISIONS #83)', {});
      const group = await tx.equipmentGroup.findUniqueOrThrow({ where: { id }, include: { instruments: { orderBy: { sortOrder: 'asc' } } } });
      const data = restoredFields('equipment_groups', id, { name: group.name, readingUrl: group.readingUrl }, restored);
      if (Object.keys(data).length > 0) await tx.equipmentGroup.update({ where: { id }, data });
      for (const instrument of group.instruments) {
        const values = Object.fromEntries(INSTRUMENT_FIELDS.map((f) => [f, (instrument as Record<string, unknown>)[f]]));
        const fields = restoredFields('equipment_group_instruments', instrument.id, values, restored);
        if (Object.keys(fields).length > 0) await tx.equipmentGroupInstrument.update({ where: { id: instrument.id }, data: fields });
      }
    }

    // The marker goes with the work; the audit row LAST (DB-08), only when something changed.
    await tx.systemConfig.delete({ where: { configKey: TYPED_TEXT_RESTORE_MARKER_KEY } });
    if (restored.length > 0) {
      const key = (v: RestoredValue) => `${v.table}.${v.id}.${v.field}`;
      await auditLog({
        userId: 'system', userRole: 'SYSTEM',
        action: 'TYPED_TEXT_RESTORED',
        targetType: 'system', targetId: 'typed-text',
        beforeValue: Object.fromEntries(restored.map((v) => [key(v), v.before])),
        afterValue: Object.fromEntries(restored.map((v) => [key(v), v.after])),
        reason: TYPED_TEXT_RESTORE_REASON,
      }, tx);
    }
  }, { timeout: 120_000, maxWait: 30_000 });

  if (restored.length > 0) {
    log.info({ restored: restored.length, rows: new Set(restored.map((v) => `${v.table}.${v.id}`)).size },
      'Text saved escaped before 2026-12-15 restored as typed (DECISIONS #83)');
  }
  return { marker: true, restored: restored.length };
}
