// SEC-05 (security audit 2026-12-10, operator "Fix, 50 MB limit", 2026-12-14; DECISIONS #68).
//
// An .xlsx is a zip. The upload limit (5 MB, upload-limits.ts) bounds the PACKED file only, and ExcelJS
// (4.4.0, `xlsx.load` -> JSZip.loadAsync -> entry.async('nodebuffer')) unpacks every part in full with no
// limit, so a crafted 5 MB file could unpack to gigabytes and stall the one API process every tablet and
// PC uses. Every uploaded workbook is opened through `loadUploadedWorkbook`, which first unpacks each part
// here with Node's zlib under a hard limit, stopping at the limit (zlib's maxOutputLength: the oversized
// buffer is never built). The real unpacked size is measured; the sizes the file DECLARES are not trusted.
//
// Measured 2026-12-14: real uploads unpack to 3-4x; a 100,000-row filter upload (11 columns) is 5.5 MB
// packed / 49.1 MB unpacked; a 100,000-row PM upload 1.9 / 18.1 MB. 50 MB therefore holds about 100,000
// filters or 276,000 PM visits, more than the 5 MB packed limit already lets through: only a crafted
// file is refused.
//
// The walk mirrors how JSZip reads a file (the same central directory, the same compressed sizes, every
// entry while the signature repeats, as JSZip does even past the declared count; several records pointing at
// one packed part are each counted, where JSZip keeps one of them: stricter, never looser). Anything it cannot verify
// the way JSZip would read it (zip64, several disks, data before the archive, encryption, a method other
// than store / deflate, a damaged deflate stream) is UNREADABLE and refused: it never passes unmeasured.
// Bytes with no zip end record at all are NOT_ZIP: JSZip cannot open them either, so each upload keeps
// answering them as it did before.
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import ExcelJS from 'exceljs';
import { AppError } from './errors.js';

export const MAX_XLSX_UNPACKED_BYTES = 50 * 1024 * 1024;

const inflateRaw = promisify(zlib.inflateRaw) as (buf: Buffer, opts: zlib.ZlibOptions) => Promise<Buffer>;

const EOCD_SIG = 0x06054b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

export type XlsxUnpackedCheck =
  | { verdict: 'OK'; unpackedBytes: number; entries: number }
  | { verdict: 'TOO_LARGE' }
  | { verdict: 'UNREADABLE'; why: string }
  | { verdict: 'NOT_ZIP' };

function findEndRecord(buf: Buffer): number {
  const lowest = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= lowest; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) return i;
  }
  return -1;
}

/** Unpacks every part of `buf` (an .xlsx) under `limit` bytes in total and says what it found. */
export async function checkXlsxUnpacked(buf: Buffer, limit: number = MAX_XLSX_UNPACKED_BYTES): Promise<XlsxUnpackedCheck> {
  if (buf.length < 22) return { verdict: 'NOT_ZIP' };
  const eocd = findEndRecord(buf);
  if (eocd < 0) return { verdict: 'NOT_ZIP' };
  const unreadable = (why: string): XlsxUnpackedCheck => ({ verdict: 'UNREADABLE', why });

  const disk = buf.readUInt16LE(eocd + 4);
  const cdDisk = buf.readUInt16LE(eocd + 6);
  const declared = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (disk !== 0 || cdDisk !== 0) return unreadable('several disks');
  if (declared === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) return unreadable('zip64');
  if (eocd >= 20 && buf.readUInt32LE(eocd - 20) === ZIP64_LOCATOR_SIG) return unreadable('zip64');
  if (cdOffset + cdSize > eocd) return unreadable('directory past the end record');
  if (cdOffset + 4 > buf.length || buf.readUInt32LE(cdOffset) !== CENTRAL_SIG) return unreadable('data before the archive');

  let total = 0;
  let entries = 0;
  let p = cdOffset;
  while (p + 46 <= buf.length && buf.readUInt32LE(p) === CENTRAL_SIG) {
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const declaredSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    p += 46 + nameLen + extraLen + commentLen;
    entries++;

    if (flags & 0x1) return unreadable('encrypted');
    if (compSize === 0xffffffff || declaredSize === 0xffffffff || localOffset === 0xffffffff) return unreadable('zip64');
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== LOCAL_SIG) return unreadable('entry not found');
    const dataStart = localOffset + 30 + buf.readUInt16LE(localOffset + 26) + buf.readUInt16LE(localOffset + 28);
    const dataEnd = dataStart + compSize;
    if (dataEnd > buf.length) return unreadable('entry past the end of the file');
    const remaining = limit - total;

    if (method === 0) {
      total += compSize;
    } else if (method === 8) {
      try {
        // remaining + 1: an output that does not fit in `remaining` either throws here or is longer than it.
        const out = await inflateRaw(buf.subarray(dataStart, dataEnd), { maxOutputLength: remaining + 1 });
        total += out.length;
      } catch (err) {
        if ((err as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') return { verdict: 'TOO_LARGE' };
        return unreadable('damaged deflate data');
      }
    } else {
      return unreadable(`compression method ${method}`);
    }
    if (total > limit) return { verdict: 'TOO_LARGE' };
  }
  if (entries === 0) return unreadable('no entries');
  return { verdict: 'OK', unpackedBytes: total, entries };
}

export const XLSX_TOO_LARGE_MESSAGE =
  `This Excel file is too large when opened (more than ${MAX_XLSX_UNPACKED_BYTES / 1024 / 1024} MB). Split it into smaller files and upload each one.`;
export const XLSX_UNREADABLE_MESSAGE =
  'This file could not be read as an Excel workbook. Save it as Excel Workbook (.xlsx) and upload it again.';

/**
 * Refuses an uploaded .xlsx that unpacks past the limit (413 FILE_TOO_LARGE_UNPACKED) or that cannot be
 * measured (400 INVALID_XLSX). Bytes that are not a zip at all pass: the upload's own reader refuses them as
 * it always has. Run by every upload route BEFORE the signature, and again by `loadUploadedWorkbook`.
 */
export async function assertXlsxUnpackedWithinLimit(buf: Buffer): Promise<void> {
  const check = await checkXlsxUnpacked(buf);
  if (check.verdict === 'TOO_LARGE') {
    throw new AppError(413, 'FILE_TOO_LARGE_UNPACKED', XLSX_TOO_LARGE_MESSAGE);
  }
  if (check.verdict === 'UNREADABLE') {
    throw new AppError(400, 'INVALID_XLSX', XLSX_UNREADABLE_MESSAGE);
  }
}

/** The ONE way an uploaded workbook is opened: the limit first, then ExcelJS. */
export async function loadUploadedWorkbook(buf: Buffer): Promise<ExcelJS.Workbook> {
  await assertXlsxUnpackedWithinLimit(buf);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as any); // Node Buffer<ArrayBufferLike> vs exceljs's Buffer type
  return wb;
}
