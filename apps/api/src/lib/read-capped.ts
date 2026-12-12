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
export async function readCappedBody(res: Response, max: number): Promise<{ text: string; truncated: boolean }> {
  const reader = res.body?.getReader();
  if (!reader) {
    const whole = Buffer.from(await res.text(), 'utf8');
    return whole.length > max ? { text: whole.subarray(0, max).toString('utf8'), truncated: true } : { text: whole.toString('utf8'), truncated: false };
  }
  let received = 0;
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await reader.read();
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
