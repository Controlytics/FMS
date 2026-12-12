import { createHash } from 'node:crypto';

/**
 * INF-12 (security audit 2026-12-10): the secrets this repository PUBLISHES as examples. A server built by hand
 * from `apps/api/.env.example` (or by copying the setup guide) booted in production with JWT, verification and
 * offline-replay secrets anyone can read in the repo: long enough for the 32-character check, and free of the
 * `LOCAL_DEV` / `CHANGE_IN_PRODUCTION` needles the deployment check looked for. Whoever knows them can sign a
 * SUPER_ADMIN token.
 *
 * Kept as SHA-256 fingerprints, so this file does not republish the values. One list for the boot checks
 * (`jwt.ts`, `offline-replay-token.ts`, the audit-chain key) and the Deployment Check.
 * `lib/__tests__/example-secrets.test.ts` reads every `*SECRET` / `*KEY` example of 32 characters or more in
 * `.env.example` and the guides and fails until its fingerprint is here: add a published example, add it here.
 * Installed servers never had these: Setup generates every key (48 random bytes).
 */
const PUBLISHED_EXAMPLE_SECRET_SHA256 = new Set([
  // apps/api/.env.example
  'e15c32d17b600d0ea3c1e637ac05be8290090b5f4e5a34b58347bcf94838c00f', // JWT_SECRET
  '9a52ae96f5ac63a1ef6b2ef12e4022c79f2ff44b9dca9e15c97d22e6a5c35f91', // VERIFICATION_TOKEN_SECRET
  'b7ac2cf7ab3e3c732ac082cf547323b147a9521fbfa7d19847ea03e34f38dd5a', // OFFLINE_REPLAY_SECRET
  '927767baf88feacbf755a293450ed542c5492194059bded4717be6477ea28bbd', // AUDIT_CHAIN_KEY (commented placeholder)
  // LOCAL_SETUP_WINDOWS.md
  'ea3dd4ff21025f675742fc5fa21c5ae0a60195f7124e318083aca2c1467fe2d3', // JWT_SECRET
  '6ca9739d48c86c4b74552775844830274265adf6c09decc1b632c2c92aae477c', // VERIFICATION_TOKEN_SECRET
]);

/** True when `value` is one of the example secrets published in this repository. */
export function isPublishedExampleSecret(value: string | null | undefined): boolean {
  if (!value) return false;
  return PUBLISHED_EXAMPLE_SECRET_SHA256.has(createHash('sha256').update(value.trim()).digest('hex'));
}

/** Production and staging refuse a published example secret; dev only warns. */
export function isProductionLikeEnv(): boolean {
  const nodeEnv = process.env.NODE_ENV?.toLowerCase();
  return nodeEnv === 'production' || nodeEnv === 'staging';
}
