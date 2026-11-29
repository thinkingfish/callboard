// Upgrading an existing database while another process upgrades it too.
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
