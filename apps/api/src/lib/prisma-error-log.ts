/**
 * LOG-01 (security audit 2026-12-10): a Prisma error is logged WITHOUT Prisma's own text.
 *
 * A Prisma request error's message renders the call it refused, arguments included:
 * `createdAt: "<what was sent>"`, a raw query's `invalid input syntax for type uuid: "<value>"`,
 * plus the source lines around the call. Logged whole (the `err` serializer, the `[prisma]`
 * error event), every value that reached a refused query was copied into `error/` and
 * `database/`, files kept 7 days, readable on the server and zipped by collect-logs.ps1.
 *
 * What is kept is the part that says WHERE and WHAT, never a value: the error class, its
 * P-code, the Prisma call (`prisma.user.findMany()`), the source location Prisma names,
 * the argument name, the database error code, the model / target fields from `meta`, and
 * the stack frames. An initialization error (database unreachable, wrong login) keeps its
 * text: it names a host and an account, no request values, and it is what an operator needs.
 *
 * Pure: no Prisma import (lib/logger.ts loads it before anything else).
 */

/** Prisma errors whose message can carry request values. */
const VALUE_BEARING = new Set([
  'PrismaClientKnownRequestError',
  'PrismaClientUnknownRequestError',
  'PrismaClientValidationError',
  'PrismaClientRustPanicError',
]);

/** `meta` keys that hold names (model, columns, constraint), never values. */
const NAME_META_KEYS = ['modelName', 'target', 'field_name', 'column_name', 'constraint'] as const;

export const PRISMA_TEXT_WITHHELD = "Prisma's own text is not logged: it can contain the values that were sent";

const NAME = /^[\w$.-]{1,80}$/;

/** The Prisma class an error is, by `name` (what Prisma sets) or by its constructor (what pino prints). */
function prismaClassOf(e: unknown): string | undefined {
  if (!e || typeof e !== 'object') return undefined;
  const name = (e as { name?: unknown }).name;
  if (typeof name === 'string' && VALUE_BEARING.has(name)) return name;
  const ctor = (e as { constructor?: { name?: unknown } }).constructor?.name;
  return typeof ctor === 'string' && VALUE_BEARING.has(ctor) ? ctor : undefined;
}

export function isValueBearingPrismaError(e: unknown): e is Error & { code?: unknown; meta?: unknown } {
  return prismaClassOf(e) !== undefined;
}

/** A value-free summary of a Prisma message (the thrown error's, or a `[prisma]` log event's). */
export function summarizePrismaText(text: string): string {
  const parts: string[] = [];
  const call = /Invalid `(prisma(?:\.[\w$]+)+)\(\)` invocation/.exec(text);
  if (call) parts.push(`${call[1]}()`);
  const at = /invocation in\r?\n([^\r\n]+?:\d+:\d+)/.exec(text);
  if (at) parts.push(`at ${at[1].trim()}`);
  const arg = /argument `([\w$]{1,80})`/.exec(text);
  if (arg) parts.push(`argument ${arg[1]}`);
  const db = /PostgresError \{ code: "([0-9A-Z]{5})"/.exec(text) ?? /Raw query failed\. Code: `([0-9A-Z]{5})`/.exec(text);
  if (db) parts.push(`database code ${db[1]}`);
  parts.push(`[${PRISMA_TEXT_WITHHELD}]`);
  return parts.join('; ');
}

function metaNames(meta: unknown): string[] {
  if (!meta || typeof meta !== 'object') return [];
  const out: string[] = [];
  for (const key of NAME_META_KEYS) {
    const v = (meta as Record<string, unknown>)[key];
    const names = (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === 'string' && NAME.test(x));
    if (names.length) out.push(`${key} ${names.join(', ')}`);
  }
  // A raw query's database code sits in meta, not in the message's PostgresError form.
  const code = (meta as Record<string, unknown>).code;
  if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) out.push(`database code ${code}`);
  return out;
}

/** The `{ type, code?, message, stack }` the log formatter prints, with no request value in it. */
export function prismaErrorForLog(err: Error & { code?: unknown; meta?: unknown }): Record<string, unknown> {
  const type = prismaClassOf(err) ?? err.name;
  const summary = summarizePrismaText(String(err.message ?? ''));
  const extra = metaNames(err.meta).filter((p) => !summary.includes(p));
  const message = extra.length ? summary.replace(`; [${PRISMA_TEXT_WITHHELD}]`, `; ${extra.join('; ')}; [${PRISMA_TEXT_WITHHELD}]`) : summary;
  // Only real frames (`at fn (file:line:col)`): the lines above them are the message, source snippet included.
  const frames = String(err.stack ?? '').split(/\r?\n/).filter((l) => /^\s+at\s.*:\d+:\d+\)?$/.test(l));
  const out: Record<string, unknown> = { type, message, stack: [`${type}: ${message}`, ...frames].join('\n') };
  if (typeof err.code === 'string' && NAME.test(err.code)) out.code = err.code;
  return out;
}

/**
 * A `[prisma]` log event's text (lib/prisma.ts): summarized when it is a request error (it
 * names the call or the database's refusal), kept as it is otherwise - a lost connection or
 * an exhausted pool says so without any request value.
 */
export function prismaEventTextForLog(text: string): string {
  return /Invalid `prisma|PostgresError|ConnectorError|Raw query failed/.test(text) ? summarizePrismaText(text) : text;
}

type StdErrSerializer = (e: Error) => Record<string, unknown>;

/**
 * The logger's `err` serializer: pino's own for every error, the value-free form for a
 * Prisma request error, and for an error CAUSED by one (pino's serializer copies a cause's
 * message into the parent's).
 */
export function makeErrSerializer(std: StdErrSerializer): (e: unknown) => unknown {
  return (e: unknown) => {
    if (isValueBearingPrismaError(e)) return prismaErrorForLog(e);
    if (!(e instanceof Error)) return std(e as Error);
    const seen = new Set<unknown>();
    let cause: unknown = (e as { cause?: unknown }).cause;
    while (cause && !seen.has(cause)) {
      if (isValueBearingPrismaError(cause)) {
        const safe = prismaErrorForLog(cause);
        return {
          type: e.constructor?.name ?? e.name,
          message: `${e.message}; caused by ${safe.type}: ${safe.message}`,
          stack: `${String(e.stack ?? '')}\ncaused by: ${safe.stack}`,
        };
      }
      seen.add(cause);
      cause = (cause as { cause?: unknown }).cause;
    }
    return std(e);
  };
}
