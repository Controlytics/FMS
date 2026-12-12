/**
 * DB-08 (security audit 2026-12-10): inside a transaction, the audit row is
 * written AFTER every write that can still fail.
 *
 * `audit_trail.chain_position` comes from a sequence, and a sequence number is
 * never given back. An audit row inserted and then rolled back - because a write
 * after it was refused (a RESTRICT reference, a unique number, a lock or AHU
 * check) - used its number for good, and verify-chain reported the gap as
 * "interior row deletion detected" though nothing was deleted: a permanent false
 * tamper report in front of an inspector. Reproduced in the audit with the Super
 * Admin console's delete of a PM visit that has an execution.
 *
 * This walks the SYNTAX TREE of every non-test file under apps/api/src, finds each
 * audit write that joins a transaction - auditLog(params, tx) and
 * auditManualChange(req, opts, tx) - and fails if a later statement of the same
 * function writes through that transaction: <tx>.<model>.create / update /
 * upsert / delete (and the Many forms), <tx>.$executeRaw(Unsafe), or a helper
 * that takes the transaction and whose name ends in `Tx` (they write, lock or
 * refuse).
 *
 * The sites below keep their order ON PURPOSE (the list must match exactly):
 *   - audit-row DELETES: the record of the deletion must link to the row it
 *     deletes, or deleting the newest row would leave a gap whose neighbours
 *     still link - indistinguishable from an unused number. Nothing references
 *     audit_trail (no foreign key) and the rows are locked first, so the delete
 *     cannot be refused for dependants.
 *   - the cleaning pipeline: its audit rows record the order of events (the
 *     bypass, then the checklist it carries, then the completion), and the step
 *     after re-checks a state set earlier in the same transaction. Only
 *     gap-free positions assigned under the chain lock (DB-08 part 2, an open
 *     operator decision) close these fully.
 */
import { describe, it, expect } from 'vitest';
import ts from 'typescript';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', '..'); // apps/api/src

const ALLOWED: Record<string, string> = {
  'modules/audit/routes.ts#AUDIT_RECORD_DELETED': 'audit-row delete: the record links to the row it deletes',
  'modules/audit/routes.ts#AUDIT_RECORDS_BULK_DELETED': 'audit-row bulk delete: the record links to the rows it deletes',
  'modules/super-admin/routes.ts#AUDIT_RECORD_DELETED': 'console replacement-record delete (an audit row)',
  'modules/audit/purge-removed-guest-records.ts#AUDIT_RECORDS_BULK_DELETED': 'one-time purge of audit rows (DECISIONS #48)',
  'modules/filter-operations/cycle-write/bypass.ts#BYPASS_DEVIATION': 'pipeline: bypass, then its checklist and completion',
  'modules/stage-approvals/service.ts#STAGE_APPROVAL_APPROVED': 'pipeline: the approval, then the completion it causes',
};

const WRITE_METHODS = new Set(['create', 'createMany', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany']);
const RAW_WRITES = new Set(['$executeRaw', '$executeRawUnsafe']);

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === '__tests__' || name === 'e2e' || name === 'node_modules') continue;
      out.push(...sourceFiles(full));
    } else if (name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.endsWith('.d.ts')) {
      out.push(full);
    }
  }
  return out;
}

const unwrap = (e: ts.Expression): ts.Expression => {
  let x = e;
  while (ts.isParenthesizedExpression(x) || ts.isAsExpression(x) || ts.isNonNullExpression(x) || ts.isTypeAssertionExpression(x)) x = x.expression;
  return x;
};
const isName = (e: ts.Expression | undefined, name: string) => !!e && ts.isIdentifier(unwrap(e)) && (unwrap(e) as ts.Identifier).text === name;
const isFunction = (n: ts.Node) => ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n);

/** The transaction an audit call joins, or null when it opens its own. */
function auditTxName(call: ts.CallExpression): string | null {
  const callee = unwrap(call.expression);
  if (!ts.isIdentifier(callee)) return null;
  const at = callee.text === 'auditLog' ? 1 : callee.text === 'auditManualChange' ? 2 : -1;
  const arg = at >= 0 ? call.arguments[at] : undefined;
  return arg && ts.isIdentifier(unwrap(arg)) ? (unwrap(arg) as ts.Identifier).text : null;
}

/** What the audit call records: its action, or the console helper's verb + record type. */
function auditKey(call: ts.CallExpression, sf: ts.SourceFile): string {
  const callee = (unwrap(call.expression) as ts.Identifier).text;
  const obj = call.arguments[callee === 'auditLog' ? 0 : 1];
  const prop = (name: string) => {
    if (!obj || !ts.isObjectLiteralExpression(unwrap(obj))) return null;
    for (const p of (unwrap(obj) as ts.ObjectLiteralExpression).properties) {
      if (ts.isPropertyAssignment(p) && p.name.getText(sf) === name) {
        return ts.isStringLiteralLike(p.initializer) ? p.initializer.text : p.initializer.getText(sf);
      }
      if (ts.isShorthandPropertyAssignment(p) && p.name.text === name) return p.name.text;
    }
    return null;
  };
  return callee === 'auditLog' ? String(prop('action')) : `MANUAL_RECORD_${prop('verb')}:${prop('targetType')}`;
}

/** Does this subtree write (or lock / refuse) through `tx`? Returns what it found. */
function writesThrough(node: ts.Node, tx: string, sf: ts.SourceFile): string[] {
  const found: string[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n)) {
      const callee = unwrap(n.expression);
      if (ts.isPropertyAccessExpression(callee)) {
        const method = callee.name.text;
        const target = unwrap(callee.expression);
        // <tx>.<model>.<write>(...) and (<tx> as any)[model].<write>(...)
        if (WRITE_METHODS.has(method)
          && (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target))
          && isName(target.expression, tx)) found.push(n.getText(sf).split('\n')[0]);
        // <tx>.$executeRaw(Unsafe)(...)
        if (RAW_WRITES.has(method) && isName(target, tx)) found.push(n.getText(sf).split('\n')[0]);
      }
      // A helper that takes the transaction: someThingTx(tx, ...)
      if (ts.isIdentifier(callee) && /Tx$/.test(callee.text) && n.arguments.some((a) => isName(a, tx))) {
        found.push(n.getText(sf).split('\n')[0]);
      }
    }
    // <tx>.$executeRaw`...` (tagged template)
    if (ts.isTaggedTemplateExpression(n)) {
      const tag = unwrap(n.tag);
      if (ts.isPropertyAccessExpression(tag) && RAW_WRITES.has(tag.name.text) && isName(tag.expression, tx)) found.push(n.getText(sf).split('\n')[0]);
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

/** Every statement that runs after `stmt` in its function: later siblings, then later siblings of each enclosing block. */
function laterStatements(stmt: ts.Node): ts.Node[] {
  const out: ts.Node[] = [];
  let cur: ts.Node = stmt;
  while (cur.parent && !isFunction(cur)) {
    const parent: ts.Node = cur.parent;
    if (ts.isBlock(parent) || ts.isSourceFile(parent) || ts.isCaseClause(parent) || ts.isDefaultClause(parent)) {
      const list = parent.statements as ts.NodeArray<ts.Statement>;
      const i = list.indexOf(cur as ts.Statement);
      if (i >= 0) out.push(...list.slice(i + 1));
    }
    cur = parent;
  }
  return out;
}

interface Violation { key: string; at: string; writes: string[] }

function scan(): { audits: number; violations: Violation[] } {
  let audits = 0;
  const violations: Violation[] = [];
  for (const file of sourceFiles(SRC)) {
    const text = readFileSync(file, 'utf-8');
    if (!/audit(Log|ManualChange)\(/.test(text)) continue;
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const rel = relative(SRC, file).split('\\').join('/');
    const visit = (n: ts.Node) => {
      if (ts.isCallExpression(n)) {
        const tx = auditTxName(n);
        if (tx) {
          audits++;
          let stmt: ts.Node = n;
          while (stmt.parent && !ts.isBlock(stmt.parent) && !ts.isSourceFile(stmt.parent) && !isFunction(stmt.parent)) stmt = stmt.parent;
          const writes = laterStatements(stmt).flatMap((s) => writesThrough(s, tx, sf));
          if (writes.length) {
            const line = sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;
            violations.push({ key: `${rel}#${auditKey(n, sf)}`, at: `${rel}:${line}`, writes });
          }
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return { audits, violations };
}

describe('DB-08: an audit row joins its transaction LAST', () => {
  const { audits, violations } = scan();

  it('finds the audit writes that join a transaction (the scan is not empty)', () => {
    expect(audits).toBeGreaterThan(100);
  });

  it('no audit row is followed by a write that can still fail, except the deliberate sites', () => {
    const report = violations.map((v) => `${v.at} ${v.key}\n    then: ${v.writes.join('\n          ')}`).join('\n');
    expect(violations.map((v) => v.key).sort(), `audit row written before a write that can fail:\n${report}`)
      .toEqual(Object.keys(ALLOWED).sort());
  });
});
