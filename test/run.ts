// npm test: runs the suite (or the test files named on the command line) in
// a temp root of its own, then checks that it left nothing behind there or in
// tmux, and removes the root whatever happened.
//
// npm run check:quick (--quick first): tsc --noEmit, every unit file, and
// only the end-to-end files named after it. It never enters admission: no
// ticket, no lock, no log line, whatever else runs. End-to-end files run two
// at once unless CALLBOARD_TEST_CONCURRENCY says otherwise. The rest is the
// same: the temp root, a tmux server per test home, the leftovers check. It
// ends with what it ran, in lines a review round can quote.
//
// The machine is shared with agents running their own suites. Overlapping
// runs at Node's default concurrency (15 files at once on 16 cores) drove the
// load average to 35 on 2026-11-29, and end-to-end tests timed out. So:
//
// - A run first waits until the machine has room for it (test/admission.ts):
//   it measures CPU, disk, and memory use, memory pressure, and the runs
//   already in progress, projects what this run will add from what earlier
//   runs added, and says why while it waits. CALLBOARD_TEST_SLOTS,
//   when set, is the most runs at once; CALLBOARD_TEST_E2E_RUNS (default
//   2) is the most runs with end-to-end files at once; a run of unit files
//   only goes ahead of earlier runs that wait on it. Each admitted run
//   holds a flock(1) lock under $XDG_RUNTIME_DIR for the whole run, so a
//   run killed outright frees its place. Where flock is missing, runs go
//   one at a time with a pid lock file instead.
// - Unit test files run CALLBOARD_TEST_UNIT_CONCURRENCY at once (default 8),
//   then end-to-end files (test/e2e-*.test.ts), which run tmux sessions and a
//   `callboard tick` process every 500 ms each, run
//   CALLBOARD_TEST_CONCURRENCY at once (default 4; see the journal entry
//   2026-11-29-resource-manager.md for the measurements behind it).
//
// While the suite runs, it writes how busy the machine is (runnable
// processes per core) to <root>/busy every second; the tests' waits
// (waitFor in test/helpers.ts) stretch their budgets by it. After the
// suite it kills every tmux server the tests made (sweepRun in
// test/tmux-server.ts), and touches the default server only for homes that
// shared it.
//
// The root goes under CALLBOARD_TEST_TMP when that is set, and under the
// system temp directory otherwise. Tests see the run's root as
// CALLBOARD_TEST_TMP; test/helpers.ts puts everything under it.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { basename, join, relative, resolve } from 'node:path';
import { admit, announce, E2E_RUNS, gone, runCost, runSession } from './admission.ts';
import { sweepRun } from './tmux-server.ts';

const ROOT = resolve(import.meta.dirname, '..');
/** The project whose types and test files the run checks: this repository, or a fixture (test/runner.test.ts). */
const PROJECT = process.env['CALLBOARD_TEST_PROJECT'] ? resolve(process.env['CALLBOARD_TEST_PROJECT']) : ROOT;
const args = process.argv.slice(2);
const QUICK = args[0] === '--quick';
const base = process.env['CALLBOARD_TEST_TMP'] || tmpdir();
const lockDir = process.env['XDG_RUNTIME_DIR'] || tmpdir();

function count(name: string, fallback: number): number;
function count(name: string, fallback: null): number | null;
function count(name: string, fallback: number | null): number | null {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    process.stderr.write(`${name} is a whole number, at least 1, not "${raw}"\n`);
    process.exit(2);
  }
  return n;
}
const SLOTS = count('CALLBOARD_TEST_SLOTS', null);
const E2E_LIMIT = count('CALLBOARD_TEST_E2E_RUNS', E2E_RUNS);
const UNIT = count('CALLBOARD_TEST_UNIT_CONCURRENCY', 8);
const E2E = count('CALLBOARD_TEST_CONCURRENCY', QUICK ? 2 : 4);

/** The test process running now, in a process group of its own, with what resolves when it exits. */
let active: { child: ChildProcess; exited: Promise<number> } | null = null;

/**
 * Runs node in a process group of its own, so a signal to this runner can
 * be passed to every test process under it (node --test runs each file in
 * a process of its own), whether it came from a terminal or to this pid.
 */
function node(args: string[], env: NodeJS.ProcessEnv): Promise<number> {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', ...args], { cwd: PROJECT, env, stdio: 'inherit', detached: true });
  const exited = new Promise<number>((ok) => child.on('exit', (code, signal) => ok(code ?? (signal ? 1 : 0))));
  active = { child, exited };
  return exited.finally(() => {
    if (active?.child === child) active = null;
  });
}

function signalGroup(child: ChildProcess, sig: NodeJS.Signals): void {
  try {
    process.kill(-child.pid!, sig);
  } catch {
    /* already gone */
  }
}

/**
 * Stops the running test processes: the signal first, so each test's
 * cleanup runs (test/helpers.ts handles SIGINT and SIGTERM), then SIGKILL
 * for whatever is left after the grace time.
 */
async function stopTests(sig: NodeJS.Signals, graceMs = 15000): Promise<void> {
  const a = active;
  if (!a) return;
  signalGroup(a.child, sig);
  const timedOut = await Promise.race([a.exited.then(() => false), new Promise<boolean>((r) => setTimeout(() => r(true), graceMs))]);
  // The leader may exit before its file processes do: end the whole group either way.
  signalGroup(a.child, 'SIGKILL');
  if (timedOut) await a.exited;
}

/** Runnable processes per core, from /proc/stat. */
function runnablePerCore(): number {
  try {
    const m = /^procs_running (\d+)$/m.exec(readFileSync('/proc/stat', 'utf8'));
    return m ? Number(m[1]) / availableParallelism() : NaN;
  } catch {
    return NaN;
  }
}

/**
 * Reports how busy the machine is to the tests' waits (busyFactor in
 * test/helpers.ts): every second, the runnable processes per core averaged
 * over about five seconds, written to <root>/busy.
 */
function reportBusy(root: string): () => void {
  let avg = NaN;
  const sample = () => {
    const r = runnablePerCore();
    if (!Number.isFinite(r)) return;
    avg = Number.isFinite(avg) ? avg + (r - avg) / 5 : r;
    try {
      writeFileSync(join(root, 'busy.tmp'), avg.toFixed(2));
      renameSync(join(root, 'busy.tmp'), join(root, 'busy'));
    } catch {
      /* the root is going */
    }
  };
  sample();
  const timer = setInterval(sample, 1000);
  return () => clearInterval(timer);
}

// npm test passes its arguments to node --test as they are: paths, globs, and options such as --test-name-pattern.
// A quick check takes file paths only, named as test/x.test.ts whether given as ./test/x.test.ts or an absolute
// path, and each must exist: node --test skips a path that matches nothing when another does, and the summary
// would list a typo as run.
const named = QUICK ? args.slice(1).map((f) => relative(PROJECT, resolve(PROJECT, f))) : args;
const missing = QUICK ? named.filter((f) => !existsSync(resolve(PROJECT, f))) : [];
if (missing.length) {
  process.stderr.write(`no such test file: ${missing.join(', ')} (npm run check:quick takes the paths of test files)\n`);
  process.exit(2);
}
const isE2e = (f: string) => basename(f).startsWith('e2e-');
const suite = readdirSync(join(PROJECT, 'test')).filter((f) => f.endsWith('.test.ts')).sort().map((f) => `test/${f}`);
// A quick check runs every unit file, and the files named besides.
const all = QUICK ? [...new Set([...suite.filter((f) => !isE2e(f)), ...named])] : named.length ? named : suite;
const unitFiles = all.filter((f) => !isE2e(f));
const e2eFiles = all.filter(isE2e);

/**
 * Whether the run that made a root is gone: killed (kill -9 runs no cleanup),
 * or finished without removing it. Runs overlap now, so this must never
 * take a live run for a dead one.
 */
function orphaned(root: string): boolean {
  let pid = 0;
  try {
    pid = Number(readFileSync(join(root, 'runner.pid'), 'utf8')) || 0;
  } catch {
    return false; // Not a root this runner made, or one still being made.
  }
  return gone(pid);
}

// What callboard tests shows of this run: the directory it tests, which maps it to a task's worktree; the Callboard session it was
// started from, which a request for a task's next run matches; and its commit.
const shown = (() => {
  const commit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: PROJECT, encoding: 'utf8' });
  let cwd = PROJECT;
  try {
    cwd = realpathSync(PROJECT);
  } catch {
    /* as given */
  }
  return { cwd, session: runSession(), commit: commit.status === 0 ? commit.stdout.trim() : null, named: QUICK ? named.length : named.filter((a) => !a.startsWith('-')).length };
})();
const admission = QUICK ? null : await admit({ lockDir, cost: runCost(unitFiles.length, e2eFiles.length, UNIT, E2E), slots: SLOTS, e2e: e2eFiles.length > 0, e2eRuns: E2E_LIMIT, say: (l) => process.stderr.write(`${l}\n`), ...shown });
// A quick check never waits, but says it runs, so callboard tests lists it outside the queue.
const unannounce = QUICK ? await announce(lockDir, { ...shown, e2e: e2eFiles.length > 0 }) : () => {};
// The roots of earlier runs that were killed: their tests' sessions and files go now.
for (const n of readdirSync(base).filter((x) => x.startsWith('cb-run-'))) if (orphaned(join(base, n))) sweepRun(join(base, n));
const root = mkdtempSync(join(base, 'cb-run-'));
writeFileSync(join(root, 'runner.pid'), String(process.pid));
const stopBusy = reportBusy(root);
let finished = false;
const finish = () => {
  if (finished) return;
  finished = true;
  stopBusy();
  sweepRun(root);
  admission?.release();
  unannounce();
};
process.once('exit', finish);
let stopping = false;
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.once(sig, () => {
    stopping = true;
    // Only this process may have been signalled (kill <pid>), and the tests
    // run in their own process group: stop them, wait, then sweep and release.
    void stopTests(sig).then(() => {
      finish();
      process.exit(130);
    });
  });
}

const env: NodeJS.ProcessEnv = { ...process.env, CALLBOARD_TEST_TMP: root };
// Set when this runner itself runs inside a node:test file; node --test would then report to that file's runner instead.
delete env['NODE_TEST_CONTEXT'];
/** After a signal, the handler owns the exit: the run goes no further. */
const halt = () => new Promise<never>(() => {});
const started = Date.now();
// Every group runs, whatever the one before returns.
const types = QUICK ? await node([createRequire(import.meta.url).resolve('typescript/bin/tsc'), '--noEmit', '-p', PROJECT], env) : 0;
if (stopping) await halt();
const unit = unitFiles.length ? await node(['--test', `--test-concurrency=${UNIT}`, ...unitFiles], env) : 0;
if (stopping) await halt();
const e2e = e2eFiles.length ? await node(['--test', `--test-concurrency=${E2E}`, ...e2eFiles], env) : 0;
if (stopping) await halt();
const failed = types || unit || e2e;
const took = `${((Date.now() - started) / 1000).toFixed(0)}s`;
process.stdout.write(`\n${QUICK ? 'Quick check' : 'Suite'} took ${took} (unit files ${UNIT} at once, end-to-end files ${E2E} at once).\nChecking that the run left nothing behind:\n`);
const check = await node(['--test', join(ROOT, 'test', 'leftovers.check.ts')], env);
if (stopping) await halt();
admission?.finished();
if (QUICK) process.stdout.write(`\n${quickSummary()}\n`);
finish();
process.exit(failed || check);

/** What a quick check ran and how each part ended, for a review round to quote. */
function quickSummary(): string {
  const result = (code: number) => (code ? 'failed' : 'passed');
  const extra = unitFiles.filter((f) => !suite.includes(f));
  return [
    `Quick check ${result(failed || check)} (npm run check:quick, outside the test queue, ${took}):`,
    `  typecheck (tsc --noEmit): ${result(types)}`,
    `  unit files: ${unitFiles.length ? `${result(unit)}, every one in test/ (${unitFiles.length - extra.length})${extra.length ? `, and ${extra.join(', ')}` : ''}` : 'none'}`,
    e2eFiles.length ? `  end-to-end files: ${result(e2e)}, ${e2eFiles.length} (${E2E} at once):` : '  end-to-end files: none named',
    ...e2eFiles.map((f) => `    ${f}`),
    `  left behind: ${check ? 'see the failure above' : 'nothing'}`,
  ].join('\n');
}
