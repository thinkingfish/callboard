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
// Who holds a lock is decided by a kernel lock: SQLite's exclusive lock on
// <lock>.db (node:sqlite, so no dependency), a POSIX record lock that the
// kernel lets go of when its holder exits, however it exits. A process that
// crashes holding it therefore leaves nothing another must break.
//
// Each lock is also a file in the Callboard home holding its holder's pid
// alone, as every Callboard before this one writes and reads it, so an
// older command run against the same home still sees a lock that is held,
// and every command can name the holder. Only the holder of the kernel lock
// writes or removes it. The file's modification time is when it was taken,
// on Callboard's clock, and a sidecar, <lock>.<pid>, says what for; a holder
// without one is an older Callboard's, which takes the pid file alone and
// is honoured while its pid is alive. The file is written whole under a
// temporary name and linked into place, so no one ever reads it
// half-written.
import { closeSync, existsSync, fstatSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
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

/** A holder of the tick lock that keeps passes from running, and since when it has. */
export interface Stuck extends Holder {
  stuckSince: number;
}

/**
 * The holder as stuck, or null when it is not. A holder of this Callboard
 * is stuck once it has held the lock much longer than a pass takes. An
 * older Callboard's watcher holds the lock for its whole life and runs its
 * passes all the while, so an older holder is stuck only once no pass has
 * run (lastPass, on Callboard's clock; null for never) for as long either.
 */
export function stuck(h: Holder, lastPass: number | null): Stuck | null {
  if (!(h.pid > 0)) return null;
  const since = h.what === null && lastPass !== null ? Math.max(h.since, lastPass) : h.since;
  return nowMs() - since >= STUCK_AFTER_MS ? { ...h, stuckSince: since } : null;
}

/** The tick lock's holder when it keeps passes from running, or null. */
export function stuckTickHolder(lastPass: number | null): Stuck | null {
  const h = holderOf(TICK_LOCK);
  return h && stuck(h, lastPass);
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
 * Takes the kernel lock behind the named lock: SQLite's exclusive lock on
 * <lock>.db, a POSIX record lock the kernel lets go of when its process
 * exits, however it exits. Returns null when another process has it. The
 * file is never removed, so every process locks the same one.
 */
function kernelLock(path: string): DatabaseSync | null {
  const file = `${path}.db`;
  // Created here, so a file system error is reported as one, not as SQLite's
  // "unable to open". (This process holds no lock on it: closing a file drops
  // the closing process's record locks on it.)
  if (!existsSync(file)) closeSync(openSync(file, 'a'));
  const db = new DatabaseSync(file, { timeout: 0 });
  try {
    db.exec('BEGIN EXCLUSIVE');
    return db;
  } catch (e) {
    db.close();
    if ((e as { errcode?: number }).errcode === SQLITE_BUSY) return null;
    throw e;
  }
}

function kernelUnlock(db: DatabaseSync): void {
  db.exec('ROLLBACK');
  db.close();
}

const SQLITE_BUSY = 5;

/** How many times acquire looks again after finding a lock that is being taken, let go, or written. */
const ATTEMPTS = 50;

/** The locks this process holds, and how many of its takes hold each. */
const mine = new Map<string, { takes: number; release: () => void }>();

/**
 * Holds the lock for one take: a take of a lock this process already holds
 * (the simulator runs commands in its own process) counts, and the lock goes
 * when the last take lets go.
 */
function take(name: string): { release: () => void } {
  const m = mine.get(name)!;
  m.takes++;
  let done = false;
  return {
    release: () => {
      if (done) return;
      done = true;
      if (--m.takes === 0) m.release();
    },
  };
}

/**
 * Takes the lock, or reports the live process that holds it. A file
 * system error (no space, no permission) is thrown, never taken for a
 * lock.
 *
 * Only a process holding the kernel lock touches the pid file, so two
 * processes of this Callboard never both find a holder exited and both
 * replace it. An older Callboard takes the pid file alone; it is honoured
 * while its holder lives.
 */
export function acquire(name: string, what: string): Lock {
  if (mine.has(name)) return take(name);
  mkdirSync(callboardHome(), { recursive: true });
  const path = lockPath(name);
  const side = sidecar(path, process.pid);
  for (let i = 0; i < ATTEMPTS; i++) {
    const k = kernelLock(path);
    const h = readLockFile(path);
    if (h && alive(h.pid) && h.pid !== process.pid) {
      if (k) kernelUnlock(k);
      return { heldBy: h };
    }
    if (!k) {
      // Its holder is between taking the kernel lock and writing its pid, or
      // between removing its pid and letting go: a moment.
      sleepSync(5);
      continue;
    }
    let taken = false;
    try {
      // An older Callboard creates the file, then writes its pid.
      if (h && h.pid === 0 && nowMs() - h.since < WRITING_MS) {
        sleepSync(5);
        continue;
      }
      if (h) {
        rmSync(path, { force: true });
        if (h.pid > 0 && h.pid !== process.pid) rmSync(sidecar(path, h.pid), { force: true });
      }
      writeFileSync(side, `${what}\n`);
      try {
        publish(path, String(process.pid));
      } catch (e) {
        // An older Callboard took it in between.
        if (code(e) === 'EEXIST') continue;
        throw e;
      }
      taken = true;
    } finally {
      if (!taken) {
        rmSync(side, { force: true });
        kernelUnlock(k);
      }
    }
    // Removes the pid file while it is still ours, then lets go of the kernel lock.
    const release = () => {
      mine.delete(name);
      process.removeListener('exit', release);
      if (readLockFile(path)?.pid === process.pid) rmSync(path, { force: true });
      rmSync(side, { force: true });
      kernelUnlock(k);
    };
    process.once('exit', release);
    mine.set(name, { takes: 0, release });
    return take(name);
  }
  // Still being taken or let go after every look: contention, which the
  // caller waits out like any other. Its holder has not written its pid.
  return { heldBy: { pid: 0, since: nowMs(), what: null } };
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
  /** Called once, when a holder is found to keep passes from running. */
  onStuck?: (s: Stuck) => void;
  /** When the last pass ran, on Callboard's clock, or null for never: how an older Callboard's watcher is told from a stuck one. */
  lastPass?: () => number | null;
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
      const s: Stuck | null = toldStuck ? null : stuck(lock.heldBy, hooks.lastPass?.() ?? null);
      if (s) {
        hooks.onStuck?.(s);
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
      const s: Stuck | null = toldStuck === lock.heldBy.pid ? null : stuck(lock.heldBy, hooks.lastPass?.() ?? null);
      if (s) {
        hooks.onStuck?.(s);
        toldStuck = s.pid;
      }
    }
    await sleep(RETRY_MS);
  }
}
