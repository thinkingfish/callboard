// The tick lock and the watcher lock (src/ticklock.ts): who holds them, for
// what and since when; a holder kept past the pass threshold; the waiters'
// tickets, and the watcher letting a waiter in before its next pass.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useClockSource } from '../src/clock.ts';
import { STUCK_AFTER_MS, TICK_LOCK, WATCH_LOCK, acquire, acquireForPass, acquireWaiting, holderOf, stuckTickHolder, waitersQueued } from '../src/ticklock.ts';
import { tempDir } from './helpers.ts';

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

test('the lock file names its holder, when it took the lock, and what for; release removes only its own', (t) => {
  const { home, clock } = world(t);
  const lock = acquire(TICK_LOCK, 'callboard say');
  assert.ok(!('heldBy' in lock));
  assert.equal(readFileSync(join(home, TICK_LOCK), 'utf8'), `${process.pid}\n${T0}\ncallboard say\n`);
  assert.deepEqual(holderOf(TICK_LOCK), { pid: process.pid, since: T0, what: 'callboard say' });
  lock.release();
  assert.equal(existsSync(join(home, TICK_LOCK)), false);

  // Taken by another process after this one let go: a second release leaves it.
  const again = acquire(TICK_LOCK, 'park');
  assert.ok(!('heldBy' in again));
  const w = other(t);
  writeFileSync(join(home, TICK_LOCK), `${w.pid}\n${clock.now}\na watcher's pass\n`);
  again.release();
  assert.equal(readFileSync(join(home, TICK_LOCK), 'utf8').split('\n')[0], String(w.pid));
});

test('a live holder keeps the lock; an exited one loses it; an older pid-only lock dates from its file', (t) => {
  const { home } = world(t);
  const w = other(t);
  writeFileSync(join(home, TICK_LOCK), `${w.pid}\n${T0}\na watcher's pass\n`);
  assert.deepEqual(acquire(TICK_LOCK, 'callboard say'), { heldBy: { pid: w.pid, since: T0, what: "a watcher's pass" } });

  // An older Callboard wrote the pid alone: the file's time stands in.
  writeFileSync(join(home, TICK_LOCK), String(w.pid));
  utimesSync(join(home, TICK_LOCK), new Date(T0 - 60_000), new Date(T0 - 60_000));
  assert.deepEqual(holderOf(TICK_LOCK), { pid: w.pid, since: T0 - 60_000, what: 'an unnamed hold' });

  // A holder that has exited: the lock is taken over.
  writeFileSync(join(home, TICK_LOCK), `999999999\n${T0}\ncallboard tick\n`);
  assert.equal(holderOf(TICK_LOCK), null);
  const lock = acquire(TICK_LOCK, 'callboard say');
  assert.ok(!('heldBy' in lock));
  assert.equal(holderOf(TICK_LOCK)?.pid, process.pid);
  lock.release();
});

test('a holder is stuck once it has held the tick lock for the pass threshold', (t) => {
  const { home, clock } = world(t);
  const w = other(t);
  writeFileSync(join(home, TICK_LOCK), `${w.pid}\n${T0}\ncallboard say\n`);
  clock.now = T0 + STUCK_AFTER_MS - 1;
  assert.equal(stuckTickHolder(), null);
  clock.now = T0 + STUCK_AFTER_MS;
  assert.deepEqual(stuckTickHolder(), { pid: w.pid, since: T0, what: 'callboard say' });
  // The watcher lock is held for the watcher's whole life: it is not a stuck tick lock.
  writeFileSync(join(home, TICK_LOCK), '');
  writeFileSync(join(home, WATCH_LOCK), `${w.pid}\n${T0}\ncallboard watch\n`);
  assert.equal(stuckTickHolder(), null);
});

test('a waiter announces itself while it waits and withdraws once it has the lock', (t) => {
  const { home, clock } = world(t);
  const w = other(t);
  writeFileSync(join(home, TICK_LOCK), `${w.pid}\n${T0}\na watcher's pass\n`);
  const seen: string[] = [];
  clock.onSleep = () => {
    // A second process (the watcher, here) sees the waiter's ticket.
    seen.push(readdirSync(join(home, 'tick.waiters')).join(','));
    if (clock.sleeps === 3) writeFileSync(join(home, TICK_LOCK), `999999999\n${T0}\na watcher's pass\n`);
  };
  const waits: number[] = [];
  const lock = acquireWaiting(TICK_LOCK, 'callboard say', 30, { onWait: (h) => waits.push(h.pid) });
  assert.ok(!('heldBy' in lock));
  assert.deepEqual(waits, [w.pid], 'told once');
  assert.equal(seen.length, 3);
  assert.ok(seen.every((s) => s.startsWith(`${process.pid}-`)), seen.join(' '));
  assert.deepEqual(readdirSync(join(home, 'tick.waiters')), [], 'withdrawn');
  lock.release();
});

test('a waiter gives up after its wait, saying once that a holder past the threshold may be stuck', (t) => {
  const { home } = world(t);
  const w = other(t);
  writeFileSync(join(home, TICK_LOCK), `${w.pid}\n${T0 - STUCK_AFTER_MS - 5000}\ncallboard say\n`);
  const stuck: number[] = [];
  const lock = acquireWaiting(TICK_LOCK, 'callboard tick', 2, { onStuck: (h) => stuck.push(h.pid) });
  assert.ok('heldBy' in lock);
  assert.equal(lock.heldBy.pid, w.pid);
  assert.deepEqual(stuck, [w.pid]);
  assert.deepEqual(readdirSync(join(home, 'tick.waiters')), [], 'withdrawn');
});

test('waitersQueued counts live tickets in time, and removes the rest', (t) => {
  const { home, clock } = world(t);
  const w = other(t);
  const dir = join(home, 'tick.waiters');
  mkdirSync(dir);
  assert.equal(waitersQueued(), false);
  writeFileSync(join(dir, '999999999-aaaa'), String(T0 + 30_000)); // exited
  writeFileSync(join(dir, `${w.pid}-bbbb`), String(T0 - 1)); // gave up
  writeFileSync(join(dir, `${process.pid}-cccc`), String(T0 + 30_000)); // this process
  assert.equal(waitersQueued(), false);
  assert.deepEqual(readdirSync(dir), [], 'stale tickets removed');
  writeFileSync(join(dir, `${w.pid}-dddd`), String(T0 + 30_000));
  assert.equal(waitersQueued(), true);
  clock.now = T0 + 30_000;
  assert.equal(waitersQueued(), false);
});

test('the watcher starts no pass while a waiter is queued, and takes the lock once it has gone', async (t) => {
  const { home, clock } = world(t);
  const w = other(t);
  const ticket = join(home, 'tick.waiters', `${w.pid}-eeee`);
  mkdirSync(join(home, 'tick.waiters'));
  writeFileSync(ticket, String(T0 + 30_000));
  // The waiter takes the lock between two of the watcher's looks, and lets it go.
  clock.onSleep = () => {
    if (clock.sleeps === 2) {
      writeFileSync(ticket, String(T0 + 30_000));
      writeFileSync(join(home, TICK_LOCK), `${w.pid}\n${clock.now}\ncallboard say\n`);
    }
    if (clock.sleeps === 4) {
      writeFileSync(ticket, String(0));
      writeFileSync(join(home, TICK_LOCK), '');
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
  writeFileSync(join(home, TICK_LOCK), `${w.pid}\n${T0}\ncallboard say\n`);
  clock.onSleep = () => {
    if (clock.now >= T0 + STUCK_AFTER_MS + 1000) writeFileSync(join(home, TICK_LOCK), '');
  };
  const stuck: number[] = [];
  const release = await acquireForPass({ onStuck: (h) => stuck.push(h.pid) });
  assert.deepEqual(stuck, [w.pid]);
  release();
});
