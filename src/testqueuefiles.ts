// The files test runs keep in their lock directory, as Callboard and the
// runner (test/admission.ts) both read them: the tickets of runs that wait,
// the lock files of runs in progress, the requests to move a run first, and
// whether a lock is held. What Callboard makes of them, with the tasks its
// database knows, is src/testqueue.ts, whose head says how the queue works;
// this file needs no database, so a change to the schema is no change to the
// runner.
import { spawnSync } from './spawn.ts';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  FIRST_FILE, ORDER_FORMAT, type FirstRequest, type Lane, type LaneState, type RunSession, type Turn, arrivedBefore, live, parseRequest, turnOf,
} from './core/testqueue.ts';

/** A ticket's file name: callboard-test-wait-<pid>.ticket. */
export const TICKET = /^callboard-test-wait-\d+\.ticket$/;

export const ticketName = (pid: number) => `callboard-test-wait-${pid}.ticket`;

/** An admitted run's lock file, callboard-test-run-<pid>.lock, with its pid, start, footprint, and whether it has end-to-end files in JSON. */
export const RUN = /^callboard-test-run-\d+\.lock$/;

/** A slot lock of a runner from before tickets, which knows only slots; a run of this runner writes its pid into those it holds. */
export const SLOT = /^callboard-test-slot-\d+\.lock$/;

/** A quick check of a runner from before the lanes, which starts at once and holds no place: callboard-test-quick-<pid>.lock. */
export const OLDER_QUICK = /^callboard-test-quick-\d+\.lock$/;

/** The lock an admission check holds while it reads the queue and registers a run. */
export const ADMIT_LOCK = 'callboard-test-admit.lock';

/**
 * The quick place: held, for as long as it goes, by the one run in progress
 * that needs it (needsPlace). Every run that can makes the file when it is
 * missing, and none removes it, as a lock is on the file, not on its name.
 * A listed run writes the pid of the flock process that holds it, so its
 * hold is told from that of a run that could not list itself.
 */
export const PLACE_LOCK = 'callboard-test-quick-place.lock';

/** The count of what has passed the slow lane's first run (LaneState.passed), and the last unlisted holder charged for. */
export const LANES_FILE = 'callboard-test-lanes.json';

/**
 * Whether someone holds the flock on a file, by trying it: the try holds
 * the lock for a moment when it is free, so whoever takes that lock
 * meanwhile must wait for it, not try once (`flock -n`), as the runner does
 * (BRIEFLY in test/admission.ts). The try is for a shared lock (-s), which
 * only a holder's exclusive one refuses: two that look at once never take
 * each other for a holder. The runner uses it, mostly under its admission
 * lock, and so do tests.
 */
export function flockHeld(file: string): boolean {
  return existsSync(file) && spawnSync('flock', ['-s', '-n', '-E', '75', file, 'true']).status === 75;
}

/** How many times procLocks reads /proc/locks before it believes that nobody holds a file. */
export const LOCK_READINGS = 10;

/**
 * Who holds each file's flock, from /proc/locks, which takes no lock: the
 * holders' pids, as this process's /proc numbers them, by file. A FLOCK
 * line names the file as <major>:<minor>:<inode>, the device's numbers in
 * hex, after its holder's pid. A shared lock (READ) is a look (flockHeld),
 * and no holder's. Null when it cannot be read (not Linux).
 *
 * One reading can miss a lock held throughout it. The kernel serves the
 * file a page (about 4 KiB) at a time and starts each page at the index of
 * the next lock; a lock released between two pages, earlier in the list,
 * moves the rest up one place, so the next page starts one lock late and
 * that lock is in no page. Two readings that agree can both have missed it:
 * a process that takes and drops one lock in a loop leaves the same text
 * each time. So a file that is there and that no reading named is looked for
 * again, until one does or LOCK_READINGS have not, and a holder in any
 * reading counts. A lock released during the readings may count as held, as
 * it would had it been released just after one reading. `locks` is the file,
 * or what reads it, for a test.
 */
export function procLocks(locks: string | (() => string | null) = '/proc/locks'): ((file: string) => number[]) | null {
  const holders = new Map<string, Set<number>>();
  let readings = 0;
  /** Reads the locks once more; false when they cannot be read. */
  const again = (): boolean => {
    readings++;
    const text = typeof locks === 'string' ? read(locks) : locks();
    for (const line of (text ?? '').split('\n')) {
      const f = line.trim().split(/\s+/);
      // "1: FLOCK  ADVISORY  WRITE 2648640 103:03:16934039 0 EOF"; a waiter's line starts "1: -> FLOCK".
      if (f[1] !== 'FLOCK' || f[3] === 'READ' || !f[5]) continue;
      const key = f[5].toLowerCase();
      holders.set(key, (holders.get(key) ?? new Set()).add(Number(f[4])));
    }
    return text !== null;
  };
  if (!again()) return null;
  return (file) => {
    let st;
    try {
      st = statSync(file, { bigint: true });
    } catch {
      return [];
    }
    const key = lockKey(st.dev, st.ino);
    while (!holders.has(key) && readings < LOCK_READINGS) again();
    return [...(holders.get(key) ?? [])];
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
  /** Its lane, cost, line, and whether it is a quick check (Placed in src/core/testqueue.ts); absent on a ticket from before the lanes. */
  lane?: Lane;
  coreMin?: number;
  line?: number;
  quick?: boolean;
  place?: boolean;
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
  return { pid: Number(t.pid), arrived: Number(t.arrived), ...kind, ...order, ...laneOn(t) };
}

/** What a ticket or a run's lock file says of its lane: nothing unless it says all of it. */
export function laneOn(v: object): { lane?: Lane; coreMin?: number; line?: number; quick?: boolean } {
  const t = v as Record<string, unknown>;
  const n = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
  return (t['lane'] === 'fast' || t['lane'] === 'slow') && n(t['coreMin']) && n(t['line'])
    ? { lane: t['lane'], coreMin: t['coreMin'], line: t['line'], quick: t['quick'] === true } : {};
}

/** Whether waiter a arrived before b; the pid breaks a tie. */
export const before = (a: Waiter, b: Waiter) => arrivedBefore(a, b);

/** What the lanes' rules read of a run in progress. */
type InProgress = Pick<Partial<RunLock>, 'e2e' | 'lane' | 'place'>;

/**
 * Where a waiting run stands: turnOf in src/core/testqueue.ts, judged from
 * the runs in progress and what has passed the slow lane's first run. The
 * runner, callboard tests, and queuePlace all count it so.
 */
export function queue(me: Waiter, all: readonly Waiter[], inProgress: readonly InProgress[], requests: readonly FirstRequest[] = [], now = 0, passed = 0): Turn {
  return turnOf(me, all, laneState(inProgress, passed), requests, now);
}

/** What the lanes' rules read of the runs in progress. A run of unknown lane is an older runner's, and counts as slow. */
export function laneState(inProgress: readonly InProgress[], passed: number): LaneState {
  const e2e = inProgress.filter((x) => x.e2e !== false);
  return { slowE2e: e2e.filter((x) => x.lane !== 'fast').length, inE2e: e2e.length, place: inProgress.some((x) => x.place), passed };
}

/** What has passed the slow lane's first run, and the last unlisted holder of the quick place it was charged for. */
export function readCount(dir: string): { passed: number; charged: string | null } {
  try {
    const v = JSON.parse(read(join(dir, LANES_FILE)) ?? '') as { passed?: unknown; charged?: unknown } | null;
    return { passed: typeof v?.passed === 'number' && v.passed > 0 ? v.passed : 0, charged: strOr(v?.charged) };
  } catch {
    return { passed: 0, charged: null };
  }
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
  /** Its lane; absent for an older runner's run. */
  lane?: Lane;
  /** Whether it holds the quick place. */
  place?: boolean;
  /** ms since the epoch: when its test files started; null before they do. Absent on an older runner's. */
  filesAt?: number | null;
  /** A run that holds the quick place and could not list itself, as in an agent's sandbox: which process holds it (placeHolder). */
  unlisted?: string;
  /** What its lock file says it adds, as test/admission.ts reads it; absent when unknown. */
  footprint?: unknown;
}

/**
 * The runs in progress: run files whose lock is held. A run file whose lock
 * is free belongs to a run that is gone: it is passed to `free`. A held
 * slot lock counts as an older runner's run with end-to-end files, unless
 * the pid written in it is one of the runs read, which holds the older
 * runners' slots so they wait for it. An older runner's quick check, and a
 * run that holds the quick place without a file of its own, are in
 * progress too, and have the quick place.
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
    let r: { pid?: unknown; started?: unknown; footprint?: unknown; e2e?: unknown; place?: unknown; filesAt?: unknown } = {};
    try {
      const v: unknown = JSON.parse(read(file) ?? '');
      // A held run file that says nothing usable is still a run: of unknown start, with end-to-end files.
      if (typeof v === 'object' && v !== null) r = v as typeof r;
    } catch {
      r = {};
    }
    out.push({ pid: Number(r.pid) || 0, started: Number(r.started) || 0, e2e: r.e2e !== false, ...(r.footprint === undefined ? {} : { footprint: r.footprint }), ...laneFields(r) });
  }
  const ours = new Set(out.map((r) => r.pid).filter((p) => p > 0));
  for (const name of names) {
    if (!SLOT.test(name)) continue;
    const file = join(dir, name);
    if (!held(file)) continue;
    if (!ours.has(Number((read(file) ?? '').trim()) || 0)) out.push({ pid: 0, started: 0, e2e: true });
  }
  const listed = out.some((r) => r.place);
  for (const name of names) {
    if (!OLDER_QUICK.test(name) || !held(join(dir, name))) continue;
    let started = 0;
    try {
      started = Number((JSON.parse(read(join(dir, name)) ?? '') as { started?: unknown } | null)?.started) || 0;
    } catch {
      /* being written */
    }
    out.push({ pid: Number(/\d+/.exec(name)![0]), started, e2e: false, lane: 'fast', place: true });
  }
  if (names.includes(PLACE_LOCK) && !listed && held(join(dir, PLACE_LOCK))) {
    const unlisted = placeHolder(join(dir, PLACE_LOCK));
    // A listed run whose run lock is gone has ended, though its place lock goes a moment later: it holds nobody, or a slow
    // run could go ahead of the fast one that is next. Asked again when nothing names the holder: freed since, it has none.
    if (unlisted && (unlisted !== UNKNOWN_HOLDER || held(join(dir, PLACE_LOCK)))) out.push({ pid: 0, started: 0, e2e: false, lane: 'fast', place: true, unlisted });
  }
  return out;
}

function laneFields(r: { place?: unknown; filesAt?: unknown }): Partial<RunLock> {
  const { lane } = laneOn(r);
  if (!lane) return {};
  return { lane, place: r.place === true, filesAt: typeof r.filesAt === 'number' ? r.filesAt : null };
}

/** Who holds the quick place when nothing can say which process does. */
export const UNKNOWN_HOLDER = 'unknown';

/**
 * The process that holds the quick place though no run listed in progress
 * says it does: its pid and when it started, which name one process. Null
 * when it is a listed run's all the same, which is just ending.
 */
function placeHolder(file: string): string | null {
  const pid = procLocks()?.(file)[0];
  if (!pid) return UNKNOWN_HOLDER;
  if (pid === Number((read(file) ?? '').trim())) return null;
  const stat = read(`/proc/${pid}/stat`);
  return stat ? `${pid}:${stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]}` : String(pid);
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

export function list(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

export function read(file: string): string | null {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** A test file a run is running: how long it has run, less the time the CPU gate held it, and how long it may (test/file-budget.ts). */
export interface OpenFile {
  file: string;
  ms: number;
  budgetMs: number;
}

export const strOr = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
export const sessionOf = (v: unknown): RunSession | null => {
  if (!v || typeof v !== 'object') return null;
  const x = v as Record<string, unknown>;
  const task = strOr(x['task']);
  return task ? { task, home: strOr(x['home']), participant: strOr(x['participant']) } : null;
};
