// Calls to GitHub made while holding the tick lock. A pass delivers every
// workspace's work, so it may not wait on GitHub for long: each call runs as
// a child of its own, detached, and the holder waits for it only while its
// budget lasts (GITHUB_WAIT_MS for all its calls together). An answer that
// comes later is read by a later pass, from files the child leaves.
//
// A call is a row in github_calls, committed before its child starts, and a
// directory, <home>/github/<id>/: pid, out, err, and, last, status, moved
// into place whole. So a watcher that dies mid-call loses nothing: the child
// goes on, and the next watcher reads its answer.
//
// A read not yet answered throws GithubPending. A step of several reads
// (githubStep) runs again from its top in a later pass, and is given the
// answers already in. Code that turns a failed read into a default must let
// GithubPending through (letPending): "not answered yet" is no answer.
//
// A write is settled by the step that asked for it (publish.ts,
// briefingpost.ts, schedule.ts, cirun.ts), by what its row says it was for. A task has
// at most one at a time.
//
// Outside githubBudget (a command that holds no lock), a read runs as an
// ordinary synchronous call, and a write is waited for.
import { type ChildProcess, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type DB, now, tx } from './db.ts';
import { insideTestRoot, nowMs } from './clock.ts';
import { callboardHome } from './paths.ts';
import { crashPoint } from './faults.ts';
import { execFileSync } from './spawn.ts';
import { unreachable } from './core/ghwrites.ts';
import { progress } from './ticklock.ts';
import { readsForward } from './outage.ts';
import { all, one, run } from './store.ts';

/** How long one hold of the tick lock waits for GitHub, for all its calls together. */
const GITHUB_WAIT_MS = 3000;
/** The most reads in flight at once. */
const READS_AT_ONCE = 8;
/** How long a call may take before a pass ends it. */
export const READ_LIMIT_MS = 60_000;
export const WRITE_LIMIT_MS = 120_000;
/** A call with no pid on file this long after it was recorded never started: its pass died first. */
const START_MS = 10_000;
/** An answer nothing took in this long belongs to a step that will not run again. */
const UNREAD_MS = 60 * 60_000;

const GONE = 'ended before it answered';

/** A read GitHub has not answered yet: whatever needs it goes on in a later pass. */
export class GithubPending extends Error {
  constructor(what: string) {
    super(`GitHub has not answered yet: ${what}`);
    this.name = 'GithubPending';
  }
}

/** A read that ended with no answer (its time ran out, or GitHub could not be reached), which a step asks again in a later pass: githubStep keeps its other answers, not that one. */
export class GithubUnanswered extends GithubPending {}

/** Whether a read that threw this got no answer, rather than an error of GitHub's or git's own. */
export const gotNoAnswer = (e: unknown): boolean => e instanceof Error && (unreachable(e.message) !== null || e.message.endsWith(GONE));

/** For a catch that falls back to a default when a read fails: an unanswered one is not a failure. */
export function letPending(e: unknown): void {
  if (e instanceof GithubPending) throw e;
}

export type WriteStep = 'push' | 'draft' | 'open' | 'body' | 'ready' | 'retarget' | 'comment' | 'merge' | 'dispatch' | 'cancel';

export interface CallRow {
  id: number;
  key: string;
  task_id: string | null;
  /** What a write does; null for a read. */
  step: WriteStep | null;
  /** What it is, in words: "polling PR #12". */
  what: string;
  /** What a write was for, as its step recorded it. */
  ctx_json: string | null;
  started_at: string;
}

/**
 * How a call ended: with an exit status; ended by Callboard at its limit; or
 * gone, its process ended without leaving a status.
 */
export interface Ended {
  how: 'exited' | 'limit' | 'gone';
  code: number | null;
  out: string;
  err: string;
}

interface Budget {
  db: DB;
  /** What is left of the wait, in milliseconds of real time. */
  left: number;
  step: { key: string; what: string; task: string | null } | null;
}

let budget: Budget | null = null;

function waitBudget(): number {
  const set = process.env['CALLBOARD_GITHUB_WAIT_MS'];
  return set && insideTestRoot(callboardHome()) ? Number(set) : GITHUB_WAIT_MS;
}

/** Runs fn, which holds the tick lock, with one budget for every wait on GitHub in it. */
export function githubBudget<T>(db: DB, fn: () => T): T {
  if (budget) return fn();
  budget = { db, left: waitBudget(), step: null };
  try {
    sweepCalls(db);
    return fn();
  } finally {
    budget = null;
  }
}

/**
 * Runs a step whose reads belong together: until it ends, its answers are
 * kept, so that when one is not in yet, the step can run again from its top
 * in a later pass. Outside a budget it just runs.
 */
export function githubStep<T>(key: string, o: { what: string; task?: string }, fn: () => T): T {
  const b = budget;
  if (!b) return fn();
  const before = b.step;
  b.step = { key, what: o.what, task: o.task ?? null };
  const clear = (which: (r: CallRow) => boolean = () => true) => {
    for (const r of all<CallRow>(b.db, 'SELECT * FROM github_calls WHERE step IS NULL AND substr(key, 1, ?) = ?', key.length + 1, `${key}|`)) if (which(r)) dropCall(b.db, r);
  };
  try {
    const v = fn();
    clear();
    return v;
  } catch (e) {
    if (!(e instanceof GithubPending)) clear();
    else if (e instanceof GithubUnanswered) {
      clear((r) => {
        const end = endOf(r);
        return !!end && end.code !== 0;
      });
    }
    throw e;
  } finally {
    b.step = before;
  }
}

const dirOf = (id: number) => join(callboardHome(), 'github', String(id));

/** Forgets a call and its files. */
export function dropCall(db: DB, r: CallRow): void {
  run(db, 'DELETE FROM github_calls WHERE id = ?', r.id);
  rmSync(dirOf(r.id), { recursive: true, force: true });
}

const text = (path: string) => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
};

/** The pid the call's wrapper wrote as it started, or 0 before it has. */
const pidOf = (id: number) => Number(text(join(dirOf(id), 'pid')).trim()) || 0;

let proc = '/proc';

/** For tests: where processes are read (a directory without them stands for a system that has no /proc); null for /proc. */
export function useProcDir(dir: string | null): void {
  proc = dir ?? '/proc';
}

/** Names the call in the environment of every process it starts, so that gh or git is known for its own when the wrapper is gone. */
const MARK = 'CALLBOARD_GITHUB_CALL';

/** Whether the call's wrapper runs: a live process with its pid, started for its directory, and not a later one given its number. */
function wrapperRuns(id: number, pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  return !existsSync(join(proc, 'self', 'cmdline')) || text(join(proc, String(pid), 'cmdline')).split('\0').includes(dirOf(id));
}

/** Whether a process can be told for a call's own here (MARK). */
const canTell = () => existsSync(join(proc, 'self', 'environ'));

/**
 * The live processes the call started. own: each shown to be its own (the
 * wrapper alone may have died, while the gh it ran goes on to write).
 * unread: whether one more in the wrapper's session has no environment to
 * read. It may be the call's, in the midst of its exec, or, the session's
 * number used again, another job's that was started with none (env -i), so it
 * is never signalled.
 */
function processesOfCall(id: number, wrapper: number): { own: number[]; unread: boolean } {
  const own: number[] = [];
  let unread = false;
  for (const p of readdirSync(proc)) {
    if (!/^\d+$/.test(p)) continue;
    let environ: string;
    try {
      environ = readFileSync(join(proc, p, 'environ'), 'utf8');
    } catch {
      continue; // gone, or another user's
    }
    if (environ.split('\0').includes(`${MARK}=${dirOf(id)}`)) own.push(Number(p));
    else if (environ === '' && wrapper) {
      // After the name in parentheses: state, parent, group, session. An ended process not reaped yet has no environment either.
      const stat = text(join(proc, p, 'stat'));
      const [state, , , session] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      if (Number(session) === wrapper && !/^[ZX]/.test(state!)) unread = true;
    }
  }
  return { own, unread };
}

/** How often one pass looks again for what a call it ends started meanwhile; the next pass goes on. */
const END_LOOKS = 20;

/** Whether some process group has the number the call's had: where processes cannot be read, it may be the call's or, its number used again, any other job's. */
function groupInUse(pid: number): boolean {
  if (!(pid > 0)) return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch (e) {
    // It exists, and is someone else's to signal.
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

const overLimit = (r: CallRow, at = nowMs()) => at - Date.parse(r.started_at) >= (r.step ? WRITE_LIMIT_MS : READ_LIMIT_MS);

/**
 * The task's write that is past its limit and cannot be told ended or not,
 * and where it may still run: processes cannot be read here, and a process
 * group with its number exists; or they can, none is shown to be its own, and
 * one in its session has had no environment to read for longer than an exec
 * takes (the file unread). Callboard never signals it, since it may be
 * another job's, and publishes nothing else for the task until it is gone or
 * the developer says it is (sayGone).
 */
export function unsureWrite(db: DB, taskId: string): { r: CallRow; where: 'as process group' | 'in session'; number: number } | null {
  const r = writeOf(db, taskId);
  if (!r || exited(r.id) || existsSync(join(dirOf(r.id), 'gone')) || !overLimit(r)) return null;
  const number = pidOf(r.id);
  if (!canTell()) return groupInUse(number) ? { r, where: 'as process group', number } : null;
  if (!existsSync(join(dirOf(r.id), 'unread'))) return null;
  const left = processesOfCall(r.id, number);
  return !left.own.length && left.unread ? { r, where: 'in session', number } : null;
}

/** callboard pr retry: the developer looked, and the write unsureWrite names does not run. Whether there was one. */
export function sayGone(db: DB, taskId: string): boolean {
  const u = unsureWrite(db, taskId);
  if (u) writeFileSync(join(dirOf(u.r.id), 'gone'), '');
  return !!u;
}

function exited(id: number): Ended | null {
  const status = text(join(dirOf(id), 'status')).trim();
  return status === '' ? null : { how: 'exited', code: Number(status), out: text(join(dirOf(id), 'out')), err: text(join(dirOf(id), 'err')) };
}

/**
 * How the call ended, or null while any process of it runs: until the last
 * has gone, a write may still reach GitHub, so nothing is made of it. One
 * past its limit is stopped here, and has ended once it is gone. Only a
 * process shown to be the call's own is ever signalled. at is the time now.
 */
export function endOf(r: CallRow, at = nowMs()): Ended | null {
  const done = exited(r.id);
  if (done) return done;
  const age = at - Date.parse(r.started_at);
  // Read once: written between two looks, it would name a call that has just started as one that is gone.
  const pid = pidOf(r.id);
  const over = overLimit(r, at);
  if (!over && (pid ? wrapperRuns(r.id, pid) : age >= 0 && age < START_MS)) return null;
  const file = (name: string) => join(dirOf(r.id), name);
  // It may have left its status between the two looks.
  const ended = (how: 'limit' | 'gone'): Ended => exited(r.id) ?? { how, code: null, out: text(file('out')), err: text(file('err')) };
  if (!canTell()) {
    if (existsSync(file('gone')) || !groupInUse(pid)) return ended('gone');
    // A read left running does no harm; a write may still land, so it holds the task (unsureWrite).
    return over && !r.step ? ended('limit') : null;
  }
  let left = processesOfCall(r.id, pid);
  // One not shown to be the call's holds a write until the developer says the write is gone (unsureWrite), and a read, which does no harm, to its limit.
  if (!left.own.length && (!left.unread || existsSync(file('gone')) || (over && !r.step))) return ended(existsSync(file('limit')) || (over && !r.step) ? 'limit' : 'gone');
  if (over && (left.own.length || !existsSync(file('unread')))) {
    // On file first: whoever finds it gone knows why.
    if (left.own.length) writeFileSync(file('limit'), '');
    // Until a look shows none that is new: one of them may have started another after the look that found it.
    const sent = new Set<number>();
    for (let looks = 0; looks < END_LOOKS; looks++) {
      const more = left.own.filter((p) => !sent.has(p));
      if (!more.length && !left.unread) break;
      for (const p of more) {
        sent.add(p);
        try {
          process.kill(p, 'SIGKILL');
        } catch {
          /* it has just ended */
        }
      }
      left = processesOfCall(r.id, pid);
    }
    // No exec takes that many looks.
    if (!left.own.length && left.unread) writeFileSync(file('unread'), '');
  }
  return null;
}

/** Ends reads past their limit, and forgets answers no step came back for. */
function sweepCalls(db: DB): void {
  for (const r of all<CallRow>(db, 'SELECT * FROM github_calls WHERE step IS NULL')) {
    if (endOf(r) && nowMs() - Date.parse(r.started_at) > UNREAD_MS) dropCall(db, r);
  }
}

/** Writes its pid, runs the command given after its directory, and leaves the status last, whole. */
const WRAPPER = 'echo $$ >"$0/pid"; "$@" >"$0/out" 2>"$0/err" </dev/null; echo $? >"$0/status.tmp"; mv "$0/status.tmp" "$0/status"';

export interface Command {
  file: string;
  args: string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

/** A command's exit status and output. */
export interface Answer {
  status: number;
  out: string;
  err: string;
}

type Answering = (c: Command, dir: string | null) => Answer | 'later' | null;

let answering: Answering | null = null;
let waiting: ((ms: number) => void) | null = null;

/**
 * For tests: answers a call instead of the process it would start, or, with
 * null, leaves it to that process; null for none. 'later' leaves the call
 * open, as a process that has not ended does: the test writes the answer in
 * dir, the call's directory, as the wrapper would. dir is null for a read
 * that is waited for outside a budget, which has none. wait takes the place
 * of each wait for an open call, so that it takes no real time.
 */
export function useAnswers(answer: Answering | null, wait: ((ms: number) => void) | null = null): void {
  answering = answer;
  waiting = wait;
}

function record(db: DB, r: Omit<CallRow, 'id' | 'started_at'>): CallRow {
  const id = run(db, 'INSERT INTO github_calls (key, task_id, step, what, ctx_json, started_at) VALUES (?, ?, ?, ?, ?, ?)', r.key, r.task_id, r.step, r.what, r.ctx_json, now()).lastId;
  // A directory here is a call's from before the database was replaced.
  rmSync(dirOf(id), { recursive: true, force: true });
  mkdirSync(dirOf(id), { recursive: true, mode: 0o700 });
  return one<CallRow>(db, 'SELECT * FROM github_calls WHERE id = ?', id)!;
}

function start(r: CallRow, c: Command): void {
  const given = answering?.(c, dirOf(r.id));
  if (given === 'later') return;
  if (given) {
    // As the wrapper leaves them, for the same code to settle.
    writeFileSync(join(dirOf(r.id), 'out'), given.out);
    writeFileSync(join(dirOf(r.id), 'err'), given.err);
    writeFileSync(join(dirOf(r.id), 'status'), `${given.status}\n`);
    return;
  }
  const child: ChildProcess = spawn('/bin/sh', ['-c', WRAPPER, dirOf(r.id), c.file, ...c.args], { cwd: c.cwd, env: { ...(c.env ?? process.env), [MARK]: dirOf(r.id) }, detached: true, stdio: 'ignore' });
  // No process (its directory is gone, say): its status says so, as a shell's would.
  child.on('error', () => {});
  if (child.pid === undefined) {
    writeFileSync(join(dirOf(r.id), 'err'), `could not start ${c.file}${c.cwd ? ` in ${c.cwd}` : ''}\n`);
    writeFileSync(join(dirOf(r.id), 'status'), '126\n');
  }
  child.unref();
}

const cell = new Int32Array(new SharedArrayBuffer(4));

/** Waits, in real time and within the budget, for a call this holder of the lock just started. */
function awaitCall(r: CallRow): Ended | null {
  const began = performance.now();
  let slept = 0;
  const waitedFor = () => (waiting ? slept : performance.now() - began);
  // Read once, not at every look: the simulator's clock moves at each reading, and real time may not decide how far.
  // Within a budget, the budget alone ends the wait, and a later pass judges the call by its limit.
  const at = nowMs();
  const most = budget ? Math.max(0, budget.left) : Infinity;
  if (most > 0) progress('waiting for GitHub', r.what);
  try {
    for (let pause = 2; ; pause = Math.min(pause * 1.5, 50)) {
      const waited = waitedFor();
      const end = endOf(r, budget ? at : at + waited);
      const left = most - waited;
      if (end || left <= 0) return end;
      const ms = Math.min(pause, left);
      if (waiting) waiting(ms);
      else Atomics.wait(cell, 0, 0, ms);
      slept += ms;
    }
  } finally {
    if (budget) budget.left -= waitedFor();
  }
}

/** The first line a command printed about its failure. */
export const firstLine = (s: string) => s.split('\n').map((l) => l.trim()).find(Boolean);

function limitText(file: string, ms: number): string {
  return `${file} did not answer in ${ms / 1000} seconds`;
}

/**
 * Runs a read-only gh or git command and returns its output; throws with the
 * command's own first line of error, or GithubPending when a holder of the
 * tick lock has waited long enough.
 */
export function githubRead(c: Command & { limitMs?: number }): string {
  if (!budget) return readNow(c);
  const { db, step } = budget;
  const what = step?.what ?? `${c.file} ${c.args.slice(0, 2).join(' ')}`;
  const key = `${step?.key ?? 'call'}|${createHash('sha256').update(JSON.stringify([c.file, c.args, c.cwd ?? ''])).digest('hex').slice(0, 24)}`;
  let r = one<CallRow>(db, 'SELECT * FROM github_calls WHERE key = ?', key);
  let end = r ? endOf(r) : null;
  if (!r) {
    const running = all<CallRow>(db, 'SELECT * FROM github_calls WHERE step IS NULL').filter((x) => !endOf(x)).length;
    if (running >= READS_AT_ONCE) throw new GithubPending(what);
    r = record(db, { key, task_id: step?.task ?? null, step: null, what, ctx_json: null });
    start(r, c);
    end = awaitCall(r);
  }
  if (!end) throw new GithubPending(what);
  // A step keeps its answers until it ends; a call of its own is done with.
  if (!step) dropCall(db, r);
  if (end.code === 0) return end.out;
  if (end.code === 127) throw new Error(`${c.file} is not installed or not on PATH`);
  if (end.how === 'limit') throw new Error(limitText(c.file, READ_LIMIT_MS));
  if (end.how === 'gone') throw new Error(`${c.file} ${GONE}`);
  throw new Error(firstLine(end.err) ?? `${c.file} exited with status ${end.code}`);
}

function readNow(c: Command & { limitMs?: number }): string {
  const given = answering?.(c, null);
  if (given === 'later') throw new Error(limitText(c.file, c.limitMs ?? 20_000));
  if (given?.status === 0) return given.out;
  if (given) throw new Error(firstLine(given.err) ?? `Command failed: ${[c.file, ...c.args].join(' ')}`);
  const limitMs = c.limitMs ?? 20_000;
  try {
    return execFileSync(c.file, c.args, { cwd: c.cwd, env: c.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: limitMs, maxBuffer: 64 * 1024 * 1024 });
  } catch (e) {
    const err = e as { code?: string; stderr?: string; message: string };
    if (err.code === 'ENOENT') throw new Error(`${c.file} is not installed or not on PATH`);
    // Whatever it printed until then is no answer (gotNoAnswer).
    if (err.code === 'ETIMEDOUT') throw new Error(limitText(c.file, limitMs));
    throw new Error(firstLine(err.stderr ?? '') ?? err.message.split('\n')[0] ?? `${c.file} failed`);
  }
}

/** The task's write that is not settled yet, or undefined: until it is, nothing else is published for the task. */
export function writeOf(db: DB, taskId: string): CallRow | undefined {
  return one<CallRow>(db, 'SELECT * FROM github_calls WHERE step IS NOT NULL AND task_id = ?', taskId);
}

/**
 * Starts a task's write and waits for it within the budget. ctx is what it
 * is for, which settles it whenever its answer comes, and whatever the task
 * wants by then. files are put in its directory, for its command to read.
 */
export function startWrite(db: DB, w: { task: string; step: WriteStep; what: string; ctx: unknown; command: (dir: string) => Command; files?: Record<string, string> }): void {
  const r = record(db, { key: `write|${w.task}`, task_id: w.task, step: w.step, what: w.what, ctx_json: JSON.stringify(w.ctx) });
  for (const [name, body] of Object.entries(w.files ?? {})) writeFileSync(join(dirOf(r.id), name), body);
  start(r, w.command(dirOf(r.id)));
  crashPoint('after-write-start', w.step);
  awaitCall(r);
}

/** A file the write's child left, or null. */
export function writeFile(r: CallRow, name: string): string | null {
  const path = join(dirOf(r.id), name);
  return existsSync(path) ? readFileSync(path, 'utf8') : null;
}

/**
 * Settles the writes of these steps that ended, of one task or of every
 * task, open or closed. settle records the outcome; the call is forgotten in
 * the same transaction (finish). One whose settling waits on a read is
 * settled in a later pass.
 */
export function settleWrites(db: DB, steps: readonly WriteStep[], taskId: string | null, settle: (r: CallRow, end: Ended, finish: (fn: () => void) => void) => void): void {
  for (const r of all<CallRow>(db, 'SELECT * FROM github_calls WHERE step IS NOT NULL AND (? IS NULL OR task_id = ?) ORDER BY id', taskId, taskId)) {
    if (!steps.includes(r.step!)) continue;
    const end = endOf(r);
    if (!end) continue;
    const finish = (fn: () => void) => {
      tx(db, () => {
        fn();
        // A push may have gone to a path on this machine: its own settling knows (publish.ts).
        if (end.code === 0 && r.step !== 'push') readsForward(db, r.task_id);
        run(db, 'DELETE FROM github_calls WHERE id = ?', r.id);
      });
      rmSync(dirOf(r.id), { recursive: true, force: true });
    };
    try {
      githubStep(`settle:${r.id}`, { what: r.what, task: r.task_id ?? undefined }, () => settle(r, end, finish));
    } catch (e) {
      if (!(e instanceof GithubPending)) throw e;
    }
  }
}

/** Why a write that did not end well failed, in gh's or git's own words where it left any. */
export function writeError(file: string, end: Ended): string {
  if (end.how === 'limit') return limitText(file, WRITE_LIMIT_MS);
  if (end.how === 'gone') return `${file} ended before it answered, so whether GitHub took it is not known`;
  if (end.code === 127) return `${file} is not installed or not on PATH`;
  return firstLine(end.err) ?? `${file} exited with status ${end.code}`;
}
