// The board reads each task's review thread at most once per build, and not
// at all while no round file changed; it never starts git or the bridge to
// read one. Anything a task's snapshot depends on (a round, a submission,
// a database row written here or by another connection, the task's row)
// still shows at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openDb, now, type DB } from '../src/db.ts';
import { q, run } from '../src/store.ts';
import { taskSnapshot, type Ctx } from '../src/engine.ts';
import { buildBoard } from '../src/board.ts';
import type { TmuxAdapter } from '../src/adapters/tmux.ts';
import { tempDir, type Cleanup } from './helpers.ts';
import { countReads, settle } from './thread-reads.ts';

const INSTALL = resolve(import.meta.dirname, '../bridge/install.sh');
const TASKS = 8;
const ROUNDS = 16;

interface World { c: Ctx; db: DB; home: string; repo: string; head: string; round: (task: number, n: number, verdict?: string | null) => void }

/** TASKS pair tasks in one repository, each with a thread of ROUNDS rounds written as the bridge writes them. */
function world(t: Cleanup): World {
  const home = tempDir(t);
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
  const round = (i: number, n: number, verdict: string | null = 'findings') => {
    const reviewer = n % 2 === 1;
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
  return { c, db, home, repo, head, round };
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
