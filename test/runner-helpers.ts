// What the runner's tests (test/runner*.test.ts) share: a fake machine that
// test/admission.ts reads, a runner started on a fixture that keeps running,
// a quick check on the fixture project, and the admission log. Its name does
// not end in .test.ts, so the suite does not run it.
import { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { meminfo, pressureFile, ROOT, tempDir } from './helpers.ts';

export const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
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
 * A fake machine of 16 cores and one disk: /proc/stat and /proc/diskstats
 * counters that advance with the CPU and disk use the test sets, as the
 * kernel's would, and pressure and available memory files.
 *
 * The counters are written every 50 ms, and on a busy machine a write can
 * come late. CPU use reads the same whenever the file was written, as a
 * share of the CPU time that passed between two writes. Disk use does not:
 * it is the I/O time over the time the reader saw pass, so a late write
 * moves any figure but 0, by a few points at 2% and by tens at 95%
 * (I181). The disk is idle unless a test sets it, and a test that sets it
 * asserts what holds a run, not the figure, which
 * test/admission.test.ts checks on exact samples. A disk may be set past
 * 100: no kernel reports that, but the share is capped at 100%, so a disk
 * set to 400 reads fully busy unless a write comes three quarters of a
 * window late.
 */
export function machine(t: TestContext, dir: string) {
  const f = { stat: join(dir, 'stat'), diskstats: join(dir, 'diskstats'), pressure: join(dir, 'pressure'), meminfo: join(dir, 'meminfo') };
  const use = { cpu: 0.5, disk: 0 };
  let busy = 0;
  let total = 0;
  let io = 0;
  let last = Date.now();
  const put = (path: string, text: string) => {
    writeFileSync(`${path}.new`, text);
    renameSync(`${path}.new`, path);
  };
  const tick = () => {
    const now = Date.now();
    const s = (now - last) / 1000;
    last = now;
    total += 16 * 100 * s;
    busy += use.cpu * 100 * s;
    io += (use.disk / 100) * s * 1000;
    const idle = Math.round(total) - Math.round(busy);
    put(f.stat, [`cpu  ${Math.round(busy)} 0 0 ${idle} 0 0 0 0 0 0`, ...Array.from({ length: 16 }, (_, i) => `cpu${i} 0 0 0 0 0 0 0 0 0 0`), ''].join('\n'));
    put(f.diskstats, ` 259       0 nvme0n1 1 0 0 0 0 0 0 0 0 ${Math.round(io)} 0\n`);
  };
  tick();
  const timer = setInterval(tick, 50);
  atEnd(t, () => clearInterval(timer));
  const set = (m: { cpu?: number; disk?: number; pressure?: number; available?: number }) => {
    if (m.cpu !== undefined) use.cpu = m.cpu;
    if (m.disk !== undefined) use.disk = m.disk;
    if (m.pressure !== undefined) put(f.pressure, pressureFile(m.pressure));
    if (m.available !== undefined) put(f.meminfo, meminfo({ available: m.available }));
  };
  set({ pressure: 0, available: 24 });
  return { set, env: { CALLBOARD_STAT: f.stat, CALLBOARD_DISKSTATS: f.diskstats, CALLBOARD_PRESSURE: f.pressure, CALLBOARD_MEMINFO: f.meminfo } };
}

/**
 * The suite's environment without the runner's settings, which a developer
 * may set for the run that runs this suite (CALLBOARD_TEST_SLOTS=2, say);
 * a runner under test uses only the settings its test passes.
 */
export function inherited(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  // A session's own task (CALLBOARD_TASK and the rest) is not the runners': a test names theirs.
  for (const k of ['CALLBOARD_TEST_SLOTS', 'CALLBOARD_TEST_E2E_RUNS', 'CALLBOARD_TEST_CONCURRENCY', 'CALLBOARD_TEST_UNIT_CONCURRENCY', 'CALLBOARD_TEST_CPU_GATE', 'CALLBOARD_TEST_GATE', 'CALLBOARD_TEST_GATE_FIRST_MS', 'CALLBOARD_STAT', 'CALLBOARD_DISKSTATS', 'CALLBOARD_PRESSURE', 'CALLBOARD_MEMINFO', 'CALLBOARD_TASK', 'CALLBOARD_PARTICIPANT', 'CALLBOARD_LAUNCH', 'CALLBOARD_HOME_ID']) delete env[k];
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
 */
export function runner(t: TestContext, dir: string, name: string, env: NodeJS.ProcessEnv, fixture = 'still-running.ts'): Runner {
  const probe = join(dir, `probe-${name}`);
  mkdirSync(probe);
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'test', 'run.ts'), join(ROOT, 'test', 'fixtures', 'runner', fixture)], {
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
    env: { ...inherited(), CALLBOARD_TEST_TMP: dir, XDG_RUNTIME_DIR: dir, CALLBOARD_HOME: join(dir, 'home'), CALLBOARD_TEST_PROJECT: join(ROOT, 'test', 'fixtures', 'quick'), RUNNER_PROBE: probe, CALLBOARD_TEST_CPU_GATE: 'off', ...env },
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
  return { code, out, ran: marked('ran-'), overlap: marked('overlap-'), pid: child.pid! };
}

/** The summary a quick check ends with, from its first line to the end. */
export const summary = (out: string) => out.slice(out.lastIndexOf('\nQuick check ') + 1).trimEnd();
