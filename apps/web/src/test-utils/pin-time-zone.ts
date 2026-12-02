/**
 * Run a test (or a block) under a fixed time zone, then put the process's zone
 * back EXACTLY as it was (2026-12-02; the web twin of
 * apps/api/src/lib/__tests__/pin-time-zone.ts). `delete process.env.TZ` does not
 * reset Node's zone, so the restore puts the variable back and, when that did not
 * reset it, sets the zone that was in force before.
 *
 *   let restore: () => void;
 *   beforeEach(() => { restore = pinTimeZone('America/New_York'); });
 *   afterEach(() => restore());
 */
export function pinTimeZone(tz: string): () => void {
  const prevEnv = process.env.TZ;
  const prevZone = currentTimeZone();
  process.env.TZ = tz;
  if (currentTimeZone() !== canonical(tz)) {
    throw new Error(`Could not pin the time zone to ${tz}: still ${currentTimeZone()}.`);
  }
  return () => {
    if (prevEnv === undefined) delete process.env.TZ;
    else process.env.TZ = prevEnv;
    if (currentTimeZone() !== prevZone) process.env.TZ = prevZone;
  };
}

/** The zone Date and Intl are using right now. */
export function currentTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** ICU may report a zone under another name (Asia/Kolkata as Asia/Calcutta). */
function canonical(tz: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: tz }).resolvedOptions().timeZone;
}
