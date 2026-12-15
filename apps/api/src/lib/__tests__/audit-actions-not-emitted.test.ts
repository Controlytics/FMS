/**
 * Security audit LOG-10 (2026-12-15): the audit-action registry keeps entries nothing
 * writes any more (21 CFR §11 never-delete policy), so the registry alone overstates
 * what is recorded. `NOT_EMITTED_AUDIT_ACTIONS` names them exactly; this test keeps
 * that list equal to the API source in both directions:
 *  - an action written nowhere must be on the list (no silent orphan);
 *  - an action on the list must not be written anywhere (wiring one up = take it off).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AUDIT_ACTIONS, NOT_EMITTED_AUDIT_ACTIONS } from '@digilog/shared';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === '__tests__' || e.name === 'e2e' || e.name === 'node_modules') continue;
      sourceFiles(p, out);
    } else if (e.name.endsWith('.ts') && !e.name.endsWith('.test.ts')) {
      out.push(p);
    }
  }
  return out;
}

const FILES = sourceFiles(SRC).map((f) => ({
  file: relative(SRC, f).replace(/\\/g, '/'),
  text: readFileSync(f, 'utf8'),
}));

const quoted = (action: string) => new RegExp(`(['"\`])${action}\\1|AUDIT_ACTIONS\\.${action}\\b`);

/** The same strings used for something that is NOT an audit action (checked by hand 2026-12-15). */
const OTHER_MEANINGS: Record<string, string[]> = {
  APPROVAL_GRANTED: ['modules/stage-approvals/service.ts'], // a filter EVENT type
  AHU_STATE_APPROVED: ['lib/request-notify.ts'], // a notification type
  FCR_APPROVED: ['lib/request-notify.ts'], // a notification type
};

/** Written through a built name: `MANUAL_RECORD_${verb}` (super-admin/manual-change.ts). */
const BUILT_NAMES = [/MANUAL_RECORD_\$\{/];
const builtNameCovers = (action: string) =>
  action.startsWith('MANUAL_RECORD_') && FILES.some((f) => BUILT_NAMES.some((re) => re.test(f.text)));

describe('LOG-10: audit actions that are not recorded today are named exactly', () => {
  const all = Object.values(AUDIT_ACTIONS) as string[];
  const listed = new Set<string>(NOT_EMITTED_AUDIT_ACTIONS);

  it('every listed action is a registry entry, once', () => {
    expect(NOT_EMITTED_AUDIT_ACTIONS.filter((a) => !all.includes(a))).toEqual([]);
    expect(listed.size).toBe(NOT_EMITTED_AUDIT_ACTIONS.length);
  });

  it('an action written nowhere is on the list', () => {
    const orphans = all.filter(
      (a) => !listed.has(a) && !builtNameCovers(a) && !FILES.some((f) => quoted(a).test(f.text)),
    );
    expect(orphans, 'add these to NOT_EMITTED_AUDIT_ACTIONS (packages/shared/src/types/audit-actions.ts)').toEqual([]);
  });

  it('an action on the list is written nowhere', () => {
    const written: string[] = [];
    for (const a of listed) {
      for (const f of FILES) {
        if (quoted(a).test(f.text) && !(OTHER_MEANINGS[a] ?? []).includes(f.file)) written.push(`${a} in ${f.file}`);
      }
    }
    expect(written, 'take these off NOT_EMITTED_AUDIT_ACTIONS').toEqual([]);
  });

  it('the other-meaning exceptions still exist (a stale exception would hide a real writer)', () => {
    for (const [a, files] of Object.entries(OTHER_MEANINGS)) {
      for (const file of files) {
        const f = FILES.find((x) => x.file === file);
        expect(f, file).toBeDefined();
        expect(quoted(a).test(f!.text), `${a} in ${file}`).toBe(true);
        expect(new RegExp(`action:\\s*[^\\n]*['"\`]${a}['"\`]`).test(f!.text), `${a} as an action in ${file}`).toBe(false);
      }
    }
  });
});
