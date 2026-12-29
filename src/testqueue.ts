// The test runner's queue (test/admission.ts), as Callboard reads it to say
// that a session waits for a test run rather than being stuck.
//
// A run waiting to start holds a ticket, callboard-test-wait-<pid>.ticket in
// its lock directory ($XDG_RUNTIME_DIR, or the temp directory), with its
// pid and arrival time in JSON (and, from a runner that reads the order,
// what callboard tests shows of it: see parseTicket). The ticket is locked by a flock(1) process
// the runner starts, `flock -n -E 75 <ticket> -c 'echo held; exec cat'`,
// which lives in the runner's process tree for as long as the run waits:
// its arguments name the ticket. The runner removes the ticket once the run
// is admitted. Runs that arrived earlier, or were moved to the head of the
// queue (callboard tests first, below), and still wait go first, except
// that a run with no end-to-end files passes a run that the end-to-end limit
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
// registration fail, unless the runner waits a moment for it, as this
// runner does. So queuePlace, which the watcher runs for every waiting
// session, reads /proc/locks, which lists the files whose flock is held
// and takes no lock (heldInProcLocks). callboard tests, which a session in
// a lane runs too (where /proc/locks hides the locks of processes outside
// its pid namespace), tries them, under the admission lock when it can
// get it (see below).
//
// A session in a lane runs in a pid namespace and a /tmp of its own, so the
// ticket's path is the lane's: the queue is read through the flock
// process's /proc/<pid>/root.
import { spawnSync } from './spawn.ts';
import { closeSync, existsSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { availableParallelism, homedir, loadavg, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { type DB, homeId } from './db.ts';
import { nowMs } from './clock.ts';
import { all } from './store.ts';
import { taskName } from './core/names.ts';
import {
  DEFAULT_E2E_RUNS, FIRST_FILE, ORDER_FORMAT, type FirstRequest, type Placed, type RunSession, type Took, arrivedBefore, credits, inOrder, live, older,
  parseRequest, placeOf, requestsFor, spanText, taskKey, usualTook, waitForNew,
} from './core/testqueue.ts';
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
 * the lock for a moment when it is free, so whoever takes that lock
 * meanwhile must wait for it, not try once (`flock -n`), as the runner does
 * (BRIEFLY in test/admission.ts). The runner uses it, mostly under its
 * admission lock, and so do tests.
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
    return [...(holders.get(lockKey(st.dev, st.ino)) ?? [])];
  };
}

/**
 * How /proc/locks names a file: <major>:<minor>:<inode>, the device's
 * numbers in hex (two digits at least), from stat's device and inode.
 */
export function lockKey(dev: bigint, ino: bigint): string {
  // Linux's dev_t, as glibc's major() and minor() read it: the major in bits 8–19
  // and 44–63, the minor in bits 0–7 and 20–43. The kernel's majors have 12 bits
  // and its minors 20.
  const major = ((dev >> 8n) & 0xfffn) | ((dev >> 32n) & 0xfffff000n);
  const minor = (dev & 0xffn) | ((dev >> 12n) & 0xffffff00n);
  const hex = (n: bigint) => n.toString(16).padStart(2, '0');
  return `${hex(major)}:${hex(minor)}:${ino}`;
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
  /** ORDER_FORMAT when its runner reads requests to move a run first; absent on an older runner's ticket. */
  format?: number;
  /** The directory it tests, a real path; absent on an older runner's ticket. */
  cwd?: string;
  /** The Callboard session it was started from; absent when started by hand, or on an older runner's ticket. */
  session?: RunSession;
}

/**
 * A ticket's waiter; null when it names no pid and arrival, which is no
 * place in line. A ticket of a runner that reads the order also carries
 * ORDER_FORMAT, the directory it tests, the session it was started from,
 * its commit, cost, and how many files it names (for callboard tests).
 */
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
  // What the order reads, from a runner that reads it: an older runner's waiter is never moved.
  const session = sessionOf(t.session);
  const order = Number(t.format) >= ORDER_FORMAT ? { format: Number(t.format), ...(typeof t.cwd === 'string' && t.cwd ? { cwd: t.cwd } : {}), ...(session ? { session } : {}) } : {};
  return { pid: Number(t.pid), arrived: Number(t.arrived), ...kind, ...order };
}

/** Whether waiter a arrived before b; the pid breaks a tie. */
export const before = (a: Waiter, b: Waiter) => arrivedBefore(a, b);

/**
 * Of the waiters that go before `me` (arrived earlier, or were moved to the
 * head of the queue by `requests`), how many go first (`ahead`) and how
 * many it goes ahead of (`passing`): placeOf in src/core/testqueue.ts,
 * judged from the runs in progress rather than from another run's last
 * check. The runner, callboard tests, and queuePlace all count it so.
 */
export function queue(me: Waiter, all: readonly Waiter[], inProgress: readonly { e2e?: boolean }[], requests: readonly FirstRequest[] = [], now = 0): { ahead: number; passing: number } {
  return placeOf(me, all, inProgress.filter((x) => x.e2e !== false).length, requests, now);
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

/**
 * The requests to move a run first (callboard tests first) in force, from
 * their files: one for a run that no longer waits (no held ticket among
 * `waiting`'s pids), or for a task's next run that no run took in time, is
 * left out and passed to `free` (an admission check removes it). A file
 * that is not a request is left alone. Whether a run waits is judged from
 * its held ticket, never from its pid, which a reader in another pid
 * namespace cannot see.
 */
export function requestsIn(dir: string, waiting: ReadonlySet<number>, now: number, free?: (file: string) => void): FirstRequest[] {
  const out: FirstRequest[] = [];
  for (const name of list(dir)) {
    const m = FIRST_FILE.exec(name);
    if (!m) continue;
    const r = parseRequest(m[1]!, read(join(dir, name)) ?? '');
    if (!r) continue;
    if ((r.pid !== undefined && !waiting.has(r.pid)) || !live(r, now)) {
      free?.(join(dir, name));
      continue;
    }
    out.push(r);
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
 * same waiters, runs in progress, and requests to move a run first, the
 * locks seen held in /proc/locks.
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
    const ws = waitersIn(dir, held);
    const now = nowMs();
    const { ahead } = queue(me, ws, runsIn(dir, held), requestsIn(dir, new Set([...ws.map((w) => w.pid), me.pid]), now), now);
    return { ahead, arrived: me.arrived };
  }
  return null;
}

// ---------------------------------------------------------------- callboard tests
//
// callboard tests: the test queue behind `npm test` (test/admission.ts), as
// the runs announce themselves under $XDG_RUNTIME_DIR: each run in progress
// (callboard-test-run-<pid>.lock), each waiting run in the order it will be
// admitted (callboard-test-wait-<pid>.ticket, with why it waits in
// callboard-test-wait-<pid>.why), and each quick check, which runs outside
// the queue (callboard-test-quick-<pid>.lock, with how many files it runs at
// once in callboard-test-quick-<pid>.why while its CPU gate holds files
// back). A run in progress and a quick check name the test files they are
// running now in callboard-test-<run|quick>-<pid>.files. A run maps to the task of
// the Callboard session it was started from, which its ticket records, else
// to the task that owns the worktree it tests. Reading changes nothing, and
// opens every file read-only: a sandboxed session may read the queue's
// directory but not write it.
//
// A run is alive while its file's flock is held, as admission judges it,
// never by its pid: a session in a sandbox of its own pid namespace cannot
// see the runner's pid, but it can test the lock. The locks are tested under
// the admission lock (callboard-test-admit.lock), which a run holds while it
// registers a ticket or a run lock, so a test never meets a file between
// its making and its locking. With the admission lock busy, or not there
// yet, the locks are tested all the same: only a run registering at that
// moment can be missed. Only without flock does the pid stand in.
//
// callboard tests first moves a waiting run, or a task's next run, to the
// head of the queue by writing a request the waiters read
// (src/core/testqueue.ts). It reads the queue and writes the request under
// the admission lock, so no admission check runs between the two.

/**
 * Where the runs announce themselves: the runner's lock directory. A test's
 * Callboard home reads its own (CALLBOARD_TEST_QUEUE, which setup in
 * test/helpers.ts sets), never the developer's queue.
 */
export function queueDir(): string {
  return process.env['CALLBOARD_TEST_QUEUE'] || process.env['XDG_RUNTIME_DIR'] || tmpdir();
}

// ---------------------------------------------------------------- locks

/**
 * Runs fn holding the admission lock, waiting up to `waitS` seconds for it;
 * null when flock is missing, the lock stayed busy, or (unless `create`)
 * no runner has made its file yet. The file is opened read-only, which
 * flock needs no more than, so a reader whose view of the directory is
 * read-only still takes it; only a writer (`create`) makes a missing one.
 * flock(1) locks the file through a descriptor this process opened and
 * lends it, so the lock stays with the descriptor until it is closed here.
 */
function withAdmissionLock<T>(dir: string, waitS: number, fn: () => T, create = false): T | null {
  const file = join(dir, 'callboard-test-admit.lock');
  let fd: number;
  try {
    fd = openSync(file, 'r');
  } catch (e) {
    if (!create || (e as NodeJS.ErrnoException).code !== 'ENOENT') return null;
    try {
      fd = openSync(file, 'a');
    } catch {
      return null;
    }
  }
  try {
    const r = spawnSync('flock', ['-w', String(waitS), '3'], { stdio: ['ignore', 'ignore', 'ignore', fd] });
    if (r.error || r.status !== 0) return null;
    return fn();
  } finally {
    closeSync(fd);
  }
}

/** Whether someone holds the flock on a file: true or false, or null when flock is missing. Never makes the file. */
function lockHeld(file: string): boolean | null {
  let fd: number;
  try {
    fd = openSync(file, 'r');
  } catch {
    return false;
  }
  try {
    const r = spawnSync('flock', ['-n', '-E', '75', '3'], { stdio: ['ignore', 'ignore', 'ignore', fd] });
    return r.error ? null : r.status === 75;
  } finally {
    closeSync(fd);
  }
}

/** Whether no process has this pid: only ESRCH says so (see gone in test/admission.ts). */
function processGone(pid: number): boolean {
  if (!(pid > 0)) return true;
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

// ---------------------------------------------------------------- the files

/** Who moved a run first, and when (ms since the epoch); the task when it was a task's next run. */
export interface Moved {
  by: string;
  at: number;
  task?: string;
}

/** A test file a run is running: how long it has run, less the time the CPU gate held it, and how long it may (test/file-budget.ts). */
export interface OpenFile {
  file: string;
  ms: number;
  budgetMs: number;
}

/** A run as its files say. */
export interface QueueRun {
  pid: number;
  state: 'running' | 'waiting' | 'quick';
  /** ms since the epoch: when it asked to start (not known for a quick check or an older runner's run). */
  arrived: number | null;
  /** ms since the epoch: when it started running; null while it waits. */
  started: number | null;
  /** The directory it tests, a real path; null for an older runner's. */
  cwd: string | null;
  /** The Callboard session it was started from; null when started by hand, or by an older runner. */
  session: RunSession | null;
  commit: string | null;
  cost: number | null;
  /** How many files it names: 0 for the whole suite. */
  named: number;
  e2e: boolean | null;
  e2eRuns: number | null;
  /** ORDER_FORMAT when its runner reads requests to move a run first. */
  format: number;
  /** Why it waits, as it said at its last check, and when; a quick check's, how many files it runs at once while its CPU gate holds files back. */
  why: string | null;
  whyAt: number | null;
  /** The test files it is running now, as it said within the last seconds: none before its files start, or from an older runner. */
  files: OpenFile[];
  first: Moved | null;
  /**
   * A run of an older runner, which knows only slots, holding
   * callboard-test-slot-<n>.lock: n. It has end-to-end files, as admission
   * counts it, and no pid, start, or directory recorded. Null for the rest.
   */
  slot: number | null;
}

export interface QueueFiles {
  runs: QueueRun[];
  requests: FirstRequest[];
  history: Took[];
}

function readJson(file: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const numOr = (v: unknown, d: number | null): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const strOr = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const sessionOf = (v: unknown): RunSession | null => {
  if (!v || typeof v !== 'object') return null;
  const x = v as Record<string, unknown>;
  const task = strOr(x['task']);
  return task ? { task, home: strOr(x['home']), participant: strOr(x['participant']) } : null;
};
const movedOf = (v: unknown): Moved | null => {
  if (!v || typeof v !== 'object') return null;
  const m = v as Record<string, unknown>;
  return typeof m['by'] === 'string' && typeof m['at'] === 'number' ? { by: m['by'], at: m['at'], ...(typeof m['task'] === 'string' ? { task: m['task'] } : {}) } : null;
};

/** A run's open test files, from its .files file: none when it has none. */
function openIn(file: string): OpenFile[] {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    return (Array.isArray(v) ? (v as (Partial<OpenFile> | null)[]) : [])
      .filter((x): x is OpenFile => typeof x?.file === 'string' && typeof x.ms === 'number' && typeof x.budgetMs === 'number');
  } catch {
    return [];
  }
}

/** What the order reads of a waiting run. */
export function placed(r: QueueRun): Placed {
  return {
    pid: r.pid, arrived: r.arrived ?? 0, format: r.format, cwd: r.cwd, session: r.session,
    ...(r.e2e !== null ? { e2e: r.e2e } : {}), ...(r.e2e !== null && r.e2eRuns !== null ? { e2eRuns: r.e2eRuns } : {}),
  };
}

/** The finished runs the log records, oldest first: how long each took, and its cost. */
export function tookHistory(dir: string): Took[] {
  let text = '';
  try {
    text = readFileSync(join(dir, 'callboard-test-runs.log'), 'utf8').slice(-256 * 1024);
  } catch {
    return [];
  }
  const out: Took[] = [];
  for (const line of text.split('\n')) {
    const m = /^\S+ finished .* took=(\d+)s cost=([\d.]+)/.exec(line);
    if (m) out.push({ took: Number(m[1]) * 1000, cost: Number(m[2]) });
  }
  return out;
}

/** The queue's files, with `alive` judging each run's file. A pid request counts only while its run waits. */
function scan(dir: string, now: number, alive: (file: string, pid: number) => boolean): QueueFiles {
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return { runs: [], requests: [], history: [] };
  }
  const runs: QueueRun[] = [];
  const base = (pid: number, state: QueueRun['state'], f: Record<string, unknown>): QueueRun => ({
    pid, state, arrived: numOr(f['arrived'], null), started: null, cwd: strOr(f['cwd']), session: sessionOf(f['session']), commit: strOr(f['commit']), cost: numOr(f['cost'], null),
    named: numOr(f['named'], 0) ?? 0, e2e: typeof f['e2e'] === 'boolean' ? f['e2e'] : null, e2eRuns: numOr(f['e2eRuns'], null),
    format: numOr(f['format'], 0) ?? 0, why: null, whyAt: null, files: [], first: movedOf(f['first']), slot: null,
  });
  for (const name of names) {
    const m = /^callboard-test-(run|wait|quick)-(\d+)\.(lock|ticket)$/.exec(name);
    if (!m) continue;
    const kind = m[1]!;
    if ((kind === 'wait') !== (m[3] === 'ticket')) continue;
    const pid = Number(m[2]);
    const f = readJson(join(dir, name));
    if (!f || !alive(join(dir, name), pid)) continue; // being written, not one of ours, or its run is gone
    const files = kind === 'wait' ? [] : openIn(join(dir, `callboard-test-${kind}-${pid}.files`));
    if (kind === 'run') runs.push({ ...base(pid, 'running', f), started: numOr(f['started'], null), files });
    else {
      // A waiter says why it waits; a quick check, while its CPU gate holds files back, how many it runs at once.
      const why = readJson(join(dir, `callboard-test-${kind}-${pid}.why`));
      const said = { why: strOr(why?.['why']), whyAt: numOr(why?.['at'], null) };
      if (kind === 'quick') runs.push({ ...base(pid, 'quick', f), started: numOr(f['started'], null), ...said, files });
      else runs.push({ ...base(pid, 'waiting', f), ...said });
    }
  }
  // An admitted run holds its run lock before it gives up its ticket.
  const running = new Set(runs.filter((x) => x.state === 'running').map((x) => x.pid));
  // A held slot lock is an older runner's run with end-to-end files, unless it names a run of this runner, which holds
  // the older runners' slots so they wait for it: counted as admission counts it (runsIn).
  for (const name of names) {
    const m = /^callboard-test-slot-(\d+)\.lock$/.exec(name);
    if (!m) continue;
    const file = join(dir, name);
    if (running.has(Number((read(file) ?? '').trim()) || 0) || !alive(file, 0)) continue;
    runs.push({
      pid: 0, state: 'running', arrived: null, started: null, cwd: null, session: null, commit: null, cost: null, named: 0, e2e: true, e2eRuns: null,
      format: 0, why: null, whyAt: null, files: [], first: null, slot: Number(m[1]),
    });
  }
  const kept = runs.filter((x) => x.state !== 'waiting' || !running.has(x.pid));
  const waiting = new Set(kept.filter((x) => x.state === 'waiting').map((x) => x.pid));
  return { runs: kept, requests: requestsIn(dir, waiting, now), history: tookHistory(dir) };
}

const lockAlive = (file: string, pid: number) => lockHeld(file) ?? !processGone(pid);

/** Every live run, every request in force, and the log's finished runs. */
export function readQueueFiles(dir = queueDir(), now = nowMs()): QueueFiles {
  return withAdmissionLock(dir, 2, () => scan(dir, now, lockAlive)) ?? scan(dir, now, lockAlive);
}

// ---------------------------------------------------------------- tasks

/** The task a run's directory is a worktree of. */
export interface RunTask {
  task: string;
  name: string;
  role: string;
  client: string;
  closed: boolean;
}

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

/**
 * Each participant's worktree, as a real path, to the task that owns it:
 * of the tasks that used one directory (a worktree reused on another
 * branch), an open one, then the latest.
 */
export function worktreeTasks(db: DB): Map<string, RunTask> {
  const rows = all<{ worktree: string; role: string; task: string; name: string | null; title: string; branch: string; client: string; closed_at: string | null }>(db,
    `SELECT p.worktree, p.role, t.id AS task, t.name, t.title, t.branch, i.client, t.closed_at
       FROM participants p JOIN tasks t ON t.id = p.task_id JOIN initiatives i ON i.id = t.initiative_id
      ORDER BY (t.closed_at IS NULL) DESC, t.created_at DESC, t.rowid DESC, p.id`);
  const out = new Map<string, RunTask>();
  for (const r of rows) {
    if (!r.worktree) continue;
    const key = real(r.worktree);
    if (!out.has(key)) out.set(key, { task: r.task, name: taskName({ name: r.name ?? '', title: r.title, branch: r.branch }), role: r.role, client: r.client, closed: r.closed_at !== null });
  }
  return out;
}

/**
 * The task a run belongs to. A run started from a Callboard session
 * belongs to that session's task when the session is of this home (`home`,
 * homeId in src/db.ts) and the task is known here, and to no task of this
 * home otherwise, nor when its session's home is unknown (one launched
 * before homes had an identity, until it is relaunched): a session of another home sharing a worktree with
 * one of this home's tasks is not that task's, to show or to move. A run
 * started by hand belongs to the task that owns the worktree it tests
 * (`owners`, from worktreeTasks). So a worktree another task took over
 * gives that task only the runs its own sessions start, and the runs
 * started there by hand.
 */
export function runTask(db: DB, r: Pick<QueueRun, 'cwd' | 'session'>, owners: ReadonlyMap<string, RunTask>, home: string | null): RunTask | null {
  const s = r.session;
  if (s) {
    if (!s.home || s.home !== home) return null;
    const t = all<{ id: string; name: string | null; title: string; branch: string; client: string; closed_at: string | null }>(db,
      'SELECT t.id, t.name, t.title, t.branch, i.client, t.closed_at FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.id = ?', s.task)[0];
    if (t) {
      const role = (s.participant ? all<{ role: string }>(db, 'SELECT role FROM participants WHERE id = ? AND task_id = ?', s.participant, t.id)[0]?.role : undefined)
        ?? (s.participant?.startsWith(`${t.id}.`) ? s.participant.slice(t.id.length + 1) : 'session');
      return { task: t.id, name: taskName({ name: t.name ?? '', title: t.title, branch: t.branch }), role, client: t.client, closed: t.closed_at !== null };
    }
    return null;
  }
  return r.cwd ? owners.get(r.cwd) ?? null : null;
}

// ---------------------------------------------------------------- the view

export interface TestRunView {
  /** 0 for an older runner's run that holds a slot (`slot`), whose pid is not recorded. */
  pid: number;
  /** The slot an older runner's run holds; null for the rest. */
  slot: number | null;
  state: QueueRun['state'];
  /** The workspace of the task it maps to (the client column of its initiative). */
  workspace: string | null;
  /** Its place among the waiting runs, from 1; null for the others. */
  position: number | null;
  /** A waiting run: how many runs go before it, and how many earlier runs it goes ahead of (a unit-only run passing runs the end-to-end limit holds), as admission counts them. */
  ahead: number | null;
  passing: number;
  /** A waiting run with end-to-end files that the end-to-end limit holds now. */
  held: boolean;
  /** Whether tests first can move it: a waiting run of a runner that reads the order, with a run before it. */
  movable: boolean;
  /** Where a waiting run stands (placeText); '' for the others. */
  place: string;
  task: string | null;
  taskName: string | null;
  role: string | null;
  /** The directory, with ~ for the home directory. */
  dir: string | null;
  commit: string | null;
  /** "full suite", "3 files named", "quick check"; with ", no end-to-end files" when it has none (unit and CLI files only). */
  kind: string;
  /** How long it has waited (waiting) or run (running, quick). */
  forMs: number | null;
  /** A run in progress: how long it waited first. */
  waitedMs: number | null;
  why: string | null;
  /** The test files a run in progress or a quick check is running now, the longest running first; none in the console's board. */
  files: OpenFile[];
  /** A run in progress: about how long it has left, from the usual time of recent runs of its size; negative past it. */
  leftMs: number | null;
  usualMs: number | null;
  first: Moved | null;
}

export interface TestQueueView {
  /** Running, then waiting in the order they go, then quick checks. */
  runs: TestRunView[];
  /** For a workspace's view: the runs of other workspaces' tasks, or of no task, as counts. */
  others: { running: number; waiting: number; quick: number } | null;
  /** "load 12.3 on 16 cores", from /proc/loadavg (the last minute); '' in the console's board, whose status bar shows the machine. */
  load: string;
  /** About how long a new full run would wait, from the end-to-end limit and recent runs; null when not known. */
  newWaitMs: number | null;
  /** Why newWaitMs is not known: an older runner's run, whose start is not recorded, is in progress; or no finished run of a size in the log. */
  newWaitUnknown: 'older-runner' | 'history' | null;
  /** Tasks whose next run goes first, with no run of theirs waiting yet. */
  pending: { task: string; taskName: string; by: string; at: number }[];
}

const tilde = (p: string) => {
  const h = homedir();
  return p === h || p.startsWith(`${h}/`) ? `~${p.slice(h.length)}` : p;
};

function kindText(r: QueueRun): string {
  if (r.slot !== null) return `end-to-end files, by an older test runner holding slot ${r.slot}`;
  const what = r.state === 'quick' ? 'quick check' : r.named ? `${r.named} file${r.named === 1 ? '' : 's'} named` : 'full suite';
  return r.e2e === false ? `${what}, no end-to-end files` : r.state === 'quick' && r.e2e ? `${what}, with end-to-end files` : what;
}

/**
 * The end-to-end limit a new run would wait under: CALLBOARD_TEST_E2E_RUNS
 * as the caller set it, else the one the latest run recorded, else the
 * default.
 */
function e2eLimitFor(runs: readonly QueueRun[]): number {
  const set = Number(process.env['CALLBOARD_TEST_E2E_RUNS']);
  if (Number.isInteger(set) && set >= 1) return set;
  const latest = runs.filter((r) => r.state !== 'quick' && r.e2eRuns !== null).sort((a, b) => (b.arrived ?? b.started ?? 0) - (a.arrived ?? a.started ?? 0))[0];
  return latest?.e2eRuns ?? DEFAULT_E2E_RUNS;
}

/** The waiting runs in the order they go, each with its place as admission counts it. */
function waitingInOrder(files: QueueFiles, now: number): { run: QueueRun; ahead: number; passing: number }[] {
  const waiting = files.runs.filter((r) => r.state === 'waiting');
  const inE2e = files.runs.filter((r) => r.state === 'running' && r.e2e !== false).length;
  const ps = waiting.map(placed);
  const byPid = new Map(waiting.map((r) => [r.pid, r]));
  return inOrder(ps, files.requests, now).map((p) => ({ run: byPid.get(p.pid)!, ...placeOf(p, ps, inE2e, files.requests, now) }));
}

/**
 * The queue as `callboard tests` and the console show it. With a workspace,
 * only runs of that workspace's tasks are listed; the rest are counted.
 * `coarse` rounds the times to the minute and leaves out the load and the open test files, for the
 * console's board, which is pushed only when it changes.
 */
export function testQueueView(db: DB, o: { client?: string | null; dir?: string; coarse?: boolean } = {}): TestQueueView {
  const now = nowMs();
  const home = homeId(db);
  const files = readQueueFiles(o.dir ?? queueDir(), now);
  const owners = worktreeTasks(db);
  const taskOf = (r: QueueRun) => runTask(db, r, owners, home);
  const fullCost = files.history.filter((h) => h.cost >= 8).at(-1)?.cost ?? 8;
  const usual = (r: QueueRun) => usualTook(files.history, r.cost ?? fullCost);
  const inE2e = files.runs.filter((r) => r.state === 'running' && r.e2e !== false).length;
  const limit = e2eLimitFor(files.runs);

  const running = files.runs.filter((r) => r.state === 'running').sort((a, b) => (a.started ?? 0) - (b.started ?? 0));
  const waiting = waitingInOrder(files, now);
  const moves = credits(waiting.map((w) => placed(w.run)), files.requests, now);
  const quick = files.runs.filter((r) => r.state === 'quick').sort((a, b) => (a.started ?? 0) - (b.started ?? 0));

  const view = (r: QueueRun, place: { position: number; ahead: number; passing: number } | null): TestRunView => {
    const v = draft(r, place);
    return { ...v, place: placeText(v) };
  };
  const draft = (r: QueueRun, place: { position: number; ahead: number; passing: number } | null): TestRunView => {
    const t = taskOf(r);
    const u = r.state === 'running' ? usual(r) : null;
    const since = r.state === 'waiting' ? r.arrived : r.started;
    const moved = r.state === 'waiting' ? moves.get(r.pid)?.[0] ?? null : null;
    return {
      pid: r.pid, slot: r.slot, state: r.state, workspace: t?.client ?? null, position: place?.position ?? null, ahead: place?.ahead ?? null, passing: place?.passing ?? 0,
      held: !!place && r.e2e !== false && inE2e >= (r.e2eRuns ?? limit),
      movable: !!place && place.ahead > 0 && !older(placed(r)), place: '',
      task: t?.task ?? null, taskName: t?.name ?? null, role: t?.role ?? null, dir: r.cwd ? tilde(r.cwd) : null, commit: r.commit,
      kind: kindText(r), forMs: since ? now - since : null, waitedMs: r.state === 'running' && r.arrived && r.started ? r.started - r.arrived : null,
      why: r.why, files: r.files, leftMs: u !== null && r.started ? u - (now - r.started) : null, usualMs: u,
      first: moved ? { by: moved.by, at: moved.at, ...(moved.task ? { task: moved.task } : {}) } : r.first,
    };
  };
  const every = [
    ...running.map((r) => view(r, null)),
    ...waiting.map((w, i) => view(w.run, { position: i + 1, ahead: w.ahead, passing: w.passing })),
    ...quick.map((r) => view(r, null)),
  ];

  // A new full run waits on the end-to-end limit for the runs in progress with end-to-end files, and for each such waiter ahead of it.
  const left = running.filter((r) => r.e2e !== false).map((r) => {
    const u = usual(r);
    return u === null || !r.started ? null : Math.max(0, u - (now - r.started));
  });
  // A waiter of a size no finished run had yet counts as a full run.
  const ahead = waiting.filter((w) => w.run.e2e !== false).map((w) => usual(w.run) ?? usualTook(files.history, fullCost));
  const newWaitMs = waitForNew(left, ahead, limit);
  const newWaitUnknown = newWaitMs !== null ? null : running.some((r) => r.slot !== null) ? 'older-runner' : 'history';

  const inView = (v: TestRunView) => !o.client || v.workspace === o.client;
  const shown = every.filter(inView);
  const hidden = every.filter((v) => !inView(v));
  const taskRow = (id: string) => all<{ name: string | null; title: string; branch: string; client: string }>(db,
    'SELECT t.name, t.title, t.branch, i.client FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.id = ?', id)[0];
  const spent = new Set([...moves.values()].flat());
  const pending = files.requests
    .filter((r) => r.task && r.home === home && !spent.has(r))
    .map((r) => ({ r, t: taskRow(r.task!) }))
    .filter(({ t }) => !o.client || t?.client === o.client)
    .map(({ r, t }) => ({ task: r.task!, taskName: t ? taskName({ name: t.name ?? '', title: t.title, branch: t.branch }) : r.task!, by: r.by, at: r.at }));
  const [one] = loadavg();
  const min = (ms: number | null) => (ms === null || !o.coarse ? ms : Math.round(ms / 60_000) * 60_000);
  return {
    runs: o.coarse ? shown.map((v) => ({ ...v, files: [], forMs: min(v.forMs), waitedMs: min(v.waitedMs), leftMs: min(v.leftMs) })) : shown,
    others: o.client ? { running: hidden.filter((v) => v.state === 'running').length, waiting: hidden.filter((v) => v.state === 'waiting').length, quick: hidden.filter((v) => v.state === 'quick').length } : null,
    load: o.coarse ? '' : `load ${(one ?? 0).toFixed(1)} on ${availableParallelism()} cores`,
    newWaitMs: min(newWaitMs),
    newWaitUnknown,
    pending,
  };
}

// ---------------------------------------------------------------- text

const byText = (by: string) => (by === 'developer' ? 'the developer' : by);
const agoText = (at: number) => `${spanText(nowMs() - at)} ago`;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** "callboard.102 test-queue-view (author)", or the directory. */
export function runWho(v: TestRunView): string {
  return v.task ? `${v.task} ${v.taskName} (${v.role})` : v.dir ?? 'an older runner (directory not recorded)';
}

/** One run's "for how long" and estimate: "running 12m, about 8m left (usually 20m); waited 30m". */
export function runTime(v: TestRunView): string {
  if (v.state === 'waiting') return v.forMs === null ? 'waiting' : `waiting ${spanText(v.forMs)}`;
  const run = v.forMs === null ? 'running' : `running ${spanText(v.forMs)}`;
  const left = v.leftMs === null ? '' : v.leftMs >= 0 ? `, about ${spanText(v.leftMs)} left (usually ${spanText(v.usualMs!)})` : `, ${spanText(-v.leftMs)} past its usual ${spanText(v.usualMs!)}`;
  return `${run}${left}${v.waitedMs !== null && v.waitedMs >= 1000 ? `; waited ${spanText(v.waitedMs)}` : ''}`;
}

/**
 * Where a waiting run stands, as admission counts it: "next, once an
 * end-to-end place frees", "next, once the machine has room", or "after 2
 * runs"; and, for a run with no end-to-end files, the runs held by the
 * end-to-end limit it goes ahead of.
 */
export function placeText(v: TestRunView): string {
  if (v.ahead === null) return '';
  const when = v.ahead > 0 ? `after ${plural(v.ahead, 'run')}` : v.held ? 'next, once an end-to-end place frees' : 'next, once the machine has room';
  return v.passing ? `${when}; ahead of ${plural(v.passing, 'earlier run')} the end-to-end limit holds (no end-to-end files)` : when;
}

export function movedText(m: Moved): string {
  return `moved first by ${byText(m.by)} ${agoText(m.at)}`;
}

/** The summary line: what runs, what waits, the load, and how long a new full run would wait. */
export function queueSummary(q: TestQueueView): string {
  const count = (s: TestRunView['state']) => q.runs.filter((r) => r.state === s).length;
  const others = q.others && q.others.running + q.others.waiting + q.others.quick
    ? `; other workspaces' runs or runs of no task: ${q.others.running} running, ${q.others.waiting} waiting${q.others.quick ? `, ${q.others.quick} quick` : ''}`
    : '';
  const wait = q.newWaitMs === null
    ? `a new full run's wait is not known ${q.newWaitUnknown === 'older-runner' ? '(an older test runner\'s run is in progress, and its start is not recorded)' : 'yet (no finished run of its size in the log)'}`
    : q.newWaitMs < 60_000 ? 'a new full run would start once the machine has room'
      : `a new full run would wait about ${spanText(q.newWaitMs)} for the end-to-end limit (CPU, disk, or memory can hold it longer)`;
  const load = q.load ? `${q.load[0]!.toUpperCase()}${q.load.slice(1)}; ` : '';
  return `${count('running')} running, ${count('waiting')} waiting, ${plural(count('quick'), 'quick check')} outside the queue${others}. ${load}${wait}.`;
}

/** How many open test files callboard tests names for each run; --json has them all. */
const OPEN_SHOWN = 4;

/** A run's line of the test files it is still running, those that have run longest: none when it has none open. */
function openText(v: TestRunView): string[] {
  if (!v.files.length) return [];
  const more = v.files.length - OPEN_SHOWN;
  const named = v.files.slice(0, OPEN_SHOWN).map((f) => `${f.file} (${spanText(f.ms)} of its ${spanText(f.budgetMs)} budget)`);
  return [`       test files still running: ${named.join(', ')}${more > 0 ? `, and ${more} more` : ''}`];
}

export function testsText(q: TestQueueView): string {
  const out = [`Test queue: ${queueSummary(q)}`];
  const at = (v: TestRunView) => (v.commit ? ` at ${v.commit.slice(0, 10)}` : '');
  const running = q.runs.filter((r) => r.state === 'running');
  const waiting = q.runs.filter((r) => r.state === 'waiting');
  const quick = q.runs.filter((r) => r.state === 'quick');
  if (running.length) {
    out.push('', 'Running:');
    for (const v of running) out.push(`  ${v.slot !== null ? `slot ${v.slot}` : `pid ${v.pid}`}  ${runWho(v)}: ${v.kind}${at(v)}, ${runTime(v)}${v.first ? `; ${movedText(v.first)}` : ''}`, ...openText(v));
  }
  if (waiting.length) {
    out.push('', 'Waiting, in queue order (each says when it can start):');
    for (const v of waiting) {
      out.push(`  ${v.position}. pid ${v.pid}  ${runWho(v)}: ${v.kind}${at(v)}, ${runTime(v)}; ${placeText(v)}${v.first ? `; ${movedText(v.first)}` : ''}`);
      out.push(`       ${v.why ? `why: ${v.why}` : 'why: not said yet (its first check comes within seconds)'}`);
    }
  }
  if (quick.length) {
    out.push('', 'Outside the queue (quick checks start at once):');
    for (const v of quick) out.push(`  pid ${v.pid}  ${runWho(v)}: ${v.kind}${at(v)}, ${runTime(v)}${v.why ? `; ${v.why}` : ''}`, ...openText(v));
  }
  if (q.pending.length) {
    out.push('', 'Next runs moved first (no run of theirs waits yet):');
    for (const p of q.pending) out.push(`  ${p.task} ${p.taskName}: by ${byText(p.by)} ${agoText(p.at)}`);
  }
  if (!q.runs.length) out.push('', 'No test run is in progress or waiting.');
  out.push('', 'To move a waiting run, or a task\'s next run, to the head of the queue: callboard tests first <task>|<pid>. It still waits for room on the machine.');
  return out.join('\n');
}

// ---------------------------------------------------------------- moving a run first

const requestFile = (dir: string, key: string) => join(dir, `callboard-test-first-${key}.json`);

function writeRequest(dir: string, key: string, body: Record<string, unknown>): void {
  const file = requestFile(dir, key);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(body));
  renameSync(tmp, file);
}

/** The task a pid's waiting run belongs to (runTask), for the delegation check; null when it maps to none. */
export function waitingRunTask(db: DB, pid: number, dir = queueDir()): { found: boolean; task: string | null } {
  const r = readQueueFiles(dir).runs.find((x) => x.pid === pid && x.state === 'waiting');
  if (!r) return { found: false, task: null };
  return { found: true, task: runTask(db, r, worktreeTasks(db), homeId(db))?.task ?? null };
}

/**
 * Moves a waiting run (by pid), or a task's next run, to the head of the
 * queue, as `by` asked; with undo, takes back what moved it. A task with a
 * run waiting (runTask) moves that run, its first in the queue's order; a
 * task with none moves the next run one of its sessions starts. It reads
 * the queue and writes under the admission lock, so no run is admitted in
 * between. Returns what it did; throws when there is nothing it can do.
 */
export function moveFirst(db: DB, ref: string, by: string, o: { undo?: boolean; dir?: string; waitS?: number } = {}): string {
  const dir = o.dir ?? queueDir();
  const waitS = o.waitS ?? 30;
  const done = withAdmissionLock(dir, waitS, () => move(db, dir, homeId(db), ref, by, o.undo === true), true);
  if (done === null) throw new Error(`the test queue is busy, or flock is missing: no admission check let go of it for ${waitS} s; nothing changed; try again`);
  return done;
}

function move(db: DB, dir: string, home: string | null, ref: string, by: string, undo: boolean): string {
  const now = nowMs();
  const files = scan(dir, now, lockAlive);
  const waiting = waitingInOrder(files, now).map((w) => w.run);
  const ps = waiting.map(placed);
  const oldRunner = (r: QueueRun) => `pid ${r.pid} was started by an older test runner, which does not read the order; it waits in arrival order`;
  const drop = (qs: FirstRequest[]) => {
    for (const x of qs) rmSync(requestFile(dir, x.key), { force: true });
  };
  /** Writes a request for a waiting run, and says where it now stands: an older runner's waiter that arrived before it keeps its place. */
  const moveRun = (r: QueueRun, what: string) => {
    const req: FirstRequest = { key: `pid-${r.pid}`, at: now, by, pid: r.pid };
    writeRequest(dir, req.key, { at: now, by });
    const order = waitingInOrder({ ...files, requests: [...files.requests.filter((x) => x.key !== req.key), req] }, now).map((w) => w.run);
    const at = order.indexOf(r);
    if (at === 0) return `${what} moved to the head of the test queue; it starts once the machine has room`;
    const blocker = order.slice(0, at).reverse().find((x) => x.format < ORDER_FORMAT);
    return `${what} moved up to place ${at + 1} of the test queue: ${blocker ? `pid ${blocker.pid}, an older test runner's run that arrived before it, keeps its place ahead of it` : 'runs moved first later go ahead of it'}`;
  };
  if (/^\d+$/.test(ref)) {
    const pid = Number(ref);
    const r = waiting.find((x) => x.pid === pid);
    if (undo) {
      // Whatever moved it: a request for it, or its task's request for the task's next run; never another home's task's.
      const mine = r ? requestsFor(placed(r), ps, files.requests, now).filter((q) => q.pid !== undefined || q.home === home) : [];
      drop(mine);
      if (!mine.length) return `pid ${pid} was not moved first; nothing to undo`;
      const tasks = mine.filter((q) => q.task).map((q) => q.task!);
      return `pid ${pid} goes back to its place by arrival${tasks.length ? `; ${tasks.join(', ')}'s request for its next run is taken back with it` : ''}`;
    }
    if (!r) {
      const run = files.runs.find((x) => x.pid === pid);
      throw new Error(run ? `pid ${pid} is ${run.state === 'quick' ? 'a quick check, which never waits in the queue' : 'already running'}` : `no test run with pid ${pid} is waiting; callboard tests lists those that are`);
    }
    if (r.format < ORDER_FORMAT) throw new Error(oldRunner(r));
    return moveRun(r, `pid ${pid}`);
  }
  const task = one(db, ref);
  const owners = worktreeTasks(db);
  const ofTask = waiting.filter((x) => runTask(db, x, owners, home)?.task === task);
  if (undo) {
    const mine = files.requests.filter((q) => (q.task === task && q.home === home) || (q.pid !== undefined && ofTask.some((w) => w.pid === q.pid)));
    drop(mine);
    return mine.length ? `${task}'s runs go back to their places by arrival` : `${task} has no run moved first; nothing to undo`;
  }
  const w = ofTask.find((x) => x.format >= ORDER_FORMAT);
  if (w) return moveRun(w, `${task}'s waiting run (pid ${w.pid})`);
  if (ofTask[0]) throw new Error(oldRunner(ofTask[0]));
  if (!home) throw new Error('this Callboard home has no identity in its database, so no run can be told apart as its task\'s');
  writeRequest(dir, taskKey(home, task), { at: now, by, task, home });
  return `${task}'s next test run goes to the head of the queue when it starts waiting (within ${spanText(24 * 3600_000)}), if one of its sessions starts it; it still waits for room on the machine`;
}

function one(db: DB, ref: string): string {
  const t = all<{ id: string }>(db, 'SELECT id FROM tasks WHERE id = ?', ref)[0];
  if (!t) throw new Error(`no task ${ref}, and not a pid: name a task by its ID, or a waiting run by its pid (callboard tests lists them)`);
  return t.id;
}
