// test/run.ts's queue: the cap on runs at once and on runs with end-to-end
// files, first come, first served, a run or a waiter killed with kill -9,
// and an older runner's slot, on fake /proc files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atEnd, logLines, machine, runner, testDir, until } from './runner-helpers.ts';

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

  a.child.kill('SIGKILL');
  await a.exited;
  await until('the second runs', () => b.testPid() !== null);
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

test('two runs with end-to-end files start side by side, and a third waits; a unit-only run starts beside them, and ahead of the third', async (t) => {
  const dir = testDir(t);
  const m = machine(t, dir);
  const slot = join(dir, 'callboard-test-slot-1.lock');
  const a = runner(t, dir, 'a', m.env, 'e2e-still-running.ts');
  await until('the first test runs', () => a.testPid() !== null);
  assert.match(logLines(dir)[0]!, / cost=1 e2e=yes /);
  // It holds the older runner's slot, so that runner waits too, under its own pid, so it is not counted twice.
  assert.equal(spawnSync('flock', ['-n', slot, 'true']).status, 1);
  assert.equal(readFileSync(slot, 'utf8'), String(a.child.pid));

  const b = runner(t, dir, 'b', m.env, 'e2e-still-running.ts');
  await until('a second run with end-to-end files starts beside it', () => b.testPid() !== null);
  assert.match(logLines(dir).at(-1)!, new RegExp(` admitted pid=${b.child.pid} .* in-progress=1 cost=1 e2e=yes `));
  assert.equal(readFileSync(slot, 'utf8'), String(a.child.pid), 'the slot stays with the first');
  const c = runner(t, dir, 'c', m.env); // unit files only
  await until('a unit-only run starts beside them', () => c.testPid() !== null);
  assert.match(logLines(dir).at(-1)!, new RegExp(` admitted pid=${c.child.pid} .* in-progress=2 cost=0\\.5 e2e=no `));

  const d = runner(t, dir, 'd', m.env, 'e2e-still-running.ts');
  await until('the third says why it waits', () => /waiting for the machine/.test(d.stderr()));
  assert.match(d.stderr(), /3 runs in progress, 2 runs are in their end-to-end tests \(at most 2 runs with end-to-end tests at once; set CALLBOARD_TEST_E2E_RUNS to change it\); next check/);
  const e = runner(t, dir, 'e', m.env); // unit files only, behind the third in line
  await until('a unit-only run goes ahead of the third', () => e.testPid() !== null);
  assert.match(e.stderr(), /^starting ahead of 1 earlier run that waits on the end-to-end limit \(this run has unit files only\): CPU /m);
  assert.match(logLines(dir).at(-1)!, new RegExp(` admitted pid=${e.child.pid} .* e2e=no .* passed=1$`));
  e.release();
  c.release();
  a.release();
  assert.equal(await a.exited, 0);
  await until('the third runs', () => d.testPid() !== null);
  assert.equal(readFileSync(slot, 'utf8'), String(d.child.pid), 'the free slot went to the third');
});

test('CALLBOARD_TEST_E2E_RUNS=1 runs one run with end-to-end files at a time, however idle the machine', async (t) => {
  const dir = testDir(t);
  const env = { ...machine(t, dir).env, CALLBOARD_TEST_E2E_RUNS: '1' };
  const a = runner(t, dir, 'a', env, 'e2e-still-running.ts');
  await until('the first test runs', () => a.testPid() !== null);
  const b = runner(t, dir, 'b', env, 'e2e-still-running.ts');
  await until('the second says why it waits', () => /waiting for the machine/.test(b.stderr()));
  assert.match(b.stderr(), /1 run in progress, 1 run is in its end-to-end tests \(at most 1 run with end-to-end tests at once; set CALLBOARD_TEST_E2E_RUNS to change it\); next check/);
  a.release();
  assert.equal(await a.exited, 0);
  await until('the second runs', () => b.testPid() !== null);
});

test("a run with end-to-end files waits while an older runner holds its slot", async (t) => {
  const dir = testDir(t);
  const m = machine(t, dir);
  // The runner before this one: a flock on slot 1 for its whole run, nothing written into it.
  const old = spawn('flock', [join(dir, 'callboard-test-slot-1.lock'), '-c', 'echo held; exec cat'], { stdio: ['pipe', 'pipe', 'ignore'] });
  atEnd(t, () => old.kill());
  await new Promise<void>((ok) => old.stdout!.once('data', () => ok()));
  const a = runner(t, dir, 'a', m.env, 'e2e-still-running.ts');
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
