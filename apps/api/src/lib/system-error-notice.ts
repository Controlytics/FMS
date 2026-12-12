/**
 * LOG-01 (security audit 2026-12-10): what the SYSTEM_ERROR notification says.
 *
 * It goes out by e-mail / SMS to whoever the notification rules name, so it carries no error
 * TEXT (a Prisma message renders the values a query refused; any message may hold data) and no
 * query string (a search term, an OAuth `code`). It names the error class, a code when the
 * error has a plain one, the ROUTE (`/api/filters/:id/advance`, not the address with its ids
 * and query) and the request id: the server's error log has the whole line under that id
 * (`reqId`, the error handler's "Unhandled error" line).
 *
 * The variable names stay `errorType` / `errorMessage` / `url` / `timestamp`: saved rule
 * templates use them.
 */
import type { FastifyRequest } from 'fastify';

const CLASS_NAME = /^[A-Za-z_$][\w$]{0,79}$/;
const PLAIN_CODE = /^[A-Z][A-Z0-9_]{1,59}$/;

export function systemErrorNoticeVariables(err: Error, req: FastifyRequest, now: Date = new Date()): Record<string, string> {
  const className = err?.constructor?.name;
  const code = (err as { code?: unknown })?.code;
  const route = req.routeOptions?.url;
  const path = typeof req.url === 'string' ? req.url.split(/[?#]/)[0] : '';
  return {
    errorType: typeof className === 'string' && CLASS_NAME.test(className) ? className : 'Error',
    errorMessage:
      `An internal error happened on the server${typeof code === 'string' && PLAIN_CODE.test(code) ? ` (code ${code})` : ''}. `
      + `Reference ${String(req.id)}: the server's error log has the details.`,
    url: (typeof route === 'string' && route) || path || 'N/A',
    timestamp: now.toISOString(),
  };
}
