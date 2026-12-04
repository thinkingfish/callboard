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
// A session in a lane runs in a pid namespace and a /tmp of its own, so the
// ticket's path and the pids in it are the lane's: they are read through
// the flock process's /proc/<pid>/root, where the lane's /proc shows its
// pids.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { type ProcTable, cmdline, treeOf } from './resources.ts';

/** A ticket's file name: callboard-test-wait-<pid>.ticket. */
export const TICKET = /^callboard-test-wait-\d+\.ticket$/;

export const ticketName = (pid: number) => `callboard-test-wait-${pid}.ticket`;

/** An admitted run's lock file, callboard-test-run-<pid>.lock, with its pid and whether it has end-to-end files in JSON. */
const RUN = /^callboard-test-run-\d+\.lock$/;

function parseRun(text: string): { pid: number; e2e: boolean } | null {
  const r = JSON.parse(text) as { pid?: unknown; e2e?: unknown };
  return Number(r.pid) > 0 ? { pid: Number(r.pid), e2e: r.e2e !== false } : null;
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

/** A run's place in the test queue: how many runs still waiting arrived before it, and when it arrived (ms since the epoch). */
export interface QueuePlace {
  ahead: number;
  arrived: number;
}

/**
 * The place in the test queue of a run under this process, or null when
 * none of its processes holds a ticket. Earlier tickets count while their
 * runner lives, as seen from the waiting run's own /proc.
 */
export function queuePlace(t: ProcTable, pid: number): QueuePlace | null {
  for (const p of treeOf(t, pid)) {
    const ticket = (cmdline(t, p) ?? []).find((a) => TICKET.test(basename(a)) && a.startsWith('/'));
    if (!ticket) continue;
    // The process's view of the filesystem; a fake /proc may have none, and then the paths are this machine's.
    const root = existsSync(join(t.procDir, String(p), 'root')) ? join(t.procDir, String(p), 'root') : '/';
    let me: Waiter | null;
    try {
      me = parseTicket(readFileSync(join(root, ticket), 'utf8'));
    } catch {
      me = null; // admitted (and removed) since the tree was read
    }
    if (!me) continue;
    const dir = join(root, dirname(ticket));
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      names = [];
    }
    // Runs live while their runner's pid does, in the waiting run's own /proc.
    const live = (pid: number) => pid > 0 && existsSync(join(root, 'proc', String(pid)));
    const read = <T>(name: string, parse: (text: string) => T | null): T | null => {
      try {
        return parse(readFileSync(join(dir, name), 'utf8'));
      } catch {
        return null;
      }
    };
    const waiting = names.filter((n) => TICKET.test(n) && n !== basename(ticket)).map((n) => read(n, parseTicket)).filter((w): w is Waiter => !!w && live(w.pid));
    const running = names.filter((n) => RUN.test(n)).map((n) => read(n, parseRun)).filter((r): r is { pid: number; e2e: boolean } => !!r && live(r.pid));
    const { ahead } = queue(me, waiting, running);
    return { ahead, arrived: me.arrived };
  }
  return null;
}
