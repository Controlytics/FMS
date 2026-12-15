/**
 * The person a manual retirement / replacement record names as its performer
 * must be a real user (LOG-08, security audit 2026-12-10; DECISIONS #78).
 *
 * The Filter Data Management create forms and the replacement edit took any text
 * as "Performed By" and stored it as the record's performer, so a list could show
 * a name that belongs to nobody. The retirement edit already refused an unknown
 * user; now every door applies the same rule, through `storedUsername` (a typed
 * User ID, case ignored, never two accounts at random).
 *
 * The same value sent back unchanged is accepted as it stands: a record written
 * before this rule may hold a free-text name, and editing only its remarks must
 * not fail on the performer the edit form carries along.
 *
 * Checked BEFORE the signature (D03-09: an invalid request costs no password and
 * writes no REAUTH_* row) and again in the handler, with the same function.
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import { prisma } from '../../lib/prisma.js';
import { storedUsername } from '../../lib/username.js';

export type PerformerCheck =
  | { ok: true; username: string | undefined }
  | { ok: false; message: string };

/**
 * `username` is the stored spelling of the user to write, or undefined when the
 * performer is to stay as it is (not sent, empty, or sent back unchanged).
 */
export async function checkPerformer(typed: unknown, current?: string | null): Promise<PerformerCheck> {
  if (typed === undefined || typed === null) return { ok: true, username: undefined };
  const text = String(typed).trim();
  if (!text) return { ok: true, username: undefined };
  if (current != null && text === current) return { ok: true, username: undefined };
  const stored = await storedUsername(prisma, text);
  if (!stored) return { ok: false, message: `User "${text}" not found` };
  return { ok: true, username: stored };
}

/** The preHandler form, placed BEFORE requireDataEditReauth. */
export function performerPreHandler(
  field: 'performedBy' | 'retiredBy',
  current?: (req: FastifyRequest) => Promise<string | null | undefined>,
) {
  return async (req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | void> => {
    const typed = (req.body as Record<string, unknown> | undefined)?.[field];
    if (typed === undefined || typed === null || String(typed).trim() === '') return;
    const check = await checkPerformer(typed, current ? await current(req) : undefined);
    if (!check.ok) return reply.code(404).send({ error: 'NOT_FOUND', message: check.message });
  };
}

/** The performer a FILTER_RETIRED / FILTER_REPLACED row shows today (the lists read userName, else userId). */
export const shownPerformer = (row: { userName: string | null; userId: string | null } | null | undefined) =>
  row ? (row.userName ?? row.userId ?? null) : null;
