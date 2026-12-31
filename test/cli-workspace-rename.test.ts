// callboard workspace rename and forget on the command line: what a rename
// moves, what it refuses, the old name afterwards, and a rename cut short
// between its commit and its folders' moves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { ensureAdvisor, ensureMemoryMaker } from '../src/advisor.ts';
import { type DB, openDb } from '../src/db.ts';
import type { Ctx } from '../src/engine.ts';
import { onPausePoint } from '../src/faults.ts';
import { renameWorkspace } from '../src/rename.ts';
import { run } from '../src/store.ts';
import { ensureWriter } from '../src/writer.ts';
import { advance, basicInitiative, type Env, rows, setup } from './helpers.ts';

const AT = '2026-12-01T09:00:00.000Z';

function withDb<T>(e: Env, f: (db: DB) => T): T {
  // The seats' homes are named under CALLBOARD_HOME, which this process reads too.
  const was = process.env['CALLBOARD_HOME'];
  process.env['CALLBOARD_HOME'] = e.home;
  const db = openDb(join(e.home, 'callboard.db'));
  try {
    return f(db);
  } finally {
    db.close();
    if (was === undefined) delete process.env['CALLBOARD_HOME'];
    else process.env['CALLBOARD_HOME'] = was;
  }
}

/** Gives a workspace its advisor, memory-maker, and writer, each with a file in its folder. */
function seats(e: Env, client: string): void {
  for (const k of ['advisor.harness', 'writer.harness']) e.cb('pref', 'set', '--workspace', client, k, 'fake');
  // A pass keeps an advisor on standby, in tmux, which a CLI file's test may not start.
  e.cb('pref', 'set', '--workspace', client, 'advisor.standby', '0');
  withDb(e, (db) => {
    ensureAdvisor(db, client, 1);
    ensureMemoryMaker(db, client);
    ensureWriter(db, client);
  });
  for (const kind of ['advisors', 'writers']) {
    mkdirSync(join(e.home, kind, client, 'cases'), { recursive: true });
    writeFileSync(join(e.home, kind, client, 'cases', 'kept.md'), `${kind} of ${client}\n`);
  }
}

/** Workspace acme with a task, its seats, preferences, an idea, and lane folders. */
function acme(t: { after: (f: () => void) => void }): Env {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  seats(e, 'acme');
  e.cb('idea', 'add', 'Explain the setup', '--workspace', 'acme');
  for (const kind of ['spool', 'status', 'lanes']) mkdirSync(join(e.home, kind, 'acme'), { recursive: true });
  writeFileSync(join(e.home, 'status', 'acme', 'L1.json'), '{}');
  writeFileSync(join(e.home, 'console.json'), JSON.stringify({ token: 'x'.repeat(32), ports: { acme: 7777, '': 8888 } }));
  return e;
}

/** Every file under the folders a rename may move, with its text. */
function files(e: Env): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string): void => {
    for (const n of existsSync(d) ? readdirSync(d) : []) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else out[relative(e.home, p)] = readFileSync(p, 'utf8');
    }
  };
  for (const k of ['advisors', 'writers', 'spool', 'status', 'lanes']) walk(join(e.home, k));
  return out;
}

/** Every row of every table but the event log, for a before and after. */
const dump = (e: Env): string => JSON.stringify(rows<{ name: string }>(e, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('events', 'sqlite_sequence') ORDER BY name")
  .map(({ name }) => [name, rows(e, `SELECT * FROM ${name}`)]));

function refused(e: Env, want: RegExp, ...args: string[]): void {
  const before = [dump(e), files(e)];
  const r = e.cbRaw({}, 'workspace', 'rename', ...args);
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, want);
  assert.deepEqual([dump(e), files(e)], before, 'a refusal changes nothing');
}

const seatIds = (e: Env) => rows<{ id: string }>(e, "SELECT id FROM participants WHERE role IN ('advisor', 'writer') ORDER BY id").map((r) => r.id);

test('workspace rename keeps the work, preferences, seats, and files under the new name, and the old name still works', (t) => {
  const e = acme(t);
  const out = e.cb('workspace', 'rename', 'acme', 'globex');
  assert.match(out, /^workspace acme is now globex: 1 task, 1 idea kept; 5 folders moved$/m);
  assert.match(out, /console.*--workspace acme/s);
  assert.match(e.cb('workspace', 'list'), /^globex: .*formerly acme/m);
  assert.doesNotMatch(e.cb('workspace', 'list'), /^acme:/m);
  assert.deepEqual(seatIds(e), ['advisor-globex-memory.advisor', 'advisor-globex.advisor', 'writer-globex.writer']);
  assert.match(e.cb('pref', 'show', '--workspace', 'globex'), /advisor\.harness +fake +\(workspace globex\)/);
  assert.match(e.cb('idea', 'list', '--workspace', 'globex'), /Explain the setup/);
  assert.match(e.cb('initiative', 'list', '--workspace', 'globex'), /^demo /m);
  assert.deepEqual(files(e), {
    'advisors/globex/cases/kept.md': 'advisors of acme\n', 'writers/globex/cases/kept.md': 'writers of acme\n', 'status/globex/L1.json': '{}',
  });
  assert.deepEqual(rows<{ worktree: string }>(e, "SELECT DISTINCT worktree FROM participants WHERE role = 'advisor'").map((r) => r.worktree), [join(e.home, 'advisors', 'globex')]);
  assert.deepEqual(JSON.parse(readFileSync(join(e.home, 'console.json'), 'utf8')), { token: 'x'.repeat(32), ports: { globex: 7777, '': 8888 } });

  // The old name, in both spellings of the flag: the same standard output, with one line beside it.
  const now = e.cb('idea', 'list', '--workspace', 'globex');
  for (const flag of [['--workspace', 'acme'], ['--workspace=acme'], ['--client', 'acme']]) {
    const old = e.cb('idea', 'list', ...flag);
    assert.ok(old.startsWith(now), old);
    assert.match(old, /workspace acme is now globex; use the new name\./);
  }
  assert.match(e.cb('lanes', 'show', 'acme'), /globex/);
  // Text that only mentions the flag is the text.
  e.cb('idea', 'add', 'Try --workspace acme again', '--workspace', 'globex');
  assert.match(e.cb('idea', 'list', '--workspace', 'globex'), /Try --workspace acme again/);

  // The old name is not made anew by a script that sets it.
  assert.match(e.cbRaw({}, 'workspace', 'set', 'acme', '--fake', e.dir).out, /acme was renamed to globex.*callboard workspace forget acme/s);
  assert.match(e.cb('workspace', 'forget', 'acme'), /acme is free/);
  assert.match(e.cbRaw({}, 'idea', 'list', '--workspace', 'acme').out, /no workspace acme/);
  e.cb('workspace', 'set', 'acme', '--fake', e.dir);
});

test('renamed twice, both old names reach the workspace; renamed back, it is as it was', (t) => {
  const e = acme(t);
  const before = [seatIds(e), files(e)];
  e.cb('workspace', 'rename', 'acme', 'globex');
  e.cb('workspace', 'rename', 'globex', 'initech');
  for (const old of ['acme', 'globex']) assert.match(e.cb('initiative', 'list', '--workspace', old), /^demo +\S.* initech /m);
  e.cb('workspace', 'rename', 'initech', 'acme');
  assert.deepEqual([seatIds(e), files(e)], before);
  assert.match(e.cb('initiative', 'list', '--workspace', 'globex'), /^demo +\S.* acme /m);
  assert.deepEqual(rows<{ name: string }>(e, 'SELECT name FROM former_workspaces ORDER BY name').map((r) => r.name), ['globex', 'initech']);
});

test('what a rename refuses, changing nothing', (t) => {
  const e = acme(t);
  e.cb('workspace', 'set', 'taken', '--fake', e.dir);
  refused(e, /no workspace nobody/, 'nobody', 'x');
  refused(e, /is its name already/, 'acme', 'acme');
  refused(e, /usage: workspace rename <old> <new>/, 'acme');
  for (const bad of ['../x', 'a/b', '.hid', 'two words', '-x']) refused(e, /not a name a workspace can take|usage/, 'acme', ...(bad === '-x' ? ['--', bad] : [bad]));
  refused(e, /taken is a workspace already/, 'acme', 'taken');
  e.cb('workspace', 'rename', 'taken', 'took');
  refused(e, /taken is a former name of workspace took.*callboard workspace forget taken/s, 'acme', 'taken');
  // Workspace x-memory's first advisor would be workspace x's memory-maker.
  e.cb('workspace', 'set', 'x', '--fake', e.dir);
  seats(e, 'x');
  refused(e, /advisor-x-memory/, 'acme', 'x-memory');
  mkdirSync(join(e.home, 'writers', 'left'), { recursive: true });
  writeFileSync(join(e.home, 'writers', 'left', 'note.md'), 'someone\'s\n');
  refused(e, /writers\/left.*not empty/s, 'acme', 'left');
  // Only the developer's own shell: no session, no delegate.
  const agent = e.cbRaw({ CALLBOARD_PARTICIPANT: 'demo.1.author', CALLBOARD_TASK: 'demo.1', CALLBOARD_LAUNCH: '1' }, 'workspace', 'rename', 'acme', 'globex');
  assert.notEqual(agent.status, 0);
  e.cb('delegate', 'add', 'lead', '--what', 'converged,ready,cleanup,park', '--workspace', 'acme');
  assert.notEqual(e.cbRaw({}, 'workspace', 'rename', 'acme', 'globex', '--as', 'lead').status, 0);
  assert.match(e.cb('workspace', 'list'), /^acme:/m);
});

test('a workspace whose folder is, holds, or lies in another\'s keeps it; one that never started a seat there can be renamed out of the way', (t) => {
  const e = acme(t);
  const add = (name: string) => e.cb('workspace', 'set', name, '--fake', e.dir);
  add('./acme');
  refused(e, /share .*advisors\/acme/s, 'acme', 'other');
  const before = files(e);
  e.cb('workspace', 'rename', './acme', 'other');
  assert.deepEqual(files(e), before, 'the folder it never used is acme\'s, and stays');
  add('acme/x');
  seats(e, 'acme/x');
  refused(e, /share .*advisors\/acme\/x/s, 'acme/x', 'next');
  refused(e, /share .*advisors\/acme/s, 'acme', 'next');
  // The new name, against homes not made yet.
  add('west');
  seats(e, 'west');
  add('./east');
  refused(e, /would share .*advisors\/east/s, 'west', 'east');
  e.cb('workspace', 'rename', './east', 'north');
  e.cb('workspace', 'rename', 'west', 'east');
  assert.equal(readFileSync(join(e.home, 'advisors', 'east', 'cases', 'kept.md'), 'utf8'), 'advisors of west\n');
  add('south/x');
  refused(e, /would share .*advisors\/south/s, 'east', 'south');
  // A name through a link reaches the same folder.
  mkdirSync(join(e.home, 'advisors', 'real'), { recursive: true });
  symlinkSync(join(e.home, 'advisors', 'real'), join(e.home, 'advisors', 'link'));
  add('link/deep');
  refused(e, /would share .*advisors\/real/s, 'east', 'real');
  // An odd name with folders of its own is renamed, with its lane folders, which are named by its encoding.
  add('odd name');
  seats(e, 'odd name');
  const lane = join(e.home, 'status', `_${Buffer.from('odd name').toString('hex')}`);
  mkdirSync(lane, { recursive: true });
  writeFileSync(join(lane, 'L9.json'), '{}');
  e.cb('workspace', 'rename', 'odd name', 'even');
  assert.ok(existsSync(join(e.home, 'status', 'even', 'L9.json')) && existsSync(join(e.home, 'advisors', 'even', 'cases', 'kept.md')));
  add('..');
  seats(e, '..');
  refused(e, /outside/, '..', 'up');
});

test('cut short before its commit, a rename changed nothing; after it, the next pass or command finishes the moves', (t) => {
  const clean = acme(t);
  clean.cb('workspace', 'rename', 'acme', 'globex');
  const want = [seatIds(clean), files(clean)];
  for (const [point, finish] of [['rename-before-commit', 'tick'], ['rename-after-commit', 'tick'], ['rename-after-commit', 'command'], ['rename-between-moves', 'tick'], ['rename-between-moves', 'command']] as const) {
    const e = acme(t);
    const before = [seatIds(e), files(e)];
    assert.equal(e.cbRaw({ CALLBOARD_CRASH_AT: point }, 'workspace', 'rename', 'acme', 'globex').status, 70, point);
    if (point === 'rename-before-commit') {
      assert.deepEqual([seatIds(e), files(e)], before);
      continue;
    }
    assert.notDeepEqual(files(e), want[1]);
    // A command that only reads works meanwhile, and moves nothing.
    assert.match(e.cb('workspace', 'list'), /^globex:/m);
    if (finish === 'tick') e.cb('tick');
    else e.cb('idea', 'add', 'Next', '--workspace', 'globex');
    assert.deepEqual([seatIds(e), files(e)], want, `${point}, ${finish}`);
    assert.deepEqual(JSON.parse(readFileSync(join(e.home, 'console.json'), 'utf8')).ports, { globex: 7777, '': 8888 });
    assert.deepEqual(rows(e, "SELECT 1 FROM settings WHERE key = 'workspace-rename'"), []);
  }
});

test('a move that cannot be done holds the workspace, and only it, until what is in the way goes', (t) => {
  const e = acme(t);
  basicInitiative(e, { id: 'other', client: 'other', profileDir: e.profile('other') });
  e.cb('plan', 'demo.1', '--template', 'fakepair');
  assert.equal(e.cbRaw({ CALLBOARD_CRASH_AT: 'rename-after-commit' }, 'workspace', 'rename', 'acme', 'globex').status, 70);
  mkdirSync(join(e.home, 'advisors', 'globex'));
  const blocker = join(e.home, 'advisors', 'globex', 'mine.md');
  writeFileSync(blocker, 'in the way\n');
  // A launch of the workspace that waits, and standby due.
  withDb(e, (db) => {
    run(db, "DELETE FROM prefs WHERE key = 'advisor.standby'");
    run(db, "INSERT INTO launch_waits (participant_id, since, via, reason, checked_at) VALUES ('demo.1.author', ?, 'start', 'memory', ?)", AT, AT);
  });
  const pending = () => rows<{ value: string }>(e, "SELECT value FROM settings WHERE key = 'workspace-rename'").map((r) => (JSON.parse(r.value) as { moves: { from: string }[] }).moves.map((m) => relative(e.home, m.from)));
  e.cb('tick');
  assert.deepEqual(pending(), [['advisors/acme']], 'the other moves are done');
  assert.deepEqual(rows(e, 'SELECT id FROM launches'), [], 'nothing of the workspace starts');
  assert.equal(rows(e, 'SELECT 1 FROM launch_waits').length, 1, 'and what waited still waits');
  assert.deepEqual(readdirSync(join(e.home, 'advisors', 'globex')), ['mine.md']);
  assert.match(e.cb('attention', '--workspace', 'globex'), /\[rename\][\s\S]*advisors\/globex/);
  assert.doesNotMatch(e.cb('attention', '--workspace', 'other'), /\[rename\]/);
  assert.match(e.cb('initiative', 'list'), /other/);
  for (const cmd of [['idea', 'add', 'x', '--workspace', 'other'], ['workspace', 'rename', 'other', 'third'], ['workspace', 'rename', 'globex', 'third']]) {
    const r = e.cbRaw({}, ...cmd);
    assert.notEqual(r.status, 0);
    assert.match(r.out, /renam.*advisors\/globex/s);
  }
  assert.deepEqual(pending(), [['advisors/acme']]);
  // With no launch ahead of it, standby would start in this pass.
  withDb(e, (db) => run(db, 'DELETE FROM launch_waits'));
  e.cb('tick');
  assert.deepEqual(rows(e, 'SELECT participant_id FROM launches'), [], 'nor does standby');
  withDb(e, (db) => {
    run(db, "INSERT INTO prefs (layer, client, scope, key, value, set_at) VALUES ('client', '', 'globex', 'advisor.standby', '0', ?)", AT);
  });
  rmSync(blocker);
  e.cb('tick');
  assert.deepEqual(pending(), []);
  assert.equal(readFileSync(join(e.home, 'advisors', 'globex', 'cases', 'kept.md'), 'utf8'), 'advisors of acme\n');
  assert.doesNotMatch(e.cb('attention'), /\[rename\]/);
});

test('a late signal in the old name\'s spool folder is the workspace\'s; an agent is told of its own workspace\'s former name, and nothing of another\'s', (t) => {
  const e = acme(t);
  basicInitiative(e, { id: 'other', client: 'other', profileDir: e.profile('other') });
  for (const task of ['demo.1', 'other.1']) e.cb('plan', task, '--template', 'fakepair');
  e.cb('workspace', 'rename', 'acme', 'globex');
  mkdirSync(join(e.home, 'spool', 'acme'), { recursive: true });
  writeFileSync(join(e.home, 'spool', 'acme', '000000000000001-idea-00000000.json'), JSON.stringify({ kind: 'idea', at: AT, task: 'demo.1', title: 'Sent late', note: null, participant: 'demo.1.author', as: null }));
  e.cb('tick');
  assert.deepEqual(rows(e, 'SELECT reason FROM rejected_signals'), []);
  assert.deepEqual(rows<{ client: string }>(e, "SELECT client FROM ideas WHERE title = 'Sent late'").map((r) => r.client), ['globex']);

  const as = (task: string) => e.cbRaw({ CALLBOARD_PARTICIPANT: `${task}.author`, CALLBOARD_TASK: task, CALLBOARD_LAUNCH: '1' }, 'status', '--workspace', 'acme');
  const own = as('demo.1');
  assert.equal(own.status, 0, own.out);
  assert.match(own.out, /workspace acme is now globex/);
  const another = as('other.1');
  assert.notEqual(another.status, 0);
  assert.doesNotMatch(another.out, /globex/);
});

test('a schedule due while a folder has still to move waits, and queues its run once the rename is finished', (t) => {
  const e = acme(t);
  const brief = join(e.dir, 'brief.md');
  writeFileSync(brief, 'Tidy the notes.\n');
  e.cb('template', 'set', 'fakesolo', '--worker', 'fake');
  e.cb('schedule', 'add', 'notes', '--initiative', 'demo', '--every', 'day', '--after', '06:00', '--brief-file', brief, '--template', 'fakesolo');
  assert.equal(e.cbRaw({ CALLBOARD_CRASH_AT: 'rename-after-commit' }, 'workspace', 'rename', 'acme', 'globex').status, 70);
  const blocker = join(e.home, 'advisors', 'globex', 'mine.md');
  mkdirSync(join(e.home, 'advisors', 'globex'));
  writeFileSync(blocker, 'in the way\n');
  advance(e, 25 * 60 * 60_000);
  e.cb('tick');
  assert.deepEqual(rows(e, 'SELECT id FROM schedule_runs'), []);
  rmSync(blocker);
  e.cb('tick');
  assert.equal(rows(e, "SELECT id FROM schedule_runs WHERE status = 'queued'").length, 1);
});

test('a rename cannot come between workspace set\'s look at the former names and its save', (t) => {
  const e = acme(t);
  t.after(() => onPausePoint(null));
  // Another process's connection, there before the command begins; it does not wait for a lock.
  const other = openDb(join(e.home, 'callboard.db'));
  t.after(() => other.close());
  other.exec('PRAGMA busy_timeout = 0');
  const adapter = { sessions: () => new Map(), status: () => null } as unknown as Ctx['adapter'];
  let crossed = '';
  onPausePoint((p) => {
    if (p !== 'workspace-checked') return;
    try {
      renameWorkspace({ db: other, adapter, out: () => {} }, 'acme', 'globex');
      crossed = 'renamed';
    } catch (err) {
      crossed = (err as Error).message;
    }
  });
  const set = e.cbRaw({}, 'workspace', 'set', 'acme', '--fake', e.dir);
  onPausePoint(null);
  assert.deepEqual(rows<{ name: string }>(e, 'SELECT name FROM clients').map((r) => r.name), ['acme'], 'one workspace, not an empty second one');
  assert.match(crossed, /locked/);
  assert.equal(set.status, 0, set.out);
  // And in the other order: the rename first, and set names the workspace as it is now.
  e.cb('workspace', 'rename', 'acme', 'globex');
  assert.match(e.cbRaw({}, 'workspace', 'set', 'acme', '--fake', e.dir).out, /acme was renamed to globex/);
});
