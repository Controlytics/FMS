/**
 * A session token for tests, shaped like the API's JWT (header.payload.signature, base64url).
 * Unsigned: the browser never verifies a token, it only reads WHO the session is from it
 * (lib/local-context.ts readSessionUserIdentity, FE-06), so a test that queues offline work
 * needs a token that names its user.
 */
export function testSessionToken(sub: string, username = 'tester', extra: Record<string, unknown> = {}): string {
  const b64url = (o: unknown) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(o))))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({ sub, username, role: 'OPERATOR', sessionId: `s-${sub}`, ...extra })}.test-signature`;
}
