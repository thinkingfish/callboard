// The client's writer against a database and real git repositories, no
// tmux: its queue (docs ideas oldest first, then the developer's requests,
// and what leaves it when the developer took an idea elsewhere), the drift
// check over the repositories it tracks, a docs task started from an idea,
// and the lane it is held to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, type DB } from '../src/db.ts';
import { addIdea, dropIdea, labelIdea } from '../src/ideas.ts';
import { setPref } from '../src/prefs.ts';
import { q, run } from '../src/store.ts';
import type { Ctx } from '../src/engine.ts';
import {
  checkDrift, checkTaskAsk, clientRepos, collectIdeas, driveWriter, ensureWriter, ingestWriterClose, ingestWriterMemory, ingestWriterTask,
  inputOf, inputsOf, requestDocs, trackedOf, trackMerged, trackRepo, untrackRepo, writerMemoryText, writerStatusLines, type TaskAsk,
} from '../src/writer.ts';
import { citeNeedles, isDocPath } from '../src/core/writer.ts';
import { tempDir } from './helpers.ts';

const AT = '2026-12-01T09:00:00.000Z';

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
  const dir = tempDir(t);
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
  const adapter = { commandProblem: () => 'no tmux in this test' } as unknown as Ctx['adapter'];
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
  docsIdea(db, 'zeta', 'Another client\'s guide');
  const later = docsIdea(db, 'acme', 'Explain the console');

  assert.deepEqual(collectIdeas(db, 'acme'), [1, 2], 'one input for each docs idea the writer may take, in the order they were added');
  assert.deepEqual(inputsOf(db, 'acme').map((i) => [i.kind, i.idea_id, i.status]), [['idea', first, 'waiting'], ['idea', later, 'waiting']]);
  assert.deepEqual(collectIdeas(db, 'acme'), [], 'an idea enters the queue once');

  assert.match(requestDocs(db, 'acme', 'Say how to restart the watcher.'),
    /^W3 queued for the writer of acme, after 2 inputs ahead of it\. callboard writer status shows what it decides\. The writer is off for acme, so it waits until you turn it on: callboard pref set --client acme writer on$/);
  assert.throws(() => requestDocs(db, 'acme', '  '), /say what you want documented/);
  assert.throws(() => requestDocs(db, 'acme', 'x'.repeat(4001)), /keep it to 4000, or make it an idea labeled docs/);
  assert.throws(() => requestDocs(db, 'nobody', 'docs'), /no client nobody/);
  assert.deepEqual(inputsOf(db, 'zeta'), [], "another client's queue is its own");

  // The developer drops the first idea: its input closes, saying so; the other stays.
  dropIdea(db, first, 'not needed');
  driveWriter({ db, adapter: {} as Ctx['adapter'], out: () => {} }, 'acme');
  assert.deepEqual(statusOf(db, 1), { status: 'closed', reason: `you dropped I${first}` });
  assert.deepEqual(statusOf(db, 2), { status: 'waiting', reason: null });

  const status = writerStatusLines({ db, adapter: {} as Ctx['adapter'], out: () => {} }, 'acme').join('\n');
  assert.match(status, /^Writer for client acme: codex-writer on codex, one session at most; off \(to turn it on: callboard pref set --client acme writer on\)/);
  assert.match(status, /queue \(2 inputs waiting, oldest first;/);
  assert.match(status, /decided \(the last 1 of 1\):\n {4}W1 /);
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

  // Untracked by the developer: the drift waiting for it closes, and the repository is not the client's for the writer any more.
  assert.match(untrackRepo(db, 'acme', site), /no longer tracked for drift; a later merge there does not track it again/);
  assert.match(untrackRepo(db, 'acme', app), /\. Its drift waiting for the writer is closed$/);
  assert.deepEqual(statusOf(db, 1), { status: 'closed', reason: 'you stopped tracking its repository' });
  assert.deepEqual(trackedOf(db, 'acme'), []);
  assert.ok(!clientRepos(db, 'acme').has(site));
  assert.ok(clientRepos(db, 'acme').has(app), "the initiative's repository stays the client's");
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
  assert.deepEqual(trackMerged(db, 'zeta'), [], "another client's merges are its own");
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

test('the writer is held to its own input, its own client\'s repositories, and a docs task with readers', (t) => {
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
    new RegExp(`--repo ${other} is not one of client acme's repositories\\. Ask the developer to add it: callboard ask --task writer-acme "may I track ${other}\\?" \\(they run callboard writer track ${other}\\)`));
  assert.throws(() => checkTaskAsk(db, p, ask(w, { tracks: [`${other}:README.md`] })), /--track .* is not one of client acme's repositories/);
  assert.throws(() => checkTaskAsk(db, p, ask(w, { readers: [' '] })), /name each reader and what they want to do with --reader/);
  assert.throws(() => checkTaskAsk(db, p, ask(w, { input: 'W2' })), /W2 is waiting; it takes no decision now/);
  assert.throws(() => checkTaskAsk(db, p, ask(w, { input: 'W3' })), /the writer of acme has no input W3/, "another client's input is not its to decide");
  assert.throws(() => checkTaskAsk(db, p, ask(w, { initiative: 'zed' })), /--initiative zed is not an active initiative of client acme; one of demo/);
  assert.throws(() => checkTaskAsk(db, p, ask(w, { brief: 'No heading here.' })), /give the task a title with --title/);
  run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status) VALUES ('demo.1.author', 'demo.1', 'author', 'fake', '/w', 'fake-author', 'running')");
  assert.throws(() => checkTaskAsk(db, q.participant(db, 'demo.1.author'), ask(w, {})), /writer task comes only from a client's writer; demo\.1\.author is not one/);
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
  assert.throws(() => ingestWriterMemory(c, { participant: 'demo.1.author', action: 'remember', note_kind: 'voice', topic: 'x', text: 'y', because: 'z' }), /come only from a client's writer/);

  const text = writerMemoryText(db, 'acme', true);
  assert.match(text, /N1 .*\[person\] Second person, present tense, active voice\./);
  assert.doesNotMatch(text.split('Changes')[0]!, /Operators read the runbook/, 'a removed note is not read');
  assert.match(text, /N1 add \(W1\): voice \[person\] Second person, present tense\.\n {4}because: the guide reads that way/);
  assert.match(text, /N1 change \(W1\): voice \[person\] Second person, present tense, active voice\.\n {4}was: voice \[person\] Second person, present tense\.\n {4}because: the editor asked for active voice/);
  assert.match(text, /N2 remove \(W1\): readers \[operators\] Operators read the runbook first\.\n {4}because: the runbook is gone/);
});

test('the writer is off by default, on per client', (t) => {
  const { db } = world(t);
  const c = { db, adapter: {} as Ctx['adapter'], out: () => {} };
  docsIdea(db, 'acme', 'Explain the setup');
  driveWriter(c, 'acme');
  assert.deepEqual(inputsOf(db, 'acme'), [], 'off: the writer takes in nothing');
  setPref(db, { layer: 'client', scope: 'zeta' }, 'writer', 'on');
  driveWriter(c, 'acme');
  assert.deepEqual(inputsOf(db, 'acme'), [], "another client's switch is not acme's");
  assert.throws(() => setPref(db, { layer: 'repo', scope: '/r' }, 'writer', 'on'), /writer is set only on a global or client layer/);
});
