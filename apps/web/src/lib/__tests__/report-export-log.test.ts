/**
 * report-export-log — the REPORT_GENERATED audit write every download makes
 * first (fail-closed for the Audit Trail, fail-open with a warning for the
 * tablet's operational reports) and the export re-auth wrapper (coverage
 * campaign 2026-10-21). Only global `fetch` is stubbed; `reauth` is a hand-built
 * stand-in for useReauth().executeWithResult.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { REPORT_EXPORT_ACTIONS } from '@digilog/shared';
import type { useReauth } from '@/hooks/use-reauth';
import { mockApi } from '@/test-utils/page-harness';
import {
  logReportExport, logReportExportOrWarn, isReauthError, exportReauthAction, requireExportReauth, isReauthCancelled, isServerUnreachable,
} from '../report-export-log';

const URL = '/api/audit/report-export-log';
/** The REPORT_GENERATED row id the log answers with: the ticket of the server copy (2026-12-08). */
const EXPORT_ID = '4f2b8a10-1c3d-4e5f-8a9b-0c1d2e3f4a5b';
type ExecWithResult = Pick<ReturnType<typeof useReauth>, 'executeWithResult'>;
/** A stand-in for a confirmed dialog with `password` (undefined = not gated); the mock records each call. */
const confirmedWith = (password?: string): ExecWithResult => ({
  executeWithResult: vi.fn(<T,>(_a: string | string[], cb: (pw?: string) => Promise<T>) => cb(password)) as unknown as ExecWithResult['executeWithResult'],
});

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('logReportExport', () => {
  it('posts the export record and turns empty optional fields into absent keys', async () => {
    const m = mockApi([{ method: 'POST', path: URL, body: {} }]);
    await logReportExport({ reportType: 'Filters', format: 'PDF', recordCount: 12, period: '', search: '', startDate: '', endDate: '' });
    expect(m.calls('POST', URL)).toHaveLength(1);
    // No filter applied is still stated: an empty filter set, never a missing one.
    expect(m.requests[0].json).toEqual({ reportType: 'Filters', format: 'PDF', recordCount: 12, filters: {} });
    expect(m.requests[0].headers['x-reauth-password']).toBeUndefined();
  });

  it('keeps the filter context when given', async () => {
    const m = mockApi([{ method: 'POST', path: URL, body: {} }]);
    await logReportExport({
      reportType: 'Audit Trail', format: 'Excel', recordCount: 3, period: 'Last 7 days', search: 'wash', startDate: '2026-10-01', endDate: '2026-10-07',
      // 2026-10-22: every filter that produced the file, by name; what was not applied is dropped.
      filters: { Search: 'wash', Block: 'B1', AHU: '', Area: null, Filter: undefined, Status: ['Open', ' ', 'Closed'], Manual: true, Archived: false, Count: 3 },
    });
    expect(m.requests[0].json).toEqual({
      reportType: 'Audit Trail', format: 'Excel', recordCount: 3, period: 'Last 7 days', search: 'wash', startDate: '2026-10-01', endDate: '2026-10-07',
      filters: { Search: 'wash', Block: 'B1', Status: ['Open', 'Closed'], Manual: 'Yes', Count: '3' },
    });
  });

  it('signs the write with the re-auth password when one is given (header + body)', async () => {
    const m = mockApi([{ method: 'POST', path: URL, body: {} }]);
    await logReportExport({ reportType: 'Filters', format: 'PDF', recordCount: 1 }, 'pw');
    expect(m.requests[0].headers['x-reauth-password']).toBe('pw');
    expect(m.requests[0].json).toEqual({ reportType: 'Filters', format: 'PDF', recordCount: 1, filters: {}, _currentPassword: 'pw' });
  });

  it('throws when the audit write fails (fail-closed)', async () => {
    mockApi([{ method: 'POST', path: URL, status: 500, body: { error: 'DB', message: 'audit down' } }]);
    await expect(logReportExport({ reportType: 'Filters', format: 'PDF', recordCount: 1 })).rejects.toThrow('audit down');
  });
});

describe('isReauthError / isReauthCancelled', () => {
  it.each(['REAUTH_REQUIRED', 'REAUTH_FAILED', 'REAUTH_CANCELLED', 'ACCOUNT_LOCKED'])('%s is a re-auth outcome', (code) => {
    expect(isReauthError({ error: code })).toBe(true);
  });
  it('recognises the code on `.code` too (errors built with only one of the two fields)', () => {
    expect(isReauthError({ code: 'ACCOUNT_LOCKED' })).toBe(true);
    expect(isReauthError({ code: 'BAD' })).toBe(false);
  });
  it('anything else (or nothing) is not', () => {
    expect(isReauthError({ error: 'NETWORK' })).toBe(false);
    expect(isReauthError(new Error('x'))).toBe(false);
    expect(isReauthError(null)).toBe(false);
    expect(isReauthError(undefined)).toBe(false);
  });
  it('isReauthCancelled only matches REAUTH_CANCELLED', () => {
    expect(isReauthCancelled({ error: 'REAUTH_CANCELLED' })).toBe(true);
    expect(isReauthCancelled({ error: 'REAUTH_FAILED' })).toBe(false);
    expect(isReauthCancelled(null)).toBe(false);
  });
});

describe('isServerUnreachable', () => {
  it('is true only when there was no HTTP answer or a gateway / unavailable one', () => {
    for (const e of [new TypeError('Failed to fetch'), {}, null, undefined, { status: 502 }, { status: 503 }, { status: 504 }]) {
      expect(isServerUnreachable(e)).toBe(true);
    }
    for (const status of [400, 401, 403, 404, 409, 500]) expect(isServerUnreachable({ status })).toBe(false);
  });
});

describe('logReportExportOrWarn (fail-open for operational reports)', () => {
  it('logs and does not warn on success', async () => {
    const m = mockApi([{ method: 'POST', path: URL, body: {} }]);
    const warn = vi.fn();
    await logReportExportOrWarn({ reportType: 'Filters', format: 'PDF', recordCount: 1 }, warn, 'pw');
    expect(m.requests[0].headers['x-reauth-password']).toBe('pw');
    expect(warn).not.toHaveBeenCalled();
  });

  it('warns but resolves (download proceeds) when the log cannot reach the server', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    const warn = vi.fn();
    await expect(logReportExportOrWarn({ reportType: 'Filters', format: 'PDF', recordCount: 1 }, warn)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith('Not recorded in audit trail', expect.stringContaining('(Failed to fetch)'));
  });

  it('says "offline?" when the error carries no message', async () => {
    const warn = vi.fn();
    vi.stubGlobal('fetch', vi.fn(async () => { throw {}; }));
    await logReportExportOrWarn({ reportType: 'Filters', format: 'PDF', recordCount: 1 }, warn);
    expect(warn.mock.calls[0][1]).toContain('(offline?)');
  });

  it.each([502, 503, 504])('a %s gateway answer counts as unreachable: warn and allow the download', async (status) => {
    mockApi([{ method: 'POST', path: URL, status, body: { error: 'BAD_GATEWAY', message: `upstream ${status}` } }]);
    const warn = vi.fn();
    await expect(logReportExportOrWarn({ reportType: 'Filters', format: 'PDF', recordCount: 1 }, warn)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith('Not recorded in audit trail', expect.stringContaining(`upstream ${status}`));
  });

  it.each([[400, 'VALIDATION'], [403, 'FORBIDDEN'], [500, 'DB_ERROR']])(
    'a %s %s answer is the server refusing the audit row: rethrow, no file', async (status, code) => {
      mockApi([{ method: 'POST', path: URL, status, body: { error: code, message: code } }]);
      const warn = vi.fn();
      await expect(logReportExportOrWarn({ reportType: 'Filters', format: 'PDF', recordCount: 1 }, warn)).rejects.toMatchObject({ status });
      expect(warn).not.toHaveBeenCalled();
    });

  it('the read-only hard cutoff (503 before the network) still lets an operational export through with a warning', async () => {
    localStorage.setItem('digilog_last_server_contact', String(Date.now() - 48 * 3600 * 1000));
    const m = mockApi([]);
    const warn = vi.fn();
    await expect(logReportExportOrWarn({ reportType: 'Filters', format: 'PDF', recordCount: 1 }, warn)).resolves.toBeUndefined();
    expect(m.requests).toHaveLength(0);
    expect(warn.mock.calls[0][1]).toMatch(/Read-only mode/);
    localStorage.removeItem('digilog_last_server_contact');
  });

  it.each([
    [403, 'REAUTH_REQUIRED'],
    [403, 'REAUTH_FAILED'],
    [403, 'ACCOUNT_LOCKED'],
  ])('rethrows a %s %s refusal instead of letting the download through', async (status, code) => {
    mockApi([{ method: 'POST', path: URL, status, body: { error: code, message: code } }]);
    const warn = vi.fn();
    await expect(logReportExportOrWarn({ reportType: 'Filters', format: 'PDF', recordCount: 1 }, warn, 'pw'))
      .rejects.toMatchObject({ error: code });
    expect(warn).not.toHaveBeenCalled();
  });
});

// The server copy of a download (operator 2026-12-08): the export's audit row id
// is the ticket; the copy is the SAME Blob the user saved; a refusal only warns.
describe('requireExportReauth: the server copy of the saved file', () => {
  const file = () => new Blob(['%PDF-1.3 test'], { type: 'application/pdf' });

  it('sends the saved file to /api/audit/report-copy with the export id, fields before the file', async () => {
    const m = mockApi([
      { method: 'POST', path: URL, body: { success: true, exportId: EXPORT_ID } },
      { method: 'POST', path: '/api/audit/report-copy', body: { saved: true, file: 'Filters\\x.pdf' } },
    ]);
    const warn = vi.fn();
    const signed = await requireExportReauth(confirmedWith(undefined), { reportType: 'Filters', format: 'PDF', recordCount: 1 }, warn);
    const f = file();
    await signed.keepCopy(f);
    const post = m.calls('POST', '/api/audit/report-copy')[0];
    expect(post).toBeTruthy();
    const form = (post as unknown as { form: FormData }).form;
    expect([...form.keys()]).toEqual(['exportId', 'file']);
    expect(form.get('exportId')).toBe(EXPORT_ID);
    expect(form.get('part')).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it('the n-th file of one export carries part=n (PM Schedule: one workbook per year)', async () => {
    const m = mockApi([
      { method: 'POST', path: URL, body: { success: true, exportId: EXPORT_ID } },
      { method: 'POST', path: '/api/audit/report-copy', body: { saved: true } },
    ]);
    const signed = await requireExportReauth(confirmedWith(undefined), { reportType: 'PM Schedule', format: 'Excel', recordCount: 1 }, vi.fn());
    await signed.keepCopy(file(), 1);
    await signed.keepCopy(file(), 2);
    const forms = m.calls('POST', '/api/audit/report-copy').map((r) => (r as unknown as { form: FormData }).form);
    expect(forms.map((f) => f.get('part'))).toEqual([null, '2']);
  });

  it('a refused copy warns "Server copy not saved" with the server\'s reason, and never throws', async () => {
    mockApi([
      { method: 'POST', path: URL, body: { success: true, exportId: EXPORT_ID } },
      { method: 'POST', path: '/api/audit/report-copy', status: 503, body: { error: 'REPORT_COPY_FAILED', message: 'The server could not save its copy of the report.' } },
    ]);
    const warn = vi.fn();
    const signed = await requireExportReauth(confirmedWith(undefined), { reportType: 'Filters', format: 'PDF', recordCount: 1 }, warn);
    await expect(signed.keepCopy(file())).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith('Server copy not saved', expect.stringContaining('could not save its copy'));
  });

  // AZ-06 (2026-12-10): the server kept the file but could not write its audit row. The warning must not say the
  // copy was not kept.
  it('a copy kept but not recorded warns "Server copy not recorded", never "not saved"', async () => {
    mockApi([
      { method: 'POST', path: URL, body: { success: true, exportId: EXPORT_ID } },
      { method: 'POST', path: '/api/audit/report-copy', status: 503, body: { error: 'REPORT_COPY_NOT_RECORDED', message: 'The server saved its copy of the report but could not record it in the audit trail.' } },
    ]);
    const warn = vi.fn();
    const signed = await requireExportReauth(confirmedWith(undefined), { reportType: 'Filters', format: 'PDF', recordCount: 1 }, warn);
    await expect(signed.keepCopy(file())).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('Server copy not recorded', expect.stringContaining('the server kept its copy'));
  });

  it('an unreachable server during the copy also only warns', async () => {
    mockApi([{ method: 'POST', path: URL, body: { success: true, exportId: EXPORT_ID } }]);
    const warn = vi.fn();
    const signed = await requireExportReauth(confirmedWith(undefined), { reportType: 'Filters', format: 'PDF', recordCount: 1 }, warn);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    await expect(signed.keepCopy(file())).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith('Server copy not saved', expect.stringContaining('could not be reached'));
  });

  it('no export id (the log was not written, offline) sends nothing: the audit warning already said so', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    const warn = vi.fn();
    const signed = await requireExportReauth(confirmedWith(undefined), { reportType: 'Filters', format: 'PDF', recordCount: 1 }, warn);
    const fetchSpy = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    fetchSpy.mockClear();
    await signed.keepCopy(file());
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1); // only "Not recorded in audit trail"
  });
});

describe('exportReauthAction', () => {
  it('maps every report name to its own re-auth row', () => {
    for (const [name, row] of Object.entries(REPORT_EXPORT_ACTIONS)) {
      expect(exportReauthAction(name as keyof typeof REPORT_EXPORT_ACTIONS)).toBe(row);
    }
  });
});

describe('requireExportReauth', () => {
  it('prompts on the report\'s row, logs (fail-open) with the password and returns it', async () => {
    const m = mockApi([{ method: 'POST', path: URL, body: { success: true, exportId: EXPORT_ID } }]);
    const reauth = confirmedWith('pw');
    const warn = vi.fn();
    const signed = await requireExportReauth(reauth, { reportType: 'Filters', format: 'Excel', recordCount: 4 }, warn);
    expect(signed.password).toBe('pw');
    expect(typeof signed.keepCopy).toBe('function');
    expect(reauth.executeWithResult).toHaveBeenCalledWith('EXPORT_FILTERS', expect.any(Function));
    expect(m.requests[0].json).toMatchObject({ reportType: 'Filters', _currentPassword: 'pw' });
  });

  it('non-strict: an unreachable log only warns and still returns', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    const warn = vi.fn();
    const signed = await requireExportReauth(confirmedWith(undefined), { reportType: 'Filters', format: 'PDF', recordCount: 1 }, warn);
    expect(signed.password).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][1]).toMatch(/keeps no copy/);
  });

  it('strict (Audit Trail): an unreachable log rejects, so no file is produced', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    const warn = vi.fn();
    await expect(requireExportReauth(confirmedWith(undefined), { reportType: 'Audit Trail', format: 'PDF', recordCount: 1 }, warn, { strict: true }))
      .rejects.toThrow('Failed to fetch');
    expect(warn).not.toHaveBeenCalled();
  });

  it('a dismissed dialog becomes an Error with an honest message AND the REAUTH_CANCELLED code', async () => {
    const reauth = { executeWithResult: vi.fn(async () => { throw { error: 'REAUTH_CANCELLED' }; }) };
    const err: any = await requireExportReauth(reauth, { reportType: 'Filters', format: 'PDF', recordCount: 1 }, vi.fn()).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toMatch(/Export cancelled/);
    expect(isReauthCancelled(err)).toBe(true);
  });

  it('rethrows other failures unchanged', async () => {
    const boom = new Error('boom');
    const reauth = { executeWithResult: vi.fn(async () => { throw boom; }) };
    await expect(requireExportReauth(reauth, { reportType: 'Filters', format: 'PDF', recordCount: 1 }, vi.fn())).rejects.toBe(boom);
  });
});
