// The test queue (callboard tests): the order waiting runs start in, with a
// run moved to the head of it, which every waiter computes alike; what a run
// has left; which task a run's directory belongs to; and moving a run first.
// The runs here are files the test writes, for processes it starts; the
// runner's own part is in test/runner.test.ts.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, now } from '../src/db.ts';
import { run } from '../src/store.ts';
import { FIRST_TTL_MS, ORDER_FORMAT, arrivedBefore, firstFor, inOrder, parseRequest, placeOf, usualTook, waitForNew, type FirstRequest } from '../src/core/testqueue.ts';
import { moveFirst, readQueueFiles, testQueueView, testsText } from '../src/testqueue.ts';
import { announce, queue, type Waiter } from './admission.ts';
import { tempDir } from './helpers.ts';

const T0 = 1_000_000_000;
const w = (pid: number, arrived: number, more: Partial<Waiter> = {}): Waiter => ({ pid, arrived, e2e: true, e2eRuns: 2, format: ORDER_FORMAT, cwd: `/w/${pid}`, ...more });

test('a run moved first goes ahead of earlier waiters; the one moved later goes first; an older runner\'s ticket is never moved', () => {
  const a = w(1, T0);
  const b = w(2, T0 + 1);
  const c = w(3, T0 + 2);
  assert.deepEqual(inOrder([c, b, a], [], T0).map((x) => x.pid), [1, 2, 3], 'first come, first served');
  const reqs: FirstRequest[] = [{ key: 'pid-3', at: T0 + 10, by: 'developer', pid: 3 }];
  assert.deepEqual(inOrder([a, b, c], reqs, T0).map((x) => x.pid), [3, 1, 2]);
  reqs.push({ key: 'task-demo.2', at: T0 + 20, by: 'claude-lead', task: 'demo.2', dirs: ['/w/2'] });
  assert.deepEqual(inOrder([a, b, c], reqs, T0).map((x) => x.pid), [2, 3, 1], 'the later request goes to the head');
  const old: Waiter = { pid: 4, arrived: T0 + 3 };
  assert.equal(firstFor(old, [{ key: 'pid-4', at: T0, by: 'developer', pid: 4 }], T0), null, 'an older runner does not read requests');
  const stale: FirstRequest = { key: 'task-demo.2', at: T0, by: 'developer', task: 'demo.2', dirs: ['/w/2'] };
  assert.equal(firstFor(b, [stale], T0 + FIRST_TTL_MS + 1), null, 'a task\'s request no run took in a day is ignored');
});

test('no move crosses an older runner\'s waiter, which counts ahead of it exactly the runs that arrived before it', () => {
  const early: Waiter = { pid: 9, arrived: T0 - 1 }; // an older runner, waiting since before the rest
  const late: Waiter = { pid: 8, arrived: T0 + 3 }; // an older runner, waiting since after them
  const [a, b, c, d] = [w(1, T0), w(2, T0 + 1), w(3, T0 + 2), w(5, T0 + 4)];
  const moveC: FirstRequest[] = [{ key: 'pid-3', at: T0 + 10, by: 'developer', pid: 3 }];
  assert.deepEqual(inOrder([a, b, c, early], moveC, T0).map((x) => x.pid), [9, 3, 1, 2], 'the run moved goes first behind the older runner\'s, which arrived first');
  assert.equal(queue(early, [a, b, c, early], [], moveC, T0).ahead, 0);
  assert.equal(queue(c, [a, b, c, early], [], moveC, T0).ahead, 1, 'so the run moved counts it ahead, as it counts itself first');
  const moveD: FirstRequest[] = [{ key: 'pid-5', at: T0 + 10, by: 'developer', pid: 5 }];
  assert.deepEqual(inOrder([a, b, c, late, d], moveD, T0).map((x) => x.pid), [1, 2, 3, 8, 5], 'a run that arrived after an older runner\'s stays behind it');
  assert.deepEqual(inOrder([a, b, c, late, d], moveC, T0).map((x) => x.pid), [3, 1, 2, 8, 5], 'and one that arrived before it moves only among those');
});

test('every waiter, old runner or new, counts ahead of it the runs listed before it, whatever is moved first', () => {
  // Seeded: arrivals, older runners, and requests by pid and by task. An older runner counts the waiters that arrived before it.
  let seed = 7;
  const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
  for (let round = 0; round < 500; round++) {
    const ws: Waiter[] = Array.from({ length: 2 + rnd(7) }, (_, i) => w(10 + i, T0 + rnd(5), rnd(4) === 0 ? { format: undefined, cwd: undefined } : { cwd: `/w/${rnd(3)}` }));
    const reqs: FirstRequest[] = Array.from({ length: rnd(4) }, (_, i) => rnd(2)
      ? { key: `pid-${10 + rnd(ws.length)}`, at: T0 + rnd(4) + i, by: 'developer', pid: 10 + rnd(ws.length) }
      : { key: `task-t${i}`, at: T0 + rnd(4) + i, by: 'developer', task: `t${i}`, dirs: [`/w/${rnd(3)}`] });
    const order = inOrder(ws, reqs, T0);
    for (const me of ws) {
      const counts = (me.format ?? 0) < ORDER_FORMAT ? ws.filter((o) => o !== me && arrivedBefore(o, me)).length : queue(me, ws, [], reqs, T0).ahead;
      assert.equal(counts, order.indexOf(me), `round ${round}: pid ${me.pid} counts ahead of it the runs listed before it`);
    }
  }
});

test('a unit-only run that passes runs the end-to-end limit holds is shown as next, as admission counts it', () => {
  const held = w(1, T0);
  const unit = w(2, T0 + 1, { e2e: false });
  assert.deepEqual(placeOf(held, [held, unit], 2, [], T0), { ahead: 0, passing: 0 });
  assert.deepEqual(placeOf(unit, [held, unit], 2, [], T0), { ahead: 0, passing: 1 }, 'with two runs in their end-to-end tests');
  assert.deepEqual(placeOf(unit, [held, unit], 1, [], T0), { ahead: 1, passing: 0 }, 'with a place free, the full run goes first');
});

test('a malformed request is no request, and holds nothing up', () => {
  for (const text of ['null', '[]', '7', '"x"', '{}', '{"at": 5}', 'not json']) assert.equal(parseRequest('pid-3', text), null, text);
  assert.deepEqual(parseRequest('pid-3', '{"at": 5, "by": "developer"}'), { key: 'pid-3', at: 5, by: 'developer', pid: 3 });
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

/** Pids no process has: a run is alive while its file's lock is held, whatever its pid, as admission judges it. */
let nextPid = 4_100_000;
const pidOf = () => nextPid++;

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
  /** Writes a run's file and holds its lock, as a runner does, until the test ends or the returned function lets go. */
  const put = async (name: string, body: object): Promise<() => void> => {
    writeFileSync(join(q, name), JSON.stringify(body));
    const h = spawn('flock', [join(q, name), '-c', 'echo held; exec cat'], { stdio: ['pipe', 'pipe', 'ignore'] });
    const gone = new Promise<void>((ok) => h.on('exit', () => ok()));
    const release = () => {
      h.stdin!.end();
      h.kill();
    };
    t.after(async () => {
      release();
      await gone;
    });
    await new Promise<void>((ok) => h.stdout!.once('data', () => ok()));
    return release;
  };
  const ticket = (pid: number, agoMs: number, more: object = {}) =>
    put(`callboard-test-wait-${pid}.ticket`, { pid, arrived: Date.now() - agoMs, e2e: true, e2eRuns: 2, format: ORDER_FORMAT, cost: 8, named: 0, ...more });
  return { dir, q, db, author, reviewer, other, put, ticket, task, part };
}

test('callboard tests lists runs by task, author\'s and reviewer\'s worktrees alike; a client sees other clients\' runs as counts', async (t) => {
  const { q, db, author, reviewer, other, put, ticket } = world(t);
  const [r1, w1, w2, w3] = [pidOf(), pidOf(), pidOf(), pidOf()];
  const nowMs = Date.now();
  await put(`callboard-test-run-${r1}.lock`, { pid: r1, started: nowMs - 120_000, arrived: nowMs - 600_000, cost: 8, e2e: true, e2eRuns: 2, cwd: reviewer, commit: 'abcdef1234567', named: 0 });
  await ticket(w1, 300_000, { cwd: other });
  await ticket(w2, 200_000, { cwd: author, cost: 2, named: 2 });
  writeFileSync(join(q, `callboard-test-wait-${w2}.why`), JSON.stringify({ at: nowMs, why: 'CPU 13.0 of 16 cores busy, 1 run in progress, 1 earlier run waiting first' }));
  await ticket(w3, 100_000, { e2e: false, cwd: '/nowhere/known', cost: 4 });
  // A ticket whose lock nobody holds is a dead waiter's, even with a live pid: this process's.
  writeFileSync(join(q, `callboard-test-wait-${process.pid}.ticket`), JSON.stringify({ pid: process.pid, arrived: nowMs, format: ORDER_FORMAT }));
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
  ], 'running first, then waiting in order, then quick checks; the dead waiter is left out, and runs whose pid this reader cannot see are in');
  const running = v.runs[0]!;
  assert.equal(running.usualMs, 900_000);
  assert.ok(running.leftMs! > 770_000 && running.leftMs! <= 780_000, `about 13 min left of 15: ${running.leftMs}`);
  assert.equal(running.waitedMs, 480_000);
  assert.equal(v.runs[2]!.kind, '2 files named');
  assert.equal(v.runs[2]!.why, 'CPU 13.0 of 16 cores busy, 1 run in progress, 1 earlier run waiting first');
  assert.equal(v.runs[3]!.kind, 'full suite, unit files only');
  assert.equal(v.runs[3]!.dir, '/nowhere/known');
  assert.equal(v.runs[4]!.kind, 'quick check, with end-to-end files');
  assert.deepEqual(v.runs.slice(1, 4).map((r) => [r.ahead, r.movable, r.place]), [
    [0, false, 'next, once the machine has room'], [1, true, 'after 1 run'], [2, true, 'after 2 runs'],
  ], 'one of two end-to-end places is free');
  // Two places, one taken by a run with 13 min left. The first waiter takes the free one for 15 min; the second
  // (a size no run had yet: counted as a full run) the next, at 13 min; a new run gets the first's, at 15 min.
  // The unit-only waiter does not count: it starts beside anything.
  assert.equal(v.newWaitMs, 900_000);
  const text = testsText(v);
  assert.match(text, /pid \d+ {2}demo\.1 title demo\.1 \(reviewer\): full suite at abcdef1234, running 2m, about 13m left \(usually 15m\); waited 8m/);
  assert.match(text, /2\. pid \d+ {2}demo\.1 title demo\.1 \(author\): 2 files named, waiting 3m; after 1 run\n {7}why: CPU 13\.0 of 16 cores busy/);
  assert.match(text, /Outside the queue \(quick checks start at once\):\n {2}pid \d+ {2}demo\.1 title demo\.1 \(author\): quick check, with end-to-end files at fedcba9876/);

  const acme = testQueueView(db, { dir: q, client: 'acme' });
  assert.deepEqual(acme.runs.map((r) => r.task), ['demo.1', 'demo.1', 'demo.1'], "only the client's own tasks' runs");
  assert.deepEqual(acme.others, { running: 0, waiting: 2, quick: 0 }, "another client's run, and a run of no task, as counts");
  assert.match(testsText(acme), /other clients' runs or runs of no task: 0 running, 2 waiting/);
  stop();
  assert.ok(!testQueueView(db, { dir: q }).runs.some((r) => r.state === 'quick'), 'a quick check that ends disappears');
});

test('with both end-to-end places taken, a unit-only waiter behind a full one is shown as next, and the full one as held by the limit', async (t) => {
  const { q, db, author, other, put, ticket } = world(t);
  const [r1, r2, w1, w2] = [pidOf(), pidOf(), pidOf(), pidOf()];
  for (const r of [r1, r2]) await put(`callboard-test-run-${r}.lock`, { pid: r, started: Date.now(), e2e: true, e2eRuns: 2, cwd: other, cost: 8 });
  await ticket(w1, 200_000, { cwd: other });
  await ticket(w2, 100_000, { cwd: author, e2e: false, cost: 0.5, named: 1 });
  const v = testQueueView(db, { dir: q }).runs.filter((r) => r.state === 'waiting');
  assert.deepEqual(v.map((r) => [r.pid, r.ahead, r.passing, r.held, r.movable]), [[w1, 0, 0, true, false], [w2, 0, 1, false, false]]);
  assert.equal(v[0]!.place, 'next, once an end-to-end place frees');
  assert.equal(v[1]!.place, 'next, once the machine has room; ahead of 1 earlier run the end-to-end limit holds (unit files only)');
});

test('a new run\'s wait follows the end-to-end limit runs record, or the one the caller set', async (t) => {
  const { q, db, other, put } = world(t);
  const r1 = pidOf();
  await put(`callboard-test-run-${r1}.lock`, { pid: r1, started: Date.now() - 300_000, e2e: true, e2eRuns: 1, cwd: other, cost: 8 });
  writeFileSync(join(q, 'callboard-test-runs.log'), `${new Date().toISOString()} finished pid=1 took=900s cost=8 baseline=alone\n`);
  const wait = testQueueView(db, { dir: q }).newWaitMs!;
  assert.ok(wait > 595_000 && wait <= 600_000, `one place, taken for 10 more minutes: ${wait}`);
  const before = process.env['CALLBOARD_TEST_E2E_RUNS'];
  process.env['CALLBOARD_TEST_E2E_RUNS'] = '2';
  t.after(() => (before === undefined ? delete process.env['CALLBOARD_TEST_E2E_RUNS'] : (process.env['CALLBOARD_TEST_E2E_RUNS'] = before)));
  assert.equal(testQueueView(db, { dir: q }).newWaitMs, 0, 'the caller\'s own setting: two places, one free');
});

test('tests first moves a waiting run, or a task\'s next run, to the head, and says who moved it; --undo puts it back', async (t) => {
  const { q, db, author, other, ticket } = world(t);
  const [w1, w2, w3, old] = [pidOf(), pidOf(), pidOf(), pidOf()];
  await ticket(w1, 300_000, { cwd: other });
  await ticket(w2, 200_000, { cwd: other });
  await ticket(w3, 100_000, { cwd: author });
  await ticket(old, 50_000, { format: undefined }); // an older runner's
  const order = () => testQueueView(db, { dir: q }).runs.map((r) => r.pid);
  assert.deepEqual(order(), [w1, w2, w3, old]);

  assert.match(moveFirst(db, 'demo.1', 'claude-lead', { dir: q }), new RegExp(`demo\\.1's waiting run \\(pid ${w3}\\) moved to the head`));
  assert.deepEqual(order(), [w3, w1, w2, old]);
  const moved = testQueueView(db, { dir: q }).runs[0]!;
  assert.equal(moved.first?.by, 'claude-lead');
  assert.match(testsText(testQueueView(db, { dir: q })), /1\. pid \d+ {2}demo\.1 .*; next, once the machine has room; moved first by claude-lead 0s ago/);
  assert.throws(() => moveFirst(db, String(old), 'developer', { dir: q }), /older test runner/, "an older runner's run cannot be moved: it would not agree");
  const late = pidOf();
  await ticket(late, 10_000, { cwd: other });
  assert.match(moveFirst(db, String(late), 'developer', { dir: q }), new RegExp(`pid ${late} moved up to place 5 of the test queue: pid ${old}, an older test runner's run that arrived before it, keeps its place ahead of it`));
  assert.match(moveFirst(db, String(late), 'developer', { undo: true, dir: q }), /goes back to its place/);
  assert.throws(() => moveFirst(db, '999999999', 'developer', { dir: q }), /no test run with pid 999999999 is waiting/);
  assert.throws(() => moveFirst(db, 'nope.1', 'developer', { dir: q }), /no task nope\.1/);

  assert.match(moveFirst(db, String(w2), 'developer', { dir: q }), /moved to the head of the test queue/);
  assert.deepEqual(order(), [w2, w3, w1, old, late], 'the run moved later goes first');
  assert.match(moveFirst(db, String(w2), 'developer', { undo: true, dir: q }), /goes back to its place/);
  assert.deepEqual(order(), [w3, w1, w2, old, late]);
  assert.match(moveFirst(db, 'demo.1', 'developer', { undo: true, dir: q }), /go back to their places/);
  assert.deepEqual(order(), [w1, w2, w3, old, late]);

  // A task with no run waiting: its next run goes first.
  assert.match(moveFirst(db, 'demo.2', 'developer', { dir: q }), /demo\.2's next test run goes to the head of the queue when it starts waiting/);
  const v = testQueueView(db, { dir: q });
  assert.deepEqual(v.pending.map((p) => [p.task, p.by]), [['demo.2', 'developer']]);
  assert.match(testsText(v), /Next runs moved first \(no run of theirs waits yet\):\n {2}demo\.2 title demo\.2: by the developer/);
  assert.deepEqual(readQueueFiles(q).requests.map((r) => r.key), ['task-demo.2']);
  assert.ok(existsSync(join(q, 'callboard-test-first-task-demo.2.json')));
  assert.deepEqual(readdirSync(q).filter((n) => n.endsWith('.tmp')), [], 'written whole');
});

test('undo by pid takes back the task\'s request that moved the run; a request for a run that no longer waits counts for nothing', async (t) => {
  const { q, db, author, other, ticket } = world(t);
  const [w1, w2] = [pidOf(), pidOf()];
  await ticket(w1, 300_000, { cwd: other });
  assert.match(moveFirst(db, 'demo.1', 'developer', { dir: q }), /demo\.1's next test run goes to the head/);
  const release = await ticket(w2, 100_000, { cwd: author });
  assert.deepEqual(testQueueView(db, { dir: q }).runs.map((r) => [r.pid, r.first?.by ?? null]), [[w2, 'developer'], [w1, null]], 'its next run, once it waits');
  assert.match(moveFirst(db, String(w2), 'developer', { undo: true, dir: q }), new RegExp(`pid ${w2} goes back to its place by arrival; demo\\.1's request for its next run is taken back with it`));
  assert.deepEqual(testQueueView(db, { dir: q }).runs.map((r) => r.pid), [w1, w2]);

  assert.match(moveFirst(db, String(w2), 'developer', { dir: q }), /moved to the head/);
  release(); // its runner let go of the ticket: admitted, or gone
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(readQueueFiles(q).requests, [], 'a pid request counts only while its run waits');
});

test('a worktree reused by a later task belongs to that task: the earlier one can no longer move its runs', async (t) => {
  const { q, db, author, ticket, task, part } = world(t);
  // demo.1 closed; side.2, another client's open task, took over its author's worktree on a new branch.
  run(db, 'UPDATE tasks SET closed_at = ? WHERE id = ?', now(), 'demo.1');
  task('side.2', 'side', 'next-work');
  part('side.2', 'author', author);
  const w1 = pidOf();
  await ticket(w1, 100_000, { cwd: author });
  assert.deepEqual(testQueueView(db, { dir: q }).runs.map((r) => r.task), ['side.2']);
  assert.match(moveFirst(db, 'demo.1', 'developer', { dir: q }), /demo\.1's next test run goes to the head/, 'only its reviewer\'s worktree is still its own');
  assert.deepEqual(testQueueView(db, { dir: q }).runs.map((r) => r.first), [null], "the other client's run is not moved");
  assert.deepEqual(JSON.parse(readFileSync(join(q, 'callboard-test-first-task-demo.1.json'), 'utf8')).dirs, [realpathSync(join(q, '..', 'queue-view-review'))]);
  assert.match(moveFirst(db, String(w1), 'developer', { undo: true, dir: q }), /was not moved first; nothing to undo/);
});

test('tests first reads the queue and writes its request under the admission lock: while a check holds it, nothing changes', async (t) => {
  const { q, db, author, put, ticket } = world(t);
  const w1 = pidOf();
  await ticket(w1, 100_000, { cwd: author });
  const release = await put('callboard-test-admit.lock', {}); // an admission check, holding the lock
  assert.throws(() => moveFirst(db, String(w1), 'developer', { dir: q, waitS: 1 }), /the test queue is busy.*nothing changed/);
  assert.deepEqual(readdirSync(q).filter((n) => n.startsWith('callboard-test-first-')), []);
  release();
  await new Promise((r) => setTimeout(r, 200));
  assert.match(moveFirst(db, String(w1), 'developer', { dir: q, waitS: 5 }), /moved to the head/);
});
