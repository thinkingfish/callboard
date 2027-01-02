// callboard workspace rename and forget on the command line: what a rename
// moves, what it refuses, the old name afterwards, and a rename cut short
// between its commit and its folders' moves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { advisorLaunchText, ensureAdvisor, ensureMemoryMaker } from '../src/advisor.ts';
import { type DB, openDb } from '../src/db.ts';
import type { Ctx } from '../src/engine.ts';
import { onPausePoint } from '../src/faults.ts';
import { renameWorkspace } from '../src/rename.ts';
import { finishRename } from '../src/renamemoves.ts';
import { addHandoff } from '../src/message.ts';
import { messagePrompt } from '../src/core/prompts.ts';
import { q, run } from '../src/store.ts';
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

test('a former name in the words of an answer, a note, a title, or an idea is left as written, in both spellings of the flag', (t) => {
  const e = acme(t);
  e.cb('plan', 'demo.1', '--template', 'fakepair');
  e.cb('delegate', 'add', 'lead', '--what', 'converged', '--workspace', 'acme');
  e.cb('workspace', 'rename', 'acme', 'globex');
  const plain = (sql: string) => rows<Record<string, unknown>>(e, sql).map((r) => ({ ...r }));
  // The console passes an answer as one argument; a shell may split it.
  for (const [n, words] of [['--workspace=acme'], ['--workspace', 'acme'], ['use', '--workspace=acme', 'here']].entries()) {
    const text = words.join(' ');
    withDb(e, (db) => run(db, "INSERT INTO questions (id, task_id, raised_by, text, status, created_at) VALUES (?, 'demo.1', 'demo.1.author', 'Which flag?', 'open', ?)", n + 1, AT));
    const said = [e.cb('answer', `Q${n + 1}`, ...words), e.cb('initiative', 'progress', 'demo', ...words), e.cb('task', 'title', 'demo.1', ...words), e.cb('note', 'demo.1', ...words, '--as', 'lead')];
    assert.deepEqual(plain(`SELECT answer FROM questions WHERE id = ${n + 1}`), [{ answer: text }]);
    assert.deepEqual(plain("SELECT progress FROM initiatives WHERE id = 'demo'"), [{ progress: text }]);
    assert.deepEqual(plain("SELECT title FROM tasks WHERE id = 'demo.1'"), [{ title: text }]);
    assert.deepEqual(plain('SELECT text FROM delegate_notes ORDER BY id DESC LIMIT 1'), [{ text }]);
    assert.doesNotMatch(said.join('\n'), /is now globex/);
  }
  // A command that does read the flag takes the old name still, a delegate's and a view with a word before it too.
  for (const cmd of [['worknote', 'list', '--workspace=acme', '--as', 'lead'], ['worknote', 'list', '--workspace', 'acme', '--as', 'lead'], ['status', '--all', '--workspace=acme'], ['pref', 'show', '--client=acme']]) {
    const r = e.cbRaw({}, ...cmd);
    assert.equal(r.status, 0, r.out);
    assert.equal(r.out.split('workspace acme is now globex; use the new name.').length, 2, `said once: ${r.out}`);
  }
  // Where the command reads the flag too, words after -- are text.
  e.cb('idea', 'add', '--workspace=acme', '--', '--workspace=acme');
  assert.deepEqual(plain('SELECT client, title FROM ideas ORDER BY id DESC LIMIT 1'), [{ client: 'globex', title: '--workspace=acme' }]);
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
  // As one made before workspace set checked a new name.
  const add = (name: string) => {
    withDb(e, (db) => run(db, 'INSERT INTO clients (name) VALUES (?)', name));
    e.cb('workspace', 'set', name, '--fake', e.dir);
  };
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
    const cut = e.cbRaw({ CALLBOARD_CRASH_AT: point }, 'workspace', 'rename', 'acme', 'globex');
    assert.equal(cut.status, 70, `${point}: ${cut.out}`);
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

test('a command that found its workspace, and then waited behind a rename, saves nothing under the old name', (t) => {
  const e = acme(t);
  t.after(() => onPausePoint(null));
  const repo = e.repo;
  e.cb('initiative', 'add', 'other', '--workspace', 'acme', '--name', 'Other');
  const other = openDb(join(e.home, 'callboard.db'));
  t.after(() => other.close());
  const adapter = { sessions: () => new Map(), status: () => null } as unknown as Ctx['adapter'];
  const idea = rows<{ id: number }>(e, 'SELECT id FROM ideas')[0]!.id;
  const names = ['acme', 'globex'];
  for (const command of [
    ['pref', 'set', '--workspace', 'NOW', 'review.max-rounds', '5'],
    ['pref', 'set', '--workspace', 'NOW', '--repo', repo, 'review.max-rounds', '5'],
    ['pref', 'unset', '--workspace', 'NOW', 'advisor.standby'],
    ['pref', 'set', '--initiative', 'advisor-NOW', 'review.max-rounds', '5'],
    ['delegate', 'add', 'lead', '--what', 'converged', '--workspace', 'NOW'],
    ['delegate', 'add', 'lead', '--what', 'converged', '--initiative', 'other'],
    ['delegate', 'rm', 'lead', '--workspace', 'NOW'],
    ['writer', 'ask', '--workspace', 'NOW', 'Explain it'],
    ['writer', 'track', '--workspace', 'NOW', repo],
    ['advisor', 'consult', `idea:I${idea}`, 'Why?'],
  ]) {
    const [from, to] = names as [string, string];
    let after = '';
    onPausePoint((p) => {
      if (p !== 'workspace-write' || after) return;
      renameWorkspace({ db: other, adapter, out: () => {} }, from, to);
      finishRename(other);
      after = dump(e);
    });
    const r = e.cbRaw({}, ...command.map((a) => a.replace('NOW', from)));
    onPausePoint(null);
    const what = command.join(' ');
    assert.ok(after, `${what} writes for a workspace without looking again`);
    assert.notEqual(r.status, 0, `${what}: ${r.out}`);
    assert.match(r.out, new RegExp(`renamed.*nothing was saved`), what);
    assert.doesNotMatch(r.out, /\n +at /, what);
    assert.equal(dump(e), after, what);
    names.reverse();
  }
});

test('a question waiting for an advisor that has not started is given to it anew, in the developer\'s words and with today\'s folders', (t) => {
  const e = acme(t);
  // Nothing starts: every launch waits for memory.
  e.cb('pref', 'set', 'resources.min-available', '900TiB');
  e.cb('pref', 'set', '--workspace', 'acme', 'advisor', 'on');
  const idea = rows<{ id: number }>(e, 'SELECT id FROM ideas')[0]!.id;
  const words = `Does advisor-acme read ${join(e.home, 'advisors', 'acme', 'x.md')}?`;
  e.cb('advisor', 'consult', `idea:I${idea}`, words);
  e.cb('tick');
  const waiting = () => rows<{ to_participant: string; prompt: string }>(e, "SELECT to_participant, prompt FROM handoffs WHERE kind = 'advisor-consult' AND status = 'pending'");
  assert.equal(waiting().length, 1);
  assert.equal(rows(e, 'SELECT * FROM launch_waits').length, 1);
  e.cb('workspace', 'rename', 'acme', 'globex');
  e.cb('tick');
  const [h, ...more] = waiting();
  assert.deepEqual(more, []);
  assert.equal(h!.to_participant, 'advisor-globex.advisor');
  assert.ok(h!.prompt.includes(`> ${words}`), h!.prompt);
  assert.ok(h!.prompt.includes(`--file ${join(e.home, 'advisors', 'globex')}/`), h!.prompt);
  assert.equal(rows(e, "SELECT * FROM advisor_consults WHERE status = 'waiting' AND advisor = 'advisor-globex.advisor'").length, 1);
});

test('a message not delivered yet keeps its words, though they name a seat and a folder of the old name', (t) => {
  const e = acme(t);
  const text = `Keep the branch advisor-acme unchanged; see ${join(e.home, 'advisors', 'acme', 'x.md')}.`;
  withDb(e, (db) => {
    run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status) VALUES ('demo.1.author', 'demo.1', 'author', 'fake', '/w', 'fake-author', 'planned')");
    const x = Number(run(db, "INSERT INTO messages (task_id, from_participant, to_participant, to_agent, spool_name, text, status, created_at) VALUES ('advisor-acme', 'advisor-acme.advisor', 'demo.1.author', 'a', 's', ?, 'delivering', ?)", text, AT).lastId);
    addHandoff(db, q.task(db, 'demo.1')!, `message:X${x}`, 'message', 'demo.1.author', (id) => messagePrompt({
      id, message: x, from: { agent: 'fake-advisor', role: 'advisor', task: 'advisor-acme', participant: 'advisor-acme.advisor' }, text, edited: false, by: null, toTask: 'demo.1',
    }));
  });
  e.cb('workspace', 'rename', 'acme', 'globex');
  const { prompt } = rows<{ prompt: string }>(e, "SELECT prompt FROM handoffs WHERE kind = 'message'")[0]!;
  assert.ok(prompt.includes(`\n\n${text}\n\n`), prompt);
  assert.match(prompt, /the advisor on task advisor-globex, relayed/);
  assert.match(prompt, /--to advisor-globex\.advisor "<text>"$/);
  assert.equal(rows<{ text: string }>(e, 'SELECT text FROM messages')[0]!.text, text);
});

test('a question that a standby advisor took before it started keeps its place in line, and its first prompt has the case', (t) => {
  const e = acme(t);
  e.cb('pref', 'set', '--workspace', 'acme', 'advisor', 'on');
  e.cb('pref', 'set', '--workspace', 'acme', 'advisor.standby', '1');
  e.cb('pref', 'set', 'resources.min-available', '900TiB');
  withDb(e, (db) => {
    run(db, "INSERT INTO advisor_sessions (participant, client, item, assigned_at) VALUES ('advisor-acme.advisor', 'acme', 'standby', ?)", AT);
    run(db, "INSERT INTO launch_waits (participant_id, since, via, reason, checked_at) VALUES ('advisor-acme.advisor', ?, 'watcher', 'memory', ?)", AT, AT);
  });
  const item = `idea:I${rows<{ id: number }>(e, 'SELECT id FROM ideas')[0]!.id}`;
  e.cb('advisor', 'consult', item, 'Why?');
  e.cb('tick');
  const kinds = () => rows<{ kind: string }>(e, "SELECT kind FROM handoffs WHERE status = 'pending' ORDER BY id").map((r) => r.kind);
  assert.deepEqual(kinds(), ['advisor-case', 'advisor-consult']);
  e.cb('workspace', 'rename', 'acme', 'globex');
  e.cb('tick');
  assert.deepEqual(kinds(), ['advisor-consult']);
  assert.deepEqual(rows<{ w: string }>(e, "SELECT participant_id || ' ' || since AS w FROM launch_waits").map((r) => r.w), [`advisor-globex.advisor ${AT}`]);
  const first = withDb(e, (db) => advisorLaunchText(db, q.participant(db, 'advisor-globex.advisor')!));
  assert.match(first, /advisor for workspace globex/);
  assert.match(first, /The developer is reading idea I\d+ in the console/);
});

test('rename and forget list the schedules whose saved brief has the old name as a word, each with its edit, and go through', (t) => {
  const e = acme(t);
  const add = (name: string, brief: string, initiative = 'demo') => {
    writeFileSync(join(e.dir, `${name}.md`), brief);
    e.cb('schedule', 'add', name, '--initiative', initiative, '--every', 'day', '--tz', 'UTC', '--brief-file', join(e.dir, `${name}.md`), '--template', 'solo', '--repo', e.repo);
  };
  add('ideas', 'Run callboard idea list --workspace acme.\n');
  add('paused', 'See acme, then stop.\n');
  e.cb('schedule', 'pause', 'paused', '--workspace', 'acme');
  add('other-word', 'Read acme-tools, acmeology, and my_acme.\n');
  add('gone', 'For acme.\n');
  e.cb('schedule', 'rm', 'gone', '--workspace', 'acme');
  e.cb('workspace', 'set', 'initech', '--fake', e.dir);
  e.cb('initiative', 'add', 'theirs', '--workspace', 'initech', '--name', 'Theirs', '--goal', 'A goal', '--repo', e.repo);
  add('not-ours', 'For acme.\n', 'theirs');
  const listed = (out: string) => [...out.matchAll(/^ {2}callboard schedule edit .*$/gm)].map((m) => m[0]);
  const edits = (...names: string[]) => names.map((n) => `  callboard schedule edit ${n} --workspace globex --brief-file <file>`);

  const renamed = e.cb('workspace', 'rename', 'acme', 'globex');
  assert.match(renamed, /^workspace acme is now globex/);
  assert.match(renamed, /2 schedules.*still .*acme/);
  assert.deepEqual(listed(renamed), edits('ideas', 'paused'));

  writeFileSync(join(e.dir, 'new.md'), 'Run callboard idea list --workspace globex.\n');
  e.cb('schedule', 'edit', 'ideas', '--workspace', 'globex', '--brief-file', join(e.dir, 'new.md'));
  const forgot = e.cb('workspace', 'forget', 'acme');
  assert.match(forgot, /^the name acme is free/);
  assert.deepEqual(listed(forgot), edits('paused'));
  assert.deepEqual(rows(e, 'SELECT name FROM former_workspaces'), []);
});
