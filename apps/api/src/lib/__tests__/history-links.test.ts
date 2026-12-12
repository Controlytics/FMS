/**
 * DB-12 deletes (operator 2026-12-12, "Refuse them"): which rows count as history that keeps a
 * record from being deleted (lib/history-links.ts), held against the database and the source.
 *
 *  - every reference the daily check knows (HISTORY_REFERENCES) to a table these deletes remove
 *    from blocks the delete, with a noun for the message;
 *  - every foreign key to those tables is either a blocking link or excluded here with a reason,
 *    so a new foreign key needs a decision;
 *  - every link column is uuid (the count compares with `= ANY($1::uuid[])`);
 *  - the app deletes those records only at the five gated places, and never deletes a PM
 *    execution record (it is history itself, and nothing gates its delete).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prisma } from '../prisma.js';
import { HISTORY_REFERENCES } from '../history-reference-check.js';
import {
  historyLinksFor, countHistoryLinks, describeHistoryLinks, HistoryLinksError, assertNoHistoryLinks,
  type LinkParent,
} from '../history-links.js';

const PARENTS: LinkParent[] = ['asset_instances', 'cleaning_cycles', 'pm_schedule_entries'];
const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', '..'); // apps/api/src

/** Foreign keys to the deleted tables that are NOT history, and why. */
const NOT_HISTORY: Record<string, string> = {
  'asset_relationships.source_asset_id': 'the record\'s own containment links, removed with it',
  'asset_relationships.target_asset_id': 'the record\'s own containment links, removed with it',
  'entity_assignments.entity_id': 'an assignment of the record, removed with it',
  'filter_details.asset_instance_id': 'the filter\'s own sidecar row, removed with it',
  'filter_details.current_cycle_id': 'a pointer the cycle delete clears (ON DELETE SET NULL)',
  'equipment_groups.block_id': 'points to a BLOCK; these deletes remove filters only (and RESTRICT refuses)',
};

describe('history links (DB-12 deletes)', () => {
  it('every daily-check reference to a deleted table is a link, with a noun', () => {
    for (const p of PARENTS) {
      const links = historyLinksFor(p).map((l) => `${l.table}.${l.column}`);
      const refs = HISTORY_REFERENCES.filter((r) => r.parent === p).map((r) => r.id);
      expect(refs.length).toBeGreaterThan(0);
      for (const id of refs) expect(links, `${p}: ${id}`).toContain(id);
      for (const l of historyLinksFor(p)) {
        expect(l.one.length).toBeGreaterThan(0);
        expect(l.many).not.toBe(l.one);
      }
    }
  });

  it('every foreign key to a deleted table is a link or excluded with a reason (a new one needs a decision)', async () => {
    const rows = await prisma.$queryRaw<Array<{ id: string; parent: string; cols: number }>>`
      SELECT c.conrelid::regclass::text || '.' || a.attname AS id,
             c.confrelid::regclass::text AS parent,
             array_length(c.conkey, 1) AS cols
        FROM pg_constraint c
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
       WHERE c.contype = 'f'
         AND c.confrelid::regclass::text IN ('asset_instances', 'cleaning_cycles', 'pm_schedule_entries')
    `;
    expect(rows.length).toBeGreaterThan(0);
    const checked = new Set(HISTORY_REFERENCES.map((r) => r.id));
    const fkLinks = new Set(PARENTS.flatMap((p) => historyLinksFor(p)
      .filter((l) => !checked.has(`${l.table}.${l.column}`))
      .map((l) => `${l.table}.${l.column}->${p}`)));
    for (const r of rows) {
      expect(Number(r.cols), r.id).toBe(1);
      const linked = fkLinks.has(`${r.id}->${r.parent}`);
      expect(linked || r.id in NOT_HISTORY, `${r.id} -> ${r.parent}: neither a history link nor excluded`).toBe(true);
      expect(linked && r.id in NOT_HISTORY, `${r.id}: both a link and excluded`).toBe(false);
    }
    // Every foreign-key link the code counts still exists as a foreign key.
    const fkIds = new Set(rows.map((r) => `${r.id}->${r.parent}`));
    for (const l of fkLinks) expect(fkIds.has(l), l).toBe(true);
    for (const id of Object.keys(NOT_HISTORY)) expect(rows.some((r) => r.id === id), id).toBe(true);
  });

  it('every link column is uuid', async () => {
    const want = PARENTS.flatMap((p) => historyLinksFor(p));
    const rows = await prisma.$queryRaw<Array<{ id: string; t: string }>>`
      SELECT table_name || '.' || column_name AS id, data_type AS t
        FROM information_schema.columns WHERE table_schema = current_schema()
    `;
    const types = new Map(rows.map((r) => [r.id, r.t]));
    for (const l of want) expect(types.get(`${l.table}.${l.column}`), `${l.table}.${l.column}`).toBe('uuid');
  });

  it('the app deletes these records only at the five gated places, and never deletes a PM execution record', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) {
          if (name === '__tests__' || name === 'e2e' || name === 'node_modules') continue;
          walk(full);
        } else if (name.endsWith('.ts') && !name.endsWith('.test.ts')) {
          files.push(full);
        }
      }
    };
    walk(SRC);
    const DELETE = /\b(assetInstance|cleaningCycle|pmScheduleEntry|pmSchedule|pmExecution)\.(delete|deleteMany)\(|deleteRecord\('pmScheduleEntry'|DELETE FROM "?(asset_instances|cleaning_cycles|pm_schedule_entries|pm_schedules|pm_executions)\b/g;
    const found: string[] = [];
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      for (const m of text.matchAll(DELETE)) found.push(`${relative(SRC, f).replace(/\\/g, '/')}: ${m[0]}`);
    }
    expect(found.sort()).toEqual([
      'modules/pm-schedules/pm-schedule-crud.ts: pmSchedule.delete(',
      'modules/pm-schedules/pm-schedule-crud.ts: pmScheduleEntry.deleteMany(',
      'modules/super-admin/routes.ts: assetInstance.delete(',
      'modules/super-admin/routes.ts: assetInstance.delete(',
      'modules/super-admin/routes.ts: cleaningCycle.delete(',
      "modules/super-admin/routes.ts: deleteRecord('pmScheduleEntry'",
    ]);

    // Each place runs its gate twice: before the signature and inside the transaction.
    const routes = readFileSync(join(SRC, 'modules/super-admin/routes.ts'), 'utf8').replace(/^import[\s\S]*?;$/gm, '');
    for (const gate of ['assertRetiredFilterHasNoHistory', 'assertReplacementFilterHasNoHistory', 'assertCycleHasNoHistory', 'assertPmVisitHasNoHistory']) {
      expect(routes.split(gate).length - 1, gate).toBeGreaterThanOrEqual(2);
    }
    const crud = readFileSync(join(SRC, 'modules/pm-schedules/pm-schedule-crud.ts'), 'utf8').replace(/^import[\s\S]*?;$/gm, '');
    expect(crud.split('assertNoScheduleHistory(').length - 1).toBeGreaterThanOrEqual(3); // definition + 2 calls
  });

  it('nouns, the answer shape and an empty id list', async () => {
    const one = { key: 'cycles', one: 'cleaning cycle', many: 'cleaning cycles', count: 1 };
    const two = { key: 'events', one: 'filter event', many: 'filter events', count: 2 };
    expect(describeHistoryLinks([one, two])).toBe('1 cleaning cycle, 2 filter events');
    const e = new HistoryLinksError('m', [one, two]);
    expect([e.statusCode, e.code, e.blockers]).toEqual([409, 'HAS_HISTORY', { cycles: 1, events: 2 }]);
    const noDb = { $queryRawUnsafe: () => { throw new Error('must not query'); } } as never;
    expect(await countHistoryLinks('cleaning_cycles', [], noDb)).toEqual([]);
    await expect(assertNoHistoryLinks('cleaning_cycles', [''], () => 'x', noDb)).resolves.toBeUndefined();
  });
});
