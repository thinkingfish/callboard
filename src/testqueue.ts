// callboard tests: the test queue behind `npm test` (test/admission.ts), as
// the runs announce themselves under $XDG_RUNTIME_DIR: each run in progress
// (callboard-test-run-<pid>.lock), each waiting run in the order it will be
// admitted (callboard-test-wait-<pid>.ticket, with why it waits in
// callboard-test-wait-<pid>.why), and each quick check, which runs outside
// the queue (callboard-test-quick-<pid>.lock). A run maps to a task when it
// tests one of the task's worktrees. Reading changes nothing: an entry whose
// pid is gone is left out, and the next admission check removes its file.
//
// callboard tests first moves a waiting run, or a task's next run, to the
// head of the queue by writing a request the waiters read
// (src/core/testqueue.ts).
import { readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, homedir, loadavg, tmpdir } from 'node:os';
import { join } from 'node:path';
import { type DB } from './db.ts';
import { nowMs } from './clock.ts';
import { all } from './store.ts';
import { taskName } from './core/names.ts';
import {
  DEFAULT_E2E_RUNS, FIRST_FILE, ORDER_FORMAT, type FirstRequest, type Took, firstFor, inOrder, live, parseRequest, spanText, usualTook, waitForNew,
} from './core/testqueue.ts';

/**
 * Where the runs announce themselves: the runner's lock directory. A test's
 * Callboard home reads its own (CALLBOARD_TEST_QUEUE, which setup in
 * test/helpers.ts sets), never the developer's queue.
 */
export function queueDir(): string {
  return process.env['CALLBOARD_TEST_QUEUE'] || process.env['XDG_RUNTIME_DIR'] || tmpdir();
}

/** Who moved a run first, and when (ms since the epoch); the task when it was a task's next run. */
export interface Moved {
  by: string;
  at: number;
  task?: string;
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
  commit: string | null;
  cost: number | null;
  /** How many files it names: 0 for the whole suite. */
  named: number;
  e2e: boolean | null;
  e2eRuns: number | null;
  /** ORDER_FORMAT when its runner reads requests to move a run first. */
  format: number;
  /** Why it waits, as it said at its last check, and when. */
  why: string | null;
  whyAt: number | null;
  first: Moved | null;
}

export interface QueueFiles {
  runs: QueueRun[];
  requests: FirstRequest[];
  history: Took[];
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

function readJson(file: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const numOr = (v: unknown, d: number | null): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const strOr = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const movedOf = (v: unknown): Moved | null => {
  if (!v || typeof v !== 'object') return null;
  const m = v as Record<string, unknown>;
  return typeof m['by'] === 'string' && typeof m['at'] === 'number' ? { by: m['by'], at: m['at'], ...(typeof m['task'] === 'string' ? { task: m['task'] } : {}) } : null;
};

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

/** Every live run, every request in force, and the log's finished runs. */
export function readQueueFiles(dir = queueDir(), now = nowMs()): QueueFiles {
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return { runs: [], requests: [], history: [] };
  }
  const runs: QueueRun[] = [];
  const requests: FirstRequest[] = [];
  const base = (pid: number, state: QueueRun['state'], f: Record<string, unknown>): QueueRun => ({
    pid, state, arrived: numOr(f['arrived'], null), started: null, cwd: strOr(f['cwd']), commit: strOr(f['commit']), cost: numOr(f['cost'], null),
    named: numOr(f['named'], 0) ?? 0, e2e: typeof f['e2e'] === 'boolean' ? f['e2e'] : null, e2eRuns: numOr(f['e2eRuns'], null),
    format: numOr(f['format'], 0) ?? 0, why: null, whyAt: null, first: movedOf(f['first']),
  });
  for (const name of names) {
    const m = /^callboard-test-(run|wait|quick)-(\d+)\.(lock|ticket)$/.exec(name);
    if (m) {
      const kind = m[1]!;
      if ((kind === 'wait') !== (m[3] === 'ticket')) continue;
      const pid = Number(m[2]);
      if (processGone(pid)) continue;
      const f = readJson(join(dir, name));
      if (!f) continue; // being written, or not one of ours
      if (kind === 'run') runs.push({ ...base(pid, 'running', f), started: numOr(f['started'], null) });
      else if (kind === 'quick') runs.push({ ...base(pid, 'quick', f), started: numOr(f['started'], null) });
      else {
        const w = base(pid, 'waiting', f);
        const why = readJson(join(dir, `callboard-test-wait-${pid}.why`));
        runs.push({ ...w, why: strOr(why?.['why']), whyAt: numOr(why?.['at'], null) });
      }
      continue;
    }
    const r = FIRST_FILE.exec(name);
    if (r) {
      let text = '';
      try {
        text = readFileSync(join(dir, name), 'utf8');
      } catch {
        continue;
      }
      const req = parseRequest(r[1]!, text);
      if (req && live(req, now) && !(req.pid !== undefined && processGone(req.pid))) requests.push(req);
    }
  }
  // An admitted run holds its run lock before it gives up its ticket.
  const running = new Set(runs.filter((x) => x.state === 'running').map((x) => x.pid));
  return { runs: runs.filter((x) => x.state !== 'waiting' || !running.has(x.pid)), requests, history: tookHistory(dir) };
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

/** Each participant's worktree, as a real path, to its task: an open task's first, then the latest. */
export function worktreeTasks(db: DB): Map<string, RunTask> {
  const rows = all<{ worktree: string; role: string; task: string; name: string | null; title: string; branch: string; client: string; closed_at: string | null }>(db,
    `SELECT p.worktree, p.role, t.id AS task, t.name, t.title, t.branch, i.client, t.closed_at
       FROM participants p JOIN tasks t ON t.id = p.task_id JOIN initiatives i ON i.id = t.initiative_id
      ORDER BY (t.closed_at IS NULL) DESC, t.created_at DESC, p.id`);
  const out = new Map<string, RunTask>();
  for (const r of rows) {
    if (!r.worktree) continue;
    const key = real(r.worktree);
    if (!out.has(key)) out.set(key, { task: r.task, name: taskName({ name: r.name ?? '', title: r.title, branch: r.branch }), role: r.role, client: r.client, closed: r.closed_at !== null });
  }
  return out;
}

/** A task's worktrees, as real paths. */
export function taskWorktrees(db: DB, taskId: string): string[] {
  return [...new Set(all<{ worktree: string }>(db, 'SELECT worktree FROM participants WHERE task_id = ?', taskId).map((r) => r.worktree).filter(Boolean).map(real))];
}

// ---------------------------------------------------------------- the view

export interface TestRunView {
  pid: number;
  state: QueueRun['state'];
  /** The client of the task it maps to. */
  client: string | null;
  /** Its place among the waiting runs, from 1; null for the others. */
  position: number | null;
  task: string | null;
  taskName: string | null;
  role: string | null;
  /** The directory, with ~ for the home directory. */
  dir: string | null;
  commit: string | null;
  /** "full suite", "3 files named", "quick check"; with ", unit files only" when it has no end-to-end files. */
  kind: string;
  /** How long it has waited (waiting) or run (running, quick). */
  forMs: number | null;
  /** A run in progress: how long it waited first. */
  waitedMs: number | null;
  why: string | null;
  /** A run in progress: about how long it has left, from the usual time of recent runs of its size; negative past it. */
  leftMs: number | null;
  usualMs: number | null;
  first: Moved | null;
}

export interface TestQueueView {
  /** Running, then waiting in the order they go, then quick checks. */
  runs: TestRunView[];
  /** For a client's view: the runs of other clients' tasks, or of no task, as counts. */
  others: { running: number; waiting: number; quick: number } | null;
  /** "load 12.3 on 16 cores", from /proc/loadavg (the last minute); '' in the console's board, whose status bar shows the machine. */
  load: string;
  /** About how long a new full run would wait, from the end-to-end limit and recent runs; null when not known. */
  newWaitMs: number | null;
  /** Tasks whose next run goes first, with no run of theirs waiting yet. */
  pending: { task: string; taskName: string; by: string; at: number }[];
}

const tilde = (p: string) => {
  const h = homedir();
  return p === h || p.startsWith(`${h}/`) ? `~${p.slice(h.length)}` : p;
};

function kindText(r: QueueRun): string {
  const what = r.state === 'quick' ? 'quick check' : r.named ? `${r.named} file${r.named === 1 ? '' : 's'} named` : 'full suite';
  return r.e2e === false ? `${what}, unit files only` : r.state === 'quick' && r.e2e ? `${what}, with end-to-end files` : what;
}

/**
 * The queue as `callboard tests` and the console show it. With a client,
 * only runs of that client's tasks are listed; the rest are counted.
 */
export function testQueueView(db: DB, o: { client?: string | null; dir?: string; coarse?: boolean } = {}): TestQueueView {
  const now = nowMs();
  const files = readQueueFiles(o.dir ?? queueDir(), now);
  const tasks = worktreeTasks(db);
  const taskOf = (r: QueueRun) => (r.cwd ? tasks.get(r.cwd) ?? null : null);
  const fullCost = files.history.length ? (files.history.filter((h) => h.cost >= 8).at(-1)?.cost ?? 8) : 8;
  const usual = (r: QueueRun) => usualTook(files.history, r.cost ?? fullCost);

  const running = files.runs.filter((r) => r.state === 'running').sort((a, b) => (a.started ?? 0) - (b.started ?? 0));
  const waiting = inOrder(files.runs.filter((r) => r.state === 'waiting').map((r) => ({ ...r, arrived: r.arrived ?? 0 })), files.requests, now);
  const quick = files.runs.filter((r) => r.state === 'quick').sort((a, b) => (a.started ?? 0) - (b.started ?? 0));

  const view = (r: QueueRun, position: number | null): TestRunView => {
    const t = taskOf(r);
    const u = r.state === 'running' ? usual(r) : null;
    const since = r.state === 'waiting' ? r.arrived : r.started;
    const moved = r.state === 'waiting' ? firstFor({ ...r, arrived: r.arrived ?? 0 }, files.requests, now) : null;
    return {
      pid: r.pid, state: r.state, client: t?.client ?? null, position, task: t?.task ?? null, taskName: t?.name ?? null, role: t?.role ?? null, dir: r.cwd ? tilde(r.cwd) : null, commit: r.commit,
      kind: kindText(r), forMs: since ? now - since : null, waitedMs: r.state === 'running' && r.arrived && r.started ? r.started - r.arrived : null,
      why: r.why, leftMs: u !== null && r.started ? u - (now - r.started) : null, usualMs: u,
      first: moved ? { by: moved.by, at: moved.at, ...(moved.task ? { task: moved.task } : {}) } : r.first,
    };
  };
  const every = [...running.map((r) => view(r, null)), ...waiting.map((r, i) => view(r, i + 1)), ...quick.map((r) => view(r, null))];

  // A new full run waits on the end-to-end limit for the runs in progress with end-to-end files, and for each such waiter ahead of it.
  const limit = waiting.find((w) => w.e2eRuns)?.e2eRuns ?? DEFAULT_E2E_RUNS;
  const left = running.filter((r) => r.e2e !== false).map((r) => {
    const u = usual(r);
    return u === null || !r.started ? null : Math.max(0, u - (now - r.started));
  });
  // A waiter of a size no finished run had yet counts as a full run.
  const ahead = waiting.filter((w) => w.e2e !== false).map((w) => usual(w) ?? usualTook(files.history, fullCost));
  const newWaitMs = waitForNew(left, ahead, limit);

  const inView = (v: TestRunView) => !o.client || v.client === o.client;
  const shown = every.filter(inView);
  const hidden = every.filter((v) => !inView(v));
  const taskRow = (id: string) => all<{ name: string | null; title: string; branch: string; client: string }>(db,
    'SELECT t.name, t.title, t.branch, i.client FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.id = ?', id)[0];
  const pending = files.requests
    .filter((r) => r.task && !waiting.some((w) => firstFor(w, [r], now)))
    .map((r) => ({ r, t: taskRow(r.task!) }))
    .filter(({ t }) => !o.client || t?.client === o.client)
    .map(({ r, t }) => ({ task: r.task!, taskName: t ? taskName({ name: t.name ?? '', title: t.title, branch: t.branch }) : r.task!, by: r.by, at: r.at }));
  const [one] = loadavg();
  // The console's board is pushed only when it changes: to the minute, and without the load, it changes only when the queue does.
  const min = (ms: number | null) => (ms === null || !o.coarse ? ms : Math.round(ms / 60_000) * 60_000);
  return {
    runs: o.coarse ? shown.map((v) => ({ ...v, forMs: min(v.forMs), waitedMs: min(v.waitedMs), leftMs: min(v.leftMs) })) : shown,
    others: o.client ? { running: hidden.filter((v) => v.state === 'running').length, waiting: hidden.filter((v) => v.state === 'waiting').length, quick: hidden.filter((v) => v.state === 'quick').length } : null,
    load: o.coarse ? '' : `load ${(one ?? 0).toFixed(1)} on ${availableParallelism()} cores`,
    newWaitMs: min(newWaitMs),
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

export function movedText(m: Moved): string {
  return `moved first by ${byText(m.by)} ${agoText(m.at)}`;
}

/** The summary line: what runs, what waits, the load, and how long a new full run would wait. */
export function queueSummary(q: TestQueueView): string {
  const count = (s: TestRunView['state']) => q.runs.filter((r) => r.state === s).length;
  const others = q.others && q.others.running + q.others.waiting + q.others.quick
    ? `; other clients' runs or runs of no task: ${q.others.running} running, ${q.others.waiting} waiting${q.others.quick ? `, ${q.others.quick} quick` : ''}`
    : '';
  const wait = q.newWaitMs === null ? 'a new full run\'s wait is not known yet (no finished run of its size in the log)'
    : q.newWaitMs < 60_000 ? 'a new full run would start once the machine has room'
      : `a new full run would wait about ${spanText(q.newWaitMs)} for the end-to-end limit (CPU, disk, or memory can hold it longer)`;
  return `${count('running')} running, ${count('waiting')} waiting, ${plural(count('quick'), 'quick check')} outside the queue${others}. ${q.load[0]!.toUpperCase()}${q.load.slice(1)}; ${wait}.`;
}

export function testsText(q: TestQueueView): string {
  const out = [`Test queue: ${queueSummary(q)}`];
  const at = (v: TestRunView) => (v.commit ? ` at ${v.commit.slice(0, 10)}` : '');
  const running = q.runs.filter((r) => r.state === 'running');
  const waiting = q.runs.filter((r) => r.state === 'waiting');
  const quick = q.runs.filter((r) => r.state === 'quick');
  if (running.length) {
    out.push('', 'Running:');
    for (const v of running) out.push(`  pid ${v.pid}  ${runWho(v)}: ${v.kind}${at(v)}, ${runTime(v)}${v.first ? `; ${movedText(v.first)}` : ''}`);
  }
  if (waiting.length) {
    out.push('', 'Waiting, in the order they start:');
    for (const v of waiting) {
      out.push(`  ${v.position}. pid ${v.pid}  ${runWho(v)}: ${v.kind}${at(v)}, ${runTime(v)}${v.first ? `; ${movedText(v.first)}` : ''}`);
      out.push(`       ${v.why ? `why: ${v.why}` : 'why: not said yet (its first check comes within seconds)'}`);
    }
  }
  if (quick.length) {
    out.push('', 'Outside the queue (quick checks start at once):');
    for (const v of quick) out.push(`  pid ${v.pid}  ${runWho(v)}: ${v.kind}${at(v)}, ${runTime(v)}`);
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
  writeFileSync(`${file}.tmp`, JSON.stringify(body));
  renameSync(`${file}.tmp`, file);
}

/** What `tests first` names: a waiting run by pid, or a task. */
export type FirstTarget = { pid: number; task: string | null } | { task: string };

/** The task a pid's waiting run belongs to, for the delegation check; null when it maps to none. */
export function waitingRunTask(db: DB, pid: number, dir = queueDir()): { found: boolean; task: string | null } {
  const r = readQueueFiles(dir).runs.find((x) => x.pid === pid && x.state === 'waiting');
  if (!r) return { found: false, task: null };
  return { found: true, task: r.cwd ? worktreeTasks(db).get(r.cwd)?.task ?? null : null };
}

/**
 * Moves a waiting run (by pid), or a task's next run, to the head of the
 * queue, as `by` asked; with undo, takes the request back. A task with a
 * run waiting moves that run (its first, in the queue's order); a task with
 * none moves the next run in one of its worktrees. Returns what it did.
 */
export function moveFirst(db: DB, ref: string, by: string, o: { undo?: boolean; dir?: string } = {}): string {
  const dir = o.dir ?? queueDir();
  const now = nowMs();
  const files = readQueueFiles(dir, now);
  const waiting = inOrder(files.runs.filter((r) => r.state === 'waiting').map((r) => ({ ...r, arrived: r.arrived ?? 0 })), files.requests, now);
  const older = (r: QueueRun) => `pid ${r.pid} was started by an older test runner, which does not read the order; it waits in arrival order`;
  if (/^\d+$/.test(ref)) {
    const pid = Number(ref);
    const r = waiting.find((x) => x.pid === pid);
    if (o.undo) {
      const had = files.requests.some((x) => x.pid === pid);
      rmSync(requestFile(dir, `pid-${pid}`), { force: true });
      return had ? `pid ${pid} goes back to its place by arrival` : `pid ${pid} was not moved first; nothing to undo`;
    }
    if (!r) {
      const run = files.runs.find((x) => x.pid === pid);
      throw new Error(run ? `pid ${pid} is ${run.state === 'quick' ? 'a quick check, which never waits in the queue' : 'already running'}` : `no test run with pid ${pid} is waiting; callboard tests lists those that are`);
    }
    if (r.format < ORDER_FORMAT) throw new Error(older(r));
    writeRequest(dir, `pid-${pid}`, { at: now, by });
    return `pid ${pid} moved to the head of the test queue; it starts once the machine has room`;
  }
  const task = one(db, ref);
  const dirs = taskWorktrees(db, task);
  if (o.undo) {
    const mine = files.requests.filter((x) => x.task === task || (x.pid !== undefined && waiting.some((w) => w.pid === x.pid && w.cwd && dirs.includes(w.cwd))));
    for (const x of mine) rmSync(requestFile(dir, x.key), { force: true });
    return mine.length ? `${task}'s runs go back to their places by arrival` : `${task} has no run moved first; nothing to undo`;
  }
  if (!dirs.length) throw new Error(`${task} has no worktree yet, so no test run can be told apart as its own`);
  const w = waiting.find((x) => x.cwd && dirs.includes(x.cwd));
  if (w) {
    if (w.format < ORDER_FORMAT) throw new Error(older(w));
    writeRequest(dir, `pid-${w.pid}`, { at: now, by });
    return `${task}'s waiting run (pid ${w.pid}) moved to the head of the test queue; it starts once the machine has room`;
  }
  writeRequest(dir, `task-${task}`, { at: now, by, task, dirs });
  return `${task}'s next test run goes to the head of the queue when it starts waiting (within ${spanText(24 * 3600_000)}); it still waits for room on the machine`;
}

function one(db: DB, ref: string): string {
  const t = all<{ id: string }>(db, 'SELECT id FROM tasks WHERE id = ?', ref)[0];
  if (!t) throw new Error(`no task ${ref}, and not a pid: name a task by its ID, or a waiting run by its pid (callboard tests lists them)`);
  return t.id;
}
