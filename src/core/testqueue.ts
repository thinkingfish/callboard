// The test queue's shared rules: the order waiting `npm test` runs are
// admitted in, which the runner (test/admission.ts) and `callboard tests`
// both read, so what the developer sees is the order runs start in; and the
// estimates `callboard tests` shows. Pure: the files these rules read are
// read by test/admission.ts and src/testqueue.ts.
//
// A waiting run's ticket (callboard-test-wait-<pid>.ticket) carries its
// arrival. The developer, or a delegate, moves a run to the head of the
// queue by writing a request beside the tickets
// (callboard-test-first-<key>.json), never by editing a ticket: each waiter
// keeps its own arrival in memory, and every waiter reads every request, so
// all of them agree on the order. A request names a waiting run by pid, or
// a task's next run by the task's worktrees. A run that goes first still
// waits for room on the machine; it only goes ahead of earlier waiters.
//
// A runner from before this order (a ticket without ORDER_FORMAT) counts
// as ahead of it exactly the waiters that arrived before it. So no move
// crosses such a waiter: each one splits the queue into segments, and a
// move reorders only the runs within its own segment. Every waiter, old or
// new, then counts the same runs ahead of it.

/** A request's file: callboard-test-first-pid-<pid>.json or callboard-test-first-task-<task>.json. */
export const FIRST_FILE = /^callboard-test-first-(pid-\d+|task-[\w.-]+)\.json$/;
/** A request for a task's next run that no run took within this long is ignored, and removed by the next admission check. */
export const FIRST_TTL_MS = 24 * 3600_000;
/** The most runs with end-to-end files at once when CALLBOARD_TEST_E2E_RUNS is unset (test/admission.ts). */
export const DEFAULT_E2E_RUNS = 2;
/** The ticket format whose waiters read requests. A ticket without it (an older runner's) is ordered by arrival alone. */
export const ORDER_FORMAT = 2;

/** A request to admit a run before earlier waiters. */
export interface FirstRequest {
  /** pid-<pid> or task-<task>: the file's key. */
  key: string;
  /** ms since the epoch: when it was asked. The latest request goes first. */
  at: number;
  /** Who asked: "developer", or the delegate's agent name. */
  by: string;
  /** A waiting run, by pid. */
  pid?: number;
  /** A task's next run: the task, and its worktrees (real paths), one of which the run's directory must be. */
  task?: string;
  dirs?: string[];
}

/** What the order reads of a waiter. */
export interface Placed {
  pid: number;
  arrived: number;
  /** ORDER_FORMAT on a ticket whose runner reads requests; absent on an older one's. */
  format?: number;
  /** The directory the run tests (real path). */
  cwd?: string | null;
  /** Whether it has end-to-end files; absent on a ticket of unknown kind, which no run passes. */
  e2e?: boolean;
  /** The end-to-end limit it waits under (CALLBOARD_TEST_E2E_RUNS); present with e2e. */
  e2eRuns?: number;
}

/** Whether a request is still in force at `now`. A pid request lasts while its run waits. */
export function live(r: FirstRequest, now: number): boolean {
  return r.pid !== undefined || now - r.at < FIRST_TTL_MS;
}

/** The request that moves this waiter first, the latest of those that name it; null when none does or its runner does not read requests. */
export function firstFor(w: Placed, requests: readonly FirstRequest[], now: number): FirstRequest | null {
  if ((w.format ?? 0) < ORDER_FORMAT) return null;
  let best: FirstRequest | null = null;
  for (const r of requests) {
    if (!live(r, now)) continue;
    const hit = r.pid !== undefined ? r.pid === w.pid : !!w.cwd && !!r.dirs?.includes(w.cwd);
    if (hit && (!best || r.at > best.at)) best = r;
  }
  return best;
}

/** Whether waiter a arrived before b; the pid breaks a tie. */
export const arrivedBefore = (a: Placed, b: Placed) => a.arrived < b.arrived || (a.arrived === b.arrived && a.pid < b.pid);

/** Whether a waiter's runner predates the order: it never reads a request. */
export const older = (w: Placed) => (w.format ?? 0) < ORDER_FORMAT;

/**
 * The waiters in the order they go: a total order every waiter computes
 * alike from the same tickets and requests. Within each segment that the
 * older runners' waiters begin (see above), the older runner's waiter goes
 * first, then those moved first, the one moved later ahead, then the rest
 * by arrival.
 */
export function inOrder<T extends Placed>(ws: readonly T[], requests: readonly FirstRequest[], now: number): T[] {
  const olds = ws.filter(older);
  const key = (w: T): number[] => {
    const segment = olds.filter((o) => o.pid === w.pid || arrivedBefore(o, w)).length;
    const f = firstFor(w, requests, now);
    return [segment, older(w) ? 0 : 1, f ? 0 : 1, f ? -f.at : 0, w.arrived, w.pid];
  };
  const keys = new Map(ws.map((w) => [w, key(w)]));
  return [...ws].sort((a, b) => {
    const ka = keys.get(a)!;
    const kb = keys.get(b)!;
    for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return ka[i]! - kb[i]!;
    return 0;
  });
}

/**
 * Of the waiters that go before `me` in the order, how many go first
 * (`ahead`) and how many it goes ahead of (`passing`), given how many runs
 * with end-to-end files are in progress. A run with end-to-end files, or
 * of unknown kind, passes nobody. A run of unit files only passes an
 * earlier run with end-to-end files that the end-to-end limit holds now:
 * such a run cannot start before one in progress ends, whatever else holds
 * it. It does not pass a unit run, a run of unknown kind, or a run with
 * end-to-end files that the limit lets go, which waits on the machine alone
 * (or not at all), so a stream of unit runs never starves it.
 */
export function placeOf(me: Placed, all: readonly Placed[], inE2e: number, requests: readonly FirstRequest[], now: number): { ahead: number; passing: number } {
  const order = inOrder([...all.filter((w) => w.pid !== me.pid), me], requests, now);
  const earlier = order.slice(0, order.indexOf(me));
  if (me.e2e !== false) return { ahead: earlier.length, passing: 0 };
  const passing = earlier.filter((w) => w.e2e === true && w.e2eRuns !== undefined && inE2e >= w.e2eRuns).length;
  return { ahead: earlier.length - passing, passing };
}

/** A request as its file holds it; null when the file is not one. */
export function parseRequest(key: string, text: string): FirstRequest | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const r = parsed as Partial<FirstRequest>;
  if (!(Number(r.at) > 0) || typeof r.by !== 'string') return null;
  if (key.startsWith('pid-')) {
    const pid = Number(key.slice(4));
    return pid > 0 ? { key, at: Number(r.at), by: r.by, pid } : null;
  }
  const dirs = Array.isArray(r.dirs) ? r.dirs.filter((d): d is string => typeof d === 'string') : [];
  return { key, at: Number(r.at), by: r.by, task: typeof r.task === 'string' ? r.task : key.slice(5), dirs };
}

// ---------------------------------------------------------------- estimates

/** A finished run, from the log's "finished" line. */
export interface Took {
  /** ms the run took from admission. */
  took: number;
  cost: number;
}

/** How many of the latest finished runs of a cost an estimate takes the median of. */
export const TOOK_HISTORY = 5;

/** The median time the last TOOK_HISTORY finished runs of this cost took; null with none. */
export function usualTook(history: readonly Took[], cost: number): number | null {
  const xs = history.filter((h) => Math.abs(h.cost - cost) < 0.01).slice(-TOOK_HISTORY).map((h) => h.took).sort((a, b) => a - b);
  if (!xs.length) return null;
  const m = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[m]! : (xs[m - 1]! + xs[m]!) / 2;
}

/**
 * About how long until a new run with end-to-end files could start, judged
 * from the end-to-end limit alone: the runs in progress with end-to-end
 * files end after their time left, and each waiter with end-to-end files
 * ahead takes the next free place for its usual time. CPU, disk, and memory
 * may hold it longer. Null when a time is unknown.
 */
export function waitForNew(running: readonly (number | null)[], waiting: readonly (number | null)[], limit: number): number | null {
  if (running.some((x) => x === null) || waiting.some((x) => x === null)) return null;
  const places = Math.max(1, limit);
  // With more runs in progress than places (an older runner's among them), a place frees as the last of the extra ones ends.
  const ends = (running as number[]).map((x) => Math.max(0, x)).sort((a, b) => a - b);
  const free = [...Array<number>(Math.max(0, places - ends.length)).fill(0), ...ends.slice(Math.max(0, ends.length - places))];
  for (const w of waiting as number[]) {
    free[0] = free[0]! + w;
    free.sort((a, b) => a - b);
  }
  return free[0]!;
}

/** "45s", "12m", "1h 05m". */
export function spanText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}
