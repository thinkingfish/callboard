// npm test: runs the suite (or the test files named on the command line) in
// a temp root of its own, then checks that it left nothing behind there or in
// tmux, and removes the root whatever happened.
//
// The machine is shared with agents running their own suites. Overlapping
// runs at Node's default concurrency (15 files at once on 16 cores) drove the
// load average to 35 on 2026-11-29, and end-to-end tests timed out. So:
//
// - A run first takes a slot from a machine-wide semaphore: CALLBOARD_TEST_SLOTS
//   lock files (default 1) under $XDG_RUNTIME_DIR, each held with flock(1)
//   for the whole run. A run that finds every slot taken waits, and says so.
//   Where flock is missing, one slot is kept with a pid lock file instead.
// - Unit test files run CALLBOARD_TEST_UNIT_CONCURRENCY at once (default 8),
//   then end-to-end files (test/e2e-*.test.ts), which run tmux sessions and a
//   `callboard tick` process every 500 ms each, run
//   CALLBOARD_TEST_CONCURRENCY at once (default 4; see the journal entry
//   2026-11-29-resource-manager.md for the measurements behind it).
//
// The root goes under CALLBOARD_TEST_TMP when that is set, and under the
// system temp directory otherwise. Tests see the run's root as
// CALLBOARD_TEST_TMP; test/helpers.ts puts everything under it.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const base = process.env['CALLBOARD_TEST_TMP'] || tmpdir();
const lockDir = process.env['XDG_RUNTIME_DIR'] || tmpdir();

function count(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) {
    process.stderr.write(`${name} is a whole number, at least 1, not "${raw}"\n`);
    process.exit(2);
  }
  return n;
}
const SLOTS = count('CALLBOARD_TEST_SLOTS', 1);
const UNIT = count('CALLBOARD_TEST_UNIT_CONCURRENCY', 8);
const E2E = count('CALLBOARD_TEST_CONCURRENCY', 4);

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Tries one slot: flock(1) takes the lock without waiting, prints "held",
 * and keeps it while `cat` reads our end of a pipe. The pipe closes when
 * this process exits, however it exits, and the lock goes with it.
 */
function trySlot(file: string): Promise<ChildProcess | null> {
  return new Promise((ok) => {
    const holder = spawn('flock', ['-n', '-E', '75', file, '-c', 'echo held; exec cat'], { stdio: ['pipe', 'pipe', 'ignore'] });
    let done = false;
    holder.stdout!.on('data', (d: Buffer) => {
      if (!done && d.toString().includes('held')) {
        done = true;
        ok(holder);
      }
    });
    holder.on('error', () => !done && ((done = true), ok(null)));
    holder.on('exit', () => !done && ((done = true), ok(null)));
  });
}

function hasFlock(): boolean {
  return spawnSync('flock', ['--version'], { stdio: 'ignore' }).status === 0;
}

/** Waits for a free slot and holds it until this process exits. Returns what releases it. */
async function takeSlot(): Promise<() => void> {
  if (!hasFlock()) return pidLock();
  let told = false;
  for (;;) {
    for (let i = 1; i <= SLOTS; i++) {
      const holder = await trySlot(join(lockDir, `callboard-test-slot-${i}.lock`));
      if (holder) {
        holder.stdout!.destroy();
        return () => {
          holder.stdin!.end();
          holder.kill();
        };
      }
    }
    if (!told) process.stderr.write(`waiting for another test run to finish (${SLOTS} run${SLOTS === 1 ? '' : 's'} at a time on this machine; CALLBOARD_TEST_SLOTS)\n`);
    told = true;
    await new Promise((r) => setTimeout(r, 1000));
  }
}

/** One slot without flock: a lock file holding the pid of the run that has it. */
function pidLock(): () => void {
  const lock = join(lockDir, 'callboard-test-run.lock');
  let told = false;
  for (;;) {
    try {
      const fd = openSync(lock, 'wx');
      writeFileSync(fd, String(process.pid));
      closeSync(fd);
      break;
    } catch {
      let pid = 0;
      try {
        pid = Number(readFileSync(lock, 'utf8')) || 0;
      } catch {
        continue;
      }
      let alive = false;
      try {
        if (pid) process.kill(pid, 0);
        alive = pid > 0;
      } catch {
        alive = false;
      }
      if (!alive) {
        rmSync(lock, { force: true });
        continue;
      }
      if (!told) process.stderr.write(`waiting for another test run to finish (process ${pid})\n`);
      told = true;
      sleep(1000);
    }
  }
  return () => {
    try {
      if (Number(readFileSync(lock, 'utf8')) === process.pid) rmSync(lock, { force: true });
    } catch {
      /* gone */
    }
  };
}

/** The test process running now, in a process group of its own, with what resolves when it exits. */
let active: { child: ChildProcess; exited: Promise<number> } | null = null;

/**
 * Runs node in a process group of its own, so a signal to this runner can
 * be passed to every test process under it (node --test runs each file in
 * a process of its own), whether it came from a terminal or to this pid.
 */
function node(args: string[], env: NodeJS.ProcessEnv): Promise<number> {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', ...args], { cwd: ROOT, env, stdio: 'inherit', detached: true });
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

/** Kills tmux sessions of the Callboard homes this run's tests made, and removes the root. */
function sweepRun(root: string): void {
  let tags: string[] = [];
  try {
    tags = readFileSync(join(root, 'tags.txt'), 'utf8').split('\n').filter(Boolean);
  } catch {
    tags = [];
  }
  const names = (spawnSync('tmux', ['list-sessions', '-F', '#{session_name}'], { encoding: 'utf8' }).stdout ?? '').split('\n');
  for (const n of names) if (n && tags.some((t) => n.startsWith(t))) spawnSync('tmux', ['kill-session', '-t', `=${n}`]);
  rmSync(root, { recursive: true, force: true });
}

const named = process.argv.slice(2);
const all = named.length ? named : readdirSync(join(ROOT, 'test')).filter((f) => f.endsWith('.test.ts')).sort().map((f) => `test/${f}`);
const isE2e = (f: string) => basename(f).startsWith('e2e-');
const unitFiles = all.filter((f) => !isE2e(f));
const e2eFiles = all.filter(isE2e);

/** Whether the run that made a root is gone: killed (kill -9 runs no cleanup), or finished without removing it. */
function orphaned(root: string): boolean {
  let pid = 0;
  try {
    pid = Number(readFileSync(join(root, 'runner.pid'), 'utf8')) || 0;
  } catch {
    return false; // Not a root this runner made, or one still being made.
  }
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
}

const release = await takeSlot();
// The roots of earlier runs that were killed: their tests' sessions and files go now.
for (const n of readdirSync(base).filter((x) => x.startsWith('cb-run-'))) if (orphaned(join(base, n))) sweepRun(join(base, n));
const root = mkdtempSync(join(base, 'cb-run-'));
writeFileSync(join(root, 'runner.pid'), String(process.pid));
let finished = false;
const finish = () => {
  if (finished) return;
  finished = true;
  sweepRun(root);
  release();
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
// Both groups run, whatever the first returns.
const unit = unitFiles.length ? await node(['--test', `--test-concurrency=${UNIT}`, ...unitFiles], env) : 0;
if (stopping) await halt();
const e2e = e2eFiles.length ? await node(['--test', `--test-concurrency=${E2E}`, ...e2eFiles], env) : 0;
if (stopping) await halt();
const failed = unit || e2e;
process.stdout.write(`\nSuite took ${((Date.now() - started) / 1000).toFixed(0)}s (unit files ${UNIT} at once, end-to-end files ${E2E} at once).\nChecking that the run left nothing behind:\n`);
const check = await node(['--test', 'test/leftovers.check.ts'], env);
if (stopping) await halt();
finish();
process.exit(failed || check);
