import { getLogger } from './logger.js';
import { AppError } from './errors.js';

/**
 * The ONE upload size limit (D-OPS-7, 2026-10-22).
 *
 * `MAX_FILE_SIZE` (bytes, `.env` / `.env.example`) was documented as the upload
 * limit, but only the photo route read it, and only for its 413 MESSAGE. The cap
 * actually enforced was a literal `5 * 1024 * 1024` in the multipart registration
 * (app.ts, mirrored by e2e/test-helper.ts), so setting MAX_FILE_SIZE=2 MB still
 * let a 3 MB photo through, and 8 MB still refused at 5 MB while the message
 * claimed 8. Both registrations and the photo route now read this constant.
 *
 * It is the multipart DEFAULT: every route that calls `req.file()` / `req.parts()`
 * without its own `limits` gets it (photo, filter bulk upload, PM upload,
 * replacement-schedule upload). A route may still pass a per-request `limits`
 * (backup restore / validate ask for 100 MB), which @fastify/multipart 9 honours
 * in both directions.
 *
 * Read once at import, after `dotenv/config` (app.ts imports that first).
 */
export const DEFAULT_MAX_UPLOAD_FILE_SIZE = 5 * 1024 * 1024;

/** `raw` as a whole positive number of bytes, or null when it is not one. */
export function parseMaxFileSize(raw: string | undefined): number | null {
  if (raw === undefined || raw.trim() === '') return null;
  if (!/^\d+$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function resolveMaxUploadFileSize(): number {
  const raw = process.env.MAX_FILE_SIZE;
  const parsed = parseMaxFileSize(raw);
  if (parsed !== null) return parsed;
  if (raw !== undefined && raw.trim() !== '') {
    // A typo must not brick the service at boot, and must not pass silently
    // either: say which value was refused and which limit is in force.
    getLogger('uploads', 'application').warn(
      { MAX_FILE_SIZE: raw, appliedBytes: DEFAULT_MAX_UPLOAD_FILE_SIZE },
      'MAX_FILE_SIZE is not a positive whole number of bytes; using the 5 MB default',
    );
  }
  return DEFAULT_MAX_UPLOAD_FILE_SIZE;
}

export const MAX_UPLOAD_FILE_SIZE = resolveMaxUploadFileSize();

/**
 * The form parts of ONE upload (SEC-16, security audit 2026-12-10, DECISIONS #73).
 *
 * Before this only `fileSize` and `files: 1` were set; busboy's defaults let one
 * signed-in request carry up to 1,000 parts (the plugin's own cap) of up to 1 MB
 * each, every one held in memory (`req.file()` keeps the fields that precede the
 * file). The pages send ONE file and at most four short fields (filter upload:
 * the scope ids + defaultFilterSet; restore: reason + force; report copy:
 * exportId + part; PM / replacement upload: reason), so:
 *   - files 1, fields 10, parts 11 (= fields + the file): more answers 413
 *     UPLOAD_FORM_TOO_LARGE (`uploadFormLimitError`);
 *   - fieldSize 16 KB: busboy TRUNCATES a longer value (it does not refuse it).
 *     That can never turn into a different VALID value: the only free text is a
 *     reason, checked at most REMARK_MAX (2,000) characters after reading, and
 *     16 KB holds at least 4,096 characters even of 4-byte UTF-8, so a truncated
 *     reason is still refused as too long; every other field is an id, a number
 *     or a fixed word, checked exactly. Locked by upload-limits.test.ts;
 *   - headerPairs 20 (a browser part has two: Content-Disposition + Content-Type).
 * A route's own `req.file({ limits: { fileSize } })` (backup, report copy) is
 * deep-merged over these, so it changes only the file size.
 */
export const UPLOAD_FORM_MAX_FIELDS = 10;
export const UPLOAD_FORM_MAX_FIELD_BYTES = 16 * 1024;

export const MULTIPART_LIMITS = Object.freeze({
  fileSize: MAX_UPLOAD_FILE_SIZE,
  files: 1,
  fields: UPLOAD_FORM_MAX_FIELDS,
  fieldSize: UPLOAD_FORM_MAX_FIELD_BYTES,
  parts: UPLOAD_FORM_MAX_FIELDS + 1,
  headerPairs: 20,
});

const FORM_LIMIT_CODES = new Set(['FST_PARTS_LIMIT', 'FST_FIELDS_LIMIT', 'FST_FILES_LIMIT']);

export const UPLOAD_FORM_TOO_LARGE_MESSAGE =
  `An upload carries one file and at most ${UPLOAD_FORM_MAX_FIELDS} form fields. Send the file again from its page.`;

/**
 * 413 UPLOAD_FORM_TOO_LARGE for the multipart plugin's parts / fields / files
 * limit errors; null for anything else. Upload routes that catch every error
 * call it first (several answered these with 500 or "must be multipart"); the
 * global error handler calls it too, for the routes that let errors through.
 */
export function uploadFormLimitError(err: unknown): AppError | null {
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code !== 'string' || !FORM_LIMIT_CODES.has(code)) return null;
  return new AppError(413, 'UPLOAD_FORM_TOO_LARGE', UPLOAD_FORM_TOO_LARGE_MESSAGE);
}
