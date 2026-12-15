// Test-only zip writer (SEC-05, 2026-12-14): builds the archives `lib/xlsx-guard.ts` must judge, including
// the hostile ones no spreadsheet program writes (lying sizes, overlapping entries, more entries than the
// end record declares). Not a test file itself: imported by xlsx-guard.test.ts and the upload route tests.
import zlib from 'node:zlib';

export interface ZipEntry {
  name: string;
  /** Unpacked content. */
  data: Buffer;
  /** 8 = deflate (default), 0 = store, anything else is written as-is with the raw bytes. */
  method?: number;
  flags?: number;
  /** Packed bytes to write instead of deflating `data` (e.g. a damaged stream). */
  raw?: Buffer;
  /** The unpacked size the headers DECLARE (default: the real one). */
  declaredSize?: number;
}

export interface ZipOptions {
  /** Entry count written in the end record (default: the real count). */
  declaredCount?: number;
  /** Bytes written before the archive; offsets are NOT shifted for them. */
  prefix?: Buffer;
  /** Extra central-directory records pointing at the local entry of index `of`. */
  aliases?: { of: number; count: number };
}

export function buildZip(entries: ZipEntry[], opts: ZipOptions = {}): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  const records: Array<{ e: ZipEntry; packed: Buffer; offset: number; crc: number }> = [];
  let offset = 0;
  for (const e of entries) {
    const method = e.method ?? 8;
    const packed = e.raw ?? (method === 8 ? zlib.deflateRawSync(e.data) : e.data);
    const crc = zlib.crc32(e.data);
    const name = Buffer.from(e.name, 'utf8');
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(e.flags ?? 0, 6); h.writeUInt16LE(method, 8);
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(packed.length, 18); h.writeUInt32LE(e.declaredSize ?? e.data.length, 22);
    h.writeUInt16LE(name.length, 26); h.writeUInt16LE(0, 28);
    locals.push(h, name, packed);
    records.push({ e, packed, offset, crc });
    offset += 30 + name.length + packed.length;
  }
  const centralRecord = (r: (typeof records)[number], name: string) => {
    const n = Buffer.from(name, 'utf8');
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(r.e.flags ?? 0, 8);
    c.writeUInt16LE(r.e.method ?? 8, 10); c.writeUInt32LE(r.crc, 16); c.writeUInt32LE(r.packed.length, 20);
    c.writeUInt32LE(r.e.declaredSize ?? r.e.data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(r.offset, 42);
    central.push(c, n);
  };
  records.forEach((r) => centralRecord(r, r.e.name));
  if (opts.aliases) {
    for (let i = 0; i < opts.aliases.count; i++) centralRecord(records[opts.aliases.of], `alias-${i}-${records[opts.aliases.of].e.name}`);
  }
  const localBytes = Buffer.concat(locals);
  const centralBytes = Buffer.concat(central);
  const realCount = entries.length + (opts.aliases?.count ?? 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Math.min(opts.declaredCount ?? realCount, 0xffff), 8);
  end.writeUInt16LE(Math.min(opts.declaredCount ?? realCount, 0xffff), 10);
  end.writeUInt32LE(centralBytes.length, 12);
  end.writeUInt32LE(localBytes.length, 16);
  return Buffer.concat([opts.prefix ?? Buffer.alloc(0), localBytes, centralBytes, end]);
}

/** A small file that unpacks to `mb` MB of spaces: what SEC-05 refuses. */
export function zipBomb(mb: number): Buffer {
  return buildZip([
    { name: '[Content_Types].xml', data: Buffer.from('<?xml version="1.0"?><Types/>') },
    { name: 'xl/worksheets/sheet1.xml', data: Buffer.alloc(mb * 1024 * 1024, 0x20) },
  ]);
}
