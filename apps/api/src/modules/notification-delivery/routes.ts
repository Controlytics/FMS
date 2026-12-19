/**
 * Notification Delivery Routes — API endpoints for email/SMS configuration,
 * sending test notifications, and querying delivery logs.
 */

import { type FastifyInstance, type FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';
import { errorResponses } from '../../lib/error-schemas.js';
import { buildContext } from '../../lib/build-context.js';
import { prisma } from '../../lib/prisma.js';
import { invalidateNotificationConfigCache } from './config-loader.js';
import { sendTestNotification, testChannel } from './delivery.service.js';
import { auditLog } from '../../lib/audit.js';
import { NotFoundError, AppError, ConflictError } from '../../lib/errors.js';
import { smsSuccessPatternProblem } from './channels/sms-channel.js';
import { rangeStartOrThrow, rangeEndOrThrow } from '../../lib/date-range-guard.js';
import { maskSecrets } from '../../lib/mask-secrets.js';
// DB-10 (security audit 2026-12-10): the secrets in these rows are stored scrambled. Every write seals, every
// use opens, every page read masks through lib/config-secrets.ts (config-secrets-boundary.test.ts).
import { maskConfigSecrets, openConfigSecrets, sealConfigSecrets } from '../../lib/config-secrets.js';

// HTML-escape any value reflected into the OAuth2 callback HTML responses
// (the provider-controlled error / error_description / token-exchange message
// are otherwise a reflected-XSS vector — audit H-4).
const escapeHtml = (s: unknown): string =>
  String(s ?? '').replace(/[&<>"']/g, (c) => (({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string));
import { enforceReauth } from '../../lib/reauth-check.js';
import { hardenedFetch } from '../../lib/ssrf.js';  // SAST-01: admin-typed tokenUrl
import { readCappedJson } from '../../lib/read-capped.js';  // WAPT-41: the token reply is capped
import { oauth2RedirectUri } from './oauth-redirect-uri.js';

const MASK = '\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022';

// Audit allowlists \u2014 keys whose values are safe to persist into the immutable,
// hash-chained audit trail. Anything absent is redacted (see lib/mask-secrets.ts
// for why this is an allowlist). The PUT handlers below rehydrate the REAL stored
// secrets into `body` whenever the client echoes a mask sentinel, so the body
// reaching auditLog carries live credentials on essentially every save.
const EMAIL_AUDIT_SAFE_KEYS = [
  'host', 'port', 'secure', 'username', 'fromEmail', 'fromName', 'enabled',
  // Security-relevant and non-secret — an inspector should be able to see WHEN
  // someone turned certificate verification off.
  'tlsRejectUnauthorized',
  // OAuth2 identifiers are public halves of the credential pair, not secrets.
  'oauth2Provider', 'clientId', 'providerTenantId', 'oauth2Configured',
];
const SMS_AUDIT_SAFE_KEYS = [
  'provider', 'enabled', 'defaultCountryCode', 'senderId',
  // Twilio SID / Vonage key are public identifiers; their paired tokens are not.
  'twilioAccountSid', 'twilioFromNumber', 'vonageApiKey', 'vonageFromNumber',
  'httpGatewayMethod', 'httpGatewaySuccessRegex',
  // Deliberately absent: httpGatewayUrl + httpGatewayBodyTemplate. Both are
  // operator-authored free text and the common SMS gateways (MSG91, Plivo,
  // Kaleyra) embed the API key directly in the query string / body template.
];

/**
 * One NOTIFICATION_TEST_SENT row per test-send (SEC-03, 2026-10-22): who, which
 * channel, to whom (null for the SMTP connection check, which sends nothing but
 * signs in with the stored credentials) and whether it worked. Deliberately NOT
 * the error text or any config value: a delivery error can echo the http-gateway
 * URL, which may carry an API key, and an audit row can never be deleted. The
 * error is in the response and in the delivery log, where it already was.
 */
async function auditTestSend(req: FastifyRequest, channel: 'EMAIL' | 'SMS', recipient: string | null, success: boolean): Promise<void> {
  const ctx = buildContext(req);
  await auditLog({
    userId: ctx.userId, userRole: ctx.userRole, action: 'NOTIFICATION_TEST_SENT',
    targetType: 'system_config', targetId: channel === 'EMAIL' ? 'notification-email' : 'notification-sms',
    afterValue: { channel, recipient, mode: recipient ? 'SEND' : 'CONNECTION_CHECK', success },
    ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
  });
}

/** What the public OAuth2 callback page says about a failure on our side. */
const OAUTH2_INTERNAL_ERROR = 'The authorization could not be completed because of an internal error. The details are in the server log.';

/** Who started a pending OAuth2 mailbox connection (stored with its `state`). */
interface OAuth2Initiator {
  userId: string;
  userRole: string;
  sessionId: string | null;
  ipAddress: string | null;
  userAgent: string | null;
}

/** The stored initiator, or null when there is none (or it is malformed). */
function readInitiator(raw: unknown): OAuth2Initiator | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.userId !== 'string' || !r.userId || typeof r.userRole !== 'string' || !r.userRole) return null;
  const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
  return { userId: r.userId, userRole: r.userRole, sessionId: str(r.sessionId), ipAddress: str(r.ipAddress), userAgent: str(r.userAgent) };
}

export default async function notificationDeliveryRoutes(app: FastifyInstance) {

  // ====== Email Configuration ======
  //
  // FE-02 (security audit 2026-12-10): the e-mail and SMS settings, their tests
  // and the OAuth2 connect steps are SUPER_ADMIN only, like their pages
  // (/config/email-settings, /config/sms-settings: RequireRole SUPER_ADMIN), the
  // 2026-10-22 rule "a page that is SUPER_ADMIN-only in the UI is SUPER_ADMIN-only
  // on the API". On CONFIG_READ / CONFIG_UPDATE an Admin could read the SMS
  // gateway URL and template (gateways put their key there) and point SMTP at a
  // host of their own, where /email/test then delivered the stored password.
  // Templates and delivery logs keep CONFIG_*: the Notification Rules page uses them.

  app.get('/email', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['Notification Settings'],
      summary: 'Get email (SMTP) configuration',
      description: 'Retrieve the current SMTP email configuration. Password is masked.',
      response: { 200: { type: 'object', additionalProperties: true } },
    },
  }, async () => {
    const config = await prisma.systemConfig.findUnique({ where: { configKey: 'notification-email' } });
    // password / clientSecret / refreshToken: set = the mask; stored but unreadable here (DB-10) = '', to type again.
    const value = maskConfigSecrets('notification-email', (config?.configValue ?? {}) as Record<string, unknown>, MASK);
    // Don't leak OAuth2 tokens to frontend
    delete value.accessToken;
    delete value.tokenExpiresAt;
    // #low-batch (CSRF): the pending OAuth2 `state` is a server-only anti-forgery
    // secret — never expose it on read, or a CONFIG_READ user could read the live
    // state and forge the callback, defeating the very protection it provides.
    delete value.oauth2PendingState;
    delete value.oauth2PendingStateAt;
    // 2026-12-04: who started the pending connection (session id, IP) — server-only too.
    delete value.oauth2PendingBy;
    return value;
  });

  app.put('/email', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['Notification Settings'],
      summary: 'Update email (SMTP) configuration',
      description: 'Configure SMTP settings for sending email notifications.',
      body: {
        type: 'object',
        properties: {
          host: { type: 'string', description: 'SMTP host (e.g. smtp.gmail.com)' },
          port: { type: 'integer', description: 'SMTP port (587 for TLS, 465 for SSL)' },
          secure: { type: 'boolean', description: 'Use SSL/TLS (true for port 465)' },
          tlsRejectUnauthorized: {
            type: 'boolean',
            description: "Verify the SMTP server's TLS certificate. Defaults to true. Set false ONLY for an internal mail server with a self-signed certificate — disabling it lets an on-path attacker present a forged certificate and capture the SMTP credentials and all outbound mail.",
          },
          username: { type: 'string', description: 'SMTP username / email' },
          password: { type: 'string', description: 'SMTP password or app-specific password' },
          fromEmail: { type: 'string', description: 'Sender email address' },
          fromName: { type: 'string', description: 'Sender display name' },
          enabled: { type: 'boolean', description: 'Enable/disable email notifications' },
        },
      },
      response: {
        200: { type: 'object', properties: { success: { type: 'boolean' } } },
        ...errorResponses,
      },
    },
  }, async (req, reply) => {
    const { ok } = await enforceReauth('UPDATE_EMAIL_CONFIG', req, reply);
    if (!ok) return;

    const body = req.body as Record<string, unknown>;
    const ctx = buildContext(req);
    // Audit 2026-09-24: capture the pre-change value for the audit row (only
    // afterValue used to be written, so an inspector could not see what changed).
    const beforeCfg = (await prisma.systemConfig.findUnique({ where: { configKey: 'notification-email' }, select: { configValue: true } }))?.configValue as Record<string, unknown> | null | undefined;

    // Preserve masked secrets — don't overwrite with bullet characters
    const secretFields = ['password', 'clientSecret', 'refreshToken'];
    const hasMaskedSecret = secretFields.some(f => body[f] === MASK);
    if (hasMaskedSecret) {
      const existing = await prisma.systemConfig.findUnique({ where: { configKey: 'notification-email' } });
      const existingValue = (existing?.configValue ?? {}) as Record<string, unknown>;
      for (const field of secretFields) {
        if (body[field] === MASK) {
          body[field] = existingValue[field];
        }
      }
      // Also preserve OAuth2 tokens that frontend doesn't send
      for (const tokenField of ['accessToken', 'refreshToken', 'tokenExpiresAt', 'oauth2Configured']) {
        if (existingValue[tokenField] !== undefined && body[tokenField] === undefined) {
          body[tokenField] = existingValue[tokenField];
        }
      }
    }

    // QA Phase 5, P5-05 (2026-10-21): merge over the stored value. A whole-object
    // replace meant `{}` (or any partial body) silently wiped the SMTP config;
    // config updates merge everywhere else (absent field = keep). The page always
    // sends every field, so its behaviour is unchanged; a field is cleared by
    // sending it empty.
    const mergedEmail = { ...((beforeCfg ?? {}) as Record<string, unknown>), ...body };
    // The change and its audit row commit together or not at all (2026-12-03);
    // the config cache is dropped only once the new value is committed.
    await prisma.$transaction(async (tx) => {
      // DB-10: a masked field came back as its stored (scrambled) value, kept; a typed one is scrambled.
      await tx.systemConfig.upsert({
        where: { configKey: 'notification-email' },
        update: { configValue: sealConfigSecrets('notification-email', mergedEmail) as any, updatedBy: ctx.userId },
        create: { configKey: 'notification-email', configValue: sealConfigSecrets('notification-email', mergedEmail) as any, configType: 'notification', requiresReauth: false, updatedBy: ctx.userId },
      });
      await auditLog({
        userId: ctx.userId, userRole: ctx.userRole, action: 'UPDATE_EMAIL_CONFIG', targetType: 'system_config', targetId: 'notification-email',
        beforeValue: beforeCfg ? maskSecrets(beforeCfg, EMAIL_AUDIT_SAFE_KEYS) : undefined,
        afterValue: maskSecrets(mergedEmail, EMAIL_AUDIT_SAFE_KEYS),
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      }, tx);
    });
    invalidateNotificationConfigCache();
    return { success: true };
  });

  app.post('/email/test', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['Notification Settings'],
      summary: 'Test email configuration',
      description: 'Verify SMTP connection and optionally send a test email.',
      body: {
        type: 'object',
        properties: { recipient: { type: 'string', description: 'Email to send test to (optional)' } },
      },
      response: {
        200: { type: 'object', properties: { success: { type: 'boolean' }, message: { type: 'string' }, error: { type: 'string' } } },
      },
    },
  }, async (req) => {
    const { recipient } = (req.body ?? {}) as { recipient?: string };
    if (recipient) {
      const result = await sendTestNotification('EMAIL', recipient);
      await auditTestSend(req, 'EMAIL', recipient, result.success);
      return { success: result.success, message: result.success ? `Test email sent to ${recipient}` : undefined, error: result.error };
    }
    const result = await testChannel('EMAIL');
    await auditTestSend(req, 'EMAIL', null, result.success);
    return { success: result.success, message: result.success ? 'SMTP connection verified successfully' : undefined, error: result.error };
  });


  // ====== OAuth2 Authorization Code Flow ======

  // GET /api/notification-settings/email/oauth2/redirect-uri
  app.get('/email/oauth2/redirect-uri', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['Notification Settings'],
      summary: 'Get OAuth2 redirect URI',
      description: 'Returns the redirect URI to configure in Azure AD / Google app registration.',
      response: { 200: { type: 'object', properties: { redirectUri: { type: 'string' } } } },
    },
  }, async (req) => {
    const redirectUri = oauth2RedirectUri(req); // INJ-09: a forwarded host counts only from a trusted proxy
    return { redirectUri };
  });

  // GET /api/notification-settings/email/oauth2/authorize
  app.get('/email/oauth2/authorize', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['Notification Settings'],
      summary: 'Get OAuth2 authorization URL',
      description: 'Returns the URL to redirect the user to for OAuth2 authorization.',
      response: { 200: { type: 'object', properties: { authUrl: { type: 'string' } } } },
    },
  }, async (req) => {
    const config = await prisma.systemConfig.findUnique({ where: { configKey: 'notification-email' } });
    const value = (config?.configValue ?? {}) as Record<string, unknown>;

    const redirectUri = oauth2RedirectUri(req); // INJ-09: a forwarded host counts only from a trusted proxy

    const provider = String(value.oauth2Provider ?? 'microsoft');
    const clientId = String(value.clientId ?? '');
    const tenantId = String(value.providerTenantId ?? 'common');

    // No client id, or a provider with no consent URL: nothing to start, nothing written.
    if (!clientId || !['microsoft', 'office365', 'google'].includes(provider)) {
      return { authUrl: '' };
    }

    // #low-batch (CSRF, RFC 6749 §10.12): mint an unpredictable `state`, persist it
    // server-side (only this authenticated CONFIG_UPDATE admin can set it), and echo
    // it in the auth URL. The callback verifies it before exchanging the code, so an
    // attacker-initiated code (carrying THEIR state) can't link their mailbox.
    const state = randomUUID();
    // 2026-12-04: the pending state, WHO started the connection, and its audit row
    // commit together (this write had no audit row). The callback that completes
    // the connection is public — no signed-in user — so it is attributed to the
    // initiator stored here.
    const ctx = buildContext(req);
    const initiator: OAuth2Initiator = {
      userId: ctx.userId, userRole: ctx.userRole, sessionId: ctx.sessionId ?? null,
      ipAddress: ctx.ipAddress ?? null, userAgent: ctx.userAgent ?? null,
    };
    await prisma.$transaction(async (tx) => {
      await tx.systemConfig.update({
        where: { configKey: 'notification-email' },
        data: {
          configValue: sealConfigSecrets('notification-email', { ...value, oauth2PendingState: state, oauth2PendingStateAt: Date.now(), oauth2PendingBy: initiator }) as any,
          updatedBy: ctx.userId,
        },
      });
      await auditLog({
        userId: ctx.userId, userRole: ctx.userRole, action: 'UPDATE_EMAIL_CONFIG',
        targetType: 'system_config', targetId: 'notification-email',
        afterValue: { oauth2: 'AUTHORIZATION_STARTED', oauth2Provider: provider, clientId, providerTenantId: tenantId },
        signatureMeaning: `Connection of the notification mailbox (OAuth2, ${provider}) started by ${ctx.userId}`,
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      }, tx);
    });

    let authUrl = '';
    if (provider === 'microsoft' || provider === 'office365') {
      const params = new URLSearchParams({
        client_id: clientId,
        response_type: 'code',
        redirect_uri: redirectUri,
        scope: 'offline_access https://outlook.office365.com/SMTP.Send',
        response_mode: 'query',
        prompt: 'consent',
        state,
      });
      authUrl = `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/authorize?${params.toString()}`;
    } else if (provider === 'google') {
      const params = new URLSearchParams({
        client_id: clientId,
        response_type: 'code',
        redirect_uri: redirectUri,
        scope: 'https://mail.google.com/',
        access_type: 'offline',
        prompt: 'consent',
        state,
      });
      authUrl = `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
    }

    return { authUrl };
  });

  // GET /api/notification-settings/email/oauth2/code — OAuth2 callback (receives auth code)
  app.get('/email/oauth2/code', {
    schema: {
      tags: ['Notification Settings'],
      summary: 'OAuth2 callback endpoint',
      description: 'Handles the OAuth2 authorization code callback. Exchanges code for tokens.',
      querystring: {
        type: 'object',
        properties: {
          code: { type: 'string' },
          error: { type: 'string' },
          error_description: { type: 'string' },
          state: { type: 'string' },
        },
      },
    },
  }, async (req, reply) => {
    const query = req.query as { code?: string; error?: string; error_description?: string; state?: string };

    if (query.error) {
      return reply.type('text/html').send(`<html><body><h2>OAuth2 Error</h2><p>${escapeHtml(query.error)}: ${escapeHtml(query.error_description ?? '')}</p><script>window.close();</script></body></html>`);
    }

    if (!query.code) {
      return reply.type('text/html').send('<html><body><h2>Error</h2><p>No authorization code received.</p><script>window.close();</script></body></html>');
    }

    try {
      const config = await prisma.systemConfig.findUnique({ where: { configKey: 'notification-email' } });
      const value = (config?.configValue ?? {}) as Record<string, unknown>;

      // #low-batch (CSRF): verify the `state` echoed by the provider matches the
      // one this server minted in /authorize (unpredictable, admin-set, one-time,
      // 10-min TTL). Without this an attacker could feed the admin a code bound to
      // the ATTACKER's mailbox and hijack outbound notification email. Reject BEFORE
      // any token exchange.
      const storedState = String(value.oauth2PendingState ?? '');
      const storedStateAt = Number(value.oauth2PendingStateAt ?? 0);
      const STATE_TTL_MS = 10 * 60 * 1000;
      // 2026-12-04: the connection is recorded against the user who started it;
      // a pending state with no recorded initiator (minted before this change) is
      // refused like an expired one — the admin starts the connection again.
      const initiator = readInitiator(value.oauth2PendingBy);
      if (!query.state || !storedState || query.state !== storedState || Date.now() - storedStateAt > STATE_TTL_MS || !initiator) {
        return reply.type('text/html').send('<html><body><h2>Authorization Error</h2><p>Invalid or expired authorization state. Please restart the connection from the notification settings page.</p><script>window.close();</script></body></html>');
      }

      const redirectUri = oauth2RedirectUri(req); // INJ-09: a forwarded host counts only from a trusted proxy

      const provider = String(value.oauth2Provider ?? 'microsoft');
      const clientId = String(value.clientId ?? '');
      // DB-10: the stored client secret is scrambled; one that cannot be read here is '' (the exchange fails).
      const clientSecret = String(openConfigSecrets('notification-email', value).value.clientSecret ?? '');
      const tenantId = String(value.providerTenantId ?? 'common');

      let tokenUrl = '';
      let body: URLSearchParams;

      if (provider === 'microsoft' || provider === 'office365') {
        tokenUrl = `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`;
        body = new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          code: query.code,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
          scope: 'offline_access https://outlook.office365.com/SMTP.Send',
        });
      } else {
        // Google
        tokenUrl = 'https://oauth2.googleapis.com/token';
        body = new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          code: query.code,
          redirect_uri: redirectUri,
          grant_type: 'authorization_code',
        });
      }

      const tokenRes = await hardenedFetch(tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString().replace(/%7E/gi, '~'),
      });

      // WAPT-41 (#102): read capped, under the same time limit as the request.
      const tokenData = await readCappedJson<Record<string, unknown>>(tokenRes);
      // OAuth2 token exchange completed (status logged only for debugging)
      // OAuth2 redirect processed
      // OAuth2 client authenticated
      // OAuth2 credentials verified

      if (!tokenRes.ok) {
        const errMsg = String(tokenData.error_description ?? tokenData.error ?? 'Token exchange failed');
        return reply.type('text/html').send(`<html><body><h2>Token Error</h2><p>${escapeHtml(errMsg)}</p><script>window.close();</script></body></html>`);
      }

      // Save tokens to config
      const updatedConfig = {
        ...value,
        accessToken: tokenData.access_token,
        refreshToken: tokenData.refresh_token ?? value.refreshToken,
        tokenExpiresAt: Date.now() + (Number(tokenData.expires_in ?? 3600) * 1000),
        oauth2Configured: true,
        // One-time use: consume the pending state so the same code+state can't be replayed.
        oauth2PendingState: null,
        oauth2PendingStateAt: null,
        oauth2PendingBy: null,
      };

      // 2026-12-04: the tokens and their audit row commit together (this save had
      // no audit row). Attributed to the user who started the connection; the IP
      // and browser are this callback's (the same admin's browser, redirected
      // back by the provider). No token value reaches the row: the allowlist
      // masks everything but the public identifiers.
      // Any failure of this save (database or audit write) is shown generically:
      // this page is public, and only the token exchange's own reason above is
      // useful (and safe) to show. Nothing was saved and the state is not consumed.
      try {
        await prisma.$transaction(async (tx) => {
          // DB-10: the new tokens are stored scrambled.
          await tx.systemConfig.update({
            where: { configKey: 'notification-email' },
            data: { configValue: sealConfigSecrets('notification-email', updatedConfig) as any, updatedBy: initiator.userId },
          });
          await auditLog({
            userId: initiator.userId, userRole: initiator.userRole, action: 'UPDATE_EMAIL_CONFIG',
            targetType: 'system_config', targetId: 'notification-email',
            beforeValue: maskSecrets(value, EMAIL_AUDIT_SAFE_KEYS),
            afterValue: { ...(maskSecrets(updatedConfig, EMAIL_AUDIT_SAFE_KEYS) as Record<string, unknown>), oauth2: 'CONNECTED' },
            signatureMeaning: `Notification mailbox connected (OAuth2, ${provider}); connection started by ${initiator.userId}`,
            ipAddress: req.ip, userAgent: req.headers['user-agent'], sessionId: initiator.sessionId ?? undefined,
          }, tx);
        });
      } catch (saveErr) {
        req.log.error({ err: saveErr }, 'OAuth2 callback could not save the tokens');
        return reply.type('text/html').send(`<html><body><h2>Error</h2><p>${OAUTH2_INTERNAL_ERROR}</p><script>window.close();</script></body></html>`);
      }

      invalidateNotificationConfigCache();
      // OAuth2 tokens saved successfully

      return reply.type('text/html').send(`<html><body>
        <h2 style="color:green">OAuth2 Authorization Successful!</h2>
        <p>Tokens have been saved. You can close this window.</p>
        <script>
          if (window.opener) { window.opener.postMessage({ type: 'oauth2-success' }, '*'); }
          setTimeout(function() { window.close(); }, 2000);
        </script>
      </body></html>`);
    } catch (err) {
      // This endpoint is PUBLIC (no JWT). A token-endpoint or network failure
      // keeps its reason — the admin needs it to fix the app registration — but a
      // database error is Prisma text (source path + SQL) and stays in the server
      // log (2026-10-21; CLAUDE.md strict audit).
      const name = (err as { name?: unknown })?.name;
      const isDatabaseError = typeof name === 'string' && name.startsWith('PrismaClient');
      if (isDatabaseError) req.log.error({ err }, 'OAuth2 callback failed on a database error');
      const msg = isDatabaseError
        ? OAUTH2_INTERNAL_ERROR
        : err instanceof Error ? err.message : String(err);
      return reply.type('text/html').send(`<html><body><h2>Error</h2><p>${escapeHtml(msg)}</p><script>window.close();</script></body></html>`);
    }
  });

  // GET /api/notification-settings/email/oauth2/status
  app.get('/email/oauth2/status', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['Notification Settings'],
      summary: 'Check OAuth2 token status',
      response: { 200: { type: 'object', properties: { configured: { type: 'boolean' }, hasRefreshToken: { type: 'boolean' }, tokenExpiresAt: { type: 'string' } } } },
    },
  }, async () => {
    const config = await prisma.systemConfig.findUnique({ where: { configKey: 'notification-email' } });
    // DB-10: a refresh token this server cannot read is no refresh token.
    const value = openConfigSecrets('notification-email', (config?.configValue ?? {}) as Record<string, unknown>).value;
    return {
      configured: !!value.oauth2Configured,
      hasRefreshToken: !!value.refreshToken,
      tokenExpiresAt: value.tokenExpiresAt ? new Date(Number(value.tokenExpiresAt)).toISOString() : null,
    };
  });

  // ====== SMS Configuration ======

  app.get('/sms', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['Notification Settings'],
      summary: 'Get SMS configuration',
      description: 'Retrieve the current SMS provider configuration. Secrets are masked.',
      response: { 200: { type: 'object', additionalProperties: true } },
    },
  }, async () => {
    const config = await prisma.systemConfig.findUnique({ where: { configKey: 'notification-sms' } });
    // twilioAuthToken, vonageApiSecret and (Audit 2026-09-24, B-F4) every HTTP-gateway header value, which
    // carries the gateway's API key: set = the mask (the PUT puts the stored value back), stored but unreadable
    // here (DB-10) = '', to type again.
    return maskConfigSecrets('notification-sms', (config?.configValue ?? {}) as Record<string, unknown>, MASK);
  });

  app.put('/sms', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['Notification Settings'],
      summary: 'Update SMS configuration',
      description: 'Configure SMS provider settings (Twilio, Vonage, or HTTP Gateway). HTTP Gateway covers MSG91 / Plivo / AfricasTalking / Kaleyra / custom backends via a configurable URL + body template.',
      body: {
        type: 'object',
        properties: {
          provider: { type: 'string', enum: ['twilio', 'vonage', 'http-gateway'] },
          enabled: { type: 'boolean' },
          defaultCountryCode: { type: 'string' },
          senderId: { type: 'string' },
          twilioAccountSid: { type: 'string' },
          twilioAuthToken: { type: 'string' },
          twilioFromNumber: { type: 'string' },
          vonageApiKey: { type: 'string' },
          vonageApiSecret: { type: 'string' },
          vonageFromNumber: { type: 'string' },
          httpGatewayUrl: { type: 'string' },
          httpGatewayMethod: { type: 'string', enum: ['GET', 'POST'] },
          httpGatewayHeaders: { type: 'object', additionalProperties: { type: 'string' } },
          httpGatewayBodyTemplate: { type: 'string' },
          httpGatewaySuccessRegex: { type: 'string' },
        },
      },
      response: {
        200: { type: 'object', properties: { success: { type: 'boolean' } } },
        ...errorResponses,
      },
    },
  }, async (req, reply) => {
    // INJ-07 (security audit 2026-12-10): a success pattern being saved must compile and answer
    // within its time limit. Checked BEFORE the signature (D03-09): a refused save costs no password.
    const successPattern = (req.body as { httpGatewaySuccessRegex?: unknown } | null)?.httpGatewaySuccessRegex;
    if (typeof successPattern === 'string' && successPattern.trim() !== '') {
      const problem = smsSuccessPatternProblem(successPattern.trim());
      if (problem === 'invalid') throw new AppError(400, 'SMS_SUCCESS_PATTERN_INVALID', 'The success pattern is not a valid regular expression.');
      if (problem === 'timeout') {
        throw new AppError(400, 'SMS_SUCCESS_PATTERN_TOO_SLOW',
          'The success pattern takes too long to check on a gateway reply (for example a repeated group such as (a+)+). Simplify it.');
      }
    }
    const { ok } = await enforceReauth('UPDATE_SMS_CONFIG', req, reply);
    if (!ok) return;

    const body = req.body as Record<string, unknown>;
    const ctx = buildContext(req);

    const sensitiveKeys = ['twilioAuthToken', 'vonageApiSecret'];
    const existing = await prisma.systemConfig.findUnique({ where: { configKey: 'notification-sms' } });
    const existingValue = (existing?.configValue ?? {}) as Record<string, unknown>;
    for (const key of sensitiveKeys) { if (body[key] === MASK) body[key] = existingValue[key]; }
    // B-F4 (cont.): a header value that comes back masked keeps its stored value.
    if (body.httpGatewayHeaders && typeof body.httpGatewayHeaders === 'object') {
      const storedHeaders = (existingValue.httpGatewayHeaders ?? {}) as Record<string, unknown>;
      body.httpGatewayHeaders = Object.fromEntries(
        Object.entries(body.httpGatewayHeaders as Record<string, unknown>).map(([k, v]) => [k, v === MASK ? storedHeaders[k] : v]),
      );
    }

    // P5-05 (2026-10-21): merge, never replace - see the email handler.
    const mergedSms = { ...existingValue, ...body };
    // The change and its audit row commit together or not at all (2026-12-03);
    // the config cache is dropped only once the new value is committed.
    await prisma.$transaction(async (tx) => {
      // DB-10: a masked field came back as its stored (scrambled) value, kept; a typed one is scrambled.
      await tx.systemConfig.upsert({
        where: { configKey: 'notification-sms' },
        update: { configValue: sealConfigSecrets('notification-sms', mergedSms) as any, updatedBy: ctx.userId },
        create: { configKey: 'notification-sms', configValue: sealConfigSecrets('notification-sms', mergedSms) as any, configType: 'notification', requiresReauth: false, updatedBy: ctx.userId },
      });
      await auditLog({
        userId: ctx.userId, userRole: ctx.userRole, action: 'UPDATE_SMS_CONFIG', targetType: 'system_config', targetId: 'notification-sms',
        beforeValue: existing ? maskSecrets(existingValue, SMS_AUDIT_SAFE_KEYS) : undefined,
        afterValue: maskSecrets(mergedSms, SMS_AUDIT_SAFE_KEYS),
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      }, tx);
    });
    invalidateNotificationConfigCache();
    return { success: true };
  });

  app.post('/sms/test', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['Notification Settings'],
      summary: 'Test SMS configuration',
      description: 'Send a test SMS to verify provider configuration.',
      body: { type: 'object', required: ['recipient'], properties: { recipient: { type: 'string' } } },
      response: { 200: { type: 'object', properties: { success: { type: 'boolean' }, message: { type: 'string' }, error: { type: 'string' } } } },
    },
  }, async (req) => {
    const { recipient } = req.body as { recipient: string };
    const result = await sendTestNotification('SMS', recipient);
    await auditTestSend(req, 'SMS', recipient, result.success);
    return { success: result.success, message: result.success ? `Test SMS sent to ${recipient}` : undefined, error: result.error };
  });

  // POST /send (manual e-mail / SMS to any recipient) was REMOVED 2026-10-22
  // (security assessment 06, SEC-03, operator decision): nothing in the web app or
  // the tablet called it, and it let any CONFIG_UPDATE holder message anyone with
  // no signature, no audit row and no sender recorded. Notifications go out only
  // through the rule dispatcher and the two audited test-sends above.

  // ====== Notification Logs ======

  // WAPT-06 (2026-12-16, DECISIONS #85): SUPER_ADMIN only, like the Notification Rules / Logs pages (was CONFIG_READ).
  app.get('/logs', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['Notification Settings'],
      summary: 'Get notification delivery logs',
      description: 'Retrieve paginated notification delivery logs with optional filters.',
      querystring: {
        type: 'object',
        properties: {
          page: { type: 'integer', minimum: 1, default: 1 },
          limit: { type: 'integer', minimum: 1, default: 25 },
          channel: { type: 'string', enum: ['EMAIL', 'SMS'] },
          status: { type: 'string', enum: ['PENDING', 'SENT', 'DELIVERED', 'FAILED', 'RETRYING'] },
          startDate: { type: 'string' },
          endDate: { type: 'string' },
          search: { type: 'string' },
        },
      },
      response: {
        200: { type: 'object', properties: { data: { type: 'array', items: { type: 'object', additionalProperties: true } }, total: { type: 'integer' }, page: { type: 'integer' }, limit: { type: 'integer' }, totalPages: { type: 'integer' } } },
      },
    },
  }, async (req) => {
    const query = req.query as { page?: number; limit?: number; channel?: string; status?: string; startDate?: string; endDate?: string; search?: string };
    const page = query.page ?? 1;
    const limit = query.limit ?? 25;
    const where: Record<string, unknown> = {};
    if (query.channel) where.channel = query.channel;
    if (query.status) where.status = query.status;
    if (query.startDate || query.endDate) {
      where.createdAt = {};
      // A bare date is the local day at both ends (lib/date-range-guard.ts).
      if (query.startDate) (where.createdAt as any).gte = rangeStartOrThrow(query.startDate, 'startDate');
      if (query.endDate) (where.createdAt as any).lte = rangeEndOrThrow(query.endDate, 'endDate');
    }
    if (query.search) {
      where.OR = [
        { recipient: { contains: query.search, mode: 'insensitive' } },
        { subject: { contains: query.search, mode: 'insensitive' } },
      ];
    }

    const [data, total] = await Promise.all([
      prisma.notificationLog.findMany({ where: where as any, orderBy: { createdAt: 'desc' }, skip: (page - 1) * limit, take: limit }),
      prisma.notificationLog.count({ where: where as any }),
    ]);

    return { data, total, page, limit, totalPages: Math.ceil(total / limit) };
  });

  // WAPT-06 (2026-12-16, DECISIONS #85): SUPER_ADMIN only, like the Notification Rules / Logs pages (was CONFIG_READ).
  app.get('/logs/stats', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['Notification Settings'],
      summary: 'Get notification delivery statistics',
      response: { 200: { type: 'object', properties: { email: { type: 'object', additionalProperties: { type: 'integer' } }, sms: { type: 'object', additionalProperties: { type: 'integer' } }, total: { type: 'integer' } } } },
    },
  }, async () => {
    const [emailSent, emailFailed, smsSent, smsFailed, total] = await Promise.all([
      prisma.notificationLog.count({ where: { channel: 'EMAIL', status: 'SENT' } }),
      prisma.notificationLog.count({ where: { channel: 'EMAIL', status: 'FAILED' } }),
      prisma.notificationLog.count({ where: { channel: 'SMS', status: 'SENT' } }),
      prisma.notificationLog.count({ where: { channel: 'SMS', status: 'FAILED' } }),
      prisma.notificationLog.count(),
    ]);
    return { email: { sent: emailSent, failed: emailFailed }, sms: { sent: smsSent, failed: smsFailed }, total };
  });

  // WAPT-06 (2026-12-16, DECISIONS #85): SUPER_ADMIN only, like the Notification Rules / Logs pages (was CONFIG_UPDATE).
  app.delete('/logs/:id', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['Notification Settings'],
      summary: 'Delete a notification log entry',
      params: { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } },
      response: { 200: { type: 'object', properties: { success: { type: 'boolean' } } } },
    },
  }, async (req, reply) => {
    const { ok: reauthOk } = await enforceReauth('DELETE_NOTIFICATION_LOG', req, reply);
    if (!reauthOk) return;
    const { id } = req.params as { id: string };
    // Fetch first: gives a real 404 (Prisma's P2025 on a missing id surfaced as a
    // 500) AND captures the dispatch evidence before the row is destroyed.
    const existing = await prisma.notificationLog.findUnique({ where: { id } });
    if (!existing) throw new NotFoundError('Notification log not found');

    const ctx = buildContext(req);
    await prisma.$transaction(async (tx) => {
      await tx.notificationLog.delete({ where: { id } });
      // DB-08 (security audit 2026-12-10): the delete BEFORE its audit row, so a
      // refused delete uses up no audit chain position (positions come from a
      // sequence; a rolled-back row left a gap verify-chain reports as a deletion).
      await auditLog({
        userId: ctx.userId, userRole: ctx.userRole,
        action: 'NOTIFICATION_LOG_DELETED',
        targetType: 'notification_log', targetId: id,
        beforeValue: {
          channel: existing.channel, status: existing.status, recipient: existing.recipient,
          subject: existing.subject, templateId: existing.templateId,
          triggeredBy: existing.triggeredBy, sentAt: existing.sentAt, createdAt: existing.createdAt,
        },
        signatureMeaning: `${existing.channel} delivery log to "${existing.recipient}" permanently deleted`,
        ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, sessionId: ctx.sessionId,
      }, tx);
    });

    return { success: true };
  });

  // ====== Notification Templates ======

  // WAPT-06 (2026-12-16, DECISIONS #85): SUPER_ADMIN only, like the Notification Rules / Logs pages (was CONFIG_READ).
  app.get('/templates', {
    preHandler: [app.requireSuperAdmin()],
    schema: { tags: ['Notification Settings'], summary: 'List notification templates', response: { 200: { type: 'array', items: { type: 'object', additionalProperties: true } } } },
  }, async () => prisma.notificationTemplate.findMany({ orderBy: { name: 'asc' } }));

  /**
   * AZ-10 / D03-09: a template name already taken is refused before the password, not by the unique index after
   * it (that refusal cost a signature and named a "concurrent change"). The index still decides two saves at once.
   */
  const assertTemplateNameFree = async (name: string, exceptId?: string) => {
    const taken = await prisma.notificationTemplate.findUnique({ where: { name }, select: { id: true } });
    if (taken && taken.id !== exceptId) throw new ConflictError(`A template named "${name}" already exists.`);
  };

  // AZ-10 (operator 2026-12-14 "Super Admin only + same row", DECISIONS #77): template writes are SUPER_ADMIN only,
  // like their page (Notification Rules, RequireRole SUPER_ADMIN), and take the rules' password row,
  // MANAGE_NOTIFICATION_RULES (policy-driven). They took CONFIG_UPDATE and no signature. Existence is checked before
  // the signature (D03-09). The list stays on CONFIG_READ.
  app.post('/templates', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['Notification Settings'],
      summary: 'Create notification template',
      body: {
        type: 'object',
        required: ['name', 'channel', 'bodyTemplate'],
        properties: { name: { type: 'string' }, channel: { type: 'string', enum: ['EMAIL', 'SMS'] }, subject: { type: 'string' }, bodyTemplate: { type: 'string' }, description: { type: 'string' }, variables: { type: 'array', items: { type: 'string' } } },
      },
      response: { 200: { type: 'object', additionalProperties: true } },
    },
  }, async (req, reply) => {
    const body = req.body as any;
    await assertTemplateNameFree(body.name);
    const { ok } = await enforceReauth('MANAGE_NOTIFICATION_RULES', req, reply);
    if (!ok) return;
    // Audit 2026-09-24: template CRUD wrote no audit row at all — a template is
    // the wording of every outbound notification, so its edits are a record.
    return prisma.$transaction(async (tx) => {
      const created = await tx.notificationTemplate.create({ data: { name: body.name, channel: body.channel, subject: body.subject, bodyTemplate: body.bodyTemplate, description: body.description, variables: body.variables, createdBy: req.user.username } });
      await auditLog({
        userId: req.user.username, userRole: req.user.role,
        action: 'NOTIFICATION_TEMPLATE_CREATED', targetType: 'notification_template', targetId: created.id,
        afterValue: { name: created.name, channel: created.channel, subject: created.subject, bodyTemplate: created.bodyTemplate, description: created.description, variables: created.variables },
        ipAddress: req.ip, userAgent: req.headers['user-agent'], sessionId: req.user.sessionId,
      }, tx);
      return created;
    });
  });

  app.put('/templates/:id', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['Notification Settings'],
      summary: 'Update notification template',
      params: { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } },
      body: { type: 'object', additionalProperties: false, properties: { name: { type: 'string' }, subject: { type: 'string' }, bodyTemplate: { type: 'string' }, description: { type: 'string' }, variables: { type: 'array', items: { type: 'string' } }, isActive: { type: 'boolean' } } },
      response: { 200: { type: 'object', additionalProperties: true } },
    },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!(await prisma.notificationTemplate.findUnique({ where: { id }, select: { id: true } }))) {
      throw new NotFoundError('Notification template not found');
    }
    const named = (req.body as { name?: unknown }).name;
    if (typeof named === 'string') await assertTemplateNameFree(named, id);
    const { ok } = await enforceReauth('MANAGE_NOTIFICATION_RULES', req, reply);
    if (!ok) return;
    // Whitelist updatable fields — never spread req.body into Prisma (mass-assignment
    // guard; the schema's additionalProperties:false is belt, this is suspenders since
    // ajv is not configured with global removeAdditional). Provenance columns
    // (createdBy, channel, createdAt) are intentionally NOT updatable here.
    const body = req.body as Record<string, unknown>;
    const data: Record<string, unknown> = {};
    for (const key of ['name', 'subject', 'bodyTemplate', 'description', 'variables', 'isActive'] as const) {
      if (key in body) data[key] = body[key];
    }
    return prisma.$transaction(async (tx) => {
      const before = await tx.notificationTemplate.findUnique({ where: { id } });
      if (!before) throw new NotFoundError('Notification template not found');
      const updated = await tx.notificationTemplate.update({ where: { id }, data });
      const pick = (t: typeof before) => ({ name: t.name, subject: t.subject, bodyTemplate: t.bodyTemplate, description: t.description, variables: t.variables, isActive: t.isActive });
      await auditLog({
        userId: req.user.username, userRole: req.user.role,
        action: 'NOTIFICATION_TEMPLATE_UPDATED', targetType: 'notification_template', targetId: id,
        beforeValue: pick(before), afterValue: pick(updated),
        ipAddress: req.ip, userAgent: req.headers['user-agent'], sessionId: req.user.sessionId,
      }, tx);
      return updated;
    });
  });

  app.delete('/templates/:id', {
    preHandler: [app.requireSuperAdmin()],
    schema: {
      tags: ['Notification Settings'],
      summary: 'Delete notification template',
      params: { type: 'object', required: ['id'], properties: { id: { type: 'string', format: 'uuid' } } },
      response: { 200: { type: 'object', properties: { success: { type: 'boolean' } } } },
    },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!(await prisma.notificationTemplate.findUnique({ where: { id }, select: { id: true } }))) {
      throw new NotFoundError('Notification template not found');
    }
    const { ok } = await enforceReauth('MANAGE_NOTIFICATION_RULES', req, reply);
    if (!ok) return;
    await prisma.$transaction(async (tx) => {
      const before = await tx.notificationTemplate.findUnique({ where: { id } });
      if (!before) throw new NotFoundError('Notification template not found');
      await tx.notificationTemplate.delete({ where: { id } });
      // DB-08 (security audit 2026-12-10): the delete BEFORE its audit row, so a
      // refused delete uses up no audit chain position (positions come from a
      // sequence; a rolled-back row left a gap verify-chain reports as a deletion).
      await auditLog({
        userId: req.user.username, userRole: req.user.role,
        action: 'NOTIFICATION_TEMPLATE_DELETED', targetType: 'notification_template', targetId: id,
        beforeValue: { name: before.name, channel: before.channel, subject: before.subject, bodyTemplate: before.bodyTemplate, description: before.description, variables: before.variables, isActive: before.isActive },
        afterValue: { deleted: true },
        ipAddress: req.ip, userAgent: req.headers['user-agent'], sessionId: req.user.sessionId,
      }, tx);
    });
    return { success: true };
  });
}
