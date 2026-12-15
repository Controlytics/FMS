// SEC-05 (security audit 2026-12-10; operator "Fix, 50 MB limit", 2026-12-14; DECISIONS #68).
// lib/xlsx-guard.ts measures what an uploaded .xlsx REALLY unpacks to, the way JSZip (inside ExcelJS)
// would read it, and stops at the limit. These tests hold it to that: a real workbook passes and is
// measured exactly as JSZip unpacks it; every hostile shape is refused, never passed unmeasured.
import { describe, it, expect } from 'vitest';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import {
  checkXlsxUnpacked, assertXlsxUnpackedWithinLimit, loadUploadedWorkbook,
  MAX_XLSX_UNPACKED_BYTES, XLSX_TOO_LARGE_MESSAGE, XLSX_UNREADABLE_MESSAGE,
} from '../xlsx-guard.js';
import { buildZip, zipBomb } from './zip-fixture.js';

async function realWorkbook(rows: number): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Filters');
  ws.addRow(['Filter Name', 'AHU', 'Micron Size', 'Filter Set']);
  for (let i = 0; i < rows; i++) ws.addRow([`F-${i}`, `AHU-${i % 30}`, ['0.3', '5', '10'][i % 3], i % 2 ? 'A' : 'B']);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** What JSZip, i.e. ExcelJS, really unpacks: every entry it lists, in full. */
async function jszipUnpacked(buf: Buffer): Promise<{ bytes: number; entries: number }> {
  const zip = await JSZip.loadAsync(buf);
  let bytes = 0;
  const files = Object.values(zip.files);
  for (const f of files) bytes += (await f.async('nodebuffer')).length;
  return { bytes, entries: files.length };
}

const KB = (n: number) => Buffer.alloc(n, 0x41);

describe('xlsx-guard: the limit is 50 MB unpacked', () => {
  it('is 50 MB', () => {
    expect(MAX_XLSX_UNPACKED_BYTES).toBe(50 * 1024 * 1024);
  });
});

describe('xlsx-guard: a real workbook', () => {
  it('passes, measured exactly as JSZip unpacks it, and loadUploadedWorkbook opens it', async () => {
    const buf = await realWorkbook(5000);
    const check = await checkXlsxUnpacked(buf);
    const truth = await jszipUnpacked(buf);
    expect(check).toEqual({ verdict: 'OK', unpackedBytes: truth.bytes, entries: truth.entries });
    await expect(assertXlsxUnpackedWithinLimit(buf)).resolves.toBeUndefined();
    const wb = await loadUploadedWorkbook(buf);
    expect(wb.getWorksheet('Filters')?.rowCount).toBe(5001);
  });
});

describe('xlsx-guard: a file that unpacks past the limit', () => {
  it('a 60 MB bomb is refused; JSZip itself would open and unpack all of it (the threat is real)', async () => {
    const bomb = zipBomb(60);
    expect(bomb.length).toBeLessThan(200 * 1024); // small on the wire
    expect(await checkXlsxUnpacked(bomb)).toEqual({ verdict: 'TOO_LARGE' });
    await expect(assertXlsxUnpackedWithinLimit(bomb)).rejects.toMatchObject({
      statusCode: 413, code: 'FILE_TOO_LARGE_UNPACKED', message: XLSX_TOO_LARGE_MESSAGE,
    });
    await expect(loadUploadedWorkbook(bomb)).rejects.toMatchObject({ code: 'FILE_TOO_LARGE_UNPACKED' });
    expect((await jszipUnpacked(bomb)).bytes).toBeGreaterThan(60 * 1024 * 1024);
  });

  it('exactly the limit passes; one byte more is refused (deflated and stored alike)', async () => {
    expect(await checkXlsxUnpacked(buildZip([{ name: 'a', data: KB(1000) }]), 1000)).toEqual({ verdict: 'OK', unpackedBytes: 1000, entries: 1 });
    expect(await checkXlsxUnpacked(buildZip([{ name: 'a', data: KB(1001) }]), 1000)).toEqual({ verdict: 'TOO_LARGE' });
    expect(await checkXlsxUnpacked(buildZip([{ name: 'a', data: KB(1001), method: 0 }]), 1000)).toEqual({ verdict: 'TOO_LARGE' });
  });

  it('the parts are added up', async () => {
    const zip = buildZip([{ name: 'a', data: KB(600) }, { name: 'b', data: KB(600) }]);
    expect(await checkXlsxUnpacked(zip, 1000)).toEqual({ verdict: 'TOO_LARGE' });
    expect(await checkXlsxUnpacked(zip, 1200)).toMatchObject({ verdict: 'OK', unpackedBytes: 1200 });
  });

  it('the sizes the file declares are not trusted', async () => {
    const liar = buildZip([{ name: 'a', data: KB(2000), declaredSize: 10 }]);
    expect(await checkXlsxUnpacked(liar, 1000)).toEqual({ verdict: 'TOO_LARGE' });
  });

  it('many directory records pointing at one packed part are each counted (stricter than JSZip, never looser)', async () => {
    // JSZip takes the name from the packed part's own header, so the 30 records collapse into one file and
    // ExcelJS unpacks it once. Counting each record can only refuse more: no spreadsheet program writes this.
    const zip = buildZip([{ name: 'a', data: KB(100) }], { aliases: { of: 0, count: 29 } });
    expect(await jszipUnpacked(zip)).toEqual({ bytes: 100, entries: 1 });
    expect(await checkXlsxUnpacked(zip, 2000)).toEqual({ verdict: 'TOO_LARGE' });
    expect(await checkXlsxUnpacked(zip, 3000)).toMatchObject({ verdict: 'OK', unpackedBytes: 3000, entries: 30 });
  });

  it('entries past the count the end record declares are still counted, as JSZip reads them', async () => {
    const zip = buildZip([{ name: 'a', data: KB(400) }, { name: 'b', data: KB(400) }, { name: 'c', data: KB(400) }], { declaredCount: 1 });
    expect((await jszipUnpacked(zip)).entries).toBe(3);
    expect(await checkXlsxUnpacked(zip, 1000)).toEqual({ verdict: 'TOO_LARGE' });
  });
});

describe('xlsx-guard: a zip it cannot measure the way JSZip reads it is refused, never passed', () => {
  const unreadable = async (zip: Buffer) => {
    expect((await checkXlsxUnpacked(zip)).verdict).toBe('UNREADABLE');
    await expect(assertXlsxUnpackedWithinLimit(zip)).rejects.toMatchObject({
      statusCode: 400, code: 'INVALID_XLSX', message: XLSX_UNREADABLE_MESSAGE,
    });
  };
  it('encrypted', () => unreadable(buildZip([{ name: 'a', data: KB(10), flags: 1 }])));
  it('a compression other than store / deflate', () => unreadable(buildZip([{ name: 'a', data: KB(10), method: 12, raw: KB(10) }])));
  it('zip64', () => unreadable(buildZip([{ name: 'a', data: KB(10) }], { declaredCount: 0xffff })));
  it('data before the archive', () => unreadable(buildZip([{ name: 'a', data: KB(10) }], { prefix: KB(100) })));
  it('a damaged deflate stream', () => unreadable(buildZip([{ name: 'a', data: KB(10), raw: Buffer.from([0xff, 0xff, 0xff, 0xff]) }])));
  it('an entry that runs past the end of the file', async () => {
    const zip = buildZip([{ name: 'a', data: KB(10), method: 0 }]);
    const centralStart = zip.readUInt32LE(zip.length - 22 + 16);
    zip.writeUInt32LE(5000, centralStart + 20); // the central record of 'a' now says 5000 packed bytes
    await unreadable(zip);
  });
});

describe('xlsx-guard: bytes that are not a zip at all', () => {
  it('are NOT_ZIP and pass the limit: each upload keeps its own answer for them (PM: 400 PARSE_ERROR)', async () => {
    for (const bytes of [Buffer.from('definitely not a zip archive'), Buffer.alloc(0), Buffer.from('a,b\n1,2\n')]) {
      expect(await checkXlsxUnpacked(bytes)).toEqual({ verdict: 'NOT_ZIP' });
      await expect(assertXlsxUnpackedWithinLimit(bytes)).resolves.toBeUndefined();
    }
  });
});
