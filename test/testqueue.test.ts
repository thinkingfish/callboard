// The test queue (callboard tests): the queue's order of waiting runs, with a
// run moved to the head of it, which every waiter computes alike; what a run
// has left; which task a run belongs to; and moving a run first.
// The runs here are files the test writes, for processes it starts; the
// runner's own part is in test/runner.test.ts.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homeId, openDb, now } from '../src/db.ts';
import { nowIso, nowMs } from '../src/clock.ts';
import { run } from '../src/store.ts';
import { FIRST_TTL_MS, ORDER_FORMAT, arrivedBefore, firstFor, inOrder, parseRequest, placeOf, requestsFor, taskKey, usualTook, waitForNew, type FirstRequest, type RunSession } from '../src/core/testqueue.ts';
import { moveFirst, readQueueFiles, testQueueView, testsText, waitingRunTask } from '../src/testqueue.ts';
import { queue, runSession, type Waiter } from './admission.ts';
import { frozenClock, tempDir } from './helpers.ts';
import { until } from './runner-helpers.ts';

const T0 = 1_000_000_000;
const w = (pid: number, arrived: number, more: Partial<Waiter> = {}): Waiter => ({ pid, arrived, e2e: true, e2eRuns: 2, format: ORDER_FORMAT, cwd: `/w/${pid}`, ...more });
/** A run started from a session of `task` in the Callboard home `home`. */
const of = (task: string, home = '/h'): { session: RunSession } => ({ session: { task, home, participant: `${task}.author` } });
const taskReq = (task: string, at: number, home = '/h'): FirstRequest => ({ key: taskKey(home, task), at, by: 'developer', task, home });

/**
 * Sets CALLBOARD_TEST_E2E_RUNS for this test, or clears it (undefined), and
 * puts back what the caller had when the test ends: an estimate must not
 * read the setting of whoever runs the tests.
 */
function e2eRunsSetting(t: TestContext, value: string | undefined): void {
  const before = process.env['CALLBOARD_TEST_E2E_RUNS'];
  const set = (v: string | undefined) => (v === undefined ? delete process.env['CALLBOARD_TEST_E2E_RUNS'] : (process.env['CALLBOARD_TEST_E2E_RUNS'] = v));
  set(value);
  t.after(() => set(before));
}

test('a run moved first goes ahead of earlier waiters; the one moved later goes first; an older runner\'s ticket is never moved', () => {
  const a = w(1, T0);
  const b = w(2, T0 + 1, of('demo.2'));
  const c = w(3, T0 + 2);
  assert.deepEqual(inOrder([c, b, a], [], T0).map((x) => x.pid), [1, 2, 3], 'first come, first served');
  const reqs: FirstRequest[] = [{ key: 'pid-3', at: T0 + 10, by: 'developer', pid: 3 }];
  assert.deepEqual(inOrder([a, b, c], reqs, T0).map((x) => x.pid), [3, 1, 2]);
  reqs.push({ ...taskReq('demo.2', T0 + 20), by: 'claude-lead' });
  assert.deepEqual(inOrder([a, b, c], reqs, T0).map((x) => x.pid), [2, 3, 1], 'the later request goes to the head');
  const old: Waiter = { pid: 4, arrived: T0 + 3 };
  assert.equal(firstFor(old, [old], [{ key: 'pid-4', at: T0, by: 'developer', pid: 4 }], T0), null, 'an older runner does not read requests');
  assert.equal(firstFor(b, [b], [taskReq('demo.2', T0)], T0 + FIRST_TTL_MS + 1), null, 'a task\'s request no run took in a day is ignored');
});

test('a task\'s request moves only a run one of the task\'s own sessions started, never one by hand or another home\'s', () => {
  const req = [taskReq('demo.2', T0 + 10)];
  const byHand = w(1, T0, { cwd: '/w/demo-2-author' }); // in the task's worktree, but started by hand
  const otherHome = w(2, T0 + 1, of('demo.2', '/other-home'));
  const otherTask = w(3, T0 + 2, of('side.2'));
  const own = w(4, T0 + 3, of('demo.2'));
  assert.deepEqual(inOrder([byHand, otherHome, otherTask, own], req, T0).map((x) => x.pid), [4, 1, 2, 3]);
  for (const x of [byHand, otherHome, otherTask]) assert.equal(firstFor(x, [byHand, otherHome, otherTask, own], req, T0), null, `pid ${x.pid}`);
});

test('a task\'s one request moves one run, its earliest waiting; admitting that run spends it, and the order of the rest stands', () => {
  // An unrelated run waits first; then the task's author and reviewer, both before either is admitted.
  const unrelated = w(1, T0);
  const author = w(2, T0 + 1, of('demo.1'));
  const reviewer = w(3, T0 + 2, { session: { task: 'demo.1', home: '/h', participant: 'demo.1.reviewer' } });
  const ws = [unrelated, author, reviewer];
  const reqs = [taskReq('demo.1', T0 + 10)];
  assert.deepEqual(inOrder(ws, reqs, T0).map((x) => x.pid), [2, 1, 3], 'the author\'s run goes first; the reviewer\'s keeps its place');
  assert.deepEqual(ws.map((x) => queue(x, ws, [], reqs, T0).ahead), [1, 0, 2], 'as each waiter counts it');
  assert.deepEqual(requestsFor(reviewer, ws, reqs, T0), []);
  const spent = requestsFor(author, ws, reqs, T0);
  assert.deepEqual(spent, reqs, 'the author\'s run spends it when admitted');
  const rest = [unrelated, reviewer];
  const left = reqs.filter((r) => !spent.includes(r));
  assert.deepEqual(inOrder(rest, left, T0).map((x) => x.pid), [1, 3], 'the reviewer\'s run gets nothing from it');
  assert.deepEqual(inOrder(rest, reqs, T0).map((x) => x.pid), [3, 1], 'had it not been spent, the request would have moved the reviewer\'s next');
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

test('every waiter, old runner or new, counts ahead of it the runs listed before it, whatever is moved first; admitting one leaves the rest in order', () => {
  // Seeded (mulberry32, exact in 32-bit integers): arrivals with ties, older runners, sessions of three tasks
  // and of another home, and requests by pid and by task. An older runner counts the waiters that arrived before it.
  let seed = 7;
  const rnd = (n: number) => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let x = Math.imul(seed ^ (seed >>> 15), seed | 1);
    x = (x + Math.imul(x ^ (x >>> 7), x | 61)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) % n;
  };
  let reordered = 0;
  let reorderedWithOlder = 0;
  let taskMoves = 0;
  for (let round = 0; round < 500; round++) {
    const ws: Waiter[] = Array.from({ length: 2 + rnd(7) }, (_, i) => {
      if (rnd(4) === 0) return w(10 + i, T0 + rnd(5), { format: undefined, cwd: undefined });
      const s = rnd(5);
      return w(10 + i, T0 + rnd(5), s < 3 ? of(`t${s}`) : s === 3 ? of('t0', '/other-home') : {});
    });
    const reqs: FirstRequest[] = Array.from({ length: 1 + rnd(3) }, (_, i) => {
      const pid = 10 + rnd(ws.length);
      return rnd(2) ? { key: `pid-${pid}`, at: T0 + rnd(4) + i, by: 'developer', pid } : taskReq(`t${rnd(3)}`, T0 + rnd(4) + i);
    });
    const order = inOrder(ws, reqs, T0);
    for (const me of ws) {
      const counts = (me.format ?? 0) < ORDER_FORMAT ? ws.filter((o) => o !== me && arrivedBefore(o, me)).length : queue(me, ws, [], reqs, T0).ahead;
      assert.equal(counts, order.indexOf(me), `round ${round}: pid ${me.pid} counts ahead of it the runs listed before it`);
    }
    // Admitting any run that reads the order spends the requests that moved it, and no other run moves.
    for (const me of ws.filter((x) => (x.format ?? 0) >= ORDER_FORMAT)) {
      const spent = requestsFor(me, ws, reqs, T0);
      const rest = inOrder(ws.filter((x) => x !== me), reqs.filter((r) => !spent.includes(r)), T0);
      assert.deepEqual(rest.map((x) => x.pid), order.filter((x) => x !== me).map((x) => x.pid), `round ${round}: pid ${me.pid} admitted`);
    }
    const byArrival = inOrder(ws, [], T0).map((x) => x.pid).join();
    if (order.map((x) => x.pid).join() !== byArrival) {
      reordered++;
      if (ws.some((x) => (x.format ?? 0) < ORDER_FORMAT)) reorderedWithOlder++;
      if (reqs.some((r) => r.task && ws.some((x) => firstFor(x, ws, [r], T0)))) taskMoves++;
    }
  }
  // The cases above must include real moves: in mixed queues, and by task.
  assert.ok(reordered >= 180, `queues a request reordered: ${reordered}`);
  assert.ok(reorderedWithOlder >= 100, `of them, with an older runner's waiter: ${reorderedWithOlder}`);
  assert.ok(taskMoves >= 80, `of them, moved by a task's request: ${taskMoves}`);
});

test('a unit-only run of a runner from before the lanes, which passes runs the end-to-end limit holds, is shown as next, as that runner counts it', () => {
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
  const costed = [{ took: 20, cost: 0.5, coreMin: 0.2 }, { took: 90, cost: 0.5, coreMin: 1.5 }, { took: 50, cost: 0.5 }];
  assert.equal(usualTook(costed, 0.5, 1.4), 90, 'with its cost in core-minutes, the runs that cost about as much');
  assert.equal(usualTook(costed, 0.5, 0.7), null);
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
  const savedHome = process.env['CALLBOARD_HOME'];
  process.env['CALLBOARD_HOME'] = dir; // the test clock applies only to a home inside the run's temp root
  t.after(() => {
    if (savedHome === undefined) delete process.env['CALLBOARD_HOME'];
    else process.env['CALLBOARD_HOME'] = savedHome;
  });
  // Frozen: an age or a time left reads exactly what the test's files say, however long the machine takes between
  // writing them and the view. Two moves are at different times only when the test advances the clock between them.
  const clock = frozenClock(t, dir);
  const q = join(dir, 'queue');
  mkdirSync(q);
  const wt = (name: string) => {
    mkdirSync(join(dir, name));
    return realpathSync(join(dir, name));
  };
  const db = openDb(join(dir, 'callboard.db'));
  t.after(() => db.close());
  const home = homeId(db)!;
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
    put(`callboard-test-wait-${pid}.ticket`, { pid, arrived: nowMs() - agoMs, e2e: true, e2eRuns: 2, format: ORDER_FORMAT, cost: 8, named: 0, ...more });
  /** A run's session: one of this home's, unless another is named. */
  const session = (participant: string, h = home) => ({ session: { task: participant.replace(/\.[^.]*$/, ''), home: h, participant } });
  const view = (more: { client?: string } = {}) => testQueueView(db, { dir: q, ...more });
  const move = (ref: string, by: string, more: { undo?: boolean; waitS?: number } = {}) => moveFirst(db, ref, by, { dir: q, ...more });
  return { clock, dir, q, db, home, author, reviewer, other, put, ticket, session, view, move, task, part };
}

test('callboard tests lists runs by task, author\'s and reviewer\'s worktrees alike; a workspace sees other workspaces\' runs as counts', async (t) => {
  e2eRunsSetting(t, undefined);
  const { q, author, reviewer, other, put, ticket, session, view } = world(t);
  const [r1, w1, w2, w3, w4] = [pidOf(), pidOf(), pidOf(), pidOf(), pidOf()];
  const at = nowMs();
  await put(`callboard-test-run-${r1}.lock`, { pid: r1, started: at - 120_000, arrived: at - 600_000, cost: 8, e2e: true, e2eRuns: 2, cwd: reviewer, commit: 'abcdef1234567', named: 0 });
  await ticket(w1, 300_000, { cwd: other });
  await ticket(w2, 200_000, { cwd: author, cost: 2, named: 2 });
  writeFileSync(join(q, `callboard-test-wait-${w2}.why`), JSON.stringify({ at, why: 'CPU 13.0 of 16 cores busy, 1 run in progress, 1 earlier run waiting first' }));
  await ticket(w3, 100_000, { e2e: false, cwd: '/nowhere/known', cost: 4 });
  // Started from demo.1's reviewer session, in a directory no task owns: the session decides.
  await ticket(w4, 50_000, { e2e: false, cwd: '/nowhere/else', cost: 4, ...session('demo.1.reviewer') });
  // A ticket whose lock nobody holds is a dead waiter's, even with a live pid: this process's.
  writeFileSync(join(q, `callboard-test-wait-${process.pid}.ticket`), JSON.stringify({ pid: process.pid, arrived: at, format: ORDER_FORMAT }));
  writeFileSync(join(q, 'callboard-test-runs.log'), `${nowIso()} finished pid=1 took=900s cost=8 baseline=alone\n`);
  // A quick check of a runner from before the lanes, which starts at once.
  const old = pidOf();
  const quickFile = `callboard-test-quick-${old}`;
  const stop = await put(`${quickFile}.lock`, { pid: old, started: at, cwd: author, commit: 'fedcba9876543', named: 1, e2e: true });
  const quickWhy = (why: string | null) => (why ? writeFileSync(join(q, `${quickFile}.why`), JSON.stringify({ at, why })) : rmSync(join(q, `${quickFile}.why`)));

  const v = view();
  assert.deepEqual(v.runs.map((r) => [r.state, r.position, r.task, r.role]), [
    ['running', null, 'demo.1', 'reviewer'],
    ['waiting', 1, 'side.1', 'author'],
    ['waiting', 2, 'demo.1', 'author'],
    ['waiting', 3, null, null],
    ['waiting', 4, 'demo.1', 'reviewer'],
    ['quick', null, 'demo.1', 'author'],
  ], 'running first, then waiting in order, then quick checks; the dead waiter is left out, and runs whose pid this reader cannot see are in');
  const running = v.runs[0]!;
  assert.equal(running.usualMs, 900_000);
  assert.ok(running.leftMs! > 770_000 && running.leftMs! <= 780_000, `about 13 min left of 15: ${running.leftMs}`);
  assert.equal(running.waitedMs, 480_000);
  assert.equal(v.runs[2]!.kind, '2 files named');
  assert.equal(v.runs[2]!.why, 'CPU 13.0 of 16 cores busy, 1 run in progress, 1 earlier run waiting first');
  assert.equal(v.runs[3]!.kind, 'full suite, no end-to-end files');
  assert.equal(v.runs[3]!.dir, '/nowhere/known');
  assert.equal(v.runs[5]!.kind, 'quick check, with end-to-end files');
  assert.deepEqual(v.runs.slice(1, 4).map((r) => [r.ahead, r.movable, r.place]), [
    [0, false, 'next, once the machine has room'], [1, true, 'after 1 run'], [2, true, 'after 2 runs'],
  ], 'one of two end-to-end places is free');
  // Two places, one taken by a run with 13 min left. The first waiter takes the free one for 15 min; the second
  // (a size no run had yet: counted as a full run) the next, at 13 min; a new run gets the first's, at 15 min.
  // The unit-only waiters do not count: they start beside anything.
  assert.equal(v.newWaitMs, 900_000);
  const text = testsText(v);
  assert.match(text, /pid \d+ {2}demo\.1 title demo\.1 \(reviewer\): full suite at abcdef1234, running 2m, about 13m left \(usually 15m\); waited 8m/);
  assert.match(text, /Waiting in the slow lane, in order:\n/);
  assert.match(text, /2\. pid \d+ {2}demo\.1 title demo\.1 \(author\): 2 files named, waiting 3m; after 1 run\n {7}why: CPU 13\.0 of 16 cores busy/);
  assert.match(text, /Outside the queue \(quick checks of an older test runner, which start at once\):\n {2}pid \d+ {2}demo\.1 title demo\.1 \(author\): quick check, with end-to-end files at fedcba9876/);

  const acme = view({ client: 'acme' });
  assert.deepEqual(acme.runs.map((r) => r.task), ['demo.1', 'demo.1', 'demo.1', 'demo.1'], "only the workspace's own tasks' runs");
  assert.deepEqual(acme.others, { running: 0, waiting: 2, quick: 0 }, "another workspace's run, and a run of no task, as counts");
  assert.match(testsText(acme), /^Test queue: 1 running, 4 waiting \(2 not of this workspace\), 1 quick check of/);
  // While its CPU gate holds files back, a quick check says how many it runs at once.
  quickWhy('running 1 file at once; 7 held back for CPU (CPU 15.2 of 16 cores busy)');
  assert.equal(view().runs[5]!.why, 'running 1 file at once; 7 held back for CPU (CPU 15.2 of 16 cores busy)');
  assert.match(testsText(view()), /\(author\): quick check, with end-to-end files at fedcba9876, running \S+; running 1 file at once; 7 held back for CPU \(CPU 15\.2 of 16 cores busy\)\n/);
  quickWhy(null);
  assert.equal(view().runs[5]!.why, null, 'once it holds none back, it says nothing');
  stop();
  await until('the quick check that ended disappears', () => !view().runs.some((r) => r.state === 'quick'));
});

test('a workspace\'s view counts every run in progress, whoever\'s, and says what kind of run a waiting one waits for and how long that has left, with no other workspace\'s names', async (t) => {
  const { q, author, other, put, ticket, view } = world(t);
  const [r1, w1, w2] = [pidOf(), pidOf(), pidOf()];
  writeFileSync(join(q, 'callboard-test-runs.log'), `${nowIso()} finished pid=1 took=900s cost=8 baseline=alone\n`);
  const stop = await put(`callboard-test-run-${r1}.lock`, { pid: r1, started: nowMs() - 120_000, cost: 8, e2e: true, e2eRuns: 2, cwd: other, named: 0 });
  await ticket(w1, 60_000, { cwd: author });
  writeFileSync(join(q, `callboard-test-wait-${w1}.why`), JSON.stringify({ at: nowMs(), why: 'CPU 2.0 of 16 cores busy, 1 run in progress, at most 1 at once (CALLBOARD_TEST_SLOTS)' }));
  let text = testsText(view({ client: 'acme' }));
  assert.match(text, /^Test queue: 1 running \(not of this workspace\), 1 waiting\. /);
  assert.match(text, /\n {7}why: CPU 2\.0 of 16 cores busy, 1 run in progress, at most 1 at once \(CALLBOARD_TEST_SLOTS\); in progress: full suite \(not of this workspace\), about 13m left\n/);
  assert.doesNotMatch(text, /side\.1|other-author|globex/);
  // The whole queue's view names it.
  assert.match(testsText(view()), /; in progress: full suite \(side\.1 title side\.1, author\), about 13m left\n/);

  // One of each in progress, and one of each waiting.
  await put(`callboard-test-run-${pidOf()}.lock`, { pid: 1, started: nowMs() - 960_000, cost: 8, e2e: true, e2eRuns: 2, cwd: author, named: 0 });
  await ticket(w2, 30_000, { cwd: other, ...inLane('fast', 1) });
  text = testsText(view({ client: 'acme' }));
  assert.match(text, /^Test queue: 2 running \(1 not of this workspace\), 2 waiting \(1 in the fast lane, 1 in the slow lane; 1 not of this workspace\)\. /);
  assert.match(text, /; in progress: full suite \(demo\.1 title demo\.1, author\), past its usual 15m; full suite \(not of this workspace\), about 13m left\n/);
  stop();
});

test('in the console, whose times are whole minutes, a waiting run says of the one in progress what its own row says, in its last half minute and just past it', async (t) => {
  const { q, db, author, put, ticket } = world(t);
  writeFileSync(join(q, 'callboard-test-runs.log'), `${nowIso()} finished pid=1 took=900s cost=8 baseline=alone\n`);
  await ticket(pidOf(), 60_000, { cwd: author });
  for (const [ran, want] of [[880_000, 'about 0s left'], [920_000, 'about 0s left'], [1_000_000, 'past its usual 15m']] as const) {
    const pid = pidOf();
    const stop = await put(`callboard-test-run-${pid}.lock`, { pid, started: nowMs() - ran, cost: 8, e2e: true, e2eRuns: 2, cwd: author, named: 0 });
    const v = testQueueView(db, { dir: q, coarse: true });
    const [run, waiter] = v.runs;
    assert.equal(run!.leftMs! >= 0, want.endsWith('left'), 'the row says how long it has left, or that it is past');
    assert.ok(waiter!.waitsFor.endsWith(want), `${ran}: ${waiter!.waitsFor}`);
    stop();
    await until('the run ends', () => testQueueView(db, { dir: q }).runs.length === 1);
  }
});

test('with nothing of the workspace in the queue, it does not say that nothing runs', async (t) => {
  const { other, put, view } = world(t);
  const pid = pidOf();
  await put(`callboard-test-run-${pid}.lock`, { pid, started: nowMs(), cost: 8, e2e: true, e2eRuns: 2, cwd: other, named: 0 });
  const text = testsText(view({ client: 'acme' }));
  assert.match(text, /\n\nNo test run of this workspace is in progress or waiting\.\n/);
});

test('a run in a worktree of no task is listed with its folder in a workspace that has the repository, and only there', async (t) => {
  const { dir, db, put, session, view } = world(t);
  // acme's tasks are in the repository at dir; globex's, in another.
  const theirs = join(dir, 'theirs');
  const worktree = (name: string, repo: string) => {
    mkdirSync(join(repo, '.git', 'worktrees', name), { recursive: true });
    mkdirSync(join(dir, name));
    writeFileSync(join(dir, name, '.git'), `gitdir: ${join(repo, '.git', 'worktrees', name)}\n`);
    return realpathSync(join(dir, name));
  };
  const merged = worktree('merge-check', dir);
  const elsewhere = worktree('elsewhere', theirs);
  run(db, "UPDATE tasks SET repo = ? WHERE id = 'side.1'", theirs);
  const at = { started: nowMs() - 60_000, cost: 8, e2e: true, e2eRuns: 2, named: 0 };
  const [p1, p2, p3, p4] = [pidOf(), pidOf(), pidOf(), pidOf()];
  await put(`callboard-test-run-${p1}.lock`, { pid: p1, ...at, cwd: merged });
  await put(`callboard-test-run-${p2}.lock`, { pid: p2, ...at, cwd: elsewhere });
  await put(`callboard-test-run-${p3}.lock`, { pid: p3, ...at, cwd: dir });
  // A session's of another Callboard home, in the same worktree: not the developer's by hand.
  await put(`callboard-test-run-${p4}.lock`, { pid: p4, ...at, cwd: merged, ...session('demo.1.author', 'another-home') });
  const listed = (client: string) => view({ client }).runs.map((r) => [r.pid, r.task, r.dir]).sort();
  assert.deepEqual(listed('acme'), [[p1, null, merged], [p3, null, dir]]);
  assert.deepEqual(listed('globex'), [[p2, null, elsewhere]]);
  const text = testsText(view({ client: 'acme' }));
  assert.match(text, /^Test queue: 4 running \(2 not of this workspace\), 0 waiting\. /);
  assert.ok(text.includes(`pid ${p1}  ${merged}: full suite, running 1m`), text);
});

test('a run in progress and a quick check are listed with the test files they are still running, each with its time used and its budget', async (t) => {
  const { q, author, put, view } = world(t);
  const r1 = pidOf();
  await put(`callboard-test-run-${r1}.lock`, { pid: r1, started: nowMs() - 600_000, cost: 8, e2e: true, e2eRuns: 2, cwd: author, named: 0 });
  assert.deepEqual(view().runs[0]!.files, [], 'none said yet, as by a runner from before this');
  assert.doesNotMatch(testsText(view()), /still running:/);
  const open = [{ file: 'test/slow.test.ts', ms: 372_000, budgetMs: 1_200_000 }, ...['a', 'b', 'c', 'd'].map((n, i) => ({ file: `test/${n}.test.ts`, ms: 40_000 - i * 1000, budgetMs: 1_200_000 }))];
  writeFileSync(join(q, `callboard-test-run-${r1}.files`), JSON.stringify(open));
  assert.deepEqual(view().runs[0]!.files, open);
  assert.match(testsText(view()), new RegExp(`pid ${r1} [^\\n]*\\n {7}test files still running: test/slow\\.test\\.ts \\(6m of its 20m budget\\), test/a\\.test\\.ts \\(40s of its 20m budget\\), test/b\\.test\\.ts \\(39s of its 20m budget\\), test/c\\.test\\.ts \\(38s of its 20m budget\\), and 1 more\\n`));
  assert.deepEqual(testQueueView(world(t).db, { dir: q, coarse: true }).runs[0]!.files, [], 'the console\'s board, pushed when it changes, leaves them out');
  writeFileSync(join(q, `callboard-test-run-${r1}.files`), '[{"file":3},null]');
  assert.deepEqual(view().runs[0]!.files, [], 'an entry that says nothing usable is left out');

  const old = pidOf();
  await put(`callboard-test-quick-${old}.lock`, { pid: old, started: nowMs(), cwd: author, commit: null, named: 0, e2e: false });
  writeFileSync(join(q, `callboard-test-quick-${old}.files`), JSON.stringify(open.slice(0, 1)));
  assert.match(testsText(view()), /quick check[^\n]*\n {7}test files still running: test\/slow\.test\.ts \(6m of its 20m budget\)\n/);
});

/** What a run of this runner says of its lane, on its ticket and its lock file. */
const inLane = (lane: 'fast' | 'slow', coreMin: number, more: object = {}) => ({ lane, coreMin, line: 30, quick: lane === 'fast', e2e: lane === 'slow', expectMs: 300_000, ...more });

test('callboard tests lists the fast lane, then the slow one, each in order, with what each run costs, about how long it takes, and why it waits', async (t) => {
  const { q, author, reviewer, other, put, ticket, view } = world(t);
  const [r1, f1, f2, s1] = [pidOf(), pidOf(), pidOf(), pidOf()];
  await put(`callboard-test-run-${r1}.lock`, { pid: r1, started: nowMs() - 60_000, arrived: nowMs() - 60_000, cwd: other, cost: 4, ...inLane('fast', 22), place: true, filesAt: nowMs() });
  writeFileSync(join(q, `callboard-test-run-${r1}.why`), JSON.stringify({ at: nowMs(), why: 'running 2 files at once; 6 held back for CPU' }));
  await put('callboard-test-quick-place.lock', {});
  await ticket(s1, 300_000, { cwd: other, ...inLane('slow', 37.6) });
  await ticket(f1, 200_000, { cwd: author, cost: 4, ...inLane('fast', 22) });
  await ticket(f2, 100_000, { cwd: reviewer, cost: 0.5, named: 1, ...inLane('fast', 0.4, { quick: false, expectMs: 24_000 }) });
  const v = view();
  assert.deepEqual(v.runs.map((r) => [r.pid, r.state, r.lane, r.position, r.ahead, r.held]), [
    [r1, 'running', 'fast', null, null, null], [f1, 'waiting', 'fast', 1, 0, 'place'], [f2, 'waiting', 'fast', 2, 0, null], [s1, 'waiting', 'slow', 1, 1, null],
  ], 'the quick place holds the fast lane\'s first run, so the cheap one behind it goes next');
  const text = testsText(v);
  assert.match(text, /^Test queue: 1 running, 3 waiting \(2 in the fast lane, 1 in the slow lane\)\. /);
  assert.doesNotMatch(text, /outside the queue/i);
  assert.match(text, /Running:\n {2}pid \d+ {2}side\.1 [^\n]*: quick check, no end-to-end files, running 1m, about 4m left \(usually 5m\); about 22 core-minutes; running 2 files at once; 6 held back for CPU\n/);
  assert.match(text, /Waiting in the fast lane, in order:\n {2}1\. pid \d+ {2}demo\.1 [^\n]*: quick check, no end-to-end files, waiting 3m; about 22 core-minutes, usually 5m; next, once the quick run in progress ends\n/);
  assert.match(text, /\n {2}2\. pid \d+ {2}demo\.1 [^\n]*: 1 file named, no end-to-end files, waiting 2m; about 0\.4 core-minutes, usually 24s; next, once the machine has room\n/);
  assert.match(text, /\n\nWaiting in the slow lane, in order:\n {2}1\. pid \d+ {2}side\.1 [^\n]*: full suite, waiting 5m; about 37\.6 core-minutes, usually 5m; after 1 run\n/);
  // Once fast runs have passed the slow lane's first run by the bound, that one goes first.
  writeFileSync(join(q, 'callboard-test-lanes.json'), JSON.stringify({ passed: 59.9 }));
  await ticket(pidOf(), 50_000, { cwd: author, cost: 0.5, ...inLane('fast', 22) });
  assert.deepEqual(view().runs.filter((r) => r.lane === 'fast' && r.state === 'waiting').map((r) => r.ahead), [1, 1, 3]);
  assert.match(testsText(view()), /; after 1 run, the slow lane's first: quick runs have passed it enough\n/);
});

test('a run in a sandbox, which cannot list itself, is shown as in progress while it holds the quick place', async (t) => {
  const { put, view } = world(t);
  const release = await put('callboard-test-quick-place.lock', {});
  const v = view();
  assert.deepEqual(v.runs.map((r) => [r.pid, r.state, r.unlisted]), [[0, 'running', true]]);
  assert.match(testsText(v), /^Test queue: 1 running, 0 waiting\. /);
  assert.match(testsText(v), /Running:\n {2}a run in a sandbox, not listed: it holds the quick place\n/);
  release();
  await until('it goes with its lock', () => view().runs.length === 0);
});

test('tests first moves a run to the head of its own lane', async (t) => {
  const { author, other, ticket, view, move } = world(t);
  const [f1, f2, s1, s2] = [pidOf(), pidOf(), pidOf(), pidOf()];
  await ticket(f1, 400_000, { cwd: other, ...inLane('fast', 5) });
  await ticket(f2, 300_000, { cwd: author, ...inLane('fast', 5) });
  await ticket(s1, 200_000, { cwd: other, ...inLane('slow', 40) });
  await ticket(s2, 100_000, { cwd: other, ...inLane('slow', 40) });
  assert.deepEqual(view().runs.map((r) => [r.pid, r.movable]), [[f1, false], [f2, true], [s1, false], [s2, true]], 'the first of a lane has nowhere to go');
  assert.match(move(String(s2), 'developer'), /moved to the head of the slow lane; it starts once the machine has room, and quick runs may still go before it, by at most 60 core-minutes in all/);
  assert.match(move(String(f2), 'developer'), /moved to the head of the fast lane; it starts once the machine has room$/);
  assert.deepEqual(view().runs.map((r) => r.pid), [f2, f1, s2, s1]);
});

test('with both end-to-end places taken, a unit-only waiter behind a full one is shown as next, and the full one as held by the limit', async (t) => {
  const { author, other, put, ticket, view } = world(t);
  const [r1, r2, w1, w2] = [pidOf(), pidOf(), pidOf(), pidOf()];
  for (const r of [r1, r2]) await put(`callboard-test-run-${r}.lock`, { pid: r, started: nowMs(), e2e: true, e2eRuns: 2, cwd: other, cost: 8 });
  await ticket(w1, 200_000, { cwd: other });
  await ticket(w2, 100_000, { cwd: author, e2e: false, cost: 0.5, named: 1 });
  const v = view().runs.filter((r) => r.state === 'waiting');
  assert.deepEqual(v.map((r) => [r.pid, r.ahead, r.passing, r.held, r.movable]), [[w1, 0, 0, 'limit', false], [w2, 0, 1, null, false]]);
  assert.equal(v[0]!.place, 'next, once an end-to-end place frees');
  assert.equal(v[1]!.place, 'next, once the machine has room; ahead of 1 earlier run the end-to-end limit holds (no end-to-end files)');
});

test('a new run\'s wait follows the end-to-end limit runs record, or the one the caller set', async (t) => {
  e2eRunsSetting(t, undefined);
  const { q, other, put, view } = world(t);
  const r1 = pidOf();
  await put(`callboard-test-run-${r1}.lock`, { pid: r1, started: nowMs() - 300_000, e2e: true, e2eRuns: 1, cwd: other, cost: 8 });
  writeFileSync(join(q, 'callboard-test-runs.log'), `${nowIso()} finished pid=1 took=900s cost=8 baseline=alone\n`);
  const wait = view().newWaitMs!;
  assert.ok(wait > 595_000 && wait <= 600_000, `one place, taken for 10 more minutes: ${wait}`);
  process.env['CALLBOARD_TEST_E2E_RUNS'] = '2';
  assert.equal(view().newWaitMs, 0, 'the caller\'s own setting: two places, one free');
});

test('tests first moves a waiting run, or a task\'s next run, to the head, and says who moved it; --undo puts it back', async (t) => {
  const { clock, q, home, author, other, ticket, view, move } = world(t);
  const [w1, w2, w3, old] = [pidOf(), pidOf(), pidOf(), pidOf()];
  await ticket(w1, 300_000, { cwd: other });
  await ticket(w2, 200_000, { cwd: other });
  await ticket(w3, 100_000, { cwd: author });
  await ticket(old, 50_000, { format: undefined }); // an older runner's
  const order = () => view().runs.map((r) => r.pid);
  assert.deepEqual(order(), [w1, w2, w3, old]);

  assert.match(move('demo.1', 'claude-lead'), new RegExp(`demo\\.1's waiting run \\(pid ${w3}\\) moved to the head`));
  assert.deepEqual(order(), [w3, w1, w2, old]);
  const moved = view().runs[0]!;
  assert.equal(moved.first?.by, 'claude-lead');
  assert.match(testsText(view()), /1\. pid \d+ {2}demo\.1 .*; next, once the machine has room; moved first by claude-lead 0s ago/);
  assert.throws(() => move(String(old), 'developer'), /older test runner/, "an older runner's run cannot be moved: it would not agree");
  const late = pidOf();
  await ticket(late, 10_000, { cwd: other });
  assert.match(move(String(late), 'developer'), new RegExp(`pid ${late} moved up to place 5 of the slow lane: pid ${old}, an older test runner's run that arrived before it, keeps its place ahead of it`));
  assert.match(move(String(late), 'developer', { undo: true }), /goes back to its place/);
  assert.throws(() => move('999999999', 'developer'), /no test run with pid 999999999 is waiting/);
  assert.throws(() => move('nope.1', 'developer'), /no task nope\.1/);

  clock.advance(1000); // later than demo.1's move
  assert.match(move(String(w2), 'developer'), /moved to the head of the slow lane/);
  assert.deepEqual(order(), [w2, w3, w1, old, late], 'the run moved later goes first');
  assert.match(move(String(w2), 'developer', { undo: true }), /goes back to its place/);
  assert.deepEqual(order(), [w3, w1, w2, old, late]);
  assert.match(move('demo.1', 'developer', { undo: true }), /go back to their places/);
  assert.deepEqual(order(), [w1, w2, w3, old, late]);

  // A task with no run waiting: its next run goes first.
  assert.match(move('demo.2', 'developer'), /demo\.2's next test run goes to the head of its lane when it starts waiting/);
  const v = view();
  assert.deepEqual(v.pending.map((p) => [p.task, p.by]), [['demo.2', 'developer']]);
  assert.match(testsText(v), /Next runs moved first \(no run of theirs waits yet\):\n {2}demo\.2 title demo\.2: by the developer/);
  assert.deepEqual(readQueueFiles(q).requests.map((r) => [r.task, r.home]), [['demo.2', home]]);
  assert.ok(existsSync(join(q, `callboard-test-first-${taskKey(home, 'demo.2')}.json`)));
  assert.deepEqual(view({ client: 'globex' }).pending, [], "another workspace's console does not list it");
  assert.deepEqual(readdirSync(q).filter((n) => n.endsWith('.tmp')), [], 'written whole');
});

test('undo by pid takes back the task\'s request that moved the run; a request for a run that no longer waits counts for nothing', async (t) => {
  const { q, author, other, ticket, session, view, move } = world(t);
  const [w1, w2] = [pidOf(), pidOf()];
  await ticket(w1, 300_000, { cwd: other });
  assert.match(move('demo.1', 'developer'), /demo\.1's next test run goes to the head/);
  const release = await ticket(w2, 100_000, { cwd: author, ...session('demo.1.author') });
  assert.deepEqual(view().runs.map((r) => [r.pid, r.first?.by ?? null]), [[w2, 'developer'], [w1, null]], 'its next run, once it waits');
  assert.deepEqual(view().pending, [], 'no longer pending');
  assert.match(move(String(w2), 'developer', { undo: true }), new RegExp(`pid ${w2} goes back to its place by arrival; demo\\.1's request for its next run is taken back with it`));
  assert.deepEqual(view().runs.map((r) => r.pid), [w1, w2]);

  assert.match(move(String(w2), 'developer'), /moved to the head/);
  release(); // its runner let go of the ticket: admitted, or gone
  await new Promise((r) => setTimeout(r, 200));
  assert.deepEqual(readQueueFiles(q).requests, [], 'a pid request counts only while its run waits');
});

test('a task\'s pending request moves only a run of its own sessions: a worktree another task took over since gets nothing from it', async (t) => {
  const { db, reviewer, author, ticket, session, view, move, task, part } = world(t);
  assert.match(move('demo.1', 'developer'), /demo\.1's next test run goes to the head/, 'asked while no run of demo.1 waits');
  // Then demo.1 closed, and side.2, another workspace's open task, took over its author's worktree on a new branch.
  run(db, 'UPDATE tasks SET closed_at = ? WHERE id = ?', now(), 'demo.1');
  task('side.2', 'side', 'next-work');
  part('side.2', 'author', author);
  const [byHand, ofSide, ofDemo] = [pidOf(), pidOf(), pidOf()];
  await ticket(byHand, 400_000, { cwd: author }); // started by hand in the worktree
  await ticket(ofSide, 300_000, { cwd: author, ...session('side.2.author') });
  let v = view();
  assert.deepEqual(v.runs.map((r) => [r.pid, r.task, r.first]), [[byHand, 'side.2', null], [ofSide, 'side.2', null]], 'the worktree\'s runs are side.2\'s, and none is moved');
  assert.deepEqual(v.pending.map((p) => p.task), ['demo.1'], 'still waiting for a run of demo.1');
  // A run demo.1's own reviewer session starts takes it.
  await ticket(ofDemo, 100_000, { cwd: reviewer, ...session('demo.1.reviewer') });
  v = view();
  assert.deepEqual(v.runs.map((r) => [r.pid, r.task, r.first?.task ?? null]), [[ofDemo, 'demo.1', 'demo.1'], [byHand, 'side.2', null], [ofSide, 'side.2', null]]);
  assert.match(move(String(ofSide), 'developer', { undo: true }), /was not moved first; nothing to undo/);
});

test('a run of another Callboard home\'s session is no task of this home: not shown as one, not moved for one, not a delegate\'s, and its home\'s request stays', async (t) => {
  const { q, db, reviewer, ticket, session, view, move } = world(t);
  const elsewhere = 'another-home-id';
  const foreign = pidOf();
  // Of a task with the same ID as this home's demo.1, in demo.1's reviewer worktree.
  await ticket(foreign, 200_000, { cwd: reviewer, ...session('demo.1.reviewer', elsewhere) });
  // Its own home asked for its task's next run.
  const req = taskReq('demo.1', nowMs(), elsewhere);
  writeFileSync(join(q, `callboard-test-first-${req.key}.json`), JSON.stringify({ at: req.at, by: 'developer', task: 'demo.1', home: elsewhere }));
  const v = view();
  assert.deepEqual(v.runs.map((r) => [r.pid, r.task, r.workspace, r.first?.task ?? null]), [[foreign, null, null, 'demo.1']], 'moved by its own home\'s request, but none of this home\'s tasks');
  assert.deepEqual(v.pending, [], 'another home\'s request is not this home\'s to list');
  const acme = view({ client: 'acme' });
  assert.deepEqual([acme.runs, acme.others], [[], { running: 0, waiting: 1, quick: 0 }], 'demo.1\'s workspace counts it as another\'s');
  assert.deepEqual(waitingRunTask(db, foreign, q), { found: true, task: null }, 'so moving it is the developer\'s, never a delegate\'s for demo.1');
  assert.match(move('demo.1', 'developer'), /demo\.1's next test run goes to the head of its lane when it starts waiting/, 'demo.1 has no run waiting: the foreign one is not taken for it');
  assert.match(move(String(foreign), 'developer', { undo: true }), /was not moved first; nothing to undo/);
  assert.ok(existsSync(join(q, `callboard-test-first-${req.key}.json`)), 'its own home\'s request is not this home\'s to take back');
});

test('a session launched before homes had an identity is no task\'s: not shown as one, not a delegate\'s, and it takes no task\'s request', async (t) => {
  // The runner's reading of its environment.
  assert.equal(runSession({}), null, 'started by hand');
  assert.deepEqual(runSession({ CALLBOARD_TASK: 'side.1', CALLBOARD_PARTICIPANT: 'side.1.author' }), { task: 'side.1', home: null, participant: 'side.1.author' }, 'a session, its home unknown');
  assert.deepEqual(runSession({ CALLBOARD_TASK: 'side.1', CALLBOARD_PARTICIPANT: 'side.1.author', CALLBOARD_HOME_ID: 'h' }), { task: 'side.1', home: 'h', participant: 'side.1.author' });

  const { q, db, author, ticket, view, move } = world(t);
  assert.match(move('demo.1', 'developer'), /demo\.1's next test run goes to the head/);
  const [foreign, own] = [pidOf(), pidOf()];
  // In demo.1's author worktree: a session of another workspace's task, and one of demo.1's own, both launched before the upgrade.
  await ticket(foreign, 200_000, { cwd: author, session: { task: 'side.1', home: null, participant: 'side.1.author' } });
  await ticket(own, 100_000, { cwd: author, session: { task: 'demo.1', home: null, participant: 'demo.1.author' } });
  const v = view();
  assert.deepEqual(v.runs.map((r) => [r.pid, r.task, r.workspace, r.first]), [[foreign, null, null, null], [own, null, null, null]], 'neither is the worktree owner\'s, nor its session\'s: its home is not known');
  assert.deepEqual(v.pending.map((p) => p.task), ['demo.1'], 'and neither takes demo.1\'s request');
  const acme = view({ client: 'acme' });
  assert.deepEqual([acme.runs, acme.others], [[], { running: 0, waiting: 2, quick: 0 }], 'demo.1\'s workspace counts them as others\'');
  assert.deepEqual(waitingRunTask(db, foreign, q), { found: true, task: null }, 'so moving it is the developer\'s, never a delegate\'s');
});

test('a home is its database\'s identity, not a path: reached through a symlink it is the same home, and a symlink moved to another home takes nothing of the first', async (t) => {
  const { dir, q, db, home, author, ticket, session } = world(t);
  assert.match(home, /^[0-9a-f-]{36}$/, 'made when the database was first opened');
  // The developer's "current" symlink names this home; the same database through it is the same home.
  const current = join(dir, 'current');
  symlinkSync(dir, current);
  const viaLink = openDb(join(current, 'callboard.db'));
  t.after(() => viaLink.close());
  assert.equal(homeId(viaLink), home);
  // Asked through the symlink, while no run of demo.1 waits.
  assert.match(moveFirst(viaLink, 'demo.1', 'developer', { dir: q }), /demo\.1's next test run goes to the head/);
  // Then "current" is moved to another home, which has a demo.1 too; one of its sessions starts a run.
  const other = tempDir(t);
  const otherDb = openDb(join(other, 'callboard.db'));
  t.after(() => otherDb.close());
  const otherHome = homeId(otherDb)!;
  assert.notEqual(otherHome, home, 'each home its own');
  run(otherDb, 'INSERT INTO clients (name) VALUES (?)', 'acme');
  run(otherDb, 'INSERT INTO initiatives (id, name, client, goal, created_at) VALUES (?, ?, ?, ?, ?)', 'demo', 'Demo', 'acme', 'g', now());
  run(otherDb, 'INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', 'demo.1', 'demo', other, 'b', 'main', 't', now());
  const [theirs, ours] = [pidOf(), pidOf()];
  await ticket(theirs, 200_000, { cwd: '/nowhere/known', ...session('demo.1.author', otherHome) });
  const fromOther = testQueueView(otherDb, { dir: q });
  assert.deepEqual(fromOther.runs.map((r) => [r.pid, r.task, r.first]), [[theirs, 'demo.1', null]], 'the other home\'s demo.1 does not take the first home\'s request');
  assert.deepEqual(fromOther.pending, []);
  assert.deepEqual(testQueueView(db, { dir: q }).pending.map((p) => p.task), ['demo.1'], 'it still waits for the first home\'s run');
  // A run of the first home's own demo.1 session takes it, read through the symlink or not.
  await ticket(ours, 100_000, { cwd: author, ...session('demo.1.author') });
  for (const d of [db, viaLink]) assert.deepEqual(testQueueView(d, { dir: q }).runs.map((r) => [r.pid, r.first?.task ?? null]), [[ours, 'demo.1'], [theirs, null]]);
});

test('a task\'s one request moves the earliest of its waiting runs only, author\'s or reviewer\'s', async (t) => {
  const { author, reviewer, other, ticket, session, view, move } = world(t);
  assert.match(move('demo.1', 'developer'), /demo\.1's next test run goes to the head/);
  const [unrelated, a, r] = [pidOf(), pidOf(), pidOf()];
  await ticket(unrelated, 300_000, { cwd: other });
  await ticket(a, 200_000, { cwd: author, ...session('demo.1.author') });
  await ticket(r, 100_000, { cwd: reviewer, ...session('demo.1.reviewer') });
  const v = view().runs;
  assert.deepEqual(v.map((x) => [x.pid, x.role, x.position, x.ahead, x.first?.by ?? null]), [
    [a, 'author', 1, 0, 'developer'], [unrelated, 'author', 2, 1, null], [r, 'reviewer', 3, 2, null],
  ], 'the author\'s run goes first, and the reviewer\'s keeps its place behind the run that arrived before it');
});

test('tests first reads the queue and writes its request under the admission lock: while a check holds it, nothing changes', async (t) => {
  const { q, author, put, ticket, move } = world(t);
  const w1 = pidOf();
  await ticket(w1, 100_000, { cwd: author });
  const release = await put('callboard-test-admit.lock', {}); // an admission check, holding the lock
  assert.throws(() => move(String(w1), 'developer', { waitS: 1 }), /the test queue is busy.*nothing changed/);
  assert.deepEqual(readdirSync(q).filter((n) => n.startsWith('callboard-test-first-')), []);
  release();
  await new Promise((r) => setTimeout(r, 200));
  assert.match(move(String(w1), 'developer', { waitS: 5 }), /moved to the head/);
});

test('a reader that cannot write the queue\'s directory, or finds the admission lock busy, still judges runs by their locks; reading makes no file', async (t) => {
  const { q, author, put, ticket, view } = world(t);
  const empty = view();
  assert.deepEqual([empty.runs, readdirSync(q)], [[], []], 'an empty queue: no admission lock is made');
  const [r1, w1] = [pidOf(), pidOf()];
  writeFileSync(join(q, 'callboard-test-admit.lock'), '');
  await put(`callboard-test-run-${r1}.lock`, { pid: r1, started: nowMs(), e2e: true, e2eRuns: 2, cwd: author, cost: 8 });
  await ticket(w1, 100_000, { cwd: author });
  const listed = [[r1, 'running'], [w1, 'waiting']];
  // Read-only, as a sandbox binds it: the files can be opened to read, never to write.
  for (const n of readdirSync(q)) chmodSync(join(q, n), 0o444);
  chmodSync(q, 0o555);
  try {
    assert.deepEqual(view().runs.map((r) => [r.pid, r.state]), listed, 'pids this reader cannot see, alive by their held locks');
  } finally {
    chmodSync(q, 0o755);
    chmodSync(join(q, 'callboard-test-admit.lock'), 0o644);
  }
  // An admission check holding the lock past the reader's wait: the locks still decide.
  await put('callboard-test-admit.lock', {});
  assert.deepEqual(view().runs.map((r) => [r.pid, r.state]), listed);
});

/** A process in a fake /proc: node test/run.ts in `cwd` unless `args` says otherwise, started 10 minutes ago on a machine up for an hour. */
function fakeProc(proc: string, pid: number, p: { ppid?: number; cwd: string; env: Record<string, string>; args?: string[] }): void {
  const d = join(proc, String(pid));
  mkdirSync(d, { recursive: true });
  writeFileSync(join(proc, 'uptime'), '3600.00 3600.00\n');
  writeFileSync(join(d, 'stat'), `${pid} (node) S ${[p.ppid ?? 1, ...Array(17).fill(0), 300_000].join(' ')}\n`);
  writeFileSync(join(d, 'cmdline'), [...(p.args ?? ['node', '--disable-warning=ExperimentalWarning', 'test/run.ts', '--quick']), ''].join('\0'));
  writeFileSync(join(d, 'environ'), Object.entries(p.env).map(([k, v]) => `${k}=${v}\0`).join(''));
  symlinkSync(p.cwd, join(d, 'cwd'));
}

test('callboard tests names the runs that wait in a queue directory of their own, with the directory and the task, and none that the runner\'s own tests start', (t) => {
  const { dir, q, db, home, author, other } = world(t);
  const proc = join(dir, 'proc');
  const own = join(dir, 'own-queue');
  // The run's root of this very test is a cb-run-* directory, as is what the runner's tests give the runs they start: these are named outright.
  const at = (name: string) => `/elsewhere/${name}`;
  for (const w of [author, other]) {
    mkdirSync(join(w, 'test'));
    for (const f of ['run.ts', 'admission.ts']) writeFileSync(join(w, 'test', f), '');
  }
  mkdirSync(own);
  const session = { CALLBOARD_TASK: 'demo.1', CALLBOARD_HOME_ID: home, CALLBOARD_PARTICIPANT: 'demo.1.author' };
  fakeProc(proc, 101, { cwd: author, env: { XDG_RUNTIME_DIR: at('mine'), ...session } });
  // Started by hand, in side.1's worktree, with no XDG_RUNTIME_DIR: the queue is in its temp directory.
  fakeProc(proc, 102, { cwd: other, env: { TMPDIR: at('tmp') } });
  // In this queue (by another name of the directory too), whether or not its files say so yet.
  symlinkSync(q, join(dir, 'queue-link'));
  fakeProc(proc, 103, { cwd: author, env: { XDG_RUNTIME_DIR: q } });
  fakeProc(proc, 104, { cwd: author, env: { XDG_RUNTIME_DIR: join(dir, 'queue-link') } });
  // The runner's own tests' runs: under another run, or with a queue in a test run's directory.
  fakeProc(proc, 105, { ppid: 103, cwd: author, env: { XDG_RUNTIME_DIR: at('nested') } });
  fakeProc(proc, 106, { cwd: author, env: { XDG_RUNTIME_DIR: '/dev/shm/cb-run-abc123/cb-test-x' } });
  // No runner: a shell and an editor that name one, and another project's test/run.ts.
  fakeProc(proc, 107, { cwd: author, env: { XDG_RUNTIME_DIR: at('sh') }, args: ['sh', '-c', 'node test/run.ts'] });
  fakeProc(proc, 108, { cwd: author, env: { XDG_RUNTIME_DIR: at('tsc') }, args: ['node', 'tsc.js', 'test/run.ts'] });
  fakeProc(proc, 109, { cwd: dir, env: { XDG_RUNTIME_DIR: at('none') } });

  const v = testQueueView(db, { dir: q, proc });
  assert.deepEqual(v.apart.map((r) => [r.pid, r.task, r.role, r.queue, r.forMs]), [
    [101, 'demo.1', 'author', at('mine'), 600_000],
    [102, 'side.1', 'author', at('tmp'), 600_000],
  ]);
  const text = testsText(v);
  assert.match(text, /\nNot in this queue \(a queue directory of their own, so neither waits for the other, but they use the same machine\):\n {2}pid 101 {2}demo\.1 title demo\.1 \(author\): started 10m ago, queue directory \/elsewhere\/mine\n {2}pid 102 {2}side\.1 title side\.1 \(author\): started 10m ago, queue directory \/elsewhere\/tmp\n/);
  assert.match(text, /\nNo test run is in progress or waiting in this queue\.\n/);

  // A workspace is told of its own runs, and how many there are besides, with no other's names.
  const acme = testQueueView(db, { dir: q, proc, client: 'acme' });
  assert.deepEqual([acme.apart.map((r) => r.pid), acme.apartOthers], [[101], 1]);
  assert.match(testsText(acme), /queue directory \/elsewhere\/mine\n {2}and 1 run not of this workspace\n/);
  assert.doesNotMatch(testsText(acme), /side\.1|elsewhere\/tmp/);

  // The console's board says nothing of them, nor does a view of a queue a test names.
  assert.deepEqual(testQueueView(db, { dir: q, proc, coarse: true }).apart, []);
  assert.deepEqual(testQueueView(db, { dir: q }).apart, []);
});
