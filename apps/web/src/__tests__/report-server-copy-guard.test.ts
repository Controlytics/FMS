import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Every downloaded report is kept on the server too (operator 2026-12-08:
 * D:\FMS-reports\<report type>\). The type system already makes the copy a
 * REQUIRED argument of `report.save`, `exportToExcel` and `downloadReportFile`;
 * this guard closes the doors the compiler cannot see:
 *
 *  - jsPDF's own `doc.save()` / `doc.output('save')` (FileSaver) saves a file the
 *    server never receives;
 *  - `saveBlobAs` is the bare download and lives behind `downloadReportFile`;
 *  - a page that signs an export (`requireExportReauth`) must hand the signature
 *    it got to the save, or the copy is tied to no export.
 */
const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === '__tests__' || name === 'node_modules') continue;
      out.push(...sources(p));
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) {
      out.push(p);
    }
  }
  return out;
}

const files = sources(SRC).map((p) => ({ path: relative(SRC, p).replace(/\\/g, '/'), text: readFileSync(p, 'utf8') }));

describe('report downloads: the server copy cannot be bypassed', () => {
  it('no source calls jsPDF\'s own save (doc.save / output(\'save\'))', () => {
    const offenders = files.filter((f) => /\bdoc\.save\(|\.output\(\s*['"]save['"]/.test(f.text)).map((f) => f.path);
    expect(offenders).toEqual([]);
  });

  it('the bare download (saveBlobAs) is called only inside lib/report-copy.ts', () => {
    const offenders = files
      .filter((f) => f.path !== 'lib/report-copy.ts' && /\bsaveBlobAs\(/.test(f.text))
      .map((f) => f.path);
    expect(offenders).toEqual([]);
  });

  it('every file that signs an export passes that signature to the save', () => {
    const signing = files.filter((f) => /\brequireExportReauth\(/.test(f.text) && f.path !== 'lib/report-export-log.ts');
    expect(signing.length).toBeGreaterThanOrEqual(13);
    const offenders = signing
      .filter((f) => !/(\.save\([^;]*,\s*signed\)|exportToExcel\(\{[^;]*copy:\s*signed|downloadReportFile\([^;]*,\s*signed\b)/.test(f.text))
      .map((f) => f.path);
    expect(offenders).toEqual([]);
  });
});
