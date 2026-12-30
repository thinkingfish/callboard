// Admission for test/run.ts: a test run starts when the machine has room
// for it, judged from what the machine uses now and what a run has been
// seen to add, not from a fixed number of slots.
//
// - Use: CPU (busy cores, from /proc/stat over the last window), the
//   busiest whole disk (share of the time it was doing I/O, from
//   /proc/diskstats), MemAvailable, and memory pressure (PSI some avg10),
//   all through src/resources.ts. The first check measures over FIRST_MS,
//   later ones over the time since the previous check (CHECK_MS).
// - Footprint: what one run adds to each. A run admitted with no other run
//   in progress (at either end of its admission window) measures, while no
//   other run is in progress, the CPU and disk use above what it found at
//   admission and how far available memory fell, and logs it when it ends.
//   A run admitted beside another learns nothing: its baseline holds the
//   other run's use.
//   What a run is projected to add of memory and disk is the median of the
//   last HISTORY runs that measured it, per unit of size, times this run's
//   size: its end-to-end concurrency plus half its unit concurrency, as far
//   as it has files for them (8 with the defaults; 0.5 for one unit file).
//   Before any history, DEFAULT per unit of size. A run's test files count as
//   memory when they are kept there (test/place.ts) and as disk otherwise, so
//   the log says which (files=), and those two are learned from runs of the
//   same kind only. The CPU it is projected to add comes from its files: what
//   they used when they last passed (estimate in src/core/testqueue.ts).
// - A run starts when, with its projected footprint and that of every run
//   whose test files have not run for SETTLE_MS yet (whose use the measurement
//   does not show: a quick check's typecheck comes first) added, busy CPU
//   stays within CPU_SHARE of the cores, the busiest disk within DISK_CEILING,
//   and available memory at or above resources.min-available; and memory
//   pressure is at or below resources.max-pressure. A run always starts when
//   no other is in progress. CALLBOARD_TEST_SLOTS, when set, is the most runs
//   at once.
// - Each run waits in one of two lanes, by its cost in core-minutes, the CPU
//   time its files used when they last passed: the fast one when it costs at
//   most four fifths of its checkout's whole suite, else the slow one. Both
//   take the same test for room. The fast lane's first run goes next, but
//   once fast runs have passed a slow run that could go by twice the line
//   between the lanes, that one goes first; what has passed it is kept in
//   callboard-test-lanes.json, read and written under the admission lock.
//   src/core/testqueue.ts holds the rules (turnOf).
// - One run at a time holds the quick place (callboard-test-quick-place.lock,
//   held for the whole run): one of more than 2 core-minutes that is in the
//   fast lane, or is a quick check in either. So no two quick checks slow
//   each other; one of docs, say, costs less, and needs only room.
// - At most CALLBOARD_TEST_E2E_RUNS slow runs with end-to-end files at once
//   (E2E_RUNS, 2, when unset). Until 2026-11-30 the limit was one: two
//   runs' end-to-end tests at once failed on timing (journal, 2026-11-29),
//   before the tests waited for events on tmux servers of their own
//   (2026-11-30-test-event-waits.md). Setting it to 1 restores one at a
//   time. A fast run's end-to-end files do not count.
//   A slow run with end-to-end files also holds the slot locks of the runners
//   before this one (callboard-test-slot-<n>.lock), writing its pid into
//   them, so a runner that knows only slots waits for it too. It leaves a
//   slot that another run of this runner already holds to that run.
// - First come, first served: a waiting run holds a ticket,
//   callboard-test-wait-<pid>.ticket, with its arrival time and whether it
//   has end-to-end files, locked like a run's lock file, and of each lane
//   only the earliest live waiter may be admitted. A dead waiter's ticket is skipped
//   and removed. Runners from before this one take their slot without a
//   ticket.
//   The developer, or a delegate, moves a run to the head of the queue with
//   callboard tests first, which writes a request beside the tickets
//   (callboard-test-first-<key>.json; src/core/testqueue.ts holds the
//   order). Every waiter reads every request, its own included, under the
//   admission lock, so all of them agree on who is first; a run moved first
//   still waits for room on the machine. A request moves one run: a pid's,
//   or a task's earliest waiting run started from one of its sessions (the
//   ticket's session: CALLBOARD_TASK and CALLBOARD_HOME_ID). The run takes away
//   the requests that moved it when it is admitted. A ticket carries
//   ORDER_FORMAT, its lane and cost, directory, session, commit, and how many files
//   it names, for callboard tests, and the
//   waiter writes why it waits to callboard-test-wait-<pid>.why at each
//   check. A ticket without ORDER_FORMAT, an older runner's, is never moved.
//   Callboard reads the tickets to tell the developer that a session waits
//   for a test run, and how many runs are ahead of it (src/testqueue.ts,
//   which holds the ticket's name and format, and reads the files for this
//   runner too): the flock that holds a ticket names it in its arguments.
// - Each admitted run holds a lock file, callboard-test-run-<pid>.lock under
//   $XDG_RUNTIME_DIR, with flock(1) for the whole run. The lock is held by a
//   `cat` reading the runner's pipe, so it goes when the runner exits,
//   however it exits (kill -9 included). A file whose lock is free is a dead
//   run's, and the next check removes it. Checks hold
//   callboard-test-admit.lock while they read the runs and register one.
// - $XDG_RUNTIME_DIR/callboard-test-runs.log gets a line per admission and
//   one per run that ends, with what it added; the projection reads it.
// - A run that cannot write the directory, as in an agent's sandbox, cannot
//   hold a ticket. It takes part through the locks that others left there,
//   which it can still take: it waits its turn by its arrival, and whatever it
//   costs it takes the quick place, so no two such runs go together, nor one
//   beside a listed run that needs the place. Later runs may go before it, as
//   they cannot see it wait. A request to move its task's next run first is
//   left for the next listed one, as it cannot remove it (callboard tests
//   first). It cannot write what it passed either, so the
//   slow lane's first run charges it (chargeHolder). A slow run, or one that
//   finds no lock files yet, stops and says what to do.
// - A quick check of a runner from before the lanes starts at once, holding
//   callboard-test-quick-<pid>.lock: it counts as in progress, and as holding
//   the quick place.
//
// Tests replace the machine: its CPU and disk counters with
// CALLBOARD_TEST_MACHINE (readCounters), memory with fake files
// (CALLBOARD_MEMINFO, CALLBOARD_PRESSURE), and shorten the windows with
// CALLBOARD_TEST_CHECK_MS.
import { spawn, type ChildProcess } from 'node:child_process';
import { spawnSync } from '../src/spawn.ts';
import { appendFileSync, closeSync, existsSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sweepRun } from './tmux-server.ts';
import { formatBytes, parseBytes, resolvePrefs, valueOf, type PrefRow } from '../src/core/prefs.ts';
import { chargeHolder, chargeStart, DEFAULT_E2E_RUNS, type Estimate, laneOf, needsPlace, ORDER_FORMAT, requestsFor, SUBSTANTIAL, turnOf, type FirstRequest, type Lane, type LaneState, type RunSession, type Turn } from '../src/core/testqueue.ts';
import { nowMs } from '../src/clock.ts';
import { dbPath } from '../src/paths.ts';
import { procPaths, readCpu, readDisks, readMemory, type CpuTimes } from '../src/resources.ts';
import { ADMIT_LOCK, type OpenFile, type Waiter, before, flockHeld, LANES_FILE, laneState, OLDER_QUICK, PLACE_LOCK, queue, readCount, requestsIn, runsIn, ticketName, UNKNOWN_HOLDER, waitersIn } from '../src/testqueuefiles.ts';

const GiB = 1024 ** 3;
/** The share of the cores that busy CPU, with a starting run projected, may reach. */
export const CPU_SHARE = 0.8;
/** The share of the time, in percent, the busiest disk may be busy with a starting run projected. */
export const DISK_CEILING = 80;
/** How long a new run's use is projected rather than measured: it is still starting. */
export const SETTLE_MS = 20_000;
export const CHECK_MS = 10_000;
export const FIRST_MS = 2_000;
/** How many earlier runs the projection takes the median of. */
export const HISTORY = 5;
/** Windows a run must measure alone before what it added is learned from. */
export const MIN_WINDOWS = 3;
/** The most runs with end-to-end files at once when CALLBOARD_TEST_E2E_RUNS is unset. */
export const E2E_RUNS = DEFAULT_E2E_RUNS;
/** A run's footprint per unit of cost before there is history: a full suite (cost 8) as 8 cores, 1.5 GiB, and a fifth of the disk's time. */
export const DEFAULT: Footprint = { cpu: 1, memory: (1.5 * GiB) / 8, disk: 20 / 8 };
/** The same for a run that keeps its tests' files in memory (test/place.ts): they count as memory (a full suite keeps up to 73 MB), and what it writes elsewhere, about 4 MB, is no load on the disk. */
export const IN_MEMORY: Footprint = { ...DEFAULT, memory: DEFAULT.memory + (0.1 * GiB) / 8, disk: 0 };

/** What a run adds: busy cores, bytes of memory, and percent of the busiest disk's time. */
export interface Footprint {
  cpu: number;
  memory: number;
  disk: number;
}

/** Counters read at one moment; utilization is the change between two. */
export interface Sample {
  at: number;
  cpu: CpuTimes | null;
  disks: Map<string, number> | null;
  available: number | null;
  pressure: number | null;
}

/** What the machine used over a window. A figure is null when unknown. */
export interface Usage {
  cores: number;
  /** Busy cores. */
  cpu: number | null;
  /** Percent of the time the busiest disk did I/O, and which disk. */
  disk: number | null;
  device: string | null;
  available: number | null;
  pressure: number | null;
}

export interface Run {
  pid: number;
  /** ms since the epoch; 0 when unknown (a run of the runner before this one). */
  started: number;
  footprint: Footprint;
  /** Whether it runs end-to-end files; unknown counts as yes (a full suite of the runner before this one). */
  e2e?: boolean;
  /** Its lane; absent for an older runner's run, which counts as slow. */
  lane?: Lane;
  /** Whether it holds the quick place. */
  place?: boolean;
  /** ms since the epoch: when its test files started; null before they do. Absent on an older runner's. */
  filesAt?: number | null;
  /** A run that could not list itself: which process holds the quick place for it. */
  unlisted?: string;
}

export interface Rules {
  /** The most runs at once (CALLBOARD_TEST_SLOTS); null when unset: as many as there is room for. */
  cap: number | null;
  /** The most slow runs with end-to-end files at once (CALLBOARD_TEST_E2E_RUNS). */
  e2eRuns: number;
  maxPressure: number;
  minAvailable: number;
}

export interface Verdict {
  ok: boolean;
  /** Admitted only because no other run is in progress, though something else would hold it. */
  alone: boolean;
  /** What holds the run besides the CPU, from the developer's side. */
  reasons: string[];
  cpuHolds: boolean;
  /** "CPU 4.1 of 16 cores busy, 1 run in progress", with what the CPU must come down to when it holds the run. */
  summary: string;
}

/**
 * A fake machine's CPU and disk counters, for tests (test/runner-helpers.ts's
 * machine): each counter's value at `at`, in ms since the epoch, and how much
 * it grows in a second. CPU counters are in clock ticks, as /proc/stat's;
 * a disk's in ms of I/O, as /proc/diskstats'.
 */
export interface FakeMachine {
  at: number;
  cpus: number;
  busy: number;
  total: number;
  busyPerS: number;
  totalPerS: number;
  disks: Record<string, { io: number; perS: number }>;
}

/**
 * The CPU and disk counters at `at`: the machine's, from /proc, or with
 * CALLBOARD_TEST_MACHINE a fake machine's (FakeMachine), worked out for the
 * moment of the sample. A fixture that rewrote fake /proc files on a timer
 * would make every figure depend on whether its last write came on time,
 * which a busy machine does not promise (I181); this file changes only
 * when the test changes the machine. Null when unknown.
 */
export function readCounters(at: number, env: NodeJS.ProcessEnv = process.env): { cpu: CpuTimes | null; disks: Map<string, number> | null } {
  const file = env['CALLBOARD_TEST_MACHINE'];
  if (!file) {
    const p = procPaths(env);
    return { cpu: readCpu(p), disks: readDisks(p) };
  }
  let m: FakeMachine;
  try {
    m = JSON.parse(readFileSync(file, 'utf8')) as FakeMachine;
  } catch {
    return { cpu: null, disks: null };
  }
  const s = (at - m.at) / 1000;
  return {
    cpu: { busy: m.busy + m.busyPerS * s, total: m.total + m.totalPerS * s, cpus: m.cpus },
    disks: new Map(Object.entries(m.disks).map(([name, d]) => [name, d.io + d.perS * s])),
  };
}

export function takeSample(): Sample {
  const mem = readMemory(procPaths());
  const at = Date.now();
  return { at, ...readCounters(at), available: mem.available, pressure: mem.pressure };
}

export function usage(a: Sample, b: Sample): Usage {
  const cores = b.cpu?.cpus || availableParallelism();
  const cpu = a.cpu && b.cpu && b.cpu.total > a.cpu.total ? ((b.cpu.busy - a.cpu.busy) / (b.cpu.total - a.cpu.total)) * cores : null;
  let disk: number | null = null;
  let device: string | null = null;
  const ms = b.at - a.at;
  if (a.disks && b.disks && ms > 0) {
    for (const [name, ticks] of b.disks) {
      const before = a.disks.get(name);
      if (before === undefined) continue;
      const share = Math.min(100, Math.max(0, ((ticks - before) / ms) * 100));
      if (disk === null || share > disk) [disk, device] = [share, name];
    }
  }
  return { cores, cpu, disk, device, available: b.available, pressure: b.pressure };
}

const num = (n: number) => String(Number(n.toFixed(1)));
const pct = (n: number) => `${Math.round(n)}%`;
export const runs = (n: number) => `${n} run${n === 1 ? '' : 's'} in progress`;

/** The expected size of a run, which footprints scale with: its end-to-end concurrency plus half its unit concurrency, as far as it has files for them. */
export function runCost(unitFiles: number, e2eFiles: number, unit: number, e2e: number): number {
  return Math.max(0.5, Math.min(e2e, e2eFiles) + Math.min(unit, unitFiles) / 2);
}

/** What an earlier run added, as the log records it. A figure the run could not measure is null. */
export interface Learned {
  cost: number;
  cpu: number | null;
  memory: number | null;
  disk: number | null;
  /** Whether it kept its tests' files in memory; a line that does not say is an older runner's, which kept them on the disk. */
  inMemory?: boolean;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/**
 * A run's projected footprint: per resource, the median per unit of cost over
 * the last HISTORY runs that measured it, times this run's cost. What the
 * tests' files take is memory or disk by where a run keeps them, so those two
 * are learned only from runs that kept theirs where this one does.
 */
export function project(history: readonly Learned[], cost: number, inMemory = false): { footprint: Footprint; runs: number } {
  const first = inMemory ? IN_MEMORY : DEFAULT;
  const per = (k: keyof Footprint) => {
    const xs = history.filter((h) => h[k] !== null && h.cost > 0 && (k === 'cpu' || !!h.inMemory === inMemory)).slice(-HISTORY).map((h) => h[k]! / h.cost);
    return { value: xs.length ? median(xs) : first[k], n: xs.length };
  };
  const cpu = per('cpu');
  const memory = per('memory');
  const disk = per('disk');
  return {
    footprint: { cpu: cpu.value * cost, memory: memory.value * cost, disk: Math.min(100, disk.value * cost) },
    runs: Math.min(cpu.n, memory.n, disk.n),
  };
}

/** Whether a run's use is projected, as the measurement does not show it yet: its files have not run for SETTLE_MS. */
const settling = (x: Run, now: number) => x.filesAt === null || now - (x.filesAt ?? x.started) < SETTLE_MS;

/** The turn of a run nothing in the queue holds. */
export const FREE: Turn = { ahead: 0, held: null, yields: false, afterFast: false, passing: 0 };

/**
 * Whether a run with this footprint may start now, given the machine, the
 * runs in progress, and its turn (queue): the runs that go before it, and
 * whether its lane's limit or the quick place holds it. Unknown figures
 * never hold a run. `passed` is what the slow lane's first run has been
 * passed by, for the reason a run that yields to it gives.
 */
export function judge(u: Usage, inProgress: readonly Run[], mine: Footprint, r: Rules, now: number, turn: Turn = FREE, passed = 0): Verdict {
  const recent = inProgress.filter((x) => settling(x, now));
  const sum = (k: keyof Footprint) => recent.reduce((s, x) => s + x.footprint[k], 0);
  const lately = (what: string) => (recent.length ? `, plus ${what} for ${recent.length === 1 ? 'a run that has' : `${recent.length} runs that have`} just started` : '');
  const reasons: string[] = [];

  const cpuLimit = CPU_SHARE * u.cores;
  let cpu = u.cpu === null ? `CPU use unknown on ${u.cores} cores` : `CPU ${u.cpu.toFixed(1)} of ${u.cores} cores busy`;
  if (u.cpu !== null) cpu += lately(num(sum('cpu')));
  const cpuHolds = u.cpu !== null && u.cpu + sum('cpu') + mine.cpu > cpuLimit;
  if (cpuHolds) cpu += ` (this run adds about ${num(mine.cpu)}, and starts while the total stays within ${num(cpuLimit)})`;

  // Slow runs with end-to-end files at once are limited apart from the rest: two
  // at once failed on timing before the tests waited for events (journal,
  // 2026-11-29 and 2026-11-30), which busy CPU does not show.
  if (turn.held === 'limit') reasons.push(e2eLimit(laneState(inProgress, 0).slowE2e, r.e2eRuns));
  if (turn.held === 'place') reasons.push(PLACE_TAKEN);
  if (r.cap !== null && inProgress.length >= r.cap) reasons.push(`at most ${r.cap} at once (CALLBOARD_TEST_SLOTS)`);
  if (u.disk !== null && u.disk + sum('disk') + mine.disk > DISK_CEILING) {
    reasons.push(`disk ${u.device} busy ${pct(u.disk)} of the time${lately(pct(sum('disk')))} (this run adds about ${pct(mine.disk)}, and starts while the total stays within ${DISK_CEILING}%)`);
  }
  if (u.available !== null && u.available - sum('memory') - mine.memory < r.minAvailable) {
    reasons.push(`${formatBytes(u.available)} of memory available${lately(formatBytes(sum('memory')))} (this run needs about ${formatBytes(mine.memory)} above ${formatBytes(r.minAvailable)}; resources.min-available)`);
  }
  if (u.pressure !== null && u.pressure > r.maxPressure) {
    reasons.push(`memory pressure ${num(u.pressure)}% (a run starts at ${num(r.maxPressure)}% or less; resources.max-pressure)`);
  }
  const summary = `${cpu}, ${runs(inProgress.length)}`;
  // Its turn comes first, even onto an empty machine.
  if (turn.ahead > 0) return { ok: false, alone: false, reasons: [...reasons, ...aheadText(turn, passed)], cpuHolds, summary };
  if (turn.held) return { ok: false, alone: false, reasons, cpuHolds, summary };
  const held = cpuHolds || reasons.length > 0;
  if (!inProgress.length) return { ok: true, alone: held, reasons, cpuHolds, summary };
  return { ok: !held, alone: false, reasons, cpuHolds, summary };
}

export { queue };

/** What holds a run while another has the quick place. */
export const PLACE_TAKEN = `a quick run that costs more than ${SUBSTANTIAL} core-minutes is in progress, and those go one at a time`;

/** Who goes before a waiting run: "2 earlier runs waiting first", of its own lane, and the other lane's first run when that goes next. */
function aheadText(t: Turn, passed: number): string[] {
  const other = t.yields ? `a run in the slow lane goes first: runs in the fast lane that cost ${num1(passed)} core-minutes have passed it` : t.afterFast ? 'a run in the fast lane goes first' : null;
  const own = t.ahead - (other ? 1 : 0);
  return [...(own ? [`${own} earlier run${own === 1 ? '' : 's'} waiting first`] : []), ...(other ? [other] : [])];
}
const num1 = (n: number) => n.toFixed(1);

/** "1 run is in its end-to-end tests (at most 1 run with end-to-end tests at once; set CALLBOARD_TEST_E2E_RUNS to change it)". */
export function e2eLimit(n: number, limit: number): string {
  const now = n === 1 ? '1 run is in its end-to-end tests' : `${n} runs are in their end-to-end tests`;
  return `${now} (at most ${limit} run${limit === 1 ? '' : 's'} with end-to-end tests at once; set CALLBOARD_TEST_E2E_RUNS to change it)`;
}

/** What holds a run while a runner that knows only slots has one: it runs alone. */
export const OLDER_RUNNER = 'a run of an older test runner is in progress, and that runner runs alone';

/** "waiting for the machine: CPU 11.2 of 16 cores busy (…), 2 runs in progress; next check in 10 s". */
export function waitingLine(v: Verdict, checkMs: number): string {
  return `waiting for the machine: ${whyText(v)}; next check in ${fmtWait(checkMs)}`;
}

/** What holds a waiting run: "CPU 11.2 of 16 cores busy (…), 2 runs in progress, 1 earlier run waiting first". */
export function whyText(v: Verdict): string {
  return [v.summary, ...v.reasons].join(', ');
}

/** "the developer", or a delegate's agent name. */
export const byText = (by: string) => (by === 'developer' ? 'the developer' : by);

/** What a run that said it was waiting says when it is admitted. */
export const admittedLine = (v: Verdict, waitedMs: number): string => `admitted after waiting ${fmtWait(waitedMs)}: ${v.summary}`;

export const fmtWait = (ms: number) => {
  if (ms < 10_000 && ms % 1000) return `${(ms / 1000).toFixed(1)} s`;
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
};

/**
 * resources.max-pressure and resources.min-available as the developer set
 * them on the global layer, read without writing to the database (a runner
 * on an older or newer branch must not migrate it); the defaults otherwise.
 */
export function machineRules(): { maxPressure: number; minAvailable: number } {
  let rows: PrefRow[] = [];
  const path = dbPath();
  if (existsSync(path)) {
    try {
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        rows = db.prepare("SELECT layer, scope, key, value FROM prefs WHERE layer = 'global' AND scope = ''").all() as unknown as PrefRow[];
      } finally {
        db.close();
      }
    } catch {
      rows = []; // no prefs table yet, or the database is busy: the defaults hold
    }
  }
  const eff = resolvePrefs(rows);
  return {
    maxPressure: Number((valueOf(eff, 'resources.max-pressure') ?? '20%').replace(/%$/, '')),
    minAvailable: parseBytes('resources.min-available', valueOf(eff, 'resources.min-available') ?? '4GiB'),
  };
}

// ---------------------------------------------------------------- the log

const LOG = 'callboard-test-runs.log';
const gib = (n: number) => `${(n / GiB).toFixed(2)}GiB`;
const known = (x: number | null, fmt: (n: number) => string) => (x === null ? 'unknown' : fmt(x));

function append(lockDir: string, fields: string[]): void {
  try {
    appendFileSync(join(lockDir, LOG), `${new Date().toISOString()} ${fields.join(' ')}\n`);
  } catch {
    /* a log that cannot be written never holds a run */
  }
}

/** What earlier runs added, oldest first, from the log's "finished" lines. */
export function history(lockDir: string): Learned[] {
  let text = '';
  try {
    text = readFileSync(join(lockDir, LOG), 'utf8').slice(-256 * 1024);
  } catch {
    return [];
  }
  const out: Learned[] = [];
  for (const line of text.split('\n')) {
    if (!/^\S+ finished /.test(line)) continue;
    const get = (re: RegExp) => {
      const m = re.exec(line);
      return m ? Number(m[1]) : null;
    };
    const memory = get(/ added-memory=([\d.]+)GiB/);
    out.push({ cost: get(/ cost=([\d.]+)/) ?? 0, cpu: get(/ added-cpu=([\d.]+)/), memory: memory === null ? null : memory * GiB, disk: get(/ added-disk=([\d.]+)%/), inMemory: / files=memory\b/.test(line) });
  }
  return out.filter((h) => h.cost > 0);
}

// ---------------------------------------------------------------- locks

interface Holder {
  /** The flock process that holds it, as /proc/locks names it. */
  pid: number;
  release(): void;
}

/**
 * How a run takes the lock of a file it has just made (its ticket, its run
 * lock, the quick place): waiting up to BRIEFLY_S seconds, since a
 * reader of the queue outside the admission lock (callboard tests, when an
 * admission check holds it too long) tries each lock it reads for a
 * moment, and must not make a registration fail.
 */
const BRIEFLY = 'briefly';
const BRIEFLY_S = 2;

/**
 * Takes a flock(1) lock and keeps it while `cat` reads our end of a pipe.
 * The pipe closes when this process exits, however it exits, and the lock
 * goes with it. With wait false, resolves null when the lock is taken;
 * with BRIEFLY, when it stays taken that long.
 */
export function hold(file: string, wait: boolean | typeof BRIEFLY): Promise<Holder | null> {
  return new Promise((ok) => {
    // -o: only flock holds the lock, not the command it runs. The lock then goes at once with the process /proc/locks names;
    // held a moment longer by the command, it would be a lock nobody seems to hold, as a sandboxed run's is (placeHolder).
    const args = wait === true ? ['-o', file, '-c', 'echo held; exec cat']
      : [...(wait === BRIEFLY ? ['-w', String(BRIEFLY_S)] : ['-n']), '-o', '-E', '75', file, '-c', 'echo held; exec cat'];
    const child: ChildProcess = spawn('flock', args, { stdio: ['pipe', 'pipe', 'ignore'] });
    let done = false;
    child.stdout!.on('data', (d: Buffer) => {
      if (!done && d.toString().includes('held')) {
        done = true;
        child.stdout!.destroy();
        ok({
          pid: child.pid!,
          release: () => {
            child.stdin!.end();
            child.kill();
          },
        });
      }
    });
    child.on('error', () => !done && ((done = true), ok(null)));
    child.on('exit', () => !done && ((done = true), ok(null)));
  });
}

/** The pid a slot lock names, which a run of this runner writes into it; 0 for none. */
function owner(file: string): number {
  try {
    return Number(readFileSync(file, 'utf8').trim()) || 0;
  } catch {
    return 0;
  }
}

const held = flockHeld;

/**
 * The runs in progress: run files whose lock is held. With `sweep`, a run
 * file whose lock is free, which belongs to a run that is gone, is removed, with what it said of its open test files;
 * only an admission check sweeps, since it holds the admission lock and a
 * run being registered has its file before its lock. A held slot lock of the
 * runner before this one (callboard-test-slot-<n>.lock) counts as a run of
 * unknown start with the given footprint, until every branch has this runner.
 * src/testqueue.ts reads them (runsIn), for Callboard's view of the queue too.
 */
export function inProgress(lockDir: string, fallback: Footprint, sweep: boolean): Run[] {
  const runs = runsIn(lockDir, held, sweep ? (f) => sweepFiles(f, '.files', '.why') : undefined)
    .map((r): Run => ({ ...r, footprint: (r.footprint as Footprint | undefined) ?? fallback }));
  // An older runner's quick check's file whose lock is free is a dead one's. It is made by flock before it is locked,
  // outside the admission lock, so only one older than a minute is removed.
  if (sweep) {
    for (const name of readdirSync(lockDir)) {
      if (!OLDER_QUICK.test(name)) continue;
      const file = join(lockDir, name);
      try {
        if (Date.now() - statSync(file).mtimeMs > 60_000 && !held(file)) sweepFiles(file, '.files', '.why');
      } catch {
        /* gone already */
      }
    }
  }
  return runs;
}

/** Removes a lock file and what its run wrote beside it. */
function sweepFiles(file: string, ...beside: string[]): void {
  for (const f of [file, ...beside.map((x) => file.replace(/\.lock$/, x))]) drop(f);
}

/** Removes a file and its half-written copy. Where the directory cannot be written there is none. */
function drop(file: string): void {
  for (const f of [file, `${file}.tmp`]) {
    try {
      rmSync(f, { force: true });
    } catch {
      /* not ours to write */
    }
  }
}

/** What this run's CPU gate does while it holds files back, as callboard tests shows it, in callboard-test-run-<pid>.why; null when it holds none. */
export function gateNote(lockDir: string, why: string | null): void {
  const file = join(lockDir, `callboard-test-run-${process.pid}.why`);
  if (why) put(file, JSON.stringify({ at: nowMs(), why }));
  else drop(file);
}

/** The test files this run is running now, for callboard tests, in callboard-test-run-<pid>.files; none takes the file away. */
export function openFiles(lockDir: string, open: OpenFile[]): void {
  const file = join(lockDir, `callboard-test-run-${process.pid}.files`);
  if (open.length) put(file, JSON.stringify(open));
  else drop(file);
}

/**
 * Takes the slot locks of the runners that know only slots, which still run
 * on branches that have not merged this one, so such a runner waits while
 * this run's end-to-end tests go: slot 1 and any other slot file present.
 * Each holds this run's pid, so inProgress does not count it as another
 * run. A slot held under the pid of a run in progress (`ours`) is left to
 * that run: the older runner waits for it already. Resolves null, holding
 * nothing, when an older runner has a slot.
 *
 * When the run that holds a slot ends before one that left it, an older
 * runner may take the slot while that run goes on: two runs with
 * end-to-end files at once, which E2E_RUNS allows.
 */
async function holdSlots(lockDir: string, ours: ReadonlySet<number>): Promise<Holder[] | null> {
  const names = new Set(['callboard-test-slot-1.lock', ...readdirSync(lockDir).filter((n) => /^callboard-test-slot-\d+\.lock$/.test(n))]);
  const got: Holder[] = [];
  for (const name of names) {
    const h = await hold(join(lockDir, name), false);
    if (!h) {
      if (ours.has(owner(join(lockDir, name)))) continue;
      for (const g of got) g.release();
      return null;
    }
    writeFileSync(join(lockDir, name), String(process.pid));
    got.push(h);
  }
  return got;
}

export type { Waiter } from '../src/testqueuefiles.ts';

/**
 * The Callboard session this run was started from: a session Callboard
 * launched carries its task, its home's identity (CALLBOARD_HOME_ID, never a
 * path), and its participant in the environment. A session launched
 * before homes had an identity carries its task but no CALLBOARD_HOME_ID:
 * its home is then null, unknown, which is not a run started by hand. Null
 * only for a run started by hand. A request for a task's next run moves
 * only a run whose session is the task's, of the request's home.
 */
export function runSession(env: NodeJS.ProcessEnv = process.env): RunSession | null {
  const task = env['CALLBOARD_TASK'];
  return task ? { task, home: env['CALLBOARD_HOME_ID'] || null, participant: env['CALLBOARD_PARTICIPANT'] || null } : null;
}

/**
 * The runs waiting to be admitted: ticket files whose lock is held. A
 * ticket whose lock is free is a dead waiter's: it is skipped, and with
 * `sweep` (an admission check, holding the admission lock) removed.
 */
export function waiters(lockDir: string, sweep: boolean): Waiter[] {
  return waitersIn(lockDir, held, sweep ? (f) => {
    rmSync(f, { force: true });
    rmSync(f.replace(/\.ticket$/, '.why'), { force: true });
    rmSync(f.replace(/\.ticket$/, '.why.tmp'), { force: true });
  } : undefined);
}

export { before };

/**
 * The requests to move a run first (callboard tests first) in force, read
 * as src/testqueue.ts reads them (requestsIn); with `sweep` (an admission
 * check, holding the admission lock), those no longer in force are removed.
 */
export function firstRequests(lockDir: string, sweep: boolean, now: number, waiting: ReadonlySet<number>): FirstRequest[] {
  return requestsIn(lockDir, waiting, now, sweep ? (f) => rmSync(f, { force: true }) : undefined);
}

/** Why a waiter waits, as callboard tests shows it: callboard-test-wait-<pid>.why. */
export const whyFile = (lockDir: string, pid: number) => join(lockDir, `callboard-test-wait-${pid}.why`);

/** Writes a file whole, so a reader never sees half of it. */
function put(file: string, text: string): void {
  try {
    writeFileSync(`${file}.tmp`, text);
    renameSync(`${file}.tmp`, file);
  } catch {
    /* what callboard tests shows never holds a run */
  }
}

// ---------------------------------------------------------------- run roots

/**
 * The file whose kernel lock a runner holds for as long as it runs, in the
 * root it made for its tests' files (<root>/runner.lock).
 */
export const ROOT_LOCK = 'runner.lock';
/**
 * The file a runner writes, its pid in it, once it holds its root's lock.
 * Not runner.pid: a runner from before the lock reads that file alone and
 * sweeps the root once the pid reads as gone, which from a pid namespace
 * of its own every live pid does. Such a runner finds no runner.pid here,
 * takes the root for one still being made, and leaves it.
 */
export const ROOT_OWNER = 'runner.owner';
/** The pid file of a root a runner from before the lock made: the only liveness it records. */
export const LEGACY_PID = 'runner.pid';
/** How long a root an older runner made, which has no lock, must lie untouched before its pid alone may call it orphaned. */
export const OLD_ROOT_IDLE_MS = 30 * 60_000;

const SQLITE_BUSY = 5;

/**
 * Takes the kernel lock behind a file: SQLite's exclusive lock on it, a
 * POSIX record lock that the kernel lets go of when the holder exits,
 * however it exits. Every process that opens the file sees it, whatever pid
 * namespace it runs in.
 */
function kernelLock(file: string): DatabaseSync {
  closeSync(openSync(file, 'a'));
  const db = new DatabaseSync(file, { timeout: 0 });
  try {
    // Nothing is ever written to it: the journal stays in memory, not beside the file.
    db.exec('PRAGMA journal_mode = MEMORY');
    db.exec('BEGIN EXCLUSIVE');
    return db;
  } catch (e) {
    db.close();
    throw e;
  }
}

/**
 * Whether a process holds the kernel lock behind a file that exists: true
 * when one does, false when none does, null when the file cannot be opened
 * (removed, as a root being swept is). Never creates the file. A reader's
 * shared lock is refused while a holder has the exclusive one.
 */
export function lockHeld(file: string): boolean | null {
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(file, { readOnly: true, timeout: 0 });
  } catch {
    return null;
  }
  try {
    db.prepare('SELECT COUNT(*) FROM sqlite_master').get();
    return false;
  } catch (e) {
    if ((e as { errcode?: number }).errcode === SQLITE_BUSY) return true;
    return null;
  } finally {
    db.close();
  }
}

/**
 * Holds a root's lock until this process exits (keep the returned handle
 * referenced, as a collected one would let go), then writes its owner
 * marker: a root with a marker has its lock held while its runner lives.
 */
export function holdRoot(root: string): DatabaseSync {
  const db = kernelLock(join(root, ROOT_LOCK));
  writeFileSync(join(root, ROOT_OWNER), String(process.pid));
  return db;
}

/**
 * Whether the run that made a root is gone: killed (kill -9 runs no
 * cleanup), or finished without removing it. Runs overlap, so this must
 * never take a live run for a dead one, and a runner may run in a pid
 * namespace of its own (a sandboxed agent's shell has one) while it shares
 * the temp directory: there a live runner's pid reads as no process, so a
 * pid is no proof. A root with an owner marker is orphaned once nothing
 * holds its lock; one that is going meanwhile is not (another runner is
 * sweeping it). A root an older runner made has only runner.pid; its pid
 * counts once the root has lain untouched for OLD_ROOT_IDLE_MS (a runner
 * writes its busy file every second). Anything else is not a runner's root,
 * or one still being made. beforeProbe is for tests: it runs between
 * finding the marker and opening the lock.
 */
export function orphaned(root: string, o: { now?: number; beforeProbe?: () => void } = {}): boolean {
  if (existsSync(join(root, ROOT_OWNER))) {
    o.beforeProbe?.();
    return lockHeld(join(root, ROOT_LOCK)) === false;
  }
  let pid = 0;
  try {
    pid = Number(readFileSync(join(root, LEGACY_PID), 'utf8')) || 0;
  } catch {
    return false;
  }
  const touched = Math.max(...[root, join(root, 'busy')].map((p) => {
    try {
      return statSync(p).mtimeMs;
    } catch {
      return 0;
    }
  }));
  return gone(pid) && (o.now ?? Date.now()) - touched >= OLD_ROOT_IDLE_MS;
}

/**
 * Removes the roots under base whose runs are gone (orphaned), with their
 * tests' tmux servers and sessions (sweepRun), and says what could not be
 * removed, with its path. A root another runner removes meanwhile is gone
 * either way: only its disappearance (ENOENT) goes unsaid. beforeSweep is
 * for tests: it runs between judging a root orphaned and removing it.
 */
export function sweepOrphans(base: string, say: (line: string) => void, o: { beforeSweep?: (root: string) => void } = {}): void {
  let names: string[];
  try {
    names = readdirSync(base).filter((n) => n.startsWith('cb-run-'));
  } catch (e) {
    say(`could not look for orphaned test roots in ${base}: ${(e as Error).message}`);
    return;
  }
  for (const n of names) {
    const root = join(base, n);
    try {
      if (!orphaned(root)) continue;
      o.beforeSweep?.(root);
      sweepRun(root);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue;
      say(`could not remove the orphaned test root ${root}: ${(e as Error).message}`);
    }
  }
}

/**
 * Whether no process has this pid. Only ESRCH says so: a sandboxed runner
 * may get EPERM for a live process outside its sandbox, and taking that for
 * a dead run would remove a running suite's directory under it. In a pid
 * namespace of its own, it gets ESRCH for every process outside it: a run
 * root's liveness is its lock (orphaned), never this.
 */
export function gone(pid: number): boolean {
  if (!(pid > 0)) return true;
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

export function hasFlock(): boolean {
  return spawnSync('flock', ['--version'], { stdio: 'ignore' }).status === 0;
}

// ---------------------------------------------------------------- measuring a run

/** The 80th percentile, never below zero: a run's sustained high, not its single busiest window. */
export function high(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return Math.max(0, s[Math.max(0, Math.ceil(0.8 * s.length) - 1)]!);
}

/**
 * What a run added, from the windows it measured alone: CPU and disk use
 * above its admission's window (the 80th percentile), and the most that
 * available memory fell below it. A figure measured in fewer than
 * MIN_WINDOWS windows is not learned from.
 */
export function added(baseline: Usage, windows: readonly Usage[]): { cpu: number | null; memory: number | null; disk: number | null } {
  const over = (k: 'cpu' | 'disk') => (baseline[k] === null ? [] : windows.flatMap((w) => (w[k] === null ? [] : [w[k]! - baseline[k]!])));
  const cpu = over('cpu');
  const disk = over('disk');
  const mem = baseline.available === null ? [] : windows.flatMap((w) => (w.available === null ? [] : [baseline.available! - w.available]));
  return {
    cpu: cpu.length >= MIN_WINDOWS ? high(cpu) : null,
    memory: mem.length >= MIN_WINDOWS ? Math.max(0, ...mem) : null,
    disk: disk.length >= MIN_WINDOWS ? high(disk) : null,
  };
}

/** Other runs in progress, read without sweeping. */
const othersNow = (lockDir: string, footprint: Footprint) => inProgress(lockDir, footprint, false).filter((r) => r.pid !== process.pid).length;

/**
 * Measures the machine every `every` ms while the run goes, keeping the
 * windows in which no other run was in progress at their start or their
 * end: only those show what this run adds. (A run that starts and ends
 * within one window goes unseen.) `alone` is whether the run was alone at
 * admission, where the first window starts. Returns what stops it, which
 * hands back the windows the first time it is called.
 */
function measureRun(lockDir: string, footprint: Footprint, every: number, alone: boolean): () => { windows: Usage[]; shared: number } | null {
  let prev = takeSample();
  let aloneBefore = alone;
  const windows: Usage[] = [];
  let shared = 0;
  const timer = setInterval(() => {
    const s = takeSample();
    const w = usage(prev, s);
    prev = s;
    const aloneNow = othersNow(lockDir, footprint) === 0;
    if (aloneBefore && aloneNow) windows.push(w);
    else shared++;
    aloneBefore = aloneNow;
  }, every);
  timer.unref();
  let stopped = false;
  return () => {
    clearInterval(timer);
    if (stopped) return null;
    stopped = true;
    return { windows, shared };
  };
}

// ---------------------------------------------------------------- admission

export interface AdmitOptions {
  lockDir: string;
  /** Its size (runCost). */
  cost: number;
  /** What it is expected to cost, and its checkout's line between the lanes (lineOf). */
  estimate: Estimate;
  line: number;
  /** Whether it is a quick check. */
  quick: boolean;
  /** Whether its tests' files would go in memory if it started now (test/place.ts). */
  inMemory: boolean;
  /** CALLBOARD_TEST_SLOTS, or null when unset. */
  slots: number | null;
  /** Whether this run has end-to-end files. */
  e2e: boolean;
  /** CALLBOARD_TEST_E2E_RUNS, or E2E_RUNS when unset. */
  e2eRuns: number;
  say: (line: string) => void;
  /** What callboard tests shows of the run: the directory it tests (a real path), its commit, and how many files it names (0: the whole suite). */
  cwd?: string;
  commit?: string | null;
  named?: number;
  /** The Callboard session it was started from (runSession), which a request for a task's next run matches. */
  session?: RunSession | null;
}

export interface Admission {
  /** Says the run's test files start now: until SETTLE_MS later, other runs count it by what it is expected to use. */
  filesStarted(): void;
  /** Frees the run's place. */
  release(): void;
  /** Logs what the run added, once it has run to its end, and whether it kept its tests' files in memory. */
  finished(inMemory: boolean): void;
}

/** Why a run cannot take part in the queue at all, and what to do. */
export class CannotAdmit extends Error {}

/** Why this process cannot write a file in the directory; null when it can. Tried, as a sandbox may refuse what the file's mode allows. */
function writeProblem(dir: string): string | null {
  const probe = join(dir, `callboard-test-probe-${process.pid}.tmp`);
  try {
    writeFileSync(probe, '');
    rmSync(probe, { force: true });
    return null;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code ?? (e as Error).message;
  }
}

/** Waits until the machine has room for this run and its turn has come, registers it, and returns its admission. Throws CannotAdmit where it cannot take part. */
export async function admit(o: AdmitOptions): Promise<Admission> {
  const lane = laneOf(o.estimate.coreMin, o.line);
  const at = (name: string) => join(o.lockDir, name);
  const problem = writeProblem(o.lockDir);
  // A run that cannot write the directory leaves nothing in it: it takes part through the locks others left there.
  const listed = problem === null;
  if (!listed) {
    const no = `this run cannot write the test queue's directory (${o.lockDir}: ${problem}), as in an agent's sandbox, so it cannot be listed there`;
    if (!hasFlock()) throw new CannotAdmit(`${no}, and flock is missing. Run it outside the sandbox.`);
    if (lane === 'slow') throw new CannotAdmit(`${no}. It costs about ${num1(o.estimate.coreMin)} core-minutes, which is the slow lane's, and only a listed run may wait there. Run it outside the sandbox.`);
    const missing = [ADMIT_LOCK, PLACE_LOCK].filter((n) => !existsSync(at(n)));
    if (missing.length) {
      throw new CannotAdmit(`${no}. It would wait for its turn by the locks other runs leave there, and ${missing.join(' and ')} ${missing.length === 1 ? 'is' : 'are'} missing. Any test run outside the sandbox makes ${missing.length === 1 ? 'it' : 'them'}: run one, then this one again, or run this one outside.`);
    }
    o.say(`${no}: it waits for its turn all the same, but later runs may go before it, and callboard tests shows it only once it runs`);
  }
  if (!hasFlock()) return pidLock(o.lockDir, o.say);
  const every = Number(process.env['CALLBOARD_TEST_CHECK_MS']) || CHECK_MS;
  const rules: Rules = { ...machineRules(), cap: o.slots, e2eRuns: o.e2eRuns };
  const learned = project(history(o.lockDir), o.cost, o.inMemory);
  const footprint: Footprint = { ...learned.footprint, cpu: o.estimate.cores };
  const asked = Date.now();
  // A ticket marks this run's place in line until it is admitted, held like
  // a run's lock, so a waiter that dies leaves a ticket the others skip.
  // An unlisted run says no session: a request moves one run, which removes it
  // once admitted, and this run cannot. So it waits for the next listed one.
  const me: Waiter = {
    pid: process.pid, arrived: asked, e2e: o.e2e, e2eRuns: o.e2eRuns, format: ORDER_FORMAT, lane, coreMin: o.estimate.coreMin, line: o.line, quick: o.quick,
    ...(o.cwd ? { cwd: o.cwd } : {}), ...(listed ? (o.session ? { session: o.session } : {}) : { place: true }),
  };
  const shown = { commit: o.commit ?? null, cost: o.cost, named: o.named ?? 0, expectMs: Math.round(o.estimate.ms) };
  const ticketFile = at(ticketName(process.pid));
  let ticket: Holder | null = null;
  if (listed) {
    // Registered under the admission lock, as a run's lock file is: a check
    // sweeps tickets whose lock is free, and this one has its file before its lock.
    const registering = await hold(at(ADMIT_LOCK), true);
    if (!registering) return pidLock(o.lockDir, o.say);
    try {
      closeSync(openSync(at(PLACE_LOCK), 'a'));
      // The first of the slow lane: nothing has passed it. What passed one that left the line may stand, as nobody looks at the queue while nobody waits.
      if (lane === 'slow' && !waiters(o.lockDir, false).some((w) => w.lane !== 'fast')) {
        const was = readCount(o.lockDir);
        if (was.passed) writeCount(o.lockDir, { ...was, passed: 0 });
      }
      writeFileSync(ticketFile, JSON.stringify({ ...me, ...shown }));
      ticket = await hold(ticketFile, BRIEFLY);
    } finally {
      registering.release();
    }
    if (!ticket) {
      drop(ticketFile);
      return pidLock(o.lockDir, o.say);
    }
  }
  const leaveLine = () => {
    if (!ticket) return;
    ticket.release();
    drop(ticketFile);
    drop(whyFile(o.lockDir, process.pid));
  };
  let said = '';
  let saidAt = 0;
  // Whether another run was in progress where the current window started: a
  // window with a run at either end is no baseline to learn from.
  let othersBefore = othersNow(o.lockDir, footprint);
  let sampled = takeSample();
  await new Promise((r) => setTimeout(r, Math.min(FIRST_MS, every)));
  for (;;) {
    const gate = await hold(at(ADMIT_LOCK), true);
    if (!gate) {
      leaveLine();
      if (!listed) throw new CannotAdmit(`this run could not take the test queue's lock (${at(ADMIT_LOCK)}). Run it outside the sandbox.`);
      return pidLock(o.lockDir, o.say);
    }
    let v: Verdict;
    let first: FirstRequest | null = null;
    let spent: FirstRequest[] = [];
    try {
      const now = takeSample();
      const u = usage(sampled, now);
      sampled = now;
      const others = inProgress(o.lockDir, footprint, listed);
      const clean = othersBefore === 0 && others.length === 0;
      othersBefore = others.length;
      const ws = waiters(o.lockDir, listed);
      const requests = firstRequests(o.lockDir, listed, now.at, new Set([...ws.map((w) => w.pid), process.pid]));
      spent = requestsFor(me, ws, requests, now.at);
      first = spent[0] ?? null;
      const state = laneState(others, 0);
      const count = readCount(o.lockDir);
      state.passed = count.passed;
      if (listed) state.passed = countNow(o.lockDir, count, me, ws, state, others, requests, now.at);
      const turn = turnOf(me, ws, state, requests, now.at);
      v = judge(u, others, footprint, rules, now.at, turn, state.passed);
      if (v.ok) {
        const got: Holder[] = [];
        const file = at(`callboard-test-run-${process.pid}.lock`);
        const moved = first ? { first: { by: first.by, at: first.at, ...(first.task ? { task: first.task } : {}) } } : {};
        const place = needsPlace(me);
        // When its files started comes last, so writing it later (filesStarted) changes nothing before it.
        const body = (filesAt: number | null) => JSON.stringify({ ...me, started: now.at, footprint, ...shown, ...moved, place, filesAt });
        const take = async (h: Holder | null): Promise<boolean> => (h ? !!got.push(h) : false);
        let lost: string | null = null;
        if (listed) {
          writeFileSync(file, body(null));
          const ours = new Set(others.filter((x) => x.e2e !== false && x.pid > 0).map((x) => x.pid));
          if (!(await take(await hold(file, BRIEFLY)))) lost = 'its own lock file is held by another process';
          else if (o.e2e && lane === 'slow') {
            const slots = await holdSlots(o.lockDir, ours);
            // An older runner took its slot since the runs were read: wait for it.
            if (slots) got.push(...slots);
            else lost = OLDER_RUNNER;
          }
        }
        if (!lost && place) {
          if (!(await take(await hold(at(PLACE_LOCK), BRIEFLY)))) lost = PLACE_TAKEN;
          else if (listed) writeFileSync(at(PLACE_LOCK), String(got.at(-1)!.pid));
        }
        if (lost) {
          for (const h of got) h.release();
          if (listed) drop(file);
          v = { ...v, ok: false, reasons: [...v.reasons, lost] };
        } else {
          leaveLine(); // its run lock is held, so it is never in neither
          const waited = now.at - asked;
          if (listed) {
            // The requests that moved it are spent: a task's moves its next run only. Another run of the task keeps its own.
            for (const r of spent) rmSync(at(`callboard-test-first-${r.key}.json`), { force: true });
            const passed = chargeStart(me, ws, state, requests, now.at);
            writeCount(o.lockDir, { ...readCount(o.lockDir), passed });
            append(o.lockDir, [
              'admitted', `pid=${process.pid}`, `cpu=${known(u.cpu, (n) => n.toFixed(1))}/${u.cores}`, `disk=${known(u.disk, (n) => `${u.device}:${n.toFixed(0)}%`)}`,
              `available=${known(u.available, gib)}`, `pressure=${known(u.pressure, (n) => n.toFixed(2))}`, `in-progress=${others.length}`, `cost=${num(o.cost)}`, `e2e=${o.e2e ? 'yes' : 'no'}`,
              `lane=${lane}`, `core-min=${o.estimate.coreMin.toFixed(2)}`,
              `projected-cpu=${footprint.cpu.toFixed(1)}`, `projected-memory=${gib(footprint.memory)}`, `projected-disk=${footprint.disk.toFixed(0)}%`,
              `projected-from=${learned.runs ? `${learned.runs}-runs` : 'default'}`, `waited=${Math.round(waited / 1000)}s`, `by=${v.alone ? 'alone' : 'room'}`, `passed-core-min=${passed.toFixed(1)}`,
              ...(first ? [`first=${first.by}`] : []),
            ]);
          }
          if (said) o.say(`${admittedLine(v, waited)}${first ? `; moved to the head of the queue by ${byText(first.by)}` : ''}`);
          else if (first) o.say(`starting at the head of the queue, where ${byText(first.by)} moved it: ${v.summary}`);
          const stop = listed ? measureRun(o.lockDir, footprint, every, others.length === 0) : () => null;
          let freed = false;
          return {
            filesStarted: () => {
              if (!listed || freed) return;
              // In place, as the lock is on the file: one write, of what is there with the time added at its end.
              const fd = openSync(file, 'r+');
              try {
                writeSync(fd, body(Date.now()), 0);
              } finally {
                closeSync(fd);
              }
            },
            release: () => {
              if (freed) return;
              freed = true;
              stop();
              for (const h of got.reverse()) h.release();
              if (listed) sweepFiles(file, '.files', '.why');
            },
            finished: (inMemory) => {
              const r = stop();
              if (!r) return;
              // A baseline that held another run's use would make this run's look smaller.
              const a = clean ? added(u, r.windows) : { cpu: null, memory: null, disk: null };
              append(o.lockDir, [
                'finished', `pid=${process.pid}`, `took=${Math.round((Date.now() - now.at) / 1000)}s`, `cost=${num(o.cost)}`, `lane=${lane}`, `core-min=${o.estimate.coreMin.toFixed(2)}`,
                `baseline=${clean ? 'alone' : 'shared'}`, `alone-windows=${r.windows.length}`, `shared-windows=${r.shared}`,
                `added-cpu=${known(a.cpu, (n) => n.toFixed(2))}`, `added-memory=${known(a.memory, gib)}`, `added-disk=${known(a.disk, (n) => `${n.toFixed(1)}%`)}`,
                `files=${inMemory ? 'memory' : 'disk'}`,
              ]);
            },
          };
        }
      }
    } finally {
      gate.release();
    }
    const moved = first ? `; moved to the head of the queue by ${byText(first.by)}` : '';
    if (listed) put(whyFile(o.lockDir, process.pid), JSON.stringify({ at: Date.now(), why: `${whyText(v)}${moved}` }));
    // Say why at the first check, when what holds the run changes, and once a minute.
    const why = `${v.cpuHolds}|${!!first}|${v.reasons.map((x) => x.replace(/[\d.]+/g, '#')).join('|')}`;
    if (why !== said || Date.now() - saidAt >= 60_000) {
      o.say(`${waitingLine(v, every)}${moved}`);
      said = why;
      saidAt = Date.now();
    }
    await new Promise((r) => setTimeout(r, every));
  }
}

const writeCount = (lockDir: string, c: { passed: number; charged: string | null }) => put(join(lockDir, LANES_FILE), JSON.stringify(c));

/**
 * Brings the count of what has passed the slow lane's first run up to date
 * at this check, and returns it: nothing while no slow run waits, and one
 * line more when an unlisted run not charged yet holds the quick place and
 * this run is the slow lane's first (chargeHolder).
 */
function countNow(lockDir: string, was: { passed: number; charged: string | null }, me: Waiter, ws: readonly Waiter[], state: LaneState, others: readonly Run[], requests: readonly FirstRequest[], now: number): number {
  const holder = others.find((x) => x.unlisted)?.unlisted ?? null;
  // A holder nothing could name is charged again only after it is seen gone.
  const charged = !holder && was.charged === UNKNOWN_HOLDER ? null : was.charged;
  const next = chargeHolder(me, ws, state, charged, holder, requests, now);
  if (![me, ...ws].some((w) => w.lane !== 'fast')) next.passed = 0;
  if (next.passed !== was.passed || next.charged !== was.charged) writeCount(lockDir, next);
  return next.passed;
}

/** One run at a time without flock: a lock file holding the pid of the run that has it. */
function pidLock(lockDir: string, say: (line: string) => void): Admission {
  const lock = join(lockDir, 'callboard-test-run.lock');
  let told = false;
  for (;;) {
    try {
      const fd = openSync(lock, 'wx');
      writeFileSync(fd, String(process.pid));
      closeSync(fd);
      break;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') throw new CannotAdmit(`this run cannot make its lock file, ${lock}: ${(e as Error).message}`);
      let pid = 0;
      try {
        pid = Number(readFileSync(lock, 'utf8')) || 0;
      } catch {
        continue;
      }
      if (gone(pid)) {
        rmSync(lock, { force: true });
        continue;
      }
      if (!told) say(`waiting for another test run to finish (process ${pid}; flock is missing, so one run at a time)`);
      told = true;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
    }
  }
  return {
    filesStarted: () => {},
    release: () => {
      try {
        if (Number(readFileSync(lock, 'utf8')) === process.pid) rmSync(lock, { force: true });
      } catch {
        /* gone */
      }
    },
    finished: () => {},
  };
}
