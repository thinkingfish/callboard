// test/run.ts's admission: a run starts when the machine has room for it,
// judged from fake /proc files, not the machine this suite runs on, and
// learns what a run adds from the runs before it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { logLines, machine, runner, testDir, until } from './runner-helpers.ts';

/** A wait whose only reason is an earlier run's ticket, or the admission that ends it, on the idle 16-core fixture. */
const FIFO_ONLY = /^(waiting for the machine: CPU \d+\.\d of 16 cores busy(, plus [\d.]+ for a run started in the last \d+ s)?, (0 runs|1 run) in progress, 1 earlier run waiting first; next check in [\d.]+ s|admitted after waiting [\d.]+ s: CPU \d+\.\d of 16 cores busy(, plus [\d.]+ for a run started in the last \d+ s)?, (0 runs|1 run) in progress)$/;

test('two runs started at once on an idle machine both run, and each admission is logged', async (t) => {
  const dir = testDir(t);
  const m = machine(t, dir);
  const a = runner(t, dir, 'a', m.env);
  const b = runner(t, dir, 'b', m.env);
  await until('both tests run', () => a.testPid() !== null && b.testPid() !== null);
  // Nothing on the machine holds either run. One may still wait its turn
  // behind the other's ticket, first come, first served, until that run is
  // admitted: then that is the only reason it gives.
  for (const line of (a.stderr() + b.stderr()).split('\n').filter((l) => /waiting/.test(l))) {
    assert.match(line, FIFO_ONLY, 'a run waits on no reason but an earlier run');
  }
  assert.ok(!(/waiting/.test(a.stderr()) && /waiting/.test(b.stderr())), 'at most one of the two waits');
  const log = logLines(dir);
  assert.equal(log.length, 2);
  for (const r of [a, b]) assert.ok(log.some((l) => l.includes(` pid=${r.child.pid} `)), `a line for runner ${r.child.pid}`);
  // The fixture writes its counters every 50 ms, rounded, and the runner
  // samples them over its own window: idle CPU reads as some 0.x cores, and
  // the idle disk as 0% (runner-helpers.ts's machine says why it is idle).
  // How long the first run took to be admitted is the real machine's: its
  // first check comes 0.2 s after it asks, later on a busy machine, so the
  // rounded figure may read 1s.
  assert.match(log[0]!, /^\S+ admitted pid=\d+ cpu=0\.\d\/16 disk=nvme0n1:0% available=24\.00GiB pressure=0\.00 in-progress=0 cost=0\.5 e2e=no projected-cpu=0\.5 projected-memory=0\.09GiB projected-disk=1% projected-from=default waited=\d+s by=room passed=0$/);
  assert.match(log[1]!, / in-progress=1 /);
});

test('a run waits while the CPU is busy, says why, and starts when it eases', async (t) => {
  const dir = testDir(t);
  const m = machine(t, dir);
  const a = runner(t, dir, 'a', m.env);
  await until('the first test runs', () => a.testPid() !== null);
  m.set({ cpu: 14 });
  const b = runner(t, dir, 'b', m.env);
  await until('the second says why it waits', () => /waiting for the machine/.test(b.stderr()));
  assert.match(b.stderr(), /^waiting for the machine: CPU 1[34]\.\d of 16 cores busy(, plus 0\.5 for a run started in the last 20 s)? \(this run adds about 0\.5, and starts while the total stays within 12\.8\), 1 run in progress; next check in 0\.2 s$/m);
  assert.equal(b.testPid(), null, 'it has not started');
  m.set({ cpu: 2 });
  await until('the second runs', () => b.testPid() !== null);
  // The window it was admitted on may straddle the drop.
  assert.match(b.stderr(), /^admitted after waiting [\d.]+ s: CPU \d+\.\d of 16 cores busy.*, 1 run in progress$/m);
  assert.match(logLines(dir).at(-1)!, new RegExp(` admitted pid=${b.child.pid} cpu=\\d+\\.\\d/16 .* in-progress=1 .* by=room passed=0$`));
});

test('a run waits while the disk is busy, and starts when it eases', async (t) => {
  const dir = testDir(t);
  const m = machine(t, dir);
  const a = runner(t, dir, 'a', m.env);
  await until('the first test runs', () => a.testPid() !== null);
  // Four times busier than a disk can be: the share reads 100% unless the
  // fixture's writes come late by most of a window (machine, in
  // runner-helpers.ts). At 95% a late write could read under 80% and let
  // the run in. That the disk holds the run is what is checked, not the figure.
  m.set({ disk: 400 });
  const b = runner(t, dir, 'b', m.env);
  await until('the second says why it waits', () => /waiting for the machine/.test(b.stderr()));
  assert.match(b.stderr(), /, 1 run in progress, disk nvme0n1 busy \d+% of the time.* \(this run adds about 1%, and starts while the total stays within 80%\); next check/);
  m.set({ disk: 5 });
  await until('the second runs', () => b.testPid() !== null);
});

test('a run waits under memory pressure, and starts when it eases', async (t) => {
  const dir = testDir(t);
  const m = machine(t, dir);
  const a = runner(t, dir, 'a', m.env);
  await until('the first test runs', () => a.testPid() !== null);
  m.set({ pressure: 35 });
  const b = runner(t, dir, 'b', m.env);
  await until('the second says why it waits', () => /waiting for the machine/.test(b.stderr()));
  assert.match(b.stderr(), /memory pressure 35% \(a run starts at 20% or less; resources\.max-pressure\)/);
  m.set({ pressure: 1 });
  await until('the second runs', () => b.testPid() !== null);
});

test('a run starts when no other is in progress, however busy the machine', async (t) => {
  const dir = testDir(t);
  const m = machine(t, dir);
  m.set({ cpu: 16, disk: 100, pressure: 80, available: 1 });
  const a = runner(t, dir, 'a', m.env);
  await until('the test runs', () => a.testPid() !== null);
  assert.match(logLines(dir)[0]!, / cpu=1[56]\.\d\/16 .* in-progress=0 .* by=alone passed=0$/);
});

test('a run that ends logs what it added, and the next run projects from it', async (t) => {
  const dir = testDir(t);
  const m = machine(t, dir);
  const a = runner(t, dir, 'a', m.env);
  await until('the first test runs', () => a.testPid() !== null);
  m.set({ cpu: 4.5, available: 23 }); // what the run adds: 4 cores and 1 GiB
  await new Promise((r) => setTimeout(r, 1500));
  a.release();
  assert.equal(await a.exited, 0);
  m.set({ cpu: 0.5, available: 24 });
  const done = logLines(dir).find((l) => / finished /.test(l))!;
  assert.match(done, new RegExp(`^\\S+ finished pid=${a.child.pid} took=\\d+s cost=0\\.5 baseline=alone alone-windows=\\d+ shared-windows=0 added-cpu=(3\\.[5-9]|4\\.[0-4])\\d added-memory=1\\.00GiB added-disk=0\\.0%$`));

  const b = runner(t, dir, 'b', m.env);
  await until('the next test runs', () => b.testPid() !== null);
  assert.match(logLines(dir).at(-1)!, / projected-cpu=(3\.[5-9]|4\.[0-4]) projected-memory=1\.00GiB projected-disk=0% projected-from=1-runs /);
});

test('a run admitted beside another learns nothing, even when it ends alone; the other learns from its own alone windows', async (t) => {
  const dir = testDir(t);
  const m = machine(t, dir);
  const a = runner(t, dir, 'a', m.env);
  await until('the first test runs', () => a.testPid() !== null);
  m.set({ cpu: 4.5 }); // what A adds: 4 cores
  await new Promise((r) => setTimeout(r, 1500));
  const b = runner(t, dir, 'b', m.env);
  await until('the second test runs', () => b.testPid() !== null);
  assert.match(logLines(dir).at(-1)!, new RegExp(` admitted pid=${b.child.pid} cpu=4\\.\\d/16 .* in-progress=1 `), "B's baseline holds A's use");
  a.release();
  assert.equal(await a.exited, 0);
  await new Promise((r) => setTimeout(r, 1500)); // B alone, at the same 4.5 cores
  b.release();
  assert.equal(await b.exited, 0);
  m.set({ cpu: 0.5 });

  const finished = (pid: number) => logLines(dir).find((l) => l.includes(` finished pid=${pid} `))!;
  assert.match(finished(a.child.pid!), / baseline=alone alone-windows=\d+ shared-windows=[1-9]\d* added-cpu=(3\.[5-9]|4\.[0-4])\d /);
  assert.match(finished(b.child.pid!), / baseline=shared alone-windows=\d+ shared-windows=\d+ added-cpu=unknown added-memory=unknown added-disk=unknown$/);

  const c = runner(t, dir, 'c', m.env);
  await until('the third test runs', () => c.testPid() !== null);
  assert.match(logLines(dir).at(-1)!, / projected-cpu=(3\.[5-9]|4\.[0-4]) .* projected-from=1-runs /, 'projected from A alone');
});
