/**
 * A big list page, read and sent in pieces (DB-06, security audit 2026-12-10,
 * DECISIONS #62; operator: "Send in pieces, no cap").
 *
 * `GET /api/audit` and `GET /api/debug/traces` keep NO page-size cap (operator
 * decision 2026-09-04). But one `findMany` of `limit` rows put the whole page
 * in the single API process's memory at once: `limit=3000000` over a one-year
 * audit trail is several GB, more than the heap, so one request could stop the
 * API for every user and tablet. A page larger than one piece (1,000 rows) is
 * now read a piece at a time and written to the answer as it is read, so the
 * process holds about one piece, whatever the page size.
 *
 * - The answer is the SAME JSON as an ordinary page (`data`, then the totals);
 *   only its delivery changes (chunked). Pages of 1,000 rows or fewer are not
 *   touched at all.
 * - The first piece is read at the page's OFFSET; every later one continues
 *   from the previous piece's last row (Prisma `cursor` on the unique `id`,
 *   compared inside the database), so a piece never re-walks the rows before it.
 * - The first piece and the count are read BEFORE anything is sent: a failure
 *   there (a time limit on a far page) is still an ordinary error answer. A
 *   failure in a later piece can only cut the answer short; the client then
 *   fails to parse it, which is a failure, never wrong data.
 * - Each piece is its own statement under the normal database time limits, and
 *   no transaction spans the pieces (one would hit the idle-in-transaction
 *   limit on a slow reader).
 * - A client that goes away stops the reads (the stream ends the generator).
 * - A row deleted while it is the cursor (a Super Admin hard delete at that
 *   very moment) ends the page early: the next piece starts after a row that no
 *   longer exists and Prisma returns nothing. Rare, and the short page is
 *   visible (`data` shorter than `limit`).
 */
import { Readable } from 'node:stream';
import type { FastifyReply } from 'fastify';
import { getLogger } from './logger.js';

const piecesLog = getLogger('page-pieces', 'database');

export const PAGE_PIECE_ROWS = 1000;

let pieceRows = PAGE_PIECE_ROWS;
/** Tests only: a smaller piece, so a short page crosses piece borders. null restores 1,000. */
export function __setPagePieceRowsForTest(n: number | null): void {
  pieceRows = n ?? PAGE_PIECE_ROWS;
}
export function pagePieceRows(): number {
  return pieceRows;
}
/** A page larger than one piece is read and sent in pieces. */
export function isPiecedPage(limit: number): boolean {
  return limit > pieceRows;
}

export interface PiecedPage<R> {
  /** The page's first piece, already read with `take: firstTake`. */
  first: R[];
  firstTake: number;
  /** Rows on the page (the caller's `limit`). */
  limit: number;
  /** The next piece: at most `take` rows after `last`, the previous piece's last row. */
  next(last: R, take: number): Promise<R[]>;
  /** One piece's rows, each as its JSON text (the route's own serializer). */
  render(rows: R[]): Promise<string[]>;
  /** The fields after `data` (total, page, ...), given how many rows were sent. */
  tail(sent: number): Record<string, unknown>;
}

/** The page's JSON text, a piece at a time. Exported for tests. */
export async function* piecedPageJson<R>(p: PiecedPage<R>): AsyncGenerator<string> {
  yield '{"data":[';
  let sent = 0;
  let piece = p.first;
  let asked = p.firstTake;
  while (piece.length > 0) {
    const texts = await p.render(piece);
    yield (sent > 0 ? ',' : '') + texts.join(',');
    sent += piece.length;
    // A short piece is the end of the matching rows.
    if (sent >= p.limit || piece.length < asked) break;
    asked = Math.min(pieceRows, p.limit - sent);
    piece = await p.next(piece[piece.length - 1], asked);
  }
  const tail = JSON.stringify(p.tail(sent));
  yield tail === '{}' ? ']}' : `],${tail.slice(1)}`;
}

/** Sends the page as one chunked JSON answer. */
export function sendPiecedPage<R>(reply: FastifyReply, page: PiecedPage<R>): FastifyReply {
  reply.type('application/json; charset=utf-8');
  const stream = Readable.from(piecedPageJson(page), { objectMode: false });
  // A later piece that fails cuts the answer short after its 200 status line was
  // sent, so the request log alone would show a success: say why here.
  stream.on('error', (err) => {
    piecesLog.error({ reqId: reply.request.id, url: reply.request.url, err }, 'A page sent in pieces stopped part-way: a later piece could not be read. The client received an incomplete answer.');
  });
  return reply.send(stream);
}
