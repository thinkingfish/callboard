// The board reads each task's review thread at most once per build, and not
// at all while no round file changed; it never starts git or the bridge to
// read one. A round written a moment ago is read once per build or watcher
// pass, as is a thread read through the bridge's command. Anything a
// task's snapshot depends on (a round, a submission, a database row written
// here or by another connection, the task's row) still shows at once, and
// so does a moved branch head.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openDb, now, type DB } from '../src/db.ts';
import { type HandoffRow, one, q, run } from '../src/store.ts';
import { deliveryEvidence, taskSnapshot, tick, type Ctx } from '../src/engine.ts';
import { buildBoard } from '../src/board.ts';
import type { TmuxAdapter } from '../src/adapters/tmux.ts';
import { tempDir, type Cleanup } from './helpers.ts';
import { countReads, settle } from './thread-reads.ts';

const INSTALL = resolve(import.meta.dirname, '../bridge/install.sh');
const TASKS = 8;
const ROUNDS = 16;

interface World { c: Ctx; db: DB; home: string; repo: string; head: string; git: (...a: string[]) => string; round: (task: number, n: number, verdict?: string | null, reviewer?: boolean) => void }

/** TASKS pair tasks in one repository, each with a thread of ROUNDS rounds written as the bridge writes them. */
function world(t: Cleanup): World {
  const home = tempDir(t);
  // A watcher pass (tick) keeps its spool and scratch in this home.
  process.env['CALLBOARD_HOME'] = home;
  const repo = join(home, 'repo');
  mkdirSync(repo);
  const g = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@example.invalid');
  g('config', 'user.name', 'T');
  g('commit', '-q', '--allow-empty', '-m', 'init');
  execFileSync('bash', [INSTALL], { cwd: repo, stdio: 'pipe' });
  const head = g('rev-parse', 'HEAD');
  const db = openDb(join(home, 'callboard.db'));
  const adapter = { name: 'tmux', inspect: () => null, status: () => null, attachCommand: (r: string) => `attach ${r}`, sessions: () => new Map() } as unknown as TmuxAdapter;
  const c: Ctx = { db, adapter, out: () => {} };
  run(db, "INSERT INTO clients (name) VALUES ('acme')");
  run(db, "INSERT INTO initiatives (id, name, client, goal, created_at) VALUES ('demo', 'Demo', 'acme', 'g', ?)", now());
  run(db, 'INSERT INTO repos (initiative_id, path) VALUES (?, ?)', 'demo', repo);
  const round = (i: number, n: number, verdict: string | null = 'findings', reviewer = n % 2 === 1) => {
    const dir = join(repo, '.git', 'review-feedback', 'threads', `feat-t${i}`);
    mkdirSync(dir, { recursive: true });
    const agent = reviewer ? 'codex-reviewer' : 'claude-author';
    writeFileSync(join(dir, `${String(n).padStart(3, '0')}-${agent}-${head.slice(0, 7)}.md`), [
      '---', `round:       ${n}`, `agent:       ${agent}`, `role:        ${reviewer ? 'reviewer' : 'author'}`,
      ...(reviewer && verdict ? [`verdict:     ${verdict}`] : []), `branch:      feat/t${i}`, 'base:        main', `commit:      ${head}`,
      `merge_base:  ${head}`, ...(n > 1 ? [`replies_to:  ${n - 1}`] : []), 'written:     2026-12-01T10:00:00+0000', '---', '',
      `Round ${n} of task ${i}.\n\n${'A long line of review text. '.repeat(40)}`, '',
    ].join('\n'));
  };
  for (let i = 1; i <= TASKS; i++) {
    // A cap above any thread here, so no task waits on one.
    run(db, 'INSERT INTO tasks (id, initiative_id, repo, branch, base, title, cap, created_at) VALUES (?, ?, ?, ?, ?, ?, 100, ?)', `demo.${i}`, 'demo', repo, `feat/t${i}`, 'main', `Task ${i}`, now());
    for (const [role, agent] of [['author', 'claude-author'], ['reviewer', 'codex-reviewer']] as const) {
      run(db, `INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status) VALUES (?, ?, ?, 'fake', ?, ?, '/p', 'external')`,
        `demo.${i}.${role}`, `demo.${i}`, role, repo, agent);
    }
    for (let n = 1; n <= ROUNDS; n++) round(i, n);
  }
  settle(repo);
  return { c, db, home, repo, head, git: g, round };
}

const threadSpawns = (calls: string[][]) => calls.filter((a) => a.includes('review-feedback') || a.includes('--git-common-dir'));
const snap = (w: World, i: number) => taskSnapshot(w.c, q.task(w.db, `demo.${i}`)!);

test('a board build reads each thread once, and a build with nothing changed reads none and starts no git for one', (t) => {
  const w = world(t);
  const reads = countReads(t);
  const t0 = performance.now();
  const first = buildBoard(w.c);
  const cold = performance.now() - t0;
  assert.equal(first.tasks.length, TASKS);
  // Git is asked once for the repository's common dir, where the bridge keeps its store; no thread is read through it.
  assert.deepEqual(threadSpawns(reads.gitCalls()), [['rev-parse', '--path-format=absolute', '--git-common-dir']]);
  // Every caller in the build (attention, the task's view, idle turns, sessions' ends) shares one read.
  assert.equal(reads.roundFiles(), TASKS * ROUNDS, 'each round file is read once in the build');
  assert.equal(new Set(reads.roundFileReads()).size, TASKS * ROUNDS);

  reads.reset();
  const t1 = performance.now();
  const second = buildBoard(w.c);
  const warm = performance.now() - t1;
  assert.equal(reads.roundFiles(), 0, 'nothing changed: no round file is read');
  assert.deepEqual(threadSpawns(reads.gitCalls()), []);
  // The same tasks and attention (the health line reads the machine's memory, which moves on its own).
  assert.deepEqual({ tasks: second.tasks, attention: second.attention }, { tasks: first.tasks, attention: first.attention });
  t.diagnostic(`board of ${TASKS} tasks x ${ROUNDS} rounds: first build ${cold.toFixed(0)} ms, unchanged ${warm.toFixed(0)} ms`);

  // A new round on one thread: that thread alone is read again, once.
  w.round(3, ROUNDS + 1);
  settle(w.repo);
  reads.reset();
  buildBoard(w.c);
  assert.equal(reads.roundFiles(), ROUNDS + 1, 'only the changed thread is read');
  assert.ok(reads.roundFileReads().every((p) => p.includes('/feat-t3/')));
  assert.deepEqual(threadSpawns(reads.gitCalls()), []);
  assert.equal(snap(w, 3).rounds.length, ROUNDS + 1);
  assert.equal(snap(w, 4).rounds.length, ROUNDS);
});

test('a task\'s snapshot shows each change it depends on at once', (t) => {
  const w = world(t);
  const before = snap(w, 1);
  assert.equal(before.rounds.length, ROUNDS);
  assert.equal(before.prediction.next, 'reviewer');

  // A caller changing its copy changes nobody else's.
  before.rounds.pop();
  before.parts.length = 0;
  assert.equal(snap(w, 1).rounds.length, ROUNDS);
  assert.equal(snap(w, 1).parts.length, 2);

  // A new round moves the turn, and the next moves it back.
  w.round(1, ROUNDS + 1);
  assert.equal(snap(w, 1).rounds.length, ROUNDS + 1);
  assert.equal(snap(w, 1).prediction.next, 'author');
  w.round(1, ROUNDS + 2);
  assert.equal(snap(w, 1).prediction.next, 'reviewer');

  // A new submission, written on this connection.
  run(w.db, "INSERT INTO submissions (task_id, revision, commit_sha, inputs_json, rounds_before, created_at) VALUES ('demo.1', 'HEAD', ?, '[]', ?, ?)", w.head, ROUNDS + 2, now());
  assert.equal(snap(w, 1).submissions.length, 1);

  // Rows another connection commits (the watcher's, as the console sees them): the developer's verdict on a round
  // written without one, then a question.
  const other = openDb(join(w.home, 'callboard.db'));
  t.after(() => other.close());
  w.round(1, ROUNDS + 3, null);
  settle(w.repo);
  assert.equal(snap(w, 1).rounds.at(-1)!.verdict, null);
  assert.equal(snap(w, 1).prediction.next, 'waiting-on-yao');
  run(other, "INSERT INTO verdict_overrides (task_id, n, verdict, at) VALUES ('demo.1', ?, 'findings', ?)", ROUNDS + 3, now());
  assert.equal(snap(w, 1).rounds.at(-1)!.verdict, 'findings');
  assert.equal(snap(w, 1).prediction.next, 'author');
  run(other, "INSERT INTO questions (task_id, text, status, created_at) VALUES ('demo.1', 'Which way?', 'open', ?)", now());
  assert.equal(snap(w, 1).prediction.next, 'waiting-on-yao');

  // The task's row as the caller passed it: a lower round cap.
  const row = q.task(w.db, 'demo.2')!;
  const capped = taskSnapshot(w.c, { ...row, cap: 2 });
  assert.deepEqual(capped.cap, { cap: 2, from: 'task' });
  assert.notDeepEqual(taskSnapshot(w.c, row).cap, capped.cap);
});

test('a round written a moment ago is read once by a build or a watcher pass, and a format read through the command once too', (t) => {
  const w = world(t);
  buildBoard(w.c);
  const reads = countReads(t);

  // Fresh, the new file's stamp cannot be kept past the build, but every caller in it shares one read.
  w.round(3, ROUNDS + 1);
  buildBoard(w.c);
  assert.equal(reads.roundFiles(), ROUNDS + 1, 'the build reads the fresh thread once');
  assert.ok(reads.roundFileReads().every((p) => p.includes('/feat-t3/')));
  reads.reset();
  buildBoard(w.c);
  assert.equal(reads.roundFiles(), ROUNDS + 1, 'the next build reads it again, once');
  reads.reset();
  tick(w.c);
  assert.equal(reads.roundFiles(), ROUNDS + 1, 'a watcher pass reads it once');
  assert.ok(reads.roundFileReads().every((p) => p.includes('/feat-t3/')));

  // Settled, it is kept again.
  settle(w.repo);
  buildBoard(w.c);
  reads.reset();
  buildBoard(w.c);
  tick(w.c);
  assert.equal(reads.roundFiles(), 0);

  // A format Callboard does not read directly: one bridge command per thread per build or pass.
  writeFileSync(join(w.repo, '.git', 'review-feedback', 'VERSION'), '4\n');
  reads.reset();
  buildBoard(w.c);
  const commands = () => reads.gitCalls().filter((a) => a.includes('review-feedback') && a.includes('--all'));
  assert.equal(commands().length, TASKS, 'each thread through the command once in the build');
  reads.reset();
  tick(w.c);
  assert.equal(commands().length, TASKS, 'and once in the pass');
});

test('a moved branch head shows on a warm board, with no thread read again', (t) => {
  const w = world(t);
  // demo.9 waits for demo.1, which submitted a commit on its branch that main does not hold yet.
  const work = w.git('commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'the work of demo.1');
  w.git('update-ref', 'refs/heads/feat/t1', work);
  run(w.db, "INSERT INTO submissions (task_id, revision, commit_sha, inputs_json, rounds_before, created_at) VALUES ('demo.1', 'HEAD', ?, '[]', ?, ?)", work, ROUNDS, now());
  run(w.db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES ('demo.9', 'demo', ?, 'feat/t9', 'main', 'Task 9', ?)", w.repo, now());
  run(w.db, "INSERT INTO task_after (task_id, after, at) VALUES ('demo.9', 'demo.1', ?)", now());
  const ready = () => buildBoard(w.c).attention.some((a) => a.key === 'ready:demo.9');
  assert.equal(ready(), false, 'demo.1 has not merged');
  assert.equal(ready(), false);
  const reads = countReads(t);

  // Only main moves: demo.1's work is in it now.
  w.git('update-ref', 'refs/heads/main', work);
  assert.equal(ready(), true, 'demo.1 merged into main');

  // Only demo.1's branch head moves, to a commit main does not hold.
  const more = w.git('commit-tree', 'HEAD^{tree}', '-p', work, '-m', 'more work');
  w.git('update-ref', 'refs/heads/feat/t1', more);
  assert.equal(ready(), false, 'demo.1 has work main does not hold');
  assert.equal(reads.roundFiles(), 0, 'no thread is read again for a moved head');
});

test('a handoff made after a round abandoned under its claim is acknowledged only by a round signed after it', (t) => {
  const w = world(t);
  // demo.1: the author's round 16 abandoned under its claim, the reviewer's round 17 published; the author then submits.
  const dir = join(w.repo, '.git', 'review-feedback', 'threads', 'feat-t1');
  writeFileSync(join(dir, readdirSync(dir).find((f) => f.startsWith('016-'))!), '---\nround:       16\n');
  writeFileSync(join(dir, '.claim-016'), '');
  w.round(1, ROUNDS + 1);
  settle(w.repo);
  const published = snap(w, 1).rounds;
  assert.deepEqual([published.length, published.at(-1)!.n], [ROUNDS, ROUNDS + 1], '16 published rounds, the last numbered 17');
  run(w.db, "INSERT INTO submissions (task_id, revision, commit_sha, inputs_json, rounds_before, created_at) VALUES ('demo.1', 'HEAD', ?, '[]', ?, ?)", w.head, published.length, now());
  // Delivery on, so the pass makes the handoff (it cannot send one: no session runs).
  run(w.db, "UPDATE initiatives SET delivery = 1 WHERE id = 'demo'");
  tick(w.c);
  const h = one<HandoffRow>(w.db, "SELECT * FROM handoffs WHERE task_id = 'demo.1' AND to_participant = 'demo.1.reviewer' ORDER BY id DESC LIMIT 1");
  assert.ok(h, 'the re-review handoff');
  assert.equal(h.base_round, ROUNDS + 1, 'the highest round number signed, not the thread\'s length');
  const reviewer = q.participant(w.db, 'demo.1.reviewer')!;
  assert.equal(deliveryEvidence(w.c, h, reviewer, snap(w, 1).rounds), null, 'round 17, signed before the handoff, is not an answer to it');

  // The reviewer's next round is.
  w.round(1, ROUNDS + 2, 'converged', true);
  assert.equal(deliveryEvidence(w.c, h, reviewer, snap(w, 1).rounds), `acted on: codex-reviewer signed round ${ROUNDS + 2}`);
});

test('a solo task\'s snapshot reads no review store, so one that cannot be read does not stop it', { skip: process.getuid?.() === 0 && 'root reads any file' }, (t) => {
  const w = world(t);
  run(w.db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES ('demo.9', 'demo', ?, 'chore', 'main', 'A chore', ?)", w.repo, now());
  run(w.db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status) VALUES ('demo.9.worker', 'demo.9', 'worker', 'fake', ?, 'claude-worker', '/p', 'external')", w.repo);
  const solo = () => taskSnapshot(w.c, q.task(w.db, 'demo.9')!);
  assert.equal(solo().solo, true);
  const version = join(w.repo, '.git', 'review-feedback', 'VERSION');
  chmodSync(version, 0o000);
  try {
    assert.equal(solo().solo, true, 'warm');
    run(w.db, "UPDATE tasks SET title = 'A chore, renamed' WHERE id = 'demo.9'");
    assert.equal(solo().solo, true, 'taken again');
    assert.throws(() => snap(w, 1), /EACCES/, 'a pair task still fails on its unreadable store');
  } finally {
    chmodSync(version, 0o644);
  }
});
