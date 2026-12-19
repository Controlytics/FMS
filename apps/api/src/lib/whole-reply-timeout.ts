/**
 * One time limit for a WHOLE outbound reply: the headers AND the body (WAPT-41 + WAPT-42, 2026-12-19, operator "B",
 * DECISIONS #102).
 *
 * `hardenedFetch` cleared its timer as soon as the headers arrived, so a server that answered the status line and then
 * sent its body slowly, or never, held the caller for ever (the e-mail OAuth2 token request, the SMS HTTP gateway);
 * the Twilio / Vonage calls had no limit at all. Here the timer runs until the body is fully read, the reader stops
 * reading, or the limit is reached. At the limit the request is aborted AND the returned body errors with a
 * `TimeoutError` (the same name and sentence as `AbortSignal.timeout`), whatever the transport does with the abort: a
 * caller's `text()` / `json()` / `readCappedBody` rejects instead of waiting.
 *
 * `start` receives the signal to hand to the transport (`pinnedFetch` or the global `fetch`). A reply whose body is
 * never read keeps its timer until the limit, then aborts the connection (nothing waits on it).
 */
export function wholeReplyTimeoutError(): DOMException {
  return new DOMException('The operation was aborted due to timeout', 'TimeoutError');
}

export async function fetchWithWholeReplyTimeout(
  start: (signal: AbortSignal) => Promise<Response>,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  let bodyController: ReadableStreamDefaultController<Uint8Array> | null = null;
  let source: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let finished = false;

  const timer = setTimeout(() => {
    const reason = wholeReplyTimeoutError();
    controller.abort(reason);
    if (finished) return;
    finished = true;
    if (bodyController) { try { bodyController.error(reason); } catch { /* already closed */ } }
    if (source) source.cancel(reason).catch(() => { /* the transport is gone already */ });
  }, timeoutMs);

  let res: Response;
  try {
    res = await start(controller.signal);
  } catch (err) {
    clearTimeout(timer);
    throw err;
  }
  if (controller.signal.aborted) {
    // The limit passed while the transport was still answering, and it answered anyway: the reply is too late.
    res.body?.cancel(wholeReplyTimeoutError()).catch(() => { /* nothing more to do */ });
    throw wholeReplyTimeoutError();
  }
  if (!res.body) {
    clearTimeout(timer);
    return res;
  }

  const reader = res.body.getReader();
  source = reader;
  const body = new ReadableStream<Uint8Array>({
    start(c) { bodyController = c; },
    async pull(c) {
      try {
        const { done, value } = await reader.read();
        if (finished) return;
        if (done) {
          finished = true;
          clearTimeout(timer);
          c.close();
        } else {
          c.enqueue(value);
        }
      } catch (err) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        c.error(err);
      }
    },
    cancel(reason) {
      finished = true;
      clearTimeout(timer);
      return reader.cancel(reason);
    },
  });
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
}
