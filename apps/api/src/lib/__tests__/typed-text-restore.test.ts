/**
 * DECISIONS #83: the one-time restore of text the removed HTML cleaner escaped. The pairs below are what the old
 * cleaner (sanitize-html, recursiveEscape) really stored for each typed value, measured 2026-12-15 before the
 * package was removed: it decoded every entity first, then escaped only & < > (quotes never).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { restoreEscapedText, holdsEscapedText, TYPED_TEXT_RESTORE_MARKER_KEY } from '../typed-text-restore.js';
import { STARTUP_STEP_DEFS } from '../background-jobs.js';

/** [stored by the old cleaner, the text restored] */
const STORED: Array<[string, string]> = [
  ['R&amp;D', 'R&D'],
  ['He said "hi" &amp; \'z\'', 'He said "hi" & \'z\''],
  ['&lt;b&gt;y&lt;/b&gt; &amp; &lt;i&gt;', '<b>y</b> & <i>'],
  ['x &lt;y&gt;', 'x <y>'],
  ['https://gw/r?a=1&amp;b=2', 'https://gw/r?a=1&b=2'],
  ['&lt;script&gt;alert(1)&lt;/script&gt;', '<script>alert(1)</script>'],
  ['AT&amp;T&amp;', 'AT&T&'],
  ['dp &gt; 2 mm OK', 'dp > 2 mm OK'],
  // typed "&amp;lt;": the cleaner decoded it to "&lt;" and stored "&amp;lt;". One pass gives "&lt;" back,
  // three chained replaces would give "<".
  ['&amp;lt;', '&lt;'],
  ['&amp;amp;', '&amp;'],
];

/** What the old cleaner did to already-decoded text: escape & < > only. */
const escapeLikeTheOldCleaner = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

describe('restoreEscapedText (DECISIONS #83)', () => {
  it.each(STORED)('%j -> %j', (stored, typed) => {
    expect(restoreEscapedText(stored)).toBe(typed);
  });

  it('is the exact inverse of the old escaping, so nothing typed is lost or added', () => {
    for (const [stored] of STORED) expect(escapeLikeTheOldCleaner(restoreEscapedText(stored))).toBe(stored);
  });

  it.each([
    'Filter Room 1',
    'p   q \' r ©',   // the cleaner decoded &nbsp; &#39; &copy; to characters: nothing to restore
    'say &quot;q&quot;',           // never written by the cleaner (quotes were left alone): left as is
    '&#39; &nbsp; &copy;',
    'a & b < c > d',               // already as typed
    '',
  ])('leaves %j unchanged', (value) => {
    expect(restoreEscapedText(value)).toBe(value);
  });
});

describe('holdsEscapedText', () => {
  it('finds only the three escapes the cleaner wrote', () => {
    for (const [stored] of STORED) expect(holdsEscapedText(stored)).toBe(true);
    for (const v of ['R&D', 'a < b', '&quot;', '&#39;', '&nbsp;', '', 'amp; lt;']) expect(holdsEscapedText(v)).toBe(false);
  });

  it('is false for anything that is not text', () => {
    for (const v of [null, undefined, 5, { a: '&amp;' }, ['&amp;']]) expect(holdsEscapedText(v)).toBe(false);
  });

  it('gives the same answer every time (no global-regex lastIndex carried between calls)', () => {
    expect([1, 2, 3].map(() => holdsEscapedText('R&amp;D'))).toEqual([true, true, true]);
  });
});

describe('wiring: the step runs once at API start, only on the marker the upgrade leaves', () => {
  const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

  it('app.ts registers it and runs it at start-up', () => {
    const app = read('../../app.ts');
    expect(app).toContain("registerJob('typed_text_restore', restoreEscapedTypedText);");
    expect(app).toContain("await runJob('typed_text_restore', 'start-up');");
  });

  it('it is listed on the Services page as a start-up step', () => {
    expect(STARTUP_STEP_DEFS.map((d) => d.id)).toContain('typed_text_restore');
  });

  it('the migration leaves exactly this marker, only when escaped text exists, and changes no table', () => {
    const sql = read('../../../prisma/migrations/20261215100000_typed_text_restore_marker/migration.sql');
    expect(sql).toContain(`'${TYPED_TEXT_RESTORE_MARKER_KEY}'`);
    expect(sql).toMatch(/WHERE EXISTS/);
    expect(sql).toMatch(/ON CONFLICT \("config_key"\) DO NOTHING/);
    expect(sql.replace(/--.*$/gm, '')).not.toMatch(/\b(ALTER|CREATE|DROP|UPDATE|DELETE|TRUNCATE)\b/i);
  });
});
