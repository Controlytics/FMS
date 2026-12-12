/**
 * G-03 (security audit 2026-12-10, operator "add 10/min"): the public employee
 * lookup returns a real name and role. With no limit a script read 120
 * employees in 1.8 s. It now answers at most 10 lookups a minute per address
 * (the same /64-aware key as the login limit), and the 11th gets 429.
 *
 * The shared test harness (test-helper.ts) does not register @fastify/rate-limit,
 * so this file builds the app the way app.ts does: the plugin with
 * `global: false` and `rateLimitKeyGenerator`, then the real auth plugin, error
 * handler and admin-request routes.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import authPlugin from '../plugins/auth.js';
import rbacPlugin from '../plugins/rbac.js';
import adminRequestRoutes, { USER_LOOKUP_RATE_LIMIT } from '../modules/admin-requests/routes.js';
import { buildErrorHandler } from '../lib/error-handler.js';
import { rateLimitKeyGenerator } from '../lib/rate-limit-key.js';

let app: FastifyInstance;

beforeAll(async () => {
  app = Fastify({ logger: false });
  await app.register(rateLimit, { global: false, keyGenerator: rateLimitKeyGenerator });
  await app.register(authPlugin);
  await app.register(rbacPlugin);
  app.setErrorHandler(buildErrorHandler({ log: app.log }));
  await app.register(adminRequestRoutes, { prefix: '/api/admin-requests' });
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

const lookup = (remoteAddress: string, username = 'g03-nobody') =>
  app.inject({ method: 'GET', url: `/api/admin-requests/user-lookup?username=${username}`, remoteAddress });

describe('G-03: the public employee lookup is rate-limited', () => {
  it('answers 10 lookups a minute from one address, refuses the 11th with 429, and keeps serving another address', async () => {
    expect(USER_LOOKUP_RATE_LIMIT).toEqual({ max: 10, timeWindow: '1 minute' });
    const codes: number[] = [];
    for (let i = 0; i < 10; i++) codes.push((await lookup('10.20.30.40', `g03-user-${i}`)).statusCode);
    expect(codes).toEqual(Array(10).fill(200));

    const refused = await lookup('10.20.30.40');
    expect(refused.statusCode).toBe(429);
    expect(typeof refused.json().message).toBe('string'); // the contact-admin form shows `message`

    // Another computer has its own budget.
    expect((await lookup('10.20.30.41')).statusCode).toBe(200);
  });

  it('keys an IPv6 caller on its /64, so rotating the host part buys no new budget', async () => {
    for (let i = 0; i < 10; i++) {
      expect((await lookup(`2001:db8:1:2::${(i + 1).toString(16)}`)).statusCode).toBe(200);
    }
    expect((await lookup('2001:db8:1:2::ff')).statusCode).toBe(429);
  });
});
