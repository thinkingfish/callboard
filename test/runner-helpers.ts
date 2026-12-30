// What the runner's tests (test/runner*.test.ts) share: a fake machine that
// test/admission.ts reads, a runner started on a fixture that keeps running,
// a quick check on the fixture project, and the admission log. Its name does
// not end in .test.ts, so the suite does not run it.
import { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, statfsSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { DEFAULT, IN_MEMORY, type FakeMachine } from './admission.ts';
import { meminfo, pressureFile, ROOT, tempDir } from './base.ts';
import { commonGitDir } from '../src/check.ts';
import { spawnSync } from '../src/spawn.ts';
import { TMPFS_MAGIC } from './place.ts';

/** Whether a process runs: it exists and is not a zombie, which has ended and waits for init to reap it. */
export const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    return !/^\d+ \(.*\) [ZX] /s.test(readFileSync(`/proc/${pid}/stat`, 'utf8'));
  } catch {
    return process.platform !== 'linux'; // on Linux, gone since the signal
  }
};

/** Each test's stops: what must end before its directory is removed. */
export const stops = new WeakMap<TestContext, (() => unknown)[]>();

/**
 * The test's directory. Hooks run in the order they were added, so the
 * stops are added first: the runners and the fake machine write into the
 * directory until they end, and removing it under them fails partway and
 * leaves it for the run's leftover check.
 */
export function testDir(t: TestContext): string {
  const list: (() => unknown)[] = [];
  stops.set(t, list);
  t.after(() => Promise.all(list.map((f) => f())));
  return tempDir(t);
}

/** Runs fn when the test ends, before its directory is removed. */
export function atEnd(t: TestContext, fn: () => unknown): void {
  const list = stops.get(t);
  if (list) list.push(fn);
  else t.after(fn);
}

export async function until(what: string, ok: () => boolean, ms = 30_000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) assert.fail(`timed out waiting until ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

/**
 * A fake machine of 16 cores and one disk, busy as the test sets it, with
 * pressure and available memory files.
 *
 * Its CPU and disk counters are a file of where each stood when the test
 * last changed the machine and how fast it grows (FakeMachine, in
 * test/admission.ts), which the runner works out for the moment it samples
 * (readCounters). The file changes only in set, so no reading depends on
 * when this process runs: fake /proc files rewritten on a timer were read
 * late or not at all on a busy machine, and moved the figures (I181).
 */
export function machine(t: TestContext, dir: string) {
  const f = { counters: join(dir, 'machine.json'), pressure: join(dir, 'pressure'), meminfo: join(dir, 'meminfo') };
  const use = { cpu: 0.5, disk: 2 };
  // Where the counters stood at `at`; they grow at the use set since.
  let at = Date.now();
  let busy = 0;
  let total = 0;
  let io = 0;
  const put = (path: string, text: string) => {
    writeFileSync(`${path}.new`, text);
    renameSync(`${path}.new`, path);
  };
  const counters = () => {
    const m: FakeMachine = { at, cpus: 16, busy, total, busyPerS: use.cpu * 100, totalPerS: 16 * 100, disks: { nvme0n1: { io, perS: use.disk * 10 } } };
    put(f.counters, JSON.stringify(m));
  };
  counters();
  const set = (m: { cpu?: number; disk?: number; pressure?: number; available?: number }) => {
    if (m.cpu !== undefined || m.disk !== undefined) {
      // Carry the counters to now at the old use, then grow them at the new.
      const now = Date.now();
      const s = (now - at) / 1000;
      [at, busy, total, io] = [now, busy + use.cpu * 100 * s, total + 16 * 100 * s, io + use.disk * 10 * s];
      if (m.cpu !== undefined) use.cpu = m.cpu;
      if (m.disk !== undefined) use.disk = m.disk;
      counters();
    }
    if (m.pressure !== undefined) put(f.pressure, pressureFile(m.pressure));
    if (m.available !== undefined) put(f.meminfo, meminfo({ available: m.available }));
  };
  set({ pressure: 0, available: 24 });
  return { set, env: { CALLBOARD_TEST_MACHINE: f.counters, CALLBOARD_PRESSURE: f.pressure, CALLBOARD_MEMINFO: f.meminfo } };
}

/**
 * The suite's environment without the runner's settings, which a developer
 * may set for the run that runs this suite (CALLBOARD_TEST_SLOTS=2, say);
 * a runner under test uses only the settings its test passes.
 */
export function inherited(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  // A session's own task (CALLBOARD_TASK and the rest) is not the runners': a test names theirs.
  for (const k of ['CALLBOARD_TEST_TIMES', 'CALLBOARD_TEST_SLOTS', 'CALLBOARD_TEST_E2E_RUNS', 'CALLBOARD_TEST_CONCURRENCY', 'CALLBOARD_TEST_UNIT_CONCURRENCY', 'CALLBOARD_TEST_CPU_GATE', 'CALLBOARD_TEST_GATE', 'CALLBOARD_TEST_GATE_FIRST_MS', 'CALLBOARD_TEST_FILE_BUDGET_MS', 'CALLBOARD_TEST_MEMORY_LIMIT', 'CALLBOARD_TEST_MACHINE', 'CALLBOARD_TEST_MIDNIGHT', 'CALLBOARD_STAT', 'CALLBOARD_DISKSTATS', 'CALLBOARD_PRESSURE', 'CALLBOARD_MEMINFO', 'CALLBOARD_TASK', 'CALLBOARD_PARTICIPANT', 'CALLBOARD_LAUNCH', 'CALLBOARD_HOME_ID']) delete env[k];
  return env;
}

export interface Runner {
  child: ChildProcess;
  exited: Promise<number | null>;
  stderr: () => string;
  /** The pid of its test process, once it runs. */
  testPid: () => number | null;
  /** Lets its test pass, so the run ends. */
  release: () => void;
}

/**
 * Starts a runner on the fixture that keeps running, with its own temp root,
 * lock directory, and Callboard home (so no developer preference applies).
 * `options` go to node --test, which then runs the fixture in place of
 * test/ordered.ts.
 */
export function runner(t: TestContext, dir: string, name: string, env: NodeJS.ProcessEnv, fixture = 'still-running.ts', options: string[] = []): Runner {
  const probe = join(dir, `probe-${name}`);
  mkdirSync(probe);
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'test', 'run.ts'), ...options, join(ROOT, 'test', 'fixtures', 'runner', fixture)], {
    env: { ...inherited(), CALLBOARD_TEST_TMP: dir, XDG_RUNTIME_DIR: dir, CALLBOARD_HOME: join(dir, 'home'), CALLBOARD_TEST_CHECK_MS: '200', RUNNER_PROBE: probe, ...env },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let err = '';
  child.stderr!.on('data', (d: Buffer) => (err += d.toString()));
  const exited = new Promise<number | null>((ok) => child.on('exit', (code) => ok(code)));
  const testPid = () => (existsSync(join(probe, 'pid')) ? Number(readFileSync(join(probe, 'pid'), 'utf8')) || null : null);
  atEnd(t, async () => {
    child.kill('SIGTERM');
    await Promise.race([exited, new Promise((r) => setTimeout(r, 20_000))]);
    // A runner killed outright leaves its tests running, in their own process group.
    const pid = testPid();
    if (pid && alive(pid)) {
      try {
        const pgrp = Number(readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]!.split(' ')[2]);
        process.kill(-pgrp, 'SIGKILL');
      } catch {
        process.kill(pid, 'SIGKILL');
      }
    }
  });
  return { child, exited, stderr: () => err, testPid, release: () => writeFileSync(join(probe, 'release'), '') };
}

/** What a runner here projects for a run of this cost before any history, and what its log says of its files: they are where this suite's are, in memory or on the disk (test/place.ts). */
export function expected(dir: string, cost: number): { memory: string; disk: string; files: 'memory' | 'disk' } {
  const files = process.platform === 'linux' && statfsSync(dir).type === TMPFS_MAGIC ? 'memory' : 'disk';
  const f = files === 'memory' ? IN_MEMORY : DEFAULT;
  return { memory: `${((f.memory * cost) / 1024 ** 3).toFixed(2)}GiB`, disk: `${(f.disk * cost).toFixed(0)}%`, files };
}

export const logLines = (dir: string) => {
  try {
    return readFileSync(join(dir, 'callboard-test-runs.log'), 'utf8').split('\n').filter(Boolean);
  } catch {
    return [];
  }
};

/** What the runner is told to run: a quick check, what changed, an area, or the files it is given. */
type Mode = '--quick' | '--changed' | '--area' | 'full';

/**
 * Runs npm run check:quick's runner on the fixture project
 * (test/fixtures/quick), naming the files given, and resolves with its exit
 * code and output once it ends. Its CPU gate is off unless the test turns it
 * on (CALLBOARD_TEST_CPU_GATE: 'on', with a machine): on this machine's real
 * CPU, it would hold files back as the load comes and goes.
 */
export async function quick(t: TestContext, dir: string, files: string[], env: NodeJS.ProcessEnv = {}, mode: Mode = '--quick') {
  const q = startQuick(t, dir, files, env, mode);
  let timer: NodeJS.Timeout | undefined;
  const code = await Promise.race([q.exited, new Promise<'late'>((r) => (timer = setTimeout(() => r('late'), 60_000)))]);
  clearTimeout(timer);
  assert.notEqual(code, 'late', `the quick check ended within a minute:\n${q.out()}`);
  const marked = (prefix: string) => readdirSync(q.probe).filter((n) => n.startsWith(prefix)).map((n) => n.slice(prefix.length)).sort();
  // With RUNNER_OVERLAP_MS, the files that saw another of the run's files running (test/fixtures/quick/test/ran.ts).
  const order = existsSync(join(q.probe, 'order')) ? readFileSync(join(q.probe, 'order'), 'utf8').split('\n').filter(Boolean) : [];
  return { code, out: q.out(), ran: marked('ran-'), overlap: marked('overlap-'), order, pid: q.child.pid! };
}

export interface Started {
  child: ChildProcess;
  exited: Promise<number | null>;
  out: () => string;
  /** Its probe directory. */
  probe: string;
  /** Whether a file of its runs, or ran. */
  ran: () => boolean;
  /** With RUNNER_HOLD=1, lets its files pass. */
  release: () => void;
}

/** Starts what quick() runs, and leaves it running. `wrap` is a command that runs it, as bwrap and its arguments; `queueDir` its lock directory, dir unless given. */
export function startQuick(t: TestContext, dir: string, files: string[], env: NodeJS.ProcessEnv = {}, mode: Mode = '--quick', o: { wrap?: string[]; queueDir?: string } = {}): Started {
  const probe = mkdtempSync(join(dir, 'probe-quick-'));
  const [command, ...argv] = [...(o.wrap ?? []), process.execPath, '--disable-warning=ExperimentalWarning', join(ROOT, 'test', 'run.ts'), ...(mode === 'full' ? [] : [mode]), ...files];
  const child = spawn(command!, argv, {
    env: { ...inherited(), CALLBOARD_TEST_TMP: dir, XDG_RUNTIME_DIR: o.queueDir ?? dir, CALLBOARD_HOME: join(dir, 'home'), CALLBOARD_TEST_CHECK_MS: '200', CALLBOARD_TEST_PROJECT: QUICK_PROJECT, RUNNER_PROBE: probe, CALLBOARD_TEST_CPU_GATE: 'off', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout!.on('data', (d: Buffer) => (out += d.toString()));
  child.stderr!.on('data', (d: Buffer) => (out += d.toString()));
  const exited = new Promise<number | null>((ok) => child.on('exit', (code) => ok(code)));
  const release = () => writeFileSync(join(probe, 'release'), '');
  atEnd(t, () => {
    release();
    child.kill('SIGTERM');
    return exited;
  });
  return { child, exited, out: () => out, probe, ran: () => existsSync(join(probe, 'order')), release };
}

/** The fixture project quick() runs, unless its test names another. */
export const QUICK_PROJECT = join(ROOT, 'test', 'fixtures', 'quick');

/**
 * Records what files of a project cost, as runs that passed do: each one's
 * CPU time and time, in minutes. A run's lane and expected cores come from
 * these, never from this machine.
 */
export function recordCosts(dir: string, project: string, costs: Record<string, { cpu: number; took: number }>): void {
  const prefix = spawnSync('git', ['rev-parse', '--show-prefix'], { cwd: project, encoding: 'utf8' }).stdout.trim();
  const key = join(commonGitDir(project)!, prefix);
  const put = (name: string, k: 'cpu' | 'took') => writeFileSync(join(dir, name), JSON.stringify({ [key]: Object.fromEntries(Object.entries(costs).map(([f, c]) => [f, c[k] * 60_000])) }));
  put('callboard-test-times.json', 'took');
  put('callboard-test-cpu.json', 'cpu');
}

/** Makes dir a copy of the fixture project (test/fixtures/quick), for a test that changes it. */
export function copyProject(dir: string): string {
  cpSync(join(ROOT, 'test', 'fixtures', 'quick'), dir, { recursive: true });
  // tsc finds @types/node here.
  symlinkSync(dirname(dirname(dirname(createRequire(import.meta.url).resolve('@types/node/package.json')))), join(dir, 'node_modules'));
  writeFileSync(join(dir, 'package.json'), '{"type": "module", "private": true}\n');
  return dir;
}

/** The summary a quick check ends with, from its first line to the end. */
export const summary = (out: string) => out.slice(out.lastIndexOf('\nQuick check ') + 1).trimEnd();

const HOLD = { RUNNER_HOLD: '1' };
/**
 * The fixture project's costs in core-minutes: a suite of 40.2, so a line of
 * 32.2 and a bound of 64.3. A quick check costs 25.35 on one core, the full
 * run of the three files below 40.1, and the CLI file alone 0.1. The
 * end-to-end file uses 30 cores, so the full run fits only on a machine with
 * no other run.
 */
const COSTS = {
  'test/unit.test.ts': { cpu: 25, took: 25 }, 'test/cli-pass.test.ts': { cpu: 0.1, took: 0.1 },
  'test/e2e-pass.test.ts': { cpu: 15, took: 0.5 }, 'test/e2e-fail.test.ts': { cpu: 0.1, took: 0.1 },
};
/** The files of a full run in `world`: a slow one. */
export const FULL = ['test/unit.test.ts', 'test/cli-pass.test.ts', 'test/e2e-pass.test.ts'];
/** Whether a run said it waits. */
export const said = (q: Started) => /waiting for the machine/.test(q.out());
/** Lets a run's files pass, and waits for it to pass. */
export const ends = async (q: Started) => {
  q.release();
  assert.equal(await q.exited, 0, q.out());
};
/** A queue directory, a fake machine, and what starts a run of the fixture project there at COSTS, its files held. */
export function world(t: TestContext) {
  const dir = testDir(t);
  const m = machine(t, dir);
  const env = { ...m.env, ...HOLD };
  /** Starts a run, the costs recorded anew: a run that passed before it recorded what the fixture's files really cost. */
  const start = (files: string[] = [], mode: '--quick' | 'full' = '--quick', o: { queueDir?: string; wrap?: string[]; env?: NodeJS.ProcessEnv } = {}) => {
    recordCosts(o.queueDir ?? dir, QUICK_PROJECT, COSTS);
    return startQuick(t, dir, files, { ...env, ...o.env }, mode, o);
  };
  return { dir, m, start };
}

/** Another process that asks flockHeld about `file`, stopped at the moment its look has the lock, until released. */
export async function pausedProbe(t: TestContext, file: string) {
  const dir = mkdtempSync(join(dirname(file), 'probe-'));
  // The command a look runs while it has the lock.
  writeFileSync(join(dir, 'true'), '#!/bin/sh\necho >"$PROBE/looking"\nuntil [ -e "$PROBE/go" ] || [ ! -d "$PROBE" ]; do sleep 0.02; done\n', { mode: 0o755 });
  const code = `import { flockHeld } from ${JSON.stringify(join(ROOT, 'src', 'testqueuefiles.ts'))}; process.exit(flockHeld(process.argv[1]) ? 1 : 0);`;
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', code, file], { env: { ...inherited(), PATH: `${dir}:${process.env['PATH']}`, PROBE: dir }, stdio: 'ignore' });
  const exited = new Promise<number | null>((ok) => child.on('exit', ok));
  const release = async () => {
    // The test's directory may have gone first, which releases it too.
    if (existsSync(dir)) writeFileSync(join(dir, 'go'), '');
    return exited;
  };
  t.after(release);
  await until('the reader looks', () => existsSync(join(dir, 'looking')));
  return { release, ended: () => child.exitCode !== null };
}
