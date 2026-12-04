// The test runner's queue (test/admission.ts), as Callboard reads it to say
// that a session waits for a test run rather than being stuck.
//
// A run waiting to start holds a ticket, callboard-test-wait-<pid>.ticket in
// its lock directory ($XDG_RUNTIME_DIR, or the temp directory), with its
// pid and arrival time in JSON. The ticket is locked by a flock(1) process
// the runner starts, `flock -n -E 75 <ticket> -c 'echo held; exec cat'`,
// which lives in the runner's process tree for as long as the run waits:
// its arguments name the ticket. The runner removes the ticket once the run
// is admitted. Runs that arrived earlier and still wait go first, except
// that a run of unit files only passes a run that the end-to-end limit
// holds (queue, which the runner uses too); an admitted run holds
// callboard-test-run-<pid>.lock, which says whether it has end-to-end
// files.
//
// Who waits and who runs is read as the runner reads it, here, for both:
// a ticket or a run's lock file counts while its flock is held, and a held
// slot lock of an older runner (callboard-test-slot-<n>.lock) counts as a
// run with end-to-end files unless it names a run of this runner.
//
// How a lock is seen to be held differs. The runner tries the lock
// (flockHeld), under its admission lock, which is also held while a run
// registers its ticket. A view must never take a lock: a try that takes a
// new ticket's free lock before its runner does would make that runner's
// registration fail. So Callboard reads /proc/locks, which lists the files
// whose flock is held and takes no lock (heldInProcLocks).
//
// A session in a lane runs in a pid namespace and a /tmp of its own, so the
// ticket's path is the lane's: the queue is read through the flock
// process's /proc/<pid>/root.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { type ProcTable, cmdline, treeOf } from './resources.ts';

/** A ticket's file name: callboard-test-wait-<pid>.ticket. */
export const TICKET = /^callboard-test-wait-\d+\.ticket$/;

export const ticketName = (pid: number) => `callboard-test-wait-${pid}.ticket`;

/** An admitted run's lock file, callboard-test-run-<pid>.lock, with its pid, start, footprint, and whether it has end-to-end files in JSON. */
export const RUN = /^callboard-test-run-\d+\.lock$/;

/** A slot lock of a runner from before tickets, which knows only slots; a run of this runner writes its pid into those it holds. */
export const SLOT = /^callboard-test-slot-\d+\.lock$/;

/**
 * Whether someone holds the flock on a file, by trying it: the try holds
 * the lock for a moment when it is free. Only the runner uses it, under its
 * admission lock.
 */
export function flockHeld(file: string): boolean {
  return existsSync(file) && spawnSync('flock', ['-n', '-E', '75', file, 'true']).status === 75;
}

/** The most times procLocks reads /proc/locks, looking for two readings in a row that agree. */
export const LOCK_READINGS = 10;

/**
 * Who holds each file's flock, from /proc/locks, which takes no lock: the
 * holders' pids, as this process's /proc numbers them, by file. A FLOCK
 * line names the file as <major>:<minor>:<inode>, the device's numbers in
 * hex, after its holder's pid. Null when it cannot be read (not Linux).
 *
 * One reading can miss a lock held throughout it. The kernel serves the
 * file a page (about 4 KiB) at a time and starts each page at the index of
 * the next lock; a lock released between two pages, earlier in the list,
 * moves the rest up one place, so the next page starts one lock late and
 * that lock is in no page. So the file is read until two readings in a
 * row are the same, which no lock came or went during, or LOCK_READINGS
 * times, and a holder in any reading counts. A lock released during the
 * readings may count as held, as it would had it been released just after
 * one reading. `locks` is the file, or what reads it, for a test.
 */
export function procLocks(locks: string | (() => string | null) = '/proc/locks'): ((file: string) => number[]) | null {
  const holders = new Map<string, Set<number>>();
  let readable = false;
  let last: string | null = null;
  for (let i = 0; i < LOCK_READINGS; i++) {
    const text = typeof locks === 'string' ? read(locks) : locks();
    if (text === null) continue;
    readable = true;
    if (text === last) break;
    last = text;
    for (const line of text.split('\n')) {
      const f = line.trim().split(/\s+/);
      // "1: FLOCK  ADVISORY  WRITE 2648640 103:03:16934039 0 EOF"; a waiter's line starts "1: -> FLOCK".
      if (f[1] !== 'FLOCK' || !f[5]) continue;
      const key = f[5].toLowerCase();
      holders.set(key, (holders.get(key) ?? new Set()).add(Number(f[4])));
    }
  }
  if (!readable) return null;
  return (file) => {
    let st;
    try {
      st = statSync(file, { bigint: true });
    } catch {
      return [];
    }
    // Linux's dev_t: the major in bits 8–19 and above 32, the minor in bits 0–7 and 20–31.
    const major = ((st.dev >> 8n) & 0xfffn) | ((st.dev >> 32n) & ~0xfffn);
    const minor = (st.dev & 0xffn) | ((st.dev >> 12n) & ~0xffn);
    const hex = (n: bigint) => n.toString(16).padStart(2, '0');
    return [...(holders.get(`${hex(major)}:${hex(minor)}:${st.ino}`) ?? [])];
  };
}

/** Whether someone holds the flock on a file, from /proc/locks (procLocks). */
export function heldInProcLocks(locks: string | (() => string | null) = '/proc/locks'): ((file: string) => boolean) | null {
  const holders = procLocks(locks);
  return holders && ((file) => holders(file).length > 0);
}

export interface Waiter {
  pid: number;
  /** ms since the epoch. */
  arrived: number;
  /** Whether it has end-to-end files; absent on an older runner's ticket, which no run passes. */
  e2e?: boolean;
  /** The end-to-end limit it waits under (CALLBOARD_TEST_E2E_RUNS); present with e2e. */
  e2eRuns?: number;
}

/** A ticket's waiter; null when it names no pid and arrival, which is no place in line. */
export function parseTicket(text: string): Waiter | null {
  let w: unknown;
  try {
    w = JSON.parse(text);
  } catch {
    return null;
  }
  // Any JSON parses, null and numbers too: only an object can name a place in line.
  if (typeof w !== 'object' || w === null) return null;
  const t = w as Partial<Waiter>;
  if (!(Number(t.pid) > 0 && Number(t.arrived) > 0)) return null;
  const kind = typeof t.e2e === 'boolean' && Number(t.e2eRuns) > 0 ? { e2e: t.e2e, e2eRuns: Number(t.e2eRuns) } : {};
  return { pid: Number(t.pid), arrived: Number(t.arrived), ...kind };
}

/** Whether waiter a arrived before b; the pid breaks a tie. */
export const before = (a: Waiter, b: Waiter) => a.arrived < b.arrived || (a.arrived === b.arrived && a.pid < b.pid);

/**
 * Of the waiters that arrived before `me`, how many go first (`ahead`) and
 * how many it goes ahead of (`passing`). A run with end-to-end files, or of
 * unknown kind, passes nobody. A run of unit files only passes an earlier
 * run with end-to-end files that the end-to-end limit holds now, judged
 * from the runs in progress rather than from that run's last check: such a
 * run cannot start before one of them ends, whatever else holds it. It
 * does not pass a unit run, a run of unknown kind, or a run with end-to-end
 * files that the limit lets go, which waits on the machine alone (or not
 * at all), so a stream of unit runs never starves it.
 */
export function queue(me: Waiter, all: readonly Waiter[], inProgress: readonly { e2e?: boolean }[]): { ahead: number; passing: number } {
  const earlier = all.filter((w) => w.pid !== me.pid && before(w, me));
  if (me.e2e !== false) return { ahead: earlier.length, passing: 0 };
  const inE2e = inProgress.filter((x) => x.e2e !== false).length;
  const passing = earlier.filter((w) => w.e2e === true && w.e2eRuns !== undefined && inE2e >= w.e2eRuns).length;
  return { ahead: earlier.length - passing, passing };
}

/**
 * The runs waiting to be admitted: ticket files whose lock is held. A
 * ticket whose lock is free is a dead waiter's: it is skipped, and passed
 * to `free` (an admission check removes it).
 */
export function waitersIn(dir: string, held: (file: string) => boolean, free?: (file: string) => void): Waiter[] {
  const out: Waiter[] = [];
  for (const name of list(dir)) {
    if (!TICKET.test(name)) continue;
    const file = join(dir, name);
    if (!held(file)) {
      free?.(file);
      continue;
    }
    // A locked ticket without a pid and an arrival is no place in line: never let it hold anyone.
    const w = parseTicket(read(file) ?? '');
    if (w) out.push(w);
  }
  return out;
}

/** A run in progress, as its lock file says. pid and started are 0 when unknown: an older runner's slot. */
export interface RunLock {
  pid: number;
  started: number;
  /** Whether it runs end-to-end files; unknown counts as yes. */
  e2e: boolean;
  /** What its lock file says it adds, as test/admission.ts reads it; absent when unknown. */
  footprint?: unknown;
}

/**
 * The runs in progress: run files whose lock is held. A run file whose lock
 * is free belongs to a run that is gone: it is passed to `free`. A held
 * slot lock counts as an older runner's run with end-to-end files, unless
 * the pid written in it is one of the runs read, which holds the older
 * runners' slots so they wait for it.
 */
export function runsIn(dir: string, held: (file: string) => boolean, free?: (file: string) => void): RunLock[] {
  const out: RunLock[] = [];
  const names = list(dir);
  for (const name of names) {
    if (!RUN.test(name)) continue;
    const file = join(dir, name);
    if (!held(file)) {
      free?.(file);
      continue;
    }
    let r: { pid?: unknown; started?: unknown; footprint?: unknown; e2e?: unknown } = {};
    try {
      const v: unknown = JSON.parse(read(file) ?? '');
      // A held run file that says nothing usable is still a run: of unknown start, with end-to-end files.
      if (typeof v === 'object' && v !== null) r = v as typeof r;
    } catch {
      r = {};
    }
    out.push({ pid: Number(r.pid) || 0, started: Number(r.started) || 0, e2e: r.e2e !== false, ...(r.footprint === undefined ? {} : { footprint: r.footprint }) });
  }
  const ours = new Set(out.map((r) => r.pid).filter((p) => p > 0));
  for (const name of names) {
    if (!SLOT.test(name)) continue;
    const file = join(dir, name);
    if (!held(file)) continue;
    if (!ours.has(Number((read(file) ?? '').trim()) || 0)) out.push({ pid: 0, started: 0, e2e: true });
  }
  return out;
}

function list(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function read(file: string): string | null {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** A run's place in the test queue: how many runs still waiting arrived before it, and when it arrived (ms since the epoch). */
export interface QueuePlace {
  ahead: number;
  arrived: number;
}

/**
 * The place in the test queue of a run under this process, or null when
 * none of its processes holds a ticket's lock (or /proc/locks cannot be read):
 * the runs ahead of it as the runner's own queue() counts them, from the
 * same waiters and runs in progress, seen held in /proc/locks.
 */
export function queuePlace(t: ProcTable, pid: number, locks?: string): QueuePlace | null {
  let holders: ((file: string) => number[]) | null | undefined;
  const tree = treeOf(t, pid);
  for (const p of tree) {
    const ticket = (cmdline(t, p) ?? []).find((a) => TICKET.test(basename(a)) && a.startsWith('/'));
    if (!ticket) continue;
    // The process's view of the filesystem; a fake /proc may have none, and then the paths are this machine's.
    const root = existsSync(join(t.procDir, String(p), 'root')) ? join(t.procDir, String(p), 'root') : '/';
    // Who holds what, read once for the whole tree, and never by taking a lock (see the top of this file).
    if (holders === undefined) holders = procLocks(locks);
    if (!holders) return null;
    // A ticket is this command's place in line only while a process of its tree holds its lock: a command that names a
    // leftover ticket, or another run's (tail -f on it), waits for no test run.
    if (!holders(join(root, ticket)).some((h) => tree.includes(h))) continue;
    // Gone (admitted) since the tree was read: not waiting.
    const me = parseTicket(read(join(root, ticket)) ?? '');
    if (!me) continue;
    const held = (file: string) => holders!(file).length > 0;
    const dir = join(root, dirname(ticket));
    const { ahead } = queue(me, waitersIn(dir, held), runsIn(dir, held));
    return { ahead, arrived: me.arrived };
  }
  return null;
}
