import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, open, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { replaceFile } from '../replace-file.js';

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'replace-file-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true, maxRetries: 5 }); });

describe('replaceFile (2026-12-25: a backup check failed because the page was reading its record)', () => {
  it('waits while someone has the file open, then replaces it whole and leaves no .tmp', async () => {
    const f = join(dir, 'a.json');
    await writeFile(f, 'old');
    const reader = await open(f, 'r');
    const done = replaceFile(f, 'new');
    await new Promise((r) => setTimeout(r, 300));
    await reader.close();
    await done;
    expect(await readFile(f, 'utf8')).toBe('new');
    expect(await readdir(dir)).toEqual(['a.json']);
  });

  it('every write arrives while a page polls the file, and no read sees half a file', async () => {
    const f = join(dir, 'b.json');
    await writeFile(f, JSON.stringify({ n: 0 }));
    let stop = false;
    let bad = 0;
    const poll = (async () => {
      while (!stop) {
        try { JSON.parse(await readFile(f, 'utf8')); } catch { bad++; }
        await new Promise((r) => setTimeout(r, 1));
      }
    })();
    for (let n = 1; n <= 40; n++) await replaceFile(f, JSON.stringify({ n }));
    stop = true;
    await poll;
    expect(JSON.parse(await readFile(f, 'utf8'))).toEqual({ n: 40 });
    expect(bad).toBe(0);
  });

  it('another error is thrown at once', async () => {
    await expect(replaceFile(join(dir, 'no-such-folder', 'c.json'), 'x')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('the backup module swaps files only through it', () => {
    const src = join(__dirname, '..', '..', 'modules', 'backup');
    const bare = readdirSync(src).filter((n) => n.endsWith('.ts') && /\brename\(/.test(readFileSync(join(src, n), 'utf8')));
    expect(bare).toEqual([]);
  });
});
