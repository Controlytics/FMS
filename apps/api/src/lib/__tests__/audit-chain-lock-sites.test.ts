/**
 * Security audit DB-14 (2026-12-15): the documented lock order is
 * filter_details -> AHU rows -> stage approvals -> the audit chain (taken by the first
 * auditLog, written LAST: audit-row-last.test.ts). A transaction that takes the chain
 * lock EARLY, with `lockAuditChain(tx)`, may then lock only audit_trail rows (F-24:
 * chain lock, the audit row, its record), or be a restore, which rewrites every table
 * under the chain lock on purpose (backup.repository.ts). Each early site below was
 * read on 2026-12-15 and does exactly that. A new site fails this test: check that
 * nothing after it locks a non-audit row, then add it here with its reason.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const EXPECTED: Record<string, { count: number; why: string }> = {
  'lib/audit.ts': { count: 1, why: 'auditLog itself, at the end of every transaction' },
  'modules/audit/routes.ts': { count: 5, why: 'redact, bulk redact, edit, delete, bulk delete: audit_trail rows only' },
  'modules/super-admin/routes.ts': { count: 3, why: 'retirement record edit (after the asset writes), replacement edit + delete: audit_trail rows only' },
  'modules/super-admin/record-edit-routes.ts': { count: 1, why: 'RFID track record edit (after the tag writes): audit_trail row only' },
  'modules/backup/backup.repository.ts': { count: 1, why: 'restore: the chain lock before its TRUNCATE, on purpose' },
  // WAPT-10 (2026-12-16): before the FOR UPDATE read of the rows it copies whole into its record (as bulk delete).
  // After the lock: audit_trail rows, then its own marker row in system_config, which it already deleted after
  // the chain lock (auditLog's) before; nothing else writes that key. Runs once, at start-up (DECISIONS #48).
  'modules/audit/purge-removed-guest-records.ts': { count: 1, why: 'one-time guest-record purge: its audit_trail rows, then its own marker row' },
};

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === '__tests__' || e.name === 'e2e' || e.name === 'node_modules') continue;
      sourceFiles(p, out);
    } else if (e.name.endsWith('.ts') && !e.name.endsWith('.test.ts') && !e.name.endsWith('.d.ts')) {
      out.push(p);
    }
  }
  return out;
}

describe('DB-14: early audit-chain locks are the reviewed ones only', () => {
  it('lockAuditChain is called exactly at the reviewed sites', () => {
    const found: Record<string, number> = {};
    for (const f of sourceFiles(SRC)) {
      const n = (readFileSync(f, 'utf8').match(/\bawait\s+lockAuditChain\(/g) ?? []).length;
      if (n) found[relative(SRC, f).replace(/\\/g, '/')] = n;
    }
    expect(found).toEqual(Object.fromEntries(Object.entries(EXPECTED).map(([k, v]) => [k, v.count])));
  });
});
