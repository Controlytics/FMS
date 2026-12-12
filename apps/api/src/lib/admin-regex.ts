/**
 * Regular expressions typed by an administrator, run with a time limit (INJ-07,
 * security audit 2026-12-10).
 *
 * The API runs on ONE event loop and JavaScript has no regex timeout. A pattern
 * such as `(a+)+$`, or one with many repeated parts such as `\d*\d*\d*...$`,
 * tested on a non-matching text of 30-50 characters runs for minutes to hours:
 * every request, tablet and scheduled job waits for it. Capping the text length
 * is not enough (29 characters already took 2 s on 2026-12-11), and checking the
 * pattern's shape is not enough either (the second form has no nesting at all).
 *
 * So every such test runs in node:vm with a timeout, which V8 can interrupt
 * inside the regex engine. Measured 2026-12-11 (Node 24): a catastrophic pattern
 * stops at the limit plus ~10 ms, a normal one costs microseconds, and the event
 * loop is free again at once. No new package (re2 is native).
 *
 * The two places an administrator's pattern runs:
 *   - the User ID custom pattern (lib/user-id-validator.ts, at most
 *     USERNAME_MAX_LENGTH characters of input);
 *   - the SMS HTTP gateway success pattern (sms-channel.ts, on at most 64 KiB of
 *     the gateway's reply).
 * Both are also checked when saved (adminPatternProblem), before the signature;
 * the limit at run time is still the guard, because a pattern can also come back
 * through a restore or straight from the database.
 */
import vm from 'node:vm';

/** A real User ID pattern on 50 characters takes microseconds. */
export const USER_ID_PATTERN_TIMEOUT_MS = 50;
/** A real success pattern on a gateway reply takes well under a millisecond. */
export const SMS_PATTERN_TIMEOUT_MS = 100;

export type AdminRegexResult = 'match' | 'no-match' | 'invalid' | 'timeout';

// One compiled script and one context, reused (a fresh context per call cost
// about 1 ms). The pattern and the text are VALUES in the context, never part of
// the script's source: nothing an administrator types is ever run as code.
const SCRIPT = new vm.Script('new RegExp(__pattern).test(__input)', { filename: 'admin-regex' });
const SANDBOX: Record<string, unknown> = vm.createContext(Object.create(null));

/** Test `pattern` on `input`, giving up after `timeoutMs`. Never throws. */
export function testAdminRegex(pattern: string, input: string, timeoutMs: number): AdminRegexResult {
  SANDBOX.__pattern = pattern;
  SANDBOX.__input = input;
  try {
    return SCRIPT.runInContext(SANDBOX, { timeout: timeoutMs }) === true ? 'match' : 'no-match';
  } catch (err) {
    // A SyntaxError from the context's own realm fails `instanceof`; only the
    // timeout has a code.
    return (err as { code?: string } | null)?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT' ? 'timeout' : 'invalid';
  } finally {
    // Do not keep a gateway reply alive until the next call.
    SANDBOX.__pattern = undefined;
    SANDBOX.__input = undefined;
  }
}

/**
 * The texts a catastrophic pattern backtracks on: a long run of one kind of
 * character, then one that ends the match. Best effort - no list finds every slow
 * pattern, which is why the limit at run time stays.
 */
function probes(length: number): string[] {
  const runs = ['a', 'A', '1', ' ', '_', '-', '.', 'aA', 'a1', 'a ', 'a-', 'a.'];
  const ends = ['!', '\n'];
  const out: string[] = [];
  for (const run of runs) {
    const body = run.repeat(Math.ceil(length / run.length)).slice(0, length);
    for (const end of ends) out.push(body + end);
  }
  return out;
}

/**
 * Checked when a pattern is SAVED: 'invalid' when it does not compile, 'timeout'
 * when it runs past the limit on a probe text of `probeLength` characters, else
 * null. The same function the run-time test uses.
 */
export function adminPatternProblem(pattern: string, probeLength: number, timeoutMs: number): 'invalid' | 'timeout' | null {
  for (const text of probes(probeLength)) {
    const r = testAdminRegex(pattern, text, timeoutMs);
    if (r === 'invalid' || r === 'timeout') return r;
  }
  return null;
}
