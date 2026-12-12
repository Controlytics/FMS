/**
 * Where the offline-replay grant is kept, and the ONE way to drop it.
 *
 * FE-05 (security audit 2026-12-10): logout dropped the grant, but the forced sign-out (a generic
 * 401: the session was ended elsewhere, timed out, or a restore ended every session) cleared the
 * token and the cached user and left the grant's localStorage copy behind, valid for up to 24 h
 * on a shared tablet. The server already refuses it for any other session (it is bound to user +
 * session), so it was never usable by the next user; it simply outlived the sign-out. Every
 * sign-out and every sign-in now drops it: a grant is minted again at each sign-in, and one from
 * an earlier session is no use to the new one.
 *
 * lib/sync-engine.ts reads these keys and drops an expired grant itself (offline sync's protected
 * surface, left as it is).
 */
export const OFFLINE_REPLAY_GRANT_KEYS = {
  session: ['offline_replay_token', 'offline_replay_expires'],
  backup: ['offline_replay_token_backup', 'offline_replay_expires_backup'],
} as const;

export function clearOfflineReplayGrant(): void {
  for (const k of OFFLINE_REPLAY_GRANT_KEYS.session) sessionStorage.removeItem(k);
  for (const k of OFFLINE_REPLAY_GRANT_KEYS.backup) localStorage.removeItem(k);
}
