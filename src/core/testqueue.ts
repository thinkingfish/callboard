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
// a task's next run by the task: a run started from one of the task's
// sessions, which records the task (CALLBOARD_TASK) and its Callboard home's
// in its ticket. A worktree another task takes over never inherits a
// request: the task is the session's, not the directory's. Each request
// moves one run: a task's moves the earliest of its waiting runs. A run
// that goes first still waits for room on the machine; it only goes ahead
// of earlier waiters.
//
// The line is split in two lanes by what each run costs (estimate, laneOf):
// each lane is the one line, less the other lane's runs. The fast lane's
// first run goes next, but fast runs may pass a slow run that could go only
// by twice the line between the lanes (turnOf).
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
  /** A task's next run: the task, and the identity of the Callboard home it is a task of (homeId in src/db.ts). */
  task?: string;
  home?: string;
}

/** The Callboard session a run was started from, as its runner read it from CALLBOARD_TASK, CALLBOARD_HOME, and CALLBOARD_PARTICIPANT. */
export interface RunSession {
  task: string;
  /**
   * Its Callboard home's identity (CALLBOARD_HOME_ID: homeId in src/db.ts),
   * never a path, which can name another home later. Null for a session
   * launched before homes had one: its home is unknown, so its run is no
   * home's task's, and takes no task's request.
   */
  home: string | null;
  participant: string | null;
}

/** What the order reads of a waiter. */
export interface Placed {
  pid: number;
  arrived: number;
  /** ORDER_FORMAT on a ticket whose runner reads requests; absent on an older one's. */
  format?: number;
  /** The directory the run tests (real path). */
  cwd?: string | null;
  /** The session it was started from; absent when it was started by hand. */
  session?: RunSession | null;
  /** Whether it has end-to-end files; absent on a ticket of unknown kind, which no run passes. */
  e2e?: boolean;
  /** The end-to-end limit it waits under (CALLBOARD_TEST_E2E_RUNS); present with e2e. */
  e2eRuns?: number;
  /** The lane it waits in, and what it costs in core-minutes; absent on a ticket from before the lanes, which counts as slow (laneless). */
  lane?: Lane;
  coreMin?: number;
  /** Its checkout's line between the lanes, in core-minutes (lineOf). */
  line?: number;
  /** Whether it is a quick check. */
  quick?: boolean;
  /** Whether it takes the quick place whatever it costs, as a run that cannot list itself does. */
  place?: boolean;
}

/** Whether a request is still in force at `now`. A pid request lasts while its run waits. */
export function live(r: FirstRequest, now: number): boolean {
  return r.pid !== undefined || now - r.at < FIRST_TTL_MS;
}

/** Whether waiter a arrived before b; the pid breaks a tie. */
export const arrivedBefore = (a: Placed, b: Placed) => a.arrived < b.arrived || (a.arrived === b.arrived && a.pid < b.pid);

/** Whether a waiter's runner predates the order: it never reads a request. */
export const older = (w: Placed) => (w.format ?? 0) < ORDER_FORMAT;

/** The file key of a request for a task's next run: the task, and a tag of its home's identity, so two homes' tasks of one ID never share a file. */
export function taskKey(home: string, task: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < home.length; i++) h = Math.imul(h ^ home.charCodeAt(i), 0x01000193) >>> 0;
  return `task-${h.toString(16).padStart(8, '0')}-${task}`;
}

/** Whether a run was started from a session of this request's task. */
const ofTask = (r: FirstRequest, w: Placed) => !!w.session && w.session.task === r.task && !!r.home && w.session.home === r.home;

/**
 * The requests in force that move each waiter first, the latest first. A
 * pid request moves its run. A task's request moves one run: the earliest
 * to arrive of the task's waiting runs, so the task's other runs keep their
 * places, and the run admitted with it spends it. An older runner's waiter
 * is never moved.
 */
export function credits(ws: readonly Placed[], requests: readonly FirstRequest[], now: number): Map<number, FirstRequest[]> {
  const out = new Map<number, FirstRequest[]>();
  const add = (pid: number, r: FirstRequest) => out.set(pid, [...(out.get(pid) ?? []), r]);
  const movable = ws.filter((w) => !older(w));
  for (const r of requests) {
    if (!live(r, now)) continue;
    if (r.pid !== undefined) {
      if (movable.some((w) => w.pid === r.pid)) add(r.pid, r);
      continue;
    }
    const next = movable.filter((w) => ofTask(r, w)).sort((a, b) => (arrivedBefore(a, b) ? -1 : 1))[0];
    if (next) add(next.pid, r);
  }
  for (const rs of out.values()) rs.sort((a, b) => b.at - a.at);
  return out;
}

/** The requests that move waiter `w`, of the waiters `ws`, the latest first: the first one is what moved it. */
export function requestsFor(w: Placed, ws: readonly Placed[], requests: readonly FirstRequest[], now: number): FirstRequest[] {
  return credits([...ws.filter((x) => x.pid !== w.pid), w], requests, now).get(w.pid) ?? [];
}

/** The request that moves waiter `w` first, the latest of those that move it; null when none does or its runner does not read requests. */
export function firstFor(w: Placed, ws: readonly Placed[], requests: readonly FirstRequest[], now: number): FirstRequest | null {
  return requestsFor(w, ws, requests, now)[0] ?? null;
}

/**
 * The waiters in the order they go: a total order every waiter computes
 * alike from the same tickets and requests. Within each segment that the
 * older runners' waiters begin (see above), the older runner's waiter goes
 * first, then those moved first, the one moved later ahead, then the rest
 * by arrival.
 */
export function inOrder<T extends Placed>(ws: readonly T[], requests: readonly FirstRequest[], now: number): T[] {
  const olds = ws.filter(older);
  const moved = credits(ws, requests, now);
  const key = (w: T): number[] => {
    const segment = olds.filter((o) => o.pid === w.pid || arrivedBefore(o, w)).length;
    const f = moved.get(w.pid)?.[0];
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
 * How a runner from before the lanes counts its own place, which
 * callboard tests shows for its waiting run: of the waiters that go before
 * `me` in the order, how many go first
 * (`ahead`) and how many it goes ahead of (`passing`), given how many runs
 * with end-to-end files are in progress. A run with end-to-end files, or
 * of unknown kind, passes nobody. A run with no end-to-end files passes an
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

// ---------------------------------------------------------------- the lanes

export type Lane = 'fast' | 'slow';

const MINUTE = 60_000;
/** What a file with no record counts as: one core-minute over one minute. */
export const UNKNOWN_FILE = { cpu: MINUTE, ms: MINUTE };
/** What a quick check's typecheck costs, in core-minutes and in minutes. */
export const TYPECHECK = 0.25;
/** The share of its checkout's whole suite a fast run costs at most. */
export const FAST_SHARE = 0.8;
/** A run that costs more core-minutes than this is substantial: of the fast runs and quick checks that are, one goes at a time. */
export const SUBSTANTIAL = 2;
/** How far fast runs may pass a slow run that could go: this many times the line. */
export const BOUND_LINES = 2;

/** What each test file used when it last passed, in ms, by its path in the project (test/file-times.ts): its CPU time, and its time on the clock. */
export interface FileCosts {
  cpu: ReadonlyMap<string, number>;
  times: ReadonlyMap<string, number>;
}

/** What a run is expected to cost. */
export interface Estimate {
  coreMin: number;
  /** The busy cores its larger tier uses. */
  cores: number;
  /** How long it takes on a machine with room for it. */
  ms: number;
}

/** A file's cost: its record; with its CPU time alone, that on one core; else UNKNOWN_FILE. */
function costOf(f: string, c: FileCosts): { cpu: number; ms: number } {
  const cpu = c.cpu.get(f);
  return cpu === undefined ? UNKNOWN_FILE : { cpu, ms: c.times.get(f) ?? cpu };
}

/**
 * What a run costs, from its files' records: their CPU time, and for a
 * quick check its typecheck's. The tiers go one after the other, each with
 * so many files at once: a tier takes as long as its longest file, or its
 * files' times shared out, whichever is longer, and uses its CPU time over
 * that.
 */
export function estimate(tiers: readonly { files: readonly string[]; atOnce: number }[], c: FileCosts, quick = false): Estimate {
  const out: Estimate = quick ? { coreMin: TYPECHECK, cores: 1, ms: TYPECHECK * MINUTE } : { coreMin: 0, cores: 0, ms: 0 };
  for (const t of tiers) {
    const files = t.files.map((f) => costOf(f, c));
    const cpu = files.reduce((n, f) => n + f.cpu, 0);
    const ms = files.reduce((n, f) => Math.max(n, f.ms), files.reduce((n, f) => n + f.ms, 0) / t.atOnce);
    out.coreMin += cpu / MINUTE;
    out.ms += ms;
    if (ms > 0) out.cores = Math.max(out.cores, cpu / ms);
  }
  return out;
}

/** The line between the lanes, in core-minutes: FAST_SHARE of what the whole suite costs by the same records. */
export const lineOf = (suite: readonly string[], c: FileCosts): number => FAST_SHARE * estimate([{ files: suite, atOnce: 1 }], c).coreMin;

export const laneOf = (coreMin: number, line: number): Lane => (coreMin <= line ? 'fast' : 'slow');

/** Whether a run needs the quick place: it is substantial, and in the fast lane or a quick check in either; or it is one that takes it whatever it costs. */
export const needsPlace = (w: Pick<Placed, 'lane' | 'coreMin' | 'quick' | 'place'>): boolean => !!w.place || ((w.coreMin ?? 0) > SUBSTANTIAL && (w.lane === 'fast' || !!w.quick));

/** Whether a waiter's runner is from before the lanes. */
export const laneless = (w: Placed): boolean => w.lane === undefined;

/** What the lanes' rules read of the runs in progress, and of those since the last slow run started. */
export interface LaneState {
  /** Slow runs in progress with end-to-end files, which the slow lane's limit counts. */
  slowE2e: number;
  /** All runs in progress with end-to-end files, which a runner from before the lanes counts. */
  inE2e: number;
  /** Whether the quick place is taken. */
  place: boolean;
  /** The core-minutes of the fast runs that have passed the slow lane's first run while its limit would let it go. */
  passed: number;
}

/** Where a waiting run stands. */
export interface Turn {
  /** How many runs go before it. */
  ahead: number;
  /** What of the lanes' rules holds it, whatever the machine has room for: its lane's end-to-end limit, or the quick place. */
  held: 'limit' | 'place' | null;
  /** A fast run: whether the slow lane's first run goes before the fast lane's, as fast runs have passed it by the bound; it is one of those ahead. */
  yields: boolean;
  /** A slow run: whether a fast run goes first; it is one of those ahead. */
  afterFast: boolean;
  /** A run from before the lanes: how many earlier ones it goes ahead of (placeOf). */
  passing: number;
}

const limitHolds = (w: Placed, s: LaneState): boolean => w.lane !== 'fast' && w.e2e !== false && (laneless(w) ? s.inE2e : s.slowE2e) >= (w.e2eRuns ?? DEFAULT_E2E_RUNS);
const heldBy = (w: Placed, s: LaneState): Turn['held'] => (limitHolds(w, s) ? 'limit' : s.place && needsPlace(w) ? 'place' : null);

/** The one line, `me` in it, and each lane of it. */
function lanes(me: Placed, all: readonly Placed[], requests: readonly FirstRequest[], now: number) {
  const order = inOrder([...all.filter((w) => w.pid !== me.pid), me], requests, now);
  return { order, fast: order.filter((w) => w.lane === 'fast'), slow: order.filter((w) => w.lane !== 'fast') };
}

/**
 * Where `me` stands among the waiters. A lane goes in its order, and its
 * first run, held by its lane's limit or by the quick place, does not hold
 * the other lane. Nor does a fast run the quick place holds hold a cheap
 * one behind it, which needs only room. The fast lane's first run goes next, unless the slow
 * lane's first run could go and fast runs have passed it by the bound: with
 * the next one, they would add up to more than BOUND_LINES times the line
 * on the slow run's ticket. While none has passed it, one may, so a run
 * that costs more than the bound is not held for good. Every waiter judges
 * from the same tickets, so all of them agree.
 *
 * A waiter from before the lanes counts as ahead of it every run before it
 * in the line. So no fast run before it yields to it: each would wait for
 * the other.
 */
export function turnOf(me: Placed, all: readonly Placed[], s: LaneState, requests: readonly FirstRequest[], now: number): Turn {
  if (laneless(me)) return { ...placeOf(me, all, s.inE2e, requests, now), held: heldBy(me, s), yields: false, afterFast: false };
  const { order, fast, slow } = lanes(me, all, requests, now);
  // Those the quick place does not hold go ahead of those it does, which could not start anyway.
  const free = fast.filter((w) => !heldBy(w, s));
  const f = free[0] ?? fast[0];
  const first = slow[0];
  const yields = !!f && !!first && !heldBy(first, s) && !(laneless(first) && order.indexOf(f) < order.indexOf(first))
    && s.passed > 0 && s.passed + (f.coreMin ?? 0) > BOUND_LINES * (first.line ?? f.line ?? 0);
  const turn = { held: heldBy(me, s), yields: false, afterFast: false, passing: 0 };
  if (me.lane === 'fast') return { ...turn, ahead: (turn.held ? fast : free).indexOf(me) + (yields ? 1 : 0), yields };
  const afterFast = !!free.length && !yields;
  return { ...turn, ahead: slow.indexOf(me) + (afterFast ? 1 : 0), afterFast };
}

/** The count (LaneState.passed) once `me` starts: a slow run takes it back to zero, and a fast one adds its cost while a slow run waits that its lane's limit would let go. */
export function chargeStart(me: Placed, all: readonly Placed[], s: LaneState, requests: readonly FirstRequest[], now: number): number {
  const first = lanes(me, all, requests, now).slow[0];
  if (me.lane !== 'fast' || !first) return 0;
  return limitHolds(first, s) ? s.passed : s.passed + (me.coreMin ?? 0);
}

/**
 * The count once `me` has looked at the quick place, which `holder` has, a
 * run that could not list itself (null when it is free, or a listed run
 * has it). Such a run cannot write the count, so the slow lane's first run
 * charges it one line, once for each holder (`charged`: the last), whenever
 * its lane's limit would let it go, also when it waits for the place itself.
 */
export function chargeHolder(me: Placed, all: readonly Placed[], s: LaneState, charged: string | null, holder: string | null, requests: readonly FirstRequest[], now: number): { passed: number; charged: string | null } {
  if (!holder || holder === charged || lanes(me, all, requests, now).slow[0] !== me || limitHolds(me, s)) return { passed: s.passed, charged };
  return { passed: s.passed + (me.line ?? 0), charged: holder };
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
  // A task's request names its task and home: one without them could move any run.
  if (typeof r.task !== 'string' || !r.task || typeof r.home !== 'string' || !r.home) return null;
  return { key, at: Number(r.at), by: r.by, task: r.task, home: r.home };
}

// ---------------------------------------------------------------- estimates

/** A finished run, from the log's "finished" line. */
export interface Took {
  /** ms the run took from admission. */
  took: number;
  cost: number;
  /** Its cost in core-minutes; null from a runner from before the lanes. */
  coreMin?: number | null;
}

/** How many of the latest finished runs of a cost an estimate takes the median of. */
export const TOOK_HISTORY = 5;

/**
 * The median time the last TOOK_HISTORY finished runs like this one took;
 * null with none. `cost` is a run's size (runCost in test/admission.ts);
 * with its cost in core-minutes, only runs that cost about as much, within
 * a quarter, are like it: one file and another are of one size, and may
 * take a second or a minute.
 */
export function usualTook(history: readonly Took[], cost: number, coreMin: number | null = null): number | null {
  const like = (h: Took) => (coreMin === null ? Math.abs(h.cost - cost) < 0.01 : typeof h.coreMin === 'number' && Math.abs(h.coreMin - coreMin) <= coreMin / 4);
  const xs = history.filter(like).slice(-TOOK_HISTORY).map((h) => h.took).sort((a, b) => a - b);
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
