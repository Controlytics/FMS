import { describe, expect, it } from 'vitest';
import { detectReportFormat, reportCopyFileName, reportTypeFolder } from '../report-copy.js';

// The server picks the folder and the file name of every report copy (2026-12-08,
// DECISIONS #59). These rules decide where a GMP record lands on D:\FMS-reports.

describe('reportTypeFolder', () => {
  it('keeps a report type as its own folder', () => {
    expect(reportTypeFolder('Deviations')).toBe('Deviations');
    expect(reportTypeFolder('Audit Trail')).toBe('Audit Trail');
    expect(reportTypeFolder('Filter Lifecycle Report')).toBe('Filter Lifecycle Report');
  });

  it('replaces every character Windows refuses in a folder name', () => {
    expect(reportTypeFolder('a<b>c:d"e/f\\g|h?i*j')).toBe('a-b-c-d-e-f-g-h-i-j');
  });

  it('replaces control characters', () => {
    expect(reportTypeFolder('x\u0000y\u0001z\u001f')).toBe('x-y-z-');
  });

  it('never climbs out of the copy folder', () => {
    expect(reportTypeFolder('..\\..\\Windows')).not.toMatch(/[\\/]/);
    expect(reportTypeFolder('../../etc')).not.toMatch(/[\\/]/);
  });

  it('drops trailing dots and spaces (Windows strips them) and never returns an empty name', () => {
    expect(reportTypeFolder('PM Schedule. ')).toBe('PM Schedule');
    expect(reportTypeFolder('...')).toBe('Other reports');
    expect(reportTypeFolder('   ')).toBe('Other reports');
    expect(reportTypeFolder('')).toBe('Other reports');
  });
});

describe('detectReportFormat', () => {
  it('reads what the bytes are, not what the client says', () => {
    expect(detectReportFormat(Buffer.from('%PDF-1.7\n...'))).toBe('PDF');
    expect(detectReportFormat(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]))).toBe('Excel');
    expect(detectReportFormat(Buffer.from('<html>'))).toBeNull();
    expect(detectReportFormat(Buffer.from('%PD'))).toBeNull();
    expect(detectReportFormat(Buffer.alloc(0))).toBeNull();
  });
});

describe('reportCopyFileName', () => {
  const at = new Date(2026, 11, 8, 14, 30, 5); // local time, as the folder shows it
  const key = '26f295ba-1111-2222-3333-444444444444';

  it('is time, type, user and the first 8 characters of the export id', () => {
    expect(reportCopyFileName({ reportType: 'Retirement List', format: 'PDF', username: 'superadmin', at, key }))
      .toBe('2026-12-08_14-30-05_Retirement-List_superadmin_26f295ba.pdf');
    expect(reportCopyFileName({ reportType: 'Deviations', format: 'Excel', username: 'qa.user', at, key }))
      .toBe('2026-12-08_14-30-05_Deviations_qa.user_26f295ba.xlsx');
  });

  it('numbers the later files of one export and leaves the first unnumbered', () => {
    const base = { reportType: 'PM Schedule', format: 'Excel' as const, username: 'u1', at, key };
    expect(reportCopyFileName({ ...base, part: 1 })).toMatch(/_26f295ba\.xlsx$/);
    expect(reportCopyFileName({ ...base, part: 2 })).toMatch(/_26f295ba_part2\.xlsx$/);
  });

  it('uses the label when there is one (a review title) and keeps only safe characters', () => {
    const name = reportCopyFileName({ reportType: 'Report Reviews', label: 'Deviations Dec/2026 <final>', format: 'PDF', username: '..\\evil', at, key });
    expect(name).toBe('2026-12-08_14-30-05_Deviations-Dec-2026-final_evil_26f295ba.pdf');
    expect(name).not.toMatch(/[\\/:*?"<>|]/);
  });
});
