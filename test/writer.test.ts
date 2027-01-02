// The workspace's writer against a database and real git repositories, no
// tmux: its queue (docs ideas oldest first, then the developer's requests,
// and what leaves it when the developer took an idea elsewhere), the drift
// check over the repositories it tracks, a docs task started from an idea,
// the lane it is held to, an input that fails and its retry, an input that
// stalls, and writer restart.
import { attention } from '../src/view.ts';
import { buildBoard } from '../src/board.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from '../src/spawn.ts';
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, type DB } from '../src/db.ts';
import { addIdea, dropIdea, editIdea, labelIdea } from '../src/ideas.ts';
import { setPref } from '../src/prefs.ts';
import { all, q, run } from '../src/store.ts';
import { ingestSpool, type Ctx } from '../src/engine.ts';
import { githubBudget } from '../src/github.ts';
import { readSpool, writeSpool } from '../src/spool.ts';
import {
  checkDrift, checkTaskAsk, noteWriterLaunch, noteWriterQuestion, writerLaunchText, workspaceRepos, collectIdeas, driveWriter, ensureWriter, dismissInput, ingestWriterClose, ingestWriterMemory, ingestWriterTask,
  inputOf, inputsOf, requestDocs, restartWriter, retryInput, trackedOf, trackMerged, trackRepo, untrackRepo, writerItems, writerReadDirs, writerMemoryText, writerStatusLines, writerView, type TaskAsk,
} from '../src/writer.ts';
import { nowIso, nowMs, useClockSource } from '../src/clock.ts';
import { citeNeedles, isDocPath, writerBriefing, type WriterCtx } from '../src/core/writer.ts';
import { branchFor } from '../src/tasks.ts';
import { removeHomeDir, tempDir, waitFor } from './helpers.ts';
import { owedOnRelaunch } from '../src/park.ts';

const AT = '2026-12-01T09:00:00.000Z';
const rows = (db: DB, sql: string, ...a: (string | number)[]) => all<Record<string, unknown>>(db, sql, ...a).map((r) => ({ ...r }));

interface World { db: DB; c: Ctx; dir: string; app: string; said: string[] }

function repo(dir: string, name: string, files: Record<string, string>): string {
  const path = join(dir, name);
  mkdirSync(path);
  const git = (...a: string[]) => execFileSync('git', a, { cwd: path, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.invalid');
  git('config', 'user.name', 'T');
  commit(path, files, 'init');
  return path;
}

/** Commits files to a repository's main and returns the new commit. */
function commit(path: string, files: Record<string, string>, message: string): string {
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(path, f, '..'), { recursive: true });
    writeFileSync(join(path, f), text);
  }
  const git = (...a: string[]) => execFileSync('git', a, { cwd: path, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('add', '.');
  git('commit', '-qm', message);
  return git('rev-parse', 'HEAD');
}

function world(t: { after: (fn: () => void) => void }): World {
  // A read of origin runs in a process of its own, which may still write its end into the home: it goes first.
  const dir: string = tempDir({ after: (clean) => t.after(() => {
    if (existsSync(join(dir, 'home', 'github'))) removeHomeDir(dir, join(dir, 'home'));
    clean();
  }) });
  const saved = process.env['CALLBOARD_HOME'];
  process.env['CALLBOARD_HOME'] = join(dir, 'home');
  const db = openDb(join(dir, 'callboard.db'));
  t.after(() => {
    db.close();
    if (saved === undefined) delete process.env['CALLBOARD_HOME'];
    else process.env['CALLBOARD_HOME'] = saved;
  });
  const prof = join(dir, 'profile');
  mkdirSync(prof);
  run(db, "INSERT INTO clients (name, codex_profile) VALUES ('acme', ?), ('zeta', ?)", prof, prof);
  const app = repo(dir, 'app', {
    'src/server.ts': 'export const port = 8080;\n',
    'src/config.ts': 'export const config = {};\n',
    'src/other.ts': 'export const other = 1;\n',
    'README.md': '# App\n\nThe server starts in src/server.ts.\n',
    'docs/guide.md': '# Guide\n\nSettings live in config.ts.\n',
  });
  run(db, "INSERT INTO initiatives (id, name, client, created_at) VALUES ('demo', 'Demo', 'acme', ?), ('zed', 'Zed', 'zeta', ?)", AT, AT);
  run(db, "INSERT INTO repos (initiative_id, path) VALUES ('demo', ?)", app);
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES ('demo.1', 'demo', ?, 'feat/x', 'main', 'First', ?)", app, AT);
  const said: string[] = [];
  // No tmux here: a launch the writer's start asks for stops at the adapter's first check, refused.
  const adapter = { commandProblem: () => 'no tmux in this test', inspect: () => null, status: () => null, absent: () => true, sessions: () => new Map(), kill: () => {}, attachCommand: (r: string) => `attach ${r}` } as unknown as Ctx['adapter'];
  return { db, c: { db, adapter, out: (s: string) => void said.push(s) }, dir, app, said };
}

const docsIdea = (db: DB, client: string, title: string, f: Parameters<typeof addIdea>[2] = { title }): number => {
  const n = addIdea(db, client, { ...f, title });
  labelIdea(db, n, ['docs']);
  return n;
};

const statusOf = (db: DB, n: number) => {
  const i = inputOf(db, n)!;
  return { status: i.status, reason: i.reason };
};

test('the queue takes docs ideas oldest first and the developer\'s requests after; an idea that needs the developer or has a task stays out', (t) => {
  const { db } = world(t);
  const first = docsIdea(db, 'acme', 'Explain the setup');
  docsIdea(db, 'acme', 'Explain retries', { title: '', blockerKind: 'decision', blocker: 'which retry policy to document' });
  addIdea(db, 'acme', { title: 'Speed up startup' }); // not labeled docs
  const queued = docsIdea(db, 'acme', 'Document the config');
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, idea, created_at) VALUES ('demo.2', 'demo', '/r', 'docs/c', 'main', 'Config', ?, ?)", queued, AT);
  docsIdea(db, 'zeta', 'Another workspace\'s guide');
  const later = docsIdea(db, 'acme', 'Explain the console');

  assert.deepEqual(collectIdeas(db, 'acme'), [1, 2], 'one input for each docs idea the writer may take, in the order they were added');
  assert.deepEqual(inputsOf(db, 'acme').map((i) => [i.kind, i.idea_id, i.status]), [['idea', first, 'waiting'], ['idea', later, 'waiting']]);
  assert.deepEqual(collectIdeas(db, 'acme'), [], 'an idea enters the queue once');

  assert.match(requestDocs(db, 'acme', 'Say how to restart the watcher.'),
    /^W3 queued for the writer of acme, after 2 inputs ahead of it\. callboard writer status shows what it decides\. The writer is off for acme, so it waits until you turn it on: callboard pref set --workspace acme writer on$/);
  assert.throws(() => requestDocs(db, 'acme', '  '), /say what you want documented/);
  assert.throws(() => requestDocs(db, 'acme', 'x'.repeat(4001)), /keep it to 4000, or make it an idea labeled docs/);
  assert.throws(() => requestDocs(db, 'nobody', 'docs'), /no workspace nobody/);
  assert.deepEqual(inputsOf(db, 'zeta'), [], "another workspace's queue is its own");

  // The developer drops the first idea: its input closes, saying so; the other stays.
  dropIdea(db, first, 'not needed');
  driveWriter({ db, adapter: {} as Ctx['adapter'], out: () => {} }, 'acme');
  assert.deepEqual(statusOf(db, 1), { status: 'closed', reason: `you dropped I${first}` });
  assert.deepEqual(statusOf(db, 2), { status: 'waiting', reason: null });

  const status = writerStatusLines({ db, adapter: {} as Ctx['adapter'], out: () => {} }, 'acme').join('\n');
  assert.match(status, /^Writer for workspace acme: codex-writer on codex, one session at most; off \(to turn it on: callboard pref set --workspace acme writer on\)/);
  assert.match(status, /queue \(2 inputs waiting, oldest first;/);
  assert.match(status, /decided \(the last 1 of 1\):\n {4}W1 /);
});

test("the writer's pane lists every docs task it started, however many inputs it decided since", (t) => {
  const { db, c } = world(t);
  run(db, "UPDATE tasks SET closed_at = ? WHERE id = 'demo.1'", AT);
  run(db, "INSERT INTO writer_inputs (client, kind, text, status, task_id, created_at) VALUES ('acme', 'request', 'the setup guide', 'tasked', 'demo.1', ?)", AT);
  for (let n = 0; n < 10; n++) run(db, "INSERT INTO writer_inputs (client, kind, text, status, reason, created_at) VALUES ('acme', 'request', ?, 'closed', 'nothing to change', ?)", `request ${n}`, AT);
  const w = writerView(c, 'acme')!;
  assert.equal(w.decided.length, 10);
  assert.ok(!w.decided.some((i) => i.task), 'the ten decided since leave it out of the decided list');
  assert.deepEqual(w.started.map((i) => [i.id, i.task]), [['W1', 'demo.1']]);
});

test('what counts as a doc, and the names a doc cites a file by', () => {
  assert.deepEqual(['README.md', 'docs/a/b.mdx', 'notes.txt', 'docs/index.html', 'src/a.ts', 'web/index.html'].map(isDocPath), [true, true, true, true, false, false]);
  assert.deepEqual(citeNeedles('src/server.ts'), ['src/server.ts', 'server.ts']);
  assert.deepEqual(citeNeedles('src/a.ts'), ['src/a.ts'], 'a short file name is too common to count as a citation');
  assert.deepEqual(citeNeedles('Makefile'), ['Makefile']);
});

test('drift: a change to a file the docs cite becomes one input per repository, which grows; docs-only and uncited changes pass', (t) => {
  const { db, dir, app } = world(t);
  const site = repo(dir, 'site', { 'docs/index.md': '# Site\n\nSee config.ts in the app.\n' });
  assert.match(trackRepo(db, 'acme', app), /is tracked for drift from main at [0-9a-f]{10}: a change merged there that docs cite goes to the writer$/);
  trackRepo(db, 'acme', site);
  assert.match(trackRepo(db, 'acme', join(app, 'src')), /is tracked already \(you added it\)$/, 'a path inside the repository names the repository');
  const check = () => checkDrift(db, 'acme', trackedOf(db, 'acme').find((r) => r.repo === app)!, true);

  commit(app, { 'src/other.ts': 'export const other = 2;\n' }, 'Change other');
  assert.match(check(), /: 1 file changed, and no doc names them$/);
  commit(app, { 'README.md': '# App\n\nThe server starts in src/server.ts, on port 8080.\n' }, 'Say the port');
  assert.match(check(), /: only docs changed$/);
  assert.deepEqual(inputsOf(db, 'acme'), []);

  const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: app, encoding: 'utf8' }).trim();
  const tip = commit(app, { 'src/server.ts': 'export const port = 9090;\n' }, 'Move the port');
  assert.match(check(), /: drift, 1 doc cite what changed \(W1\)$/);
  const w1 = inputOf(db, 1)!;
  assert.equal(w1.kind, 'drift');
  assert.equal(w1.from_rev, base);
  assert.equal(w1.to_rev, tip);
  assert.match(w1.text, /its default branch \(main\) moved from [0-9a-f]{10} to [0-9a-f]{10}\./);
  assert.match(w1.text, /Commits \(1\):\n- [0-9a-f]+ Move the port\n/);
  assert.match(w1.text, /Docs that cite them \(1\):\n- README\.md: src\/server\.ts$/);

  // A second change while W1 waits grows it, citations from the other tracked repository included.
  commit(app, { 'src/config.ts': 'export const config = { port: 9090 };\n' }, 'Config holds the port');
  assert.match(check(), /: drift, added to W1$/);
  const grown = inputOf(db, 1)!;
  assert.equal(grown.from_rev, base, 'it still covers the change from where W1 started');
  assert.match(grown.text, /Commits \(2\):/);
  assert.match(grown.text, new RegExp(`- docs/guide\\.md: src/config\\.ts\\n- ${site.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/docs/index\\.md: src/config\\.ts`));
  assert.equal(inputsOf(db, 'acme').length, 1);

  // Within five minutes of the last check, the watcher's pass reads the last result and checks nothing.
  commit(app, { 'src/server.ts': 'export const port = 7070;\n' }, 'Move it again');
  const r = trackedOf(db, 'acme').find((x) => x.repo === app)!;
  assert.match(checkDrift(db, 'acme', r), /added to W1$/);
  assert.equal(inputOf(db, 1)!.to_rev, grown.to_rev);

  // Untracked by the developer: the drift waiting for it closes, and the repository is not the workspace's for the writer any more.
  assert.match(untrackRepo(db, 'acme', site), /no longer tracked for drift; a later merge there does not track it again/);
  assert.match(untrackRepo(db, 'acme', app), /\. Its drift waiting for the writer is closed$/);
  assert.deepEqual(statusOf(db, 1), { status: 'closed', reason: 'you stopped tracking its repository' });
  assert.deepEqual(trackedOf(db, 'acme'), []);
  assert.ok(!workspaceRepos(db, 'acme').has(site));
  assert.ok(workspaceRepos(db, 'acme').has(app), "the initiative's repository stays the workspace's");
  assert.throws(() => untrackRepo(db, 'acme', site), /does not track/);
});

test('a merge tracks its repository from the commit before it; a repository the developer untracked stays untracked', (t) => {
  const { db, app } = world(t);
  const before = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: app, encoding: 'utf8' }).trim();
  const merged = commit(app, { 'src/other.ts': 'export const other = 3;\n' }, 'Merge demo.1');
  run(db, "INSERT INTO prs (task_id, url, repo, number, recorded_at, state, merged_at, merge_commit) VALUES ('demo.1', 'https://example.invalid/pr/1', 'acme/app', 1, ?, 'MERGED', ?, ?)", AT, AT, merged);
  assert.deepEqual(trackMerged(db, 'acme'), [app]);
  const r = trackedOf(db, 'acme')[0]!;
  assert.equal(r.why, 'merged');
  assert.equal(r.task_id, 'demo.1');
  assert.equal(r.checked_rev, before, "the merge's own change is checked for drift");
  assert.deepEqual(trackMerged(db, 'acme'), [], 'tracked once');
  assert.deepEqual(trackMerged(db, 'zeta'), [], "another workspace's merges are its own");
  untrackRepo(db, 'acme', app);
  assert.deepEqual(trackMerged(db, 'acme'), []);
  assert.deepEqual(trackedOf(db, 'acme'), []);
  assert.match(writerStatusLines({ db, adapter: {} as Ctx['adapter'], out: () => {} }, 'acme').join('\n'), /untracked by you .* \(callboard writer track .* to track it again\)/);
});

/** The writer of acme, set up, with input n given to its session L1. */
function serving(w: World, n: number): void {
  const p = ensureWriter(w.db, 'acme');
  assert.equal(p.id, 'writer-acme.writer');
  assert.equal(q.initiative(w.db, 'writer-acme')!.lifecycle, 'writer');
  run(w.db, "INSERT OR IGNORE INTO launches (id, participant_id, status, adapter_ref, requested_at, started_at) VALUES (1, ?, 'confirmed', 'r1', ?, ?)", p.id, AT, AT);
  run(w.db, "UPDATE writer_inputs SET status = 'working', started_at = ?, launch_id = 1 WHERE id = ?", AT, n);
  run(w.db, 'INSERT OR IGNORE INTO writer_sessions (launch_id, input_id) VALUES (1, ?)', n);
}

const ask = (w: World, o: Partial<TaskAsk>): TaskAsk => ({
  input: 'W1', brief: '# Explain the setup\n\nSay how to install it.', repo: w.app, tracks: [], readers: ['a new user who wants to install it'],
  initiative: null, title: null, name: null, branch: null, ...o,
});

test('the writer starts a docs task from an idea: the idea is accepted, the task is the docs template\'s, with its readers and brief', (t) => {
  const w = world(t);
  const { db } = w;
  const n = addIdea(db, 'acme', { title: 'Explain the setup', initiative: 'demo' }, 'claude-author');
  labelIdea(db, n, ['docs']);
  collectIdeas(db, 'acme');
  serving(w, 1);
  ingestWriterTask(w.c, { participant: 'writer-acme.writer', ...ask(w, {}), at: '2026-12-01T09:05:00.000Z' });

  const idea = db.prepare('SELECT status FROM ideas WHERE id = ?').get(n) as { status: string };
  assert.equal(idea.status, 'open', 'the writer accepted the proposed idea');
  const task = q.task(db, 'demo.2')!;
  assert.deepEqual([task.template, task.idea, task.title, task.brief, task.repo, task.base], ['docs', n, 'Explain the setup', '# Explain the setup\n\nSay how to install it.', w.app, 'main']);
  assert.deepEqual((db.prepare('SELECT text FROM readers WHERE task_id = ?').all('demo.2') as { text: string }[]).map((r) => r.text), ['a new user who wants to install it']);
  const i = inputOf(db, 1)!;
  assert.deepEqual([i.status, i.task_id, i.decided_at], ['tasked', 'demo.2', '2026-12-01T09:05:00.000Z']);
  // Planned from the docs template and started as a delegate would: here, the launch reaches the adapter.
  assert.deepEqual((db.prepare("SELECT role, harness FROM participants WHERE task_id = 'demo.2' ORDER BY role").all() as { role: string; harness: string }[]).map((r) => `${r.role} ${r.harness}`), ['author codex', 'reviewer claude']);
  assert.match(w.said.join('\n'), /^the writer of acme started docs task demo\.2 "Explain the setup" from I1 for W1: .*blocked: no tmux in this test/m);
});

/** An origin for the app that has these branches and answers ls-remote only once open() is called; a pass waits for no answer at all. */
function slowOrigin(t: { after: (fn: () => void) => void }, w: World, branches: string[]): { open: () => void } {
  const git = (...a: string[]) => execFileSync('git', a, { cwd: w.app, stdio: 'pipe' });
  const [origin, script, gate] = ['origin.git', 'upload-pack', 'gate'].map((n) => join(w.dir, n)) as [string, string, string];
  execFileSync('git', ['init', '-q', '--bare', origin], { stdio: 'pipe' });
  git('remote', 'add', 'origin', origin);
  for (const b of branches) git('push', '-q', origin, `main:refs/heads/${b}`);
  writeFileSync(script, `#!/bin/sh\nwhile [ -e '${script}' ] && [ ! -e '${gate}' ]; do sleep 0.02; done\nexec git-upload-pack "$@"\n`);
  chmodSync(script, 0o755);
  git('config', 'remote.origin.uploadpack', script);
  const saved = process.env['CALLBOARD_GITHUB_WAIT_MS'];
  process.env['CALLBOARD_GITHUB_WAIT_MS'] = '0';
  t.after(() => {
    if (saved === undefined) delete process.env['CALLBOARD_GITHUB_WAIT_MS'];
    else process.env['CALLBOARD_GITHUB_WAIT_MS'] = saved;
  });
  return { open: () => writeFileSync(gate, '') };
}

/** The writer's idea in progress, and what a pass does with the spool. */
function askedWriter(w: World): { from: Record<string, unknown>; take: () => void; refused: () => string[]; left: () => unknown[] } {
  docsIdea(w.db, 'acme', 'Explain the setup', { title: '', initiative: 'demo' });
  collectIdeas(w.db, 'acme');
  serving(w, 1);
  return {
    from: { participant: 'writer-acme.writer', launch: 1 },
    take: () => githubBudget(w.db, () => ingestSpool(w.c)),
    refused: () => rows(w.db, 'SELECT reason FROM rejected_signals').map((r) => String(r['reason'])),
    left: () => readSpool().map((x) => x.data['kind']),
  };
}

test("a docs task waits for an origin that is slow to say which branches it has: its signal stays, the session's later ones wait behind it, and it makes one task", async (t) => {
  const w = world(t);
  const { from, take, refused, left } = askedWriter(w);
  // The first name is taken on origin, so it is asked twice: the first answer is kept while the second is awaited.
  const origin = slowOrigin(t, w, ['explain-the-setup']);
  writeSpool('writer-task', { ...from, ...ask(w, {}) });
  writeSpool('writer-memory', { ...from, action: 'remember', note_kind: 'voice', topic: 'setup', text: 'Say install, not set up.', because: 'the idea' });
  writeSpool('hook', { harness: 'codex', event: 'agent-turn-complete', launch: 1, session_id: 's1', at: nowIso() });
  writeSpool('notify-failed', { key: 'k', why: 'no such command' });
  take();
  take();
  assert.deepEqual(refused(), []);
  assert.equal(q.task(w.db, 'demo.2'), undefined);
  assert.deepEqual(left(), ['writer-task', 'writer-memory'], "a report of the session's own state, and what no session sent, are taken in");
  // The writer ended its turn, and did decide.
  run(w.db, "UPDATE participants SET status = 'running' WHERE id = 'writer-acme.writer'");
  driveWriter(w.c, 'acme');
  assert.deepEqual(statusOf(w.db, 1), { status: 'working', reason: null });
  origin.open();
  await waitFor('the task', () => (take(), left().length === 0));
  assert.deepEqual(refused(), []);
  assert.deepEqual(rows(w.db, "SELECT id, branch FROM tasks WHERE initiative_id = 'demo' AND id != 'demo.1'"), [{ id: 'demo.2', branch: 'explain-the-setup-2' }]);
  assert.equal(rows(w.db, 'SELECT 1 FROM writer_notes').length, 1);
  assert.equal(statusOf(w.db, 1).status, 'tasked');
  assert.equal(rows(w.db, "SELECT 1 FROM settings WHERE key LIKE 'signal-waits:%'").length, 0);
});

for (const named of [true, false]) {
  test(`a read of origin that ran out of time says nothing of the branch: the docs task waits, asks again, and gets none origin has (${named ? 'the branch named' : 'the branch picked'})`, async (t) => {
    const w = world(t);
    const { from, take, refused, left } = askedWriter(w);
    const origin = slowOrigin(t, w, ['explain-the-setup']);
    // Taken on origin alone: nothing here says so.
    execFileSync('git', ['update-ref', '-d', 'refs/remotes/origin/explain-the-setup'], { cwd: w.app });
    const clock = { ahead: 0, nowMs: () => Date.now() + clock.ahead, sleep: () => {} };
    useClockSource(clock);
    t.after(() => useClockSource(null));
    writeSpool('writer-task', { ...from, ...ask(w, named ? { branch: 'explain-the-setup' } : {}) });
    take();
    assert.equal(rows(w.db, 'SELECT 1 FROM github_calls').length, 1, 'origin is asked');
    clock.ahead = 61_000;
    await waitFor('the read ended', () => (take(), rows(w.db, "SELECT 1 FROM github_calls WHERE started_at > ?", new Date(Date.now() + 50_000).toISOString()).length === 1 || left().length === 0));
    assert.deepEqual([refused(), left()], [[], ['writer-task']]);
    origin.open();
    await waitFor('the answer', () => (take(), left().length === 0));
    const tasks = rows(w.db, "SELECT branch FROM tasks WHERE initiative_id = 'demo' AND id != 'demo.1'").map((r) => r['branch']);
    if (named) {
      assert.deepEqual(tasks, []);
      assert.match(refused()[0]!, /--branch explain-the-setup exists already/);
    } else assert.deepEqual([tasks, refused()], [['explain-the-setup-2'], []]);
  });
}

test('a signal whose sender or kind is no text is refused, and the ones after it are taken in', (t) => {
  const w = world(t);
  const { from, take, refused, left } = askedWriter(w);
  const bad = { toString: 1 };
  for (const [kind, d] of [['done', { participant: bad }], ['ask', { launch: bad }], ['pr', { as: bad, task: bad }], ['done', { kind: bad }]] as const) writeSpool(kind, d);
  writeSpool('writer-close', { ...from, input: 'W1', because: 'the guide says it' });
  take();
  assert.deepEqual(left(), []);
  assert.equal(refused().length, 4);
  assert.equal(statusOf(w.db, 1).status, 'closed');
});

test("a running writer's signal whose launch is no text or number is refused to the developer, not told to the writer, and the ones after it are taken in (I387)", (t) => {
  for (const launch of [{ toString: 1 }, { toString: 1, valueOf: 1 }, [1], true]) {
    const w = world(t);
    const { from, take, refused, left } = askedWriter(w);
    run(w.db, "UPDATE participants SET status = 'running', adapter_ref = 'r1' WHERE id = 'writer-acme.writer'");
    writeSpool('writer-close', { ...from, launch, input: 'W9', because: 'the guide says it' });
    writeSpool('writer-close', { ...from, input: 'W1', because: 'the guide says it' });
    take();
    assert.deepEqual(left(), []);
    assert.equal(refused().length, 1);
    assert.equal(rows(w.db, "SELECT 1 FROM handoffs WHERE kind = 'signal-rejected'").length, 0);
    assert.equal(attention(w.c).filter((i) => i.kind === 'signal-rejected').length, 1);
    assert.equal(statusOf(w.db, 1).status, 'closed');
  }
});

test('a signal origin leaves unanswered past the limit is refused, with the command to send it again, and what waited behind it goes on', (t) => {
  const w = world(t);
  const { from, take, refused, left } = askedWriter(w);
  slowOrigin(t, w, []);
  const clock = { at: nowMs(), nowMs: () => clock.at, sleep: () => {} };
  useClockSource(clock);
  t.after(() => useClockSource(null));
  // As many reads under way as may be: the signal's own never gets its turn.
  const busy = () => {
    run(w.db, 'DELETE FROM github_calls');
    for (let i = 0; i < 8; i++) run(w.db, "INSERT INTO github_calls (key, what, started_at) VALUES (?, 'a read', ?)", `other|${i}`, nowIso());
  };
  writeSpool('writer-task', { ...from, ...ask(w, {}) });
  writeSpool('writer-close', { ...from, input: 'W1', because: 'the guide says it' });
  busy();
  take();
  clock.at += 9 * 60_000;
  busy();
  take();
  assert.deepEqual([refused(), left()], [[], ['writer-task', 'writer-close']]);
  clock.at += 2 * 60_000;
  busy();
  take();
  assert.equal(refused().length, 1);
  assert.match(refused()[0]!, /has not answered .* 10 minutes.*nothing was done.*send it again: callboard writer task/s);
  assert.deepEqual(left(), []);
  assert.equal(statusOf(w.db, 1).status, 'closed');
  assert.equal(rows(w.db, "SELECT 1 FROM settings WHERE key LIKE 'signal-waits:%'").length, 0);
});

test('a docs task refused because origin stayed silent is told to the writer that asked, whose input stays in progress; the developer is asked nothing, unless that session has ended (I387)', (t) => {
  for (const ended of [false, true]) {
    const w = world(t);
    const { from, take, refused } = askedWriter(w);
    slowOrigin(t, w, []);
    const clock = { at: nowMs(), nowMs: () => clock.at, sleep: () => {} };
    useClockSource(clock);
    t.after(() => useClockSource(null));
    run(w.db, "UPDATE participants SET status = 'running', adapter_ref = 'r1' WHERE id = 'writer-acme.writer'");
    run(w.db, "UPDATE launches SET harness_session = 's1' WHERE id = 1");
    run(w.db, 'UPDATE writer_inputs SET started_at = ? WHERE id = 1', nowIso());
    const busy = () => {
      run(w.db, 'DELETE FROM github_calls');
      for (let i = 0; i < 8; i++) run(w.db, "INSERT INTO github_calls (key, what, started_at) VALUES (?, 'a read', ?)", `other|${i}`, nowIso());
    };
    const told = () => rows(w.db, "SELECT prompt FROM handoffs WHERE kind = 'signal-rejected'").map((r) => String(r['prompt']));
    const listed = () => attention(w.c).filter((i) => i.kind === 'signal-rejected' || i.kind === 'writer-waiting').map((i) => i.kind);
    writeSpool('writer-task', { ...from, ...ask(w, {}) });
    writeSpool('hook', { harness: 'codex', event: 'agent-turn-complete', launch: 1, session_id: 's1', at: new Date(nowMs() + 1000).toISOString() });
    busy();
    take();
    driveWriter(w.c, 'acme');
    assert.deepEqual([told(), listed(), statusOf(w.db, 1)], [[], [], { status: 'working', reason: null }], 'it waits');
    if (ended) run(w.db, "UPDATE participants SET status = 'offline', state = 'exited' WHERE id = 'writer-acme.writer'");
    clock.at += 11 * 60_000;
    busy();
    take();
    assert.equal(refused().length, 1);
    if (ended) {
      assert.deepEqual([told(), listed()], [[], ['signal-rejected']]);
      continue;
    }
    assert.equal(told().length, 1);
    assert.match(told()[0]!, /Callboard refused the docs task you sent[^]*has not answered for 10 minutes[^]*callboard writer task, with the same arguments/);
    driveWriter(w.c, 'acme');
    assert.deepEqual([listed(), statusOf(w.db, 1)], [[], { status: 'working', reason: null }]);
  }
});

test('a request the writer turns into a docs task becomes an idea labeled docs, filed by the writer', (t) => {
  const w = world(t);
  const { db } = w;
  requestDocs(db, 'acme', 'Say how to restart the watcher.');
  serving(w, 1);
  ingestWriterTask(w.c, { participant: 'writer-acme.writer', ...ask(w, { brief: 'Explain restarting the watcher.', title: 'Restarting the watcher' }) });
  const idea = { ...(db.prepare('SELECT id, status, title, initiative, proposed_by, source FROM ideas').get() as Record<string, unknown>) };
  assert.deepEqual(idea, { id: 1, status: 'open', title: 'Restarting the watcher', initiative: 'demo', proposed_by: 'codex-writer', source: 'filed by codex-writer (writer, from W1: your request)' });
  assert.deepEqual((db.prepare('SELECT label FROM idea_labels WHERE idea_id = 1').all() as { label: string }[]).map((r) => r.label), ['docs']);
  assert.equal(inputOf(db, 1)!.idea_id, 1);
  assert.equal(q.task(db, 'demo.2')!.idea, 1);
});

test('the writer is held to its own input, its own workspace\'s repositories, and a docs task with readers', (t) => {
  const w = world(t);
  const { db, dir } = w;
  const other = repo(dir, 'other', { 'README.md': '# Other\n' });
  run(db, "INSERT INTO repos (initiative_id, path) VALUES ('zed', ?)", other);
  requestDocs(db, 'acme', 'first');
  requestDocs(db, 'acme', 'second');
  requestDocs(db, 'zeta', 'theirs');
  serving(w, 1);
  const p = q.participant(db, 'writer-acme.writer');
  assert.throws(() => checkTaskAsk(db, p, ask(w, { repo: other })),
    new RegExp(`--repo ${other} is not one of workspace acme's repositories\\. Ask the developer to add it: callboard ask --task writer-acme "may I track ${other}\\?" \\(they run callboard writer track ${other}\\)`));
  assert.throws(() => checkTaskAsk(db, p, ask(w, { tracks: [`${other}:README.md`] })), /--track .* is not one of workspace acme's repositories/);
  assert.throws(() => checkTaskAsk(db, p, ask(w, { readers: [' '] })), /name each reader and what they want to do with --reader/);
  assert.throws(() => checkTaskAsk(db, p, ask(w, { input: 'W2' })), /W2 is waiting; it takes no decision now/);
  assert.throws(() => checkTaskAsk(db, p, ask(w, { input: 'W3' })), /the writer of acme has no input W3/, "another workspace's input is not its to decide");
  assert.throws(() => checkTaskAsk(db, p, ask(w, { initiative: 'zed' })), /--initiative zed is not an active initiative of workspace acme; one of demo/);
  assert.throws(() => checkTaskAsk(db, p, ask(w, { brief: 'No heading here.' })), /give the task a title with --title/);
  run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status) VALUES ('demo.1.author', 'demo.1', 'author', 'fake', '/w', 'fake-author', 'running')");
  assert.throws(() => checkTaskAsk(db, q.participant(db, 'demo.1.author'), ask(w, {})), /writer task comes only from a workspace's writer; demo\.1\.author is not one/);
  assert.equal(checkTaskAsk(db, p, ask(w, {})).title, 'Explain the setup', 'the brief\'s heading is the title');
  assert.equal(inputOf(db, 1)!.status, 'working', 'a refused ask changes nothing');
  assert.equal(q.task(db, 'demo.2'), undefined);

  // A session of the writer other than the one given the input cannot decide it.
  run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at) VALUES (2, 'writer-acme.writer', 'confirmed', 'r2', ?)", AT);
  assert.throws(() => checkTaskAsk(db, p, ask(w, {})), /W1 belongs to an earlier session of the writer/);
});

test('the writer closes an input with a reason the developer reads, and keeps its memory with what prompted each change', (t) => {
  const w = world(t);
  const { db, c } = w;
  requestDocs(db, 'acme', 'Explain a removed flag.');
  serving(w, 1);
  assert.throws(() => ingestWriterClose(c, { participant: 'writer-acme.writer', input: 'W1', because: ' ' }), /--because says why nothing needs to change/);
  ingestWriterClose(c, { participant: 'writer-acme.writer', input: 'W1', because: 'The flag was never documented.' });
  assert.deepEqual(statusOf(db, 1), { status: 'closed', reason: 'The flag was never documented.' });
  assert.throws(() => ingestWriterClose(c, { participant: 'writer-acme.writer', input: 'W1', because: 'again' }), /W1 is closed: The flag was never documented\.; it takes no decision now/);

  const mem = (d: Record<string, unknown>) => ingestWriterMemory(c, { participant: 'writer-acme.writer', at: '2026-12-01T09:10:00.000Z', ...d });
  mem({ action: 'remember', note_kind: 'voice', topic: 'person', text: 'Second person, present tense.', because: 'the guide reads that way' });
  mem({ action: 'remember', note_kind: 'readers', topic: 'operators', text: 'Operators read the runbook first.', because: 'the developer said so in Q1' });
  mem({ action: 'remember', note_kind: 'voice', topic: 'person', text: 'Second person, present tense, active voice.', replaces: 'N1', because: 'the editor asked for active voice' });
  mem({ action: 'forget', replaces: 'N2', because: 'the runbook is gone' });
  assert.throws(() => mem({ action: 'remember', note_kind: 'mood', topic: 'x', text: 'y', because: 'z' }), /--kind is one of structure, voice, readers, decision/);
  assert.throws(() => mem({ action: 'remember', note_kind: 'voice', topic: 'x', text: 'y', because: ' ' }), /--because says what prompted the change/);
  run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status) VALUES ('demo.1.author', 'demo.1', 'author', 'fake', '/w', 'fake-author', 'running')");
  assert.throws(() => ingestWriterMemory(c, { participant: 'demo.1.author', action: 'remember', note_kind: 'voice', topic: 'x', text: 'y', because: 'z' }), /come only from a workspace's writer/);

  const text = writerMemoryText(db, 'acme', true);
  assert.match(text, /N1 .*\[person\] Second person, present tense, active voice\./);
  assert.doesNotMatch(text.split('Changes')[0]!, /Operators read the runbook/, 'a removed note is not read');
  assert.match(text, /N1 add \(W1\): voice \[person\] Second person, present tense\.\n {4}because: the guide reads that way/);
  assert.match(text, /N1 change \(W1\): voice \[person\] Second person, present tense, active voice\.\n {4}was: voice \[person\] Second person, present tense\.\n {4}because: the editor asked for active voice/);
  assert.match(text, /N2 remove \(W1\): readers \[operators\] Operators read the runbook first\.\n {4}because: the runbook is gone/);
});

test('the writer is off by default, on per workspace', (t) => {
  const { db } = world(t);
  const c = { db, adapter: {} as Ctx['adapter'], out: () => {} };
  docsIdea(db, 'acme', 'Explain the setup');
  driveWriter(c, 'acme');
  assert.deepEqual(inputsOf(db, 'acme'), [], 'off: the writer takes in nothing');
  setPref(db, { layer: 'client', scope: 'zeta' }, 'writer', 'on');
  driveWriter(c, 'acme');
  assert.deepEqual(inputsOf(db, 'acme'), [], "another workspace's switch is not acme's");
  assert.throws(() => setPref(db, { layer: 'repo', scope: '/r' }, 'writer', 'on'), /writer is set only on a global or workspace layer/);
});

test('a docs task gets a branch of its own: the default branch, or one another task or git has, is refused', (t) => {
  const w = world(t);
  const { db, app } = w;
  requestDocs(db, 'acme', 'Document the config.');
  serving(w, 1);
  const p = q.participant(db, 'writer-acme.writer');
  assert.throws(() => checkTaskAsk(db, p, ask(w, { branch: 'main' })), /--branch main exists already \(here\); a docs task needs a new branch: leave out --branch/);
  assert.throws(() => checkTaskAsk(db, p, ask(w, { branch: 'feat/x' })), /--branch feat\/x exists already \(as demo\.1's branch\)/);
  assert.throws(() => checkTaskAsk(db, p, ask(w, { branch: 'bad..name' })), /--branch bad\.\.name is not a branch name/);
  ingestWriterTask(w.c, { participant: 'writer-acme.writer', ...ask(w, { branch: 'docs/config' }) });
  assert.equal(q.task(db, 'demo.2')!.branch, 'docs/config');
  assert.equal(execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: app, encoding: 'utf8' }).trim(), 'main');
});

test("an idea the developer took elsewhere while the writer read it starts no task; one that stopped qualifying comes back when it qualifies", (t) => {
  const w = world(t);
  const { db } = w;
  const n = docsIdea(db, 'acme', 'Explain the setup');
  collectIdeas(db, 'acme');
  serving(w, 1);
  const p = q.participant(db, 'writer-acme.writer');
  dropIdea(db, n, 'not needed');
  assert.throws(() => checkTaskAsk(db, p, ask(w, {})), /writer task: you dropped I1, so W1 starts no docs task; Callboard closes it/);
  ingestWriterTask(w.c, { participant: 'writer-acme.writer', ...ask(w, {}) });
  assert.deepEqual(statusOf(db, 1), { status: 'closed', reason: 'you dropped I1' });
  assert.equal(q.task(db, 'demo.2'), undefined, 'no task');
  assert.match(w.said.join('\n'), /asked for a docs task for W1, and Callboard closed it instead: you dropped I1/);

  // The label comes off while the writer is on it: the input closes on the next pass, and the idea comes back once labeled again.
  const m = docsIdea(db, 'acme', 'Explain the console');
  collectIdeas(db, 'acme');
  run(db, "UPDATE writer_inputs SET status = 'working', started_at = ? WHERE id = 2", AT);
  labelIdea(db, m, ['docs'], true);
  driveWriter(w.c, 'acme');
  assert.deepEqual(statusOf(db, 2), { status: 'closed', reason: `you took the docs label off I${m}; it comes back if you label it again` });
  assert.deepEqual(collectIdeas(db, 'acme'), []);
  labelIdea(db, m, ['docs']);
  assert.deepEqual(collectIdeas(db, 'acme'), [3]);
  // It needs the developer first: closed again, and back once it no longer does.
  editIdea(db, m, { blockerKind: 'decision', blocker: 'which console' });
  driveWriter(w.c, 'acme');
  assert.match(inputOf(db, 3)!.reason!, /^I\d+ needs you: which console; it comes back when it no longer does$/);
  assert.deepEqual(collectIdeas(db, 'acme'), []);
  editIdea(db, m, { blockerKind: 'none', blocker: null });
  assert.deepEqual(collectIdeas(db, 'acme'), [4]);
});

test("a decision from a session that has ended decides nothing, though a restart gave its input to the same writer", (t) => {
  const w = world(t);
  const { db, c } = w;
  requestDocs(db, 'acme', 'Explain a removed flag.');
  serving(w, 1);
  // The developer restarts the writer: L1 ends, and W1 goes to a fresh session, L2.
  run(db, "UPDATE launches SET status = 'ended' WHERE id = 1");
  run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at) VALUES (2, 'writer-acme.writer', 'confirmed', 'r2', ?)", AT);
  run(db, 'UPDATE writer_inputs SET launch_id = 2 WHERE id = 1');
  run(db, 'INSERT INTO writer_sessions (launch_id, input_id) VALUES (2, 1)');
  assert.throws(() => ingestWriterClose(c, { participant: 'writer-acme.writer', launch: '1', input: 'W1', because: 'old' }), /came from the writer's session L1, which has ended; W1 is another session's now/);
  assert.equal(inputOf(db, 1)!.status, 'working');
  assert.throws(() => ingestWriterTask(c, { participant: 'writer-acme.writer', launch: '1', ...ask(w, {}) }), /came from the writer's session L1, which has ended/);
  assert.equal(q.task(db, 'demo.2'), undefined, 'the old session starts no task');
  // A note from the old session still counts, for the input it was on.
  ingestWriterMemory(c, { participant: 'writer-acme.writer', launch: '1', action: 'remember', note_kind: 'voice', topic: 'x', text: 'Short sentences.', because: 'the guide' });
  assert.match(writerMemoryText(db, 'acme', true), /N1 add \(W1\)/);
  ingestWriterClose(c, { participant: 'writer-acme.writer', launch: '2', input: 'W1', because: 'The flag was never documented.' });
  assert.equal(inputOf(db, 1)!.status, 'closed');
});

test('drift: a changed file and a doc whose names git quotes are read by their names', (t) => {
  const { db, app } = world(t);
  commit(app, { 'src/é.ts': 'export const e = 1;\n', 'docs/réglages.md': '# Réglages\n\nSee src/é.ts and src/server.ts.\n' }, 'Add two');
  trackRepo(db, 'acme', app);
  commit(app, { 'src/é.ts': 'export const e = 2;\n' }, 'Change é');
  assert.match(checkDrift(db, 'acme', trackedOf(db, 'acme')[0]!, true), /: drift, 1 doc cite what changed \(W1\)$/);
  assert.match(inputOf(db, 1)!.text, /Docs that cite them \(1\):\n- docs\/réglages\.md: src\/é\.ts$/);
  commit(app, { 'docs/réglages.md': '# Réglages\n\nSee src/é.ts.\n' }, 'Change the doc alone');
  assert.match(checkDrift(db, 'acme', trackedOf(db, 'acme')[0]!, true), /: only docs changed$/);
  // A name may hold a line break too.
  commit(app, { 'docs/a\nb.md': 'See src/other.ts, and src/other.ts again.\n' }, 'Add a doc');
  checkDrift(db, 'acme', trackedOf(db, 'acme')[0]!, true);
  commit(app, { 'src/other.ts': 'export const other = 2;\n' }, 'Change other');
  checkDrift(db, 'acme', trackedOf(db, 'acme')[0]!, true);
  assert.match(inputOf(db, 1)!.text, /- docs\/a\nb\.md: src\/other\.ts$/m);
});

test('drift: the docs that cite a change are found whatever git is set to show of a match', (t) => {
  const { db, app } = world(t);
  trackRepo(db, 'acme', app);
  for (const [n, key, value] of [[1, 'grep.lineNumber', 'true'], [2, 'grep.column', 'true'], [3, 'color.ui', 'always']] as const) {
    execFileSync('git', ['config', key, value], { cwd: app });
    commit(app, { 'src/server.ts': `export const port = ${n};\n` }, `Port ${n}`);
    assert.match(checkDrift(db, 'acme', trackedOf(db, 'acme')[0]!, true), /: drift, /, key);
    execFileSync('git', ['config', '--unset', key], { cwd: app });
  }
});

test("drift: a renamed file the docs name, and a cited file past the first two hundred changed, are drift", (t) => {
  const { db, app } = world(t);
  commit(app, { 'README.md': '# App\n\nThe server starts in src/server.ts; see original.ts.\n', 'src/original.ts': 'export const o = 1;\n' }, 'Add original');
  trackRepo(db, 'acme', app);
  const check = () => checkDrift(db, 'acme', trackedOf(db, 'acme')[0]!, true);
  execFileSync('git', ['mv', 'src/original.ts', 'src/renamed.ts'], { cwd: app });
  execFileSync('git', ['commit', '-qm', 'Rename original'], { cwd: app });
  assert.match(check(), /: drift, 1 doc cite what changed \(W1\)$/);
  assert.match(inputOf(db, 1)!.text, /- README\.md: src\/original\.ts/);

  const files: Record<string, string> = {};
  for (let k = 1; k <= 201; k++) files[`lib/mod${String(k).padStart(3, '0')}.ts`] = `export const m = ${k};\n`;
  commit(app, files, 'Add modules');
  untrackRepo(db, 'acme', app);
  trackRepo(db, 'acme', app);
  commit(app, { 'docs/guide.md': '# Guide\n\nSettings live in config.ts; see lib/mod201.ts.\n' }, 'Name the last module');
  check();
  const edits: Record<string, string> = {};
  for (let k = 1; k <= 201; k++) edits[`lib/mod${String(k).padStart(3, '0')}.ts`] = `export const m = ${k + 1};\n`;
  commit(app, edits, 'Change every module');
  assert.match(check(), /: drift, 1 doc cite what changed \(W\d+\)$/);
});

test("a fresh session for an input reads its own questions and answers, and none of another input's", (t) => {
  const w = world(t);
  const { db } = w;
  requestDocs(db, 'acme', 'first');
  requestDocs(db, 'acme', 'second');
  serving(w, 1);
  const p = q.participant(db, 'writer-acme.writer')!;
  run(db, "INSERT INTO questions (id, task_id, raised_by, text, status, answer, created_at) VALUES (7, 'writer-acme', ?, 'Should W1 cover the flag?', 'answered', 'No.', ?)", p.id, AT);
  noteWriterQuestion(db, p, 7, 1);
  assert.match(writerLaunchText(db, p), /Q7: Should W1 cover the flag\?\n {2}Answer: No\./);
  run(db, "UPDATE writer_inputs SET status = 'closed', decided_at = ?, done_at = ? WHERE id = 1", AT, AT);
  run(db, "UPDATE writer_inputs SET status = 'working', started_at = ? WHERE id = 2", AT);
  const text = writerLaunchText(db, p);
  assert.match(text, /This session is for input W2/);
  assert.doesNotMatch(text, /Should W1 cover the flag/);
});

test('turned off, an input whose session has not started waits again', (t) => {
  const w = world(t);
  const { db } = w;
  requestDocs(db, 'acme', 'first');
  ensureWriter(db, 'acme');
  run(db, "UPDATE writer_inputs SET status = 'working', started_at = ? WHERE id = 1", AT);
  driveWriter(w.c, 'acme');
  assert.deepEqual(statusOf(db, 1), { status: 'waiting', reason: 'the writer is off for acme; it waits until you turn it on' });
});

test("the writer's settings reach the next session though the last one was live until then", (t) => {
  const w = world(t);
  const { db } = w;
  setPref(db, { layer: 'client', scope: 'acme' }, 'writer', 'on');
  requestDocs(db, 'acme', 'first');
  requestDocs(db, 'acme', 'second');
  serving(w, 1);
  run(db, "UPDATE writer_inputs SET status = 'closed', decided_at = ?, done_at = ? WHERE id = 1", AT, AT);
  setPref(db, { layer: 'client', scope: 'acme' }, 'writer.model', 'gpt-next');
  driveWriter(w.c, 'acme');
  assert.equal(q.participant(db, 'writer-acme.writer')!.model, 'gpt-next');
  assert.equal((db.prepare('SELECT status FROM launches WHERE id = 1').get() as { status: string }).status, 'ended');
});

test("a docs task's branch must not share another task's checkout, by its / made -, or a directory already there", (t) => {
  const w = world(t);
  const { db, app } = w;
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES ('demo.2', 'demo', ?, 'docs-config', 'main', 'Other', ?)", app, AT);
  mkdirSync(join(app, '.callboard-worktrees', 'docs-guide-author'), { recursive: true });
  requestDocs(db, 'acme', 'Document the config.');
  serving(w, 1);
  const p = q.participant(db, 'writer-acme.writer');
  assert.throws(() => checkTaskAsk(db, p, ask(w, { branch: 'docs/config' })), /--branch docs\/config would share a checkout: demo\.2's branch docs-config has the same worktree directories/);
  assert.throws(() => checkTaskAsk(db, p, ask(w, { branch: 'docs/guide' })), /--branch docs\/guide would share a checkout: .*docs-guide-author exists already/);
  // A picked branch skips one whose checkout is taken.
  const picked = branchFor({ name: '', title: 'Explain the setup' }, 'demo.3');
  mkdirSync(join(app, '.callboard-worktrees', `${picked.replaceAll('/', '-')}-reviewer`), { recursive: true });
  ingestWriterTask(w.c, { participant: 'writer-acme.writer', ...ask(w, {}) });
  assert.equal(q.task(db, 'demo.3')!.branch, `${picked}-2`);
});

test("an idea dropped after the writer's session ended its turn lets the queue go on; one dropped before its session started calls the launch off", (t) => {
  const w = world(t);
  const { db } = w;
  setPref(db, { layer: 'client', scope: 'acme' }, 'writer', 'on');
  const n = docsIdea(db, 'acme', 'Explain the setup');
  collectIdeas(db, 'acme');
  requestDocs(db, 'acme', 'second');
  serving(w, 1);
  run(db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, session_id, payload) VALUES ('h1', '2026-12-01T09:01:00.000Z', 1, 'writer-acme.writer', 'codex', 'agent-turn-complete', NULL, '{}')");
  dropIdea(db, n, 'not needed');
  driveWriter(w.c, 'acme');
  const w1 = inputOf(db, 1)!;
  assert.deepEqual([w1.status, w1.reason, !!w1.done_at], ['closed', 'you dropped I1', true]);
  assert.notEqual(inputOf(db, 2)!.status, 'waiting', 'W2 is taken next');
  assert.equal((db.prepare('SELECT status FROM launches WHERE id = 1').get() as { status: string }).status, 'ended');

  // Off, with W3's launch waiting for memory: dropping its idea calls the launch off.
  const w2 = world(t);
  const m = docsIdea(w2.db, 'acme', 'Explain the console');
  collectIdeas(w2.db, 'acme');
  ensureWriter(w2.db, 'acme');
  run(w2.db, "UPDATE writer_inputs SET status = 'working', started_at = ? WHERE id = 1", AT);
  run(w2.db, "INSERT INTO launch_waits (participant_id, since, via, reason, checked_at) VALUES ('writer-acme.writer', ?, 'start', 'memory', ?)", AT, AT);
  dropIdea(w2.db, m, 'not needed');
  driveWriter(w2.c, 'acme');
  assert.equal(inputOf(w2.db, 1)!.status, 'closed');
  assert.ok(inputOf(w2.db, 1)!.done_at);
  assert.equal(w2.db.prepare('SELECT 1 FROM launch_waits').get(), undefined, 'no launch is left to start a writer with no input');
});

test("an answer goes only to the session on its question's input; a launch is its input's from the start", (t) => {
  const w = world(t);
  const { db } = w;
  requestDocs(db, 'acme', 'first');
  requestDocs(db, 'acme', 'second');
  serving(w, 1);
  const p = q.participant(db, 'writer-acme.writer')!;
  run(db, "INSERT INTO questions (id, task_id, raised_by, text, status, created_at) VALUES (7, 'writer-acme', ?, 'Cover the flag?', 'open', ?)", p.id, AT);
  noteWriterQuestion(db, p, 7, 1);
  // W1's session fails; W2 gets the next launch, which is W2's as soon as it is created.
  run(db, "UPDATE launches SET status = 'failed' WHERE id = 1");
  run(db, "UPDATE writer_inputs SET status = 'failed', decided_at = ?, done_at = ? WHERE id = 1", AT, AT);
  run(db, "UPDATE writer_inputs SET status = 'working', started_at = ? WHERE id = 2", AT);
  run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at) VALUES (2, 'writer-acme.writer', 'confirmed', 'r2', ?)", AT);
  noteWriterLaunch(db, p, 2);
  assert.deepEqual([inputOf(db, 2)!.launch_id], [2]);
  run(db, "UPDATE questions SET status = 'answered', answer = 'No.', answered_via = 'callboard', answered_at = ? WHERE id = 7", AT);
  driveWriter(w.c, 'acme');
  const h = db.prepare("SELECT status, hold_reason FROM handoffs WHERE trigger_key = 'answer:Q7'").get() as { status: string; hold_reason: string };
  assert.equal(h.status, 'cancelled');
  assert.match(h.hold_reason, /Q7 was asked for W1, which this session is not on; a session for W1 reads the answer in its first prompt/);
  // Retried, W1's fresh session reads it.
  run(db, "UPDATE writer_inputs SET status = 'closed', decided_at = ?, done_at = ? WHERE id = 2", AT, AT);
  run(db, "UPDATE writer_inputs SET status = 'working', started_at = ? WHERE id = 1", AT);
  assert.match(writerLaunchText(db, p), /Q7: Cover the flag\?\n {2}Answer: No\./);
});

test("a decision ingested after the developer took its idea elsewhere is the developer's cancellation, and the queue goes on once the turn ended", (t) => {
  const w = world(t);
  const { db, c } = w;
  setPref(db, { layer: 'client', scope: 'acme' }, 'writer', 'on');
  const n = docsIdea(db, 'acme', 'Explain the setup');
  collectIdeas(db, 'acme');
  requestDocs(db, 'acme', 'second');
  serving(w, 1);
  // W1's session sent its task and ended its turn; the developer dropped the idea before the watcher read either.
  dropIdea(db, n, 'not needed');
  ingestWriterTask(c, { participant: 'writer-acme.writer', launch: '1', ...ask(w, {}) });
  assert.deepEqual(statusOf(db, 1), { status: 'closed', reason: 'you dropped I1' });
  assert.equal(inputOf(db, 1)!.done_at, null, 'the turn end is not read yet');
  // The turn end, ingested after the cancellation, carries the earlier time it happened.
  run(db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, session_id, payload) VALUES ('h1', '2026-12-01T09:00:30.000Z', 1, 'writer-acme.writer', 'codex', 'agent-turn-complete', NULL, '{}')");
  driveWriter(c, 'acme');
  assert.ok(inputOf(db, 1)!.done_at);
  assert.notEqual(inputOf(db, 2)!.status, 'waiting', 'W2 is taken next');
});

test("a close ingested after the docs label came off keeps the idea's way back", (t) => {
  const w = world(t);
  const { db, c } = w;
  const n = docsIdea(db, 'acme', 'Explain the setup');
  collectIdeas(db, 'acme');
  serving(w, 1);
  labelIdea(db, n, ['docs'], true);
  ingestWriterClose(c, { participant: 'writer-acme.writer', launch: '1', input: 'W1', because: 'Nothing to change.' });
  const i = inputOf(db, 1)!;
  assert.deepEqual([i.status, i.reason, i.reopens, i.cancelled], ['closed', `you took the docs label off I${n}; it comes back if you label it again`, 1, 1]);
  labelIdea(db, n, ['docs']);
  assert.deepEqual(collectIdeas(db, 'acme'), [2]);
});

test('in its workspace\'s lane the writer is told what the lane holds, and it tracks only its own workspace\'s repositories', (t) => {
  const w = world(t);
  const { db } = w;
  const p = ensureWriter(db, 'acme');
  assert.doesNotMatch(writerLaunchText(db, p), /Your lane:/);
  setPref(db, { layer: 'client', scope: 'acme' }, 'lanes.enabled', 'on');
  const text = writerLaunchText(db, p);
  assert.match(text, /Your lane:\n- This session runs in workspace acme's lane, .* this workspace's repositories \(read-only\), your directory /);
  assert.match(text, /writer status, and the other views do not: this prompt carries what you need\./);

  // Another workspace's repository is not the writer's to read, and its lane would bind whatever it tracks.
  const zrepo = repo(w.dir, 'zrepo', { 'README.md': '# Z\n' });
  run(db, "INSERT INTO repos (initiative_id, path) VALUES ('zed', ?)", zrepo);
  assert.throws(() => trackRepo(db, 'acme', zrepo), /zrepo is workspace zeta's repository: workspace acme's writer tracks only its own workspace's repositories/);
  assert.deepEqual(trackedOf(db, 'acme'), []);
  assert.match(trackRepo(db, 'zeta', zrepo), /is tracked for drift from main/);
});

test('a tracked repository another workspace claims is neither checked nor read, then or later, and the developer is told', (t) => {
  const w = world(t);
  const { db } = w;
  // Tracked by another workspace's writer: not this one's to track.
  const shared = repo(w.dir, 'shared', { 'README.md': '# Shared\n\nSee src/a.ts.\n', 'src/a.ts': 'export const a = 1;\n' });
  trackRepo(db, 'zeta', shared);
  assert.throws(() => trackRepo(db, 'acme', shared), /shared is tracked by workspace zeta's writer: workspace acme's writer tracks only its own workspace's repositories/);

  // Tracked by acme first, then given to zeta's work: from then on nothing reads it for acme's writer.
  const site = repo(w.dir, 'site', { 'README.md': '# Site\n\nSee src/b.ts.\n', 'src/b.ts': 'export const b = 1;\n' });
  trackRepo(db, 'acme', site);
  assert.ok(workspaceRepos(db, 'acme').has(site));
  run(db, "INSERT INTO repos (initiative_id, path) VALUES ('zed', ?)", site);
  assert.ok(!workspaceRepos(db, 'acme').has(site), 'its lane and its --add-dir leave it out');
  const p = ensureWriter(db, 'acme');
  assert.ok(!writerReadDirs(db, p).includes(site));
  commit(site, { 'src/b.ts': 'export const b = 2;\n' }, 'Change b');
  const r = trackedOf(db, 'acme').find((x) => x.repo === site)!;
  assert.equal(checkDrift(db, 'acme', r, true), `not checked: ${site} is workspace zeta's repository`);
  assert.deepEqual(inputsOf(db, 'acme').filter((i) => i.kind === 'drift'), [], 'no drift read from it');
  const item = writerItems(w.c, 'acme').find((x) => x.kind === 'writer-repo')!;
  assert.match(item.text, /tracks .*site, but .*site is workspace zeta's repository: Callboard checks nothing there for it/);
  assert.match(item.action, /^callboard writer untrack .*site --workspace acme/);
  // Untracked, the item goes.
  untrackRepo(db, 'acme', site);
  assert.deepEqual(writerItems(w.c, 'acme').filter((x) => x.kind === 'writer-repo'), []);
});

test("an idea's brief document reaches the writer's prompt as text, since its lane may not bind the document; one it cannot read is named, with what to do", (t) => {
  const w = world(t);
  const { db } = w;
  mkdirSync(join(w.dir, 'design'));
  const doc = join(w.dir, 'design', 'setup.md');
  writeFileSync(doc, '# Setup\n\nNew users install with one command.\n');
  docsIdea(db, 'acme', 'Explain the setup', { title: 'Explain the setup', briefPath: doc });
  collectIdeas(db, 'acme');
  const p = ensureWriter(db, 'acme');
  run(db, "UPDATE writer_inputs SET status = 'working', started_at = ? WHERE id = 1", AT);
  assert.match(writerLaunchText(db, p), new RegExp(`Its brief is the document ${doc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}; Callboard read it for you:\n\n# Setup\n\nNew users install with one command\.\n`));
  writeFileSync(doc, 'x'.repeat(70 * 1024));
  assert.match(writerLaunchText(db, p), /Callboard read it for you, and this is its beginning only:/);
  rmSync(doc);
  assert.match(writerLaunchText(db, p), /setup\.md, which Callboard could not read \(ENOENT[^)]*\)\. Do not decide without it: ask the developer for it with callboard ask\./);
});

test("another workspace's repository is read for none of the writer's checks: not as a place a doc cites a change from, nor in its prompt; a directory holding the workspace's repository is not thereby its own", (t) => {
  const w = world(t);
  const { db, app } = w;
  trackRepo(db, 'acme', app);
  // site's docs cite app's src/other.ts, which app's own docs do not.
  const site = repo(w.dir, 'site', { 'docs/howto.md': '# How to\n\nSee src/other.ts in the app.\n' });
  trackRepo(db, 'acme', site);
  const p = ensureWriter(db, 'acme');
  requestDocs(db, 'acme', 'Check the how-to.');
  run(db, "UPDATE writer_inputs SET status = 'working', started_at = ? WHERE id = 1", AT);
  assert.match(writerLaunchText(db, p), new RegExp(site.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  run(db, "INSERT INTO repos (initiative_id, path) VALUES ('zed', ?)", site);
  commit(app, { 'src/other.ts': 'export const other = 2;\n' }, 'Change other');
  const r = trackedOf(db, 'acme').find((x) => x.repo === app)!;
  assert.match(checkDrift(db, 'acme', r, true), /: 1 file changed, and no doc names them$/);
  assert.deepEqual(inputsOf(db, 'acme').filter((i) => i.kind === 'drift'), []);
  assert.doesNotMatch(writerLaunchText(db, p), new RegExp(site.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

  // A repository holding both workspaces' checkouts is not acme's because it holds acme's.
  const outer = repo(w.dir, 'outer', { 'README.md': '# Outer\n' });
  const mine = repo(outer, 'acme-co', { 'README.md': '# A\n' });
  const theirs = repo(outer, 'zeta-co', { 'README.md': '# Z\n' });
  run(db, "INSERT INTO repos (initiative_id, path) VALUES ('demo', ?), ('zed', ?)", mine, theirs);
  assert.throws(() => trackRepo(db, 'acme', outer), /outer is workspace zeta's repository|outer (holds|overlaps) workspace zeta's repository/);
  assert.match(trackRepo(db, 'acme', mine), /is tracked for drift/);
});

test('a conflict settled while the tip stays where it was checked leaves the repository checked, and attention clear', (t) => {
  const w = world(t);
  const { db } = w;
  const site = repo(w.dir, 'site', { 'README.md': '# Site\n' });
  trackRepo(db, 'acme', site);
  const row = () => trackedOf(db, 'acme').find((x) => x.repo === site)!;
  run(db, "INSERT INTO repos (initiative_id, path) VALUES ('zed', ?)", site);
  assert.match(checkDrift(db, 'acme', row(), true), /^not checked: /);
  assert.equal(writerItems(w.c, 'acme').filter((x) => x.kind === 'writer-repo').length, 1);
  run(db, "DELETE FROM repos WHERE initiative_id = 'zed' AND path = ?", site);
  assert.match(checkDrift(db, 'acme', row()), /^checked to [0-9a-f]{10}: nothing new$/);
  assert.deepEqual(writerItems(w.c, 'acme').filter((x) => x.kind === 'writer-repo'), []);
});

test("a brief document over the limit is read only up to it, and cut at a character's start", (t) => {
  const w = world(t);
  const { db } = w;
  const doc = join(w.dir, 'brief.md');
  // 2-byte characters past an odd limit-sized prefix: the byte limit falls inside one.
  writeFileSync(doc, 'a' + 'é'.repeat(40000));
  docsIdea(db, 'acme', 'Long brief', { title: 'Long brief', briefPath: doc });
  collectIdeas(db, 'acme');
  const p = ensureWriter(db, 'acme');
  run(db, "UPDATE writer_inputs SET status = 'working', started_at = ? WHERE id = 1", AT);
  const text = writerLaunchText(db, p);
  assert.match(text, /this is its beginning only:\n\na/);
  assert.doesNotMatch(text, /\uFFFD/);
  const run2 = /aé+/.exec(text)![0];
  assert.ok(Buffer.byteLength(run2) <= 64 * 1024 && Buffer.byteLength(run2) > 64 * 1024 - 2, `${Buffer.byteLength(run2)} bytes`);
});

test('a writer session that exited by itself frees its place: a hold typed into it holds nothing, and the next session takes no prompt of its', (t) => {
  const w = world(t);
  const { db } = w;
  setPref(db, { layer: 'client', scope: 'acme' }, 'writer', 'on');
  requestDocs(db, 'acme', 'first');
  requestDocs(db, 'acme', 'second');
  serving(w, 1);
  const p = q.participant(db, 'writer-acme.writer')!;
  run(db, "UPDATE writer_inputs SET status = 'closed', decided_at = ?, done_at = ? WHERE id = 1", AT, AT);
  // The developer typed into it, and it sent an answer to W1's question; then it exited by itself.
  run(db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, payload) VALUES ('typed-1', ?, 1, ?, 'codex', 'UserPromptSubmit', '{}')", AT, p.id);
  run(db, "UPDATE participants SET typed_at = ?, typed_hook = 'typed-1', status = 'offline' WHERE id = ?", AT, p.id);
  run(db, "INSERT INTO handoffs (task_id, to_participant, kind, trigger_key, branch, base_round, prompt, status, launch_id, created_at, sending_at) VALUES ('writer-acme', ?, 'answer', 'answer:Q7', 'writer', 0, 'Q7: No.', 'sent', 1, ?, ?)", p.id, AT, AT);
  assert.deepEqual(owedOnRelaunch(db, q.participant(db, p.id)!), [], "the next session is for another input; W1's answer is in the prompt of W1's");
  // A changed setting reaches the next session: the exited one is not live.
  setPref(db, { layer: 'client', scope: 'acme' }, 'writer.model', 'gpt-next');
  // This adapter starts what it is given.
  const adapter = { ...w.c.adapter, commandProblem: () => null, launch: () => 'tag-2' } as unknown as Ctx['adapter'];
  driveWriter({ ...w.c, adapter }, 'acme');
  assert.equal(q.participant(db, p.id)!.model, 'gpt-next');
  // W2 went to a fresh launch, not held by the typed-into session; the exited one is superseded.
  const launches = rows(db, 'SELECT id, status FROM launches WHERE participant_id = ? ORDER BY id', p.id);
  assert.deepEqual(launches, [{ id: 1, status: 'superseded' }, { id: 2, status: 'started' }]);
  assert.deepEqual({ status: inputOf(db, 2)!.status, launch: inputOf(db, 2)!.launch_id, reason: inputOf(db, 2)!.reason }, { status: 'working', launch: 2, reason: null });
});

/** An adapter that starts what it is given, as tag-2, and records the sessions it kills; L1's session is r1. */
function starting(w: World, killed: string[] = []): Ctx {
  const adapter = {
    ...w.c.adapter, commandProblem: () => null, launch: () => 'tag-2',
    inspect: (ref: string) => (ref === 'r1' ? { launchId: 1 } : null), kill: (ref: string) => void killed.push(ref),
  } as unknown as Ctx['adapter'];
  return { ...w.c, adapter };
}

/**
 * Callboard's clock in this test: fixed until the test moves it, owned by the
 * test (useClockSource), so it needs no test run's temp root and never moves
 * with the wall clock between two readings.
 */
function clockOf(t: { after: (fn: () => void) => void }, _w: World): (ms: number) => void {
  let at = Date.parse('2026-12-01T12:00:00.000Z');
  useClockSource({ nowMs: () => at, sleep: (ms) => { at += ms; } });
  t.after(() => useClockSource(null));
  return (ms) => { at += ms; };
}

test('an input fails, saying why, when the writer cannot start, its launch is refused, or its session is gone before it decided', (t) => {
  /** A world with the writer on and one request, W1, set up by how; returns W1 after one pass. */
  const after = (how: (w: World) => void) => {
    const w = world(t);
    setPref(w.db, { layer: 'client', scope: 'acme' }, 'writer', 'on');
    requestDocs(w.db, 'acme', 'first');
    how(w);
    driveWriter(w.c, 'acme');
    return inputOf(w.db, 1)!;
  };
  const working = (w: World) => run(w.db, "UPDATE writer_inputs SET status = 'working', started_at = ? WHERE id = 1", nowIso());

  // Its launch refused at the adapter's first check.
  let refusing: World | undefined;
  const refused = after((w) => void (refusing = w));
  assert.deepEqual([refused.status, !!refused.decided_at], ['failed', true]);
  assert.match(refused.reason!, /^the writer's launch was blocked: no tmux in this test\b/);
  // The item's action is the one command it gives: starting the session by hand would not take the input up.
  const item = writerItems(refusing!.c, 'acme').find((x) => x.kind === 'writer-failed')!;
  assert.match(item.text, /no tmux in this test\. Shorten those/);
  assert.doesNotMatch(item.text, /callboard (start|retry)/);
  assert.match(item.action, /^callboard writer retry W1;/);
  // Its initiative's name taken by work that is not the writer's.
  const blocked = after((w) => run(w.db, "INSERT INTO initiatives (id, name, client, created_at) VALUES ('writer-acme', 'Other', 'acme', ?)", AT));
  assert.equal(blocked.status, 'failed');
  assert.match(blocked.reason!, /^the writer cannot start: initiative writer-acme exists and is not the writer's; rename it to give workspace acme a writer$/);
  // Its session failed, was ended, or was abandoned (superseded) before it decided; the launch's cause is named.
  const ended = (status: string, cause: string | null) => after((w) => {
    serving(w, 1);
    run(w.db, 'UPDATE launches SET status = ?, cause = ? WHERE id = 1', status, cause);
  }).reason;
  assert.equal(ended('ended', null), "the writer's session L1 was ended before it decided");
  assert.equal(ended('superseded', null), "the writer's session L1 was abandoned before it decided");
  // Its session took its prompt and then failed, before a pass confirmed the launch: it did start, so it may have done work.
  const ran = after((w) => {
    serving(w, 1);
    run(w.db, "UPDATE launches SET status = 'failed', cause = 'the harness crashed' WHERE id = 1");
    run(w.db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, payload) VALUES ('h1', ?, 1, 'writer-acme.writer', 'codex', 'UserPromptSubmit', '{}')", AT);
  });
  assert.deepEqual([ran.status, ran.reason], ['failed', "the writer's session L1 failed before it decided: the harness crashed"]);
  // Its session exited by itself: the launch confirmed, the writer found offline.
  const exited = after((w) => {
    serving(w, 1);
    run(w.db, "UPDATE participants SET status = 'offline' WHERE id = 'writer-acme.writer'");
  });
  assert.deepEqual([exited.status, exited.reason], ['failed', "the writer's session L1 exited before it decided"]);
  // Its session never started, and no launch waits for memory; one that waits stays in progress.
  const never = after((w) => {
    ensureWriter(w.db, 'acme');
    working(w);
  });
  assert.deepEqual([never.status, never.reason], ['failed', "the writer's session never started (it is planned)"]);
  const waits = after((w) => {
    ensureWriter(w.db, 'acme');
    working(w);
    run(w.db, "INSERT INTO launch_waits (participant_id, since, via, reason, checked_at) VALUES ('writer-acme.writer', ?, 'start', 'memory', ?)", AT, AT);
  });
  assert.deepEqual([waits.status, waits.reason], ['working', null]);
  // The writer is gone altogether.
  const gone = after(working);
  assert.deepEqual([gone.status, gone.reason], ['failed', 'the writer is gone']);
});

test('a failed input is an attention item that names it and why, and says to retry it; status says so too', (t) => {
  const w = world(t);
  const { db } = w;
  setPref(db, { layer: 'client', scope: 'acme' }, 'writer', 'on');
  requestDocs(db, 'acme', 'Say how to restart the watcher.');
  driveWriter(w.c, 'acme');
  const items = writerItems(w.c, 'acme').filter((x) => x.kind === 'writer-failed');
  assert.equal(items.length, 1);
  const [item] = items;
  assert.equal(item!.key, 'writer-failed:W1');
  assert.equal(item!.task, 'writer-acme');
  assert.equal(item!.initiative, 'Writer for acme');
  assert.match(item!.text, /^The writer of acme could not decide W1 your request "Say how to restart the watcher\.", [^:]+(:\d\d)*: the writer's launch was blocked: no tmux in this test\b.*\.$/);
  assert.doesNotMatch(item!.text, /To try again/, 'the action says how, once');
  assert.match(item!.action, /^callboard writer retry W1; or, if it needs no docs now: callboard writer dismiss W1$/);
  assert.deepEqual(writerItems(w.c, 'zeta'), [], "another workspace's attention is its own");
  assert.match(writerStatusLines(w.c, 'acme').join('\n'), /decided \(the last 1 of 1\):\n {4}W1 your request .*: failed: the writer's launch was blocked: no tmux in this test\b.*\. To try again: callboard writer retry W1$/m);
});

test('writer retry puts a failed input back to wait, and the next pass works it in a fresh session; only a failed input is retried', (t) => {
  const w = world(t);
  const { db } = w;
  setPref(db, { layer: 'client', scope: 'acme' }, 'writer', 'on');
  requestDocs(db, 'acme', 'first');
  driveWriter(w.c, 'acme');
  assert.equal(inputOf(db, 1)!.status, 'failed');
  assert.throws(() => retryInput(db, 'W9'), /^Error: no writer input W9; callboard writer status lists them$/);
  assert.throws(() => retryInput(db, 'nine'), /no writer input nine/);

  assert.match(retryInput(db, 'W1'), /^W1 waits for the writer again; it starts on the next pass when no other input is in progress$/);
  const i = inputOf(db, 1)!;
  assert.deepEqual([i.status, i.reason, i.launch_id, i.started_at, i.decided_at, i.done_at], ['waiting', null, null, null, null, null]);
  assert.deepEqual(writerItems(w.c, 'acme').filter((x) => x.kind === 'writer-failed'), [], 'its attention item goes');
  assert.throws(() => retryInput(db, 'W1'), /W1 is waiting; only a failed input is retried/);

  driveWriter(starting(w), 'acme');
  const again = inputOf(db, 1)!;
  const launch = rows(db, "SELECT id, status FROM launches WHERE participant_id = 'writer-acme.writer' ORDER BY id DESC LIMIT 1")[0]!;
  assert.deepEqual([again.status, again.reason, again.launch_id, launch.status], ['working', null, launch.id, 'started']);
  assert.match(w.said.join('\n'), /^the writer of acme takes W1 \(started/m);
});

const NET = 'harness exited with status 1: Error: account/read failed: workspace routing discovery timed out';

/** The writer's latest launch fails as reconcileLaunches records a harness that exited before it started. */
function failStart(db: DB): void {
  const l = rows(db, "SELECT id FROM launches WHERE participant_id = 'writer-acme.writer' ORDER BY id DESC LIMIT 1")[0]!;
  run(db, "UPDATE launches SET status = 'failed', cause = ? WHERE id = ?", NET, l['id'] as number);
  run(db, "UPDATE participants SET status = 'failed' WHERE id = 'writer-acme.writer'");
}

const launchCount = (db: DB) => rows(db, "SELECT id FROM launches WHERE participant_id = 'writer-acme.writer'").length;
const failedItems = (w: World) => writerItems(w.c, 'acme').filter((x) => x.kind === 'writer-failed');

test('a session that failed to start is tried again after 5 minutes, 30 minutes, and 2 hours, the queue held meanwhile; then the developer is asked once', (t) => {
  const w = world(t);
  const { db } = w;
  const advance = clockOf(t, w);
  const c = starting(w);
  setPref(db, { layer: 'client', scope: 'acme' }, 'writer', 'on');
  requestDocs(db, 'acme', 'first');
  requestDocs(db, 'acme', 'second');
  driveWriter(c, 'acme');
  for (const [n, ms] of [5 * 60_000, 30 * 60_000, 2 * 60 * 60_000].entries()) {
    failStart(db);
    driveWriter(c, 'acme');
    const i = inputOf(db, 1)!;
    assert.equal(i.status, 'waiting', `after failure ${n + 1}`);
    assert.match(i.reason!, new RegExp(`^its session L${n + 1} failed to start: ${NET}; Callboard tries again at \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d, or now with callboard writer retry W1$`));
    assert.deepEqual(failedItems(w), [], 'nothing is asked of the developer yet');
    advance(ms - 1000);
    driveWriter(c, 'acme');
    assert.equal(launchCount(db), n + 1, 'no start before the pause is over');
    assert.equal(inputOf(db, 2)!.status, 'waiting', 'the next input would fail the same way: it waits its turn');
    advance(1000);
    driveWriter(c, 'acme');
    assert.equal(launchCount(db), n + 2, 'one start once it is');
    assert.deepEqual([inputOf(db, 1)!.status, inputOf(db, 1)!.reason], ['working', null]);
  }
  failStart(db);
  driveWriter(c, 'acme');
  assert.deepEqual(statusOf(db, 1), { status: 'failed', reason: `the writer's session L4 failed to start, as 3 before it did: ${NET}` });
  assert.deepEqual(failedItems(w).map((x) => x.key), ['writer-failed:W1']);
  assert.equal(inputOf(db, 2)!.status, 'working', 'the queue moves on');
});

test('a launch tmux itself fails is a failed start too', (t) => {
  const w = world(t);
  const { db } = w;
  setPref(db, { layer: 'client', scope: 'acme' }, 'writer', 'on');
  requestDocs(db, 'acme', 'first');
  const adapter = { ...w.c.adapter, commandProblem: () => null, launch: () => { throw new Error('no server'); } } as unknown as Ctx['adapter'];
  driveWriter({ ...w.c, adapter }, 'acme');
  assert.equal(inputOf(db, 1)!.status, 'waiting');
  assert.match(inputOf(db, 1)!.reason!, /^its session L1 failed to start: no server; Callboard tries again at /);
});

test("a start refused because the failed one's session still runs asks the developer at once: it is no new failed start", (t) => {
  const w = world(t);
  const { db } = w;
  const advance = clockOf(t, w);
  const c = starting(w);
  setPref(db, { layer: 'client', scope: 'acme' }, 'writer', 'on');
  requestDocs(db, 'acme', 'first');
  driveWriter(c, 'acme');
  failStart(db);
  driveWriter(c, 'acme');
  assert.equal(inputOf(db, 1)!.status, 'waiting');
  advance(5 * 60_000);
  const adapter = { ...c.adapter, status: () => ({ alive: true, launchId: 1 }) } as unknown as Ctx['adapter'];
  driveWriter({ ...c, adapter }, 'acme');
  const i = inputOf(db, 1)!;
  assert.equal(i.status, 'failed');
  assert.match(i.reason!, /^the writer's launch was refused: L1's session .* still runs; .*callboard launch abandon L1$/);
  assert.equal(launchCount(db), 1);
});

test('a Codex session that took its first prompt and exited in that turn, which no hook tells, is not started again by itself', (t) => {
  /** A Codex session with no hook event fails at startup, after how; what became of W1. */
  const after = (how: (w: World, launch: number) => void) => {
    const w = world(t);
    clockOf(t, w);
    setPref(w.db, { layer: 'client', scope: 'acme' }, 'writer', 'on');
    requestDocs(w.db, 'acme', 'first');
    driveWriter(starting(w), 'acme');
    assert.equal(q.participant(w.db, 'writer-acme.writer')!.harness, 'codex');
    how(w, inputOf(w.db, 1)!.launch_id!);
    failStart(w.db);
    driveWriter(starting(w), 'acme');
    return inputOf(w.db, 1)!;
  };
  /** A rollout of the day in the writer's profile, whose first user message names a launch. */
  const rollout = (w: World, first: object, launch: number) => {
    const d = new Date(nowMs());
    const day = join(w.dir, 'profile', 'sessions', String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'));
    mkdirSync(day, { recursive: true });
    const said = { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `[callboard launch L${launch}]\nYou are the writer.` }] } };
    writeFileSync(join(day, 'rollout-2026-12-01T12-00-00-0199aaaa-bbbb-7ccc-8ddd-eeeeffff0001.jsonl'), `${JSON.stringify(first)}\n${JSON.stringify(said)}\n`);
  };
  const meta = (source: unknown) => ({ type: 'session_meta', payload: { id: 'x', source } });
  const ranThenFailed = { status: 'failed', reason: `the writer's session L1 failed before it decided: ${NET}` };
  const outcome = (i: { status: string; reason: string | null }) => ({ status: i.status, reason: i.reason });

  assert.deepEqual(outcome(after((w, l) => rollout(w, meta('cli'), l))), ranThenFailed, 'its rollout has the prompt');
  assert.deepEqual(outcome(after((w, l) => rollout(w, { type: 'event_msg' }, l))), ranThenFailed, 'a rollout that does not say whose it is, but has the prompt');
  // What it sent Callboard says so too, with no rollout to read.
  assert.deepEqual(outcome(after((w, l) => {
    run(w.db, "INSERT INTO questions (id, task_id, raised_by, text, status, created_at) VALUES (7, 'writer-acme', 'writer-acme.writer', 'Cover the flag?', 'open', ?)", nowIso());
    noteWriterQuestion(w.db, q.participant(w.db, 'writer-acme.writer')!, 7, l);
  })), ranThenFailed, 'it asked a question');
  assert.deepEqual(outcome(after((w, l) => {
    run(w.db, "INSERT INTO writer_notes (id, client, kind, topic, text, created_at, updated_at) VALUES (1, 'acme', 'voice', 'tone', 'Plain.', ?, ?)", nowIso(), nowIso());
    run(w.db, "INSERT INTO writer_memory_log (client, note_id, action, after, prompted_by, input_id, launch_id, at) VALUES ('acme', 1, 'add', 'Plain.', 'W1', 1, ?, ?)", l, nowIso());
  })), ranThenFailed, 'it kept a note');

  assert.equal(after(() => {}).status, 'waiting', 'nothing says it took its prompt');
  assert.equal(after((w, l) => rollout(w, meta('cli'), l + 10)).status, 'waiting', "another launch's rollout says nothing of it");
});

test('a question an earlier session asked for the input does not keep a later failed start from being tried again', (t) => {
  const w = world(t);
  const { db } = w;
  const advance = clockOf(t, w);
  const c = starting(w);
  setPref(db, { layer: 'client', scope: 'acme' }, 'writer', 'on');
  requestDocs(db, 'acme', 'first');
  driveWriter(c, 'acme');
  run(db, "INSERT INTO questions (id, task_id, raised_by, text, status, created_at) VALUES (7, 'writer-acme', 'writer-acme.writer', 'Cover the flag?', 'open', ?)", nowIso());
  noteWriterQuestion(db, q.participant(db, 'writer-acme.writer')!, 7, 1);
  failStart(db);
  driveWriter(c, 'acme');
  assert.equal(inputOf(db, 1)!.status, 'failed');
  advance(60_000);
  retryInput(db, 'W1');
  driveWriter(c, 'acme');
  failStart(db);
  driveWriter(c, 'acme');
  assert.deepEqual([launchCount(db), inputOf(db, 1)!.status, inputOf(db, 1)!.start_failures], [2, 'waiting', 1]);
});

test('writer retry, and writer restart, start a paused input at once, with its tries counted afresh', (t) => {
  for (const how of ['retry', 'restart']) {
    const w = world(t);
    const { db } = w;
    const c = starting(w);
    setPref(db, { layer: 'client', scope: 'acme' }, 'writer', 'on');
    requestDocs(db, 'acme', 'first');
    driveWriter(c, 'acme');
    failStart(db);
    driveWriter(c, 'acme');
    assert.equal(inputOf(db, 1)!.start_failures, 1);
    if (how === 'retry') {
      retryInput(db, 'W1');
      driveWriter(c, 'acme');
    } else assert.match(restartWriter(c, 'acme'), /a fresh session takes W1$/);
    const i = inputOf(db, 1)!;
    assert.deepEqual([i.status, i.start_failures, i.retry_at, launchCount(db)], ['working', 0, null, 2], how);
  }
});

test('writer dismiss settles a failed input for good: its item goes, status says you dismissed it, and its idea does not come back', (t) => {
  const w = world(t);
  const { db } = w;
  setPref(db, { layer: 'client', scope: 'acme' }, 'writer', 'on');
  docsIdea(db, 'acme', 'Explain the setup');
  assert.throws(() => dismissInput(db, 'W9'), /^Error: no writer input W9; callboard writer status lists them$/);
  driveWriter(w.c, 'acme');
  assert.equal(failedItems(w).length, 1);
  assert.match(dismissInput(db, 'W1'), /^W1 dismissed: the writer will not take it\b/);
  assert.equal(inputOf(db, 1)!.status, 'dismissed');
  assert.deepEqual(failedItems(w), []);
  assert.match(writerStatusLines(w.c, 'acme').join('\n'), /queue: empty.*\n {2}decided \(the last 1 of 1\):\n {4}W1 idea I1 .*: you dismissed it; it had failed: the writer's launch was blocked: no tmux in this test/);
  assert.equal(rows(db, "SELECT 1 FROM events WHERE kind = 'writer-dismissed' AND detail LIKE 'W1: %'").length, 1, 'the choice is on record');
  driveWriter(w.c, 'acme');
  assert.deepEqual(inputsOf(db, 'acme').map((i) => i.status), ['dismissed']);
  assert.throws(() => dismissInput(db, 'W1'), /W1 is dismissed; only a failed input is dismissed/);
});

test("the writer's prompt forbids the task commands by their full names, and says in the same rule that callboard writer close is its own", () => {
  // Codex's approval review reads this prompt: "never run ... close" made it reject callboard writer close, and the queue stalled.
  const ctx: WriterCtx = {
    client: 'acme', agentName: 'codex-writer', worktree: '/w', ownTask: 'writer-acme', memory: [], briefFile: '/w/W1-brief.md',
    input: { id: 1, kind: 'request', text: 'Say how to restart the watcher.', created: AT, idea: null, repo: null },
    initiatives: [], tracked: [], started: [], asked: [], waiting: 0,
  };
  for (const a of [ctx, { ...ctx, input: null }, { ...ctx, lane: true }]) {
    const rules = writerBriefing(a).split('\n').filter((l) => /\bNever run\b/.test(l));
    assert.equal(rules.length, 1, 'one rule says what it never runs');
    const [forbidden, allowed] = rules[0]!.split('This rule does not cover ');
    for (const c of ['answer', 'verdict', 'docs helped', 'plan', 'start', 'close']) {
      assert.ok(forbidden!.includes(`\`callboard ${c}\``), `the rule names the task command callboard ${c} in full: ${rules[0]}`);
    }
    assert.match(forbidden!, /Never run these task commands: /);
    assert.doesNotMatch(forbidden!, /callboard writer/);
    assert.match(allowed ?? '', /^`callboard writer close` or `callboard writer task`: they are your own commands, and you are allowed to run them\b/);
  }
});

test('an input the writer has worked on past half an hour is an attention item, unless the writer waits on the developer\'s answer', (t) => {
  const w = world(t);
  const { db } = w;
  const advance = clockOf(t, w);
  requestDocs(db, 'acme', 'first');
  serving(w, 1);
  run(db, 'UPDATE writer_inputs SET started_at = ? WHERE id = 1', nowIso());
  const waiting = () => writerItems(w.c, 'acme').filter((x) => x.kind === 'writer-waiting');
  assert.deepEqual(waiting(), [], 'just started');
  advance(29 * 60_000);
  assert.deepEqual(waiting(), [], 'not yet half an hour');
  advance(2 * 60_000);
  const [item] = waiting();
  assert.equal(item?.key, 'writer-waiting:W1');
  assert.match(item!.text, /^The writer of acme has worked on W1 since 31m ago\.$/);
  assert.match(item!.action, /^see it: callboard writer status --workspace acme; to start it over: callboard writer restart --workspace acme$/);

  // A question of the writer's that the developer has not answered is the item instead.
  run(db, "INSERT INTO questions (id, task_id, raised_by, text, status, created_at) VALUES (7, 'writer-acme', 'writer-acme.writer', 'Cover the flag?', 'open', ?)", nowIso());
  assert.deepEqual(waiting(), []);
  assert.deepEqual(writerItems(w.c, 'acme').map((x) => x.kind), ['decision']);
  run(db, "UPDATE questions SET status = 'answered', answer = 'No.', answered_at = ? WHERE id = 7", nowIso());
  assert.equal(waiting().length, 1, 'answered, the stall shows again');
});

test('an input whose session ended its turn without deciding is an attention item at once, saying to tell it to decide or restart it', (t) => {
  const w = world(t);
  const { db } = w;
  const advance = clockOf(t, w);
  requestDocs(db, 'acme', 'first');
  serving(w, 1);
  run(db, 'UPDATE writer_inputs SET started_at = ? WHERE id = 1', nowIso());
  advance(60_000);
  run(db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, session_id, payload) VALUES ('h1', ?, 1, 'writer-acme.writer', 'codex', 'agent-turn-complete', NULL, '{}')", nowIso());
  driveWriter(w.c, 'acme');
  const i = inputOf(db, 1)!;
  const why = 'it ended its turn without deciding; read it (attach) and tell it to decide, or start it over: callboard writer restart --workspace acme';
  assert.deepEqual([i.status, i.reason], ['working', why]);
  const [item] = writerItems(w.c, 'acme').filter((x) => x.kind === 'writer-waiting');
  assert.match(item!.text, /^The writer of acme has worked on W1 since 60s ago: it ended its turn without deciding; read it \(attach\) and tell it to decide, or start it over: callboard writer restart --workspace acme\.$/);
  assert.match(writerStatusLines(w.c, 'acme').join('\n'), /W1 your request "first", .*: the writer is on it; it ended its turn without deciding/);

  // A command its harness rejected in that turn is named, with the reason (I290).
  run(db, "INSERT INTO session_usage (launch_id, path, ino, offset, state, read_at) VALUES (1, '/r', 1, 0, ?, ?)",
    JSON.stringify({ denials: { calls: {}, cells: {}, denied: { command: 'callboard writer close W1', id: 'x', reason: 'The briefing forbids it.', late: false } } }), nowIso());
  driveWriter(w.c, 'acme');
  assert.equal(inputOf(db, 1)!.reason, "it ended its turn without deciding. Codex's approval review rejected a command in that turn, so it did not run: callboard writer close W1. The reason it gave: The briefing forbids it. Read it (attach) and tell it to decide, or start it over: callboard writer restart --workspace acme");

  // Told to decide, it works again: the reason goes, and with it the item.
  advance(60_000);
  run(db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, session_id, payload) VALUES ('h2', ?, 1, 'writer-acme.writer', 'codex', 'said', NULL, '{}')", nowIso());
  driveWriter(w.c, 'acme');
  assert.equal(inputOf(db, 1)!.reason, null);
  assert.deepEqual(writerItems(w.c, 'acme').filter((x) => x.kind === 'writer-waiting'), []);
});

test('writer restart ends the session, puts the input it was on back to wait, and a fresh session takes it; off, none starts', (t) => {
  const w = world(t);
  const { db } = w;
  setPref(db, { layer: 'client', scope: 'acme' }, 'writer', 'on');
  requestDocs(db, 'acme', 'first');
  requestDocs(db, 'acme', 'second');
  serving(w, 1);
  const killed: string[] = [];
  assert.match(restartWriter(starting(w, killed), 'acme'), /^the writer's session L1 ended; W1 went back to wait; a fresh session takes W1$/);
  assert.deepEqual(killed, ['r1'], "L1's session is killed");
  assert.deepEqual(rows(db, "SELECT id, status, cause FROM launches WHERE participant_id = 'writer-acme.writer' ORDER BY id"),
    [{ id: 1, status: 'ended', cause: 'restarted by the developer' }, { id: 2, status: 'started', cause: null }]);
  assert.deepEqual([inputOf(db, 1)!.status, inputOf(db, 1)!.launch_id, inputOf(db, 1)!.reason], ['working', 2, null]);
  assert.deepEqual([inputOf(db, 2)!.status, inputOf(db, 2)!.launch_id], ['waiting', null], 'the next input still waits its turn');

  // Off: the input waits, saying why, and no session starts. A decided input whose notes were still coming is done.
  const off = world(t);
  requestDocs(off.db, 'acme', 'first');
  requestDocs(off.db, 'acme', 'second');
  serving(off, 2);
  run(off.db, "UPDATE writer_inputs SET status = 'closed', reason = 'nothing to change', started_at = ?, decided_at = ? WHERE id = 1", AT, AT);
  assert.match(restartWriter(off.c, 'acme'), /^the writer's session L1 ended; W2 went back to wait; the writer is off for acme, so no session starts$/);
  assert.deepEqual(statusOf(off.db, 2), { status: 'waiting', reason: 'you restarted the writer; it starts again in a fresh session' });
  assert.ok(inputOf(off.db, 1)!.done_at, 'W1 is done: the session that would add its notes is gone');
  assert.equal(rows(off.db, 'SELECT COUNT(*) AS n FROM launches')[0]!.n, 1);
  assert.match(restartWriter(off.c, 'acme'), /^the writer had no session; the writer is off for acme, so no session starts$/);
  assert.match(restartWriter(off.c, 'zeta'), /^the writer had no session; the writer is off for zeta, so no session starts$/);
  setPref(off.db, { layer: 'client', scope: 'zeta' }, 'writer', 'on');
  assert.match(restartWriter(off.c, 'zeta'), /^the writer had no session; no input waits, so no session starts$/);
});

test("the console's board names the writer that asked, and says its session is Callboard's; an asker it did not launch is outside", (t) => {
  const { c, db } = world(t);
  const p = ensureWriter(db, 'acme');
  run(db, "INSERT INTO questions (task_id, raised_by, text, status, created_at) VALUES (?, ?, 'Which guide?', 'open', ?)", p.task_id, p.id, AT);
  run(db, "INSERT INTO questions (task_id, raised_by, text, status, created_at) VALUES ('demo.1', 'my-codex', 'Which lock?', 'open', ?)", AT);
  const asked = buildBoard(c, { client: 'acme' }).attention.map((i) => i.question).filter((x) => !!x);
  assert.deepEqual(asked.map((x) => [x.text, x.asker, x.agent, x.outside]).sort(), [['Which guide?', p.id, p.agent_name, false], ['Which lock?', null, 'my-codex', true]]);
});
