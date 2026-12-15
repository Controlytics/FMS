/**
 * The e-mail OAuth2 return address (INJ-09, security audit 2026-12-10, fixed 2026-12-15).
 *
 * It was built from `X-Forwarded-Host` / `X-Forwarded-Proto` whoever sent them, so a header-rewriting device in front
 * of the server could have pointed Microsoft / Google at another host. Now it comes from Fastify's `req.host` and
 * `req.protocol`, which read those headers ONLY from a proxy the server trusts (`TRUST_PROXY`, app.ts) and otherwise
 * use the request's own Host and connection. That also fixed the scheme: without a forwarded header the old code
 * always said `http://`, though this server answers only HTTPS, so the address shown for the app registration was
 * one Microsoft / Google would refuse to send the administrator back to.
 *
 * The page's "redirect URI" box, the consent link and the token exchange all read this one function: the provider
 * requires the three to match exactly.
 */
import type { FastifyRequest } from 'fastify';

export const OAUTH2_CODE_PATH = '/api/notification-settings/email/oauth2/code';

export function oauth2RedirectUri(req: Pick<FastifyRequest, 'protocol' | 'host'>): string {
  return `${req.protocol}://${req.host || 'localhost:3000'}${OAUTH2_CODE_PATH}`;
}
