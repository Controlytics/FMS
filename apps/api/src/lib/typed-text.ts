/**
 * Text a user types is stored EXACTLY as typed, only trimmed (operator 2026-12-15, DECISIONS #83).
 *
 * This replaces `lib/sanitize.ts` (`stripHtml` / `sanitizeStrings`, sanitize-html with
 * `disallowedTagsMode: 'recursiveEscape'`), which 11 services ran on their text fields since 2026-04. It did not
 * remove markup, it turned every `&`, `<` and `>` into `&amp;`, `&lt;` and `&gt;` before saving, so:
 *   - a stage remark "dp > 2 mm OK" was saved, and shown in the Cleaning Record, its PDF and Excel, as
 *     "dp &gt; 2 mm OK" (a GMP record that does not say what the operator wrote);
 *   - a department "R&D" showed "R&amp;D", and an e-mail showed it escaped twice;
 *   - a replacement-schedule row for an AHU named "AHU 1&2" was refused: "No AHU named AHU 1&amp;2";
 *   - a name within the length limit could overflow its column after escaping (VAPT-5).
 * It protected nothing: every place that shows stored text treats it as TEXT. React escapes on render (the web
 * has no dangerouslySetInnerHTML / innerHTML), PDFs and Excel files are text, and e-mail templates escape each
 * value in HTML mode (`notification-delivery/template-engine.ts` `resolveTemplate`). A NEW place that puts stored
 * text into HTML must escape it there (`escapeHtml`), never rely on the stored copy being escaped.
 */

/** The text as typed, without surrounding spaces. A missing value is '' (as the old cleaner gave), a number its digits. */
export function typedText(value: unknown): string {
  return value == null ? '' : String(value).trim();
}

/**
 * Trim every string in an object (nested objects and arrays included). Non-text values are kept as they are;
 * `skipKeys` are left untouched (a password keeps its spaces).
 */
export function trimStrings<T extends Record<string, any>>(obj: T, skipKeys: string[] = []): T {
  const result = { ...obj };
  for (const key of Object.keys(result)) {
    if (skipKeys.includes(key)) continue;
    const value = result[key];
    if (typeof value === 'string') {
      (result as any)[key] = typedText(value);
    } else if (Array.isArray(value)) {
      (result as any)[key] = value.map((item: any) =>
        typeof item === 'string' ? typedText(item)
          : isPlainObject(item) ? trimStrings(item, skipKeys) : item);
    } else if (isPlainObject(value)) {
      (result as any)[key] = trimStrings(value, skipKeys);
    }
  }
  return result;
}

/** A Date (or any other class instance) is a value, not a group of fields: it is kept as it is. */
function isPlainObject(value: unknown): value is Record<string, any> {
  if (!value || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
