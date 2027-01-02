// npm test: runs the suite (or the test files named on the command line) in
// a temp root of its own, then checks that it left nothing behind there or in
// tmux, and removes the root whatever happened.
//
// Each test file is in a tier, by its name (tierOf):
//
// - end-to-end files (test/e2e-*.test.ts) run Callboard sessions in tmux,
//   with fake agents;
// - CLI files (test/cli-*.test.ts) run Callboard commands against a home of
//   their own, with git and a fake gh, but start no session and no tmux
//   server (setup in test/helpers.ts fails such a test that does);
// - unit files are the rest: the pure core, the engine against a temp
//   database, the simulator, and the runner's own tests.
//
// npm run check:quick (--quick first): tsc --noEmit, every unit and CLI
// file but those check-scope.json says the change cannot break, and only the
// end-to-end files the change's scope gives and those named after it. They
// run two at once unless CALLBOARD_TEST_CONCURRENCY says otherwise. The rest
// is the same: its turn in the test queue, the temp root, a tmux server per
// test home, the leftovers check. It ends with what it ran, in lines a review
// round can quote.
//
// The machine is shared with agents running their own suites. Overlapping
// runs at Node's default concurrency (15 files at once on 16 cores) drove the
// load average to 35 on 2026-11-29, and end-to-end tests timed out. So:
//
// - A run first waits for its turn, and until the machine has room for it
//   (test/admission.ts). Its files' records say what it costs, and so
//   whether it waits in the fast lane or the slow one, and the CPU it will
//   use. It measures CPU, disk, and memory use, memory pressure, and the runs
//   already in progress, and says why while it waits. CALLBOARD_TEST_SLOTS,
//   when set, is the most runs at once; CALLBOARD_TEST_E2E_RUNS (default
//   2) is the most slow runs with end-to-end files at once. Each admitted run
//   holds a flock(1) lock under $XDG_RUNTIME_DIR for the whole run, so a
//   run killed outright frees its place. Where flock is missing, runs go
//   one at a time with a pid lock file instead.
// - Unit and CLI files run together, CALLBOARD_TEST_UNIT_CONCURRENCY at once
//   (default 8), then end-to-end files, which run tmux sessions and fake
//   agents, run CALLBOARD_TEST_CONCURRENCY at once (default 4; see the
//   journal entry 2026-11-29-resource-manager.md for the measurements
//   behind it). A reporter of its own (test/tier-times.ts) says when each
//   file ended, so the run can say how long each tier took.
// - The unit and CLI files start longest first, by the times they took the
//   last time they passed (test/file-times.ts, kept beside the admission
//   log), and a file with no time recorded before them all, as its cost is
//   unknown: started in the order of their paths, as node --test starts
//   files, a few long files started last would end the phase late. So they
//   run under test/ordered.ts, which starts files in the order given, unless
//   the run passes node --test options of its own (npm test -- --test-...),
//   which it does not read: such a run keeps node --test and path order. So
//   does a run whose NODE_OPTIONS may name one (inheritsTestOptions): they
//   reach test/ordered.ts's own process, where run() would apply a test name
//   filter to the files themselves, skipping each whose path it does not
//   match (review rounds 1 and 3).
//   End-to-end files keep node --test, but where the run is given the times
//   to go by (CALLBOARD_TEST_TIMES=<file>, as each CI job is, where nothing
//   is kept between runs; test/parts.ts): every tier then starts longest
//   first by those, and the run prints the time each file that passed took.
// - Within those limits, each file starts while the CPU has room for it
//   (test/cpugate.ts): a run, quick or full, runs fewer files at once, down
//   to one, while the machine is busy, and says in its summary when it held
//   files back. Admission judges one moment, and the gate what comes later.
//   CALLBOARD_TEST_CPU_GATE=off leaves it out.
// - A test file that outlives a generous budget (test/file-budget.ts) is
//   ended, with every process it still runs: a stray handle would otherwise
//   keep it, the run, and the run's place for good. The run names the file
//   and what it still ran, goes on with the other files, and fails. Before
//   that it names the file at each quarter of its budget, and callboard
//   tests shows every open file's time used and budget.
// - A process a test file left running that still holds the file's output
//   once the file has ended (test/left-output.ts) is ended too: node:test
//   would wait for it, and the run and its place with it. The run names it
//   and its file, whose result stays what its tests gave.
// - No test reads a file of the project that check-scope.json says it does not
//   (test/reads.ts): the quick check leaves tests out by what it says, so the
//   run fails until it is true.
// - A unit or CLI file that uses more CPU time than its limit
//   (test/cpu-limits.json, test/cpu-limit.ts) fails the run, which names it;
//   in CI it is only named, as is one past it by less than half in a run
//   whose CPU gate held files back.
// - No test reaches the network (test/offline.ts), nor opens a lock of the
//   developer's Callboard home (test/real-home.ts).
// - Where sockets are refused, as in an agent's sandbox, the run leaves out
//   the tests marked as needing one and the end-to-end files, names them,
//   and says it passed only in part (test/sockets.ts). Never in CI, and never
//   for a probe that fails any other way.
// - CALLBOARD_TEST_MIDNIGHT=1 starts every test home's clock a minute before
//   midnight (startOffset in test/helpers.ts), to find tests that fail when
//   a run crosses it.
//
// While the suite runs, it writes how busy the machine is (runnable
// processes per core) to <root>/busy every second; the tests' waits
// (waitFor in test/helpers.ts) stretch their budgets by it. After the
// suite it kills every tmux server the tests made (sweepRun in
// test/tmux-server.ts), and touches the default server only for homes that
// shared it.
//
// The root goes under CALLBOARD_TEST_TMP when that is set, and otherwise in
// memory, under /dev/shm, or on the disk where it cannot (test/place.ts). A
// run that keeps more in memory than its limit is stopped, and fails. Tests
// see the run's root as CALLBOARD_TEST_TMP; test/helpers.ts puts everything
// under it.
import { spawn, type ChildProcess } from 'node:child_process';
import { spawnSync } from '../src/spawn.ts';
import { withStdio } from '../src/stdio.ts';
import { copiesArgs, fillStore } from '../src/copies.ts';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { basename, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { type Left as LeftOut, needWords, parseScopeDecl, reasonLines, SCOPE_FILE, type ScopeDecl } from '../src/core/scope.ts';
import { checkBase } from '../src/cut.ts';
import { defaultBase, repoTop, scopeFor, type ScopeResult } from '../src/scope.ts';
import { AREAS_FILE } from './areas.ts';
import { saveFailed, saveRecords, type Taught } from './blocks.ts';
import { areaLines, areasIn, blobsAt, type Changed, changedLines, pickChanged, startWords, topOf } from './changed.ts';
import { admit, type Admission, CannotAdmit, E2E_RUNS, gateNote, openFiles, runCost, runSession } from './admission.ts';
import { estimate, type FileCosts, lineOf } from '../src/core/testqueue.ts';
import { commonGitDir, readCiTasks } from '../src/check.ts';
import { builtOnSentence } from '../src/core/check.ts';
import { writeCoverageMap } from './coverage.ts';
import { asCpuLimits, CPU_LIMITS_FILE, type CpuLimits, cpuTimes, pastLimit, type PastLimit, pastLimitLine } from './cpu-limit.ts';
import { FIRST_GATE_MS, type Gate, gateLine, gateWhy, openGate } from './cpugate.ts';
import { budgetFor, commandLine, FILE_BUDGET_MS, fileRunBy, fileWatch, type Over, type Proc, processes, quarterNotices, runs, under } from './file-budget.ts';
import { CPU_FILE, inheritsTestOptions, longestFirst, ownTimes, readTimes, recordTimes, timesDir } from './file-times.ts';
import { type Left, outputWatch } from './left-output.ts';
import { offline } from './offline.ts';
import { readsOf, undeclaredReads } from './reads.ts';
import { errorAnnotations, type FileTime } from './tier-times.ts';
import { makeRoot, memoryLimit, placeEnv, placeFiles, watchMemory } from './place.ts';
import { asTimes, fileTimeLine } from './parts.ts';
import { NO_SOCKETS_VAR, socketProblem } from './sockets.ts';
import { globbed, testFiles } from './suite.ts';
import { sweepRun } from './tmux-server.ts';

const ROOT = resolve(import.meta.dirname, '..');
/** The project whose types and test files the run checks: this repository, or a fixture (test/runner.test.ts). */
const PROJECT = process.env['CALLBOARD_TEST_PROJECT'] ? resolve(process.env['CALLBOARD_TEST_PROJECT']) : ROOT;
const args = process.argv.slice(2);
/** npm run test:changed: a quick check of what changed since the last pass (test/changed.ts), or with --list only its files. */
const CHANGED = args[0] === '--changed';
const LIST = CHANGED && args.includes('--list');
const QUICK = args[0] === '--quick' || CHANGED;
const QUICK_COMMAND = CHANGED ? 'npm run test:changed' : 'npm run check:quick';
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
/** The least time a test file may run before the runner ends it (test/file-budget.ts). */
const FILE_BUDGET = count('CALLBOARD_TEST_FILE_BUDGET_MS', FILE_BUDGET_MS);
/** The times the run is given to order its files by (test/parts.ts), in place of the machine's own; null when given none. */
const givenTimes = (() => {
  const at = process.env['CALLBOARD_TEST_TIMES'];
  if (!at) return null;
  try {
    return asTimes(readFileSync(resolve(PROJECT, at), 'utf8'));
  } catch (e) {
    process.stderr.write(`CALLBOARD_TEST_TIMES names no file of times, ${at}: ${(e as Error).message}\n`);
    process.exit(2);
  }
})();
try {
  memoryLimit();
} catch (e) {
  process.stderr.write(`${(e as Error).message}\n`);
  process.exit(2);
}
const gateSetting = process.env['CALLBOARD_TEST_CPU_GATE'] || 'on';
if (gateSetting !== 'on' && gateSetting !== 'off') {
  process.stderr.write(`CALLBOARD_TEST_CPU_GATE is on or off, not "${gateSetting}"\n`);
  process.exit(2);
}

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

function signalPid(pid: number, sig: NodeJS.Signals): void {
  try {
    process.kill(pid, sig);
  } catch {
    /* already gone */
  }
}

const signalGroup = (child: ChildProcess, sig: NodeJS.Signals) => signalPid(-child.pid!, sig);

/**
 * Whether a process of the group still runs. A zombie has ended, and one
 * whose parent is gone is left until init, or whatever stands in for it,
 * reaps it. Without /proc, whether the group has any process. `but` is a
 * process that does not count.
 */
function groupRuns(pgid: number, but?: number): boolean {
  const procs = processes();
  if (procs) return procs.some((p) => p.pgrp === pgid && p.pid !== but && runs(p));
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
}

/** How long test files have to end at the signal. */
const REST_GRACE_MS = 5000;

/** Waits until nothing runs, as `running` says; false when something still does after ms. */
async function ended(running: () => boolean, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (running()) {
    if (Date.now() >= end) return false;
    await new Promise((r) => setTimeout(r, 20));
  }
  return true;
}

/**
 * Stops test processes: the signal first, so each test's cleanup runs
 * (test/helpers.ts handles SIGINT and SIGTERM), then SIGKILL for whatever is
 * left after the grace time. The first process (node --test, or one file's)
 * may end at the signal while those under it still clean up, so they have a
 * grace time of their own after it: a short one, as a file in the middle of
 * synchronous tests reads no signal until they end. Then it waits for all of
 * them to end, as a process sent SIGKILL ends a moment later: the caller
 * removes the run's directory and frees its place, so none may still run.
 */
async function shutDown(what: string, sig: NodeJS.Signals, o: { signal: (sig: NodeJS.Signals) => void; firstEnded: (ms: number) => Promise<boolean>; running: () => boolean }, graceMs = 15000, restGraceMs = REST_GRACE_MS): Promise<void> {
  o.signal(sig);
  if ((await o.firstEnded(graceMs)) && (await ended(o.running, restGraceMs))) return;
  o.signal('SIGKILL');
  if (!(await ended(o.running, 5000))) process.stderr.write(`test processes of ${what} still run 5s after SIGKILL\n`);
}

/**
 * Stops the test process running now, and all of its process group. That
 * process reads what its test files report, and must outlive them: it would
 * end at the signal at once, and a file's next report then fails, which ends
 * a file that is still starting before any handler of the signal runs (I382);
 * node --test besides sends its files a second signal as it goes, which ends
 * one in the middle of its cleanup. So it is paused while the files end: it
 * starts no other file, its signal waits, and what the files write stays in
 * their pipes. Then it goes on, and ends at the signal.
 */
async function stopTests(sig: NodeJS.Signals): Promise<void> {
  const a = active;
  if (!a) return;
  const pgid = a.child.pid!;
  const firstEnded = async (ms: number) => {
    let timer: NodeJS.Timeout | undefined;
    const exited = await Promise.race([a.exited.then(() => true), new Promise<boolean>((r) => (timer = setTimeout(() => r(false), ms)))]);
    clearTimeout(timer);
    return exited;
  };
  const signal = (s: NodeJS.Signals) => signalGroup(a.child, s);
  const running = () => groupRuns(pgid);
  if (await paused(pgid)) {
    signal(sig);
    // On to shutDown below either way: it ends what outlived this grace time.
    const filesEnded = await ended(() => groupRuns(pgid, pgid), REST_GRACE_MS);
    if (!filesEnded) signal('SIGKILL');
    signalPid(pgid, 'SIGCONT');
  }
  await shutDown(`group ${pgid}`, sig, { signal, firstEnded, running });
}

/** Pauses a process, and waits until it is: a signal sent before then could still reach it first. False without /proc, which shows it, or when it has ended. */
async function paused(pid: number): Promise<boolean> {
  if (!processes()) return false;
  signalPid(pid, 'SIGSTOP');
  const state = () => processes()?.find((p) => p.pid === pid)?.state;
  if (await ended(() => !['T', 'Z', 'X', undefined].includes(state()), 1000)) return state() === 'T';
  signalPid(pid, 'SIGCONT');
  return false;
}

/** A budget in words: 20m, 90s. */
const lasting = (ms: number) => (ms >= 120_000 ? `${Math.round(ms / 60_000)}m` : `${Math.round(ms / 1000)}s`);

/** Ends one test file past its budget, with every process it still runs, and says so. The files beside it, in the same process group, run on. */
async function endFile(over: Over): Promise<void> {
  const ran = over.others.map((p) => `  ${p.pid} ${commandLine(p.pid)}\n`);
  process.stderr.write(`${over.file} ran past its budget of ${lasting(over.budgetMs)}, so the runner ends it. ${ran.length ? `It still ran:\n${ran.join('')}` : 'It ran no other process: a test, a timer, or a socket of its own kept it.\n'}`);
  await endProcs(over.file, over.known, over.pid);
}

/**
 * Ends these processes (pid to start) and every one under them: `first`,
 * when given, may take its cleanup's grace time before the rest. `also`,
 * when given, picks more to end at each look.
 */
async function endProcs(what: string, from: Map<number, number>, first?: number, also: (procs: Proc[]) => Proc[] = () => []): Promise<void> {
  // What runs now, which a cleanup may add to: each look adds the processes under those found before.
  let known = from;
  const now = () => {
    const procs = processes() ?? [];
    const mine = under(new Map([...known, ...also(procs).map((p) => [p.pid, p.start] as const)]), procs);
    known = new Map(mine.map((p) => [p.pid, p.start]));
    return mine;
  };
  const signal = (sig: NodeJS.Signals) => {
    for (const p of now()) {
      try {
        process.kill(p.pid, sig);
      } catch {
        /* already gone */
      }
    }
  };
  await shutDown(what, 'SIGTERM', { signal, firstEnded: (ms) => ended(() => now().some((p) => p.pid === first), ms), running: () => now().length > 0 });
}

/**
 * Ends what a test file that has ended left holding its output, and what
 * those hand it on to as they end, and says so. The file's own result stands.
 */
async function endLeft(x: Left): Promise<void> {
  const file = relative(PROJECT, x.file);
  let entry = leftHolding.find((l) => l.file === file);
  if (!entry) leftHolding.push((entry = { file, commands: [] }));
  const { commands } = entry;
  const said = new Set<string>();
  const say = (procs: Proc[], head: string) => {
    const fresh = procs.filter((p) => !said.has(`${p.pid} ${p.start}`)).map((p) => {
      said.add(`${p.pid} ${p.start}`);
      return { pid: p.pid, command: commandLine(p.pid) };
    });
    if (!fresh.length) return;
    commands.push(...fresh.map((l) => l.command));
    process.stderr.write(`${file}${head}\n${fresh.map((l) => `  ${l.pid} ${l.command}\n`).join('')}`);
  };
  say(x.procs, ' has ended, but what it left running still held its output, which keeps the run waiting, so the runner ends it:');
  await endProcs(file, new Map(x.procs.map((p) => [p.pid, p.start])), undefined, (procs) => {
    const holders = x.holders(procs);
    say(holders, ': another process held its output since, so the runner ends it too:');
    return holders;
  });
  x.done();
}

/**
 * Watches the files a test process runs: says which run now, and ends each
 * that outlives its budget, and what a file that has ended left holding its output. Resolves,
 * once told the test process ended, with the files it ended past their
 * budgets, when nothing it ended still runs.
 */
function watchBudgets(phase: number, list: string[], times: Map<string, number>): () => Promise<string[]> {
  const everyMs = Math.min(5000, Math.ceil(FILE_BUDGET / 10));
  const w = fileWatch({
    phase,
    fileOf: (pid) => fileRunBy(pid, phase, PROJECT, list),
    budget: (f) => budgetFor(times.get(f), FILE_BUDGET),
    maxStepMs: 2 * everyMs,
    held: (f) => gate?.waiting().has(resolve(PROJECT, f)) ?? false,
  });
  const outputs = outputWatch(outputsDir, phase);
  const due = quarterNotices();
  const over: string[] = [];
  const look = () => {
    const procs = stopping ? null : processes();
    for (const x of procs ? w.step(procs, Date.now()) : []) {
      over.push(x.file);
      endings.push(endFile(x));
    }
    for (const x of procs ? outputs.look(procs) : []) endings.push(endLeft(x));
    if (!procs) return;
    const open = w.open();
    openFiles(lockDir, open);
    openNow = open.map((f) => f.file);
    for (const f of due(open)) process.stderr.write(`${f.file} is still running: ${lasting(f.ms)} of its ${lasting(f.budgetMs)} budget used\n`);
  };
  look();
  lookNow = look;
  const timer = setInterval(look, everyMs);
  return async () => {
    clearInterval(timer);
    lookNow = () => {};
    openNow = [];
    openFiles(lockDir, []);
    await Promise.all(endings);
    return over;
  };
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

// npm test passes its arguments to node --test, in their order: paths, globs (which it expands first, to run each
// file in its own tier), and options such as --test-name-pattern, which go to every node --test process it starts.
// A quick check takes file paths only, named as test/x.test.ts whether given as ./test/x.test.ts or an absolute
// path, and each must exist: node --test skips a path that matches nothing when another does, and the summary
// would list a typo as run.
const named = QUICK ? args.slice(1).filter((f) => !(LIST && f === '--list')).map((f) => relative(PROJECT, resolve(PROJECT, f))) : args[0] === '--area' ? areaTests(args.slice(1)) : args;
const missing = QUICK ? named.filter((f) => !existsSync(resolve(PROJECT, f))) : [];
if (missing.length) {
  process.stderr.write(`no such test file: ${missing.join(', ')} (${QUICK_COMMAND} takes the paths of test files)\n`);
  process.exit(2);
}
type Tier = 'unit' | 'cli' | 'e2e';
/** A test file's tier, by its name (see the top of this file). */
const tierOf = (f: string): Tier => (basename(f).startsWith('e2e-') ? 'e2e' : basename(f).startsWith('cli-') ? 'cli' : 'unit');
const isE2e = (f: string) => tierOf(f) === 'e2e';
const suite = testFiles(PROJECT);
const given = QUICK ? named.map((text) => ({ text, files: [text] })) : passThrough(named);
const paths = [...new Set(given.flatMap((a) => a.files ?? []))];
// A path or glob that names no file stops the run: the rest of the selection, or the whole suite in its place,
// is not what was asked for. Run with no path at all (options only), the run takes the whole suite.
const unmatched = given.filter((a) => a.files?.length === 0).map((a) => a.text);
if (unmatched.length) {
  process.stderr.write(`no test file matches: ${unmatched.join(', ')} (npm test takes paths and globs of test files, and node --test options; an option not known to read the next argument takes its value with =)\n`);
  process.exit(2);
}
// A quick check with a declared scope runs the end-to-end files the change's scope gives: the working tree's changes
// against its merge base with the base branch (src/scope.ts). Naming files adds to them. Whether a scope is declared is
// read at that merge base, as the rule reads it, so a change that removes or renames check-scope.json is told it needs
// the full check; only a project at the top of its repository has one.
// Where CI runs the task's full check, the summary asks for none here, and a journal's close builds on CI's pass.
// There, a repository whose declaration says so ("picks") runs what the change picks since the last pass (test/changed.ts),
// as npm run test:changed does anywhere. A pick is a guess, so where this machine runs the full check, the scope decides.
const byCi = QUICK && !CHANGED ? readCiTasks(commonGitDir(PROJECT) ?? '/dev/null')[process.env['CALLBOARD_TASK'] ?? ''] : undefined;
const scoped: ScopeResult | null = QUICK && repoTop(PROJECT) ? scopeFor(PROJECT, null, process.env['CALLBOARD_CHECK_PARTIAL'] ? defaultBase(PROJECT) : checkBase(PROJECT, process.env['CALLBOARD_TASK']), false, byCi?.passed) : null;
// A callboard check that does not ask what was picked (one from before picks) would record the files as those of a whole quick check.
const tellsPick = !process.env['CALLBOARD_CHECK_PARTIAL'] || !!process.env['CALLBOARD_CHECK_PICK'];
const changed = CHANGED || (byCi && scoped?.kind === 'scoped' && scoped.decl.picks && tellsPick) ? whatChanged() : null;
const ruled = changed ? [] : scoped?.kind === 'scoped' && scoped.scope.need.kind === 'quick' ? scoped.scope.need.e2e.filter((f) => existsSync(resolve(PROJECT, f))) : [];
// A quick check runs every unit and CLI file but those the scope leaves out, and the files the scope gives and those
// named besides. Run by a callboard check that does not ask what a run leaves out (one from before runs did), it leaves
// none out: its record would say they ran.
const tellsLeft = !process.env['CALLBOARD_CHECK_PARTIAL'] || !!process.env['CALLBOARD_CHECK_LEFT'];
const spared: LeftOut[] = !changed && scoped?.kind === 'scoped' && tellsLeft
  ? scoped.scope.left.map((l) => ({ ...l, files: l.files.filter((f) => !named.includes(f) && suite.includes(f)) })).filter((l) => l.files.length)
  : [];
/** The unit and CLI files a quick check leaves out, as the change cannot break them. */
const sparedFiles = changed ? suite.filter((f) => !isE2e(f) && !changed.pick.files.has(f)) : spared.flatMap((l) => l.files);
const all = changed ? [...new Set([...changed.pick.files.keys(), ...named])] : QUICK ? [...new Set([...suite.filter((f) => !isE2e(f) && !sparedFiles.includes(f)), ...ruled, ...named])] : paths.length ? paths : suite;
const unitFiles = all.filter((f) => tierOf(f) === 'unit');
const cliFiles = all.filter((f) => tierOf(f) === 'cli');
// Whether this run may open a socket (test/sockets.ts). Only a refusal, outside CI, leaves tests out.
const problem = await socketProblem();
const inCi = [process.env['CI'], process.env['GITHUB_ACTIONS']].some((v) => v && v !== 'false' && v !== '0');
/** Why the run leaves out the tests that need a socket, or null when it leaves none out. */
const noSocketsWhy = problem?.refused && !inCi ? `this process may not open a socket (${problem.error})` : null;
if (problem && !noSocketsWhy) process.stderr.write(`this process cannot open a socket (${problem.error}), ${problem.refused ? 'and CI leaves no test out' : 'which no sandbox\'s refusal explains'}, so every test runs\n`);
const e2eGiven = all.filter(isE2e);
const e2eFiles = noSocketsWhy ? [] : e2eGiven;
/** The end-to-end files the run leaves out. */
const e2eLeft = noSocketsWhy ? e2eGiven : [];
if (noSocketsWhy) process.stderr.write(`${noSocketsWhy}, so this run leaves out the tests that need one and names them at the end\n`);
// The unit phase starts its files longest first unless the run passes node --test options of its own, on its command
// line or in NODE_OPTIONS (see the top of this file).
const ordered = given.every((a) => a.files) && !inheritsTestOptions(process.env['NODE_OPTIONS']);
// Where the times are kept: XDG_RUNTIME_DIR, or a directory of this user's own under the system temp directory. A run
// with nowhere private to keep them keeps node --test too. Every run's budgets read them (test/file-budget.ts); only an
// ordered run starts its files by them and records its own.
const timesAt = timesDir(process.env['XDG_RUNTIME_DIR']);

/** What the project's files cost when they last passed, for a choice made before the run has its store of times. */
function knownCost(): Map<string, number> {
  const at = timesDir(process.env['XDG_RUNTIME_DIR']);
  return at ? readTimes(at, timesKey(), CPU_FILE) : new Map();
}

/** The tests of the areas named, for npm run test:area; with no name, lists the areas and ends. */
function areaTests(names: string[]): string[] {
  const d = areasIn(PROJECT);
  const end = (code: number, line: string): never => {
    (code ? process.stderr : process.stdout).write(`${line}\n`);
    process.exit(code);
  };
  if (!d) return end(2, `this project declares no areas (${AREAS_FILE})`);
  const none = names.filter((n) => !d.areas.some((a) => a.name === n));
  if (none.length) return end(2, `no area is named ${none.join(', ')}: ${d.areas.map((a) => a.name).join(', ')}`);
  if (!names.length) return end(0, `${areaLines(d, knownCost()).join('\n')}\nRun one with npm run test:area -- <name>`);
  return [...new Set(d.areas.filter((a) => names.includes(a.name)).flatMap((a) => a.tests))];
}

/** What changed since the last pass and what it picks; with --list, prints that and ends. */
function whatChanged(): Changed {
  const areas = areasIn(PROJECT);
  const stop = (why: string): never => {
    process.stderr.write(`cannot pick what to run: ${why}\n`);
    process.exit(2);
  };
  if (!areas) return stop(`this project declares no areas (${AREAS_FILE})`);
  if (scoped?.kind !== 'scoped') return stop(scoped?.kind === 'unknown' ? scoped.why : `the project is not the top of a repository with ${SCOPE_FILE} at the merge base`);
  const cost = knownCost();
  const c = pickChanged({ project: PROJECT, base: scoped.base, decl: scoped.decl, areas, suite, named, cost, again: !!process.env['CALLBOARD_CHECK_PARTIAL'] });
  if (!c) return stop('git cannot say what changed');
  if (LIST) {
    process.stdout.write(`what changed since ${startWords(c.start, scoped.baseRef)}, picks ${c.pick.files.size} of the ${suite.length} test files:\n${changedLines(c, cost).map((l) => (l.startsWith('  ') ? l : `  ${l}`)).join('\n')}\n`);
    process.exit(0);
  }
  return c;
}

/**
 * The project's key in the times file (test/file-times.ts): its
 * repository's common git directory and its path in the repository, so
 * every worktree shares its times, and a fixture inside the repository
 * keeps its own; outside a repository, its own path.
 */
function timesKey(): string {
  const common = commonGitDir(PROJECT);
  const prefix = spawnSync('git', ['rev-parse', '--show-prefix'], { cwd: PROJECT, encoding: 'utf8' });
  return common && prefix.status === 0 ? join(common, prefix.stdout.trim()) : PROJECT;
}

/** One of npm test's arguments: its text, and when it is a path or a glob, the test files it names (none when it names nothing). */
interface Arg {
  text: string;
  files?: string[];
}

/**
 * The options this node reads a value for, which it may take as the next
 * argument: those its --help shows as `--name=...` (with their aliases, as
 * `-r, --require=...`), not those whose value is optional (`--inspect[=...]`).
 * Those named here as well, in case a node's help reads otherwise.
 */
function valueOptions(): Set<string> {
  const out = new Set(['-r', '-C', '--require', '--import', '--loader', '--experimental-loader', '--env-file', '--conditions', '--input-type']);
  for (const o of ['name-pattern', 'skip-pattern', 'reporter', 'reporter-destination', 'concurrency', 'timeout', 'shard', 'isolation', 'coverage-include', 'coverage-exclude', 'coverage-lines', 'coverage-branches', 'coverage-functions', 'global-setup']) out.add(`--test-${o}`);
  const help = spawnSync(process.execPath, ['--help'], { encoding: 'utf8' }).stdout ?? '';
  for (const m of help.matchAll(/^\s+((?:-{1,2}[\w-]+, )*-{1,2}[\w-]+)=\S/gm)) for (const name of m[1]!.split(', ')) out.add(name);
  return out;
}

/**
 * npm test's arguments, each a path, a glob, an option, or an option's
 * value, in the order given. A path names its file and a glob the files it
 * takes in, so each runs in its own tier, an end-to-end file under the
 * end-to-end limit; a path to no file or a glob that takes in nothing
 * names none, and the run stops (see below). An argument that follows an
 * option that reads a value (--require x, --test-coverage-lines 80) is that
 * value.
 */
function passThrough(list: string[]): Arg[] {
  const takesValue = valueOptions();
  return list.map((text, i): Arg => {
    if (text.startsWith('-') || (i > 0 && takesValue.has(list[i - 1]!))) return { text };
    // Each file by its path in the project, however it was spelled (./test/x, an absolute path), so a file named twice runs
    // once, and its recorded time is found (review round 1).
    const inProject = (f: string) => relative(PROJECT, resolve(PROJECT, f));
    // A glob takes in no fixture, which may be a test that fails on purpose; a path may still name one.
    if (/[*?[\]{}]/.test(text)) return { text, files: globbed(PROJECT, text) };
    return { text, files: existsSync(resolve(PROJECT, text)) ? [inProject(text)] : [] };
  });
}

/**
 * The arguments for the node --test process that runs these files: every
 * argument that names no file, in its place; each path or glob as the files
 * of its among these; and last, the files no argument named (a quick
 * check's unit and CLI files, or the whole suite). Each file is named, as
 * node --test given none would run its own default set.
 */
function argsFor(files: string[]): string[] {
  const these = new Set(files);
  const named = new Set(given.flatMap((a) => a.files ?? []));
  const out = given.flatMap((a) => (a.files ? a.files.filter((f) => these.has(f)) : [a.text]));
  return [...out, ...files.filter((f) => !named.has(f))];
}

/** Where the run's arguments send node --test's reports: the destinations they name. */
function destinations(): string[] {
  return given.flatMap((a, i) => {
    if (a.text.startsWith('--test-reporter-destination=')) return [a.text.slice('--test-reporter-destination='.length)];
    return given[i - 1]?.text === '--test-reporter-destination' ? [a.text] : [];
  });
}

// Unit and CLI files run in one node --test process and end-to-end files in another: a report file each writes would hold the second's alone.
const reportFiles = destinations().filter((d) => d !== 'stdout' && d !== 'stderr');
if (reportFiles.length && e2eFiles.length && unitFiles.length + cliFiles.length) {
  process.stderr.write(`--test-reporter-destination=${reportFiles[0]} with end-to-end files and others: they run in two node --test processes, and the second would write over the first's report. Run the end-to-end files apart from the rest, or report to stdout.\n`);
  process.exit(2);
}
// What callboard tests shows of this run: the directory it tests, which maps it to a task's worktree; the Callboard session it was
// started from, which a request for a task's next run matches; its commit; and how many files it names, once each, with each glob
// as the files it takes in (none: the whole suite).
const shown = (() => {
  const commit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: PROJECT, encoding: 'utf8' });
  let cwd = PROJECT;
  try {
    cwd = realpathSync(PROJECT);
  } catch {
    /* as given */
  }
  return { cwd, session: runSession(), commit: commit.status === 0 ? commit.stdout.trim() : null, named: new Set((QUICK ? named : paths).map((f) => resolve(PROJECT, f))).size };
})();
const store = timesAt ? { dir: timesAt, project: timesKey() } : null;
/** Each file's last time, for its budget and, with the CPU time it used, what the run costs. */
const lastTimes = store ? readTimes(store.dir, store.project) : new Map<string, number>();
const costs: FileCosts = { times: lastTimes, cpu: store ? readTimes(store.dir, store.project, CPU_FILE) : new Map() };
const admission = await admit({
  lockDir, cost: runCost(unitFiles.length + cliFiles.length, e2eFiles.length, UNIT, E2E),
  estimate: estimate([{ files: [...unitFiles, ...cliFiles], atOnce: UNIT }, { files: e2eFiles, atOnce: E2E }], costs, QUICK), line: lineOf(suite, costs), quick: QUICK,
  inMemory: placeFiles().memory, slots: SLOTS, e2e: e2eFiles.length > 0, e2eRuns: E2E_LIMIT, say: (l) => process.stderr.write(`${l}\n`), ...shown,
}).catch((e: unknown): Admission => {
  if (!(e instanceof CannotAdmit)) throw e;
  process.stderr.write(`${e.message}\n`);
  process.exit(1);
});
// The roots of earlier runs that were killed go now, with their tests' sessions, and the run gets its own.
const { root, lock: rootLock, memory } = makeRoot((l) => process.stderr.write(`${l}\n`));
const stopBusy = reportBusy(root);
/** The run's CPU gate, once it has measured its first window; opened below, after the cleanup is in place. */
let gate: Gate | null = null;
let finished = false;
let stopWatch = () => {};
const finish = () => {
  if (finished) return;
  finished = true;
  stopBusy();
  stopWatch();
  gate?.close();
  sweepRun(root);
  rootLock.close();
  openFiles(lockDir, []);
  gateNote(lockDir, null);
  admission.release();
};
process.once('exit', finish);
let stopping = false;
/** The files the run ended for outliving their budgets. */
const overran: string[] = [];
/** What the run ended because it held the output of a file that had ended: the file, and each process's command line. */
const leftHolding: { file: string; commands: string[] }[] = [];
/** The shutdowns of both: a run that is stopped waits for them too, as node --test may have ended before what a file ran. */
const endings: Promise<void>[] = [];
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  // Kept installed: a signal that comes while the run stops changes nothing, and must neither end the runner before
  // its tests nor start a second stop, which would find node --test gone and wait for nothing.
  process.on(sig, () => stopRun(sig, 130));
}
/** Stops the run before its end. Only this process may have been signalled (kill <pid>), and the tests run in their own process group: stop them, wait, then sweep and release. */
function stopRun(sig: NodeJS.Signals, code: number): void {
  if (stopping) return;
  stopping = true;
  void Promise.all([stopTests(sig), ...endings]).then(() => {
    finish();
    process.exit(code);
  });
}
/** The test files running now, as last seen. */
let openNow: string[] = [];
/** Brings that up to date. */
let lookNow = () => {};
// Files on a disk have no limit.
if (memory) {
  stopWatch = watchMemory(root, (line) => {
    if (stopping) return;
    lookNow();
    process.stderr.write(`${line}${openNow.length ? ` Running then: ${openNow.join(', ')}` : ''}\n`);
    stopRun('SIGTERM', 1);
  });
}

// Every Node process of the run loads src/stdio.ts first, so what one prints reaches the pipe that reads it inside an
// agent's sandbox: the test files' reports to node --test, and the output of the children a test reads.
const env: NodeJS.ProcessEnv = offline(withStdio({ ...process.env, ...placeEnv(root) }));
// They start from stripped copies of the sources, as a user's commands do. A copy that cannot be made leaves its file to the process that loads it.
// A run that a test starts shares the outer run's, which that one filled.
try {
  if (env['CALLBOARD_CODE_DIR'] === join(root, 'code')) fillStore(ROOT, env);
} catch (e) {
  process.stderr.write(`cannot keep stripped copies of the sources in ${env['CALLBOARD_CODE_DIR']}: ${(e as Error).message}\n`);
}
delete env['CALLBOARD_TEST_GATE'];
delete env['CALLBOARD_TEST_TIMES'];
/** Where each test file's process records its output (test/output-preload.ts), for watchBudgets. */
const outputsDir = join(root, 'outputs');
mkdirSync(outputsDir);
const outputArgs = [...copiesArgs(), '--import', join(import.meta.dirname, 'output-preload.ts'), '--import', join(import.meta.dirname, 'real-home.ts')];
// Where the tests that need a socket say they left themselves out; set only where this run's own probe was refused one.
const socketTests = join(root, 'socket-tests');
delete env[NO_SOCKETS_VAR];
if (noSocketsWhy) env[NO_SOCKETS_VAR] = socketTests;
// Where callboard check reads what the run left out. No test sees it.
const partialOut = process.env['CALLBOARD_CHECK_PARTIAL'] ? resolve(process.env['CALLBOARD_CHECK_PARTIAL']) : null;
delete env['CALLBOARD_CHECK_PARTIAL'];
const leftFile = process.env['CALLBOARD_CHECK_LEFT'] ? resolve(process.env['CALLBOARD_CHECK_LEFT']) : null;
delete env['CALLBOARD_CHECK_LEFT'];
// Where it reads what a pick ran, and from which commit.
const pickOut = process.env['CALLBOARD_CHECK_PICK'] ? resolve(process.env['CALLBOARD_CHECK_PICK']) : null;
delete env['CALLBOARD_CHECK_PICK'];
// What the tests read of the project, where its declaration says what some of them do not (test/reads.ts). A runner under
// test whose project declares nothing leaves the outer run's record as it is.
const decl = declaration();
/** This runner runs under a test that is itself recorded, of the same project: what it and its files read counts for that test. */
const recorded = !!env['CALLBOARD_TEST_READS_FILE'] && env['CALLBOARD_TEST_READS_ROOT'] === PROJECT;
const readsDir = decl && !recorded ? join(root, 'reads') : null;
const readsPreload = `--import=${pathToFileURL(join(import.meta.dirname, 'reads-preload.ts')).href}`;
if (readsDir) {
  mkdirSync(readsDir);
  delete env['CALLBOARD_TEST_READS_FILE'];
  Object.assign(env, { CALLBOARD_TEST_READS: readsDir, CALLBOARD_TEST_READS_ROOT: PROJECT });
}
// Every process of a unit or CLI file; an end-to-end file's own alone, as its sessions run in lanes that hold no such module.
const readsEnv: NodeJS.ProcessEnv = readsDir ? { NODE_OPTIONS: `${env['NODE_OPTIONS'] ? `${env['NODE_OPTIONS']} ` : ''}${readsPreload}` } : {};
// The base a session's change is measured against was read above (scoped); a test reads its own repositories' bases.
delete env['CALLBOARD_CHECK_BASE'];
// A full run of the whole suite that callboard check asks for a coverage map records one of its end-to-end tier
// (test/coverage-preload.ts in each process, merged by test/coverage.ts). No test sees the request.
const mapOut = !QUICK && !paths.length && !noSocketsWhy && process.env['CALLBOARD_COVERAGE_MAP'] ? resolve(process.env['CALLBOARD_COVERAGE_MAP']) : null;
delete env['CALLBOARD_COVERAGE_MAP'];
const coverageDir = mapOut ? join(root, 'coverage') : null;
const coverageEnv: NodeJS.ProcessEnv = coverageDir
  ? { CALLBOARD_TEST_COVERAGE: coverageDir, NODE_OPTIONS: `${env['NODE_OPTIONS'] ? `${env['NODE_OPTIONS']} ` : ''}--import=${pathToFileURL(join(ROOT, 'test', 'coverage-preload.ts')).href}` }
  : {};
if (coverageDir) mkdirSync(coverageDir);
// What each file runs of the project (test/blocks-preload.ts), for later picks, where the project declares areas. A run with
// node --test options of its own may run some of a file's tests, so it records none, and CI keeps nothing between runs. The
// end-to-end tier is left out while the coverage map is recorded: two recorders in a process would each reset what the other reads.
// So does a runner that a test of this same project started: what it runs is that test's, whose record it is in.
const inTest = !!process.env['NODE_TEST_CONTEXT'] && PROJECT === ROOT;
const areas = !inTest && repoTop(PROJECT) ? areasIn(PROJECT) : null;
const blocksDir = areas && ordered && !inCi ? join(root, 'blocks') : null;
/** The files that are as HEAD has them, by blob. */
const committed = () => {
  const names = (args: string[]) => (spawnSync('git', args, { cwd: PROJECT, encoding: 'utf8' }).stdout ?? '').split('\0').filter(Boolean);
  const dirty = new Set(names(['diff', '--name-only', '--no-renames', '-z', 'HEAD']));
  return new Map([...blobsAt(PROJECT, 'HEAD')].filter(([f]) => !dirty.has(f)));
};
const committedFirst = blocksDir ? committed() : null;
if (blocksDir) {
  // A runner under test on a project of its own records that project's files, not the outer run's.
  mkdirSync(blocksDir);
  delete env['CALLBOARD_TEST_BLOCKS_FILE'];
  Object.assign(env, { CALLBOARD_TEST_BLOCKS: blocksDir, CALLBOARD_TEST_BLOCKS_ROOT: PROJECT, CALLBOARD_TEST_BLOCKS_SKIP: areas!.unrecorded.join(',') });
}
const withBlocks = (e: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  const before = e['NODE_OPTIONS'] ?? env['NODE_OPTIONS'];
  return blocksDir ? { ...e, NODE_OPTIONS: `${before ? `${before} ` : ''}--import=${pathToFileURL(join(import.meta.dirname, 'blocks-preload.ts')).href}` } : e;
};
// Set when this runner itself runs inside a node:test file; node --test would then report to that file's runner instead.
delete env['NODE_TEST_CONTEXT'];
/** After a signal, the handler owns the exit: the run goes no further. */
const halt = () => new Promise<never>(() => {});
// A run says how many files it runs at once while the gate holds some back, so callboard tests shows it.
if (gateSetting === 'on') {
  const firstMs = count('CALLBOARD_TEST_GATE_FIRST_MS', FIRST_GATE_MS);
  const opened = await openGate(root, (n) => gateNote(lockDir, gateWhy(n)), undefined, firstMs);
  // A signal while it measured its first window: the run is ending.
  if (finished || stopping) {
    opened?.close();
    await halt();
  }
  gate = opened;
}
const started = Date.now();
const seconds = (ms: number) => `${(ms / 1000).toFixed(0)}s`;
/** How a group of files ended: its exit status, how long it took, and how many files it ran when the reporter says. */
interface Part {
  code: number;
  ms: number;
  n?: number;
}
// Every group runs, whatever the one before returns.
const typesStart = Date.now();
const types: Part = { code: QUICK ? await node([createRequire(import.meta.url).resolve('typescript/bin/tsc'), '--noEmit', '-p', PROJECT], env) : 0, ms: Date.now() - typesStart };
if (stopping) await halt();
// Unit and CLI files run in one node --test process, so the CLI files fill the slots beside the unit files' longest.
const kept = ordered ? store : null;
/** The times each phase starts its files by, longest first; null for node --test's path order. End-to-end files start by given times only. */
const order = ordered ? (givenTimes ?? (store ? lastTimes : null)) : null;
admission.filesStarted();
const first = await files([...unitFiles, ...cliFiles], UNIT, withBlocks(readsEnv), order);
const unit = first.tier('unit', unitFiles);
const cli = first.tier('cli', cliFiles);
if (stopping) await halt();
/** The tests that left themselves out: each one's file and name. */
const testsLeft = leftOut();
/** What a phase teaches of its files' times: each file that passed whole and left nothing holding its output, less what the gate held it. */
const taught = (times: FileTime[] | null) => ownTimes((times ?? []).filter((x) => !leftHolding.some((l) => l.file === relative(PROJECT, x.file)) && !testsLeft.some((l) => l.file === relative(PROJECT, x.file))), gate?.held() ?? new Map(), (f) => relative(PROJECT, f));
// For the next runs' order and cost.
record(first.times);
/** The CPU time each unit and CLI file used, and those past their limits. */
const cpuUsed = cpuTimes(outputsDir, (f) => relative(PROJECT, f));
const limits = cpuLimits();
const slow = limits ? pastLimit(cpuUsed, limits, !!gate?.stats().held) : [];
const last = await files(e2eFiles, E2E, coverageDir ? coverageEnv : withBlocks({}), givenTimes && order);
const e2e = last.tier('e2e', e2eFiles);
record(last.times);
remember();
/** The coverage map written for callboard check: how many files it maps, and which test files' coverage is incomplete. */
let mapped: { files: number; incomplete: string[]; cut: string[] } | { error: string } | null = null;
if (mapOut && coverageDir) {
  try {
    const m = writeCoverageMap(coverageDir, e2eFiles, mapOut);
    mapped = { files: Object.keys(m.files).length, incomplete: m.incomplete, cut: m.cut ?? [] };
  } catch (e) {
    mapped = { error: (e as Error).message };
  }
}
if (stopping) await halt();
// Each process's own status counts, whatever its tiers say: a failure no tier was blamed for still fails the run.
const partial = testsLeft.length + e2eLeft.length > 0;
/** Every file given was left out: such a run checked nothing. */
const ranNothing = e2eLeft.length > 0 && !unitFiles.length && !cliFiles.length;
const reported = (!partial || reportPartial()) && reportSpared() && reportPick();
/** What tests read that the declaration does not say they do, a line each. */
const undeclared = readsDir && decl ? undeclaredReads(readsOf(readsDir), decl) : [];
for (const l of undeclared) process.stderr.write(`${l}\n`);
const failed = types.code || first.code || last.code || unit.code || cli.code || e2e.code || (ranNothing || !reported || undeclared.length || (slow.some((x) => x.fails) && !inCi) ? 1 : 0);
const took = seconds(Date.now() - started);
if (givenTimes) process.stdout.write(`\n${[...taught(first.times), ...taught(last.times)].map(([f, ms]) => fileTimeLine(f, ms)).join('\n')}\n`);
const held = gate ? gateLine(gate.stats()) : null;
// A quick check says the same in its summary, at the end.
// GitHub shows these on the PR, and Callboard's prompt to its author names them.
if (process.env['GITHUB_ACTIONS'] === 'true') for (const l of errorAnnotations([...(first.times ?? []), ...(last.times ?? [])], PROJECT)) process.stdout.write(`${l}\n`);
process.stdout.write(`\n${QUICK ? `Quick check took ${took}.` : `${suiteHead()}\n${tierLines().join('\n')}`}\nChecking that the run left nothing behind:\n`);
const check = await node(['--test', join(ROOT, 'test', 'leftovers.check.ts')], env);
if (stopping) await halt();
admission.finished(memory);
if (QUICK) process.stdout.write(`\n${quickSummary()}\n`);
finish();
process.exit(failed || check);

/**
 * Runs files in one node --test process, n at once, and resolves with its
 * exit status and how the files of a tier among them ended. The reporter
 * names each file that ran, so a glob's files count by their own names: a
 * tier failed when a file of its failed, or when the process failed with no
 * file to blame; it took until its last file ended. A run that names a
 * reporter of its own (npm test -- --test-reporter=...) keeps it alone, and
 * each tier gets the process's status and time. node --test starts files in
 * the order of their paths, whatever order they are given in; given times to
 * order them by, as a run that passes no options of its own is, the files
 * run under test/ordered.ts instead, longest first by those times
 * (test/file-times.ts).
 */
async function files(list: string[], n: number, extra: NodeJS.ProcessEnv = {}, order: Map<string, number> | null = null): Promise<{ code: number; tier: (t: Tier, given: string[]) => Part; times: FileTime[] | null }> {
  if (!list.length) return { code: 0, tier: () => ({ code: 0, ms: 0 }), times: null };
  const out = join(root, `tier-times-${list.length}.json`);
  const own = given.some((a) => !a.files && a.text.startsWith('--test-reporter'));
  // node --test's own reporter: spec on a terminal, tap otherwise, as when none is named.
  const shown = process.stdout.isTTY ? 'spec' : 'tap';
  const reporters = own ? [] : [`--test-reporter=${shown}`, '--test-reporter-destination=stdout', `--test-reporter=${join(ROOT, 'test', 'tier-times.ts')}`, `--test-reporter-destination=${out}`];
  const how = order
    ? [join(ROOT, 'test', 'ordered.ts'), `--concurrency=${n}`, `--reporter=${shown}`, `--times=${out}`, '--', ...longestFirst(list, order)]
    : ['--test', `--test-concurrency=${n}`, ...reporters, ...argsFor(list)];
  const begin = Date.now();
  const running = node([...outputArgs, ...(readsDir ? [readsPreload] : []), ...(gate?.args ?? []), ...how], { ...env, CALLBOARD_TEST_OUTPUTS: outputsDir, ...gate?.env, ...extra });
  const endWatch = watchBudgets(active!.child.pid!, list, lastTimes);
  const exit = await running;
  const over = await endWatch();
  overran.push(...over);
  // A file the runner ended failed, whatever its process said: one that cleans up at the signal may exit 0.
  const code = exit || (over.length ? 1 : 0);
  const ms = Date.now() - begin;
  let times: FileTime[] | null = null;
  try {
    if (!own) times = JSON.parse(readFileSync(out, 'utf8')) as FileTime[];
  } catch {
    /* no times: each tier gets the process's status and time */
  }
  const overPaths = new Set(over.map((f) => resolve(PROJECT, f)));
  for (const x of times ?? []) if (overPaths.has(x.file)) x.failed = true;
  const blamed = times?.some((x) => x.failed) ?? false;
  return {
    code,
    times,
    tier: (t, given) => {
      if (!given.length) return { code: 0, ms: 0 };
      if (!times) return { code, ms };
      const mine = times.filter((x) => tierOf(x.file) === t);
      return { code: mine.some((x) => x.failed) || (code && !blamed) ? 1 : 0, ms: mine.length ? Math.max(...mine.map((x) => x.end)) - begin : ms, n: mine.length };
    },
  };
}

/** Records what a phase taught of its files' times, and the CPU time each used. A run with options of its own records nothing. */
function record(times: FileTime[] | null): void {
  if (!kept || !times) return;
  const own = taught(times);
  recordTimes(kept.dir, kept.project, PROJECT, own);
  recordTimes(kept.dir, kept.project, PROJECT, new Map([...cpuTimes(outputsDir, (f) => relative(PROJECT, f))].filter(([f]) => own.has(f))), CPU_FILE);
}

/** Keeps what the run's files ran, and which failed, for later picks (test/blocks.ts). */
function remember(): void {
  const common = areas ? commonGitDir(PROJECT) : null;
  if (!common || inCi) return;
  const ran = [...(first.times ?? []), ...(last.times ?? [])];
  const rel = (f: string) => relative(PROJECT, f);
  const whole = ordered ? new Set(taught(ran).keys()) : new Set<string>();
  // A file that skipped a test adds what it ran, but clears no failure: the skipped test may be the one that failed.
  const teaches = new Map(ran.filter((x) => whole.has(rel(x.file))).map((x): [string, Taught] => [rel(x.file), x.skipped ? 'add' : 'replace']));
  try {
    saveFailed(common, topOf(PROJECT), ran.filter((x) => x.failed).map((x) => rel(x.file)).filter((f) => suite.includes(f)), [...teaches].filter(([, how]) => how === 'replace').map(([f]) => f));
    if (!blocksDir || !teaches.size) return;
    // A file edited or committed as the run went may not be the text that ran.
    const now = committed();
    saveRecords(common, blocksDir, teaches, new Map([...committedFirst!].filter(([f, blob]) => now.get(f) === blob)), (f) => readFileSync(join(PROJECT, f), 'utf8'));
  } catch (e) {
    process.stderr.write(`what the tests ran is not recorded for later picks: ${(e as Error).message}\n`);
  }
}

/** The tests that recorded that they left themselves out (noSockets in test/sockets.ts), by file and name. */
function leftOut(): { file: string; name: string }[] {
  if (!noSocketsWhy || !existsSync(socketTests)) return [];
  const all = readFileSync(socketTests, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { file: string; name: string });
  const key = (x: { file: string; name: string }) => `${x.file}: ${x.name}`;
  return all.map((x) => ({ file: relative(PROJECT, x.file), name: x.name })).sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

/** Tells callboard check what the run left out (PartialRun in src/core/check.ts), when it runs this; false when it cannot, as its record would call the run whole. */
function reportPartial(): boolean {
  if (!partialOut) return true;
  try {
    writeFileSync(partialOut, JSON.stringify({ why: noSocketsWhy, tests: testsLeft.map((x) => `${x.file}: ${x.name}`), files: e2eLeft }));
    return true;
  } catch (e) {
    process.stderr.write(`cannot write what this run left out to ${partialOut}: ${(e as Error).message}\n`);
    return false;
  }
}

/** Tells callboard check which unit and CLI files the change's scope left out, when it runs this; false when it cannot, as its record would say they ran. */
function reportSpared(): boolean {
  if (!leftFile || !sparedFiles.length) return true;
  try {
    writeFileSync(leftFile, JSON.stringify(sparedFiles));
    return true;
  } catch (e) {
    process.stderr.write(`cannot write what this run left out to ${leftFile}: ${(e as Error).message}\n`);
    return false;
  }
}

/** Tells callboard check that the run was a pick, the commit it started from, and its end-to-end files; false when it cannot, as its record would name neither. */
function reportPick(): boolean {
  if (!pickOut || !changed) return true;
  try {
    writeFileSync(pickOut, JSON.stringify({ from: changed.start.commit, e2e: e2eFiles }));
    return true;
  } catch (e) {
    process.stderr.write(`cannot write what this run picked to ${pickOut}: ${(e as Error).message}\n`);
    return false;
  }
}

/** The project's declaration, when it says what some tests read (a class's "tests", a set apart); null otherwise. */
function declaration(): ScopeDecl | null {
  let text: string;
  try {
    text = readFileSync(join(PROJECT, SCOPE_FILE), 'utf8');
  } catch {
    return null;
  }
  const d = parseScopeDecl(text);
  return 'error' in d || !(d.apart?.length || d.classes.some((c) => c.tests)) ? null : d;
}

/** The project's limits on its files' CPU time, or null when it sets none. */
function cpuLimits(): CpuLimits | null {
  const at = join(PROJECT, CPU_LIMITS_FILE);
  return existsSync(at) ? asCpuLimits(readFileSync(at, 'utf8')) : null;
}

/** The unit and CLI files the change's scope left out, by name, and why: most of them as all but those that ran. */
function sparedLines(): string[] {
  const total = suite.filter((f) => !isE2e(f)).length;
  return spared.flatMap((l) => {
    const ran = suite.filter((f) => !isE2e(f) && !sparedFiles.includes(f));
    const most = l.files.length > 20 && spared.length === 1 && ran.length <= 20;
    return [`  left out ${l.files.length} of ${total} unit and CLI files${most ? ', every one but those named here' : ''}: ${l.why}:`, ...(most ? ran : l.files).map((f) => `    ${f}`)];
  });
}

/** Everything the run left out, by name, for its summary: no line when it left nothing out. */
function leftOutLines(): string[] {
  if (!partial) return [];
  return [`  left out, as ${noSocketsWhy}, for a run outside the agent's sandbox:`, ...testsLeft.map((x) => `    ${x.file}: ${x.name}`), ...e2eLeft.map((f) => `    ${f}`)];
}

/** A full run's first line. One that left tests out says how it ended here, as its tiers alone would read as a whole pass. */
function suiteHead(): string {
  if (ranNothing) return `Suite failed, in ${took}: every file it was given needs a socket, so it ran nothing`;
  if (partial) return failed ? `Suite failed, in ${took}, and left tests out` : `Suite passed in part, in ${took}: it does not cover what it left out`;
  return `Suite took ${took}:`;
}

/** The files and leftover processes the run ended, for its summary: no line when there are none. */
function endedLines(): string[] {
  const left = leftHolding.map((l) => `  ended, left holding the output of a file that had ended: ${l.file} (${l.commands.join('; ')})`);
  const reads = undeclared.length ? [`  failed, as ${undeclared.length === 1 ? 'a test reads' : 'tests read'} what ${SCOPE_FILE} does not say:`, ...undeclared.map((l) => `    ${l}`)] : [];
  const past = (files: PastLimit[], head: string, tail = '') => (files.length ? [`  ${head}past the limit on a file's CPU time (${CPU_LIMITS_FILE})${tail}:`, ...files.map((x) => `    ${pastLimitLine(x)}`)] : []);
  const cpu = inCi
    ? past(slow, '', ', which a slower machine is not held to')
    : [...past(slow.filter((x) => x.fails), 'failed, '), ...past(slow.filter((x) => !x.fails), '', ', by less than a busy machine can add, as this one was')];
  return [...reads, ...cpu, ...left, ...(overran.length ? [`  ended past ${overran.length === 1 ? 'its budget' : 'their budgets'}: ${overran.join(', ')}`] : [])];
}

/** Each tier the run ran: how many files, how many at once, how it ended, and how long it took. */
function tierLines(): string[] {
  // The files the reporter saw run, or else the files named.
  const result = (given: string[], p: Part) => (given.length ? `${p.n ?? given.length}, ${p.code ? 'failed' : 'passed'} in ${seconds(p.ms)}` : 'none');
  return [
    `  unit and CLI files, ${UNIT} at once:`,
    `    unit files: ${result(unitFiles, unit)}`,
    `    CLI files: ${result(cliFiles, cli)}`,
    e2eLeft.length ? `  end-to-end files: none run, ${e2eLeft.length} left out` : `  end-to-end files, ${E2E} at once: ${result(e2eFiles, e2e)}`,
    ...leftOutLines(),
    ...endedLines(),
    ...(held ? [`  CPU gate: ${held}`] : []),
    ...(mapped ? [`  coverage map: ${'error' in mapped ? `not written: ${mapped.error}` : `${mapped.files} files${mapped.incomplete.length ? `; incomplete for ${mapped.incomplete.join(', ')}, which run for every mapped change` : ''}${mapped.cut.length ? `; a signal ended a process of ${mapped.cut.length} more file${mapped.cut.length === 1 ? '' : 's'} once all it ran was written` : ''}`}`] : []),
  ];
}

/** What the change's scope says, for a quick check's summary: none without a declaration. */
function scopeLines(): string[] {
  if (CHANGED || !scoped || scoped.kind === 'undeclared') return [];
  if (scoped.kind === 'unknown') return [`  scope: unknown (${scoped.why}), so this change needs the full check, which a quick check does not cover: run callboard check --task ${process.env['CALLBOARD_TASK'] ?? '<task>'}`];
  // callboard check --quick passes the commit a PR's need was measured from, which needs no repeating.
  const at = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(scoped.baseRef) ? `against ${scoped.baseRef.slice(0, 12)}` : `against ${scoped.baseRef} at ${scoped.base.slice(0, 12)}`;
  const need = scoped.scope.need;
  const head = need.kind === 'full'
    ? byCi ? `  scope: this change needs the full check (${at}), which CI runs once the review converges. Why:` : `  scope: this change needs the full check (${at}), which a quick check does not cover: run callboard check --task ${process.env['CALLBOARD_TASK'] ?? '<task>'}. Why:`
    : `  scope: this change needs ${needWords(need)} (${at}). Why:`;
  const on = scoped.on ? [`  ${builtOnSentence(scoped.on)}`] : [];
  return [head, ...(scoped.scope.reasons.length ? reasonLines(scoped.scope.reasons) : ['no change']).map((l) => `    ${l}`), ...on];
}

/** What a quick check ran and how each part ended, for a review round to quote. */
function quickSummary(): string {
  const result = (p: Part) => `${p.code ? 'failed' : 'passed'} in ${seconds(p.ms)}`;
  const every = (files: string[], kind: Tier) => {
    const extra = files.filter((f) => !suite.includes(f));
    const there = suite.filter((f) => tierOf(f) === kind);
    const ran = there.filter((f) => files.includes(f)).length;
    return `${ran === there.length ? `every one in test/ (${there.length})` : `${ran} of ${there.length}`}${extra.length ? `, and ${extra.join(', ')}` : ''}`;
  };
  const none = (kind: Tier) => {
    const n = sparedFiles.filter((f) => tierOf(f) === kind).length;
    return n ? `none run, ${n} left out` : 'none';
  };
  const picked = changed && scoped?.kind === 'scoped' ? [`  picked for what changed since ${startWords(changed.start, scoped.baseRef)}:`, ...changedLines(changed, costs.cpu).map((l) => `  ${l}`)] : [];
  return [
    `Quick check ${failed || check ? 'failed' : partial ? 'passed in part' : 'passed'} (${QUICK_COMMAND}, ${took}):${partial ? ' it does not cover what it left out' : ''}`,
    `  typecheck (tsc --noEmit): ${result(types)}`,
    `  unit files: ${unitFiles.length ? `${result(unit)}, ${every(unitFiles, 'unit')}` : none('unit')}`,
    `  CLI files: ${cliFiles.length ? `${result(cli)}, ${every(cliFiles, 'cli')}` : none('cli')}`,
    ...sparedLines(),
    ...picked,
    e2eLeft.length ? `  end-to-end files: none run, ${e2eLeft.length} left out` : e2eFiles.length ? `  end-to-end files: ${result(e2e)}, ${e2eFiles.length} (${E2E} at once):` : scoped?.kind === 'scoped' && scoped.scope.need.kind === 'quick' ? '  end-to-end files: none: the change needs none, and none were named' : '  end-to-end files: none named',
    ...e2eFiles.map((f) => `    ${f}${ruled.includes(f) ? (named.includes(f) ? ' (the scope gives it, and named)' : ' (the scope gives it)') : ''}`),
    ...leftOutLines(),
    ...endedLines(),
    ...scopeLines(),
    ...(held ? [`  CPU gate: ${held}`] : []),
    `  left behind: ${check ? 'see the failure above' : 'nothing'}`,
  ].join('\n');
}
