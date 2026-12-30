// Shared setup for end-to-end and CLI tests: an isolated Callboard home, a
// git repo with the bridge, fake-harness profiles, and a CLI runner, which
// runs most commands in the test's own process (see spawned). Everything a test
// creates lives in one temp directory, which its cleanup removes with the
// tmux sessions the test started, whether the test passed or failed.
import { type ChildProcess, spawn } from 'node:child_process';
import { execFileSync, spawnSync } from '../src/spawn.ts';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { type ClientRequest, type IncomingMessage, type RequestOptions, request } from 'node:http';
import { after, beforeEach } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { availableParallelism, loadavg } from 'node:os';
import { stripTypeScriptTypes } from 'node:module';
import { basename, join, resolve } from 'node:path';
import { runInProcess } from './inprocess.ts';
import { ensureExclude } from '../src/launch.ts';
import { TEST_CLOCK, advanceClock, clockText, parseClock } from '../src/clock.ts';
import { claimTag, defaultSocket, killServer, killSessions, ownSharedSessions, releaseTag, serverRunning, serverSocket, tagFree, takenTags, tagOf, testServer } from './tmux-server.ts';

import { markTeardown } from './coverage.ts';
import { offline } from './offline.ts';
import { ownRoot } from './place.ts';
export { killServer, serverSocket, testServer } from './tmux-server.ts';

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
const BIN = join(ROOT, 'bin', 'callboard');

/**
 * Whether e.cb and its kin run a command as bin/callboard in a process of its
 * own, because what it does outlives the call or is the process's own:
 * watch and console serve and loop on the event loop; notify-run and check
 * supervise a child on it; lanes run hands the terminal to the command it runs; and a
 * simulated crash (CALLBOARD_CRASH_AT) ends the process where it stands, with
 * no cleanup run. Every other command runs in the test's process
 * (test/inprocess.ts), which spares each call Node's start-up and the
 * loading of every module. A test that checks the binary itself (its exit on
 * a signal, a command that waits while the test acts) spawns it: cbAsync, or
 * spawn(BIN) in the test. CALLBOARD_TEST_SPAWN=1 spawns every command, to
 * compare.
 */
export function spawned(args: string[], env: NodeJS.ProcessEnv): boolean {
  return SPAWN_ALL || Boolean(env['CALLBOARD_CRASH_AT']) || ['watch', 'console', 'notify-run', 'check'].includes(args[0] ?? '') || (args[0] === 'lanes' && args[1] === 'run');
}
const SPAWN_ALL = process.env['CALLBOARD_TEST_SPAWN'] === '1';

/**
 * Where the time of each end-to-end test goes, when CALLBOARD_TEST_PROFILE
 * names a file: one JSON line per test environment at its cleanup, with the
 * milliseconds spent in setup, in Callboard commands (by command; tick on its
 * own), in tmux calls, in waitFor's predicates and sleeps, and in cleanup,
 * and the number of turns its sessions took (n:turns). The journal's
 * measurements of the suite come from it.
 */
const PROFILE = process.env['CALLBOARD_TEST_PROFILE'] || '';
let prof: Record<string, number> = {};
function timed<T>(key: string, fn: () => T): T {
  if (!PROFILE) return fn();
  const t0 = performance.now();
  try {
    return fn();
  } finally {
    prof[key] = (prof[key] ?? 0) + performance.now() - t0;
    prof[`n:${key}`] = (prof[`n:${key}`] ?? 0) + 1;
  }
}
function addTime(key: string, ms: number): void {
  if (PROFILE) prof[key] = (prof[key] ?? 0) + ms;
}

export interface Env {
  dir: string;
  /** The environment Callboard runs with in this test. */
  env: NodeJS.ProcessEnv;
  home: string;
  repo: string;
  tag: string;
  /**
   * Runs a Callboard command against this test's home, from its repository,
   * and returns its output (standard output, then standard error); throws
   * when it exits non-zero. It runs in this process unless spawned(args).
   */
  cb: (...args: string[]) => string;
  /** The same with more environment, its exit status returned; cbIn with standard input, cbAt from another directory. */
  cbRaw: (env: Record<string, string>, ...args: string[]) => { status: number | null; out: string };
  cbIn: (input: string | undefined, env: Record<string, string>, ...args: string[]) => { status: number | null; out: string };
  cbAt: (cwd: string, ...args: string[]) => { status: number | null; out: string };
  profile: (name: string, scripts?: { author?: unknown[]; reviewer?: unknown[]; worker?: unknown[] }) => string;
  git: (...args: string[]) => string;
  /** waitFor with a `callboard tick` on every pass (at most one every TICK_EVERY_MS): for what only a reconciliation pass makes happen. */
  tickUntil: <T>(what: string, pred: () => T, opts?: { budget?: number }) => Promise<Exclude<T, Falsy>>;
  /**
   * The tmux server this test's Callboard runs sessions on (tmux -L), a
   * server of its own that the cleanup kills; '' with
   * CALLBOARD_TEST_SHARED_TMUX=1, which keeps the user's default server.
   */
  server: string;
  /** Runs tmux on this test's server; throws when tmux fails. */
  tmux: (...args: string[]) => string;
  sessions: () => string[];
  cleanup: () => void;
  /**
   * Runs fn at the start of the cleanup, before the sessions and the
   * directory go: for a process the test started (a watcher, a console)
   * that would otherwise write into the home after it is removed.
   */
  stopFirst: (fn: () => void) => void;
  /** The test clock file every Callboard process of this test reads; null outside a run of npm test. */
  clock: string | null;
  /** Rewrites the fake /proc files Callboard reads memory from (sizes in GiB, pressure in percent). */
  memory: (m: { available: number; total?: number; swapTotal?: number; swapFree?: number; pressure?: number }) => void;
}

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

/** Cleanups not yet run, so a process that exits early still runs them. */
const pending = new Set<() => void>();
let hooked = false;
function track(fn: () => void): () => void {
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

/**
 * Records a line in a run file: a Callboard home's tag (tags.txt), for the
 * run's sweep and leftover check, and a home that runs its sessions on the
 * default server (shared.txt: its tag and the server's socket), whose own
 * sessions there the sweep ends.
 */
function record(file: 'tags.txt' | 'shared.txt', line: string): void {
  const run = process.env['CALLBOARD_TEST_TMP'];
  if (!run) return;
  try {
    appendFileSync(join(run, file), `${line}\n`);
  } catch {
    /* not a run made by test/run.ts */
  }
}

/**
 * A new test directory for setup, whose home (<dir>/home) takes a tag no
 * real Callboard home and no other test has (tagFree), and claims it
 * (claimTag), so no other test home, in this run or another, can take it
 * until setup's cleanup lets go of it. A home's tag is 4 hex digits of a
 * hash of its path, so a run's hundred homes would sometimes take a real
 * home's, or another test's, and the test's sessions would be named like
 * theirs. A directory whose home would is removed, and another made.
 */
export function freeHomeDir(taken = takenTags(), make = () => mkdtempSync(join(testRoot(), 'cb-e2e-'))): { dir: string; tag: string } {
  for (let i = 0; i < 100; i++) {
    const dir = make();
    try {
      const tag = tagOf(join(dir, 'home'));
      if (!taken.has(tag) && claimTag(tag, dir)) {
        // A server already named for it is a home's from a runner that makes no claims, or one that outlived its home's cleanup.
        if (tagFree(tag, taken)) return { dir, tag };
        releaseTag(tag, dir);
      }
    } catch (e) {
      // A claim that cannot be made (a claims directory this process may not write, say): no cleanup takes the directory yet.
      rmSync(dir, { recursive: true, force: true });
      throw e;
    }
    rmSync(dir, { recursive: true, force: true });
  }
  throw new Error('no free Callboard home tag in 100 tries');
}

/**
 * Whether this process runs a CLI file (test/cli-*.test.ts; node --test runs
 * each file in a process of its own): its tests run Callboard commands with
 * no session, so they run beside the unit files (test/run.ts).
 */
const CLI_FILE = basename(process.argv[1] ?? '').startsWith('cli-');

/**
 * A test environment: a Callboard home of its own, a repository, and a
 * tmux server (see Env). `tries` are directories setup takes its home in
 * first, in order, as freeHomeDir would make them: for a test that forces
 * two homes onto one tag.
 */
export function setup(t: Cleanup, opts: { tries?: string[] } = {}): Env {
  const began = performance.now();
  prof = {};
  const tries = [...(opts.tries ?? [])];
  const { dir, tag } = freeHomeDir(takenTags(), () => tries.shift() ?? mkdtempSync(join(testRoot(), 'cb-e2e-')));
  record('tags.txt', tag);
  // Until the cleanup below is in place, a step that fails (in a sandbox
  // that refuses a spawn, say) or a signal still takes the directory and
  // lets go of the tag.
  let made = false;
  const unmade = track(() => {
    if (made) return;
    rmSync(dir, { recursive: true, force: true });
    releaseTag(tag, dir);
  });
  t.after(unmade);
  const home = join(dir, 'home');
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  // Sessions and Callboard keep their temp files here too, so the cleanup takes them.
  mkdirSync(join(dir, 'tmp'));
  const git = (...a: string[]) => timed('git', () => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim());
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.invalid');
  git('config', 'user.name', 'T');
  writeFileSync(join(repo, 'spec.md'), 'milestone spec\n');
  git('add', '.');
  git('commit', '-qm', 'init');
  // No standard input: Codex's sandbox fails a synchronous spawn that pipes one (spawnSync EPERM), though the child ran.
  execFileSync('bash', [join(ROOT, 'bridge', 'install.sh')], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'] });
  // Memory as Callboard sees it comes from files the test controls, so no
  // test depends on, or waits for, the machine's real memory.
  const proc = { meminfo: join(dir, 'proc-meminfo'), pressure: join(dir, 'proc-pressure'), mounts: join(dir, 'proc-mounts') };
  const memory: Env['memory'] = (m) => {
    writeFileSync(proc.meminfo, meminfo(m));
    writeFileSync(proc.pressure, pressureFile(m.pressure ?? 0));
  };
  memory({ available: 64, total: 96 });
  writeFileSync(proc.mounts, '');
  const env: NodeJS.ProcessEnv = {
    ...process.env, CALLBOARD_HOME: home, TMPDIR: join(dir, 'tmp'),
    CALLBOARD_MEMINFO: proc.meminfo, CALLBOARD_PRESSURE: proc.pressure, CALLBOARD_MOUNTS: proc.mounts,
    // Nor /dev/shm, where other runs keep their files, which `cleanup tests` would remove. A test of it names a directory of its own.
    CALLBOARD_SHM: join(dir, 'no-shm'),
  };
  // Callboard's clock, which the test advances instead of waiting (see
  // advance). Callboard reads it only for a home inside a run's cb-run-*
  // root, so outside npm test the variable is not set at all.
  // A pass waits for the fake gh as long as it takes: on a busy machine it can take seconds. A test of a slow GitHub sets it lower.
  env['CALLBOARD_GITHUB_WAIT_MS'] = '60000';
  delete env['CALLBOARD_TEST_CLOCK'];
  let clock: string | null = null;
  if (resolve(dir).split('/').some((part) => part.startsWith('cb-run-'))) {
    clock = join(dir, 'clock');
    writeFileSync(clock, clockText({ offset: startOffset(), frozenAt: null }));
    env['CALLBOARD_TEST_CLOCK'] = clock;
  }
  // Callboard under test sweeps its own temp directory, not the whole run's.
  delete env['CALLBOARD_TEST_TMP'];
  // callboard tests, and the console's test queue, read the test's own queue, never the developer's.
  mkdirSync(join(dir, 'test-queue'), { recursive: true });
  env['CALLBOARD_TEST_QUEUE'] = join(dir, 'test-queue');
  // A tmux server of the test's own: tmux runs one command at a time per
  // server, so tests on a shared server queue behind each other and behind
  // the developer's sessions, and their cleanup would run there too.
  const server = process.env['CALLBOARD_TEST_SHARED_TMUX'] === '1' ? '' : testServer(tag);
  // The default server this test shares, as tmux resolves it for Callboard here.
  const socket = server ? '' : defaultSocket();
  if (!server) record('shared.txt', `${tag}\t${socket}`);
  if (server) env['CALLBOARD_TMUX_SERVER'] = server;
  else delete env['CALLBOARD_TMUX_SERVER'];
  const onServer = (args: string[]) => [...(server ? ['-L', server] : []), ...args];
  const tmux = (...args: string[]) => timed('tmux', () => execFileSync('tmux', onServer(args), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  // A session Callboard launched (an author running these tests) exports its
  // own identity; the sessions under test must not inherit it.
  for (const k of ['CALLBOARD_CRASH_AT', 'CALLBOARD_CRASH_ROLE', 'CALLBOARD_PAUSE_AT', 'CALLBOARD_PAUSE_DIR', ...IDENTITY]) delete env[k];
  const cbRaw = (extra: Record<string, string>, ...args: string[]) => cbIn(undefined, extra, ...args);
  // Run from the primary checkout, as the developer would, unless told
  // otherwise; a signal resolves its revision in the directory it is run from.
  // The output is standard output, then standard error, as from a spawn.
  const run = (cwd: string, input: string | undefined, extra: Record<string, string>, args: string[]) => timed(args[0] === 'tick' ? 'tick' : `cb:${args[0] ?? ''}`, () => {
    if (spawned(args, { ...env, ...extra })) {
      const r = spawnSync(BIN, args, { cwd, env: { ...env, ...extra }, encoding: 'utf8', input: input ?? '' });
      return { status: r.status, out: (r.stdout ?? '') + (r.stderr ?? '') };
    }
    const r = runInProcess(args, { cwd, env: { ...env, ...extra }, stdin: input ?? '' });
    return { status: r.status, out: r.stdout + r.stderr };
  });
  const cbIn = (input: string | undefined, extra: Record<string, string>, ...args: string[]) => run(repo, input, extra, args);
  const cbAt = (cwd: string, ...args: string[]) => run(cwd, undefined, {}, args);
  const cb = (...args: string[]) => {
    const r = cbRaw({}, ...args);
    if (r.status !== 0) throw new Error(`callboard ${args.join(' ')} exited ${r.status}: ${r.out}`);
    return r.out;
  };
  const sessions = () => {
    const r = timed('tmux', () => spawnSync('tmux', onServer(['list-sessions', '-F', '#{session_name}']), { encoding: 'utf8' }));
    return (r.stdout ?? '').split('\n').filter((s) => s.startsWith(tag));
  };
  // Only this test's own server; on the default server, only the sessions
  // with this test's tag that work inside its directory, by id.
  const killOwn = () => {
    if (server) killServer(server);
    else killSessions(socket, ownSharedSessions(socket, tag, dir));
  };
  // Whether this test started a tmux server (or, on the shared server, a
  // session), looked at before anything ends it: a CLI file's test fails if
  // it did (see below), even when it called e.cleanup() itself.
  let startedTmux = false;
  const lookForTmux = () => {
    if (CLI_FILE && !startedTmux) startedTmux = server ? serverRunning(server) || existsSync(serverSocket(server)) : sessions().length > 0;
  };
  const first: (() => void)[] = [];
  const cleanup = track(() => {
    const c0 = performance.now();
    lookForTmux();
    // The sessions' turns, as their prompt hooks reached Callboard: what the fake agents' own cost scales with.
    if (PROFILE) {
      try {
        prof['n:turns'] = rows<{ n: number }>(e, "SELECT COUNT(*) AS n FROM hook_events WHERE event = 'UserPromptSubmit'")[0]!.n;
      } catch {
        /* no database: no command ran */
      }
    }
    for (const f of first) {
      try {
        f();
      } catch {
        /* best effort, like the rest of the cleanup */
      }
    }
    killOwn();
    removeHomeDir(dir, home);
    // A session started while the directory was going: end it too.
    killOwn();
    // Only now, with its server gone, may another home take the tag.
    releaseTag(tag, dir);
    if (PROFILE) {
      addTime('cleanup', performance.now() - c0);
      const name = (t as { fullName?: string; name?: string }).fullName ?? (t as { name?: string }).name ?? '';
      const line = { file: process.argv[1] ? process.argv[1].slice(ROOT.length + 1) : '', test: name, total: performance.now() - began, ...prof };
      appendFileSync(PROFILE, `${JSON.stringify(line)}\n`);
      prof = {};
    }
  });
  made = true;
  // A CLI file's test that started a session, or only a tmux server, fails:
  // it belongs in an end-to-end file. Hooks run in the order they were
  // added, so this looks before the cleanup ends the server; an earlier
  // e.cleanup() looked before it did.
  if (CLI_FILE) {
    t.after(() => {
      lookForTmux();
      if (startedTmux) throw new Error(`this test started a tmux ${server ? `server (${server})` : 'session'}; a test that does belongs in a test/e2e-*.test.ts file, not a CLI file`);
    });
  }
  // Where coverage is recorded, what the test's processes start once its body has ended does not count against the map (test/coverage.ts).
  t.after(() => {
    markTeardown(home);
    cleanup();
  });
  const e: Env = {
    dir, env, home, repo, tag, cb, cbRaw, cbIn, cbAt, git, sessions, cleanup, memory, clock, server, tmux,
    stopFirst: (fn) => void first.push(fn),
    profile(name, scripts = {}) {
      const p = join(dir, `profile-${name}`);
      mkdirSync(p, { recursive: true });
      if (scripts.author) writeFileSync(join(p, 'author.script.json'), JSON.stringify(scripts.author));
      if (scripts.reviewer) writeFileSync(join(p, 'reviewer.script.json'), JSON.stringify(scripts.reviewer));
      if (scripts.worker) writeFileSync(join(p, 'worker.script.json'), JSON.stringify(scripts.worker));
      return p;
    },
    tickUntil: (what, pred, opts = {}) => waitFor(what, pred, { ...opts, env: e, tick: true }),
  };
  // No daily digest: left at its default, 18:00 in the machine's zone, a run
  // that crosses it (or a test's own advance) would write one for whatever the
  // test closed, and attention would list it. A test about the digest sets
  // digest.at on its workspace, which wins over this.
  cb('pref', 'set', 'digest.at', 'off');
  addTime('setup', performance.now() - began);
  return e;
}

/**
 * Where a test home's clock starts, as an offset from the real one: 0, or
 * with CALLBOARD_TEST_MIDNIGHT=1, what takes it to a minute before the next
 * local midnight. A run of the suite with it finds the tests that fail when
 * a run crosses midnight, which otherwise fail once in a while, late in the
 * evening. The clock is then up to a day ahead of the real one, so a test
 * that gives Callboard a time or a file's modification time takes it from
 * clockNow(e), not from Date.now(). In the last minute of a day it starts at
 * the real time, never behind it.
 */
function startOffset(): number {
  if (process.env['CALLBOARD_TEST_MIDNIGHT'] !== '1') return 0;
  const now = Date.now(); // read once: midnight may pass between two readings
  return Math.max(0, new Date(now).setHours(24, 0, 0, 0) - 60_000 - now);
}

function clockFile(e: Env): string {
  if (!e.clock) throw new Error('this test advances Callboard\'s clock, which Callboard reads only in a run of npm test (test/run.ts); run it as: npm test -- <file>');
  return e.clock;
}

/**
 * Moves Callboard's clock forward by ms for every process of this test: the
 * CLI, the watcher, the console, and the hooks of the sessions it launched.
 * A wait on that clock (close-grace, the lock wait) ends at once.
 */
export function advance(e: Env, ms: number): void {
  advanceClock(clockFile(e), ms);
}

/** The time now on Callboard's clock in this test, in milliseconds. */
export function clockNow(e: Env): number {
  if (!e.clock) return Date.now();
  const c = parseClock(readFileSync(e.clock, 'utf8'));
  return (c.frozenAt ?? Date.now()) + c.offset;
}

/**
 * A frozen Callboard clock for a test that runs Callboard in its own process
 * (and the commands it spawns), with CALLBOARD_HOME inside the test's temp
 * root (tempDir): CALLBOARD_TEST_CLOCK names a file in dir, frozen at the
 * real time now (see startOffset), until the test ends. Time moves only by advance, and by
 * Callboard's own waits, each of which moves it by its length and returns
 * at once (src/clock.ts): a duration the test pins never takes in a real
 * second of a busy machine.
 */
export function frozenClock(t: Cleanup, dir: string): { advance: (ms: number) => void } {
  const file = join(dir, 'clock');
  writeFileSync(file, clockText({ offset: startOffset(), frozenAt: Date.now() }));
  const before = process.env[TEST_CLOCK];
  process.env[TEST_CLOCK] = file;
  t.after(() => {
    if (before === undefined) delete process.env[TEST_CLOCK];
    else process.env[TEST_CLOCK] = before;
  });
  return { advance: (ms) => advanceClock(file, ms) };
}

/** Runs the CLI without blocking, so the test can act while the command waits: always spawned, as a process the test can watch and signal. */
export function cbAsync(e: Env, ...args: string[]): Promise<{ status: number | null; out: string }> {
  return cbAsyncWith(e, {}, ...args);
}

function cbAsyncWith(e: Env, extra: Record<string, string>, ...args: string[]): Promise<{ status: number | null; out: string }> {
  return spawnCb(e, extra, args).done;
}

function spawnCb(e: Env, extra: Record<string, string>, args: string[]): { child: ChildProcess; done: Promise<{ status: number | null; out: string }> } {
  addTime(`n:async:${args[0] ?? ''}`, 1);
  const child = spawn(BIN, args, { cwd: e.repo, env: { ...e.env, ...extra } });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  return { child, done: new Promise((r) => child.on('close', (status) => r({ status, out }))) };
}

/**
 * A spawned Callboard command that stops at a pause point (src/faults.ts):
 * `reached` waits until it is there, and `open` lets it go on. The test acts
 * in between, inside what is otherwise one command's uninterrupted run.
 */
export function cbPaused(e: Env, point: 'close-checked', ...args: string[]): {
  done: Promise<{ status: number | null; out: string }>; reached: (what: string) => Promise<void>; open: () => void;
} {
  const dir = join(e.dir, `pause-${point}-${Date.now()}`);
  mkdirSync(dir);
  const { child, done } = spawnCb(e, { CALLBOARD_PAUSE_AT: point, CALLBOARD_PAUSE_DIR: dir }, args);
  // A test that fails before it opens the point would leave the command waiting for good: teardown ends it first.
  e.stopFirst(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  });
  let ended: { status: number | null; out: string } | null = null;
  void done.then((r) => (ended = r));
  return {
    done,
    reached: (what) => waitFor(what, () => {
      if (existsSync(join(dir, `${point}.waiting`))) return true;
      if (ended) throw new Error(`callboard ${args.join(' ')} ended (status ${ended.status}) before it reached ${point}:\n${ended.out}`);
      return false;
    }, { env: e }).then(() => undefined),
    open: () => writeFileSync(join(dir, `${point}.open`), ''),
  };
}

type Falsy = false | 0 | '' | null | undefined;

/** How long waitFor waits by default, in milliseconds of a machine that is not busy. */
export const WAIT_BUDGET_MS = 120_000;
/** How often waitFor checks its predicate. */
const POLL_MS = 75;
/** The least time between two ticks of tickUntil, from the end of one to the start of the next. */
const TICK_EVERY_MS = 400;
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

/** One progress marker a fake agent wrote (test/fake-agent.ts). */
export interface AgentEvent {
  at: number;
  role: string;
  session: string;
  event: string;
  detail: string;
}

/** The progress markers of every fake agent run with this profile, oldest first. */
/** A fake memory-maker's script: it writes each proposal as proposed. */
export const MEMORY_MAKER = [{ match: 'Proposals for the memory', repeat: true, do: [{ settle: {} }] }];

export function agentEvents(profile: string): AgentEvent[] {
  const dir = join(profile, 'events');
  const out: AgentEvent[] = [];
  let files: string[] = [];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith('.log'));
  } catch {
    return out;
  }
  for (const f of files) {
    const [, role = '', session = ''] = /^(author|reviewer|worker|advisor|memory-maker|writer|unknown)-(.*)\.log$/.exec(f) ?? [];
    let text = '';
    try {
      text = readFileSync(join(dir, f), 'utf8');
    } catch {
      continue;
    }
    const lines = text.split('\n');
    // The last piece has no newline after it: empty, or a line still being written.
    lines.pop();
    for (const line of lines) {
      const [at, event, detail = ''] = line.split('\t');
      if (!at || !event) continue;
      out.push({ at: Number(at), role, session, event, detail });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

/** Whether a fake agent of this profile (in this role, when given) has written a marker that matches. */
export function agentDid(profile: string, event: string, opts: { role?: string; detail?: RegExp | string } = {}): number {
  return agentEvents(profile).filter((x) => x.event === event && (!opts.role || x.role === opts.role)
    && (opts.detail === undefined || (typeof opts.detail === 'string' ? x.detail === opts.detail : opts.detail.test(x.detail)))).length;
}

/** Lets a fake agent waiting at the gate `name` (a script's { gate: name } action) go on. */
export function openGate(profile: string, name: string): void {
  mkdirSync(join(profile, 'gates'), { recursive: true });
  writeFileSync(join(profile, 'gates', name), '');
}

/** What a test environment's processes did last: the fake agents' markers and Callboard's events, for a wait that expired. */
function lastSeen(e: Env): string {
  const lines: string[] = [];
  const t = (ms: number) => new Date(ms).toISOString().slice(11, 23);
  let profiles: string[] = [];
  try {
    profiles = readdirSync(e.dir).filter((d) => d.startsWith('profile-')).map((d) => join(e.dir, d));
  } catch {
    /* gone */
  }
  const marks = profiles.flatMap((p) => agentEvents(p).map((x) => ({ ...x, profile: p.slice(p.lastIndexOf('profile-') + 8) }))).sort((a, b) => a.at - b.at).slice(-20);
  lines.push('last fake-agent markers:', ...(marks.length ? marks.map((x) => `  ${t(x.at)} ${x.profile}/${x.role} ${x.event} ${x.detail}`) : ['  (none)']));
  try {
    const evs = rows<{ at: string; task_id: string | null; participant_id: string | null; kind: string; detail: string }>(e, 'SELECT * FROM events ORDER BY id DESC LIMIT 20').reverse();
    lines.push('last Callboard events:', ...(evs.length ? evs.map((x) => `  ${x.at.slice(11, 23)} ${x.participant_id ?? x.task_id ?? '-'} ${x.kind} ${x.detail.split('\n')[0]!.slice(0, 160)}`) : ['  (none)']));
  } catch (err) {
    lines.push(`Callboard events: unreadable (${(err as Error).message.split('\n')[0]})`);
  }
  for (const cmd of ['status', 'attention']) {
    const r = e.cbRaw({}, cmd);
    lines.push(`callboard ${cmd}:`, r.out.trimEnd());
  }
  return lines.join('\n');
}

/**
 * Waits until pred returns a truthy value, and returns it. It checks every
 * POLL_MS, and with tick runs `callboard tick` between checks (at most one
 * every TICK_EVERY_MS). The budget (WAIT_BUDGET_MS by default) counts time
 * at the rate the machine gives a process: when it is busy (busyFactor),
 * a second counts for less, up to MAX_STRETCH times less. A wait that runs
 * out names what it waited for and, given env, what the test's processes
 * did last, so a failure says what did not happen.
 */
export async function waitFor<T>(
  what: string, pred: () => T, opts: { budget?: number; env?: Env; tick?: boolean } = {},
): Promise<Exclude<T, Falsy>> {
  const budget = opts.budget ?? WAIT_BUDGET_MS;
  const start = Date.now();
  let counted = 0;
  let last = start;
  let lastTick = -Infinity;
  let maxBusy = 1;
  for (;;) {
    if (opts.tick && Date.now() - lastTick >= TICK_EVERY_MS) {
      if (!opts.env) throw new Error('waitFor: tick needs env');
      opts.env.cb('tick');
      lastTick = Date.now();
    }
    const v = timed('pred', pred);
    if (v) return v as Exclude<T, Falsy>;
    const now = Date.now();
    const busy = busyFactor();
    maxBusy = Math.max(maxBusy, busy);
    counted += (now - last) / busy;
    last = now;
    if (counted > budget || now - start > budget * MAX_STRETCH) {
      const head = `timed out waiting for ${what}: ${((now - start) / 1000).toFixed(1)}s, budget ${budget / 1000}s (machine busy up to ${maxBusy.toFixed(1)}× during the wait)`;
      throw new Error(opts.env ? `${head}\n${lastSeen(opts.env)}` : head);
    }
    const s0 = performance.now();
    await new Promise((r) => setTimeout(r, POLL_MS));
    addTime('sleep', performance.now() - s0);
  }
}

/** How many times a fake agent in this role did not exit on /exit: ignored it (<role>.ignore-exit) or showed a prompt instead (<role>.exit-prompt). */
export function exitsIgnored(profile: string, role: string): number {
  return agentDid(profile, 'exit-ignored', { role }) + agentDid(profile, 'exit-prompt', { role });
}

/**
 * Runs a CLI command (a close) that types /exit into a fake agent that
 * ignores it, or shows a prompt instead, then waits out close-grace. Once
 * the agent has not exited on that /exit, advances Callboard's clock past
 * graceS instead of waiting for it. `meanwhile` runs after the /exit and
 * before the advance.
 */
export async function closePastGrace(
  e: Env, ignoring: { profile: string; role: string; graceS: number }, args: string[], meanwhile?: () => void | Promise<void>,
): Promise<{ status: number | null; out: string }> {
  const before = exitsIgnored(ignoring.profile, ignoring.role);
  const running = cbAsync(e, ...args);
  // A command that ends first never types that /exit: say what it said, not that the wait timed out.
  let ended: { status: number | null; out: string } | null = null;
  void running.then((r) => (ended = r));
  await waitFor(`/exit to reach the ${ignoring.role}`, () => {
    if (exitsIgnored(ignoring.profile, ignoring.role) > before) return true;
    if (ended) throw new Error(`callboard ${args.join(' ')} ended (status ${ended.status}) before /exit reached the ${ignoring.role}:\n${ended.out}`);
    return false;
  }, { env: e });
  await meanwhile?.();
  advance(e, (ignoring.graceS + 1) * 1000);
  return running;
}

/** Standard scripts: author drafts and submits, fixes findings; reviewer finds, then converges. */
export const AUTHOR_STD = [
  { match: 'You are the author', do: [{ commit: { file: 'draft.md', text: 'draft v1\n', message: 'draft' } }, { submit: { inputs: ['spec.md'], note: 'first draft' } }] },
  { match: 'with verdict findings', do: [{ commit: { file: 'draft.md', text: 'draft v2\n', message: 'fix finding 1' } }, { note: { role: 'author', body: '1. fixed\n2. disputed: the spec allows it' } }] },
];
export const REVIEWER_STD = [
  { match: 'Review request', do: [{ checkout: '' }, { note: { role: 'reviewer', verdict: 'findings', body: 'Findings\n1. draft.md:1 wrong\n2. draft.md:1 also wrong' } }] },
  { match: 'answered in round', do: [{ checkout: '' }, { note: { role: 'reviewer', verdict: 'converged', body: 'Finding 1 resolved; dispute of 2 accepted. Nothing actionable.' } }] },
];

/**
 * A workspace, an initiative, and one queued task. The initiative starts with
 * delivery off unless opts.delivery says on: the tests turn delivery on at
 * the step they mean to, as they did when every initiative started in shadow.
 */
export function basicInitiative(e: Env, opts: { id?: string; profileDir: string; client?: string; brief?: string; delivery?: 'on' | 'off' }): string {
  const id = opts.id ?? 'demo';
  const client = opts.client ?? 'acme';
  e.cb('workspace', 'set', client, '--fake', opts.profileDir);
  e.cb('initiative', 'add', id, '--workspace', client, '--name', `Initiative ${id}`, '--goal', `Goal of ${id}`, '--repo', e.repo, '--delivery', opts.delivery ?? 'off');
  e.cb('task', 'add', id, '--repo', e.repo, '--branch', `feat/${id}`, '--title', `Task of ${id}`, '--brief', opts.brief ?? 'Write the draft.');
  e.cb('template', 'set', 'fakepair', '--author', 'fake', '--reviewer', 'fake');
  return `${id}.1`;
}

/** A pair task brought to a converged review by seededConverged, and the author's and reviewer's next moves, made by the test. */
export interface Seeded {
  task: string;
  branch: string;
  /** The author's worktree, on the task's branch. */
  worktree: string;
  /** Commits a file in the author's worktree, as the author; returns the commit. */
  commit: (file: string, text: string, message?: string) => string;
  /** Submits the author's HEAD as the author (no tick); returns the commit. */
  submit: (opts?: { inputs?: string[]; rebaseOf?: string; plan?: boolean; note?: string }) => string;
  /** Signs the reviewer's next round at the branch's head, after a pass takes in what came before, then runs a pass. */
  review: (verdict: 'converged' | 'findings', body?: string) => void;
  /** Signs the author's reply to the reviewer's last round, then runs a pass. */
  reply: (body: string) => void;
  /** Asks the PR-body question as the author, with the command the PR-body prompt gives, then runs a pass; returns its question. */
  askPrBody: (text?: string) => { id: number; commit_sha: string };
  /** Starts the task's sessions, or one role's, from where the task stands. */
  start: (role?: 'author' | 'reviewer') => void;
  /** Takes the task from planned to converged: the steps seededConverged describes. */
  converge: (opts?: SeedOpts) => Seeded;
}

/** What seededConverged commits, and how its review goes. */
export interface SeedOpts {
  /** The author's commits, one file each: by default draft.md, "draft v1". An empty list submits the branch with no commits. */
  files?: { file: string; text: string; message?: string }[];
  /** The inputs the author's first submission names. */
  inputs?: string[];
  /** Round 1 has verdict findings; the author commits a fix and replies; round 3 converges. */
  findings?: boolean;
  /** The author asks the PR-body question, as Callboard's prompt says. */
  prBody?: boolean;
}

/**
 * A pair task brought to a converged review through Callboard's own
 * commands, with no session and no harness, so with no tmux: the task is
 * planned with the fakepair template, its delivery on; the author's worktree
 * is made where the plan puts it, on the task's branch, as a developer's
 * checkout of a branch that exists; the author commits there and submits,
 * the reviewer signs round 1 with verdict converged from the primary
 * checkout (--branch), and a pass runs after each step, as the real exchange
 * has one between them. Each signs with its plan's agent name (--as), as a
 * session Callboard did not launch does. With prBody, the author then asks
 * the PR-body question as Callboard's prompt tells it to.
 *
 * What this leaves differs from the exchange in tmux in that no session ever
 * ran: the participants stay planned until start, so each handoff to them is
 * held ("waiting: fake-author is planned"), attention shows it as
 * [handoff-blocked], and start delivers it after the session's briefing.
 * The author's worktree existed before any launch, so close keeps it once a
 * session was started there.
 *
 * The task is opts.task, added beforehand (basicInitiative with the profile
 * whose scripts the sessions run, if started); by default a basicInitiative
 * with an empty profile. seededPair stops before the author's first commit,
 * and converge takes it on from there.
 */
export function seededConverged(e: Env, opts: SeedOpts & { task?: string } = {}): Seeded {
  return seededPair(e, opts.task).converge(opts);
}

/** The task of seededConverged planned, its worktree made and delivery on, with nothing submitted: for a test that takes the steps itself. */
export function seededPair(e: Env, taskId?: string): Seeded {
  const task = taskId ?? basicInitiative(e, { profileDir: e.profile('acme') });
  const [t] = rows<{ initiative_id: string; branch: string; base: string }>(e, 'SELECT initiative_id, branch, base FROM tasks WHERE id = ?', task);
  if (!t) throw new Error(`no task ${task}`);
  const branch = t.branch;
  const worktree = join(e.repo, '.callboard-worktrees', `${branch.replaceAll('/', '-')}-author`);
  ensureExclude(e.repo);
  // From the task's base, as a launch makes a new branch, whatever the primary checkout has checked out.
  e.git('worktree', 'add', '-q', '-b', branch, worktree, t.base);
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('delivery', 'on', t.initiative_id);
  const agent = (role: string) => rows<{ agent_name: string }>(e, 'SELECT agent_name FROM participants WHERE id = ?', `${task}.${role}`)[0]!.agent_name;
  const author = agent('author');
  const reviewer = agent('reviewer');
  const wtGit = (...a: string[]) => timed('git', () => execFileSync('git', a, { cwd: worktree, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim());
  const asAuthor = (...args: string[]) => {
    const r = e.cbAt(worktree, ...args, '--as', author);
    if (r.status !== 0) throw new Error(`callboard ${args.join(' ')} --as ${author} exited ${r.status}: ${r.out}`);
    return r.out;
  };
  /** The round the reviewer signed last: the author's reply answers it. */
  let lastReviewerRound = 0;
  const s: Seeded = {
    task, branch, worktree,
    commit(file, text, message = `Change ${file}`) {
      mkdirSync(join(worktree, file, '..'), { recursive: true });
      writeFileSync(join(worktree, file), text);
      wtGit('add', file);
      wtGit('commit', '-qm', message);
      return wtGit('rev-parse', 'HEAD');
    },
    submit(o = {}) {
      const head = wtGit('rev-parse', 'HEAD');
      asAuthor('submit', '--task', task, '--revision', head, ...(o.inputs ?? []).flatMap((i) => ['--input', i]), ...(o.rebaseOf ? ['--rebase-of', o.rebaseOf] : []), ...(o.plan ? ['--plan'] : []), ...(o.note ? ['--note', o.note] : []));
      return head;
    },
    review(verdict, body = verdict === 'converged' ? 'Nothing actionable.' : 'Findings\n1. draft.md:1 wrong') {
      e.cb('tick');
      const out = e.git('review-note', '--as', reviewer, '--role', 'reviewer', '--verdict', verdict, '--branch', branch, '-m', body);
      lastReviewerRound = Number(/(\d{3})-[^/\s]*\.md/.exec(out)?.[1] ?? 0);
      e.cb('tick');
    },
    reply(body) {
      wtGit('review-note', '--as', author, '--role', 'author', '--branch', branch, '--replies-to', String(lastReviewerRound), '-m', body);
      e.cb('tick');
    },
    askPrBody(text = `## Summary\n\nThe change on ${branch}.\n`) {
      const [h] = rows<{ prompt: string }>(e, "SELECT prompt FROM handoffs WHERE task_id = ? AND kind = 'pr-body' ORDER BY id DESC LIMIT 1", task);
      const m = h && /callboard ask --task \S+ --kind pr-body --title "[^"]*" --file (\S+) "(.*)"/.exec(h.prompt);
      if (!m) throw new Error(`no PR-body prompt for ${task} that gives the command to ask with`);
      const [, file, question] = m;
      mkdirSync(join(file!, '..'), { recursive: true });
      writeFileSync(file!, text);
      asAuthor('ask', '--task', task, '--kind', 'pr-body', '--title', `Change ${branch}`, '--file', file!, question!);
      e.cb('tick');
      const [qn] = rows<{ id: number; commit_sha: string }>(e, "SELECT id, commit_sha FROM questions WHERE task_id = ? AND kind = 'pr-body' ORDER BY id DESC LIMIT 1", task);
      return qn!;
    },
    start(role) {
      e.cb('start', task, ...(role ? ['--role', role] : []));
    },
    converge(o = {}) {
      for (const f of o.files ?? [{ file: 'draft.md', text: 'draft v1\n', message: 'Draft' }]) s.commit(f.file, f.text, f.message);
      s.submit({ inputs: o.inputs });
      if (o.findings) {
        s.review('findings', 'Findings\n1. draft.md:1 wrong\n2. draft.md:1 also wrong');
        s.commit('draft.md', 'draft v2\n', 'fix finding 1');
        s.reply('1. fixed\n2. disputed: the spec allows it');
      }
      s.review('converged', o.findings ? 'Finding 1 resolved; dispute of 2 accepted. Nothing actionable.' : 'Nothing actionable.');
      if (o.prBody) s.askPrBody();
      return s;
    },
  };
  return s;
}

/** This user's processes started with this Callboard home: its tmux server, sessions, hooks, and notify runners. */
export function processesOf(home: string): { pid: number; cmd: string }[] {
  const want = `\0CALLBOARD_HOME=${home}\0`;
  const found: { pid: number; cmd: string }[] = [];
  for (const p of readdirSync('/proc')) {
    if (!/^\d+$/.test(p) || Number(p) === process.pid) continue;
    try {
      if (!`\0${readFileSync(`/proc/${p}/environ`, 'utf8')}`.includes(want)) continue;
      found.push({ pid: Number(p), cmd: readFileSync(`/proc/${p}/cmdline`, 'utf8').replace(/\0+/g, ' ').trim() });
    } catch {
      /* gone, or not ours */
    }
  }
  return found;
}

/**
 * Removes a test's directory once its home's processes have ended, and again
 * while it is still there: a process the scans missed (a hook in its exec)
 * may write into the home as the directory goes, and rmSync then stops
 * partway, with ENOTEMPTY, at the first directory it already emptied; or it
 * may write the directory back once it has gone. Each try ends the home's
 * processes first, which also gives one the scans cannot see time to finish.
 * Throws if the directory still comes back after budgetMs, stretched on a
 * busy machine. `remove` stands in for rmSync in its test.
 */
export function removeHomeDir(dir: string, home: string, o: { remove?: (dir: string) => void; budgetMs?: number } = {}): void {
  const remove = o.remove ?? ((d: string) => rmSync(d, { recursive: true, force: true }));
  const deadline = Date.now() + (o.budgetMs ?? 5000) * busyFactor();
  for (;;) {
    endProcessesOf(home);
    let failed: unknown = null;
    try {
      remove(dir);
    } catch (err) {
      failed = err;
    }
    if (!failed && !existsSync(dir) && processesOf(home).length === 0) return;
    if (Date.now() > deadline) throw failed ?? new Error(`${dir} came back after its removal until the deadline`);
  }
}

/**
 * Waits for every process of a home to end once its tmux server is killed,
 * then kills what is left and names it on stderr. A process that outlived
 * the directory would write it back (a hook's spool file did once).
 */
function endProcessesOf(home: string): void {
  const deadline = Date.now() + 5000 * busyFactor();
  // A process in an exec (a hook the fake agent just started, bin/callboard's shell becoming node) shows no
  // environment for that moment, so one scan that finds none is not enough: three in a row, 30 ms apart.
  let left = processesOf(home);
  let empty = left.length === 0 ? 1 : 0;
  while (empty < 3 && Date.now() < deadline) {
    sleep(left.length > 0 ? 50 : 30);
    left = processesOf(home);
    empty = left.length === 0 ? empty + 1 : 0;
  }
  if (left.length === 0) return;
  process.stderr.write(`# cleanup of ${home} killed processes still running: ${left.map((p) => `${p.pid} ${p.cmd}`).join('; ')}\n`);
  for (const p of left) {
    try {
      process.kill(p.pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }
  const after = Date.now() + 2000;
  while (processesOf(home).length > 0 && Date.now() < after) sleep(50);
}

/**
 * Keeps a copy of a test home's whole directory and environment as they are
 * now, and returns what puts them back, at the same paths, once the home's
 * processes have ended. A file whose tests all start from one long
 * preparation makes it once and puts it back before each of them (a subtest
 * of the test that owns the home), so each starts from it untouched by the
 * one before. The home may have no session running.
 */
export function savedHome(t: Cleanup, e: Env): () => void {
  const copy = tempDir(t, 'cb-test-saved-');
  const env = { ...e.env };
  const copyAll = (from: string, to: string) => cpSync(from, to, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
  endProcessesOf(e.home);
  copyAll(e.dir, copy);
  return () => timed('restore', () => {
    endProcessesOf(e.home);
    for (const n of readdirSync(e.dir)) rmSync(join(e.dir, n), { recursive: true, force: true });
    copyAll(copy, e.dir);
    for (const k of Object.keys(e.env)) delete e.env[k];
    Object.assign(e.env, env);
  });
}

/**
 * A process that holds the tick lock for what, as a command of this
 * Callboard does (the kernel lock, its pid, and a sidecar), as if it took
 * it at since; killed at cleanup if it still runs. Killing it lets go.
 */
export async function tickLockHolder(e: Env, what: string, since: number): Promise<ChildProcess> {
  const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'test', 'lock-holder.ts'), 'hold', 'tick.lock', what], { env: e.env, stdio: ['ignore', 'pipe', 'inherit'] });
  e.stopFirst(() => p.kill('SIGKILL'));
  const [ready] = await once(p.stdout!, 'data');
  if (String(ready) !== 'ready\n') throw new Error(`the tick lock holder did not take the lock: ${ready}`);
  utimesSync(join(e.home, 'tick.lock'), new Date(since), new Date(since));
  return p;
}

export function rows<T>(e: Env, sql: string, ...params: (string | number)[]): T[] {
  // Callboard may be writing (a background notify runner, the watcher): wait for its lock as Callboard's own connections do.
  const db = new DatabaseSync(join(e.home, 'callboard.db'), { readOnly: true, timeout: 5000 });
  try {
    return db.prepare(sql).all(...params) as unknown as T[];
  } finally {
    db.close();
  }
}

/**
 * Whether a fake agent's screen shows it idle at its prompt: an empty input
 * box last, and no busy line (it keeps an input box below that while it works).
 */
export const atPrompt = (s: string): boolean => s.trimEnd().endsWith('\n❯') && !/esc to interrupt/.test(s);

/** The visible text of a tmux session of this test, without colours. */
export function screen(e: Env, ref: string): string {
  return timed('tmux', () => spawnSync('tmux', [...(e.server ? ['-L', e.server] : []), 'capture-pane', '-p', '-t', `=${ref}:`], { encoding: 'utf8' }).stdout ?? '');
}

/**
 * An HTTP request to a test's console on 127.0.0.1, on a connection of its
 * own. Node's global agent keeps a connection open between requests, and a
 * test can hold its event loop (an in-process `callboard tick`, slow on a
 * busy machine) for longer than the console keeps an idle connection: the
 * next request would then go out on a connection the console has closed,
 * and fail with "socket hang up" before the console sees it.
 */
export function consoleRequest(port: number, o: RequestOptions, onResponse?: (res: IncomingMessage) => void): ClientRequest {
  return request({ host: '127.0.0.1', port, ...o, agent: false }, onResponse);
}

/** Waits until a session's screen matches, and returns that screen; a wait that runs out shows the last one. */
export async function waitForScreen(e: Env, ref: string, what: string, pred: (s: string) => boolean): Promise<string> {
  let last = '';
  try {
    return await waitFor(what, () => {
      last = screen(e, ref);
      return pred(last) && last;
    }, { env: e });
  } catch (err) {
    throw new Error(`${(err as Error).message}\nlast screen of ${ref}:\n${last}`);
  }
}

/** The command Callboard tells the developer to open a session of this test with. */
export function attachOf(e: Env, ref: string): string {
  return `tmux ${e.server ? `-L ${e.server} ` : ''}attach -t '=${ref}'`;
}

/** The same, as a regular expression source, for a session name that matches refPattern. */
export function attachPattern(e: Env, refPattern: string): string {
  return `tmux ${e.server ? `-L ${e.server.replaceAll('.', '\\.')} ` : ''}attach -t '=${refPattern}'`;
}

/** The developer typing a prompt into a session: keystrokes, not a paste. */
export function typeInto(e: Env, ref: string, text: string): void {
  e.tmux('send-keys', '-t', `=${ref}:`, '-l', text);
  timed('typeInto-sleep', () => sleep(200));
  e.tmux('send-keys', '-t', `=${ref}:`, 'Enter');
}

export interface FakeGh {
  /** Changes fields of a PR as gh gives them; removes one, as if it never was. */
  set: (n: number, fields: Record<string, unknown>) => void;
  remove: (n: number) => void;
  /** Makes gh pr create or edit fail with msg after GitHub took the write; null: not. */
  failAfter: (what: 'create' | 'edit' | 'ready', msg: string | null) => void;
  /** Kills the next such call, its wrapper with it: once GitHub took the write, or (edit-before) before. */
  lose: (point: 'create' | 'edit' | 'merge' | 'edit-before' | 'ready' | 'ready-before') => void;
  /** Makes gh pr ready fail with msg; null: not. */
  failReady: (msg: string | null) => void;
  /** Makes every gh call take ms before it answers; null: at once. */
  slow: (ms: number | null) => void;
  /** Holds every gh call that starts with these words ('': every call) until hold(null), so a test sees it under way however late the pass that made it runs again. */
  hold: (call: string | null) => void;
  /** What gh pr view answers for PR #n from now on. */
  pr: (n: number, state: PrState) => void;
  /** Make every gh call fail with this message, or work again with null. */
  fail: (msg: string | null) => void;
  /** The open pull requests gh pr list searches from now on. */
  list: (prs: ListedPr[]) => void;
  /** Make the gh pr list calls whose arguments contain match fail with message, or work again with null. */
  failList: (match: string | null, message?: string) => void;
  /** What gh repo view answers for visibility: for every repository, or for one (owner/name). */
  visibility: (v: 'PUBLIC' | 'PRIVATE' | 'INTERNAL', slug?: string) => void;
  calls: () => string[];
  /** The number gh pr create gives the next PR it opens. */
  createNumber: (n: number) => void;
  /** Make gh pr create (or gh pr edit) fail with this message, or work again with null. */
  failCreate: (msg: string | null) => void;
  failEdit: (msg: string | null) => void;
  /** Make gh pr merge fail with this message, or work again with null. */
  failMerge: (msg: string | null) => void;
  /** Make gh pr comment fail with this message, or work again with null; after: it comments first, then fails, as when gh lost GitHub's answer. */
  failComment: (msg: string | null, o?: { after?: boolean }) => void;
  /** The comments gh pr comment posted on PR #n, as the fake GitHub has them: each one's body and URL. */
  comments: (n: number) => { body: string; url: string }[];
  /** Make gh api's read of a branch head fail with this message (not a 404), or work again with null. */
  failRef: (msg: string | null) => void;
  /** Make gh api graphql (the lookup of comment and review authors' types) fail with this message, or work again with null. */
  failGraphql: (msg: string | null) => void;
  /** gh api's read of a check run's annotations fails with this text; null: it answers again. */
  failAnnotations: (msg: string | null) => void;
  /** gh api's read of an Actions run (whether it ended) fails with this text; null: it answers again. */
  failRun: (msg: string | null) => void;
  /** Make gh pr create succeed but print this text, with no PR URL and no PR opened; null: as GitHub's. */
  createPrints: (text: string | null) => void;
  /** PR #n as the fake GitHub has it: what gh pr view answers, with its title and body. */
  view: (n: number) => Record<string, unknown> & { title?: string; body?: string };
  /** Someone edits PR #n's body on GitHub. */
  editBody: (n: number, body: string) => void;
  /** The bare repository pushes to origin go to: git -C <it> rev-parse refs/heads/<branch> is what was pushed. */
  remote: string;
  /** Make the repository at this path stand in for GitHub's branch heads, whatever origin's push URL is; null: where origin pushes. */
  githubAt: (path: string | null) => void;
  /**
   * How the repository merges pull requests, as gh api answers: the merge
   * methods it allows (each allowed when left out), and where it requires
   * linear history on its base branch (a ruleset, or classic branch
   * protection), if anywhere: on every branch, or only on branch.
   */
  mergeSettings: (o: { squash?: boolean; merge?: boolean; rebase?: boolean; linear?: 'rules' | 'protection'; branch?: string }) => void;
}

/** An open pull request as gh pr list finds it; the developer is dev. */
export interface ListedPr {
  number: number;
  author: string;
  branch?: string;
  /** Logins a review is requested from. */
  requested?: string[];
  /** Logins that have reviewed it. */
  reviewedBy?: string[];
  draft?: boolean;
}

export interface PrState {
  state?: 'OPEN' | 'MERGED' | 'CLOSED';
  /** A commit, or @<ref> resolved in the test's repository when gh is called. */
  head: string;
  /**
   * gh's baseRefOid: a commit, or @<ref> resolved like head. Left out, gh reports none. Callboard does not read it, as GitHub
   * does not move it when the base branch moves: it reads the branch's tip where GitHub stands in (push to the fake's remote).
   */
  base?: string;
  /** cancelled: the test check ended CANCELLED, neither failing nor passing. */
  checks?: 'passing' | 'failing' | 'pending' | 'cancelled';
  /** The PR's body; kept from before when left out. */
  body?: string;
  /** With checks failing: they fail on this head only, as when a fix pushed after it passes. */
  failingOn?: string;
  mergeable?: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
  review?: 'CHANGES_REQUESTED' | 'APPROVED';
  mergeCommit?: string;
  /** The PR's head branch, and the repository (owner/name) it is in: by default the URL's repository, and the branch head names. */
  headRef?: string;
  headRepo?: string;
  /** The branch it merges into (baseRefName); main when left out. */
  baseRef?: string;
  /** A run of the CI check on the head, its jobs among the head's checks: what each job's notice says it checked, and how each ended. */
  ci?: FakeCiRun;
  /** Comments besides the developer's own and a [bot]-suffixed bot's: each author's login, its type as GitHub's GraphQL gives it (User when left out), and when it commented. */
  comments?: { login: string; type?: 'User' | 'Bot'; at: string }[];
}

/** A GitHub Actions run of the CI check, as fake gh gives it: its jobs, and their notice (src/core/ci.ts). */
export interface FakeCiRun {
  run: number;
  /** The commits the jobs' notice names; left out, the jobs write none. */
  checked?: { head: string; base: string };
  /** Whether GitHub says the run ended; left out, it ended once no job of it is running. */
  ended?: boolean;
  /** How the run ended once it did; left out, failure if a job failed, cancelled if one was, else success. */
  conclusion?: string;
  /** Each job among the head's checks: its check run id, name, how it ended, how long it took when it ended, and whether it wrote the notice (when checked is given; left out, it did). */
  jobs: FakeCiJob[];
  /** Jobs of the run that the head's checks leave out (as one that waited on another, before it was queued), which only the run's job list names. */
  unlisted?: FakeCiJob[];
}

export interface FakeCiJob {
  id: number;
  name: string;
  result: 'passed' | 'failed' | 'running' | 'cancelled' | 'skipped';
  minutes?: number;
  notice?: false;
  /** The run's attempt the job ran in (left out, the first): a later one ran its name again. */
  attempt?: number;
}

/** When a fake CI job started and ended (gh's placeholder while it runs), as the head's checks and the run's job list both give it. */
function ciTimes(j: FakeCiJob): { started: string; ended: string } {
  const started = '2026-12-05T10:00:00Z';
  return { started, ended: j.result === 'running' ? '0001-01-01T00:00:00Z' : new Date(Date.parse(started) + (j.minutes ?? 1) * 60_000).toISOString().replace('.000Z', 'Z') };
}

/** A CI job as a check run on the head, in gh's statusCheckRollup: a job of the run, started at 10:00 and ended after its minutes. */
function ciCheck(run: number, j: FakeCiJob): Record<string, unknown> {
  // gh gives a job not yet finished a placeholder end, not null.
  const { started, ended } = ciTimes(j);
  return {
    __typename: 'CheckRun', name: j.name, workflowName: 'check', startedAt: started, completedAt: ended,
    status: j.result === 'running' ? 'IN_PROGRESS' : 'COMPLETED', conclusion: j.result === 'running' ? '' : j.result === 'passed' ? 'SUCCESS' : j.result === 'failed' ? 'FAILURE' : j.result.toUpperCase(),
    detailsUrl: `https://github.com/acme/demo/actions/runs/${run}/job/${j.id}`,
  };
}

/**
 * A fake agy first on Callboard's PATH: the fake agent in agy's form (its
 * flags, its hooks file, its screens; see test/fake-agent.ts), reading its
 * scripts from `profile`, which stands for ~/.gemini (CALLBOARD_AGY_PROFILE).
 * The session bus it is given does not exist: the keyring proxy reaches it
 * only when asked, and the fake never asks.
 */
export async function fakeAgy(t: Cleanup, e: Env, profile: string): Promise<void> {
  const bin = join(e.dir, 'agy-bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'agy'), `#!/bin/sh\nexec node --disable-warning=ExperimentalWarning ${JSON.stringify(join(ROOT, 'test', 'fake-agent.ts'))} --harness agy "$@"\n`, { mode: 0o755 });
  e.env['PATH'] = `${bin}:${e.env['PATH'] ?? ''}`;
  e.env['CALLBOARD_AGY_PROFILE'] = profile;
  // A session bus of the test's own that the keyring proxy may reach: a socket that listens and answers nothing, as the fake agy never asks.
  const bus = join(e.dir, 'session-bus');
  const server = createServer((c) => c.destroy());
  await new Promise<void>((done) => server.listen(bus, done));
  t.after(() => server.close());
  e.env['DBUS_SESSION_BUS_ADDRESS'] = `unix:path=${bus}`;
}

/**
 * test/fake-gh.ts, and the one file of ours it imports, as JavaScript.
 * A pass that polls starts gh several times, and Node takes longer to load
 * its type stripper than to run the fake: the types are stripped here, once
 * in each test file's process.
 */
function fakeGhPrograms(): Record<string, string> {
  const js = (...path: string[]) => stripTypeScriptTypes(readFileSync(join(ROOT, ...path), 'utf8'));
  const gh = js('test', 'fake-gh.ts').replace("'../src/spawn.ts'", "'./spawn.mjs'");
  if (/from '\.[^']*\.ts'/.test(gh)) throw new Error('test/fake-gh.ts imports a file that fakeGhPrograms does not copy');
  return { 'fake-gh.mjs': gh, 'spawn.mjs': js('src', 'spawn.ts') };
}
let ghPrograms: Record<string, string> | null = null;

/**
 * A fake gh first on Callboard's PATH, and an origin on github.com for the
 * test's repository, so Callboard treats it as a GitHub repository. A push
 * to origin goes to a bare repository in the test's directory
 * (pushInsteadOf), so the origin's URL still reads as GitHub's.
 */
export function fakeGh(e: Env, origin = 'https://github.com/acme/demo.git'): FakeGh {
  const dir = join(e.dir, 'gh');
  const bin = join(e.dir, 'gh-bin');
  mkdirSync(dir, { recursive: true });
  mkdirSync(bin, { recursive: true });
  for (const [name, text] of Object.entries((ghPrograms ??= fakeGhPrograms()))) writeFileSync(join(bin, name), text);
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\nexec node ${JSON.stringify(join(bin, 'fake-gh.mjs'))} "$@"\n`, { mode: 0o755 });
  writeFileSync(join(dir, 'calls.log'), '');
  e.env['PATH'] = `${bin}:${e.env['PATH'] ?? ''}`;
  e.env['FAKE_GH_DIR'] = dir;
  e.env['FAKE_GH_REPO'] = e.repo;
  e.git('remote', 'add', 'origin', origin);
  const remote = join(e.dir, 'origin.git');
  execFileSync('git', ['init', '-q', '--bare', remote], { stdio: 'ignore' });
  e.git('config', `url.${remote}.pushInsteadOf`, origin);
  const prFile = (n: number) => join(dir, `pr-${n}.json`);
  const read = (n: number) => (existsSync(prFile(n)) ? JSON.parse(readFileSync(prFile(n), 'utf8')) : {}) as Record<string, unknown> & { title?: string; body?: string };
  const toggle = (name: string, msg: string | null) => {
    if (msg === null) rmSync(join(dir, name), { force: true });
    else writeFileSync(join(dir, name), `${msg}\n`);
  };
  return {
    remote,
    githubAt: (path) => toggle('github', path),
    createNumber: (n) => writeFileSync(join(dir, 'create-number'), String(n)),
    failAfter: (what, msg) => toggle(`fail-${what}-after`, msg),
    lose: (point) => toggle('lose', point),
    slow: (ms) => toggle('slow', ms === null ? null : String(ms)),
    hold: (call) => toggle('hold', call),
    failReady: (msg) => toggle('fail-ready', msg),
    failCreate: (msg) => toggle('fail-create', msg),
    failMerge: (msg) => toggle('fail-merge', msg),
    failComment: (msg, o = {}) => {
      toggle('fail-comment', o.after ? null : msg);
      toggle('fail-comment-after', o.after ? msg : null);
    },
    comments: (n) => ((read(n)['comments'] ?? []) as { body?: string; url?: string }[]).filter((x) => x.url).map((x) => ({ body: x.body ?? '', url: x.url! })),
    failEdit: (msg) => toggle('fail-edit', msg),
    failRef: (msg) => toggle('fail-ref', msg),
    failGraphql: (msg) => toggle('fail-graphql', msg),
    failAnnotations: (msg) => toggle('fail-annotations', msg),
    failRun: (msg) => toggle('fail-run', msg),
    createPrints: (text) => toggle('create-prints', text),
    view: read,
    mergeSettings(o) {
      writeFileSync(join(dir, 'repo.json'), JSON.stringify({ allow_squash_merge: o.squash ?? true, allow_merge_commit: o.merge ?? true, allow_rebase_merge: o.rebase ?? true }));
      writeFileSync(join(dir, 'rules.json'), JSON.stringify(o.linear === 'rules' ? [{ type: 'required_linear_history', ruleset_id: 1 }] : []));
      toggle('protection.json', o.linear === 'protection' ? JSON.stringify({ required_linear_history: { enabled: true } }) : null);
      toggle('linear-branch', o.branch ?? null);
    },
    set: (n, fields) => writeFileSync(prFile(n), JSON.stringify({ ...read(n), ...fields })),
    remove: (n) => rmSync(prFile(n), { force: true }),
    editBody(n, body) {
      writeFileSync(prFile(n), JSON.stringify({ ...read(n), body }));
    },
    pr(n, s) {
      const failing = s.checks === 'failing';
      const had = read(n);
      const all = [...(s.ci?.jobs ?? []), ...(s.ci?.unlisted ?? [])];
      for (const j of all) {
        const notice = s.ci!.checked && j.notice !== false ? [{ annotation_level: 'notice', title: 'callboard check', message: `head ${s.ci!.checked.head} merged with base ${s.ci!.checked.base}`, path: '.github', start_line: 1, end_line: 1 }] : [];
        writeFileSync(join(dir, `annotations-${j.id}.json`), JSON.stringify(notice));
      }
      if (s.ci) {
        // The run as gh api answers it, and its jobs as its job list does (test/fake-gh.ts).
        const ended = s.ci.ended ?? !all.some((j) => j.result === 'running');
        const conclusion = s.ci.conclusion ?? (all.some((j) => j.result === 'failed') ? 'failure' : all.some((j) => j.result === 'cancelled') ? 'cancelled' : 'success');
        const jobs = all.map((j) => {
          const { started, ended: at } = ciTimes(j);
          return { id: j.id, run_id: s.ci!.run, run_attempt: j.attempt ?? 1, name: j.name, workflow_name: 'check', status: j.result === 'running' ? 'in_progress' : 'completed',
            conclusion: j.result === 'running' ? null : j.result === 'passed' ? 'success' : j.result === 'failed' ? 'failure' : j.result, started_at: started, completed_at: j.result === 'running' ? null : at };
        });
        writeFileSync(join(dir, `run-${s.ci.run}.json`), JSON.stringify({ id: s.ci.run, run_attempt: Math.max(1, ...all.map((j) => j.attempt ?? 1)), status: ended ? 'completed' : 'in_progress', conclusion: ended ? conclusion : null, jobs }));
      }
      writeFileSync(join(dir, `pr-${n}.json`), JSON.stringify({
        ...(s.body !== undefined ? { body: s.body } : had.body !== undefined ? { body: had.body } : {}),
        ...(had.title !== undefined ? { title: had.title } : {}),
        ...(had['isDraft'] !== undefined ? { isDraft: had['isDraft'] } : {}),
        state: s.state ?? 'OPEN',
        mergedAt: s.state === 'MERGED' ? '2026-11-29T12:00:00Z' : null,
        mergeCommit: s.mergeCommit ? { oid: s.mergeCommit } : null,
        headRefOid: s.head,
        ...(s.base !== undefined ? { baseRefOid: s.base } : {}),
        mergeable: s.mergeable ?? 'MERGEABLE',
        reviewDecision: s.review ?? '',
        statusCheckRollup: [
          { __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'https://github.com/acme/demo/actions/runs/4241/job/1' },
          s.checks === 'pending'
            ? { __typename: 'CheckRun', name: 'test', status: 'IN_PROGRESS', conclusion: '', detailsUrl: 'https://github.com/acme/demo/actions/runs/4242/job/2' }
            : { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: failing ? 'FAILURE' : s.checks === 'cancelled' ? 'CANCELLED' : 'SUCCESS', detailsUrl: 'https://github.com/acme/demo/actions/runs/4242/job/2' },
          ...(s.ci?.jobs ?? []).map((j) => ciCheck(s.ci!.run, j)),
        ],
        latestReviews: s.review ? [{ author: { login: 'maintainer' }, state: s.review, submittedAt: '2026-11-29T11:00:00Z' }] : [],
        ...(s.failingOn ? { _failingOn: s.failingOn } : {}),
        ...(s.headRef ? { headRefName: s.headRef } : {}),
        ...(s.baseRef ? { baseRefName: s.baseRef } : {}),
        ...(s.headRepo ? { headRepositoryOwner: { login: s.headRepo.split('/')[0] }, headRepository: { name: s.headRepo.split('/')[1] } } : {}),
        comments: [
          { author: { login: 'dev' }, body: 'my own note', createdAt: '2026-11-29T10:00:00Z' }, { author: { login: 'ci-bot[bot]' }, body: 'coverage', createdAt: '2026-11-29T10:30:00Z' },
          ...(s.comments ?? []).map((c) => ({ author: { login: c.login, ...(c.type ? { __typename: c.type } : {}) }, body: 'a comment', createdAt: c.at })),
          // What gh pr comment posted stays: GitHub keeps a comment whatever else changes on the PR.
          ...((had['comments'] ?? []) as { url?: string }[]).filter((c) => c.url),
        ],
      }));
    },
    fail(msg) {
      if (msg === null) rmSync(join(dir, 'fail'), { force: true });
      else writeFileSync(join(dir, 'fail'), `${msg}\n`);
    },
    list(prs) {
      writeFileSync(join(dir, 'pr-list.json'), JSON.stringify(prs.map((p) => ({
        number: p.number, title: `PR ${p.number} by ${p.author}`, headRefName: p.branch ?? `pr-${p.number}`, isDraft: p.draft ?? false,
        url: `https://github.com/acme/demo/pull/${p.number}`, statusCheckRollup: [{ __typename: 'CheckRun', status: 'COMPLETED', conclusion: 'SUCCESS' }],
        _author: p.author, _requested: p.requested ?? [], _reviewedBy: p.reviewedBy ?? [],
      }))));
    },
    failList(match, message = 'gh failed') {
      if (match === null) rmSync(join(dir, 'fail-list'), { force: true });
      else writeFileSync(join(dir, 'fail-list'), `${match}\n${message}\n`);
    },
    visibility(v, slug) {
      writeFileSync(join(dir, slug ? `visibility-${slug.replace('/', '-')}` : 'visibility'), v);
    },
    calls: () => readFileSync(join(dir, 'calls.log'), 'utf8').split('\n').filter(Boolean),
  };
}
