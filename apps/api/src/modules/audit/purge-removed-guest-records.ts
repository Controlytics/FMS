/**
 * One-time deletion of the removed "Guest filter cleaning request" feature's audit records
 * (operator decision 2026-12-03: "remove entire concept of guest filter cleaning request ... all the related
 * data should be deleted", confirmed for the audit records too, knowing it breaks the audit chain there).
 *
 * Migration 20261203120000_remove_guest_cleaning_request deleted the feature's notifications and settings and,
 * ONLY when such audit records existed, left the marker `GUEST_PURGE_MARKER_KEY` in system_config. Plain SQL
 * cannot do this part: audit_trail is hash-chained and delete-protected, and the app's rule for physically
 * deleting audit records (POST /api/audit/bulk-delete) is to write ONE chained AUDIT_RECORDS_BULK_DELETED record
 * first - who, which records, why - in the same transaction. This step does exactly that, as the system, at API
 * start (app.ts `runSweep('removed_guest_audit_purge', …)`), then removes the marker in the same transaction.
 *
 * One-time on purpose: without the marker nothing happens, so a later restore of an older backup is not purged
 * again behind anyone's back.
 *
 * The chain break is permanent and expected: GET /api/audit/verify-chain reports it at these positions.
 */
import { prisma } from '../../lib/prisma.js';
import { auditLog } from '../../lib/audit.js';
import { liftQueryTimeouts } from '../../lib/query-timeouts.js';

export const GUEST_PURGE_MARKER_KEY = 'pending-purge:guest-cleaning-request-audit';
/** The audit action the removed feature wrote (no longer in AUDIT_ACTIONS). */
export const REMOVED_GUEST_AUDIT_ACTION = 'GUEST_CLEANING_REQUEST_SUBMITTED';
export const GUEST_PURGE_REASON =
  'Guest filter cleaning request feature removed from the application (operator decision 2026-12-03); '
  + 'its audit records are deleted with it, as decided by the operator.';

export async function purgeRemovedGuestAuditRecords(): Promise<{ deleted: number; marker: boolean }> {
  const marker = await prisma.systemConfig.findUnique({ where: { configKey: GUEST_PURGE_MARKER_KEY }, select: { id: true } });
  if (!marker) return { deleted: 0, marker: false };

  const deleted = await prisma.$transaction(async (tx) => {
    // A legitimate one-time maintenance job: the table lock below must not trip the 6 s lock limit at start-up.
    await liftQueryTimeouts(tx);
    const records = await tx.auditTrail.findMany({
      where: { action: REMOVED_GUEST_AUDIT_ACTION },
      select: { id: true, action: true, timestamp: true, userId: true, targetType: true, targetId: true },
      orderBy: { chainPosition: 'asc' },
    });
    if (records.length > 0) {
      // The record of the deletion FIRST, chained, in this transaction (as POST /api/audit/bulk-delete).
      await auditLog({
        userId: 'system', userRole: 'SYSTEM',
        action: 'AUDIT_RECORDS_BULK_DELETED',
        targetType: 'audit_trail', targetId: undefined,
        beforeValue: { recordCount: records.length, records },
        reason: GUEST_PURGE_REASON,
        signatureMeaning: `${records.length} audit records PHYSICALLY DELETED; hash chain broken`,
      }, tx);
      // The immutability trigger blocks physical deletes: disabled for this transaction only (ALTER TABLE takes
      // an ACCESS EXCLUSIVE lock, so nothing else can delete through the window), then re-enabled.
      const triggers = await tx.$queryRawUnsafe<Array<{ tgname: string }>>(
        `SELECT tgname FROM pg_trigger WHERE tgrelid = '"audit_trail"'::regclass AND tgname = 'audit_trail_no_delete'`,
      );
      for (const t of triggers) await tx.$executeRawUnsafe(`ALTER TABLE "audit_trail" DISABLE TRIGGER "${t.tgname}"`);
      await tx.auditTrail.deleteMany({ where: { id: { in: records.map((r) => r.id) } } });
      for (const t of triggers) await tx.$executeRawUnsafe(`ALTER TABLE "audit_trail" ENABLE TRIGGER "${t.tgname}"`);
    }
    await tx.systemConfig.delete({ where: { configKey: GUEST_PURGE_MARKER_KEY } });
    return records.length;
  }, { timeout: 300_000, maxWait: 30_000 });

  return { deleted, marker: true };
}
