// The tick lock and the watcher lock.
//
// The tick lock lets one process at a time reconcile and type into
// sessions: a pass (the watcher's or callboard tick), say, park's immediate
// pass, and the refresh before close and its kin. The watcher holds it only
// while a pass runs and sleeps without it, so commands that need it take it
// between passes. A command that wants it while a pass runs announces itself
// (a ticket under tick.waiters/), and the watcher does not start its next
// pass while a live ticket is there, so the command is not starved.
//
// The watcher lock lets one watcher run at a time. Its holder keeps it for
// its whole life.
//
// Each lock is a file in the Callboard home holding its holder's pid, the
// time it was taken, and what it was taken for; it is held while that pid
// is alive. Node has no portable kernel lock, and Callboard takes no
// dependency for one. A lock file of an older Callboard holds the pid alone.
import { closeSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { nowMs, sleep, sleepSync } from './clock.ts';
import { callboardHome } from './paths.ts';

export const TICK_LOCK = 'tick.lock';
export const WATCH_LOCK = 'watch.lock';
const WAITERS = 'tick.waiters';

/**
 * A holder that has kept the tick lock this long is reported: a pass takes
 * seconds, and so does every other hold.
 */
export const STUCK_AFTER_MS = 2 * 60_000;

/** How often a waiter tries the lock again, in milliseconds. */
const RETRY_MS = 100;

export interface Holder {
  pid: number;
  /** When it took the lock, on Callboard's clock; null when the lock file does not say (an older Callboard's). */
  since: number | null;
  /** What it took the lock for: "a watcher's pass", "callboard say", and the like. */
  what: string;
}

export type Lock = { release: () => void } | { heldBy: Holder };

function alive(pid: number): boolean {
  if (!(pid > 0)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: the process exists but belongs to someone else.
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function lockPath(name: string): string {
  return join(callboardHome(), name);
}

/** The lock file's contents, or null when there is none. */
function readLockFile(path: string): Holder | null {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return null;
  }
  const [pid, since, what] = text.split('\n');
  let at = Number(since);
  if (!since || !Number.isFinite(at)) {
    try {
      at = statSync(path).mtimeMs;
    } catch {
      at = NaN;
    }
  }
  return { pid: Number(pid) || 0, since: Number.isFinite(at) ? at : null, what: what?.trim() || 'an unnamed hold' };
}

/** The live process holding the lock, or null when it is free or its holder has exited. */
export function holderOf(name: string): Holder | null {
  const h = readLockFile(lockPath(name));
  return h && alive(h.pid) ? h : null;
}

/** How long the holder has held the lock, in milliseconds, or null when unknown. */
export function heldMs(h: Holder): number | null {
  return h.since === null ? null : Math.max(0, nowMs() - h.since);
}

/** Whether the holder has held the lock much longer than a pass takes. */
export function isStuck(h: Holder): boolean {
  const ms = heldMs(h);
  return ms !== null && ms >= STUCK_AFTER_MS;
}

/** The tick lock's holder when it has held it much longer than a pass takes, or null. */
export function stuckTickHolder(): Holder | null {
  const h = holderOf(TICK_LOCK);
  return h && isStuck(h) ? h : null;
}

/** Takes the lock, or reports the live process that holds it. */
export function acquire(name: string, what: string): Lock {
  mkdirSync(callboardHome(), { recursive: true });
  const path = lockPath(name);
  for (let i = 0; i < 2; i++) {
    try {
      const fd = openSync(path, 'wx');
      writeFileSync(fd, `${process.pid}\n${nowMs()}\n${what}\n`);
      closeSync(fd);
      break;
    } catch {
      const h = readLockFile(path);
      // A lock this process holds (the simulator runs commands in its own
      // process) or one whose holder has exited is taken over.
      if (h && alive(h.pid) && h.pid !== process.pid) return { heldBy: h };
      rmSync(path, { force: true });
    }
  }
  // Removes the lock once, and only while it is still ours: another process
  // may take it once a short hold lets it go.
  let held = true;
  const release = () => {
    if (!held) return;
    held = false;
    process.removeListener('exit', release);
    if (readLockFile(path)?.pid === process.pid) rmSync(path, { force: true });
  };
  process.once('exit', release);
  return { release };
}

/** Announces that this process waits for the tick lock until deadline; returns what withdraws it. */
function announce(deadline: number): () => void {
  const dir = lockPath(WAITERS);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${process.pid}-${randomBytes(4).toString('hex')}`);
  writeFileSync(path, String(deadline));
  let gone = false;
  const withdraw = () => {
    if (gone) return;
    gone = true;
    process.removeListener('exit', withdraw);
    rmSync(path, { force: true });
  };
  process.once('exit', withdraw);
  return withdraw;
}

/** Whether a live process waits for the tick lock. Removes the tickets of waiters that have exited or given up. */
export function waitersQueued(): boolean {
  const dir = lockPath(WAITERS);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return false;
  }
  let queued = false;
  for (const n of names) {
    const pid = Number(n.split('-')[0]);
    let deadline = NaN;
    try {
      deadline = Number(readFileSync(join(dir, n), 'utf8'));
    } catch {
      continue;
    }
    if (pid !== process.pid && alive(pid) && nowMs() < deadline) queued = true;
    else rmSync(join(dir, n), { force: true });
  }
  return queued;
}

export interface WaitHooks {
  /** Called once, when the lock is first found held. */
  onWait?: (h: Holder) => void;
  /** Called once, when a holder is found to have held it much longer than a pass takes. */
  onStuck?: (h: Holder) => void;
}

/**
 * Takes the lock, waiting up to waitS seconds for its holder to let go. A
 * waiter for the tick lock announces itself, so the watcher lets it in
 * before its next pass.
 */
export function acquireWaiting(name: string, what: string, waitS: number, hooks: WaitHooks = {}): Lock {
  const end = nowMs() + waitS * 1000;
  let withdraw: (() => void) | null = null;
  let told = false;
  let toldStuck = false;
  try {
    for (;;) {
      const lock = acquire(name, what);
      if (!('heldBy' in lock) || nowMs() >= end) return lock;
      if (name === TICK_LOCK && !withdraw) withdraw = announce(end);
      if (!told) hooks.onWait?.(lock.heldBy);
      told = true;
      if (!toldStuck && isStuck(lock.heldBy)) {
        hooks.onStuck?.(lock.heldBy);
        toldStuck = true;
      }
      sleepSync(RETRY_MS);
    }
  } finally {
    withdraw?.();
  }
}

/**
 * The watcher's take of the tick lock for one pass. It lets in any command
 * that has announced itself first, and waits for the holder as long as it
 * holds the lock, telling onStuck once when the holder has held it much
 * longer than a pass takes. It waits on the event loop, so the console
 * serves meanwhile.
 */
export async function acquireForPass(hooks: WaitHooks = {}): Promise<() => void> {
  let toldStuck: number | null = null;
  for (;;) {
    if (!waitersQueued()) {
      const lock = acquire(TICK_LOCK, "a watcher's pass");
      if (!('heldBy' in lock)) return lock.release;
      if (toldStuck !== lock.heldBy.pid && isStuck(lock.heldBy)) {
        hooks.onStuck?.(lock.heldBy);
        toldStuck = lock.heldBy.pid;
      }
    }
    await sleep(RETRY_MS);
  }
}
