/**
 * Read an HTTP response body with a hard byte cap: at most `max` bytes are ever
 * held, and the rest of the stream is cancelled, not downloaded. Used for replies
 * from administrator-typed addresses (instrument fetch, SMS HTTP gateway): such a
 * host may be anything on the LAN and may answer with anything, of any size.
 *
 * `truncated` says the body was longer than `max`; `text` is then its first
 * `max` bytes. The instrument fetch refuses a cut body (a reading must be whole
 * JSON); the SMS gateway judges a cut reply on what it has (INJ-07, 2026-12-11:
 * failing the send would retry it and send the SMS twice).
 */
/** The cap for a reply the server only needs a few fields of (OAuth2 token, Twilio / Vonage; WAPT-41/42). */
export const REPLY_MAX_BYTES = 64 * 1024;

/**
 * `keepPartialOnError` (WAPT-41, DECISIONS #102): a body that fails part-way (the reply time limit, a reset) returns
 * what had arrived, `truncated` and `interrupted` set, instead of throwing. Only the SMS HTTP gateway asks for it: a
 * 2xx reply is judged on what it has, like a too-long one (INJ-07), so an accepted SMS is not retried and sent twice.
 */
export async function readCappedBody(
  res: Response, max: number, opts: { keepPartialOnError?: boolean } = {},
): Promise<{ text: string; truncated: boolean; interrupted?: true }> {
  const reader = res.body?.getReader();
  if (!reader) {
    const whole = Buffer.from(await res.text(), 'utf8');
    return whole.length > max ? { text: whole.subarray(0, max).toString('utf8'), truncated: true } : { text: whole.toString('utf8'), truncated: false };
  }
  let received = 0;
  const chunks: Uint8Array[] = [];
  for (;;) {
    let step: ReadableStreamReadResult<Uint8Array>;
    try {
      step = await reader.read();
    } catch (err) {
      if (!opts.keepPartialOnError) throw err;
      return { text: Buffer.concat(chunks).toString('utf8'), truncated: true, interrupted: true };
    }
    const { done, value } = step;
    if (done) break;
    if (received + value.length > max) {
      chunks.push(value.subarray(0, max - received));
      try { await reader.cancel(); } catch { /* ignore */ }
      return { text: Buffer.concat(chunks).toString('utf8'), truncated: true };
    }
    received += value.length;
    chunks.push(value);
  }
  return { text: Buffer.concat(chunks).toString('utf8'), truncated: false };
}

/**
 * A capped reply parsed as JSON (WAPT-41/42): a reply longer than `max` is refused, never parsed in part; one that is
 * not JSON throws JSON.parse's own SyntaxError (the same sentence `res.json()` gave).
 */
export async function readCappedJson<T = unknown>(res: Response, max: number = REPLY_MAX_BYTES): Promise<T> {
  const { text, truncated } = await readCappedBody(res, max);
  if (truncated) throw new Error(`The reply was longer than ${max} bytes`);
  return JSON.parse(text) as T;
}
