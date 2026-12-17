/**
 * WAPT-23 (operator 2026-12-17: "A", DECISIONS #92): a .bak unpacks to at most what this Node can turn into text, in
 * zlib's thread pool. The real limit is V8's longest string (~512 MB); the test lowers it through the module's seam.
 * Refused while the file is CHECKED, before anything changes (validate / restore read files the same way).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { gzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { validate, __setBakUnpackLimitForTest } from '../backup.service.js';

afterEach(() => __setBakUnpackLimitForTest(null));

describe('WAPT-23: the .bak unpack limit', () => {
  it('a .bak that unpacks past the limit is refused as INVALID_BAK', async () => {
    __setBakUnpackLimitForTest(1000);
    await expect(validate(gzipSync(Buffer.alloc(5000, 'a')))).rejects.toMatchObject({ code: 'INVALID_BAK' });
  });

  it('within the limit it is unpacked (and then read as usual)', async () => {
    __setBakUnpackLimitForTest(1000);
    // Unpacked fine; the content is not a backup, so the JSON reader refuses it - with its own code, not INVALID_BAK.
    const err = await validate(gzipSync(Buffer.from('not a backup at all'))).catch((e) => e);
    expect(err.code).not.toBe('INVALID_BAK');
  });

  it('the unpack is asynchronous: no gunzipSync on the restore / validate path', () => {
    const src = readFileSync(join(__dirname, '..', 'backup.service.ts'), 'utf8');
    expect(src).not.toMatch(/gunzipSync\(/);
    expect(src).toMatch(/await gunzipAsync\(rawBuffer, \{ maxOutputLength: maxBakUnpackedBytes \}\)/);
    expect(src).toMatch(/let maxBakUnpackedBytes: number = bufferConstants\.MAX_STRING_LENGTH;/);
  });
});
