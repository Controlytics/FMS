import { rename, writeFile } from 'node:fs/promises';

/**
 * Write a small status file whole and swap it into place, so a reader never sees half a file.
 *
 * Windows refuses the swap (EPERM / EACCES / EBUSY) while anything has the old file open for a moment: the page
 * polling it, an antivirus scan, the indexer. Found by the sandbox test of Setup (2026-12-25): the check of an uploaded
 * backup ended as "could not be checked" because the page read the record at that instant. So the swap is tried again
 * for about 3 seconds; any other error, or a file that stays locked, is thrown.
 */
const LOCKED = new Set(['EPERM', 'EACCES', 'EBUSY']);
const TRIES = 60;
/** 10-90 ms, random: with a fixed wait a steady poll and the retries can meet on the same tick every time. */
const waitMs = () => 10 + Math.random() * 80;

export async function replaceFile(path: string, text: string): Promise<void> {
  const tmp = `${path}.tmp`;
  await writeFile(tmp, text, 'utf8');
  for (let attempt = 1; ; attempt++) {
    try {
      await rename(tmp, path);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (!LOCKED.has(code) || attempt >= TRIES) throw err;
      await new Promise((resolve) => setTimeout(resolve, waitMs()));
    }
  }
}
