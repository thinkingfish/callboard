// The test queue (callboard tests): the order waiting runs start in, with a
// run moved to the head of it, which every waiter computes alike; what a run
// has left; which task a run's directory belongs to; and moving a run first.
// The runs here are files the test writes, for processes it starts; the
// runner's own part is in test/runner.test.ts.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, now } from '../src/db.ts';
import { run } from '../src/store.ts';
import { FIRST_TTL_MS, ORDER_FORMAT, firstFor, goesBefore, inOrder, usualTook, waitForNew, type FirstRequest, type Placed } from '../src/core/testqueue.ts';
import { moveFirst, readQueueFiles, testQueueView, testsText } from '../src/testqueue.ts';
import { announce, queue, type Waiter } from './admission.ts';
import { tempDir } from './helpers.ts';

const T0 = 1_000_000_000;
const w = (pid: number, arrived: number, more: Partial<Waiter> = {}): Waiter => ({ pid, arrived, e2e: true, e2eRuns: 2, format: ORDER_FORMAT, cwd: `/w/${pid}`, ...more });

test('a run moved first goes ahead of earlier waiters; the one moved later goes first; an older runner\'s ticket is never moved', () => {
  const a = w(1, T0);
  const b = w(2, T0 + 1);
  const c = w(3, T0 + 2);
  const old: Waiter = { pid: 4, arrived: T0 + 3 };
  assert.deepEqual(inOrder([c, b, a], [], T0).map((x) => x.pid), [1, 2, 3], 'first come, first served');
  const reqs: FirstRequest[] = [{ key: 'pid-3', at: T0 + 10, by: 'developer', pid: 3 }];
  assert.deepEqual(inOrder([a, b, c], reqs, T0).map((x) => x.pid), [3, 1, 2]);
  reqs.push({ key: 'task-demo.2', at: T0 + 20, by: 'claude-lead', task: 'demo.2', dirs: ['/w/2'] });
  assert.deepEqual(inOrder([a, b, c], reqs, T0).map((x) => x.pid), [2, 3, 1], 'the later request goes to the head');
  assert.equal(firstFor(old, [{ key: 'pid-4', at: T0, by: 'developer', pid: 4 }], T0), null, 'an older runner does not read requests');
  assert.ok(goesBefore(a, old, [{ key: 'pid-4', at: T0, by: 'developer', pid: 4 }], T0), 'so it keeps its place by arrival');
  const stale: FirstRequest = { key: 'task-demo.2', at: T0, by: 'developer', task: 'demo.2', dirs: ['/w/2'] };
  assert.equal(firstFor(b, [stale], T0 + FIRST_TTL_MS + 1), null, 'a task\'s request no run took in a day is ignored');
});

test('every waiter agrees on one head, whatever is moved first, so none waits on another forever', () => {
  // Seeded: arrivals, kinds, older runners, and requests by pid and by task.
  let seed = 7;
  const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
  for (let round = 0; round < 300; round++) {
    const ws: Waiter[] = Array.from({ length: 2 + rnd(6) }, (_, i) => w(10 + i, T0 + rnd(5), rnd(5) === 0 ? { format: undefined, cwd: undefined } : { cwd: `/w/${rnd(3)}` }));
    const reqs: FirstRequest[] = Array.from({ length: rnd(4) }, (_, i) => rnd(2)
      ? { key: `pid-${10 + rnd(ws.length)}`, at: T0 + rnd(4) + i, by: 'developer', pid: 10 + rnd(ws.length) }
      : { key: `task-t${i}`, at: T0 + rnd(4) + i, by: 'developer', task: `t${i}`, dirs: [`/w/${rnd(3)}`] });
    const heads = ws.filter((me) => queue(me, ws, [], reqs, T0).ahead === 0);
    assert.equal(heads.length, 1, `round ${round}: exactly one waiter is at the head`);
    assert.equal(heads[0]!.pid, inOrder(ws, reqs, T0)[0]!.pid, 'and it is the one callboard tests lists first');
  }
});

test('a run\'s time left is from the usual time of recent runs of its size; a new full run waits on the end-to-end limit', () => {
  const h = [{ took: 100, cost: 8 }, { took: 900, cost: 8 }, { took: 1200, cost: 8 }, { took: 50, cost: 0.5 }, { took: 1000, cost: 8 }];
  assert.equal(usualTook(h, 8), 950, 'median of 100, 900, 1200, 1000');
  assert.equal(usualTook(h, 2), null, 'no run of its size yet');
  assert.equal(waitForNew([], [], 2), 0, 'an idle queue: no wait');
  assert.equal(waitForNew([300], [], 2), 0, 'a place is free');
  assert.equal(waitForNew([300, 500], [], 2), 300, 'the first of two to end');
  assert.equal(waitForNew([300, 500], [1000], 2), 500, 'the waiter ahead takes the first place to free');
  assert.equal(waitForNew([300, 500, 700], [], 2), 500, 'three in progress under a limit of two: two must end');
  assert.equal(waitForNew([300], [null], 2), null, 'unknown');
});

/** A process to stand for a run: alive until the test ends. */
function proc(t: TestContext): number {
  const p = spawn('sleep', ['300'], { stdio: 'ignore' });
  t.after(() => p.kill('SIGKILL'));
  return p.pid!;
}

function world(t: TestContext) {
  const dir = tempDir(t);
  const q = join(dir, 'queue');
  mkdirSync(q);
  const wt = (name: string) => {
    mkdirSync(join(dir, name));
    return realpathSync(join(dir, name));
  };
  const db = openDb(join(dir, 'callboard.db'));
  t.after(() => db.close());
  run(db, 'INSERT INTO clients (name) VALUES (?), (?)', 'acme', 'globex');
  run(db, 'INSERT INTO initiatives (id, name, client, goal, created_at) VALUES (?, ?, ?, ?, ?), (?, ?, ?, ?, ?)', 'demo', 'Demo', 'acme', 'g', now(), 'side', 'Side', 'globex', 'g', now());
  const task = (id: string, ini: string, branch: string) =>
    run(db, 'INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', id, ini, dir, branch, 'main', `title ${id}`, now());
  const part = (task: string, role: string, worktree: string) =>
    run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status) VALUES (?, ?, ?, 'fake', ?, ?, '', 'running')", `${task}.${role}`, task, role, worktree, `fake-${role}`);
  const author = wt('queue-view-author');
  const reviewer = wt('queue-view-review');
  const other = wt('other-author');
  task('demo.1', 'demo', 'queue-view');
  part('demo.1', 'author', author);
  part('demo.1', 'reviewer', reviewer);
  task('side.1', 'side', 'other-work');
  part('side.1', 'author', other);
  task('demo.2', 'demo', 'idle-task');
  part('demo.2', 'author', wt('idle-author'));
  const put = (name: string, body: object) => writeFileSync(join(q, name), JSON.stringify(body));
  return { dir, q, db, author, reviewer, other, put };
}

test('callboard tests lists runs by task, author\'s and reviewer\'s worktrees alike; a client sees other clients\' runs as counts', async (t) => {
  const { q, db, author, reviewer, other, put } = world(t);
  const [r1, w1, w2, w3] = [proc(t), proc(t), proc(t), proc(t)];
  const nowMs = Date.now();
  put(`callboard-test-run-${r1}.lock`, { pid: r1, started: nowMs - 120_000, arrived: nowMs - 600_000, cost: 8, e2e: true, cwd: reviewer, commit: 'abcdef1234567', named: 0 });
  put(`callboard-test-wait-${w1}.ticket`, { pid: w1, arrived: nowMs - 300_000, e2e: true, e2eRuns: 2, format: ORDER_FORMAT, cwd: other, cost: 8, named: 0 });
  put(`callboard-test-wait-${w2}.ticket`, { pid: w2, arrived: nowMs - 200_000, e2e: true, e2eRuns: 2, format: ORDER_FORMAT, cwd: author, cost: 2, named: 2 });
  writeFileSync(join(q, `callboard-test-wait-${w2}.why`), JSON.stringify({ at: nowMs, why: 'CPU 13.0 of 16 cores busy, 1 run in progress, 1 earlier run waiting first' }));
  put(`callboard-test-wait-${w3}.ticket`, { pid: w3, arrived: nowMs - 100_000, e2e: false, e2eRuns: 2, format: ORDER_FORMAT, cwd: '/nowhere/known', cost: 4, named: 0 });
  put('callboard-test-wait-999999999.ticket', { pid: 999_999_999, arrived: nowMs, format: ORDER_FORMAT }); // its run is gone
  writeFileSync(join(q, 'callboard-test-runs.log'), `${new Date().toISOString()} finished pid=1 took=900s cost=8 baseline=alone\n`);
  const stop = await announce(q, { cwd: author, commit: 'fedcba9876543', named: 1, e2e: true });
  t.after(stop);

  const v = testQueueView(db, { dir: q });
  assert.deepEqual(v.runs.map((r) => [r.state, r.position, r.task, r.role]), [
    ['running', null, 'demo.1', 'reviewer'],
    ['waiting', 1, 'side.1', 'author'],
    ['waiting', 2, 'demo.1', 'author'],
    ['waiting', 3, null, null],
    ['quick', null, 'demo.1', 'author'],
  ], 'running first, then waiting in order, then quick checks; the dead waiter is left out');
  const running = v.runs[0]!;
  assert.equal(running.usualMs, 900_000);
  assert.ok(running.leftMs! > 770_000 && running.leftMs! <= 780_000, `about 13 min left of 15: ${running.leftMs}`);
  assert.equal(running.waitedMs, 480_000);
  assert.equal(v.runs[2]!.kind, '2 files named');
  assert.equal(v.runs[2]!.why, 'CPU 13.0 of 16 cores busy, 1 run in progress, 1 earlier run waiting first');
  assert.equal(v.runs[3]!.kind, 'full suite, unit files only');
  assert.equal(v.runs[3]!.dir, '/nowhere/known');
  assert.equal(v.runs[4]!.kind, 'quick check, with end-to-end files');
  // Two places, one taken by a run with 13 min left. The first waiter takes the free one for 15 min; the second
  // (a size no run had yet: counted as a full run) the next, at 13 min; a new run gets the first's, at 15 min.
  // The unit-only waiter does not count: it starts beside anything.
  assert.equal(v.newWaitMs, 900_000);
  const text = testsText(v);
  assert.match(text, /pid \d+ {2}demo\.1 title demo\.1 \(reviewer\): full suite at abcdef1234, running 2m, about 13m left \(usually 15m\); waited 8m/);
  assert.match(text, /2\. pid \d+ {2}demo\.1 title demo\.1 \(author\): 2 files named, waiting 3m\n {7}why: CPU 13\.0 of 16 cores busy/);
  assert.match(text, /Outside the queue \(quick checks start at once\):\n {2}pid \d+ {2}demo\.1 title demo\.1 \(author\): quick check, with end-to-end files at fedcba9876/);

  const acme = testQueueView(db, { dir: q, client: 'acme' });
  assert.deepEqual(acme.runs.map((r) => r.task), ['demo.1', 'demo.1', 'demo.1'], "only the client's own tasks' runs");
  assert.deepEqual(acme.others, { running: 0, waiting: 2, quick: 0 }, "another client's run, and a run of no task, as counts");
  assert.match(testsText(acme), /other clients' runs or runs of no task: 0 running, 2 waiting/);
  stop();
  assert.ok(!testQueueView(db, { dir: q }).runs.some((r) => r.state === 'quick'), 'a quick check that ends disappears');
});

test('tests first moves a waiting run, or a task\'s next run, to the head, and says who moved it; --undo puts it back', (t) => {
  const { q, db, author, other, put } = world(t);
  const [w1, w2, w3] = [proc(t), proc(t), proc(t)];
  const nowMs = Date.now();
  put(`callboard-test-wait-${w1}.ticket`, { pid: w1, arrived: nowMs - 300_000, e2e: true, e2eRuns: 2, format: ORDER_FORMAT, cwd: other, cost: 8, named: 0 });
  put(`callboard-test-wait-${w2}.ticket`, { pid: w2, arrived: nowMs - 200_000, e2e: true, e2eRuns: 2, cwd: other, cost: 8 }); // an older runner's
  put(`callboard-test-wait-${w3}.ticket`, { pid: w3, arrived: nowMs - 100_000, e2e: true, e2eRuns: 2, format: ORDER_FORMAT, cwd: author, cost: 8, named: 0 });
  const order = () => testQueueView(db, { dir: q }).runs.map((r) => r.pid);
  assert.deepEqual(order(), [w1, w2, w3]);

  assert.match(moveFirst(db, 'demo.1', 'claude-lead', { dir: q }), new RegExp(`demo\\.1's waiting run \\(pid ${w3}\\) moved to the head`));
  assert.deepEqual(order(), [w3, w1, w2]);
  const moved = testQueueView(db, { dir: q }).runs[0]!;
  assert.equal(moved.first?.by, 'claude-lead');
  assert.match(testsText(testQueueView(db, { dir: q })), /1\. pid \d+ {2}demo\.1 .*; moved first by claude-lead 0s ago/);
  assert.throws(() => moveFirst(db, String(w2), 'developer', { dir: q }), /older test runner/, "an older runner's run cannot be moved: it would not agree");
  assert.throws(() => moveFirst(db, '999999999', 'developer', { dir: q }), /no test run with pid 999999999 is waiting/);
  assert.throws(() => moveFirst(db, 'nope.1', 'developer', { dir: q }), /no task nope\.1/);

  assert.match(moveFirst(db, String(w1), 'developer', { dir: q }), /moved to the head of the test queue/);
  assert.deepEqual(order(), [w1, w3, w2], 'the run moved later goes first');
  assert.match(moveFirst(db, String(w1), 'developer', { undo: true, dir: q }), /goes back to its place/);
  assert.deepEqual(order(), [w3, w1, w2]);
  assert.match(moveFirst(db, 'demo.1', 'developer', { undo: true, dir: q }), /go back to their places/);
  assert.deepEqual(order(), [w1, w2, w3]);

  // A task with no run waiting: its next run goes first.
  assert.match(moveFirst(db, 'demo.2', 'developer', { dir: q }), /demo\.2's next test run goes to the head of the queue when it starts waiting/);
  const v = testQueueView(db, { dir: q });
  assert.deepEqual(v.pending.map((p) => [p.task, p.by]), [['demo.2', 'developer']]);
  assert.match(testsText(v), /Next runs moved first \(no run of theirs waits yet\):\n {2}demo\.2 title demo\.2: by the developer/);
  assert.deepEqual(readQueueFiles(q).requests.map((r) => r.key), ['task-demo.2']);
  assert.ok(existsSync(join(q, 'callboard-test-first-task-demo.2.json')));
  assert.deepEqual(readdirSync(q).filter((n) => n.endsWith('.tmp')), [], 'written whole');
});
