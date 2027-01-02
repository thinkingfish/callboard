// The console's workers: threads that do its slow reads, so the thread that
// serves its requests never waits on one. A board build runs git, tmux, and
// gh synchronously, deep in code the watcher's pass shares, and took 10 to
// 21 s on a busy machine; on the serving thread that froze the page, the
// usage pane, and every action, and left finished children unreaped.
//
// The console (src/console.ts) keeps one worker per role: `board` runs
// buildBoard unchanged, `usage` the usage pane's pivot. Each has a read-only
// connection of its own to the database. The main thread asks with call()
// and gets the answer as a message; it never waits on one synchronously.
//
// Pull requests stay on the main thread, whose event loop runs gh: a board
// job carries a copy of the console's pull request cache, and its answer
// names the sections the build found missing or stale, for the main thread
// to fetch.
//
// Tests hold a worker at a gate (CALLBOARD_TEST_WORKER_GATE=<dir>, honored
// only for a home inside a test run): each job waits until <dir>/<role>
// exists, with <dir>/<role>.waiting there while it waits, and adds a line
// to <dir>/<role>.passed as it goes on. A worker that finds
// <dir>/<role>.exit while it waits removes it and exits, as a crash would.
// While <dir>/<role>.held exists, a job that has its answer waits before
// it sends it, with <dir>/<role>.held.waiting there.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { appendFileSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type DB, getSetting, openDbReadOnly } from './db.ts';
import { dbPath } from './paths.ts';
import { TMUX_SERVER_SETTING, adapterNow } from './adapters/tmux.ts';
import { sessionsStarted } from './store.ts';
import { type PrEntry, type PrSource, type RepoPrs, buildBoard, readPrs } from './board.ts';
import { type UsageQuery, type UsageReport, usageReport } from './usage.ts';
import { insideTestRoot, nowMs } from './clock.ts';
import { workerArgs } from './copies.ts';
import type { Ctx } from './engine.ts';

export const WORKER_GATE = 'CALLBOARD_TEST_WORKER_GATE';

export type WorkerRole = 'board' | 'usage';

/** The console's pull request cache, as a board job carries it. */
export interface PrSnapshot {
  ghMissing: boolean;
  entries: [string, PrEntry][];
}

/** A pull request section a build found missing or stale: the main thread fetches it. */
export interface PrWant {
  remote: string;
  repo: string;
  section: keyof RepoPrs;
}

export type Job =
  | { kind: 'board'; client: string | null; prs: PrSnapshot }
  | { kind: 'usage'; query: UsageQuery };

/** A built board: its JSON, the same without its time (to tell whether anything changed), and the sections to fetch. */
export interface BoardDone {
  json: string;
  same: string;
  wants: PrWant[];
}

export type Answer<J extends Job> = J extends { kind: 'board' } ? BoardDone : UsageReport;

/** The key a pull request section is cached under, on both threads. */
export const prKey = (remote: string, section: keyof RepoPrs) => `${remote}\t${section}`;

/** A call that did not answer by its deadline. The worker was stopped, and the next call starts another. */
export class WorkerTimeout extends Error {}

export interface Helper {
  /** Runs a job in the worker, starting one if none runs. Rejects if the worker stops, or with WorkerTimeout once nowMs() passes deadline (checked by expire). */
  call<J extends Job>(job: J, deadline?: number): Promise<Answer<J>>;
  /** Rejects the calls past their deadline, and stops the worker that holds them. The console calls it every second. */
  expire(): void;
  close(): Promise<void>;
}

interface Pending {
  ok: (v: never) => void;
  fail: (e: Error) => void;
  deadline: number | null;
}

/**
 * The main thread's side of one role's worker. onStop hears why a worker
 * stopped that nobody stopped on purpose; the next call starts another.
 */
export function helper(role: WorkerRole, onStop: (reason: string) => void): Helper {
  let w: Worker | null = null;
  let seq = 0;
  let closed = false;
  const pending = new Map<number, Pending>();

  const failAll = (e: Error) => {
    const all = [...pending.values()];
    pending.clear();
    for (const p of all) p.fail(e);
  };
  const stopped = (me: Worker, reason: string) => {
    if (w !== me) return;
    w = null;
    failAll(new Error(`the console's ${role} worker stopped: ${reason}`));
    if (!closed) onStop(reason);
  };
  const start = (): Worker => {
    const me = new Worker(new URL(import.meta.url), { workerData: { role, db: dbPath() }, execArgv: workerArgs() });
    // The server keeps the console running; a worker never does by itself.
    me.unref();
    me.on('message', (m: { id: number; ok: boolean; value?: unknown; error?: string }) => {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.ok) p.ok(m.value as never);
      else p.fail(new Error(m.error ?? 'failed'));
    });
    me.on('error', (e) => stopped(me, e.message.split('\n')[0] ?? 'it failed'));
    me.on('exit', (code) => stopped(me, `it exited with code ${code}`));
    return me;
  };

  return {
    call: <J extends Job>(job: J, deadline?: number) => new Promise<Answer<J>>((ok, fail) => {
      if (closed) return fail(new Error('the console is closing'));
      w ??= start();
      const id = ++seq;
      pending.set(id, { ok: ok as (v: never) => void, fail, deadline: deadline ?? null });
      w.postMessage({ id, job });
    }),
    expire: () => {
      const now = nowMs();
      const late = [...pending].filter(([, p]) => p.deadline !== null && now > p.deadline);
      if (!late.length || !w) return;
      for (const [id, p] of late) {
        pending.delete(id);
        p.fail(new WorkerTimeout(`the ${role} worker did not answer in time`));
      }
      // A synchronous read cannot be interrupted; stopping the worker frees the next call from waiting behind it.
      const me = w;
      w = null;
      failAll(new Error(`the console's ${role} worker was stopped: a read before this one took too long`));
      void me.terminate();
    },
    close: async () => {
      closed = true;
      const me = w;
      w = null;
      failAll(new Error('the console is closing'));
      if (me) await me.terminate();
    },
  };
}

// ---------------------------------------------------------- the worker

/** Waits at the test gate of this role, if a test set one; exits once if the test asked for a crash. */
function gate(role: WorkerRole): void {
  const dir = process.env[WORKER_GATE];
  const home = process.env['CALLBOARD_HOME'] ?? '';
  if (!dir || !home || !insideTestRoot(home)) return;
  const at = (name: string) => join(dir, name);
  const sleep = new Int32Array(new SharedArrayBuffer(4));
  while (!existsSync(at(role))) {
    if (existsSync(at(`${role}.exit`))) {
      rmSync(at(`${role}.exit`), { force: true });
      rmSync(at(`${role}.waiting`), { force: true });
      process.exit(3);
    }
    writeFileSync(at(`${role}.waiting`), '');
    Atomics.wait(sleep, 0, 0, 50);
  }
  rmSync(at(`${role}.waiting`), { force: true });
  appendFileSync(at(`${role}.passed`), 'passed\n');
}

/** Waits while the test holds this role's answers (<dir>/<role>.held), if a test set a gate. */
function hold(role: WorkerRole): void {
  const dir = process.env[WORKER_GATE];
  const home = process.env['CALLBOARD_HOME'] ?? '';
  if (!dir || !home || !insideTestRoot(home)) return;
  const sleep = new Int32Array(new SharedArrayBuffer(4));
  while (existsSync(join(dir, `${role}.held`))) {
    writeFileSync(join(dir, `${role}.held.waiting`), '');
    Atomics.wait(sleep, 0, 0, 50);
  }
  rmSync(join(dir, `${role}.held.waiting`), { force: true });
}

/**
 * Runs fn in one read transaction: every read sees the database as it was at
 * the first, so a pass committing between two of a board's reads (attention,
 * then the sessions) cannot make a board that is half before it and half
 * after. Ended whether fn returns or throws.
 */
export function inSnapshot<T>(db: DB, fn: () => T): T {
  db.exec('BEGIN');
  try {
    return fn();
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
  }
}

function buildIn(c: Ctx, client: string | null, prs: PrSnapshot): BoardDone {
  const cache = new Map(prs.entries);
  const wants = new Map<string, PrWant>();
  const src: PrSource = {
    ghMissing: prs.ghMissing,
    entry: (remote, section) => cache.get(prKey(remote, section)),
    fetch: (remote, repo, section) => {
      const key = prKey(remote, section);
      wants.set(key, { remote, repo, section });
      // The rest of this build sees it as being fetched, as the main thread's cache would.
      const e = cache.get(key);
      cache.set(key, e ? { ...e, busy: true } : { at: 0, rows: null, more: [], error: null, busy: true });
    },
  };
  const b = buildBoard(c, { client: client ?? undefined, prs: (remote, tasks) => readPrs(src, remote, tasks) });
  return { json: JSON.stringify(b), same: JSON.stringify({ ...b, at: '' }), wants: [...wants.values()] };
}

function serve(role: WorkerRole, path: string): void {
  const db = openDbReadOnly(path);
  const adapter = adapterNow(() => getSetting(db, TMUX_SERVER_SETTING, ''), () => sessionsStarted(db));
  const c: Ctx = {
    db,
    get adapter() {
      return adapter();
    },
    out: () => {},
  };
  parentPort!.on('message', (m: { id: number; job: Job }) => {
    try {
      gate(role);
      const job = m.job;
      const value = inSnapshot(db, () => (job.kind === 'board' ? buildIn(c, job.client, job.prs) : usageReport(db, job.query)));
      hold(role);
      parentPort!.postMessage({ id: m.id, ok: true, value });
    } catch (e) {
      parentPort!.postMessage({ id: m.id, ok: false, error: (e as Error).message.split('\n')[0] || 'failed' });
    }
  });
}

if (!isMainThread && workerData && typeof (workerData as { role?: unknown }).role === 'string') {
  const d = workerData as { role: WorkerRole; db: string };
  serve(d.role, d.db);
}
