/**
 * INJ-09 (security audit 2026-12-10, fixed 2026-12-15): the e-mail OAuth2 return address trusts a forwarded host only
 * from a proxy the server trusts. Real Fastify instances (their own host / protocol getters), one per proxy setting.
 */
import { describe, it, expect, afterEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { oauth2RedirectUri, OAUTH2_CODE_PATH } from '../oauth-redirect-uri.js';

const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map((a) => a.close())); });

async function appWith(trustProxy: boolean) {
  const app = Fastify({ trustProxy });
  app.get('/uri', async (req) => ({ uri: oauth2RedirectUri(req) }));
  apps.push(app);
  return app;
}
const ask = async (app: FastifyInstance, headers: Record<string, string>) =>
  (await app.inject({ method: 'GET', url: '/uri', headers })).json().uri as string;
const FORWARDED = { host: 'fms.site.local:3000', 'x-forwarded-host': 'attacker.example', 'x-forwarded-proto': 'https' };

describe('oauth2RedirectUri', () => {
  it('no trusted proxy (this server\'s default): the forwarded headers are ignored', async () => {
    const app = await appWith(false);
    expect(await ask(app, FORWARDED)).toBe(`http://fms.site.local:3000${OAUTH2_CODE_PATH}`);
  });

  it('a trusted proxy (TRUST_PROXY): its forwarded host and scheme are used', async () => {
    const app = await appWith(true);
    expect(await ask(app, FORWARDED)).toBe(`https://attacker.example${OAUTH2_CODE_PATH}`);
  });

  it('the scheme is the connection\'s own: an HTTPS request gives https, never a fixed http', () => {
    expect(oauth2RedirectUri({ protocol: 'https', host: 'glsfms.example.com' })).toBe(`https://glsfms.example.com${OAUTH2_CODE_PATH}`);
    expect(oauth2RedirectUri({ protocol: 'https', host: '' })).toBe(`https://localhost:3000${OAUTH2_CODE_PATH}`);
  });
});
