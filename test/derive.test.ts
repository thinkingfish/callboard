// derive's rules, called directly against a temp database and temp git
// repositories: what a handoff request is refused for, and how the
// developer's approval widens the scope.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from '../src/spawn.ts';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, type DB } from '../src/db.ts';
import { one, q, run, type DerivationRow } from '../src/store.ts';
import { HANDOFF_LIMIT, acceptDerivation, proposeDerivation, scopeMatch, scopeOf } from '../src/derive.ts';
import type { TmuxAdapter } from '../src/adapters/tmux.ts';
import { tempDir, type Cleanup } from './helpers.ts';

/** A git repository with one commit on main, and origin set when given. */
function gitRepo(dir: string, origin?: string): string {
  mkdirSync(dir);
  const g = (...a: string[]) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  g('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'README.md'), 'x\n');
  g('add', '.');
  g('-c', 'user.email=t@example.invalid', '-c', 'user.name=T', 'commit', '-qm', 'init');
  if (origin) g('remote', 'add', 'origin', origin);
  return realpathSync(dir);
}

interface World {
  c: { db: DB; adapter: TmuxAdapter; out: (line: string) => void };
  db: DB;
  home: string;
  /** A repository outside the initiative's scope, with an origin on github.com/elsewhere. */
  target: string;
  propose: (d: Record<string, unknown>, by?: string | null) => DerivationRow;
}

/** Task demo.1 (initiative demo, in shadow mode) with an author and a reviewer, and a target repository to hand off to. */
function world(tc: Cleanup): World {
  const home = tempDir(tc);
  process.env['CALLBOARD_HOME'] = home;
  for (const k of ['CALLBOARD_PARTICIPANT', 'CALLBOARD_TASK', 'CALLBOARD_LAUNCH']) delete process.env[k];
  const src = gitRepo(join(home, 'src'), 'git@github.com:acme/main.git');
  const target = gitRepo(join(home, 'tool'), 'https://github.com/elsewhere/tool.git');
  const db = openDb(join(home, 'callboard.db'));
  const t = '2026-01-01T00:00:00.000Z';
  run(db, "INSERT INTO clients (name) VALUES ('acme')");
  run(db, "INSERT INTO initiatives (id, name, client, delivery, created_at) VALUES ('demo', 'Demo', 'acme', 0, ?)", t);
  run(db, "INSERT INTO repos (initiative_id, path) VALUES ('demo', ?)", src);
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES ('demo.1', 'demo', ?, 'feat/demo', ?)", src, t);
  for (const role of ['author', 'reviewer']) {
    run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status) VALUES (?, 'demo.1', ?, 'claude', ?, ?, 'external')",
      `demo.1.${role}`, role, src, `me-${role}`);
  }
  // Nothing these tests reach starts a session: a launch asks which run, and any other call on the adapter would fail the test.
  const c = { db, adapter: { sessions: () => new Map() } as unknown as TmuxAdapter, out: () => {} };
  const propose = (d: Record<string, unknown>, by: string | null = 'demo.1.author') =>
    proposeDerivation(c, q.task(db, 'demo.1')!, by ? q.participant(db, by)! : null, { note: 'Continue there.', repo: target, branch: 'feat/x', ...d });
  return { c, db, home, target, propose };
}

test("derive is refused unless it comes from the source task's author", (t) => {
  const w = world(t);
  assert.throws(() => w.propose({}, null), /derive for demo\.1 must come from that task's author \(pass --as <name>\)/);
  assert.throws(() => w.propose({}, 'demo.1.reviewer'), /must come from that task's author, not demo\.1\.reviewer/);
});

test('derive is refused without a handoff note, and a blank note counts as none', (t) => {
  const w = world(t);
  assert.throws(() => w.propose({ note: undefined }), /derive has no handoff note/);
  assert.throws(() => w.propose({ note: ' \n\t' }), /derive has no handoff note/);
});

test('the handoff limit counts the note and every input together, in bytes', (t) => {
  const w = world(t);
  const note = 'é'.repeat(10); // 20 bytes, 10 characters
  const at = { note, inputs: [{ path: 'a.md', text: 'a'.repeat(HANDOFF_LIMIT - 30) }, { path: 'b.md', text: 'b'.repeat(10) }] };
  assert.equal(w.propose(at).status, 'proposed', 'a handoff of exactly the limit is accepted');
  const over = { note, inputs: [...at.inputs, { path: 'c.md', text: 'c' }] };
  assert.throws(() => w.propose({ ...over, branch: 'feat/y' }), new RegExp(`handoff note and inputs are ${HANDOFF_LIMIT + 1} bytes; the limit is ${HANDOFF_LIMIT}`));
});

test('derive is refused when the target is not a git repository', (t) => {
  const w = world(t);
  const plain = join(w.home, 'plain');
  mkdirSync(plain);
  assert.throws(() => w.propose({ repo: plain }), new RegExp(`derive target ${plain} is not a git repository`));
});

test('derive is refused for a branch name git would not accept', (t) => {
  const w = world(t);
  assert.throws(() => w.propose({ branch: 'feat..x' }), /"feat\.\.x" is not a valid branch name/);
  assert.throws(() => w.propose({ branch: 'has space' }), /"has space" is not a valid branch name/);
  assert.throws(() => w.propose({ branch: '' }), /"" is not a valid branch name/);
});

test('derive needs the branch or its base to exist in the target, and the base defaults to main', (t) => {
  const w = world(t);
  assert.throws(() => w.propose({ base: 'release' }), new RegExp(`neither feat/x nor base release exists in ${w.target}`));
  // An existing branch needs no base.
  execFileSync('git', ['branch', 'feat/x'], { cwd: w.target });
  assert.equal(w.propose({ base: 'release' }).base, 'release');
  // A new branch with no base named starts from main.
  const dv = w.propose({ branch: 'feat/new' });
  assert.equal(dv.base, 'main');
  assert.equal(dv.status, 'proposed');
  assert.equal(dv.repo, w.target);
});

test('derive is refused for a branch that is already a task in that repository', (t) => {
  const w = world(t);
  run(w.db, "INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES ('demo.2', 'demo', ?, 'feat/x', ?)", w.target, '2026-01-01T00:00:00.000Z');
  assert.throws(() => w.propose({}), new RegExp(`feat/x in ${w.target} is already task demo\\.2`));
});

test("derive is refused for a branch whose worktree directories another task's branch has, when asked and when approved (I562)", (t) => {
  const w = world(t);
  const other = (id: string, branch: string) => run(w.db, "INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES (?, 'demo', ?, ?, ?)", id, w.target, branch, '2026-01-01T00:00:00.000Z');
  other('demo.2', 'feat/x');
  assert.throws(() => w.propose({ branch: 'feat-x' }),
    { message: 'branch feat-x would share its worktree directories with demo.2, whose branch is feat/x: both are named feat-x-<role>; name another branch' });
  // Asked for first, and approved once another task has the directories: nothing is added, and the scope stays as it was.
  const dv = w.propose({ branch: 'feat-y' });
  other('demo.3', 'feat/y');
  assert.throws(() => acceptDerivation(w.c, dv.id, 'repo'), /demo\.3, whose branch is feat\/y, was added meanwhile/);
  assert.equal(one<{ status: string }>(w.db, 'SELECT status FROM derivations WHERE id = ?', dv.id)!.status, 'proposed');
  assert.equal(one(w.db, "SELECT 1 FROM tasks WHERE branch = 'feat-y'"), undefined);
  assert.deepEqual(scopeOf(w.db, 'demo'), []);
});

test('accepting with --add-scope repo adds the repository itself, not its owner, to the scope', (t) => {
  const w = world(t);
  const dv = w.propose({});
  assert.match(dv.reason!, /github\.com\/elsewhere\/tool is outside the scope of demo/);
  const out: string[] = [];
  const done = acceptDerivation({ ...w.c, out: (l) => out.push(l) }, dv.id, 'repo');
  assert.equal(done.status, 'started');
  assert.deepEqual(scopeOf(w.db, 'demo'), ['github.com/elsewhere/tool']);
  assert.match(out[0]!, /^github\.com\/elsewhere\/tool added to the scope of demo$/);
  // The next handoff to that repository is in scope; another of the same owner is not.
  assert.match(scopeMatch(w.db, 'demo', '/elsewhere', 'github.com/elsewhere/tool')!, /matches github\.com\/elsewhere\/tool/);
  assert.equal(scopeMatch(w.db, 'demo', '/elsewhere', 'github.com/elsewhere/other'), null);
});

test('accepting with --add-scope is refused when the target has no origin remote, and nothing changes', (t) => {
  const w = world(t);
  const bare = gitRepo(join(w.home, 'local'));
  const dv = w.propose({ repo: bare });
  assert.equal(dv.remote, null);
  assert.match(dv.reason!, new RegExp(`${bare} is outside the scope of demo`));
  for (const widen of ['owner', 'repo'] as const) {
    assert.throws(() => acceptDerivation(w.c, dv.id, widen), new RegExp(`${bare} has no origin remote to add to the scope`));
  }
  assert.deepEqual(scopeOf(w.db, 'demo'), []);
  assert.equal(one<{ status: string }>(w.db, 'SELECT status FROM derivations WHERE id = ?', dv.id)!.status, 'proposed');
});
