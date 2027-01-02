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
// is admitted. Each run waits in the fast lane or the slow one, by what it
// costs: within its lane, runs that arrived earlier, or were moved to its
// head (callboard tests first, below), go first, and turnOf in
// src/core/testqueue.ts says which lane's first run goes next (queue, which
// the runner uses too). An admitted run holds
// callboard-test-run-<pid>.lock, which says its lane and whether it has
// end-to-end files.
//
// Who waits and who runs is read as the runner reads it, for both, in
// src/testqueuefiles.ts:
// a ticket or a run's lock file counts while its flock is held, and a held
// slot lock of an older runner (callboard-test-slot-<n>.lock) counts as a
// run with end-to-end files unless it names a run of this runner.
//
// How a lock is seen to be held differs. The runner tries the lock
// (flockHeld), under its admission lock, which is also held while a run
// registers its ticket. queuePlace must never probe a lock. Taking a new
// ticket's free lock before its runner does can make registration fail.
// The watcher runs queuePlace for every waiting session, so it reads
// /proc/locks without taking locks (heldInProcLocks).
// A sandbox's PID namespace can hide other processes' locks there, so
// callboard tests probes them under the admission lock when available.
// With CALLBOARD_LANE set, the CLI refuses even the session's own listing.
//
// A session in a lane runs in a pid namespace and a /tmp of its own, so the
// ticket's path is the lane's: the queue is read through the flock
// process's /proc/<pid>/root.
import { spawnSync } from './spawn.ts';
import { closeSync, existsSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { availableParallelism, homedir, loadavg, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { type DB, homeId } from './db.ts';
import { nowMs } from './clock.ts';
import { all } from './store.ts';
import { taskName } from './core/names.ts';
import {
  BOUND_LINES, DEFAULT_E2E_RUNS, ORDER_FORMAT, type FirstRequest, type Lane, type Placed, type RunSession, type Took, type Turn, credits, inOrder, live, older, requestsFor, spanText, taskKey, turnOf, usualTook, waitForNew,
} from './core/testqueue.ts';
import { type ProcTable, cmdline, procPaths, treeOf } from './resources.ts';
import { runsApart } from './testrunsapart.ts';
import { type OpenFile, PLACE_LOCK, TICKET, before, laneOn, laneState, parseTicket, procLocks, queue, read, readCount, requestsIn, runsIn, sessionOf, strOr, waitersIn } from './testqueuefiles.ts';
export {
  LOCK_READINGS, type OpenFile, RUN, type RunLock, SLOT, TICKET, type Waiter, before, flockHeld, heldInProcLocks, lockKey, parseTicket, procLocks, queue, requestsIn, runsIn, ticketName, waitersIn,
} from './testqueuefiles.ts';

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
    const { ahead } = queue(me, ws, runsIn(dir, held), requestsIn(dir, new Set([...ws.map((w) => w.pid), me.pid]), now), now, readCount(dir).passed);
    return { ahead, arrived: me.arrived };
  }
  return null;
}

// ---------------------------------------------------------------- callboard tests
//
// callboard tests: the test queue behind `npm test` (test/admission.ts), as
// the runs announce themselves under $XDG_RUNTIME_DIR: each run in progress
// (callboard-test-run-<pid>.lock, with how many files it runs at once in
// callboard-test-run-<pid>.why while its CPU gate holds files back), and each
// waiting run, by lane, in the order it will be admitted
// (callboard-test-wait-<pid>.ticket, with why it waits in
// callboard-test-wait-<pid>.why). A quick check of a runner from before the
// lanes runs outside the queue (callboard-test-quick-<pid>.lock, .why). A
// run in progress names the test files it is
// running now in callboard-test-run-<pid>.files. A run that could not write
// the directory shows only by the quick place it holds. A run maps to the task of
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
// head of its lane by writing a request the waiters read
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
    const r = spawnSync('flock', ['-s', '-n', '-E', '75', '3'], { stdio: ['ignore', 'ignore', 'ignore', fd] });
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

/** A run as its files say. */
export interface QueueRun {
  pid: number;
  /** quick: an older runner's quick check, which starts at once, outside the queue. */
  state: 'running' | 'waiting' | 'quick';
  /** ms since the epoch: when it asked to start (not known for an older runner's quick check or run). */
  arrived: number | null;
  /** ms since the epoch: when it started running; null while it waits. */
  started: number | null;
  /** The directory it tests, a real path; null for an older runner's. */
  cwd: string | null;
  /** The Callboard session it was started from; null when started by hand, or by an older runner. */
  session: RunSession | null;
  commit: string | null;
  /** Its size (runCost in test/admission.ts). */
  cost: number | null;
  /** Its lane, its cost in core-minutes, and its checkout's line between the lanes; null for an older runner's. */
  lane: Lane | null;
  coreMin: number | null;
  line: number | null;
  /** Whether it is a quick check. */
  quick: boolean;
  /** Whether it holds the quick place. */
  place: boolean;
  /** How long its files should take on a machine with room, in ms. */
  expectMs: number | null;
  /** A run that could not list itself, as in an agent's sandbox: known only by the quick place it holds. */
  unlisted: boolean;
  /** How many files it names: 0 for the whole suite. */
  named: number;
  e2e: boolean | null;
  e2eRuns: number | null;
  /** ORDER_FORMAT when its runner reads requests to move a run first. */
  format: number;
  /** Why it waits, as it said at its last check, and when; once it runs, how many files it runs at once while its CPU gate holds files back. */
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
  /** The core-minutes of the fast runs that have passed the slow lane's first run (LaneState). */
  passed: number;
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
    ...(r.lane !== null ? { lane: r.lane, coreMin: r.coreMin ?? 0, line: r.line ?? 0, quick: r.quick } : {}),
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
    const m = /^\S+ finished .* took=(\d+)s cost=([\d.]+)(?: lane=\w+ core-min=([\d.]+))?/.exec(line);
    if (m) out.push({ took: Number(m[1]) * 1000, cost: Number(m[2]), coreMin: m[3] ? Number(m[3]) : null });
  }
  return out;
}

/** What a run's file says of its lane; nothing known for an older runner's. */
function laneRow(f: Record<string, unknown>): Pick<QueueRun, 'lane' | 'coreMin' | 'line' | 'quick' | 'place' | 'expectMs' | 'unlisted'> {
  const l = laneOn(f);
  return { lane: l.lane ?? null, coreMin: l.coreMin ?? null, line: l.line ?? null, quick: !!l.quick, place: f['place'] === true, expectMs: numOr(f['expectMs'], null), unlisted: false };
}

/** The queue's files, with `alive` judging each run's file. A pid request counts only while its run waits. */
function scan(dir: string, now: number, alive: (file: string, pid: number) => boolean): QueueFiles {
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return { runs: [], requests: [], history: [], passed: 0 };
  }
  const runs: QueueRun[] = [];
  const base = (pid: number, state: QueueRun['state'], f: Record<string, unknown>): QueueRun => ({
    pid, state, arrived: numOr(f['arrived'], null), started: null, cwd: strOr(f['cwd']), session: sessionOf(f['session']), commit: strOr(f['commit']), cost: numOr(f['cost'], null),
    named: numOr(f['named'], 0) ?? 0, e2e: typeof f['e2e'] === 'boolean' ? f['e2e'] : null, e2eRuns: numOr(f['e2eRuns'], null),
    format: numOr(f['format'], 0) ?? 0, why: null, whyAt: null, files: [], first: movedOf(f['first']), slot: null, ...laneRow(f),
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
    // A waiter says why it waits; a run in progress, while its CPU gate holds files back, how many it runs at once.
    const why = readJson(join(dir, `callboard-test-${kind}-${pid}.why`));
    const said = { why: strOr(why?.['why']), whyAt: numOr(why?.['at'], null) };
    if (kind === 'wait') runs.push({ ...base(pid, 'waiting', f), ...said });
    else runs.push({ ...base(pid, kind === 'quick' ? 'quick' : 'running', f), started: numOr(f['started'], null), ...said, files, ...(kind === 'quick' ? { quick: true, place: true, lane: 'fast' as const } : {}) });
  }
  // An admitted run holds its run lock before it gives up its ticket.
  const running = new Set(runs.filter((x) => x.state === 'running').map((x) => x.pid));
  const bare = (o: Partial<QueueRun>): QueueRun => ({ ...base(0, 'running', {}), ...o });
  // A run that holds the quick place though none of those read does could not list itself. A run lets go of its lock
  // file and the place one after the other, so the place is looked at again.
  const place = join(dir, PLACE_LOCK);
  if (!runs.some((r) => r.state === 'running' && r.place) && names.includes(PLACE_LOCK)) {
    const found = runsIn(dir, (f) => alive(f, 0)).find((r) => r.unlisted);
    if (found && alive(place, 0)) runs.push(bare({ e2e: false, lane: 'fast', place: true, unlisted: true }));
  }
  // A held slot lock is an older runner's run with end-to-end files, unless it names a run of this runner, which holds
  // the older runners' slots so they wait for it: counted as admission counts it (runsIn).
  for (const name of names) {
    const m = /^callboard-test-slot-(\d+)\.lock$/.exec(name);
    if (!m) continue;
    const file = join(dir, name);
    if (running.has(Number((read(file) ?? '').trim()) || 0) || !alive(file, 0)) continue;
    runs.push(bare({ e2e: true, slot: Number(m[1]) }));
  }
  const kept = runs.filter((x) => x.state !== 'waiting' || !running.has(x.pid));
  const waiting = new Set(kept.filter((x) => x.state === 'waiting').map((x) => x.pid));
  return { runs: kept, requests: requestsIn(dir, waiting, now), history: tookHistory(dir), passed: readCount(dir).passed };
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

/** The git directory a folder's repository keeps for all its worktrees, as a real path, read without git; null when the folder is no worktree's top. */
function commonGitDir(dir: string): string | null {
  const file = join(dir, '.git');
  try {
    if (statSync(file).isDirectory()) return realpathSync(file);
    const m = /^gitdir: (.+)$/m.exec(readFileSync(file, 'utf8'));
    // A linked worktree's own directory is <common>/worktrees/<name>.
    const own = m ? resolve(dir, m[1]!.trim()) : null;
    return own && basename(dirname(own)) === 'worktrees' ? realpathSync(dirname(dirname(own))) : null;
  } catch {
    return null;
  }
}

/** Whether a folder is a worktree of a repository the workspace's tasks or initiatives name. */
function repositoryOf(db: DB, client: string): (cwd: string) => boolean {
  let dirs: Set<string | null> | null = null;
  return (cwd) => {
    const git = commonGitDir(cwd);
    if (!git) return false;
    dirs ??= new Set(all<{ path: string }>(db,
      `SELECT t.repo AS path FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE i.client = ?
       UNION SELECT r.path FROM repos r JOIN initiatives i ON i.id = r.initiative_id WHERE i.client = ?`, client, client).map((r) => commonGitDir(r.path)));
    return dirs.has(git);
  };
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
  /** The lane it waits or runs in; an older runner's waiting run is in the slow one, and its run in progress in neither (null). */
  lane: Lane | null;
  /** What it is expected to cost, in core-minutes; null for an older runner's. */
  coreMin: number | null;
  /** A run in progress that could not list itself, known only by the quick place it holds. */
  unlisted: boolean;
  /** Its place in its lane, from 1; null for a run that does not wait. */
  position: number | null;
  /** A waiting run: how many runs go before it, and how many earlier runs an older runner's unit-only run goes ahead of (those the end-to-end limit holds), as admission counts them. */
  ahead: number | null;
  passing: number;
  /** What of the lanes' rules holds a waiting run: the end-to-end limit, or the quick place. */
  held: Turn['held'];
  /** Whether tests first can move it: a waiting run of a runner that reads the order, with a run of its lane before it. */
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
  /** A waiting run: the runs in progress it waits for, each with its kind, whose it is, and about how long it has left (waitText); '' with none, and for a run that does not wait. */
  waitsFor: string;
  /** The test files a run in progress or a quick check is running now, the longest running first; none in the console's board. */
  files: OpenFile[];
  /** A run in progress: about how long it has left; negative past its usual time. */
  leftMs: number | null;
  /** About how long it takes once it starts: the usual time of recent runs that cost about as much, or else what its files should take. */
  usualMs: number | null;
  first: Moved | null;
}

/** A run in another queue directory: whose it is, and where it queues. Whether it waits there or runs is not known. */
export interface ApartView {
  pid: number;
  workspace: string | null;
  task: string | null;
  taskName: string | null;
  role: string | null;
  /** The directory it tests, with ~ for the home directory. */
  dir: string;
  queue: string;
  /** How long ago it started. */
  forMs: number | null;
}

export interface TestQueueView {
  /** Running, then the fast lane and the slow lane, each in the order it goes, then older runners' quick checks. */
  runs: TestRunView[];
  /** Every run, whoever's: those in progress, those waiting in each lane, and older runners' quick checks. */
  counts: { running: number; fast: number; slow: number; quick: number };
  /** For a workspace's view: how many of them are not listed, as another workspace's, or of no task and in no worktree of the workspace's repositories. */
  others: { running: number; waiting: number; quick: number } | null;
  /** "load 12.3 on 16 cores", from /proc/loadavg (the last minute); '' in the console's board, whose status bar shows the machine. */
  load: string;
  /** About how long a new full run would wait, from the end-to-end limit and recent runs; null when not known. */
  newWaitMs: number | null;
  /** Why newWaitMs is not known: an older runner's run, whose start is not recorded, is in progress; or no finished run of a size in the log. */
  newWaitUnknown: 'older-runner' | 'history' | null;
  /** The runs in progress or waiting in another queue directory (src/testrunsapart.ts), which this queue neither counts nor holds; none in the console's board. */
  apart: ApartView[];
  /** For a workspace's view: how many more of them there are. */
  apartOthers: number;
  /** Tasks whose next run goes first, with no run of theirs waiting yet. */
  pending: { task: string; taskName: string; by: string; at: number }[];
}

const tilde = (p: string) => {
  const h = homedir();
  return p === h || p.startsWith(`${h}/`) ? `~${p.slice(h.length)}` : p;
};

function kindText(r: QueueRun): string {
  if (r.slot !== null) return `end-to-end files, by an older test runner holding slot ${r.slot}`;
  if (r.unlisted) return 'it holds the quick place';
  const what = r.state === 'quick' || r.quick ? 'quick check' : r.named ? `${r.named} file${r.named === 1 ? '' : 's'} named` : 'full suite';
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

interface Waiting {
  run: QueueRun;
  /** Its place in its lane, from 1. */
  position: number;
  turn: Turn;
}

/** The waiting runs, the fast lane's and then the slow lane's, each in the order it goes, with their turns as admission counts them. */
function waitingInOrder(files: QueueFiles, now: number): Waiting[] {
  const waiting = files.runs.filter((r) => r.state === 'waiting');
  const state = laneState(files.runs.filter((r) => r.state !== 'waiting').map((r) => ({ e2e: r.state === 'running' && r.e2e !== false, place: r.place, ...(r.lane ? { lane: r.lane } : {}) })), files.passed);
  const ps = waiting.map(placed);
  const byPid = new Map(waiting.map((r) => [r.pid, r]));
  const order = inOrder(ps, files.requests, now);
  return [order.filter((p) => p.lane === 'fast'), order.filter((p) => p.lane !== 'fast')]
    .flatMap((lane) => lane.map((p, i) => ({ run: byPid.get(p.pid)!, position: i + 1, turn: turnOf(p, ps, state, files.requests, now) })));
}

/**
 * The queue as `callboard tests` and the console show it. With a workspace,
 * only runs of that workspace's tasks are listed, and those started by hand
 * in a worktree of its repositories that no task owns; the rest are counted.
 * `coarse` rounds the times to the minute and leaves out the load and the open test files, for the
 * console's board, which is pushed only when it changes. `proc` is the
 * process table in which to look for runs of other queue directories: this
 * machine's for the real queue, and none for one a test names.
 */
export function testQueueView(db: DB, o: { client?: string | null; dir?: string; coarse?: boolean; proc?: string } = {}): TestQueueView {
  const now = nowMs();
  const home = homeId(db);
  const dir = o.dir ?? queueDir();
  const proc = o.proc ?? (process.env['CALLBOARD_PROC'] || (o.dir || process.env['CALLBOARD_TEST_QUEUE'] ? null : procPaths().proc));
  const files = readQueueFiles(dir, now);
  const owners = worktreeTasks(db);
  const taskOf = (r: Pick<QueueRun, 'cwd' | 'session'>) => runTask(db, r, owners, home);
  const fullCost = files.history.filter((h) => h.cost >= 8).at(-1)?.cost ?? 8;
  const usual = (r: QueueRun) => (r.unlisted ? null : (r.coreMin === null ? null : usualTook(files.history, r.cost ?? fullCost, r.coreMin) ?? r.expectMs) ?? usualTook(files.history, r.cost ?? fullCost));
  const limit = e2eLimitFor(files.runs);
  const min = (ms: number | null) => (ms === null || !o.coarse ? ms : Math.round(ms / 60_000) * 60_000);

  const running = files.runs.filter((r) => r.state === 'running').sort((a, b) => (a.started ?? 0) - (b.started ?? 0));
  const waiting = waitingInOrder(files, now);
  const moves = credits(waiting.map((w) => placed(w.run)), files.requests, now);
  const quick = files.runs.filter((r) => r.state === 'quick').sort((a, b) => (a.started ?? 0) - (b.started ?? 0));

  const runOf = new Map<TestRunView, QueueRun>();
  const view = (r: QueueRun, place: Waiting | null): TestRunView => {
    const v = draft(r, place);
    const out = { ...v, place: place ? placeText(v, place.turn.yields) : '' };
    runOf.set(out, r);
    return out;
  };
  const draft = (r: QueueRun, place: Waiting | null): TestRunView => {
    const t = taskOf(r);
    const u = r.state === 'quick' ? null : usual(r);
    const since = r.state === 'waiting' ? r.arrived : r.started;
    const moved = r.state === 'waiting' ? moves.get(r.pid)?.[0] ?? null : null;
    return {
      pid: r.pid, slot: r.slot, state: r.state, workspace: t?.client ?? null, lane: r.lane ?? (place ? 'slow' : null), coreMin: r.coreMin, unlisted: r.unlisted,
      position: place?.position ?? null, ahead: place?.turn.ahead ?? null, passing: place?.turn.passing ?? 0, held: place?.turn.held ?? null,
      movable: !!place && place.turn.ahead > 0 && place.position > 1 && !older(placed(r)), place: '',
      task: t?.task ?? null, taskName: t?.name ?? null, role: t?.role ?? null, dir: r.cwd ? tilde(r.cwd) : null, commit: r.commit,
      kind: kindText(r), forMs: since ? now - since : null, waitedMs: r.state === 'running' && r.arrived && r.started ? r.started - r.arrived : null,
      why: r.why, waitsFor: '', files: r.files, leftMs: u !== null && r.state === 'running' && r.started ? u - (now - r.started) : null, usualMs: u,
      first: moved ? { by: moved.by, at: moved.at, ...(moved.task ? { task: moved.task } : {}) } : r.first,
    };
  };
  const every = [
    ...running.map((r) => view(r, null)),
    ...waiting.map((w) => view(w.run, w)),
    ...quick.map((r) => view(r, null)),
  ];

  // A new full run waits on the slow lane's end-to-end limit for the slow runs in progress with end-to-end files, and for each such waiter ahead of it.
  const left = running.filter((r) => r.e2e !== false && r.lane !== 'fast').map((r) => {
    const u = usual(r);
    return u === null || !r.started ? null : Math.max(0, u - (now - r.started));
  });
  // A waiter of a size no finished run had yet counts as a full run.
  const ahead = waiting.filter((w) => w.run.e2e !== false && w.run.lane !== 'fast').map((w) => usual(w.run) ?? usualTook(files.history, fullCost));
  const newWaitMs = waitForNew(left, ahead, limit);
  const newWaitUnknown = newWaitMs !== null ? null : running.some((r) => r.slot !== null) ? 'older-runner' : 'history';

  const ours = o.client ? repositoryOf(db, o.client) : () => true;
  // A run of no task that a session started is another home's, or its home is not known: never the developer's own by hand.
  const byHand = (v: TestRunView) => {
    const r = runOf.get(v)!;
    return !!r.cwd && !r.session && !v.task && ours(r.cwd);
  };
  const inView = (v: TestRunView) => !o.client || v.workspace === o.client || byHand(v);
  const shown = every.filter(inView);
  const hidden = every.filter((v) => !inView(v));
  const runningNow = every.filter((v) => v.state === 'running');
  for (const v of shown) if (v.state === 'waiting') v.waitsFor = waitedFor(v, runningNow, runOf).map((r) => waitText({ ...r, leftMs: min(r.leftMs) }, inView(r))).join('; ');
  const taskRow = (id: string) => all<{ name: string | null; title: string; branch: string; client: string }>(db,
    'SELECT t.name, t.title, t.branch, i.client FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.id = ?', id)[0];
  const spent = new Set([...moves.values()].flat());
  const pending = files.requests
    .filter((r) => r.task && r.home === home && !spent.has(r))
    .map((r) => ({ r, t: taskRow(r.task!) }))
    .filter(({ t }) => !o.client || t?.client === o.client)
    .map(({ r, t }) => ({ task: r.task!, taskName: t ? taskName({ name: t.name ?? '', title: t.title, branch: t.branch }) : r.task!, by: r.by, at: r.at }));
  const [one] = loadavg();
  // A run started by hand in no task's worktree is listed where a listed run of this queue would be (byHand).
  const elsewhere = o.coarse || !proc ? [] : runsApart(dir, proc).map((r) => ({ r, t: taskOf(r) }));
  const apart: ApartView[] = elsewhere
    .filter(({ r, t }) => !o.client || (t ? t.client === o.client : !r.session && ours(r.cwd)))
    .map(({ r, t }) => ({ pid: r.pid, workspace: t?.client ?? null, task: t?.task ?? null, taskName: t?.name ?? null, role: t?.role ?? null, dir: tilde(r.cwd), queue: r.queue, forMs: r.forMs }));
  return {
    runs: o.coarse ? shown.map((v) => ({ ...v, files: [], forMs: min(v.forMs), waitedMs: min(v.waitedMs), leftMs: min(v.leftMs) })) : shown,
    counts: {
      running: runningNow.length, fast: every.filter((v) => v.state === 'waiting' && v.lane === 'fast').length,
      slow: every.filter((v) => v.state === 'waiting' && v.lane !== 'fast').length, quick: quick.length,
    },
    others: o.client ? { running: hidden.filter((v) => v.state === 'running').length, waiting: hidden.filter((v) => v.state === 'waiting').length, quick: hidden.filter((v) => v.state === 'quick').length } : null,
    load: o.coarse ? '' : `load ${(one ?? 0).toFixed(1)} on ${availableParallelism()} cores`,
    newWaitMs: min(newWaitMs),
    newWaitUnknown,
    apart,
    apartOthers: elsewhere.length - apart.length,
    pending,
  };
}

// ---------------------------------------------------------------- text

const byText = (by: string) => (by === 'developer' ? 'the developer' : by);
const agoText = (at: number) => `${spanText(nowMs() - at)} ago`;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** "callboard.102 test-queue-view (author)", or the directory. */
export function runWho(v: Pick<TestRunView, 'unlisted' | 'task' | 'taskName' | 'role' | 'dir'>): string {
  return v.unlisted ? 'a run in a sandbox, not listed' : v.task ? `${v.task} ${v.taskName} (${v.role})` : v.dir ?? 'an older runner (directory not recorded)';
}

/** The runs in progress that a waiting run waits for: those its lane's end-to-end limit counts, or the one with the quick place, when that holds it; else all, as each takes room. */
function waitedFor(v: TestRunView, running: readonly TestRunView[], runOf: ReadonlyMap<TestRunView, QueueRun>): TestRunView[] {
  if (v.held === 'limit') return running.filter((r) => r.lane !== 'fast' && runOf.get(r)!.e2e !== false);
  if (v.held === 'place') return running.filter((r) => runOf.get(r)!.place);
  return [...running];
}

/** "full suite (not of this workspace), about 8m left": a run that is not listed is named by its kind alone. */
function waitText(r: TestRunView, listed: boolean): string {
  const who = r.unlisted ? '' : listed ? ` (${r.task ? `${r.task} ${r.taskName}, ${r.role}` : r.dir ?? 'directory not recorded'})` : ' (not of this workspace)';
  const left = r.leftMs === null ? 'time left not known' : r.leftMs >= 0 ? `about ${spanText(r.leftMs)} left` : `past its usual ${spanText(r.usualMs!)}`;
  return `${r.unlisted ? 'a run in a sandbox, not listed' : r.kind}${who}, ${left}`;
}

/** One run's "for how long" and estimate: "running 12m, about 8m left (usually 20m); waited 30m". */
export function runTime(v: TestRunView): string {
  if (v.state === 'waiting') return v.forMs === null ? 'waiting' : `waiting ${spanText(v.forMs)}`;
  const run = v.forMs === null ? 'running' : `running ${spanText(v.forMs)}`;
  const left = v.leftMs === null ? '' : v.leftMs >= 0 ? `, about ${spanText(v.leftMs)} left (usually ${spanText(v.usualMs!)})` : `, ${spanText(-v.leftMs)} past its usual ${spanText(v.usualMs!)}`;
  return `${run}${left}${v.waitedMs !== null && v.waitedMs >= 1000 ? `; waited ${spanText(v.waitedMs)}` : ''}`;
}

/** "about 22 core-minutes", and for a run that waits, "usually 5m" once it starts; '' when not known. */
export function costText(v: TestRunView): string {
  const cost = v.coreMin === null ? [] : [`about ${Number(v.coreMin.toFixed(1))} core-minutes`];
  return [...cost, ...(v.state === 'waiting' && v.usualMs !== null ? [`usually ${spanText(v.usualMs)}`] : [])].join(', ');
}

/**
 * Where a waiting run stands, as admission counts it: "after 2 runs", or
 * "next" and what it still waits for. `yields` says that the slow lane's
 * first run is one of those before it. An older runner's unit-only run says
 * which runs, held by the end-to-end limit, it goes ahead of.
 */
function placeText(v: TestRunView, yields: boolean): string {
  if (v.ahead === null) return '';
  const when = v.ahead > 0 ? `after ${plural(v.ahead, 'run')}${yields ? `, ${v.ahead > 1 ? 'one of them ' : ''}the slow lane's first: quick runs have passed it enough` : ''}`
    : v.held === 'limit' ? 'next, once an end-to-end place frees'
      : v.held === 'place' ? 'next, once the quick run in progress ends' : 'next, once the machine has room';
  return v.passing ? `${when}; ahead of ${plural(v.passing, 'earlier run')} the end-to-end limit holds (no end-to-end files)` : when;
}

export function movedText(m: Moved): string {
  return `moved first by ${byText(m.by)} ${agoText(m.at)}`;
}

/** The summary line: what runs, what waits, the load, and how long a new full run would wait. */
export function queueSummary(q: TestQueueView): string {
  const n = q.counts;
  const waiting = n.fast + n.slow;
  /** " (2 in the fast lane, 1 in the slow lane; 1 not of this workspace)": what is said of a count, whose some are not listed. */
  const note = (all: number, others: number, more = '') => {
    const notOurs = !others ? '' : others === all ? 'not of this workspace' : `${others} not of this workspace`;
    return more || notOurs ? ` (${[more, notOurs].filter(Boolean).join('; ')})` : '';
  };
  const wait = q.newWaitMs === null
    ? `a new full run's wait is not known ${q.newWaitUnknown === 'older-runner' ? '(an older test runner\'s run is in progress, and its start is not recorded)' : 'yet (no finished run of its size in the log)'}`
    : q.newWaitMs < 60_000 ? 'a new full run would start once the machine has room'
      : `a new full run would wait about ${spanText(q.newWaitMs)} for the end-to-end limit (CPU, disk, or memory can hold it longer)`;
  const load = q.load ? `${q.load[0]!.toUpperCase()}${q.load.slice(1)}; ` : '';
  const lanes = n.fast ? `${n.fast} in the fast lane, ${n.slow} in the slow lane` : '';
  const quick = n.quick ? `, ${plural(n.quick, 'quick check')} of an older test runner outside the queue${note(n.quick, q.others?.quick ?? 0)}` : '';
  return `${n.running} running${note(n.running, q.others?.running ?? 0)}, ${waiting} waiting${note(waiting, q.others?.waiting ?? 0, lanes)}${quick}. ${load}${wait}.`;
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
  const also = (text: string) => (text ? `; ${text}` : '');
  const running = q.runs.filter((r) => r.state === 'running');
  const quick = q.runs.filter((r) => r.state === 'quick');
  if (running.length) {
    out.push('', 'Running:');
    for (const v of running) {
      if (v.unlisted) out.push(`  ${runWho(v)}: ${v.kind}`);
      else out.push(`  ${v.slot !== null ? `slot ${v.slot}` : `pid ${v.pid}`}  ${runWho(v)}: ${v.kind}${at(v)}, ${runTime(v)}${also(costText(v))}${v.first ? `; ${movedText(v.first)}` : ''}${also(v.why ?? '')}`, ...openText(v));
    }
  }
  for (const lane of ['fast', 'slow'] as const) {
    const waiting = q.runs.filter((r) => r.state === 'waiting' && r.lane === lane);
    if (!waiting.length) continue;
    out.push('', `Waiting in the ${lane} lane, in order:`);
    for (const v of waiting) {
      out.push(`  ${v.position}. pid ${v.pid}  ${runWho(v)}: ${v.kind}${at(v)}, ${runTime(v)}${also(costText(v))}; ${v.place}${v.first ? `; ${movedText(v.first)}` : ''}`);
      out.push(`       ${v.why ? `why: ${v.why}` : 'why: not said yet (its first check comes within seconds)'}${v.waitsFor ? `; in progress: ${v.waitsFor}` : ''}`);
    }
  }
  if (quick.length) {
    out.push('', 'Outside the queue (quick checks of an older test runner, which start at once):');
    for (const v of quick) out.push(`  pid ${v.pid}  ${runWho(v)}: ${v.kind}${at(v)}, ${runTime(v)}${v.why ? `; ${v.why}` : ''}`, ...openText(v));
  }
  if (q.pending.length) {
    out.push('', 'Next runs moved first (no run of theirs waits yet):');
    for (const p of q.pending) out.push(`  ${p.task} ${p.taskName}: by ${byText(p.by)} ${agoText(p.at)}`);
  }
  const others = q.others && q.others.running + q.others.waiting + q.others.quick;
  if (!q.runs.length) out.push('', `No test run${others ? ' of this workspace' : ''} is in progress or waiting${q.apart.length + q.apartOthers ? ' in this queue' : ''}.`);
  if (q.apart.length + q.apartOthers) {
    out.push('', 'Not in this queue (a queue directory of their own, so neither waits for the other, but they use the same machine):');
    for (const v of q.apart) out.push(`  pid ${v.pid}  ${runWho({ ...v, unlisted: false })}: ${v.forMs === null ? '' : `started ${spanText(v.forMs)} ago, `}queue directory ${v.queue}`);
    if (q.apartOthers) out.push(`  ${q.apart.length ? 'and ' : ''}${plural(q.apartOthers, 'run')} not of this workspace`);
  }
  out.push('', 'To move a waiting run, or a task\'s next run, to the head of its lane: callboard tests first <task>|<pid>. It still waits for room on the machine.');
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
    const lane = r.lane ?? 'slow';
    const at = order.filter((x) => (x.lane ?? 'slow') === lane).indexOf(r);
    const pass = lane === 'slow' && r.line !== null ? `, and quick runs may still go before it, by at most ${Number((BOUND_LINES * r.line).toFixed(1))} core-minutes in all` : '';
    if (at === 0) return `${what} moved to the head of the ${lane} lane; it starts once the machine has room${pass}`;
    // An older runner's waiter counts every run that arrived before it, of either lane.
    const blocker = files.runs.filter((x) => x.state === 'waiting' && x.format < ORDER_FORMAT && (x.arrived ?? 0) <= (r.arrived ?? 0)).at(-1);
    return `${what} moved up to place ${at + 1} of the ${lane} lane: ${blocker ? `pid ${blocker.pid}, an older test runner's run that arrived before it, keeps its place ahead of it` : 'runs moved first later go ahead of it'}`;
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
      throw new Error(run ? `pid ${pid} is ${run.state === 'quick' ? 'an older test runner\'s quick check, which never waits in the queue' : 'already running'}` : `no test run with pid ${pid} is waiting; callboard tests lists those that are`);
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
  return `${task}'s next test run goes to the head of its lane when it starts waiting (within ${spanText(24 * 3600_000)}), if one of its sessions starts it; it still waits for room on the machine`;
}

function one(db: DB, ref: string): string {
  const t = all<{ id: string }>(db, 'SELECT id FROM tasks WHERE id = ?', ref)[0];
  if (!t) throw new Error(`no task ${ref}, and not a pid: name a task by its ID, or a waiting run by its pid (callboard tests lists them)`);
  return t.id;
}
