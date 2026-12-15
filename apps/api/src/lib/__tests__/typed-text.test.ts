import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { typedText, trimStrings } from '../typed-text.js';

/**
 * DECISIONS #83 (operator 2026-12-15, "Save exactly as typed"): text is stored as the user typed it, trimmed.
 * The old `stripHtml` (sanitize-html, recursiveEscape) stored "dp > 2 mm OK" as "dp &gt; 2 mm OK" and "R&D" as
 * "R&amp;D"; every screen, PDF, Excel file and e-mail treats stored text as text and escapes it itself.
 */
describe('typedText', () => {
  it('keeps &, < and > exactly as typed', () => {
    expect(typedText('Wear & tear')).toBe('Wear & tear');
    expect(typedText('temp < 5')).toBe('temp < 5');
    expect(typedText('dp > 2 mm OK')).toBe('dp > 2 mm OK');
    expect(typedText('R&D')).toBe('R&D');
  });

  it('keeps markup as the text it is (shown as text everywhere, never run)', () => {
    expect(typedText('<b>Wash</b> In')).toBe('<b>Wash</b> In');
    expect(typedText('<script>alert(1)</script>')).toBe('<script>alert(1)</script>');
  });

  it('keeps text that already looks like an entity as typed (never decoded, never escaped again)', () => {
    expect(typedText('&amp; &lt;b&gt;')).toBe('&amp; &lt;b&gt;');
  });

  it('trims surrounding whitespace only', () => {
    expect(typedText('  padded  text  ')).toBe('padded  text');
    expect(typedText('')).toBe('');
  });

  it('a missing value is empty and a number is its digits (as the old cleaner gave)', () => {
    expect(typedText(undefined)).toBe('');
    expect(typedText(null)).toBe('');
    expect(typedText(5)).toBe('5');
  });
});

describe('trimStrings', () => {
  it('trims every string, nested objects and arrays included, and keeps & < > as typed', () => {
    expect(trimStrings({ a: ' R&D ', b: { c: ' x < y ' }, list: [' <b>z</b> ', 5, null, { n: ' q ' }] }))
      .toEqual({ a: 'R&D', b: { c: 'x < y' }, list: ['<b>z</b>', 5, null, { n: 'q' }] });
  });

  it('leaves the skipped keys untouched (a password keeps its spaces)', () => {
    expect(trimStrings({ password: ' p a s s ', name: ' n ' }, ['password'])).toEqual({ password: ' p a s s ', name: 'n' });
  });

  it('keeps a Date as a Date (it is a value, not a group of fields)', () => {
    const when = new Date('2026-12-15T10:00:00Z');
    const out = trimStrings({ when, list: [when] });
    expect(out.when).toBe(when);
    expect(out.list[0]).toBe(when);
  });

  it('does not change the object it was given', () => {
    const input = { a: ' x ', b: { c: ' y ' } };
    trimStrings(input);
    expect(input).toEqual({ a: ' x ', b: { c: ' y ' } });
  });
});

describe('no text is escaped before it is stored', () => {
  // The guard behind #83: the escaping cleaner (sanitize-html) must not come back through a side door.
  const SRC = path.resolve(__dirname, '..', '..');
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) { if (name !== '__tests__' && name !== 'node_modules') walk(full); }
      else if (/\.ts$/.test(name) && !/\.test\.ts$/.test(name)) files.push(full);
    }
  };
  walk(SRC);

  it('no API source imports sanitize-html or the removed lib/sanitize', () => {
    const offenders = files.filter((f) => /from ['"]sanitize-html['"]|lib\/sanitize\.js|['"]\.\/sanitize\.js['"]/.test(readFileSync(f, 'utf8')));
    expect(offenders.map((f) => path.relative(SRC, f))).toEqual([]);
  });
});
