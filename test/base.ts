// What tests share that needs nothing of Callboard's own: the repository's
// root, temp directories and their cleanup, waits, and fake /proc files.
// test/helpers.ts exports it all again, beside what runs Callboard, which
// loads every module of it; a test of the test tools imports this file
// instead, so what it loads, and so which changes it runs for (the sets
// apart in check-scope.json), stays the test tools' own.
// Its name does not end in .test.ts, so the suite does not run it.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { after, beforeEach } from 'node:test';
import { availableParallelism, loadavg } from 'node:os';
import { join, resolve } from 'node:path';
import { offline } from './offline.ts';
import { ownRoot } from './place.ts';
import './real-home.ts';

export const ROOT = resolve(import.meta.dirname, '..');

/**
 * The identity of a session Callboard launched (an agent running these
 * tests). Code under test that runs in the test process reads it too, and an
 * agent's views are scoped to its own workspace, so it goes: the suite behaves
 * the same from an agent session as from the developer's shell.
 */
export const IDENTITY = ['CALLBOARD_PARTICIPANT', 'CALLBOARD_TASK', 'CALLBOARD_LAUNCH'] as const;
for (const k of IDENTITY) delete process.env[k];
// No test reaches the network, also in a file run without the runner. Set here, it reaches every environment setup makes.
offline(process.env);

/** A /proc/meminfo with the fields Callboard reads, sizes in GiB. */
export function meminfo(m: { available: number; total?: number; swapTotal?: number; swapFree?: number }): string {
  const kb = (g: number) => `${Math.round(g * 1024 * 1024)} kB`;
  return [
    `MemTotal:       ${kb(m.total ?? 32)}`, `MemFree:        ${kb(1)}`, `MemAvailable:   ${kb(m.available)}`,
    `SwapTotal:      ${kb(m.swapTotal ?? 4)}`, `SwapFree:       ${kb(m.swapFree ?? m.swapTotal ?? 4)}`, '',
  ].join('\n');
}

export function pressureFile(some: number): string {
  return `some avg10=${some.toFixed(2)} avg60=0.00 avg300=0.00 total=1\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n`;
}

export function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Where tests put their temp files: the run's root, which test/run.ts names in CALLBOARD_TEST_TMP, or a root of this process's own, for a file run without it (ownRoot in test/place.ts). */
export function testRoot(): string {
  // Before the root is made: the tests' cleanups run at exit ahead of its removal.
  hook();
  return ownRoot();
}

/** The part of a test context the helpers use: node:test's TestContext has it. */
export interface Cleanup {
  after: (fn: () => void) => void;
}

/** Has this process's Callboard code use `dir` as its home until the test ends: for a test that calls it directly, with no setup(t). */
export function ownHome(t: Cleanup, dir: string): void {
  const was = process.env['CALLBOARD_HOME'];
  process.env['CALLBOARD_HOME'] = dir;
  t.after(() => void (was === undefined ? delete process.env['CALLBOARD_HOME'] : (process.env['CALLBOARD_HOME'] = was)));
}

/** What `fn` returns with `dir` as this process's Callboard home, for the one call: for a view of a test home's database, as buildBoard makes it. */
export function inHome<T>(dir: string, fn: () => T): T {
  const was = process.env['CALLBOARD_HOME'];
  process.env['CALLBOARD_HOME'] = dir;
  try {
    return fn();
  } finally {
    if (was === undefined) delete process.env['CALLBOARD_HOME'];
    else process.env['CALLBOARD_HOME'] = was;
  }
}

/** Cleanups not yet run, so a process that exits early still runs them. */
const pending = new Set<() => void>();
let hooked = false;
export function track(fn: () => void): () => void {
  let done = false;
  const once = () => {
    if (done) return;
    done = true;
    pending.delete(once);
    try {
      fn();
    } catch (err) {
      // Best effort: the run's leftover check catches what is left. Said, so
      // that what it reports can be traced to the cleanup that stopped.
      process.stderr.write(`# a test's cleanup stopped: ${(err as Error).message ?? String(err)}\n`);
    }
  };
  pending.add(once);
  hook();
  return once;
}

/** Runs the cleanups not yet run when the process exits, or a signal ends it. */
function hook(): void {
  if (hooked) return;
  hooked = true;
  process.once('exit', () => [...pending].forEach((f) => f()));
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.once(sig, () => {
      [...pending].forEach((f) => f());
      process.exit(130);
    });
  }
}

/**
 * A temp directory under the test root, removed when the test ends (pass or
 * fail) and, failing that, when the process exits.
 */
export function tempDir(t: Cleanup, prefix = 'cb-test-'): string {
  const dir = mkdtempSync(join(testRoot(), prefix));
  const clean = track(() => rmSync(dir, { recursive: true, force: true }));
  t.after(clean);
  return dir;
}

/**
 * A temp directory a test file makes as it loads, for all its tests:
 * removed after them, or when the process exits, as tempDir's are, and also
 * when loading the file fails after it was made. node:test then ends the
 * process (exit code 7) without an exit event or a single hook, and only an
 * uncaught-exception monitor sees it; one seen once the tests have begun is
 * a test's, which node:test reports and outlives, so the directory stays.
 */
export function fileTempDir(prefix = 'cb-test-'): string {
  const dir = tempDir({ after }, prefix);
  // Not before(): at the top level, node:test runs it at once, as the file loads.
  let loading = true;
  beforeEach(() => {
    loading = false;
  });
  process.once('uncaughtExceptionMonitor', () => {
    if (loading) rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

export type Falsy = false | 0 | '' | null | undefined;

/** How long waitFor waits by default, in milliseconds of a machine that is not busy. */
export const WAIT_BUDGET_MS = 120_000;
/** How often waitFor checks its predicate. */
const POLL_MS = 75;
/** The most a busy machine stretches a budget: a wait ends after budget × this in real time, however busy. */
const MAX_STRETCH = 6;

/**
 * How busy the machine is, as the number of runnable processes per core
 * (at least 1): test/run.ts writes it to <run root>/busy every second.
 * Outside a run, the one-minute load average per core stands in.
 */
export function busyFactor(): number {
  let f = NaN;
  const root = process.env['CALLBOARD_TEST_TMP'];
  if (root) {
    try {
      f = Number(readFileSync(join(root, 'busy'), 'utf8'));
    } catch {
      /* the runner has not written it yet, or this is not its run */
    }
  }
  if (!Number.isFinite(f)) f = loadavg()[0]! / availableParallelism();
  return Math.min(MAX_STRETCH, Math.max(1, f));
}

/**
 * Waits until pred returns a truthy value, and returns it. It checks every
 * POLL_MS, and calls before ahead of each check. The budget (WAIT_BUDGET_MS
 * by default) counts time at the rate the machine gives a process: when it
 * is busy (busyFactor), a second counts for less, up to MAX_STRETCH times
 * less. A wait that runs out names what it waited for, with what detail says.
 */
export async function waitUntil<T>(
  what: string, pred: () => T, opts: { budget?: number | undefined; before?: () => void; detail?: () => string; slept?: (ms: number) => void } = {},
): Promise<Exclude<T, Falsy>> {
  const budget = opts.budget ?? WAIT_BUDGET_MS;
  const start = Date.now();
  let counted = 0;
  let last = start;
  let maxBusy = 1;
  for (;;) {
    opts.before?.();
    const v = pred();
    if (v) return v as Exclude<T, Falsy>;
    const now = Date.now();
    const busy = busyFactor();
    maxBusy = Math.max(maxBusy, busy);
    counted += (now - last) / busy;
    last = now;
    if (counted > budget || now - start > budget * MAX_STRETCH) {
      const head = `timed out waiting for ${what}: ${((now - start) / 1000).toFixed(1)}s, budget ${budget / 1000}s (machine busy up to ${maxBusy.toFixed(1)}× during the wait)`;
      throw new Error(opts.detail ? `${head}\n${opts.detail()}` : head);
    }
    const s0 = performance.now();
    await new Promise((r) => setTimeout(r, POLL_MS));
    opts.slept?.(performance.now() - s0);
  }
}
