// test/run.ts's queue: the cap on runs at once and on runs with end-to-end
// files, first come, first served, a run or a waiter killed with kill -9,
// and an older runner's slot, on fake /proc files; the queue as callboard
// tests shows it, and a run moved to its head.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { spawnSync } from '../src/spawn.ts';
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.ts';
import { moveFirst, testQueueView } from '../src/testqueue.ts';
import { taskKey } from '../src/core/testqueue.ts';
import { ROOT } from './base.ts';
import { atEnd, logLines, machine, quick, recordCosts, runner, testDir, until } from './runner-helpers.ts';
import { noSockets } from './sockets.ts';

test('the cap holds, and a run killed with kill -9 frees its place', async (t) => {
  const dir = testDir(t);
  const env = { ...machine(t, dir).env, CALLBOARD_TEST_SLOTS: '1' };
  const a = runner(t, dir, 'a', env);
  await until('the first test runs', () => a.testPid() !== null);
  const b = runner(t, dir, 'b', env);
  await until('the second says why it waits', () => /waiting for the machine/.test(b.stderr()));
  assert.match(b.stderr(), /1 run in progress, at most 1 at once \(CALLBOARD_TEST_SLOTS\)/);
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(b.testPid(), null, 'the cap holds it');

  const openOf = join(dir, `callboard-test-run-${a.child.pid}.files`);
  await until('the first says which file it runs', () => existsSync(openOf));
  a.child.kill('SIGKILL');
  await a.exited;
  await until('the second runs', () => b.testPid() !== null);
  assert.ok(!existsSync(openOf), 'which files the killed run had open went with its place');
  assert.ok(!existsSync(join(dir, `callboard-test-run-${a.child.pid}.lock`)), "the killed run's lock file was removed");
});

test('first come, first served: an earlier waiter starts before a later one that checks more often', async (t) => {
  const dir = testDir(t);
  const env = { ...machine(t, dir).env, CALLBOARD_TEST_SLOTS: '1' };
  const a = runner(t, dir, 'a', env);
  await until('the first test runs', () => a.testPid() !== null);
  const b = runner(t, dir, 'b', { ...env, CALLBOARD_TEST_CHECK_MS: '3000' }); // checks rarely
  await until('the second waits', () => /waiting for the machine/.test(b.stderr()));
  const c = runner(t, dir, 'c', env); // checks every 200 ms
  await until('the third waits behind it', () => /1 earlier run waiting first/.test(c.stderr()));
  a.release();
  assert.equal(await a.exited, 0);
  await until('the second runs', () => b.testPid() !== null, 30_000);
  assert.equal(c.testPid(), null, 'the later waiter did not go first');
  const order = logLines(dir).filter((l) => / admitted /.test(l)).map((l) => Number(/ pid=(\d+) /.exec(l)![1]));
  assert.deepEqual(order, [a.child.pid, b.child.pid]);
  b.release();
  await until('the third runs', () => c.testPid() !== null);
});

test("a waiter killed with kill -9 loses its place, and the next waiter's ticket counts", async (t) => {
  const dir = testDir(t);
  const env = { ...machine(t, dir).env, CALLBOARD_TEST_SLOTS: '1' };
  const a = runner(t, dir, 'a', env);
  await until('the first test runs', () => a.testPid() !== null);
  const b = runner(t, dir, 'b', env);
  await until('the second waits', () => /waiting for the machine/.test(b.stderr()));
  const c = runner(t, dir, 'c', env);
  await until('the third waits behind it', () => /1 earlier run waiting first/.test(c.stderr()));
  b.child.kill('SIGKILL');
  await b.exited;
  a.release();
  assert.equal(await a.exited, 0);
  await until('the third runs', () => c.testPid() !== null);
  assert.equal(b.testPid(), null);
  assert.ok(!existsSync(join(dir, `callboard-test-wait-${b.child.pid}.ticket`)), "the dead waiter's ticket was removed");
});

/** A run of the slow lane: its end-to-end file, on record, costs more than the rest of the suite. Recorded anew each time, as a run that passed records what it really cost. */
function slowRun(t: TestContext, dir: string, name: string, env: NodeJS.ProcessEnv) {
  recordCosts(dir, ROOT, { 'test/fixtures/runner/e2e-still-running.ts': { cpu: 10_000, took: 10_000 } });
  return runner(t, dir, name, env, 'e2e-still-running.ts');
}

/** The test queue as callboard tests shows it, read from the test's lock directory. */
function queueOf(t: TestContext, dir: string) {
  const db = openDb(join(dir, 'queue.db'));
  atEnd(t, () => db.close());
  return { db, runs: () => testQueueView(db, { dir }).runs };
}

test('a waiting run is listed with its place and why it waits, moves to running once admitted, and one killed disappears', async (t) => {
  const dir = testDir(t);
  const env = { ...machine(t, dir).env, CALLBOARD_TEST_SLOTS: '1' };
  const q = queueOf(t, dir);
  const a = runner(t, dir, 'a', env);
  await until('the first test runs', () => a.testPid() !== null);
  const b = runner(t, dir, 'b', env);
  await until('the second waits', () => /waiting for the machine/.test(b.stderr()));
  const c = runner(t, dir, 'c', env);
  await until('the third waits behind it', () => /1 earlier run waiting first/.test(c.stderr()));
  await until('both say why in the queue', () => q.runs().filter((r) => r.state === 'waiting' && r.why).length === 2);
  const runs = q.runs();
  assert.deepEqual(runs.map((r) => [r.pid, r.state, r.position]), [[a.child.pid, 'running', null], [b.child.pid, 'waiting', 1], [c.child.pid, 'waiting', 2]]);
  assert.match(runs[1]!.why!, /at most 1 at once \(CALLBOARD_TEST_SLOTS\)/);
  assert.match(runs[2]!.why!, /1 earlier run waiting first/);
  assert.equal(runs[1]!.dir, ROOT.replace(homedir(), '~'), 'the directory it tests');
  assert.equal(runs[1]!.kind, '1 file named, no end-to-end files');

  c.child.kill('SIGKILL');
  await c.exited;
  assert.deepEqual(q.runs().map((r) => r.pid), [a.child.pid, b.child.pid], 'a waiter killed outright is gone from the list at once');
  a.release();
  await until('the second runs', () => q.runs().some((r) => r.pid === b.child.pid && r.state === 'running'));
  assert.deepEqual(q.runs().map((r) => [r.pid, r.state]), [[b.child.pid, 'running']]);
  // Its run lock is written just before its ticket goes.
  await until('why it waited goes with its ticket', () => !existsSync(join(dir, `callboard-test-wait-${b.child.pid}.why`)) && !existsSync(join(dir, `callboard-test-wait-${b.child.pid}.ticket`)));
});

test('a waiting run is listed by the files it runs: each path once, a glob as the files it takes in, options as none, and with no end-to-end file as that', async (t) => {
  if (noSockets(t)) return;
  const dir = testDir(t);
  const env = { ...machine(t, dir).env, CALLBOARD_TEST_SLOTS: '1' };
  const q = queueOf(t, dir);
  const a = runner(t, dir, 'a', env);
  await until('the first test runs', () => a.testPid() !== null);
  // npm test's arguments on the quick fixture's project (unit, CLI, and two end-to-end files), each run waiting behind the first.
  const asked: [string[], string][] = [
    [['--test-name-pattern', 'unit'], 'full suite'], // options only: the whole suite
    [['test/*.test.ts'], '4 files named'], // one glob, as a shell passes it quoted
    [['test/cli-pass.test.ts', './test/cli-pass.test.ts', 'test/unit.test.ts'], '2 files named, no end-to-end files'], // a CLI file is not an end-to-end one
  ];
  const runs = [];
  for (const [args] of asked) {
    runs.push(quick(t, dir, args, env, 'full'));
    await until(`the run of ${args.join(' ')} waits`, () => q.runs().filter((r) => r.state === 'waiting').length === runs.length);
  }
  // The fast lane is listed first: of these, the run of two files.
  assert.deepEqual(q.runs().filter((r) => r.state === 'waiting').map((r) => r.kind), [asked[2]![1], asked[0]![1], asked[1]![1]]);
  a.release();
  for (const r of runs) await r;
});

test('a run moved to the head of the queue is admitted before earlier waiters, and the rest follow in order', async (t) => {
  const dir = testDir(t);
  const env = { ...machine(t, dir).env, CALLBOARD_TEST_SLOTS: '1' };
  const q = queueOf(t, dir);
  const a = runner(t, dir, 'a', env);
  await until('the first test runs', () => a.testPid() !== null);
  const b = runner(t, dir, 'b', env);
  await until('the second waits', () => /waiting for the machine/.test(b.stderr()));
  const c = runner(t, dir, 'c', env);
  await until('the third waits behind it', () => /1 earlier run waiting first/.test(c.stderr()));
  assert.match(moveFirst(q.db, String(c.child.pid), 'developer', { dir }), /moved to the head of the fast lane/);
  assert.deepEqual(q.runs().filter((r) => r.state === 'waiting').map((r) => r.pid), [c.child.pid, b.child.pid], 'listed first at once');
  await until('the third says it was moved', () => /moved to the head of the queue by the developer/.test(c.stderr()));
  await until('the second counts it ahead', () => /1 earlier run waiting first/.test(b.stderr()));
  a.release();
  await until('the third runs', () => c.testPid() !== null);
  assert.equal(b.testPid(), null, 'the earlier waiter did not go first');
  const admitted = logLines(dir).filter((l) => / admitted /.test(l));
  assert.match(admitted.at(-1)!, new RegExp(` admitted pid=${c.child.pid} .* first=developer$`));
  assert.ok(!readdirSync(dir).some((n) => n.startsWith('callboard-test-first-')), 'the request is spent');
  assert.equal(q.runs().find((r) => r.pid === c.child.pid)?.first?.by, 'developer', 'the running run still says who moved it');
  c.release();
  await until('the second runs next: no waiter is stuck', () => b.testPid() !== null);
});

test('a task\'s request moves only the earliest of its runs waiting, started from its sessions; the run admitted spends it', async (t) => {
  const dir = testDir(t);
  const env = { ...machine(t, dir).env, CALLBOARD_TEST_SLOTS: '1' };
  const home = 'the-home-id'; // as Callboard gives its sessions, in CALLBOARD_HOME_ID
  const ofTask = (role: string) => ({ ...env, CALLBOARD_TASK: 'demo.1', CALLBOARD_PARTICIPANT: `demo.1.${role}`, CALLBOARD_HOME_ID: home });
  const a = runner(t, dir, 'a', env);
  await until('the first test runs', () => a.testPid() !== null);
  const b = runner(t, dir, 'b', env); // started by hand
  await until('the second waits', () => /waiting for the machine/.test(b.stderr()));
  const c = runner(t, dir, 'c', ofTask('author'));
  await until('the third waits', () => /1 earlier run waiting first/.test(c.stderr()));
  const d = runner(t, dir, 'd', ofTask('reviewer'));
  await until('the fourth waits', () => /2 earlier runs waiting first/.test(d.stderr()));
  // As callboard tests first demo.1 writes it while no run of demo.1 waits.
  const file = join(dir, `callboard-test-first-${taskKey(home, 'demo.1')}.json`);
  writeFileSync(`${file}.tmp`, JSON.stringify({ at: Date.now(), by: 'developer', task: 'demo.1', home }));
  renameSync(`${file}.tmp`, file);
  await until('the author\'s run says it was moved', () => /moved to the head of the queue by the developer/.test(c.stderr()));
  const q = queueOf(t, dir);
  assert.deepEqual(q.runs().filter((r) => r.state === 'waiting').map((r) => [r.pid, r.ahead, r.first?.task ?? null]),
    [[c.child.pid, 0, 'demo.1'], [b.child.pid, 1, null], [d.child.pid, 2, null]], 'the reviewer\'s run keeps its place');
  await until('the reviewer\'s run counts two ahead', () => q.runs().find((r) => r.pid === d.child.pid)?.why?.includes('2 earlier runs waiting first') === true);
  a.release();
  await until('the author\'s run starts', () => c.testPid() !== null);
  assert.match(logLines(dir).filter((l) => / admitted /.test(l)).at(-1)!, new RegExp(` admitted pid=${c.child.pid} .* first=developer$`));
  assert.ok(!existsSync(file), 'the request is spent');
  c.release();
  await until('the run started by hand goes next, not the reviewer\'s', () => b.testPid() !== null);
  assert.equal(d.testPid(), null);
  assert.match(logLines(dir).filter((l) => / admitted /.test(l)).at(-1)!, new RegExp(` admitted pid=${b.child.pid} .* passed-core-min=0\\.0$`));
});

test('two slow runs with end-to-end files start side by side, and a third waits; a fast run starts beside them, and ahead of the third', async (t) => {
  if (noSockets(t)) return;
  const dir = testDir(t);
  const m = machine(t, dir);
  const slot = join(dir, 'callboard-test-slot-1.lock');
  const a = slowRun(t, dir, 'a', m.env);
  await until('the first test runs', () => a.testPid() !== null);
  assert.match(logLines(dir)[0]!, / cost=1 e2e=yes /);
  // It holds the older runner's slot, so that runner waits too, under its own pid, so it is not counted twice.
  assert.equal(spawnSync('flock', ['-n', slot, 'true']).status, 1);
  assert.equal(readFileSync(slot, 'utf8'), String(a.child.pid));

  const b = slowRun(t, dir, 'b', m.env);
  await until('a second run with end-to-end files starts beside it', () => b.testPid() !== null);
  assert.match(logLines(dir).at(-1)!, new RegExp(` admitted pid=${b.child.pid} .* in-progress=1 cost=1 e2e=yes `));
  assert.equal(readFileSync(slot, 'utf8'), String(a.child.pid), 'the slot stays with the first');
  const c = runner(t, dir, 'c', m.env); // unit files only
  await until('a fast run starts beside them', () => c.testPid() !== null);
  assert.match(logLines(dir).at(-1)!, new RegExp(` admitted pid=${c.child.pid} .* in-progress=2 cost=0\\.5 e2e=no lane=fast `));

  const d = slowRun(t, dir, 'd', m.env);
  await until('the third says why it waits', () => /waiting for the machine/.test(d.stderr()));
  assert.match(d.stderr(), /3 runs in progress, 2 runs are in their end-to-end tests \(at most 2 runs with end-to-end tests at once; set CALLBOARD_TEST_E2E_RUNS to change it\); next check/);
  const e = runner(t, dir, 'e', m.env); // behind the third in line
  await until('a fast run goes ahead of the third', () => e.testPid() !== null);
  assert.equal(e.stderr().includes('waiting'), false);
  assert.match(logLines(dir).at(-1)!, new RegExp(` admitted pid=${e.child.pid} .* lane=fast .* passed-core-min=0\\.0$`));
  e.release();
  c.release();
  a.release();
  assert.equal(await a.exited, 0);
  await until('the third runs', () => d.testPid() !== null);
  assert.equal(readFileSync(slot, 'utf8'), String(d.child.pid), 'the free slot went to the third');
});

test('CALLBOARD_TEST_E2E_RUNS=1 runs one slow run with end-to-end files at a time, however idle the machine', async (t) => {
  if (noSockets(t)) return;
  const dir = testDir(t);
  const env = { ...machine(t, dir).env, CALLBOARD_TEST_E2E_RUNS: '1' };
  const a = slowRun(t, dir, 'a', env);
  await until('the first test runs', () => a.testPid() !== null);
  const b = slowRun(t, dir, 'b', env);
  await until('the second says why it waits', () => /waiting for the machine/.test(b.stderr()));
  assert.match(b.stderr(), /1 run in progress, 1 run is in its end-to-end tests \(at most 1 run with end-to-end tests at once; set CALLBOARD_TEST_E2E_RUNS to change it\); next check/);
  a.release();
  assert.equal(await a.exited, 0);
  await until('the second runs', () => b.testPid() !== null);
});

test("a slow run with end-to-end files waits while an older runner holds its slot", async (t) => {
  if (noSockets(t)) return;
  const dir = testDir(t);
  const m = machine(t, dir);
  // The runner before this one: a flock on slot 1 for its whole run, nothing written into it.
  const old = spawn('flock', [join(dir, 'callboard-test-slot-1.lock'), '-c', 'echo held; exec cat'], { stdio: ['pipe', 'pipe', 'ignore'] });
  atEnd(t, () => old.kill());
  await new Promise<void>((ok) => old.stdout!.once('data', () => ok()));
  const a = slowRun(t, dir, 'a', m.env);
  await until('it says why it waits', () => /a run of an older test runner is in progress, and that runner runs alone/.test(a.stderr()));
  assert.match(a.stderr(), /1 run in progress/);
  assert.equal(a.testPid(), null);
  old.stdin!.end();
  await until('it runs once the older runner is done', () => a.testPid() !== null);
});

test('a waiting run registers its ticket under the admission lock, so no check can sweep it half made', async (t) => {
  const dir = testDir(t);
  const m = machine(t, dir);
  // Another run's admission check, holding the lock.
  const check = spawn('flock', [join(dir, 'callboard-test-admit.lock'), '-c', 'echo held; exec cat'], { stdio: ['pipe', 'pipe', 'ignore'] });
  atEnd(t, () => check.kill());
  await new Promise<void>((ok) => check.stdout!.once('data', () => ok()));
  const a = runner(t, dir, 'a', m.env);
  await new Promise((r) => setTimeout(r, 1500));
  assert.ok(!existsSync(join(dir, `callboard-test-wait-${a.child.pid}.ticket`)), 'no ticket while another check holds the lock');
  check.stdin!.end();
  await until('the run starts once the check is done', () => a.testPid() !== null);
  assert.ok(!existsSync(join(dir, `callboard-test-wait-${a.child.pid}.ticket`)), 'admitted, it leaves the line');
});

test('a reader that tries a new ticket\'s lock as its run registers does not lose the run its place: the run waits a moment for its lock', async (t) => {
  const dir = testDir(t);
  const m = machine(t, dir);
  const a = runner(t, dir, 'a', m.env);
  // callboard tests, outside the admission lock, trying the ticket's lock just as the run makes it.
  const file = join(dir, `callboard-test-wait-${a.child.pid}.ticket`);
  writeFileSync(file, '');
  const reader = spawn('flock', [file, '-c', 'echo held; exec cat'], { stdio: ['pipe', 'pipe', 'ignore'] });
  atEnd(t, () => reader.kill());
  await new Promise<void>((ok) => reader.stdout!.once('data', () => ok()));
  await until('the run writes its ticket', () => readFileSync(file, 'utf8').includes('"arrived"'));
  await new Promise((r) => setTimeout(r, 300));
  reader.stdin!.end();
  await until('the run starts', () => a.testPid() !== null);
  assert.ok(existsSync(join(dir, `callboard-test-run-${a.child.pid}.lock`)), 'admitted from its ticket, with its own run lock');
  assert.ok(!existsSync(join(dir, 'callboard-test-run.lock')), 'not by the fallback of a run that could not hold its ticket');
});
