/**
 * "AHU is ON" (2026-12-01, AHU ON/OFF requests).
 *
 * While an AHU is switched ON its filters are fixed in the air-handling unit,
 * so no cleaning step, retirement, replacement or RFID change may touch them
 * until an approved request switches it OFF again. The server refuses such a
 * write with 409 `AHU_RUNNING` (`modules/ahu-state/ahu-running-gate.ts`), BEFORE
 * any password is asked.
 *
 * ONE signal for every place that learns of it, so ONE popup answers all of them:
 *   - the api-client, for any 409 `AHU_RUNNING` from any page or the tablet;
 *   - the tablet's offline path, which answers the same question from the cached
 *     running map (`lib/ahu-running-cache.ts`), because there is no 409 offline.
 * `components/ahu-running-dialog.tsx`, mounted once in AppLayout and once in the
 * tablet wrapper, listens and shows the operator's message with the AHU names.
 */

export const AHU_RUNNING_CODE = 'AHU_RUNNING';

/** The operator's wording (2026-12-01), as the server sends it. */
export const AHU_RUNNING_MESSAGE =
  'AHU is ON — filters are fixed to the AHU in the area now. To do any action, raise a request to switch the AHU OFF.';

export interface RunningAhu {
  id: string;
  name: string;
}

export interface AhuRunningDetail {
  message: string;
  ahus: RunningAhu[];
  /** True when the refusal came from the offline cache, not the server. */
  offline?: boolean;
}

const AHU_RUNNING_EVENT = 'digilog:ahu-running';

/** Tell the popup. Safe to call many times: the popup merges the AHU names. */
export function announceAhuRunning(detail: Partial<AhuRunningDetail> & { ahus?: RunningAhu[] }): void {
  const ahus = Array.isArray(detail.ahus)
    ? detail.ahus.filter((a): a is RunningAhu => !!a && typeof a.id === 'string')
    : [];
  window.dispatchEvent(new CustomEvent<AhuRunningDetail>(AHU_RUNNING_EVENT, {
    detail: {
      message: typeof detail.message === 'string' && detail.message.trim() ? detail.message : AHU_RUNNING_MESSAGE,
      ahus: ahus.map((a) => ({ id: a.id, name: typeof a.name === 'string' && a.name ? a.name : a.id })),
      ...(detail.offline ? { offline: true } : {}),
    },
  }));
}

/** Runs `cb` for every announcement; returns the unsubscribe. */
export function onAhuRunning(cb: (detail: AhuRunningDetail) => void): () => void {
  const handler = (e: Event) => cb((e as CustomEvent<AhuRunningDetail>).detail);
  window.addEventListener(AHU_RUNNING_EVENT, handler);
  return () => window.removeEventListener(AHU_RUNNING_EVENT, handler);
}

/**
 * True for a refusal the popup already explains: a page that catches it should
 * not ALSO show its own error toast with the same sentence.
 */
export function isAhuRunningError(e: unknown): boolean {
  const err = e as { code?: unknown; error?: unknown } | null | undefined;
  return err?.code === AHU_RUNNING_CODE || err?.error === AHU_RUNNING_CODE;
}

/**
 * The error an OFFLINE refusal throws, shaped like the api-client's
 * (`apiErrorFromResponse`): message, `.code` + `.error`, `.status`, and the
 * AHUs on `.connectionInfo` where the server's `details` would be.
 */
export function ahuRunningError(ahus: RunningAhu[], message: string = AHU_RUNNING_MESSAGE): Error & {
  status: number; code: string; error: string; connectionInfo: { ahus: RunningAhu[] };
} {
  const e = new Error(message) as any;
  e.status = 409;
  e.code = AHU_RUNNING_CODE;
  e.error = AHU_RUNNING_CODE;
  e.connectionInfo = { ahus };
  return e;
}
