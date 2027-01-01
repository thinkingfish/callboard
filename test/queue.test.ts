// Queued and planned tasks in the views, against a real repository: the
// console's task states, a started task missing its reviewer still holding,
// [ready] at once for a task that waits for nothing and once the task waited
// for has merged into its base, and a task the developer holds back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from '../src/spawn.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, now } from '../src/db.ts';
import { q, run } from '../src/store.ts';
import type { Ctx } from '../src/engine.ts';
import type { TmuxAdapter } from '../src/adapters/tmux.ts';
import { buildBoard } from '../src/board.ts';
import { attention, statusText } from '../src/view.ts';
import { launchGate } from '../src/gate.ts';
import { setPref } from '../src/prefs.ts';
import { mergedInto } from '../src/merged.ts';
import { addAfter, moveTask } from '../src/queue.ts';
import { setHeld } from '../src/tasks.ts';
import { ROOT, fileTempDir, meminfo } from './helpers.ts';

const dir = fileTempDir();
// This home's own, so the tick lock that attention and status read is never the developer's.
process.env['CALLBOARD_HOME'] = dir;
const repo = join(dir, 'repo');
const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
mkdirSync(repo);
git('init', '-q', '-b', 'main');
git('config', 'user.email', 't@example.invalid');
git('config', 'user.name', 'T');
git('commit', '-q', '--allow-empty', '-m', 'init');
execFileSync('bash', [join(ROOT, 'bridge', 'install.sh')], { cwd: repo, stdio: 'pipe' });

const adapter = { name: 'tmux', inspect: () => null, attachCommand: (ref: string) => `tmux attach -t '=${ref}'` } as unknown as TmuxAdapter;
const db = openDb(join(dir, 'callboard.db'));
const c: Ctx = { db, adapter, out: () => {} };
run(db, 'INSERT INTO clients (name, fake_profile) VALUES (?, ?)', 'acme', dir);
run(db, 'INSERT INTO initiatives (id, name, client, goal, created_at) VALUES (?, ?, ?, ?, ?)', 'cb', 'Callboard', 'acme', 'goal', now());
const task = (id: string, branch: string) =>
  run(db, 'INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', id, 'cb', repo, branch, 'main', `title ${id}`, now());
const participant = (id: string, role: string, status: string) =>
  run(db, `INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status) VALUES (?, ?, ?, 'fake', ?, ?, ?, ?)`,
    id, id.split('.').slice(0, 2).join('.'), role, repo, `fake-${role}`, dir, status);
const launch = (participantId: string) =>
  run(db, "INSERT INTO launches (participant_id, status, adapter_ref, requested_at) VALUES (?, 'confirmed', 'ref', ?)", participantId, now());
const itemsFor = (id: string) => attention(c).filter((i) => i.task === id).map((i) => i.kind);
const boardTask = (id: string) => buildBoard(c).tasks.find((t) => t.id === id)!;

// cb.16 resource-manager is under review; cb.17 changes the same file and waits for it.
task('cb.16', 'resource-manager');
participant('cb.16.author', 'author', 'running');
participant('cb.16.reviewer', 'reviewer', 'running');
launch('cb.16.author');
launch('cb.16.reviewer');
git('checkout', '-q', '-b', 'resource-manager');
git('commit', '-q', '--allow-empty', '-m', 'resource manager');
const tip = git('rev-parse', 'HEAD');
git('checkout', '-q', 'main');
run(db, "INSERT INTO submissions (task_id, revision, commit_sha, inputs_json, rounds_before, created_at) VALUES ('cb.16', 'HEAD', ?, '[]', 0, ?)", tip, now());
task('cb.17', 'console-copy');
addAfter(db, 'cb.17', 'cb.16');

test('a queued task is queued and dimmed in the console, with no attention item while it waits', () => {
  assert.deepEqual(itemsFor('cb.17'), []);
  const t = boardTask('cb.17');
  assert.deepEqual([t.state, t.who, t.stage], ['queued', 'queued', 'queued after cb.16']);
  assert.match(t.start!, /^waits for cb\.16's review to converge/);
  assert.equal(boardTask('cb.16').start, null, 'a started task has no Start line');
});

test('a planned task that has not started is planned in the console, not working', () => {
  participant('cb.17.author', 'author', 'planned');
  participant('cb.17.reviewer', 'reviewer', 'planned');
  const t = boardTask('cb.17');
  assert.deepEqual([t.state, t.who, t.stage], ['planned', 'planned', 'planned after cb.16, not started']);
  assert.deepEqual(t.sessions.map((s) => s.waiting), ['planned, not started', 'planned, not started']);
  assert.doesNotMatch(statusText(c), /cb\.17[\s\S]*is working/);
  assert.deepEqual(itemsFor('cb.17'), []);
});

test('an empty branch, or work not yet in main, is not merged', () => {
  task('cb.18', 'never-started');
  assert.equal(mergedInto(db, q.task(db, 'cb.18')!), null, 'no work recorded: an empty branch is in its base from the start');
  assert.equal(mergedInto(db, q.task(db, 'cb.16')!), null);
});

test('once the task waited for merges into its base, the waiting task is [ready]', () => {
  git('merge', '-q', '--no-ff', '-m', 'Merge resource-manager', 'resource-manager');
  assert.equal(mergedInto(db, q.task(db, 'cb.16')!), 'merged into main');
  const ready = attention(c).find((i) => i.task === 'cb.17')!;
  assert.equal(ready.kind, 'ready');
  assert.equal(ready.text, 'Task cb.17 "title cb.17" can start now: cb.16 merged into main. It is planned, not started; Callboard does not start it by itself.');
  assert.equal(ready.action, 'callboard start cb.17');
  // The workstreams view keeps it dimmed; [ready] is the attention view's.
  const t = boardTask('cb.17');
  assert.deepEqual([t.state, t.stage, t.start], ['planned', 'planned after cb.16 (merged into main), ready, not started', 'ready: callboard start cb.17']);
});

test('a task that waits for nothing is [ready] as soon as it is added', () => {
  task('cb.40', 'shovel-ready');
  const ready = attention(c).find((i) => i.task === 'cb.40')!;
  assert.equal(ready.kind, 'ready');
  assert.equal(ready.text, 'Task cb.40 "title cb.40" can start now: nothing to wait for. It is queued, with no roles planned; Callboard does not start it by itself.');
  assert.equal(ready.action, 'callboard plan cb.40, then callboard start cb.40');
  assert.equal(ready.at, q.task(db, 'cb.40')!.created_at);
  const t = boardTask('cb.40');
  assert.deepEqual([t.state, t.stage, t.start], ['queued', 'queued, ready', 'ready: callboard plan cb.40, then callboard start cb.40']);
  assert.match(statusText(c), /cb\.40[\s\S]*Stage {3}queued, ready\n[\s\S]*Start {3}ready: callboard plan cb\.40, then callboard start cb\.40/);
});

test('a held task is not [ready] until the developer releases it, and shows as held', () => {
  task('cb.41', 'kept-back');
  assert.equal(setHeld(db, 'cb.41', true), 'cb.41 is held: it is not [ready], and a delegate does not start it, until you release it with callboard task unhold cb.41');
  assert.deepEqual(itemsFor('cb.41'), []);
  const t = boardTask('cb.41');
  assert.deepEqual([t.state, t.stage], ['queued', 'queued, held']);
  assert.equal(t.start, 'held until you release it (callboard task unhold cb.41). A delegate does not start a held task. To start it now: callboard plan cb.41, then callboard start cb.41');
  assert.equal(setHeld(db, 'cb.41', true), 'cb.41 is already held');
  // Held and waiting: both are said, and releasing it leaves the wait.
  addAfter(db, 'cb.41', 'cb.16');
  assert.equal(boardTask('cb.41').stage, 'queued after cb.16 (merged into main), held');
  task('cb.42', 'held-and-waiting');
  task('cb.43', 'still-open');
  addAfter(db, 'cb.42', 'cb.43');
  setHeld(db, 'cb.42', true);
  assert.match(boardTask('cb.42').start!, /^held until you release it \(callboard task unhold cb\.42\); it also waits for cb\.43 to close or merge\./);
  assert.equal(setHeld(db, 'cb.42', false), 'cb.42 is released; it still waits for cb.43 to close or merge, then it is [ready]');
  assert.deepEqual(itemsFor('cb.42'), []);

  assert.equal(setHeld(db, 'cb.41', false), 'cb.41 is released and [ready]');
  assert.deepEqual(itemsFor('cb.41'), ['ready']);
  assert.equal(setHeld(db, 'cb.41', false), 'cb.41 is not held');
  assert.equal(boardTask('cb.41').stage, 'queued after cb.16 (merged into main), ready');
});

test('a hold is refused once a session has started, and for a closed task', () => {
  assert.throws(() => setHeld(db, 'cb.16', true), /cb\.16 cannot be held: cb\.16\.author has started \(L\d+ confirmed\)\. A hold only keeps a task from starting/);
  task('cb.44', 'closed-early');
  run(db, "UPDATE tasks SET closed_at = ?, outcome = 'abandoned' WHERE id = 'cb.44'", now());
  assert.throws(() => setHeld(db, 'cb.44', true), /cb\.44 is closed \(abandoned\)/);
});

test('a started task missing its reviewer still holds', () => {
  // cb.17's author started and submitted; nobody is planned to review it.
  launch('cb.17.author');
  run(db, "UPDATE participants SET status = 'running' WHERE id = 'cb.17.author'");
  run(db, "DELETE FROM participants WHERE id = 'cb.17.reviewer'");
  run(db, "INSERT INTO submissions (task_id, revision, commit_sha, inputs_json, rounds_before, created_at) VALUES ('cb.17', 'HEAD', ?, '[]', 0, ?)", tip, now());
  assert.deepEqual(itemsFor('cb.17'), ['hold-missing-role'], 'and no [ready] once it has started');
  assert.equal(boardTask('cb.17').state, 'you');
  assert.match(statusText(c), /cb\.17[\s\S]*Next {4}nobody, waiting on the developer \(missing-role\): revision [0-9a-f]{10} \(HEAD\) is submitted but no reviewer is assigned/);
  // Its author asks: the participant's own line says who is waited on, as the Next line does.
  run(db, "INSERT INTO questions (task_id, raised_by, text, status, created_at) VALUES ('cb.17', 'cb.17.author', 'Which base?', 'open', ?)", now());
  assert.match(statusText(c), /Next {4}nobody, waiting on the developer \(question\): [\s\S]*\n[ │]+waiting on the developer: Q\d+ "Which base\?"/);
  run(db, "DELETE FROM questions WHERE task_id = 'cb.17'");
});

test('with the branch gone, the newest recorded revision decides whether the task merged', () => {
  const round1 = (taskId: string, commit: string) =>
    run(db, "INSERT INTO rounds (task_id, n, agent, role, verdict, commit_sha, hash, seen_at) VALUES (?, 1, 'fake-author', 'author', NULL, ?, 'h1', ?)", taskId, commit, now());
  const submit = (taskId: string, commit: string) =>
    run(db, "INSERT INTO submissions (task_id, revision, commit_sha, inputs_json, rounds_before, created_at) VALUES (?, 'HEAD', ?, '[]', 1, ?)", taskId, commit, now());
  const commitOn = (from: string, msg: string) => {
    git('checkout', '-q', '--detach', from);
    git('commit', '-q', '--allow-empty', '-m', msg);
    const sha = git('rev-parse', 'HEAD');
    git('checkout', '-q', 'main');
    return sha;
  };
  // Round 1 at A; the amended B, submitted after it, is what merged. A never did.
  task('cb.20', 'amended');
  const a = commitOn('main', 'first try');
  const b = commitOn('main', 'amended');
  round1('cb.20', a);
  submit('cb.20', b);
  git('merge', '-q', '--ff-only', b);
  assert.equal(mergedInto(db, q.task(db, 'cb.20')!), 'merged into main', 'the later submission, not the earlier round');

  // The other way round: round 1 at a merged commit, and a newer submission that is not merged.
  task('cb.21', 'resubmitted');
  const c = commitOn('main', 'not merged');
  round1('cb.21', b);
  submit('cb.21', c);
  assert.equal(mergedInto(db, q.task(db, 'cb.21')!), null, 'the newer submission is not in main');

  // Rounds 1 and 3 recorded (round 2 abandoned under its claim), then a submission after both: two rounds before it, and it is the newest.
  task('cb.22', 'after-gap');
  const d = commitOn('main', 'reviewed, not merged');
  const e = commitOn('main', 'submitted after round 3');
  for (const n of [1, 3]) run(db, "INSERT INTO rounds (task_id, n, agent, role, verdict, commit_sha, hash, seen_at) VALUES ('cb.22', ?, 'fake-author', 'author', NULL, ?, ?, ?)", n, d, `h${n}`, now());
  run(db, "INSERT INTO submissions (task_id, revision, commit_sha, inputs_json, rounds_before, created_at) VALUES ('cb.22', 'HEAD', ?, '[]', 2, ?)", e, now());
  git('merge', '-q', '--ff-only', e);
  assert.equal(mergedInto(db, q.task(db, 'cb.22')!), 'merged into main', 'the submission after round 3, not round 3');
});

test('a launch the memory gate holds has started the task: the console shows the wait, not planned, and no [ready]', () => {
  // cb.30 waited for cb.31, which closed; the developer started cb.30 and the gate holds its author.
  task('cb.31', 'closed-first');
  run(db, "UPDATE tasks SET closed_at = ?, outcome = 'abandoned' WHERE id = 'cb.31'", now());
  task('cb.30', 'held-for-memory');
  addAfter(db, 'cb.30', 'cb.31');
  participant('cb.30.author', 'author', 'planned');
  participant('cb.30.reviewer', 'reviewer', 'planned');
  assert.deepEqual(itemsFor('cb.30'), ['ready'], 'before the start, it is ready');
  run(db, "INSERT INTO launch_waits (participant_id, since, via, reason, checked_at) VALUES ('cb.30.author', ?, 'start', '1 GiB of memory is available', ?)", now(), now());
  writeFileSync(join(dir, 'meminfo'), meminfo({ available: 1 }));
  process.env['CALLBOARD_MEMINFO'] = join(dir, 'meminfo');
  const items = itemsFor('cb.30');
  assert.ok(items.includes('waiting: memory'), `waiting: memory in ${items.join(', ')}`);
  assert.ok(!items.includes('ready'), `no [ready] in ${items.join(', ')}`);
  const t = boardTask('cb.30');
  assert.notEqual(t.state, 'planned');
  assert.equal(t.start, null, 'a started task has no Start line');
  assert.doesNotMatch(t.stage, /planned|queued/);
  assert.equal(t.sessions.find((s) => s.id === 'cb.30.author')!.waiting, 'waiting to start: 1 GiB of memory is available, below the 4 GiB threshold (resources.min-available)');
});

test('a launch that waits is not in the queue, and a direct start does not look at who waits', () => {
  assert.equal(boardTask('cb.30').queue.place, null);
  assert.throws(() => moveTask(c, 'cb.30', { at: 'last' }), /cb\.30 has started/);
  // cb.30's launch waits still. With room for one more session, the gate lets any task's start have it.
  task('cb.32', 'started-directly');
  const running = launchGate(db, q.task(db, 'cb.32')!).sessions;
  setPref(db, { layer: 'client', scope: 'acme' }, 'resources.max-sessions', String(running + 1));
  writeFileSync(join(dir, 'meminfo'), meminfo({ available: 30 }));
  assert.equal(launchGate(db, q.task(db, 'cb.32')!).ok, true);
  run(db, "DELETE FROM prefs WHERE key = 'resources.max-sessions'");
});

test('status and the board give the same order, the same stacks, the same places, and the same next task', () => {
  task('cb.50', 'fifty');
  task('cb.51', 'fifty-one');
  addAfter(db, 'cb.51', 'cb.50');
  addAfter(db, 'cb.51', 'cb.43');
  moveTask(c, 'cb.51', { at: 'first' });
  const board = buildBoard(c);
  const stream = board.streams.find((x) => x.id === 'cb')!;
  const text = statusText(c);
  assert.deepEqual([...text.matchAll(/▸ (cb\.\d+)/g)].map((m) => m[1]), stream.tasks);
  assert.deepEqual(stream.groups.find((g) => g.includes('cb.50')), ['cb.51', 'cb.50']);
  // Each stack's rows, from the mark at the left of each task.
  const drawn: string[][] = [];
  for (const m of text.matchAll(/^ {2}(?:([┌├└]) )?▸ (cb\.\d+)/gm)) {
    if (!m[1] || m[1] === '┌') drawn.push([]);
    drawn.at(-1)!.push(m[2]!);
  }
  assert.deepEqual(drawn, stream.groups);
  assert.match(text, new RegExp(`\n {2}Queue {5}${stream.queue!.replace(/[.\[\]()]/g, '\\$&')}\n`));
  assert.match(stream.queue!, /next to start: cb\.50/);
  for (const t of board.tasks) {
    const block = text.slice(text.indexOf(`▸ ${t.id} `)).split(/\n.*▸ /)[0]!;
    assert.equal(/ Queue {3}(.*)/.exec(block)?.[1] ?? null, t.queue.place, t.id);
    assert.equal(/ Needs {3}(.*)/.exec(block)?.[1] ?? null, t.queue.needs, t.id);
  }
  assert.equal(board.tasks.find((t) => t.id === 'cb.51')!.queue.needs, /in another stack/.test(text) ? 'cb.43, in another stack' : 'cb.43');
});

test('another workspace\'s task is said only as one', () => {
  run(db, 'INSERT INTO clients (name, fake_profile) VALUES (?, ?)', 'globex', dir);
  run(db, 'INSERT INTO initiatives (id, name, client, goal, created_at) VALUES (?, ?, ?, ?, ?)', 'gx', 'Hush', 'globex', '', now());
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES ('gx.1', 'gx', ?, 'hush', 'main', 'hush', ?)", repo, now());
  addAfter(db, 'cb.40', 'gx.1');
  const mine = buildBoard(c, { client: 'acme' });
  assert.equal(mine.tasks.find((t) => t.id === 'cb.40')!.queue.needs, 'a task of another workspace');
  assert.doesNotMatch((JSON.stringify(mine) + statusText(c, { client: 'acme' })).replaceAll(dir, ''), /gx\.1|hush/i);
  assert.equal(boardTask('cb.40').queue.needs, 'gx.1, of initiative gx');
});

test('a wait on a task whose ID begins "ready." or "held." is not read as a state: status and the board agree', () => {
  for (const id of ['other', 'ready', 'held']) {
    run(db, 'INSERT INTO initiatives (id, name, client, goal, created_at) VALUES (?, ?, ?, ?, ?)', id, id, 'acme', '', now());
    run(db, 'INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', `${id}.1`, id, repo, `${id}-1`, 'main', id, now());
  }
  run(db, 'INSERT INTO initiatives (id, name, client, goal, created_at) VALUES (?, ?, ?, ?, ?)', 'nx', 'nx', 'acme', '', now());
  for (const n of [1, 2, 3]) run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES (?, 'nx', ?, ?, 'main', ?, ?)", `nx.${n}`, repo, `nx-${n}`, `nx ${n}`, now());
  addAfter(db, 'nx.1', 'other.1');
  addAfter(db, 'nx.1', 'ready.1');
  addAfter(db, 'nx.2', 'other.1');
  addAfter(db, 'nx.2', 'held.1');
  const board = buildBoard(c);
  const stream = board.streams.find((x) => x.id === 'nx')!;
  assert.deepEqual(board.tasks.filter((t) => t.initiative === 'nx').map((t) => t.word), ['queued', 'queued', 'ready']);
  assert.match(stream.queue!, /next to start: nx\.3 /);
  assert.ok(statusText(c).includes(`\n  Queue     ${stream.queue}\n`));
});
