/**
 * At most MAX_LIST_ITEMS (5,000) items in any list of a JSON request body (SEC-15, security audit 2026-12-10;
 * operator 2026-12-14: "Limit to 5,000 per request").
 *
 * 38 of the 45 write routes that take a list had no `maxItems`: bulk review / approve / reject of filters, PM visits
 * and replacement rows, bulk stage approval, bulk delete of users / audit records / notifications, role and access
 * lists. Every item of a bulk decision writes an audit record under the ONE audit lock (lib/audit.ts), so one request
 * with a huge list held that lock for minutes and stalled every other save.
 *
 * One global hook, like the date-range guard, so a route added later is covered by default; a per-route `maxItems`
 * is what drifted. It runs at preValidation: after the body is parsed, BEFORE schema validation, the route's
 * permission check and any password (D03-09: an invalid request costs no signature and writes no REAUTH row). Every
 * array at any depth counts (an iterative walk; the 10 MB body limit bounds it). Not JSON (multipart uploads, raw
 * bodies) is not walked.
 *
 * One exemption, an operator decision; never add one without another:
 *   - sending a report for review, `POST /api/report-reviews` (2026-12-14): its `dataSnapshot` is the whole report
 *     table, one entry per row up to the export limit (15,000 on an install), stored as ONE record with one audit
 *     row, not a list of items acted on. The 10 MB body limit still bounds it.
 * The tablet's batch scan, `POST /api/filters/bulk-operate`, was exempt (uncapped since 2026-09-04) until WAPT-43
 * (operator 2026-12-19, "C", DECISIONS #103): it now has the same 5,000 limit. A real batch is a cart, 50-100 tags.
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import { MAX_LIST_ITEMS } from '@digilog/shared';

export { MAX_LIST_ITEMS };

/** `METHOD route` (the route as registered, `routeOptions.url`, without a trailing slash) whose lists are not limited. */
export const LIST_LIMIT_EXEMPT_ROUTES: ReadonlySet<string> = new Set([
  'POST /api/report-reviews',
]);

/** Whether a request to this matched route is exempt. A route registered as `/` under a prefix matches with and without the slash. */
export function isListLimitExempt(method: string, route: string | undefined): boolean {
  if (!route) return false;
  const path = route.length > 1 ? route.replace(/\/+$/, '') : route;
  return LIST_LIMIT_EXEMPT_ROUTES.has(`${method.toUpperCase()} ${path}`);
}

export type OversizedList = { field: string; items: number };

/** The first list longer than `max` anywhere in `body`, with its path (`entryIds`, `roles[2].permissions`), or null. */
export function findOversizedList(body: unknown, max: number = MAX_LIST_ITEMS): OversizedList | null {
  if (body === null || typeof body !== 'object' || Buffer.isBuffer(body)) return null;
  const stack: { value: unknown; path: string }[] = [{ value: body, path: '' }];
  while (stack.length > 0) {
    const { value, path } = stack.pop()!;
    if (Array.isArray(value)) {
      if (value.length > max) return { field: path || '(body)', items: value.length };
      for (let i = value.length - 1; i >= 0; i--) {
        const item = value[i];
        if (item !== null && typeof item === 'object') stack.push({ value: item, path: `${path}[${i}]` });
      }
    } else if (value !== null && typeof value === 'object' && !Buffer.isBuffer(value)) {
      for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        if (item !== null && typeof item === 'object') stack.push({ value: item, path: path ? `${path}.${key}` : key });
      }
    }
  }
  return null;
}

/** Global preValidation hook: 400 TOO_MANY_ITEMS for a list over the limit. */
export async function listSizeGuard(req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | void> {
  if (isListLimitExempt(req.method, req.routeOptions?.url)) return;
  const found = findOversizedList(req.body);
  if (!found) return;
  return reply.code(400).send({
    error: 'TOO_MANY_ITEMS',
    message: `"${found.field}" has ${found.items.toLocaleString('en-US')} items. At most ${MAX_LIST_ITEMS.toLocaleString('en-US')} are accepted in one request: send the rest in another.`,
    details: { field: found.field, items: found.items, max: MAX_LIST_ITEMS },
  });
}
