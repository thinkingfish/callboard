// Upgrading an existing database while another process upgrades it too, and
// filling in what earlier versions did not store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { addColumn, openDb, type DB } from '../src/db.ts';

// A connection whose schema check is stale: it reports the column missing,
// as when another process adds it between this process's check and ALTER.
function staleCheck(db: DatabaseSync, table: string, column: string): DB {
  return new Proxy(db, {
    get(target, prop) {
      if (prop === 'prepare') {
        return (sql: string) => {
          const st = target.prepare(sql);
          if (sql === `PRAGMA table_info(${table})`) {
            return { all: () => (st.all() as { name: string }[]).filter((c) => c.name !== column) };
          }
          return st;
        };
      }
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  }) as unknown as DB;
}

test('addColumn accepts a column another process added after its check', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cb-mig-'));
  try {
    const path = join(dir, 'callboard.db');
    openDb(path).close();
    const db = new DatabaseSync(path);
    assert.doesNotThrow(() => addColumn(staleCheck(db, 'acks', 'via'), 'acks', 'via', 'TEXT'));
    const cols = (db.prepare('PRAGMA table_info(acks)').all() as { name: string }[]).map((c) => c.name);
    assert.equal(cols.filter((c) => c === 'via').length, 1);
    // The failed ALTER left no transaction open.
    assert.doesNotThrow(() => db.exec('BEGIN IMMEDIATE; COMMIT'));
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('addColumn still adds a missing column', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cb-mig-'));
  try {
    const path = join(dir, 'callboard.db');
    openDb(path).close();
    const db = new DatabaseSync(path);
    db.exec('ALTER TABLE acks DROP COLUMN via');
    addColumn(db as unknown as DB, 'acks', 'via', 'TEXT');
    const cols = (db.prepare('PRAGMA table_info(acks)').all() as { name: string }[]).map((c) => c.name);
    assert.ok(cols.includes('via'));
    db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('openDb fills in the template of a task planned before it was stored', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cb-tpl-'));
  try {
    const path = join(dir, 'callboard.db');
    const db = openDb(path);
    db.exec("INSERT INTO clients (name) VALUES ('acme')");
    db.exec("INSERT INTO initiatives (id, name, client, created_at) VALUES ('i', 'I', 'acme', '')");
    for (const id of ['i.1', 'i.2', 'i.3']) db.prepare("INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES (?, 'i', '/r', ?, '')").run(id, id);
    const plan = db.prepare("INSERT INTO events (at, task_id, kind, detail) VALUES ('', ?, 'plan', ?)");
    plan.run('i.1', 'launch plan from template pair (pair)');
    plan.run('i.1', 'launch plan for the author only with roles swapped from template fast-pair (pair)');
    plan.run('i.2', 'launch plan from template solo (solo)');
    db.close();
    const again = openDb(path);
    const tpl = (again.prepare('SELECT id, template FROM tasks ORDER BY id').all() as { id: string; template: string | null }[]).map((r) => [r.id, r.template]);
    assert.deepEqual(tpl, [['i.1', 'fast-pair'], ['i.2', 'solo'], ['i.3', null]], 'the latest plan wins; a task never planned has none');
    again.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
