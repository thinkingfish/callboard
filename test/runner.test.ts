// test/run.ts, the runner behind npm test: a signal sent to its pid alone
// must stop its test processes before it removes the run's directory and
// releases its place; and runs start when the machine has room, judged from
// fake /proc files, not the machine this suite runs on.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { openDb } from '../src/db.ts';
import { moveFirst, testQueueView } from '../src/testqueue.ts';
import { taskKey } from '../src/core/testqueue.ts';
import { meminfo, pressureFile, ROOT, tempDir } from './helpers.ts';

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Each test's stops: what must end before its directory is removed. */
const stops = new WeakMap<TestContext, (() => unknown)[]>();

/**
 * The test's directory. Hooks run in the order they were added, so the
 * stops are added first: the runners and the fake machine write into the
 * directory until they end, and removing it under them fails partway and
 * leaves it for the run's leftover check.
 */
function testDir(t: TestContext): string {
  const list: (() => unknown)[] = [];
  stops.set(t, list);
  t.after(() => Promise.all(list.map((f) => f())));
  return tempDir(t);
}

/** Runs fn when the test ends, before its directory is removed. */
function atEnd(t: TestContext, fn: () => unknown): void {
  const list = stops.get(t);
  if (list) list.push(fn);
  else t.after(fn);
}

async function until(what: string, ok: () => boolean, ms = 30_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) assert.fail(`timed out waiting until ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

/**
 * A fake machine of 16 cores and one disk: /proc/stat and /proc/diskstats
 * counters that advance with the CPU and disk use the test sets, as the
 * kernel's would, and pressure and available memory files.
 */
function machine(t: TestContext, dir: string) {
  const f = { stat: join(dir, 'stat'), diskstats: join(dir, 'diskstats'), pressure: join(dir, 'pressure'), meminfo: join(dir, 'meminfo') };
  const use = { cpu: 0.5, disk: 2 };
  let busy = 0;
  let total = 0;
  let io = 0;
  let last = Date.now();
  const put = (path: string, text: string) => {
    writeFileSync(`${path}.new`, text);
    renameSync(`${path}.new`, path);
  };
  const tick = () => {
    const now = Date.now();
    const s = (now - last) / 1000;
    last = now;
    total += 16 * 100 * s;
    busy += use.cpu * 100 * s;
    io += (use.disk / 100) * s * 1000;
    const idle = Math.round(total) - Math.round(busy);
    put(f.stat, [`cpu  ${Math.round(busy)} 0 0 ${idle} 0 0 0 0 0 0`, ...Array.from({ length: 16 }, (_, i) => `cpu${i} 0 0 0 0 0 0 0 0 0 0`), ''].join('\n'));
    put(f.diskstats, ` 259       0 nvme0n1 1 0 0 0 0 0 0 0 0 ${Math.round(io)} 0\n`);
  };
  tick();
  const timer = setInterval(tick, 50);
  atEnd(t, () => clearInterval(timer));
  const set = (m: { cpu?: number; disk?: number; pressure?: number; available?: number }) => {
    if (m.cpu !== undefined) use.cpu = m.cpu;
    if (m.disk !== undefined) use.disk = m.disk;
    if (m.pressure !== undefined) put(f.pressure, pressureFile(m.pressure));
    if (m.available !== undefined) put(f.meminfo, meminfo({ available: m.available }));
  };
  set({ pressure: 0, available: 24 });
  return { set, env: { CALLBOARD_STAT: f.stat, CALLBOARD_DISKSTATS: f.diskstats, CALLBOARD_PRESSURE: f.pressure, CALLBOARD_MEMINFO: f.meminfo } };
}

/**
 * The suite's environment without the runner's settings, which a developer
 * may set for the run that runs this suite (CALLBOARD_TEST_SLOTS=2, say);
 * a runner under test uses only the settings its test passes.
 */
function inherited(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  // A session's own task (CALLBOARD_TASK and the rest) is not the runners': a test names theirs.
  for (const k of ['CALLBOARD_TEST_SLOTS', 'CALLBOARD_TEST_E2E_RUNS', 'CALLBOARD_TEST_CONCURRENCY', 'CALLBOARD_TEST_UNIT_CONCURRENCY', 'CALLBOARD_STAT', 'CALLBOARD_DISKSTATS', 'CALLBOARD_PRESSURE', 'CALLBOARD_MEMINFO', 'CALLBOARD_TASK', 'CALLBOARD_PARTICIPANT', 'CALLBOARD_LAUNCH', 'CALLBOARD_HOME_ID']) delete env[k];
  return env;
}

interface Runner {
  child: ChildProcess;
  exited: Promise<number | null>;
  stderr: () => string;
  /** The pid of its test process, once it runs. */
  testPid: () => number | null;
  /** Lets its test pass, so the run ends. */
  release: () => void;
}

/**
 * Starts a runner on the fixture that keeps running, with its own temp root,
 * lock directory, and Callboard home (so no developer preference applies).
 */
function runner(t: TestContext, dir: string, name: string, env: NodeJS.ProcessEnv, fixture = 'still-running.ts'): Runner {
  const probe = join(dir, `probe-${name}`);
  mkdirSync(probe);
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'test', 'run.ts'), join(ROOT, 'test', 'fixtures', 'runner', fixture)], {
    env: { ...inherited(), CALLBOARD_TEST_TMP: dir, XDG_RUNTIME_DIR: dir, CALLBOARD_HOME: join(dir, 'home'), CALLBOARD_TEST_CHECK_MS: '200', RUNNER_PROBE: probe, ...env },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let err = '';
  child.stderr!.on('data', (d: Buffer) => (err += d.toString()));
  const exited = new Promise<number | null>((ok) => child.on('exit', (code) => ok(code)));
  const testPid = () => (existsSync(join(probe, 'pid')) ? Number(readFileSync(join(probe, 'pid'), 'utf8')) || null : null);
  atEnd(t, async () => {
    child.kill('SIGTERM');
    await Promise.race([exited, new Promise((r) => setTimeout(r, 20_000))]);
    // A runner killed outright leaves its tests running, in their own process group.
    const pid = testPid();
    if (pid && alive(pid)) {
      try {
        const pgrp = Number(readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]!.split(' ')[2]);
        process.kill(-pgrp, 'SIGKILL');
      } catch {
        process.kill(pid, 'SIGKILL');
      }
    }
  });
  return { child, exited, stderr: () => err, testPid, release: () => writeFileSync(join(probe, 'release'), '') };
}

const logLines = (dir: string) => {
  try {
    return readFileSync(join(dir, 'callboard-test-runs.log'), 'utf8').split('\n').filter(Boolean);
  } catch {
    return [];
  }
};

test('a runner sent SIGTERM stops its tests, then removes its directory and frees its place', async (t) => {
  const dir = testDir(t);
  const r = runner(t, dir, 'a', machine(t, dir).env);
  await until('the test runs', () => r.testPid() !== null);
  const testPid = r.testPid()!;
  assert.ok(alive(testPid), 'the test is running');
  const root = readdirSync(dir).find((n) => n.startsWith('cb-run-'))!;
  assert.ok(existsSync(join(dir, root, 'still-running.stamp')));
  const lock = join(dir, `callboard-test-run-${r.child.pid}.lock`);
  assert.equal(spawnSync('flock', ['-n', lock, 'true']).status, 1, 'the run holds its place');

  r.child.kill('SIGTERM'); // this pid only, not a terminal's process group
  assert.equal(await r.exited, 130);
  assert.ok(!alive(testPid), 'the test process was stopped');
  await new Promise((res) => setTimeout(res, 500));
  assert.ok(!existsSync(join(dir, root)), 'the run directory is gone and not recreated');
  assert.ok(!existsSync(lock), 'its place is freed');
  assert.doesNotMatch(logLines(dir).join('\n'), / finished /, 'a run that was stopped teaches nothing');
});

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
  // samples them over its own window: an idle disk of 2% reads within a
  // point of it, as idle CPU reads as some 0.x cores.
  assert.match(log[0]!, /^\S+ admitted pid=\d+ cpu=0\.\d\/16 disk=nvme0n1:[123]% available=24\.00GiB pressure=0\.00 in-progress=0 cost=0\.5 e2e=no projected-cpu=0\.5 projected-memory=0\.09GiB projected-disk=1% projected-from=default waited=0s by=room passed=0$/);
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
  m.set({ disk: 95 });
  const b = runner(t, dir, 'b', m.env);
  await until('the second says why it waits', () => /waiting for the machine/.test(b.stderr()));
  assert.match(b.stderr(), /, 1 run in progress, disk nvme0n1 busy (8\d|9\d|100)% of the time.* \(this run adds about 1%, and starts while the total stays within 80%\); next check/);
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
  assert.match(done, new RegExp(`^\\S+ finished pid=${a.child.pid} took=\\d+s cost=0\\.5 baseline=alone alone-windows=\\d+ shared-windows=0 added-cpu=(3\\.[5-9]|4\\.[0-4])\\d added-memory=1\\.00GiB added-disk=0\\.\\d%$`));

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
  assert.equal(runs[1]!.kind, '1 file named, unit files only');

  c.child.kill('SIGKILL');
  await c.exited;
  assert.deepEqual(q.runs().map((r) => r.pid), [a.child.pid, b.child.pid], 'a waiter killed outright is gone from the list at once');
  a.release();
  await until('the second runs', () => q.runs().some((r) => r.pid === b.child.pid && r.state === 'running'));
  assert.deepEqual(q.runs().map((r) => [r.pid, r.state]), [[b.child.pid, 'running']]);
  // Its run lock is written just before its ticket goes.
  await until('why it waited goes with its ticket', () => !existsSync(join(dir, `callboard-test-wait-${b.child.pid}.why`)) && !existsSync(join(dir, `callboard-test-wait-${b.child.pid}.ticket`)));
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
  assert.match(moveFirst(q.db, String(c.child.pid), 'developer', { dir }), /moved to the head of the test queue/);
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
  assert.match(logLines(dir).filter((l) => / admitted /.test(l)).at(-1)!, new RegExp(` admitted pid=${b.child.pid} .* passed=0$`));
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

/**
 * Runs npm run check:quick's runner on the fixture project
 * (test/fixtures/quick), naming the files given, and resolves with its exit
 * code and output once it ends.
 */
async function quick(t: TestContext, dir: string, files: string[], env: NodeJS.ProcessEnv = {}, mode: '--quick' | 'full' = '--quick') {
  const probe = join(dir, `probe-quick-${readdirSync(dir).length}`);
  mkdirSync(probe);
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'test', 'run.ts'), ...(mode === 'full' ? [] : [mode]), ...files], {
    env: { ...inherited(), CALLBOARD_TEST_TMP: dir, XDG_RUNTIME_DIR: dir, CALLBOARD_HOME: join(dir, 'home'), CALLBOARD_TEST_PROJECT: join(ROOT, 'test', 'fixtures', 'quick'), RUNNER_PROBE: probe, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout!.on('data', (d: Buffer) => (out += d.toString()));
  child.stderr!.on('data', (d: Buffer) => (out += d.toString()));
  const exited = new Promise<number | null>((ok) => child.on('exit', (code) => ok(code)));
  atEnd(t, () => {
    child.kill('SIGTERM');
    return exited;
  });
  let timer: NodeJS.Timeout | undefined;
  const code = await Promise.race([exited, new Promise<'late'>((r) => (timer = setTimeout(() => r('late'), 60_000)))]);
  clearTimeout(timer);
  assert.notEqual(code, 'late', `the quick check ended within a minute:\n${out}`);
  const ran = readdirSync(probe).filter((n) => n.startsWith('ran-')).map((n) => n.slice(4)).sort();
  return { code, out, ran, pid: child.pid! };
}

/** The summary a quick check ends with, from its first line to the end. */
const summary = (out: string) => out.slice(out.lastIndexOf('\nQuick check ') + 1).trimEnd();

test('a quick check with no files named runs the typecheck and every unit file, and no end-to-end file', async (t) => {
  const dir = testDir(t);
  const q = await quick(t, dir, []);
  assert.equal(q.code, 0, q.out);
  assert.deepEqual(q.ran, ['unit']);
  assert.match(summary(q.out), /^Quick check passed \(npm run check:quick, outside the test queue, \d+s\):\n  typecheck \(tsc --noEmit\): passed\n  unit files: passed, every one in test\/ \(1\)\n  end-to-end files: none named\n  left behind: nothing$/);
});

test('a quick check runs the end-to-end files named, two at once, and says which', async (t) => {
  const dir = testDir(t);
  const q = await quick(t, dir, ['./test/e2e-pass.test.ts']);
  assert.equal(q.code, 0, q.out);
  assert.deepEqual(q.ran, ['e2e-pass', 'unit']);
  assert.match(summary(q.out), /\n  end-to-end files: passed, 1 \(2 at once\):\n    test\/e2e-pass\.test\.ts\n  left behind: nothing$/);
});

test('a quick check fails when a file it names fails, and still runs the rest', async (t) => {
  const dir = testDir(t);
  const q = await quick(t, dir, ['test/e2e-fail.test.ts', 'test/e2e-pass.test.ts']);
  assert.equal(q.code, 1, q.out);
  assert.deepEqual(q.ran, ['e2e-fail', 'e2e-pass', 'unit']);
  assert.match(summary(q.out), /^Quick check failed .*\n  typecheck \(tsc --noEmit\): passed\n  unit files: passed, every one in test\/ \(1\)\n  end-to-end files: failed, 2 \(2 at once\):\n    test\/e2e-fail\.test\.ts\n    test\/e2e-pass\.test\.ts\n/);
});

test('a quick check that names a file that does not exist fails at once, naming it, and runs nothing', async (t) => {
  const dir = testDir(t);
  const q = await quick(t, dir, ['test/e2e-pass.test.ts', 'test/e2e-missing.test.ts']);
  assert.equal(q.code, 2, q.out);
  assert.match(q.out, /^no such test file: test\/e2e-missing\.test\.ts \(npm run check:quick takes the paths of test files\)$/m);
  assert.deepEqual(q.ran, []);
  assert.doesNotMatch(q.out, /Quick check passed/);
});

test('npm test still passes its arguments to node --test as they are: a glob, and a test name filter', async (t) => {
  const dir = testDir(t);
  const env = machine(t, dir).env;
  const glob = await quick(t, dir, ['test/e2e-pas*.test.ts'], env, 'full');
  assert.equal(glob.code, 0, glob.out);
  assert.deepEqual(glob.ran, ['e2e-pass']);
  const filter = await quick(t, dir, ['--test-name-pattern=a unit file', 'test/unit.test.ts'], env, 'full');
  assert.equal(filter.code, 0, filter.out);
  assert.deepEqual(filter.ran, ['unit']);
});

test('a quick check starts at once while a full run holds the only place and another waits, and leaves no trace in admission', async (t) => {
  const dir = testDir(t);
  const env = { ...machine(t, dir).env, CALLBOARD_TEST_SLOTS: '1' };
  const a = runner(t, dir, 'a', env, 'e2e-still-running.ts');
  await until('the full run runs', () => a.testPid() !== null);
  const b = runner(t, dir, 'b', env);
  await until('the next full run waits', () => /waiting for the machine/.test(b.stderr()));
  const before = logLines(dir);

  const q = await quick(t, dir, ['test/e2e-pass.test.ts'], env);
  assert.equal(q.code, 0, q.out);
  assert.deepEqual(q.ran, ['e2e-pass', 'unit']);
  assert.doesNotMatch(q.out, /waiting|admitted|starting ahead/);
  assert.equal(b.testPid(), null, 'the waiting run still waits');
  assert.deepEqual(logLines(dir), before, 'no admission log line');
  assert.deepEqual(readdirSync(dir).filter((n) => n.includes(String(q.pid))), [], 'no ticket or lock of its own');
  a.release();
  await until('the waiting run starts once the full run ends', () => b.testPid() !== null);
});
