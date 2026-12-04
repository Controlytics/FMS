/**
 * An in-app notification written AFTER the change it reports has committed
 * (2026-12-04). Best-effort and never throws: the change and its audit row are
 * the record; the notice is a convenience.
 *
 * It used to be a bare `await createNotification(...)` in many places, so one
 * failed insert after the commit:
 *  - turned a committed change into a 500 (the client then retried an action
 *    that had already happened);
 *  - aborted the overdue-PM sweep half-way (its CLOSE half never ran);
 *  - in an admin-request approval, would lose the temporary password that only
 *    the response carries.
 *
 * A transient failure (a lock or statement timeout, a dropped connection) is
 * retried twice; the final failure is logged at error level with what was not
 * delivered. Returns whether the notice was written, so a caller that stamps
 * "notified" (a PM deviation's notifiedAt) leaves the stamp off rather than
 * claim a notice that does not exist, and a sweep that counts notices (password
 * expiry) does not count it — that sweep tries again on its next run.
 *
 * Title and message are clipped to their columns (varchar 200 / 1000): a long
 * remark quoted in a message would otherwise fail the insert every time.
 *
 * Not durable across a crash between the commit and this insert: that needs an
 * outbox table (a schema change, an operator decision). E-mail / SMS go through
 * dispatchNotification and the delivery log, which has its own retries.
 *
 * Lives outside notification.service.ts on purpose: it calls that module's
 * createNotification through the import, so a test that mocks the service still
 * sees (and can assert) every insert.
 */
import { createNotification } from '../modules/notifications/notification.service.js';
import { getLogger } from './logger.js';

/** Log type 6 — background notification writes. */
const log = getLogger('notifications', 'services');

export type NewNotification = Parameters<typeof createNotification>[0];

/** Waits before the 2nd and the 3rd attempt. */
const RETRY_DELAYS_MS = [100, 400];

const TITLE_MAX = 200;
const MESSAGE_MAX = 1000;
const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

export async function notifyAfterCommit(notice: NewNotification): Promise<boolean> {
  const data = { ...notice, title: clip(notice.title, TITLE_MAX), message: clip(notice.message, MESSAGE_MAX) };
  for (let attempt = 1; ; attempt++) {
    try {
      await createNotification(data);
      return true;
    } catch (err) {
      const delay = RETRY_DELAYS_MS[attempt - 1];
      if (delay === undefined) {
        log.error(
          { err, notificationType: data.type, forRole: data.forRole, forUserId: data.forUserId, targetUserId: data.targetUserId, attempts: attempt },
          'In-app notification could not be written; the change it reports is committed',
        );
        return false;
      }
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}
