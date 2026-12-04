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
// Each lock is a file in the Callboard home holding its holder's pid alone,
// as every Callboard before this one writes and reads it, so an older
// command run against the same home still sees a lock that is held. The
// file's modification time is when it was taken, on Callboard's clock, and
// a sidecar, <lock>.<pid>, says what for; a holder without one is an older
// Callboard's. A lock is held while its pid is alive. Node has no portable
// kernel lock, and Callboard takes no dependency for one. The file is
// written whole under a temporary name and linked into place, which fails
// if a lock is there, so no one ever reads it half-written; a lock whose
// holder has exited is removed only under a guard, after a second look.
import { closeSync, fstatSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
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

/** An empty lock file this young is an older Callboard's, between creating it and writing its pid. */
const WRITING_MS = 1000;

export interface Holder {
  pid: number;
  /** When it took the lock, on Callboard's clock (an older Callboard's: on the real clock). */
  since: number;
  /** What it took the lock for: "a watcher's pass", "callboard say", and the like; null for an older Callboard, which does not say. */
  what: string | null;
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

function code(e: unknown): string | undefined {
  return (e as NodeJS.ErrnoException).code;
}

function lockPath(name: string): string {
  return join(callboardHome(), name);
}

function sidecar(path: string, pid: number): string {
  return `${path}.${pid}`;
}

/** The lock file's holder, read from one open file, or null when there is none. */
function readLockFile(path: string): Holder | null {
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch (e) {
    if (code(e) === 'ENOENT') return null;
    throw e;
  }
  let pid: number;
  let since: number;
  try {
    pid = Number(readFileSync(fd, 'utf8').trim()) || 0;
    since = fstatSync(fd).mtimeMs;
  } finally {
    closeSync(fd);
  }
  let what: string | null = null;
  if (pid > 0) {
    try {
      what = readFileSync(sidecar(path, pid), 'utf8').trim() || null;
    } catch {
      /* an older Callboard's lock */
    }
  }
  return { pid, since, what };
}

/** The live process holding the lock, or null when it is free or its holder has exited. */
export function holderOf(name: string): Holder | null {
  const h = readLockFile(lockPath(name));
  return h && alive(h.pid) ? h : null;
}

/** How long the holder has held the lock, in milliseconds. */
export function heldMs(h: Holder): number {
  return Math.max(0, nowMs() - h.since);
}

/** Whether the holder has held the lock much longer than a pass takes. */
export function isStuck(h: Holder): boolean {
  return heldMs(h) >= STUCK_AFTER_MS;
}

/** The tick lock's holder when it has held it much longer than a pass takes, or null. */
export function stuckTickHolder(): Holder | null {
  const h = holderOf(TICK_LOCK);
  return h && isStuck(h) ? h : null;
}

/**
 * The live holder of the tick lock when it is an older Callboard, whose
 * watcher holds it for its whole life and takes no watcher lock.
 */
export function olderHolder(): Holder | null {
  const h = holderOf(TICK_LOCK);
  return h && h.what === null && h.pid !== process.pid ? h : null;
}

/** Publishes a file whole at path, failing with EEXIST if one is there. */
function publish(path: string, text: string): void {
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, text);
    const at = new Date(nowMs());
    utimesSync(tmp, at, at);
    linkSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

/**
 * Removes a lock whose holder has exited, or this process's own, under a
 * guard (<lock>.break), and only if a second look under it agrees: two
 * processes that both saw the same exited holder do not both remove a
 * lock, the second removing the lock the first just took. Returns without
 * removing anything when another process has the guard.
 */
function breakStale(path: string): void {
  const guard = `${path}.break`;
  try {
    publish(guard, String(process.pid));
  } catch (e) {
    if (code(e) !== 'EEXIST') throw e;
    // A guard is held for an instant; one whose holder died there is removed.
    const g = readLockFile(guard);
    if (g && !alive(g.pid) && g.pid !== process.pid) rmSync(guard, { force: true });
    return;
  }
  try {
    const h = readLockFile(path);
    if (!h || (alive(h.pid) && h.pid !== process.pid)) return;
    if (h.pid === 0 && nowMs() - h.since < WRITING_MS) return;
    rmSync(path, { force: true });
    if (h.pid > 0 && h.pid !== process.pid) rmSync(sidecar(path, h.pid), { force: true });
  } finally {
    rmSync(guard, { force: true });
  }
}

/** How many times acquire looks again after finding a lock that is being broken or written. */
const ATTEMPTS = 200;

/**
 * Takes the lock, or reports the live process that holds it. A file
 * system error (no space, no permission) is thrown, never taken for a
 * lock.
 */
export function acquire(name: string, what: string): Lock {
  mkdirSync(callboardHome(), { recursive: true });
  const path = lockPath(name);
  const mine = sidecar(path, process.pid);
  writeFileSync(mine, `${what}\n`);
  let taken = false;
  try {
    for (let i = 0; i < ATTEMPTS; i++) {
      try {
        publish(path, String(process.pid));
        taken = true;
        break;
      } catch (e) {
        if (code(e) !== 'EEXIST') throw e;
      }
      const h = readLockFile(path);
      if (!h) continue;
      // A lock this process holds (the simulator runs commands in its own
      // process) or one whose holder has exited is taken over.
      if (alive(h.pid) && h.pid !== process.pid) return { heldBy: h };
      if (h.pid === 0 && nowMs() - h.since < WRITING_MS) sleepSync(5);
      else breakStale(path);
    }
    if (!taken) throw new Error(`could not take ${path}: it was being written or removed throughout ${ATTEMPTS} tries`);
  } finally {
    if (!taken) rmSync(mine, { force: true });
  }
  // Removes the lock once, and only while it is still ours: another process
  // may take it once a short hold lets it go.
  let held = true;
  const release = () => {
    if (!held) return;
    held = false;
    process.removeListener('exit', release);
    if (readLockFile(path)?.pid === process.pid) rmSync(path, { force: true });
    rmSync(mine, { force: true });
  };
  process.once('exit', release);
  return { release };
}

/**
 * Announces that this process waits for the tick lock until deadline;
 * returns what withdraws it. The ticket's name carries the pid and the
 * deadline, so it is whole the moment it appears.
 */
function announce(deadline: number): () => void {
  const dir = lockPath(WAITERS);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${process.pid}-${deadline}-${randomBytes(4).toString('hex')}`);
  writeFileSync(path, '');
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
    const [pid, deadline] = n.split('-').map(Number) as [number, number];
    if (pid === process.pid) continue; // its own, withdrawn when it is done
    if (alive(pid) && nowMs() < deadline) queued = true;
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
