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
// A session in a lane runs in a pid namespace and a /tmp of its own, so the
// ticket's path is the lane's: the queue is read through the flock
// process's /proc/<pid>/root.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { type ProcTable, cmdline, treeOf } from './resources.ts';

/** A ticket's file name: callboard-test-wait-<pid>.ticket. */
export const TICKET = /^callboard-test-wait-\d+\.ticket$/;

export const ticketName = (pid: number) => `callboard-test-wait-${pid}.ticket`;

/** An admitted run's lock file, callboard-test-run-<pid>.lock, with its pid, start, footprint, and whether it has end-to-end files in JSON. */
export const RUN = /^callboard-test-run-\d+\.lock$/;

/** A slot lock of a runner from before tickets, which knows only slots; a run of this runner writes its pid into those it holds. */
export const SLOT = /^callboard-test-slot-\d+\.lock$/;

/** Whether someone holds the flock on a file. */
export function flockHeld(file: string): boolean {
  return existsSync(file) && spawnSync('flock', ['-n', '-E', '75', file, 'true']).status === 75;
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
  let w: Partial<Waiter>;
  try {
    w = JSON.parse(text) as Partial<Waiter>;
  } catch {
    return null;
  }
  if (!(Number(w.pid) > 0 && Number(w.arrived) > 0)) return null;
  const kind = typeof w.e2e === 'boolean' && Number(w.e2eRuns) > 0 ? { e2e: w.e2e, e2eRuns: Number(w.e2eRuns) } : {};
  return { pid: Number(w.pid), arrived: Number(w.arrived), ...kind };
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
export function waitersIn(dir: string, held: (file: string) => boolean = flockHeld, free?: (file: string) => void): Waiter[] {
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
export function runsIn(dir: string, held: (file: string) => boolean = flockHeld, free?: (file: string) => void): RunLock[] {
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
      r = JSON.parse(read(file) ?? '') as typeof r;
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
 * none of its processes holds a ticket: the runs ahead of it as the
 * runner's own queue() counts them, from the same waiters and runs in
 * progress.
 */
export function queuePlace(t: ProcTable, pid: number, held: (file: string) => boolean = flockHeld): QueuePlace | null {
  for (const p of treeOf(t, pid)) {
    const ticket = (cmdline(t, p) ?? []).find((a) => TICKET.test(basename(a)) && a.startsWith('/'));
    if (!ticket) continue;
    // The process's view of the filesystem; a fake /proc may have none, and then the paths are this machine's.
    const root = existsSync(join(t.procDir, String(p), 'root')) ? join(t.procDir, String(p), 'root') : '/';
    // Gone (admitted) since the tree was read: not waiting.
    const me = parseTicket(read(join(root, ticket)) ?? '');
    if (!me) continue;
    const dir = join(root, dirname(ticket));
    const { ahead } = queue(me, waitersIn(dir, held), runsIn(dir, held));
    return { ahead, arrived: me.arrived };
  }
  return null;
}
