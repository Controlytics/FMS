/**
 * Where a notification takes its reader, and what its type is called on screen
 * (operator 2026-12-05: "once request is received user will open that request
 * and proceed with action"; then "for fcr also same process").
 *
 * - An AHU ON/OFF request: the user who receives it opens the AHU page on its
 *   Requests tab and switches the AHU there.
 * - A filter cleaning request (FCR): open at once; the receiver opens the FCR
 *   page on its Requests tab, where each open item has Clean.
 *
 * Both pages read `?tab=requests`; the tablet passes `initialTab`. The web
 * notifications page and the tablet's notification list both read this, so they
 * cannot disagree. A link is offered only to a reader holding one of its page's
 * privileges (PERMISSION_TREE node ids, checked with useCan).
 */

/** The AHU page's Requests tab. */
export const AHU_REQUESTS_PATH = '/ahu-state?tab=requests';
/** The FCR page's Requests tab. */
export const FCR_REQUESTS_PATH = '/fcr?tab=requests';

export interface NotificationLink {
  /** The web address to open. */
  path: string;
  /** The button text on the web notifications page. */
  label: string;
  /** The tablet view that shows the same page. */
  tabletView: 'ahu-state' | 'fcr';
  /** The page's privileges: the link is offered to a reader holding any of them. */
  privileges: readonly string[];
}

const LINKS: Record<string, NotificationLink> = {
  AHU_STATE_REQUESTED: {
    path: AHU_REQUESTS_PATH, label: 'Open request', tabletView: 'ahu-state',
    privileges: ['ahu_state.view', 'ahu_state.request', 'ahu_state.approve'],
  },
  FCR_REQUESTED: {
    path: FCR_REQUESTS_PATH, label: 'Open request', tabletView: 'fcr',
    privileges: ['fcr.view', 'fcr.request', 'fcr.approve'],
  },
};

/** The page a notification of this type opens, or null when it opens nothing. */
export function notificationLink(type: string | null | undefined): NotificationLink | null {
  return (type && LINKS[type]) || null;
}

/**
 * A notification type as shown on screen. The stored type of a switched AHU
 * request stays AHU_STATE_APPROVED (a database enum value), but since
 * 2026-12-05 nothing is approved: the receiver switches the AHU. FCR_APPROVED
 * was sent when a request was approved (until 2026-12-03) or acknowledged; since
 * 2026-12-05 only when a request from before that day is opened.
 */
const TYPE_LABELS: Record<string, string> = {
  AHU_STATE_REQUESTED: 'AHU ON/OFF REQUEST',
  AHU_STATE_APPROVED: 'AHU ON/OFF DONE',
  AHU_STATE_REJECTED: 'AHU ON/OFF REJECTED',
  FCR_REQUESTED: 'FCR REQUEST',
  FCR_APPROVED: 'FCR ACKNOWLEDGED',
  FCR_REJECTED: 'FCR REJECTED',
};

export function notificationTypeLabel(type: string): string {
  return TYPE_LABELS[type] ?? type.replace(/_/g, ' ');
}
