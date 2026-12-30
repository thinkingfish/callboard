// What the runner's tests (test/runner*.test.ts) share: a fake machine that
// test/admission.ts reads, a runner started on a fixture that keeps running,
// a quick check on the fixture project, and the admission log. Its name does
// not end in .test.ts, so the suite does not run it.
import { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statfsSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { DEFAULT, IN_MEMORY, type FakeMachine } from './admission.ts';
import { meminfo, pressureFile, ROOT, tempDir } from './base.ts';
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

/**
 * Runs npm run check:quick's runner on the fixture project
 * (test/fixtures/quick), naming the files given, and resolves with its exit
 * code and output once it ends. Its CPU gate is off unless the test turns it
 * on (CALLBOARD_TEST_CPU_GATE: 'on', with a machine): on this machine's real
 * CPU, it would hold files back as the load comes and goes.
 */
export async function quick(t: TestContext, dir: string, files: string[], env: NodeJS.ProcessEnv = {}, mode: '--quick' | 'full' = '--quick') {
  const probe = join(dir, `probe-quick-${readdirSync(dir).length}`);
  mkdirSync(probe);
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'test', 'run.ts'), ...(mode === 'full' ? [] : [mode]), ...files], {
    env: { ...inherited(), CALLBOARD_TEST_TMP: dir, XDG_RUNTIME_DIR: dir, CALLBOARD_HOME: join(dir, 'home'), CALLBOARD_TEST_CHECK_MS: '200', CALLBOARD_TEST_PROJECT: join(ROOT, 'test', 'fixtures', 'quick'), RUNNER_PROBE: probe, CALLBOARD_TEST_CPU_GATE: 'off', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout!.on('data', (d: Buffer) => (out += d.toString()));
  child.stderr!.on('data', (d: Buffer) => (out += d.toString()));
  const exited = new Promise<number | null>((ok) => child.on('exit', (code) => ok(code)));
  atEnd(t, () => {
    child.kill('SIGTERM');
    return exited;
  });
  let timer: NodeJS.Timeout | undefined;
  const code = await Promise.race([exited, new Promise<'late'>((r) => (timer = setTimeout(() => r('late'), 60_000)))]);
  clearTimeout(timer);
  assert.notEqual(code, 'late', `the quick check ended within a minute:\n${out}`);
  const marked = (prefix: string) => readdirSync(probe).filter((n) => n.startsWith(prefix)).map((n) => n.slice(prefix.length)).sort();
  // With RUNNER_OVERLAP_MS, the files that saw another of the run's files running (test/fixtures/quick/test/ran.ts).
  const order = existsSync(join(probe, 'order')) ? readFileSync(join(probe, 'order'), 'utf8').split('\n').filter(Boolean) : [];
  return { code, out, ran: marked('ran-'), overlap: marked('overlap-'), order, pid: child.pid! };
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
