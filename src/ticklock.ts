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
// The tick lock's holder writes what it is doing to tick.progress as each
// step starts (progress), so a holder that is slow is told from one that is
// stuck by whether it moves, not by how long it has held the lock.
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
import { closeSync, existsSync, fstatSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { nowMs, sleep, sleepSync } from './clock.ts';
import { callboardHome } from './paths.ts';

export const TICK_LOCK = 'tick.lock';
export const WATCH_LOCK = 'watch.lock';
const WAITERS = 'tick.waiters';

const PROGRESS = 'tick.progress';

/**
 * A holder of the tick lock whose step has not changed for this long is
 * reported as stuck; one that reports no steps, once it has held the lock
 * this long. A step takes seconds, and so does every hold without steps.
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

/**
 * What tells a process from a later one given its pid: the boot and the
 * clock tick it started at (/proc/<pid>/stat, field 22), or null where they
 * cannot be read (not Linux, or a process this one cannot see).
 */
function instanceOf(pid: number): string | null {
  try {
    const stat = readFileSync(join(procRoot, String(pid), 'stat'), 'utf8');
    // Fields after the command name, which is in parentheses and may hold spaces; the start time is field 22.
    const start = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
    const boot = readFileSync(join(procRoot, 'sys', 'kernel', 'random', 'boot_id'), 'utf8').trim();
    return start && boot ? `${boot}:${start}` : null;
  } catch {
    return null;
  }
}

let procRoot = '/proc';
let ownInstance: string | null | undefined;

/** For tests: where process identity is read (a directory without it stands for a system that has none); null for /proc. */
export function useProcRoot(dir: string | null): void {
  procRoot = dir ?? '/proc';
  ownInstance = undefined;
}

function selfInstance(): string | null {
  if (ownInstance === undefined) ownInstance = instanceOf(process.pid);
  return ownInstance;
}

/**
 * A lock file as read: its holder, and the process instance its sidecar
 * records (null when it records none, or the sidecar cannot be read). A
 * holder with no sidecar at all (what null) is an older Callboard's; one
 * whose sidecar is there but unreadable or says nothing has what ''.
 */
interface OnFile extends Holder {
  instance: string | null;
}

function bare(r: OnFile): Holder {
  return { pid: r.pid, since: r.since, what: r.what };
}

/**
 * Whether the live process with the pid on file is the one that wrote it. An
 * older Callboard's, its pid alone with no sidecar, is taken at its word.
 * One of this Callboard's must be shown to be the instance its sidecar
 * records: a holder that died left its pid behind, and the number may since
 * have gone to an unrelated process. Where that cannot be shown (the sidecar
 * cannot be read or records none, or the process's identity cannot be read),
 * it is not.
 */
function isWriter(r: OnFile): boolean {
  if (!alive(r.pid)) return false;
  if (r.what === null) return true;
  return r.instance !== null && instanceOf(r.pid) === r.instance;
}

/** The lock file's holder, read from one open file, or null when there is none. */
function readLockFile(path: string): OnFile | null {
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
  let instance: string | null = null;
  if (pid > 0) {
    try {
      const [w, i] = readFileSync(sidecar(path, pid), 'utf8').split('\n');
      what = w?.trim() ?? '';
      instance = i?.trim() || null;
    } catch (e) {
      // None at all: an older Callboard's lock. One that is there but cannot be read is no evidence of that.
      if (code(e) !== 'ENOENT') what = '';
    }
  }
  return { pid, since, what, instance };
}

/**
 * The process holding the lock, or null when it is free, its holder has
 * exited, or no holder can be named. A holder of this Callboard is named
 * only while it holds the kernel lock and is the process instance that
 * wrote the pid: one it left by dying may since have gone to another
 * process, which is never named. An older Callboard's, its pid alone, is
 * the holder while that pid lives.
 */
export function holderOf(name: string): Holder | null {
  const path = lockPath(name);
  const r = readLockFile(path);
  if (!r || !alive(r.pid)) return null;
  if (r.what === null) return bare(r);
  if (r.pid === process.pid) return mine.has(name) ? bare(r) : null;
  return isWriter(r) && kernelHeld(path) ? bare(r) : null;
}

/** Whether a process holds the kernel lock behind the lock at path: taken and let go at once if not. */
function kernelHeld(path: string): boolean {
  if (!existsSync(kernelPath(path))) return false;
  const k = kernelLock(path);
  if (!k) return true;
  kernelUnlock(k);
  return false;
}

function kernelPath(path: string): string {
  return `${path}.db`;
}

/** The file behind the named lock's kernel lock: the process that holds it has it open. */
export function kernelFile(name: string): string {
  return kernelPath(lockPath(name));
}

/** This process, as another can tell later whether it still runs (processRuns). */
export function processMark(): string {
  return `${process.pid} ${selfInstance() ?? ''}`.trim();
}

/**
 * Whether the process that left a mark still runs. Where no system says
 * which process has a pid (no /proc), a live pid counts only while the mark
 * is young: the number may since have gone to another.
 */
export function processRuns(mark: string, since: number): boolean {
  const [pid, instance] = mark.split(' ');
  if (!alive(Number(pid))) return false;
  return instance ? instanceOf(Number(pid)) === instance : nowMs() - since < STUCK_AFTER_MS;
}

/** How long the holder has held the lock, in milliseconds. */
export function heldMs(h: Holder): number {
  return Math.max(0, nowMs() - h.since);
}

/** What the tick lock's holder is doing, and since when. */
export interface Progress {
  at: number;
  /** The step in words that name no task: "reading a pull request from GitHub". Any view may show it. */
  step: string;
  /** What it is about ("PR #12 of demo.3"), for the developer's full view only; '' for nothing more. */
  about: string;
}

/** Records the step this process starts, if it holds the tick lock. */
export function progress(step: string, about = ''): void {
  if (!mine.has(TICK_LOCK)) return;
  const path = lockPath(PROGRESS);
  try {
    // Moved into place whole: a reader never finds half of it, and takes that for a holder that reports nothing.
    writeFileSync(`${path}.tmp`, JSON.stringify({ pid: process.pid, at: nowMs(), step, about }));
    renameSync(`${path}.tmp`, path);
  } catch {
    /* no space, say: the holder is judged by its hold instead */
  }
}

/** The step the holder last reported during this hold, or null when it has reported none. */
export function progressOf(h: Holder): Progress | null {
  try {
    const p = JSON.parse(readFileSync(lockPath(PROGRESS), 'utf8')) as Progress & { pid: number };
    // A step from before the lock was taken is an earlier hold's; the file's time is kept to the millisecond at best.
    return p.pid === h.pid && p.at >= h.since - 1 ? { at: p.at, step: p.step, about: p.about } : null;
  } catch {
    return null;
  }
}

/** A holder of the tick lock that keeps passes from running, since when nothing has moved, and its last step if it reported one. */
export interface Stuck extends Holder {
  stuckSince: number;
  step: Progress | null;
}

/** The watcher's passes: when the last ran, on Callboard's clock (null for never), and how often it runs one. */
export interface Passes {
  last: number | null;
  everyMs: number;
}

/**
 * The holder as stuck, or null when it is not. A holder of this Callboard
 * is stuck once its step has not changed for much longer than a step takes
 * (or, when it reports none, once it has held the lock that long). An
 * older Callboard's watcher holds the lock for its whole life and runs its
 * passes all the while, so an older holder is stuck only once its passes
 * are overdue too: none for three of the watcher's intervals (as the
 * watcher's health counts them) and the pass threshold.
 */
export function stuck(h: Holder, passes: Passes | null): Stuck | null {
  if (!(h.pid > 0)) return null;
  if (h.what !== null) {
    const step = progressOf(h);
    const from = step?.at ?? h.since;
    return nowMs() - from >= STUCK_AFTER_MS ? { ...h, stuckSince: from, step } : null;
  }
  const since = passes?.last != null ? Math.max(h.since, passes.last) : h.since;
  const after = Math.max(STUCK_AFTER_MS, 3 * (passes?.everyMs ?? 0));
  return nowMs() - since >= after ? { ...h, stuckSince: since, step: null } : null;
}

/** The tick lock's holder when it keeps passes from running, or null. */
export function stuckTickHolder(passes: Passes | null): Stuck | null {
  const h = holderOf(TICK_LOCK);
  return h && stuck(h, passes);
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
  const file = kernelPath(path);
  // Created here, so a file system error is reported as one, not as SQLite's
  // "unable to open". (This process holds no lock on it: closing a file drops
  // the closing process's record locks on it.)
  if (!existsSync(file)) closeSync(openSync(file, 'a'));
  const db = new DatabaseSync(file, { timeout: 0 });
  try {
    // Nothing is ever written to it: the journal stays in memory, not beside the file.
    db.exec('PRAGMA journal_mode = MEMORY');
    db.exec('BEGIN EXCLUSIVE');
    return db;
  } catch (e) {
    db.close();
    if ((e as { errcode?: number }).errcode === SQLITE_BUSY) return null;
    throw e;
  }
}

/** Lets go of the kernel lock: closing the connection does, whatever the rollback does. */
function kernelUnlock(db: DatabaseSync): void {
  try {
    db.exec('ROLLBACK');
  } finally {
    db.close();
  }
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
 * replace it. With the kernel lock in hand, a pid on file with a sidecar is
 * one that died holding it, whatever process has that number now; an older
 * Callboard's, which takes the pid file alone, is honoured while its pid
 * lives. Once the kernel lock is taken, everything up to the return is
 * under it, and it is let go of if anything fails.
 */
export function acquire(name: string, what: string): Lock {
  if (mine.has(name)) return take(name);
  mkdirSync(callboardHome(), { recursive: true });
  const path = lockPath(name);
  const side = sidecar(path, process.pid);
  for (let i = 0; i < ATTEMPTS; i++) {
    const k = kernelLock(path);
    if (!k) {
      const h = readLockFile(path);
      if (h && h.pid !== process.pid && isWriter(h)) return { heldBy: bare(h) };
      // Its holder is between taking the kernel lock and writing its pid, or
      // between removing its pid and letting go (a moment), or is clearing a
      // dead holder's pid, which another process may have now.
      sleepSync(5);
      continue;
    }
    let taken = false;
    try {
      const h = readLockFile(path);
      if (h && h.what === null && alive(h.pid) && h.pid !== process.pid) return { heldBy: bare(h) };
      // An older Callboard creates the file, then writes its pid.
      if (h && h.pid === 0 && nowMs() - h.since < WRITING_MS) {
        sleepSync(5);
        continue;
      }
      if (h) {
        rmSync(path, { force: true });
        if (h.pid > 0 && h.pid !== process.pid) rmSync(sidecar(path, h.pid), { force: true });
      }
      writeFileSync(side, `${what}\n${selfInstance() ?? ''}\n`);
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
        try {
          rmSync(side, { force: true });
        } finally {
          kernelUnlock(k);
        }
      }
    }
    // Removes the pid file while it is still ours, then lets go of the
    // kernel lock, even if the removal fails: a pid left on file with its
    // sidecar is cleared by the next holder.
    const release = () => {
      mine.delete(name);
      process.removeListener('exit', release);
      try {
        if (readLockFile(path)?.pid === process.pid) rmSync(path, { force: true });
        rmSync(side, { force: true });
      } finally {
        kernelUnlock(k);
      }
    };
    process.once('exit', release);
    mine.set(name, { takes: 0, release });
    return take(name);
  }
  // Still being taken or let go after every look: contention, which the
  // caller waits out like any other. Its holder's pid is not on file.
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

/**
 * The processes that wait for the tick lock now, by their tickets: live
 * ones whose deadline has not passed. Reads only, so the console can ask
 * whether a command it runs is waiting for the lock.
 */
export function tickWaiters(): Set<number> {
  const out = new Set<number>();
  let names: string[];
  try {
    names = readdirSync(lockPath(WAITERS));
  } catch {
    return out;
  }
  for (const n of names) {
    const [pid, deadline] = n.split('-').map(Number) as [number, number];
    if (alive(pid) && nowMs() < deadline) out.add(pid);
  }
  return out;
}

export interface WaitHooks {
  /** Called once, when the lock is first found held. */
  onWait?: (h: Holder) => void;
  /** Called once, when a holder is found to keep passes from running. */
  onStuck?: (s: Stuck) => void;
  /** The watcher's passes: how an older Callboard's watcher is told from a stuck one. */
  passes?: () => Passes;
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
      const s: Stuck | null = toldStuck ? null : stuck(lock.heldBy, hooks.passes?.() ?? null);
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
      const s: Stuck | null = toldStuck === lock.heldBy.pid ? null : stuck(lock.heldBy, hooks.passes?.() ?? null);
      if (s) {
        hooks.onStuck?.(s);
        toldStuck = s.pid;
      }
    }
    await sleep(RETRY_MS);
  }
}
