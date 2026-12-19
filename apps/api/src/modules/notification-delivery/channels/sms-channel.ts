/**
 * SMS Channel — Sends SMS via multiple providers (Twilio, Vonage, generic HTTP Gateway).
 *
 * P3 (2026-05-02): AWS SNS dropped. Previous implementation shelled out to the
 * `aws` CLI which made the runtime depend on the AWS CLI being installed on
 * the Windows host — incompatible with the local-Windows-only deployment goal.
 * Operators who want AWS SNS can configure the http-gateway provider against
 * the SNS REST endpoint, or pick MSG91 / Plivo / AfricasTalking / Kaleyra etc.
 * which all expose simple POST APIs.
 */

import type { SmsConfig, NotificationPayload, DeliveryResult, NotificationChannel as IChannel } from '../types.js';
import { getSmsConfig } from '../config-loader.js';
import { hardenedFetch } from '../../../lib/ssrf.js';  // SAST-01
import { getLogger } from '../../../lib/logger.js';
import { testAdminRegex, adminPatternProblem, SMS_PATTERN_TIMEOUT_MS } from '../../../lib/admin-regex.js';
import { readCappedBody, readCappedJson, REPLY_MAX_BYTES } from '../../../lib/read-capped.js';
import { fetchWithWholeReplyTimeout } from '../../../lib/whole-reply-timeout.js';

const smsLog = getLogger('sms-channel', 'services');

/**
 * Normalize phone number by adding country code if missing.
 */
function normalizePhone(phone: string, defaultCountryCode?: string): string {
  let normalized = phone.replace(/[\s\-()]/g, '');
  if (!normalized.startsWith('+')) {
    const code = defaultCountryCode ?? '+91';
    normalized = code.startsWith('+') ? `${code}${normalized}` : `+${code}${normalized}`;
  }
  return normalized;
}

/**
 * Validate phone number format (basic E.164 check).
 */
function isValidPhone(phone: string): boolean {
  return /^\+[1-9]\d{6,14}$/.test(phone);
}

/**
 * WAPT-42 (2026-12-19, operator "B", DECISIONS #102): Twilio and Vonage are fixed public hosts (not admin-typed, so no
 * SSRF guard), but their calls had no time limit and read an unbounded reply. Now one limit for the whole reply
 * (`fetchWithWholeReplyTimeout`) and a capped read (`readCappedJson`). A send past the limit is a failed send (logged,
 * retried) like any other transport failure, with one exception: Twilio below.
 */
export const SMS_PROVIDER_TIMEOUT_MS = 10_000;

async function sendViaTwilio(config: SmsConfig, to: string, message: string): Promise<DeliveryResult> {
  const { twilioAccountSid, twilioAuthToken, twilioFromNumber } = config;
  if (!twilioAccountSid || !twilioAuthToken || !twilioFromNumber) {
    return { success: false, error: 'Twilio credentials not configured' };
  }

  const url = `https://api.twilio.com/2010-04-01/Accounts/${twilioAccountSid}/Messages.json`;
  const auth = Buffer.from(`${twilioAccountSid}:${twilioAuthToken}`).toString('base64');

  const body = new URLSearchParams({
    To: to,
    From: twilioFromNumber,
    Body: message,
  });

  const res = await fetchWithWholeReplyTimeout((signal) => fetch(url, {
    method: 'POST',
    headers: {
      'Authorization': `Basic ${auth}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: body.toString(),
    signal,
  }), SMS_PROVIDER_TIMEOUT_MS);

  // Operator 2026-12-19 ("treat Twilio accepted as sent", DECISIONS #102): a 2xx means Twilio has queued the message.
  // When the rest of that reply breaks off (the time limit, a dropped connection), the send is still a success, as for
  // the SMS HTTP gateway: failing it would retry it and send a second SMS. Its id is taken from the part that arrived
  // when it is there. A WHOLE reply is judged as before (not JSON, or over 64 KB, = a failure: a proxy's page, not
  // Twilio's answer).
  const { text, truncated, interrupted } = await readCappedBody(res, REPLY_MAX_BYTES, { keepPartialOnError: true });
  if (interrupted && res.ok) {
    smsLog.warn({ status: res.status }, 'Twilio accepted the message but its reply did not finish; counted as sent');
    return { success: true, messageId: /"sid"\s*:\s*"([^"]+)"/.exec(text)?.[1] ?? '' };
  }
  if (interrupted) return { success: false, error: `Twilio error: ${res.status}` }; // refused; its reason did not arrive whole
  if (truncated) throw new Error(`The reply was longer than ${REPLY_MAX_BYTES} bytes`);
  const data = JSON.parse(text) as Record<string, unknown>;
  if (!res.ok) {
    return { success: false, error: String(data.message ?? `Twilio error: ${res.status}`) };
  }

  return { success: true, messageId: String(data.sid ?? '') };
}

async function sendViaVonage(config: SmsConfig, to: string, message: string): Promise<DeliveryResult> {
  const { vonageApiKey, vonageApiSecret, vonageFromNumber } = config;
  if (!vonageApiKey || !vonageApiSecret) {
    return { success: false, error: 'Vonage credentials not configured' };
  }

  const res = await fetchWithWholeReplyTimeout((signal) => fetch('https://rest.nexmo.com/sms/json', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_key: vonageApiKey,
      api_secret: vonageApiSecret,
      to: to.replace('+', ''),
      from: vonageFromNumber ?? config.senderId ?? 'DigiLog',
      text: message,
    }),
    signal,
  }), SMS_PROVIDER_TIMEOUT_MS);

  const data = await readCappedJson<Record<string, unknown>>(res);
  const messages = data.messages as Array<Record<string, unknown>> | undefined;
  if (messages?.[0]?.status !== '0') {
    return { success: false, error: String(messages?.[0]?.['error-text'] ?? 'Vonage send failed') };
  }

  return { success: true, messageId: String(messages?.[0]?.['message-id'] ?? '') };
}

/**
 * Inspect only for an UNAMBIGUOUS body-level failure that any sane gateway would
 * agree is an error, so this never false-positives a real success (which would
 * cause a needless retry → duplicate SMS). Only trusts a JSON object with an
 * explicit `success/ok === false` or a `status` of error/failed/etc. Anything
 * else (plain text, unknown shape, an `error: null`) → null (treated as success).
 */
export function detectUnambiguousGatewayFailure(bodyText: string): string | null {
  const t = (bodyText ?? '').trim();
  if (!t || t[0] !== '{') return null; // only trust a top-level JSON object
  let parsed: any;
  try { parsed = JSON.parse(t); } catch { return null; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const detail = () => String(parsed.message ?? parsed.error ?? parsed.description ?? parsed.reason ?? '').trim();
  if (parsed.success === false || parsed.ok === false) {
    return detail() || 'provider returned success=false';
  }
  const status = typeof parsed.status === 'string' ? parsed.status.toLowerCase() : '';
  if (['error', 'failed', 'failure', 'fail', 'rejected'].includes(status)) {
    return detail() || `provider status=${parsed.status}`;
  }
  return null;
}

/**
 * #sms-2xx (2026-07-04): decide send outcome from an HTTP-gateway response.
 * Previously ANY 2xx was recorded SENT, ignoring gateways that return HTTP 200
 * with an error body (MSG91 / Plivo / custom backends commonly do). Order:
 *   1. non-2xx → fail (unchanged).
 *   2. `httpGatewaySuccessRegex` configured → AUTHORITATIVE: body must match, else
 *      fail (the correct, provider-specific control — the gateway is fully
 *      operator-configured already). An invalid regex is ignored (never crashes a
 *      send) and we fall through.
 *   3. no matcher → still catch an unambiguous JSON failure body; otherwise SENT.
 * Pure + exported for unit testing.
 *
 * INJ-03 (security audit 2026-12-10): `error` (what the test button, the delivery log and its page show) never
 * carries the gateway's REPLY. The gateway address is typed by an administrator and may be any host on the LAN,
 * so echoing 200 characters of whatever it answered let the settings page read other LAN systems (admin panels,
 * printers, internal APIs). The status code stays: it is what diagnoses a wrong address or password. The reply
 * itself is `detail`, which only the server's `services` log receives.
 */
export function interpretHttpGatewayResult(
  httpOk: boolean,
  status: number,
  bodyText: string,
  successRegex?: string,
): { ok: true } | { ok: false; error: string; detail: string } {
  const reply = (bodyText ?? '').substring(0, 500);
  if (!httpOk) {
    return { ok: false, error: `HTTP Gateway error (${status}). The gateway's reply is in the server's services log.`, detail: reply };
  }
  const pattern = successRegex?.trim();
  if (pattern) {
    // INJ-07 (security audit 2026-12-10): an administrator's pattern runs with a time limit
    // (lib/admin-regex.ts). An invalid pattern, or one stopped at the limit, is skipped like
    // before - never fails the send, which would retry it and send the SMS twice - and the
    // check below still runs.
    const result = testAdminRegex(pattern, bodyText, SMS_PATTERN_TIMEOUT_MS);
    if (result === 'timeout') {
      smsLog.warn({ setting: 'notification-sms.httpGatewaySuccessRegex', patternLength: pattern.length, replyLength: bodyText.length, limitMs: SMS_PATTERN_TIMEOUT_MS },
        'SMS success pattern ran past its time limit and was skipped; simplify it on the SMS settings page');
    }
    if (result === 'match') return { ok: true };
    if (result === 'no-match') {
      return { ok: false, error: `HTTP Gateway answered ${status}, but its reply did not match the success pattern /${pattern}/. The reply is in the server's services log.`, detail: reply };
    }
  }
  const failure = detectUnambiguousGatewayFailure(bodyText);
  if (failure) return { ok: false, error: "HTTP Gateway reported a failure in its reply. The reply is in the server's services log.", detail: `${failure.substring(0, 200)} | ${reply}` };
  return { ok: true };
}

/** At most this much of a gateway's reply is read (as the instrument fetch); the rest is cancelled. */
export const SMS_REPLY_MAX_BYTES = 64 * 1024;
/**
 * The success pattern is checked on save against probe texts this long. Real replies are far
 * shorter; longer probes would refuse ordinary patterns such as .*success.* (its cost grows with
 * the square of the length: refused at 4 KiB, measured 2026-12-11), while a catastrophic one is
 * caught at 30 characters already.
 */
export const SMS_PATTERN_PROBE_LENGTH = 1024;

/** INJ-07: checked when the success pattern is SAVED, before the signature. 'invalid' | 'timeout' | null. */
export function smsSuccessPatternProblem(pattern: string): 'invalid' | 'timeout' | null {
  return adminPatternProblem(pattern, SMS_PATTERN_PROBE_LENGTH, SMS_PATTERN_TIMEOUT_MS);
}

/** The Content-Type the gateway request is sent with (header names are case-insensitive). */
function contentTypeOf(headers: Record<string, string>): string {
  const hit = Object.entries(headers).find(([k]) => k.toLowerCase() === 'content-type');
  return (hit?.[1] ?? '').toLowerCase();
}

/**
 * INJ-07 (security audit 2026-12-10): {message} is notification text, which carries what users
 * typed (filter names, remarks). Pasted raw into the body template, a quote, backslash or newline
 * broke a JSON body and an & or = added form fields of its own. It is encoded for the body's
 * Content-Type: JSON string content (the template supplies the quotes), a form value, or XML text;
 * any other type gets it as is. Plain text is unchanged in a JSON body (same bytes as before).
 * {phone} is NOT encoded: smsChannel.send checks it against ^\+[1-9]\d{6,14}$ first, so it cannot
 * change a body's structure, and encoding would only turn its + into %2B for gateways that work today.
 */
export function encodeMessageForBody(message: string, contentType: string): string {
  if (contentType.includes('json')) return JSON.stringify(message).slice(1, -1);
  if (contentType.includes('x-www-form-urlencoded')) return encodeURIComponent(message);
  if (contentType.includes('xml')) {
    return message.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
  }
  return message;
}

async function sendViaHttpGateway(config: SmsConfig, to: string, message: string): Promise<DeliveryResult> {
  const { httpGatewayUrl, httpGatewayMethod, httpGatewayHeaders, httpGatewayBodyTemplate } = config;
  if (!httpGatewayUrl) {
    return { success: false, error: 'HTTP Gateway URL not configured' };
  }

  const method = httpGatewayMethod ?? 'POST';
  let url = httpGatewayUrl;
  let body: string | undefined;

  const headers = httpGatewayHeaders ?? { 'Content-Type': 'application/json' };

  // Replace placeholders in URL and body template. A FUNCTION replacement: a string one reads
  // $& / $' / $1 in the message as replacement patterns (a message holding "$&" put the
  // placeholder itself back into the body).
  const replacePlaceholders = (str: string) =>
    str.replace(/\{phone\}/g, () => to).replace(/\{message\}/g, () => encodeURIComponent(message));

  url = replacePlaceholders(url);

  if (method === 'POST' && httpGatewayBodyTemplate) {
    const encoded = encodeMessageForBody(message, contentTypeOf(headers));
    body = httpGatewayBodyTemplate
      .replace(/\{phone\}/g, () => to)
      .replace(/\{message\}/g, () => encoded);
  }

  // SAST-01: httpGatewayUrl is admin-typed and server-fetched — the same SSRF
  // surface the instrument fetch already guards. Blocks loopback / link-local
  // (169.254.169.254) and refuses redirects; on-prem LAN gateways still work.
  const res = await hardenedFetch(url, {
    method,
    headers,
    ...(body ? { body } : {}),
  });

  // A 2xx alone is NOT proof of delivery — many gateways return HTTP 200 with an
  // error body. Interpret the body (operator-configured success regex when set,
  // else an unambiguous JSON-failure check) instead of trusting the status code.
  // INJ-07: at most SMS_REPLY_MAX_BYTES of the reply is read; a longer one is judged on that much.
  // WAPT-41 (#102): a reply whose body does not finish within the time limit is judged on what arrived, like a
  // too-long one: its status line already said whether the gateway accepted, and failing an accepted SMS would retry it.
  const { text, truncated, interrupted } = await readCappedBody(res, SMS_REPLY_MAX_BYTES, { keepPartialOnError: true });
  if (interrupted) smsLog.warn({ status: res.status }, 'SMS HTTP gateway reply did not finish in time; judged on its first part');
  else if (truncated) smsLog.warn({ status: res.status, limitBytes: SMS_REPLY_MAX_BYTES }, 'SMS HTTP gateway reply was longer than the limit; judged on its first part');
  const outcome = interpretHttpGatewayResult(res.ok, res.status, text, config.httpGatewaySuccessRegex);
  if (!outcome.ok) {
    smsLog.warn({ status: res.status, reply: outcome.detail }, 'SMS HTTP gateway did not accept the message');
    return { success: false, error: outcome.error };
  }

  return { success: true, messageId: `http-${Date.now()}` };
}

export const smsChannel: IChannel = {
  name: 'SMS',

  async send(payload: NotificationPayload): Promise<DeliveryResult> {
    const config = await getSmsConfig();
    if (!config || !config.enabled) {
      return { success: false, error: 'SMS notifications are not enabled' };
    }

    const phone = normalizePhone(payload.recipient, config.defaultCountryCode);
    if (!isValidPhone(phone)) {
      return { success: false, error: `Invalid phone number: ${payload.recipient}` };
    }

    // Sent exactly as given (operator decision 2026-10-22). An SMS is plain text
    // (D7): nothing is tag-stripped, because removing <...> cut readings and
    // names ("pressure < 2 bar (limit > 4)" lost everything between the signs).
    const message = payload.message.substring(0, 1600);

    // D3 (2026-10-21): the provider calls throw on a transport error (fetch
    // failed, timeout), on an SSRF-blocked gateway URL (hardenedFetch) and on a
    // reply that is not JSON (Twilio / Vonage behind a proxy's HTML error page).
    // Those used to escape send(): the caller got an exception and the log row
    // stayed PENDING. They are failed sends like any other: the reason goes back
    // in the DeliveryResult, so the attempt is logged and retried.
    try {
      return await sendViaProvider(config, phone, message);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (config.provider === 'http-gateway') {
        // INJ-03: a socket error on an administrator-typed LAN address ("connection refused" vs a timeout) tells an
        // open port from a closed one. Logged; the caller gets one sentence. hardenedFetch's refusal is a fixed
        // sentence about OUR policy: kept. (Twilio / Vonage are fixed public hosts: their errors stay as they are.)
        smsLog.warn({ err }, 'SMS HTTP gateway request failed');
        return { success: false, error: `SMS request failed (http-gateway): ${msg.startsWith('Blocked outbound request:') ? msg : 'could not reach the gateway. The cause is in the server\'s services log.'}` };
      }
      return { success: false, error: `SMS request failed (${config.provider}): ${msg}` };
    }
  },

  async testConnection(): Promise<DeliveryResult> {
    const config = await getSmsConfig();
    if (!config || !config.enabled) {
      return { success: false, error: 'SMS notifications are not enabled' };
    }
    // Basic validation that credentials exist
    switch (config.provider) {
      case 'twilio':
        if (!config.twilioAccountSid || !config.twilioAuthToken)
          return { success: false, error: 'Twilio credentials missing' };
        break;
      case 'vonage':
        if (!config.vonageApiKey || !config.vonageApiSecret)
          return { success: false, error: 'Vonage credentials missing' };
        break;
      case 'http-gateway':
        if (!config.httpGatewayUrl)
          return { success: false, error: 'HTTP Gateway URL missing' };
        break;
    }
    return { success: true, messageId: 'config-validated' };
  },
};

/** One call to the configured provider. May throw — smsChannel.send turns that into a failed result. */
async function sendViaProvider(config: SmsConfig, phone: string, message: string): Promise<DeliveryResult> {
  switch (config.provider) {
    case 'twilio':
      return sendViaTwilio(config, phone, message);
    case 'vonage':
      return sendViaVonage(config, phone, message);
    case 'http-gateway':
      return sendViaHttpGateway(config, phone, message);
    default:
      return { success: false, error: `Unknown SMS provider: ${config.provider}` };
  }
}
