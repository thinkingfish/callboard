// The tick lock and the watcher lock (src/ticklock.ts): who holds them, for
// what and since when; a holder kept past the pass threshold, and an older
// Callboard's watcher told from a stuck one by its passes; the waiters'
// tickets, and the watcher letting a waiter in before its next pass;
// contention between independent processes, some of them dying while they
// hold the lock.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useClockSource } from '../src/clock.ts';
import { STUCK_AFTER_MS, TICK_LOCK, WATCH_LOCK, acquire, acquireForPass, acquireWaiting, holderOf, olderHolder, stuck, stuckTickHolder, useProcRoot, waitersQueued } from '../src/ticklock.ts';
import { once } from 'node:events';
import { holderText, watcherRefusal, watcherWaitLine } from '../src/gate.ts';
import { ROOT, tempDir } from './helpers.ts';

const T0 = Date.parse('2026-12-03T10:00:00Z');

/** A Callboard home of the test's own and a clock it moves; sleeps move it too, and run onSleep. */
function world(t: TestContext): { home: string; clock: { now: number; sleeps: number; onSleep: () => void } } {
  const home = tempDir(t);
  const before = process.env['CALLBOARD_HOME'];
  process.env['CALLBOARD_HOME'] = home;
  const clock = { now: T0, sleeps: 0, onSleep: () => {} };
  useClockSource({ nowMs: () => clock.now, sleep: (ms) => { clock.now += ms; clock.sleeps++; clock.onSleep(); } });
  t.after(() => {
    useClockSource(null);
    if (before === undefined) delete process.env['CALLBOARD_HOME'];
    else process.env['CALLBOARD_HOME'] = before;
  });
  return { home, clock };
}

/** A live process that is not this one, killed when the test ends. */
function other(t: TestContext): ChildProcess {
  const p = spawn('sleep', ['600']);
  t.after(() => p.kill());
  return p;
}

/**
 * A live process of this Callboard that holds the named lock for what, as
 * taken at since (it holds the kernel lock, as every holder does), killed
 * when the test ends.
 */
async function holder(t: TestContext, home: string, name: string, what: string, since: number): Promise<ChildProcess> {
  const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'test', 'lock-holder.ts'), 'hold', name, what], { env: { ...process.env, CALLBOARD_HOME: home }, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => p.kill('SIGKILL'));
  await once(p.stdout!, 'data');
  utimesSync(join(home, name), new Date(since), new Date(since));
  return p;
}

/**
 * Writes a lock file as a holder does: the pid alone, taken at since, and
 * what for in its sidecar (none for an older Callboard). Without the kernel
 * lock behind it, one with a sidecar is a dead holder's, whatever process
 * has the pid now.
 */
function hold(home: string, name: string, pid: number, since: number, what: string | null): void {
  writeFileSync(join(home, name), String(pid));
  utimesSync(join(home, name), new Date(since), new Date(since));
  if (what !== null) writeFileSync(join(home, `${name}.${pid}`), `${what}\n`);
}

test('the lock file holds the pid alone, as older Callboards read it; its time and a sidecar say since when and what for', (t) => {
  const { home, clock } = world(t);
  const lock = acquire(TICK_LOCK, 'callboard say');
  assert.ok(!('heldBy' in lock));
  const text = readFileSync(join(home, TICK_LOCK), 'utf8');
  assert.equal(text, String(process.pid));
  assert.equal(Number(text), process.pid, 'an older Callboard reads the whole file as the pid');
  assert.equal(statSync(join(home, TICK_LOCK)).mtimeMs, T0);
  // The sidecar says what for, and which process instance wrote it: its boot and start time, so a later process given the same pid is not taken for it.
  assert.match(readFileSync(join(home, `${TICK_LOCK}.${process.pid}`), 'utf8'), /^callboard say\n[0-9a-f-]{36}:\d+\n$/);
  assert.deepEqual(holderOf(TICK_LOCK), { pid: process.pid, since: T0, what: 'callboard say' });
  lock.release();
  assert.deepEqual(readdirSync(home), [`${TICK_LOCK}.db`], 'the lock and its sidecar are gone; the kernel lock\'s file stays, for every process to lock the same one');

  // Taken by another process after this one let go: a second release leaves it.
  const again = acquire(TICK_LOCK, 'park');
  assert.ok(!('heldBy' in again));
  const w = other(t);
  hold(home, TICK_LOCK, w.pid!, clock.now, "a watcher's pass");
  again.release();
  assert.equal(readFileSync(join(home, TICK_LOCK), 'utf8'), String(w.pid));
});

test('a live holder keeps the lock; an exited one loses it, sidecar and all; an older Callboard\'s says nothing of what for', async (t) => {
  const { home } = world(t);
  const h = await holder(t, home, TICK_LOCK, "a watcher's pass", T0);
  assert.deepEqual(acquire(TICK_LOCK, 'callboard say'), { heldBy: { pid: h.pid, since: T0, what: "a watcher's pass" } });
  assert.deepEqual(holderOf(TICK_LOCK), { pid: h.pid, since: T0, what: "a watcher's pass" });
  assert.deepEqual(readdirSync(home).sort(), [TICK_LOCK, `${TICK_LOCK}.${h.pid}`, `${TICK_LOCK}.db`], 'the refused take leaves no sidecar of its own');

  // A holder that died holding it left its pid, which another process now has: that process is not named, and the lock is taken over.
  h.kill('SIGKILL');
  await once(h, 'exit');
  const w = other(t);
  hold(home, TICK_LOCK, w.pid!, T0, "a watcher's pass");
  assert.equal(holderOf(TICK_LOCK), null, 'no holder named while no process holds the kernel lock');
  const over = acquire(TICK_LOCK, 'callboard say');
  assert.ok(!('heldBy' in over));
  assert.equal(holderOf(TICK_LOCK)?.pid, process.pid);
  assert.equal(existsSync(join(home, `${TICK_LOCK}.${w.pid}`)), false);
  over.release();

  // An older Callboard writes the pid alone, and takes no kernel lock: a watcher of one holds it for its life.
  hold(home, TICK_LOCK, w.pid!, T0 - 60_000, null);
  assert.deepEqual(holderOf(TICK_LOCK), { pid: w.pid, since: T0 - 60_000, what: null });
  assert.equal(olderHolder()?.pid, w.pid);
  assert.deepEqual(acquire(TICK_LOCK, 'callboard say'), { heldBy: { pid: w.pid, since: T0 - 60_000, what: null } });

  // A holder that has exited: the lock and its sidecar are taken over.
  hold(home, TICK_LOCK, 999999999, T0, 'callboard tick');
  assert.equal(holderOf(TICK_LOCK), null);
  const lock = acquire(TICK_LOCK, 'callboard say');
  assert.ok(!('heldBy' in lock));
  assert.equal(holderOf(TICK_LOCK)?.pid, process.pid);
  assert.equal(existsSync(join(home, `${TICK_LOCK}.999999999`)), false);
  assert.equal(olderHolder(), null);
  lock.release();
});

test("an empty lock file is an older Callboard's still writing its pid: it is waited for, not taken over", (t) => {
  const { home, clock } = world(t);
  const w = other(t);
  writeFileSync(join(home, TICK_LOCK), '');
  utimesSync(join(home, TICK_LOCK), new Date(T0), new Date(T0));
  clock.onSleep = () => {
    if (clock.sleeps === 2) writeFileSync(join(home, TICK_LOCK), String(w.pid));
  };
  const lock = acquire(TICK_LOCK, 'callboard say');
  assert.ok('heldBy' in lock);
  assert.equal(lock.heldBy.pid, w.pid);
  // One left empty by a process that died there is taken over once it is a second old.
  writeFileSync(join(home, TICK_LOCK), '');
  utimesSync(join(home, TICK_LOCK), new Date(clock.now - 1000), new Date(clock.now - 1000));
  const mine = acquire(TICK_LOCK, 'callboard say');
  assert.ok(!('heldBy' in mine));
  mine.release();
});

test('a file system error is thrown, never taken for the lock', (t) => {
  const { home } = world(t);
  if (process.getuid?.() === 0) return t.skip('root writes through permissions');
  chmodSync(home, 0o500);
  try {
    assert.throws(() => acquire(TICK_LOCK, 'a watcher\'s pass'), /EACCES/);
  } finally {
    chmodSync(home, 0o700);
  }
  // A home that is not a directory.
  const file = join(home, 'plain');
  writeFileSync(file, '');
  process.env['CALLBOARD_HOME'] = file;
  assert.throws(() => acquire(TICK_LOCK, 'a watcher\'s pass'), /EEXIST|ENOTDIR/);
});

test('a file system error after the kernel lock is taken, or while letting go, lets go of the kernel lock', (t) => {
  const { home } = world(t);
  // The pid file cannot be read: taking fails, and leaves nothing held.
  mkdirSync(join(home, TICK_LOCK));
  assert.throws(() => acquire(TICK_LOCK, 'callboard say'), /EISDIR/);
  rmSync(join(home, TICK_LOCK), { recursive: true });
  const lock = acquire(TICK_LOCK, 'callboard say');
  assert.ok(!('heldBy' in lock), 'the retry in the same process takes it');
  // The pid file cannot be read while letting go: the release fails, and lets go anyway.
  rmSync(join(home, TICK_LOCK));
  mkdirSync(join(home, TICK_LOCK));
  assert.throws(() => lock.release(), /EISDIR/);
  rmSync(join(home, TICK_LOCK), { recursive: true });
  const again = acquire(TICK_LOCK, 'callboard say');
  assert.ok(!('heldBy' in again));
  again.release();
});

test('independent processes contending for the lock never hold it at once, while others die holding it', async (t) => {
  const { home } = world(t);
  useClockSource(null);
  hold(home, TICK_LOCK, 999999999, Date.parse('2026-12-03T09:00:00Z'), 'callboard tick');
  const marker = join(home, 'inside');
  const violations = join(home, 'violations');
  const taken = join(home, 'taken');
  const env = { ...process.env, CALLBOARD_HOME: home };
  const run = (args: string[]) => {
    const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', ...args], { env, stdio: 'inherit' });
    return new Promise<{ code: number | null; signal: string | null }>((r) => p.on('close', (code, signal) => r({ code, signal })));
  };
  // Half of them leave an exited holder's pid on file each time they let go, so most takes must clear one first.
  const contenders = Array.from({ length: 6 }, (_, i) => run([join(ROOT, 'test', 'lock-contender.ts'), '300', marker, violations, taken, ...(i % 2 ? ['abandon'] : [])]));
  // Two lines of processes that each take the lock and are killed holding it, one after another, while the contenders run.
  const crashes: { code: number | null; signal: string | null }[] = [];
  const crashers = [0, 1].map(async () => {
    for (let i = 0; i < 8; i++) crashes.push(await run([join(ROOT, 'test', 'lock-holder.ts'), 'crash', marker, violations]));
  });
  const codes = await Promise.all(contenders);
  await Promise.all(crashers);
  assert.deepEqual(codes.map((c) => c.code), [0, 0, 0, 0, 0, 0]);
  assert.equal(crashes.length, 16);
  assert.ok(crashes.every((c) => c.signal === 'SIGKILL'), 'each crasher died holding the lock');
  assert.equal(existsSync(violations) ? readFileSync(violations, 'utf8') : '', '');
  const counts = readFileSync(taken, 'utf8').trim().split('\n').map(Number);
  assert.equal(counts.length, 6);
  assert.ok(counts.reduce((a, b) => a + b, 0) > 0, 'the lock was taken');
  // What the last crasher left is taken over and cleared like any exited holder's.
  const lock = acquire(TICK_LOCK, 'callboard tick');
  assert.ok(!('heldBy' in lock));
  lock.release();
  assert.deepEqual(readdirSync(home).filter((n) => n.startsWith(TICK_LOCK)), [`${TICK_LOCK}.db`], 'no lock or sidecar is left');
});

test('a holder killed while it holds the lock leaves nothing to break: the next take has it at once', async (t) => {
  const { home } = world(t);
  const crasher = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'test', 'lock-holder.ts'), 'crash', join(home, 'm'), join(home, 'v')], { env: { ...process.env, CALLBOARD_HOME: home } });
  const [, signal] = await once(crasher, 'exit');
  assert.equal(signal, 'SIGKILL');
  assert.equal(readFileSync(join(home, TICK_LOCK), 'utf8'), String(crasher.pid), 'its pid is still on file');
  const lock = acquire(TICK_LOCK, 'callboard say');
  assert.ok(!('heldBy' in lock));
  assert.equal(holderOf(TICK_LOCK)?.what, 'callboard say');
  assert.equal(existsSync(join(home, `${TICK_LOCK}.${crasher.pid}`)), false, "the dead holder's sidecar is gone");
  lock.release();
});

test('a live process with the kernel lock and no pid on file yet is contention: a waiter waits out its time, and the watcher keeps waiting', async (t) => {
  const { home, clock } = world(t);
  // The pid on file is an exited holder's; the live process holding the kernel lock is about to replace it.
  hold(home, TICK_LOCK, 999999999, T0, 'callboard tick');
  const k = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'test', 'lock-holder.ts'), 'kernel'], { env: { ...process.env, CALLBOARD_HOME: home }, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => k.kill('SIGKILL'));
  await once(k.stdout!, 'data');
  const lock = acquire(TICK_LOCK, 'callboard say');
  assert.ok('heldBy' in lock);
  assert.deepEqual(lock.heldBy, { pid: 0, since: clock.now, what: null });
  const waited = acquireWaiting(TICK_LOCK, 'callboard say', 30, {});
  assert.ok('heldBy' in waited, 'it gave up only at its deadline');
  assert.ok(clock.now >= T0 + 30_000, `waited ${clock.now - T0}ms of its 30s`);
  assert.equal(readFileSync(join(home, TICK_LOCK), 'utf8'), '999999999', 'nothing removed the pid file under the holder');
  // The watcher waits for it too, and takes the lock once the holder has gone.
  // Its third wait kills the holder; how many more it takes for the kernel to
  // let go depends on how soon this process runs again, which a busy machine
  // decides, so the test asserts only that the lock came after the kill.
  const from = clock.sleeps;
  let killed = false;
  clock.onSleep = () => {
    if (clock.sleeps === from + 3) {
      k.kill('SIGKILL');
      killed = true;
    }
  };
  const release = await acquireForPass();
  // Let go even if an assertion fails: the lock stays this process's until
  // released, and every later test of this file would find it taken.
  t.after(release);
  assert.ok(killed && clock.sleeps >= from + 3, `it waited for the holder to go (${clock.sleeps - from} waits)`);
  assert.equal(holderOf(TICK_LOCK)?.pid, process.pid);
  release();
});

test('a watcher waiting for, or refused by, a watcher whose pid is not on file names no pid to kill', () => {
  const unknown = { pid: 0, since: T0, what: null };
  assert.equal(holderText(unknown), 'a callboard process whose pid is not on file');
  assert.equal(watcherWaitLine(unknown, 30), 'waiting up to 30s for the watcher already running, whose pid is not on file, to exit');
  const refused = watcherRefusal(unknown, 30);
  assert.match(refused, /^another watcher is still running after 30s, and its pid is not on file\. If it is a watcher you meant to replace, find its pid \(fuser -v \S+watch\.lock\.db names the process that has the watcher lock\), stop it/);
  assert.doesNotMatch(refused, /kill/);
  const known = { pid: 4242, since: T0, what: 'callboard watch' };
  assert.equal(watcherWaitLine(known, 30), 'waiting up to 30s for the watcher already running (callboard process 4242) to exit');
  assert.match(watcherRefusal(known, 30), /^another watcher \(callboard process 4242\) is still running after 30s\. If it is a watcher you meant to replace, stop it \(kill 4242\)/);
});

/** The identity /proc gives a process: its boot and start time, as the sidecar records it. */
function instanceOfPid(pid: number): string {
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
  return `${readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()}:${stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]}`;
}

/**
 * The ways a dead holder's pid, given since to an unrelated live process,
 * can be on file with nothing to show it is not the holder's: its sidecar
 * records the dead holder's instance, or none, or says nothing, or cannot
 * be read; or (the sidecar right for the live process) process identity
 * cannot be read at all, as on a system without /proc.
 */
function unconfirmed(t: TestContext, home: string, pid: number): { name: string; plant: () => void }[] {
  const boot = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
  const side = join(home, `${TICK_LOCK}.${pid}`);
  const plant = (sidecar: string) => () => {
    hold(home, TICK_LOCK, pid, T0 - 5 * 60_000, null);
    rmSync(side, { force: true });
    writeFileSync(side, sidecar);
  };
  const noProc = tempDir(t);
  return [
    { name: "the dead holder's instance", plant: plant(`callboard say\n${boot}:1\n`) },
    { name: 'no instance', plant: plant('callboard say\n') },
    { name: 'an empty sidecar', plant: plant('') },
    ...(process.getuid?.() === 0 ? [] : [{ name: 'an unreadable sidecar', plant: () => { plant(`callboard say\n${boot}:1\n`)(); chmodSync(side, 0o000); } }]),
    { name: 'no process identity to read', plant: () => { plant(`callboard say\n${instanceOfPid(pid)}\n`)(); useProcRoot(noProc); } },
  ];
}

test('while a process holds the kernel lock, a dead holder\'s pid given to another process is never named: not by health, a waiter, or its timeout', async (t) => {
  const { home } = world(t);
  t.after(() => useProcRoot(null));
  // The process holding the kernel lock is clearing a dead holder's lock, and is held up there.
  const k = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'test', 'lock-holder.ts'), 'kernel'], { env: { ...process.env, CALLBOARD_HOME: home }, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => k.kill('SIGKILL'));
  await once(k.stdout!, 'data');
  const recycled = other(t);
  for (const c of unconfirmed(t, home, recycled.pid!)) {
    c.plant();
    assert.equal(holderOf(TICK_LOCK), null, `${c.name}: health names no holder`);
    assert.equal(stuckTickHolder(null), null, `${c.name}: nor a stuck one`);
    assert.equal(olderHolder(), null, `${c.name}: nor takes it for an older Callboard's`);
    const lock = acquire(TICK_LOCK, 'callboard say');
    assert.ok('heldBy' in lock);
    assert.equal(lock.heldBy.pid, 0, `${c.name}: a waiter is told of a holder whose pid is not on file`);
    const told: number[] = [];
    const waited = acquireWaiting(TICK_LOCK, 'callboard tick', 2, { onStuck: (h) => told.push(h.pid) });
    assert.ok('heldBy' in waited);
    assert.deepEqual(told, [], `${c.name}: nothing is said to be stuck, so no kill is offered`);
    assert.equal(waited.heldBy.pid, 0);
    assert.equal(stuck(waited.heldBy, null), null, `${c.name}: its timeout offers no kill`);
    assert.equal(holderText(waited.heldBy), 'a callboard process whose pid is not on file');
    useProcRoot(null);
  }
  // Once the process with the kernel lock has gone, the lock is taken, and the unrelated process left alone.
  k.kill('SIGKILL');
  await once(k, 'exit');
  const lock = acquire(TICK_LOCK, 'callboard say');
  assert.ok(!('heldBy' in lock));
  assert.equal(recycled.exitCode, null);
  lock.release();
});

test('with the kernel lock free, a dead holder\'s pid given to another process is cleared, whatever its sidecar says or cannot say', (t) => {
  const { home } = world(t);
  t.after(() => useProcRoot(null));
  const recycled = other(t);
  for (const c of unconfirmed(t, home, recycled.pid!)) {
    c.plant();
    assert.equal(holderOf(TICK_LOCK), null, c.name);
    assert.equal(stuckTickHolder(null), null, c.name);
    const lock = acquire(TICK_LOCK, 'callboard say');
    assert.ok(!('heldBy' in lock), c.name);
    assert.equal(existsSync(join(home, `${TICK_LOCK}.${recycled.pid}`)), false, `${c.name}: its sidecar is gone`);
    lock.release();
    useProcRoot(null);
  }
  assert.equal(recycled.exitCode, null);
});

test('a take of a lock this process already holds (the simulator runs commands in its own) counts, and the lock goes with the last', (t) => {
  const { home } = world(t);
  const outer = acquire(TICK_LOCK, "a watcher's pass");
  const inner = acquire(TICK_LOCK, 'callboard say');
  assert.ok(!('heldBy' in outer) && !('heldBy' in inner));
  inner.release();
  inner.release();
  assert.equal(holderOf(TICK_LOCK)?.pid, process.pid, 'held while the outer take holds it');
  outer.release();
  assert.equal(existsSync(join(home, TICK_LOCK)), false);
});

test('a holder is stuck once it has held the tick lock for the pass threshold', async (t) => {
  const { home, clock } = world(t);
  const w = await holder(t, home, TICK_LOCK, 'callboard say', T0);
  clock.now = T0 + STUCK_AFTER_MS - 1;
  assert.equal(stuckTickHolder(null), null);
  clock.now = T0 + STUCK_AFTER_MS;
  assert.deepEqual(stuckTickHolder(null), { pid: w.pid, since: T0, what: 'callboard say', stuckSince: T0, step: null });
  assert.deepEqual(stuckTickHolder({ last: clock.now - 1000, everyMs: 300_000 }), { pid: w.pid, since: T0, what: 'callboard say', stuckSince: T0, step: null }, 'neither a pass that ran before it took the lock nor a long interval excuses it');
  // One that died: whatever process has its pid now is not stuck holding the lock.
  w.kill('SIGKILL');
  await once(w, 'exit');
  const recycled = other(t);
  hold(home, TICK_LOCK, recycled.pid!, T0, 'callboard say');
  assert.equal(stuckTickHolder(null), null);
  // The watcher lock is held for the watcher's whole life: it is not a stuck tick lock.
  writeFileSync(join(home, TICK_LOCK), '0');
  hold(home, WATCH_LOCK, w.pid!, T0, 'callboard watch');
  assert.equal(stuckTickHolder(null), null);
});

test("an older Callboard's watcher holds the tick lock for its life: it is stuck only once its passes have stopped too", (t) => {
  const { home, clock } = world(t);
  const w = other(t);
  hold(home, TICK_LOCK, w.pid!, T0 - 60 * 60_000, null);
  const every3s = (ago: number) => ({ last: clock.now - ago, everyMs: 3000 });
  assert.equal(stuckTickHolder(every3s(3000)), null, 'it passed 3s ago');
  assert.equal(stuckTickHolder(every3s(STUCK_AFTER_MS - 1)), null);
  assert.deepEqual(stuckTickHolder(every3s(STUCK_AFTER_MS)), { pid: w.pid, since: T0 - 60 * 60_000, what: null, stuckSince: clock.now - STUCK_AFTER_MS, step: null });
  assert.deepEqual(stuckTickHolder({ last: null, everyMs: 3000 }), { pid: w.pid, since: T0 - 60 * 60_000, what: null, stuckSince: T0 - 60 * 60_000, step: null }, 'no pass has ever run');
  // A watcher started with --interval 300 sleeps five minutes between passes: overdue only after three of them.
  const every5m = (ago: number) => ({ last: clock.now - ago, everyMs: 300_000 });
  assert.equal(stuckTickHolder(every5m(3 * 60_000)), null, 'its next pass is two minutes away');
  assert.equal(stuckTickHolder(every5m(15 * 60_000 - 1)), null);
  assert.equal(stuckTickHolder(every5m(15 * 60_000))?.stuckSince, clock.now - 15 * 60_000);
  // A waiter is told it may be stuck only then.
  const told: number[] = [];
  const lock = acquireWaiting(TICK_LOCK, 'callboard say', 1, { onStuck: (s) => told.push(s.stuckSince), passes: () => every3s(3000) });
  assert.ok('heldBy' in lock);
  assert.deepEqual(told, []);
});

test('a waiter announces itself while it waits, its ticket whole from the start, and withdraws once it has the lock', (t) => {
  const { home, clock } = world(t);
  // An older Callboard's holder: its pid alone, which no kernel lock backs.
  const w = other(t);
  hold(home, TICK_LOCK, w.pid!, T0, null);
  const seen: string[] = [];
  clock.onSleep = () => {
    // A second process (the watcher, here) sees the waiter's ticket, named with its pid and deadline.
    seen.push(readdirSync(join(home, 'tick.waiters')).join(','));
    assert.equal(waitersQueued(), false, 'this process does not wait for itself');
    if (clock.sleeps === 3) hold(home, TICK_LOCK, 999999999, T0, "a watcher's pass");
  };
  const waits: number[] = [];
  const lock = acquireWaiting(TICK_LOCK, 'callboard say', 30, { onWait: (h) => waits.push(h.pid) });
  assert.ok(!('heldBy' in lock));
  assert.deepEqual(waits, [w.pid], 'told once');
  assert.equal(seen.length, 3);
  assert.ok(seen.every((s) => new RegExp(`^${process.pid}-${T0 + 30_000}-[0-9a-f]{8}$`).test(s)), seen.join(' '));
  assert.deepEqual(readdirSync(join(home, 'tick.waiters')), [], 'withdrawn');
  lock.release();
});

test('a waiter gives up after its wait, saying once that a holder past the threshold may be stuck', async (t) => {
  const { home } = world(t);
  const w = await holder(t, home, TICK_LOCK, 'callboard say', T0 - STUCK_AFTER_MS - 5000);
  const stuck: number[] = [];
  const lock = acquireWaiting(TICK_LOCK, 'callboard tick', 2, { onStuck: (h) => stuck.push(h.pid) });
  assert.ok('heldBy' in lock);
  assert.equal(lock.heldBy.pid, w.pid);
  assert.deepEqual(stuck, [w.pid]);
  assert.deepEqual(readdirSync(join(home, 'tick.waiters')), [], 'withdrawn');
});

test('waitersQueued counts live tickets in time, empty as they are, and removes the rest', (t) => {
  const { home, clock } = world(t);
  const w = other(t);
  const dir = join(home, 'tick.waiters');
  mkdirSync(dir);
  assert.equal(waitersQueued(), false);
  writeFileSync(join(dir, `999999999-${T0 + 30_000}-aaaaaaaa`), ''); // exited
  writeFileSync(join(dir, `${w.pid}-${T0 - 1}-bbbbbbbb`), ''); // gave up
  writeFileSync(join(dir, `${process.pid}-${T0 + 30_000}-cccccccc`), ''); // this process
  assert.equal(waitersQueued(), false);
  assert.deepEqual(readdirSync(dir), [`${process.pid}-${T0 + 30_000}-cccccccc`], "stale tickets removed; this process's own left for it to withdraw");
  writeFileSync(join(dir, `${w.pid}-${T0 + 30_000}-dddddddd`), '');
  assert.equal(waitersQueued(), true);
  clock.now = T0 + 30_000;
  assert.equal(waitersQueued(), false);
});

test('the watcher starts no pass while a waiter is queued, and takes the lock once it has gone', async (t) => {
  const { home, clock } = world(t);
  const w = other(t);
  mkdirSync(join(home, 'tick.waiters'));
  const ticket = join(home, 'tick.waiters', `${w.pid}-${T0 + 30_000}-eeeeeeee`);
  writeFileSync(ticket, '');
  // The waiter takes the lock between two of the watcher's looks, and lets it go.
  clock.onSleep = () => {
    if (clock.sleeps === 2) hold(home, TICK_LOCK, w.pid!, clock.now, 'callboard say');
    if (clock.sleeps === 4) {
      rmSync(ticket);
      rmSync(join(home, TICK_LOCK));
    }
  };
  const release = await acquireForPass();
  assert.equal(clock.sleeps, 4, 'it waited for the waiter to be done');
  assert.deepEqual(holderOf(TICK_LOCK), { pid: process.pid, since: clock.now, what: "a watcher's pass" });
  release();
  assert.equal(existsSync(join(home, TICK_LOCK)), false);
});

test('the watcher waits for a holder, and says once when it has held the lock past the threshold', async (t) => {
  const { home, clock } = world(t);
  const w = await holder(t, home, TICK_LOCK, 'callboard say', T0);
  clock.onSleep = () => {
    if (clock.now >= T0 + STUCK_AFTER_MS + 1000) w.kill('SIGKILL');
  };
  const stuck: number[] = [];
  const release = await acquireForPass({ onStuck: (h) => stuck.push(h.pid) });
  assert.deepEqual(stuck, [w.pid]);
  release();
});
