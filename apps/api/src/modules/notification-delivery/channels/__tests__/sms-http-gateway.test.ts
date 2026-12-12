import { describe, it, expect } from 'vitest';
import * as sms from '../sms-channel.js';

const { interpretHttpGatewayResult, detectUnambiguousGatewayFailure } = sms;

// #sms-2xx (2026-07-04): an HTTP-gateway SMS must not be recorded SENT just
// because the transport returned 2xx — many gateways return HTTP 200 with an
// error body.
describe('interpretHttpGatewayResult', () => {
  it('non-2xx → fail with status', () => {
    const r = interpretHttpGatewayResult(false, 502, 'Bad Gateway');
    expect(r.ok).toBe(false);
    expect((r as any).error).toContain('502');
    expect((r as any).error).not.toContain('Bad Gateway'); // INJ-03: the reply goes to the log only
    expect((r as any).detail).toBe('Bad Gateway');
  });

  it('2xx + no matcher + plain-text body → SENT (unchanged default)', () => {
    expect(interpretHttpGatewayResult(true, 200, 'OK id=123')).toEqual({ ok: true });
  });

  it('2xx + no matcher + JSON {"success":false} → FAILED (the core bug)', () => {
    const r = interpretHttpGatewayResult(true, 200, '{"success":false,"message":"invalid number"}');
    expect(r.ok).toBe(false);
    expect((r as any).error).not.toContain('invalid number');
    expect((r as any).detail).toContain('invalid number');
  });

  it('2xx + no matcher + JSON {"status":"error"} → FAILED', () => {
    const r = interpretHttpGatewayResult(true, 200, '{"status":"error","error":"insufficient balance"}');
    expect(r.ok).toBe(false);
    expect((r as any).error).not.toContain('insufficient balance');
    expect((r as any).detail).toContain('insufficient balance');
  });

  it('2xx + no matcher + JSON success body → SENT (no false positive)', () => {
    expect(interpretHttpGatewayResult(true, 200, '{"status":"success","id":"m1"}')).toEqual({ ok: true });
    expect(interpretHttpGatewayResult(true, 200, '{"success":true,"error":null}')).toEqual({ ok: true });
  });

  it('configured regex is AUTHORITATIVE: body must match', () => {
    const pat = '"status"\\s*:\\s*"queued"';
    expect(interpretHttpGatewayResult(true, 200, '{"status":"queued"}', pat)).toEqual({ ok: true });
    const r = interpretHttpGatewayResult(true, 200, '{"status":"blocked"}', pat);
    expect(r.ok).toBe(false);
    expect((r as any).error).toContain('did not match the success pattern');
    expect((r as any).error).not.toContain('blocked');
    expect((r as any).detail).toBe('{"status":"blocked"}');
  });

  it('configured regex overrides even a would-be-success default body', () => {
    // Body looks fine by the default heuristic, but the operator requires "delivered".
    const r = interpretHttpGatewayResult(true, 200, '{"status":"success"}', 'delivered');
    expect(r.ok).toBe(false);
  });

  it('invalid regex is ignored (never crashes the send) → falls through to default', () => {
    // '(' is an invalid regex; must not throw, and a plain body → SENT.
    expect(interpretHttpGatewayResult(true, 200, 'ok', '(')).toEqual({ ok: true });
  });
});

// INJ-07 (security audit 2026-12-10): the administrator's success pattern runs with a time limit.
// Slow inputs stay at 27 characters or fewer: without the fix they finish in about a second.
describe('INJ-07: the success pattern has a time limit', () => {
  it('a catastrophic pattern is stopped and skipped like an invalid one: the default check decides', () => {
    const t = Date.now();
    expect(interpretHttpGatewayResult(true, 200, 'a'.repeat(26) + '!', '^(a+)+$')).toEqual({ ok: true });
    expect(Date.now() - t).toBeLessThan(1000);
    // skipped, so an unambiguous JSON failure is still a failure - found by the default check,
    // not reported as "did not match the success pattern"
    const r = interpretHttpGatewayResult(true, 200, '{"success":false,"x":"' + 'a'.repeat(26) + '"}', '^\\{"success":false,"x":"(a+)+"\\}x$');
    expect(r.ok).toBe(false);
    expect((r as { error: string }).error).toBe("HTTP Gateway reported a failure in its reply. The reply is in the server's services log.");
  });

  it('smsSuccessPatternProblem (the check on save) refuses slow and invalid patterns, passes ordinary ones', () => {
    expect(typeof sms.smsSuccessPatternProblem).toBe('function');
    expect(sms.smsSuccessPatternProblem('(a+)+$')).toBe('timeout');
    expect(sms.smsSuccessPatternProblem('(')).toBe('invalid');
    for (const p of ['"status"\\s*:\\s*"success"', 'success|SUCCESS|Sent', '.*success.*', '^\\{.*"ok"\\s*:\\s*true.*\\}$']) {
      expect(sms.smsSuccessPatternProblem(p)).toBeNull();
    }
  });
});

describe('INJ-07: encodeMessageForBody', () => {
  const msg = 'He said "stop" \\ at 5 & 6 = <ok>\nnext \'line\' $& $1';
  it('JSON: the content of a JSON string (the template supplies the quotes); plain text unchanged', () => {
    expect(typeof sms.encodeMessageForBody).toBe('function');
    expect(JSON.parse(`"${sms.encodeMessageForBody(msg, 'application/json')}"`)).toBe(msg);
    expect(JSON.parse(`"${sms.encodeMessageForBody(msg, 'application/json; charset=utf-8')}"`)).toBe(msg);
    expect(sms.encodeMessageForBody('Filter F-01 due: A & B <ok>', 'application/json')).toBe('Filter F-01 due: A & B <ok>');
  });
  it('form: one value (an & or = cannot add a field)', () => {
    expect(sms.encodeMessageForBody('A & B=1', 'application/x-www-form-urlencoded')).toBe('A%20%26%20B%3D1');
    expect(new URLSearchParams(`text=${sms.encodeMessageForBody(msg, 'application/x-www-form-urlencoded')}`).get('text')).toBe(msg);
  });
  it('XML: text content', () => {
    expect(sms.encodeMessageForBody('a < b & "c" \'d\' > e', 'text/xml')).toBe('a &lt; b &amp; &quot;c&quot; &apos;d&apos; &gt; e');
    expect(sms.encodeMessageForBody('x', 'application/soap+xml')).toBe('x');
  });
  it('any other type: as is', () => {
    expect(sms.encodeMessageForBody(msg, 'text/plain')).toBe(msg);
    expect(sms.encodeMessageForBody(msg, '')).toBe(msg);
  });
});

describe('detectUnambiguousGatewayFailure', () => {
  it('returns null for plain text, arrays, empty, and non-JSON (only trusts JSON objects)', () => {
    expect(detectUnambiguousGatewayFailure('ERROR: nope')).toBeNull(); // plain text is NOT trusted → avoid FP
    expect(detectUnambiguousGatewayFailure('[{"success":false}]')).toBeNull();
    expect(detectUnambiguousGatewayFailure('')).toBeNull();
    expect(detectUnambiguousGatewayFailure('not json')).toBeNull();
  });
  it('flags success=false / ok=false / status error-ish', () => {
    expect(detectUnambiguousGatewayFailure('{"ok":false}')).toBeTruthy();
    expect(detectUnambiguousGatewayFailure('{"status":"REJECTED"}')).toBeTruthy();
  });
  it('does not flag a success body', () => {
    expect(detectUnambiguousGatewayFailure('{"status":"sent","success":true}')).toBeNull();
  });
});
