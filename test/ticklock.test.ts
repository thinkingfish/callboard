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
import { STUCK_AFTER_MS, TICK_LOCK, WATCH_LOCK, acquire, acquireForPass, acquireWaiting, holderOf, olderHolder, stuckTickHolder, waitersQueued } from '../src/ticklock.ts';
import { once } from 'node:events';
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

/** Writes a lock as a holder does: the pid alone, taken at since, and what for in its sidecar (none for an older Callboard). */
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
  assert.equal(readFileSync(join(home, `${TICK_LOCK}.${process.pid}`), 'utf8'), 'callboard say\n');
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

test('a live holder keeps the lock; an exited one loses it, sidecar and all; an older Callboard\'s says nothing of what for', (t) => {
  const { home } = world(t);
  const w = other(t);
  hold(home, TICK_LOCK, w.pid!, T0, "a watcher's pass");
  assert.deepEqual(acquire(TICK_LOCK, 'callboard say'), { heldBy: { pid: w.pid, since: T0, what: "a watcher's pass" } });
  assert.deepEqual(readdirSync(home).sort(), [TICK_LOCK, `${TICK_LOCK}.${w.pid}`, `${TICK_LOCK}.db`], 'the refused take leaves no sidecar of its own');

  // An older Callboard writes the pid alone: a watcher of one holds it for its life.
  hold(home, TICK_LOCK, w.pid!, T0 - 60_000, null);
  writeFileSync(join(home, `${TICK_LOCK}.${w.pid}`), '');
  assert.deepEqual(holderOf(TICK_LOCK), { pid: w.pid, since: T0 - 60_000, what: null });
  assert.equal(olderHolder()?.pid, w.pid);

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
  const from = clock.sleeps;
  clock.onSleep = () => {
    if (clock.sleeps === from + 3) k.kill('SIGKILL');
  };
  const release = await acquireForPass();
  assert.ok(clock.sleeps > from + 3, 'it waited');
  assert.equal(holderOf(TICK_LOCK)?.pid, process.pid);
  release();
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

test('a holder is stuck once it has held the tick lock for the pass threshold', (t) => {
  const { home, clock } = world(t);
  const w = other(t);
  hold(home, TICK_LOCK, w.pid!, T0, 'callboard say');
  clock.now = T0 + STUCK_AFTER_MS - 1;
  assert.equal(stuckTickHolder(null), null);
  clock.now = T0 + STUCK_AFTER_MS;
  assert.deepEqual(stuckTickHolder(null), { pid: w.pid, since: T0, what: 'callboard say', stuckSince: T0 });
  assert.deepEqual(stuckTickHolder(clock.now - 1000), { pid: w.pid, since: T0, what: 'callboard say', stuckSince: T0 }, 'a pass that ran before it took the lock does not excuse it');
  // The watcher lock is held for the watcher's whole life: it is not a stuck tick lock.
  writeFileSync(join(home, TICK_LOCK), '0');
  hold(home, WATCH_LOCK, w.pid!, T0, 'callboard watch');
  assert.equal(stuckTickHolder(null), null);
});

test("an older Callboard's watcher holds the tick lock for its life: it is stuck only once its passes have stopped too", (t) => {
  const { home, clock } = world(t);
  const w = other(t);
  hold(home, TICK_LOCK, w.pid!, T0 - 60 * 60_000, null);
  assert.equal(stuckTickHolder(clock.now - 3000), null, 'it passed 3s ago');
  assert.equal(stuckTickHolder(clock.now - STUCK_AFTER_MS + 1), null);
  assert.deepEqual(stuckTickHolder(clock.now - STUCK_AFTER_MS), { pid: w.pid, since: T0 - 60 * 60_000, what: null, stuckSince: clock.now - STUCK_AFTER_MS });
  assert.deepEqual(stuckTickHolder(null), { pid: w.pid, since: T0 - 60 * 60_000, what: null, stuckSince: T0 - 60 * 60_000 }, 'no pass has ever run');
  // A waiter is told it may be stuck only then.
  const told: number[] = [];
  const lock = acquireWaiting(TICK_LOCK, 'callboard say', 1, { onStuck: (s) => told.push(s.stuckSince), lastPass: () => clock.now - 3000 });
  assert.ok('heldBy' in lock);
  assert.deepEqual(told, []);
});

test('a waiter announces itself while it waits, its ticket whole from the start, and withdraws once it has the lock', (t) => {
  const { home, clock } = world(t);
  const w = other(t);
  hold(home, TICK_LOCK, w.pid!, T0, "a watcher's pass");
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

test('a waiter gives up after its wait, saying once that a holder past the threshold may be stuck', (t) => {
  const { home } = world(t);
  const w = other(t);
  hold(home, TICK_LOCK, w.pid!, T0 - STUCK_AFTER_MS - 5000, 'callboard say');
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
  const w = other(t);
  hold(home, TICK_LOCK, w.pid!, T0, 'callboard say');
  clock.onSleep = () => {
    if (clock.now >= T0 + STUCK_AFTER_MS + 1000) rmSync(join(home, TICK_LOCK), { force: true });
  };
  const stuck: number[] = [];
  const release = await acquireForPass({ onStuck: (h) => stuck.push(h.pid) });
  assert.deepEqual(stuck, [w.pid]);
  release();
});
