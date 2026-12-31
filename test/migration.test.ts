// Upgrading an existing database while another process upgrades it too, and
// filling in what earlier versions did not store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { addColumn, openDb, setUp, type DB } from '../src/db.ts';
import { tempDir, testRoot } from './helpers.ts';
import { FIXTURES, fixtureKeys, fixtureNames, schemaKey, schemaSql } from './schemas.ts';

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
  const dir = mkdtempSync(join(testRoot(), 'cb-test-'));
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
  const dir = mkdtempSync(join(testRoot(), 'cb-test-'));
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

test("openDb gives each workspace that uses a folder its repository's preferences, under the address recorded for it, and leaves the old rows for an earlier watcher", (t) => {
  const path = join(tempDir(t), 'callboard.db');
  const db = openDb(path);
  db.exec("INSERT INTO clients (name) VALUES ('acme'), ('globex'), ('idle')");
  for (const c of ['acme', 'globex']) db.prepare("INSERT INTO initiatives (id, name, client, created_at) VALUES (?, 'I', ?, '')").run(c, c);
  const task = db.prepare("INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES (?, ?, ?, ?, '')");
  task.run('acme.1', 'acme', '/shared', 'a');
  task.run('globex.1', 'globex', '/shared', 'b');
  task.run('acme.2', 'acme', '/gone', 'c');
  task.run('acme.3', 'acme', '/copy', 'd');
  const seen = db.prepare("INSERT INTO private_checks (task_id, commit_sha, names_key, remote, visibility, hits_json, checked_at) VALUES (?, 'c', 'k', ?, 'public', '[]', 't1')");
  seen.run('acme.2', 'github.com/acme/demo');
  seen.run('acme.3', 'github.com/acme/demo');
  // Folders whose latest check was at another origin, or at none: an earlier GitHub address is not theirs to give permission under.
  const later = db.prepare("INSERT INTO private_checks (task_id, commit_sha, names_key, remote, visibility, hits_json, checked_at) VALUES (?, 'c2', 'k', ?, 'unknown', '[]', 't2')");
  for (const [id, path, remote] of [['acme.4', '/elsewhere', 'other.example/acme/b'], ['acme.5', '/local', null]] as const) {
    task.run(id, 'acme', path, id);
    seen.run(id, 'github.com/acme/a');
    later.run(id, remote);
  }
  // The table as it was, with its key.
  db.exec('DROP TABLE prefs; DROP TABLE repo_folders');
  db.exec('CREATE TABLE prefs (layer TEXT NOT NULL, scope TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, set_at TEXT NOT NULL, PRIMARY KEY (layer, scope, key))');
  const pref = db.prepare('INSERT INTO prefs VALUES (?, ?, ?, ?, ?)');
  pref.run('global', '', 'pr.footer', 'All', 't1');
  pref.run('client', 'acme', 'pr.footer', 'Ours', 't1');
  pref.run('repo', '/shared', 'pr.footer', 'Shared', 't1');
  pref.run('repo', '/gone', 'pr.footer', 'Gone', 't1');
  pref.run('repo', '/copy', 'pr.footer', 'Copy', 't2');
  pref.run('repo', '/gone', 'pr.draft-at-convergence', 'off', 't1');
  pref.run('repo', '/copy', 'pr.draft-at-convergence', 'on', 't2');
  pref.run('repo', '/elsewhere', 'pr.draft-at-convergence', 'on', 't3');
  pref.run('repo', '/local', 'pr.draft-at-convergence', 'on', 't3');
  pref.run('repo', '/unused', 'pr.footer', 'Unused', 't1');
  db.close();
  for (let pass = 0; pass < 2; pass++) {
    const again = openDb(path);
    const got = again.prepare('SELECT layer, client, scope, key, value FROM prefs ORDER BY layer, client, scope, key').all().map((r) => Object.values(r).join(' | '));
    assert.deepEqual(got.filter((r) => !r.startsWith('repo |  |')), [
      'client |  | acme | pr.footer | Ours', 'global |  |  | pr.footer | All',
      'repo | acme | /elsewhere | pr.draft-at-convergence | on', 'repo | acme | /local | pr.draft-at-convergence | on',
      'repo | acme | /shared | pr.footer | Shared', 'repo | acme | /unused | pr.footer | Unused',
      'repo | acme | github.com/acme/demo | pr.draft-at-convergence | off', 'repo | acme | github.com/acme/demo | pr.footer | Copy',
      'repo | globex | /shared | pr.footer | Shared', 'repo | globex | /unused | pr.footer | Unused', 'repo | idle | /unused | pr.footer | Unused',
    ], `open ${pass + 1}`);
    assert.equal(got.filter((r) => r.startsWith('repo |  |')).length, 8, 'what an earlier watcher reads');
    assert.deepEqual(again.prepare('SELECT client, path, address FROM repo_folders ORDER BY path').all().map((r) => Object.values(r).join(' ')), ['acme /copy github.com/acme/demo', 'acme /gone github.com/acme/demo']);
    again.close();
  }
});

test('openDb fills in the template of a task planned before it was stored', () => {
  const dir = mkdtempSync(join(testRoot(), 'cb-test-'));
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

test('openDb fills in the delivery a prediction was made under, from the delivery events before it', (t) => {
  const dir = tempDir(t);
  const path = join(dir, 'callboard.db');
  const db = openDb(path);
  db.exec("INSERT INTO clients (name) VALUES ('acme')");
  for (const id of ['i', 'ii']) {
    db.prepare("INSERT INTO initiatives (id, name, client, created_at) VALUES (?, 'I', 'acme', 't0')").run(id);
    db.prepare("INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES (?, ?, '/r', ?, 't0')").run(`${id}.1`, id, id);
  }
  const ev = db.prepare("INSERT INTO events (at, kind, detail) VALUES (?, 'delivery', ?)");
  ev.run('t2', 'delivery turned on for i');
  ev.run('t4', 'delivery turned off for i');
  // Another initiative's switch, whose name starts with i's, is not i's.
  ev.run('t1', 'delivery turned on for ii');
  const pred = db.prepare("INSERT INTO predictions (task_id, at, rounds, next, reason, key) VALUES (?, ?, 0, 'author', 'r', ?)");
  for (const at of ['t1', 't2', 't3', 't5']) pred.run('i.1', at, at);
  pred.run('ii.1', 't0', 'before');
  pred.run('ii.1', 't3', 'after');
  // One the engine recorded with its delivery: left as it is.
  db.prepare("INSERT INTO predictions (task_id, at, rounds, next, reason, key, delivery) VALUES ('i.1', 't6', 0, 'author', 'r', 'kept', 1)").run();
  db.close();
  const again = openDb(path);
  const got = (again.prepare('SELECT task_id, at, delivery FROM predictions ORDER BY id').all() as { task_id: string; at: string; delivery: number }[]).map((r) => `${r.task_id}@${r.at}:${r.delivery}`);
  assert.deepEqual(got, ['i.1@t1:0', 'i.1@t2:1', 'i.1@t3:1', 'i.1@t5:0', 'ii.1@t0:0', 'ii.1@t3:1', 'i.1@t6:1']);
  again.close();
});

test("openDb carries the docs check once called text-only over to behavior-change: its rows, pushed keys, taken-back items, and handoff triggers", (t) => {
  const path = join(tempDir(t), 'callboard.db');
  const db = openDb(path);
  db.exec("INSERT INTO clients (name) VALUES ('acme')");
  db.exec("INSERT INTO initiatives (id, name, client, created_at) VALUES ('i', 'I', 'acme', 't0')");
  db.exec("INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES ('i.1', 'i', '/r', 'b', 't0')");
  db.exec("INSERT INTO participants (id, task_id, role, harness, worktree, agent_name) VALUES ('i.1.author', 'i.1', 'author', 'fake', '/w', 'fake-author')");
  // As a version before the rename stored them; a skills row is left alone.
  db.exec("INSERT INTO docs_checks (task_id, kind, subject, ok, detail, at, identity) VALUES ('i.1', 'text-only', 'c1', 0, 'src/a.ts: changes code', 't1', 'h1'), ('i.1', 'skills', 'S1', 1, 'ok', 't1', NULL)");
  db.exec("INSERT INTO docs_decisions (task_id, kind, subject, decision, note, at) VALUES ('i.1', 'text-only', 'c1', 'return', 'keep it', 't2')");
  db.exec("INSERT INTO notified (key, kind, task_id, at, how) VALUES ('text-only:i.1:c1', 'text-only', 'i.1', 't1', 'pushed')");
  db.exec("INSERT INTO take_backs (item_key, task_id, agent, at) VALUES ('text-only:i.1:c1', 'i.1', 'lead', 't1')");
  db.exec("INSERT INTO handoffs (task_id, trigger_key, kind, to_participant, branch, base_round, prompt, status, created_at) VALUES ('i.1', 'docs-return:text-only:c1,skills:S1', 'docs-return', 'i.1.author', 'b', 1, 'p', 'sent', 't2')");
  db.close();
  for (let pass = 0; pass < 2; pass++) {
    const again = openDb(path);
    const col = (sql: string) => again.prepare(sql).all().map((r) => Object.values(r).join(' '));
    assert.deepEqual(col('SELECT kind, subject, identity FROM docs_checks ORDER BY kind'), ['behavior-change c1 h1', 'skills S1 '], `open ${pass + 1}`);
    assert.deepEqual(col('SELECT kind, decision, note FROM docs_decisions'), ['behavior-change return keep it']);
    assert.deepEqual(col('SELECT key, kind, how FROM notified'), ['behavior-change:i.1:c1 behavior-change pushed']);
    assert.deepEqual(col('SELECT item_key FROM take_backs'), ['behavior-change:i.1:c1']);
    assert.deepEqual(col('SELECT trigger_key FROM handoffs'), ['docs-return:behavior-change:c1,skills:S1']);
    again.close();
  }
});

/** Every table's columns and explicit indexes, independent of column order. */
function shape(db: DatabaseSync): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const objs = db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name").all() as { type: string; name: string; tbl_name: string; sql: string | null }[];
  for (const o of objs) {
    if (o.type === 'table') {
      const cols = db.prepare(`PRAGMA table_info(${o.name})`).all() as { name: string; type: string; notnull: number; dflt_value: string | null; pk: number }[];
      out[o.name] = cols.map((c) => `${c.name} ${c.type} notnull=${c.notnull} default=${c.dflt_value} pk=${c.pk}`).sort();
    } else if (o.sql) out[`index ${o.name}`] = [o.sql];
  }
  return out;
}

test('a database of each schema in the fixtures upgrades to the current schema and keeps its rows', () => {
  const files = fixtureNames();
  // In memory: openDb commits each change on its own, and on disk the waits for those commits were most of this test's time.
  const freshDb = openDb(':memory:');
  const fresh = shape(freshDb);
  freshDb.close();
  for (const f of files) {
    const db = new DatabaseSync(':memory:');
    db.exec(readFileSync(join(FIXTURES, f), 'utf8'));
    // Columns every version has had.
    db.exec("INSERT INTO clients (name) VALUES ('acme')");
    db.exec("INSERT INTO initiatives (id, name, client, created_at) VALUES ('i', 'I', 'acme', 't0')");
    db.exec("INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES ('i.1', 'i', '/r', 'b', 't0')");
    // A wait between two tasks, in every version that has them: it holds after the upgrade, and neither task has moved.
    const waits = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'task_after'").get();
    if (waits) {
      db.exec("INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES ('i.2', 'i', '/r', 'c', 't1')");
      db.exec("INSERT INTO task_after (task_id, after, at) VALUES ('i.2', 'i.1', 't1')");
    }
    // A push, in every version that keeps them: it does not say where it went, so it gives no right to replace that commit.
    const pushes = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'publishes'").get();
    if (pushes) db.exec("INSERT INTO publishes (task_id, step, commit_sha, status, at) VALUES ('i.1', 'push', 'abc', 'done', 't1')");
    // A solo report, in every version that has reports: it predates outcomes, so it upgrades as done.
    const reports = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'reports'").get();
    if (reports) {
      db.exec("INSERT INTO participants (id, task_id, role, harness, worktree, agent_name) VALUES ('i.1.worker', 'i.1', 'worker', 'fake', '/w', 'fake-worker')");
      db.exec("INSERT INTO reports (task_id, by_participant, text, at) VALUES ('i.1', 'i.1.worker', 'Installed.', 't1')");
    }
    for (let pass = 0; pass < 2; pass++) {
      setUp(db);
      assert.deepEqual(shape(db), fresh, `${f}, open ${pass + 1}`);
      assert.deepEqual(db.prepare("SELECT id, branch, closed_at, template FROM tasks WHERE id = 'i.1'").all().map((r) => ({ ...r })),
        [{ id: 'i.1', branch: 'b', closed_at: null, template: null }], f);
      assert.equal(db.prepare('SELECT 1 FROM tasks WHERE queue_place IS NOT NULL').all().length, 0, f);
      if (waits) assert.deepEqual(db.prepare('SELECT task_id, after FROM task_after').all().map((r) => ({ ...r })), [{ task_id: 'i.2', after: 'i.1' }], f);
      assert.equal(db.prepare('SELECT 1 FROM stack_moves').all().length, 0, `${f}: a task that was linked before stays on its own base`);
      if (pushes) assert.deepEqual({ ...db.prepare('SELECT confirmed, repo, ref FROM publishes').get()! }, { confirmed: 0, repo: null, ref: null }, f);
      if (reports) {
        assert.deepEqual(db.prepare('SELECT task_id, text, outcome FROM reports').all().map((r) => ({ ...r })),
          [{ task_id: 'i.1', text: 'Installed.', outcome: 'done' }], f);
      }
    }
    db.close();
  }
});

/**
 * Columns that every schema main has had with their table already holds, so
 * no fixture lacks them: only a home opened by a branch before it merged can
 * (the schemas are in git history: docs/journal/2026-12-29-trim-schema-fixtures.md).
 */
const BRANCH_ONLY: [table: string, column: string][] = [
  ['tasks', 'derived_from'],
  ['participants', 'typed_at'], ['participants', 'typed_hook'], ['participants', 'released_at'],
  ['docs_checks', 'identity'],
  ['writer_inputs', 'reopens'], ['writer_inputs', 'cancelled'],
];

test('a database a branch made before it merged gains the columns the branch added later, and keeps its rows', () => {
  const db = openDb(':memory:');
  const fresh = shape(db);
  db.exec("INSERT INTO writer_inputs (client, kind, text, status, created_at) VALUES ('acme', 'request', 'the setup guide', 'waiting', 't0')");
  for (const [table, column] of BRANCH_ONLY) {
    db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
    setUp(db);
    assert.deepEqual(shape(db)[table], fresh[table], `${table}.${column}`);
  }
  assert.deepEqual({ ...(db.prepare('SELECT text, reopens, cancelled FROM writer_inputs').get() as object) }, { text: 'the setup guide', reopens: 0, cancelled: 0 });
  db.close();
});

/** A database that says `columns` of what each table holds, and tells `step` each column setUp adds and each table it rebuilds. */
function watched(db: DatabaseSync, step: (s: string) => void, columns?: (real: object[]) => object[]): DB {
  return new Proxy(db, {
    get(target, prop) {
      if (prop === 'exec') {
        return (sql: string) => {
          const added = /^ALTER TABLE (\w+) ADD COLUMN (\w+)/.exec(sql);
          const rebuilt = /ALTER TABLE (\w+)_new RENAME TO/.exec(sql);
          if (added) step(`${added[1]}.${added[2]}`);
          if (rebuilt) step(`${rebuilt[1]} rebuilt`);
          return target.exec(sql);
        };
      }
      if (prop === 'prepare' && columns) {
        return (sql: string) => {
          const st = target.prepare(sql);
          return sql.startsWith('PRAGMA table_info(') ? { all: () => columns(st.all()) } : st;
        };
      }
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  }) as unknown as DB;
}

/** Every step setUp can take: it tries to add each column where a table seems to have none, and to rebuild where every column seems NOT NULL. */
function allSteps(): Set<string> {
  const steps = new Set<string>();
  for (const columns of [() => [], (real: object[]) => real.map((c) => ({ ...c, notnull: 1 }))]) {
    const db = openDb(':memory:');
    setUp(watched(db, (s) => steps.add(s), columns));
    db.close();
  }
  return steps;
}

/** Main's first schema, kept whatever steps it takes: it lacks every table made since, and allSteps does not look for those. */
const FIRST = '06-4626aa1.sql';
/** The one test/ideas.test.ts upgrades. It is not counted on here, so that test may change without this one. */
const IDEAS = '29-5bf2a06.sql';

test('every upgrade step has a fixture that takes it, and every fixture is needed', () => {
  const files = fixtureNames().filter((f) => f !== IDEAS);
  assert.ok(files.includes(FIRST), `${FIRST} is gone from ${FIXTURES}`);
  const current = openDb(':memory:');
  const key = schemaKey(schemaSql(current));
  const fresh = shape(current);
  current.close();
  const takes = new Map<string, Set<string>>();
  const needed = new Set([FIRST]);
  for (const f of files) {
    const text = readFileSync(join(FIXTURES, f), 'utf8');
    if (schemaKey(text) === key) needed.add(f);
    const db = new DatabaseSync(':memory:');
    db.exec(text);
    const steps = new Set<string>();
    setUp(watched(db, (s) => steps.add(s)));
    // One that does not reach the current schema shows a step setUp lacks: never one to delete.
    if (!isDeepStrictEqual(shape(db), fresh)) needed.add(f);
    db.close();
    takes.set(f, steps);
  }
  const branchOnly = new Set(BRANCH_ONLY.map((c) => c.join('.')));
  const steps = [...allSteps()].filter((s) => !branchOnly.has(s));
  const untaken = (fs: string[]) => steps.filter((s) => !fs.some((f) => takes.get(f)!.has(s)));
  assert.deepEqual(untaken(files), [], 'no fixture lacks what these upgrade steps add: bring back the one that did (git log --diff-filter=D --name-only -- test/fixtures/schemas)');
  // The current schema's file comes first: the test below asks for it.
  if (!fixtureKeys().has(key)) return;
  let left = files;
  for (const f of files.toReversed()) {
    const without = left.filter((x) => x !== f);
    if (!needed.has(f) && !untaken(without).length) left = without;
  }
  assert.deepEqual(files.filter((f) => !left.includes(f)), [], 'the other fixtures take every upgrade step these take: delete them (git rm) with your change');
});

test('the current schema has a fixture, so the next change to it is tested as an upgrade from this one', (t) => {
  const db = openDb(join(tempDir(t), 'callboard.db'));
  const key = schemaKey(schemaSql(db));
  db.close();
  assert.ok(fixtureKeys().has(key), 'no file in test/fixtures/schemas has the schema src/db.ts creates now: run node test/fixtures/schemas/generate.ts, which adds it, and commit the file with your change');
});

test('schemas that differ only in comments and spacing are the same; one more column makes another', () => {
  const sql = 'CREATE TABLE a (\n  id  INTEGER, -- the row (1, 2)\n  b TEXT\n);';
  assert.equal(schemaKey(sql), schemaKey('-- made by hand\nCREATE TABLE a(id INTEGER, b TEXT);'));
  assert.notEqual(schemaKey(sql), schemaKey('CREATE TABLE a (id INTEGER, b TEXT, c TEXT);'));
});

test('what quotes hold is part of the schema: spacing, commas, comment marks, and escaped quotes in a default or a name', () => {
  const key = (def: string) => schemaKey(`CREATE TABLE t (s TEXT DEFAULT ${def}, n TEXT);`);
  for (const [a, b] of [["'a b'", "'a  b'"], ["'a,b'", "'a, b'"], ["'a -- b'", "'a -- c'"], ["'it''s  a'", "'it''s a'"], ["'/* a */'", "'/* b */'"]] as const) assert.notEqual(key(a), key(b), `${a} and ${b}`);
  for (const [l, r] of ['""', '``', '[]']) assert.notEqual(schemaKey(`CREATE TABLE t (${l}a b${r} TEXT);`), schemaKey(`CREATE TABLE t (${l}a  b${r} TEXT);`), `${l}${r}`);
  // Outside them, comments and spacing still do not count, whatever quotes a comment holds.
  assert.equal(schemaKey("CREATE TABLE t ( -- the row's  (own)\n  s TEXT DEFAULT 'a  b' /* it's\n two lines */ );"), "CREATE TABLE t(s TEXT DEFAULT 'a  b');");
});

test("advisor_questions from before the advisor answered the developer's questions loses its NOT NULLs, once, and keeps its rows", (t) => {
  const path = join(tempDir(t), 'callboard.db');
  openDb(path).close();
  const old = new DatabaseSync(path);
  // As part 1 of the advisor made it: every question for a briefing's section.
  old.exec(`PRAGMA foreign_keys = OFF; DROP TABLE advisor_questions;
    CREATE TABLE advisor_questions (id INTEGER PRIMARY KEY AUTOINCREMENT, briefing_id INTEGER NOT NULL REFERENCES briefings(id), task_id TEXT NOT NULL REFERENCES tasks(id),
      section TEXT NOT NULL, text TEXT NOT NULL, asked_by TEXT NOT NULL, asked_at TEXT NOT NULL, answer TEXT, answered_by TEXT, answered_at TEXT);
    INSERT INTO advisor_questions (briefing_id, task_id, section, text, asked_by, asked_at, answer) VALUES (4, 'demo.1', 'judgment', 'Why three?', 'advisor-acme.advisor', 'x', 'Old client.');`);
  old.close();
  for (let i = 0; i < 2; i++) openDb(path).close();
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: false });
  const cols = db.prepare('PRAGMA table_info(advisor_questions)').all() as { name: string; notnull: number }[];
  assert.deepEqual(cols.filter((c) => ['briefing_id', 'section', 'consult_id', 'check_id'].includes(c.name)).map((c) => `${c.name}:${c.notnull}`),
    ['briefing_id:0', 'section:0', 'consult_id:0', 'check_id:0']);
  assert.deepEqual({ ...(db.prepare('SELECT id, briefing_id, section, text, answer FROM advisor_questions').get() as object) },
    { id: 1, briefing_id: 4, section: 'judgment', text: 'Why three?', answer: 'Old client.' });
  // A question for a consult needs neither.
  db.prepare("INSERT INTO advisor_questions (task_id, text, asked_by, asked_at, consult_id) VALUES ('demo.1', 'Measured?', 'a', 'y', 3)").run();
  db.close();
});

test('questions from before a delegate could ask without a task loses task_id\'s NOT NULL, once, and keeps its rows, ids, and documents', (t) => {
  const path = join(tempDir(t), 'callboard.db');
  openDb(path).close();
  const old = new DatabaseSync(path);
  // As every earlier version made it: every question on a task.
  old.exec(`PRAGMA foreign_keys = OFF; DROP TABLE questions;
    CREATE TABLE questions (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL REFERENCES tasks(id), raised_by TEXT, text TEXT NOT NULL,
      status TEXT NOT NULL, answer TEXT, answered_via TEXT, created_at TEXT NOT NULL, answered_at TEXT,
      kind TEXT, commit_sha TEXT, title TEXT, round INTEGER, approved_doc INTEGER);
    INSERT INTO clients (name) VALUES ('demo');
    INSERT INTO initiatives (id, name, client, created_at) VALUES ('d', 'D', 'demo', 't0');
    INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES ('d.1', 'd', '/r', 'b', 't0');
    INSERT INTO questions (task_id, raised_by, text, status, created_at, kind, title, approved_doc) VALUES ('d.1', 'd.1.author', 'Approve?', 'answered', 't1', 'pr-body', 'Add it', 1);
    INSERT INTO questions (task_id, raised_by, text, status, created_at) VALUES ('d.1', 'd.1.author', 'Gone?', 'open', 't2');
    DELETE FROM questions WHERE id = 2;
    INSERT INTO documents (question_id, version, by, source, path, text, created_at) VALUES (1, 1, 'agent', '/b.md', '/doc/v1.md', 'Body', 't1');`);
  old.close();
  for (let i = 0; i < 2; i++) openDb(path).close();
  const db = new DatabaseSync(path);
  const cols = db.prepare('PRAGMA table_info(questions)').all() as { name: string; notnull: number }[];
  assert.deepEqual(cols.filter((c) => ['task_id', 'client'].includes(c.name)).map((c) => `${c.name}:${c.notnull}`), ['task_id:0', 'client:0']);
  assert.deepEqual({ ...(db.prepare('SELECT id, task_id, text, kind, title, approved_doc, client FROM questions').get() as object) },
    { id: 1, task_id: 'd.1', text: 'Approve?', kind: 'pr-body', title: 'Add it', approved_doc: 1, client: null });
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM documents d JOIN questions q ON q.id = d.question_id').get() as { n: number }).n, 1);
  // A task-less question names its workspace; the next id is past every id ever used.
  const r = db.prepare("INSERT INTO questions (client, raised_by, text, status, created_at) VALUES ('demo', 'claude-lead', 'Which design?', 'open', 't3')").run();
  assert.equal(Number(r.lastInsertRowid), 3);
  // A question names its task or its workspace.
  assert.throws(() => db.prepare("INSERT INTO questions (raised_by, text, status, created_at) VALUES ('x', 'Nowhere?', 'open', 't4')").run(), /CHECK constraint failed/);
  db.close();
});
