// The admission rule behind npm test (test/admission.ts), on figures the
// test gives it: no machine is measured here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { spawnSync } from '../src/spawn.ts';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './base.ts';
import { added, admittedLine, before, DEFAULT, e2eLimit, FREE, gone, high, holdRoot, IN_MEMORY, inProgress, lockHeld, OLD_ROOT_IDLE_MS, orphaned, ROOT_LOCK, sweepOrphans, judge, queue, waiters, project, runCost, SETTLE_MS, usage, waitingLine, type Footprint, type Rules, type Run, type Sample, type Usage, type Waiter, hold } from './admission.ts';
import { pausedProbe } from './runner-helpers.ts';
import { flockHeld, runsIn } from '../src/testqueuefiles.ts';

const GiB = 1024 ** 3;
const NOW = 1_000_000_000;
const idle: Usage = { cores: 16, cpu: 0.5, disk: 2, device: 'nvme0n1', available: 24 * GiB, pressure: 0 };
const rules: Rules = { cap: null, e2eRuns: 2, maxPressure: 20, minAvailable: 4 * GiB };
const suite: Footprint = { cpu: 6, memory: 1.5 * GiB, disk: 10 };
const running = (agoMs: number, footprint = suite): Run => ({ pid: 1, started: NOW - agoMs, footprint });
const settled = [running(5 * 60_000)];

test('utilization is the change in the counters between two samples', () => {
  const a: Sample = { at: 0, cpu: { busy: 1000, total: 16_000, cpus: 16 }, disks: new Map([['sda', 0], ['nvme0n1', 500]]), available: null, pressure: null };
  const b: Sample = { at: 2000, cpu: { busy: 1800, total: 19_200, cpus: 16 }, disks: new Map([['sda', 100], ['nvme0n1', 1500]]), available: 8 * GiB, pressure: 1 };
  const u = usage(a, b);
  assert.equal(u.cpu, 4, '800 of 3200 ticks busy on 16 CPUs is 4 cores');
  assert.equal(u.disk, 50, 'the busiest disk: 1000 ms of I/O in 2000 ms');
  assert.equal(u.device, 'nvme0n1');
  assert.equal(u.available, 8 * GiB);
  assert.equal(usage(b, b).cpu, null, 'no time passed: unknown, never zero');
  assert.equal(usage({ ...a, cpu: null, disks: null }, b).disk, null);
});

test('a run is sized by its concurrency', () => {
  assert.equal(runCost(30, 20, 8, 4), 8, 'the full suite with the defaults');
  assert.equal(runCost(1, 0, 8, 4), 0.5, 'one unit file');
  assert.equal(runCost(0, 2, 8, 4), 2, 'two end-to-end files');
});

test('the projection is the median of the last five runs that measured it, per unit of cost, and the default before any', () => {
  assert.deepEqual(project([], 8).footprint, { cpu: 8, memory: 1.5 * GiB, disk: 20 });
  assert.equal(project([], 8).runs, 0);
  const h = [
    { cost: 8, cpu: 40, memory: 1 * GiB, disk: 4 }, // dropped: older than the last five
    { cost: 8, cpu: 4, memory: 1 * GiB, disk: null },
    { cost: 8, cpu: 6, memory: 2 * GiB, disk: 8 },
    { cost: 8, cpu: 5, memory: null, disk: 8 },
    { cost: 4, cpu: 2, memory: 1 * GiB, disk: 2 },
    { cost: 8, cpu: 12, memory: 1 * GiB, disk: 16 },
  ];
  const p = project(h, 8);
  assert.equal(p.footprint.cpu, 5, 'median of 4, 6, 5, 4 (2 for cost 4), 12');
  assert.equal(p.footprint.memory, 1 * GiB);
  assert.equal(p.footprint.disk, 8);
  assert.equal(project(h, 0.5).footprint.cpu, 5 / 16, 'scaled to a one-file run');
  assert.equal(project([{ cost: 8, cpu: null, memory: null, disk: null }], 8).footprint.cpu, DEFAULT.cpu * 8);
});

test('files kept in memory count as memory and not as disk: a run learns those two only from runs that kept theirs in the same place', () => {
  const h = [
    { cost: 8, cpu: 4, memory: 1 * GiB, disk: 40, inMemory: false },
    { cost: 8, cpu: 6, memory: 3 * GiB, disk: 1, inMemory: true },
  ];
  assert.deepEqual(project(h, 8, true).footprint, { cpu: 5, memory: 3 * GiB, disk: 1 });
  assert.deepEqual(project(h, 8, false).footprint, { cpu: 5, memory: 1 * GiB, disk: 40 });
  // Before any run kept its files in memory, whatever runs on the disk added.
  const first = project(h.slice(0, 1), 8, true).footprint;
  assert.equal(first.disk, IN_MEMORY.disk * 8);
  assert.ok(first.disk < DEFAULT.disk * 8 && first.memory > DEFAULT.memory * 8, JSON.stringify(first));
});

test('an idle machine admits a run at once', () => {
  const v = judge(idle, [], suite, rules, NOW);
  assert.equal(v.ok, true);
  assert.equal(v.alone, false);
  assert.equal(v.summary, 'CPU 0.5 of 16 cores busy, 0 runs in progress');
});

test('two suites started together on an idle machine both start when what a suite adds fits twice', () => {
  const first = [running(1_000)];
  assert.equal(judge(idle, first, suite, rules, NOW).ok, true, '0.5 + 6 + 6 is within 12.8');
  const big = { ...suite, cpu: 8 };
  const v = judge(idle, [running(1_000, big)], big, rules, NOW);
  assert.equal(v.ok, false, 'the default of 8 cores does not fit twice');
  assert.equal(waitingLine(v, 10_000),
    'waiting for the machine: CPU 0.5 of 16 cores busy, plus 8 for a run that has just started (this run adds about 8, and starts while the total stays within 12.8), 1 run in progress; next check in 10 s');
});

test('CPU, disk, memory, and pressure each hold a run, and say what lets it start', () => {
  const hot = judge({ ...idle, cpu: 11.2 }, settled, suite, rules, NOW);
  assert.equal(hot.ok, false);
  assert.equal(waitingLine(hot, 10_000),
    'waiting for the machine: CPU 11.2 of 16 cores busy (this run adds about 6, and starts while the total stays within 12.8), 1 run in progress; next check in 10 s');
  assert.equal(judge({ ...idle, cpu: 6.8 }, settled, suite, rules, NOW).ok, true, '6.8 + 6 is within 12.8');

  const disk = judge({ ...idle, disk: 75 }, settled, suite, rules, NOW);
  assert.deepEqual(disk.reasons, ['disk nvme0n1 busy 75% of the time (this run adds about 10%, and starts while the total stays within 80%)']);
  assert.equal(judge({ ...idle, disk: 70 }, settled, suite, rules, NOW).ok, true);

  const short = judge({ ...idle, available: 5 * GiB }, settled, suite, rules, NOW);
  assert.deepEqual(short.reasons, ['5 GiB of memory available (this run needs about 1.5 GiB above 4 GiB; resources.min-available)']);
  assert.equal(judge({ ...idle, available: 5.5 * GiB }, settled, suite, rules, NOW).ok, true);

  const pressed = judge({ ...idle, pressure: 25 }, settled, suite, rules, NOW);
  assert.deepEqual(pressed.reasons, ['memory pressure 25% (a run starts at 20% or less; resources.max-pressure)']);
  assert.equal(judge({ ...idle, pressure: 20 }, settled, suite, rules, NOW).ok, true, 'at the threshold is fine');
});

test('a run whose files started in the last 20 s, or have not started, counts with its projection, since the measurement does not show it yet', () => {
  assert.equal(judge({ ...idle, cpu: 4 }, [running(5_000)], suite, rules, NOW).ok, false, '4 + 6 + 6 passes 12.8');
  assert.equal(judge({ ...idle, cpu: 4 }, [running(SETTLE_MS)], suite, rules, NOW).ok, true, 'once settled, the measurement counts');
  // This runner's runs say when their files started: a quick check's typecheck comes first, and would hide the tier behind it.
  const files = (filesAt: number | null) => judge({ ...idle, cpu: 4 }, [{ ...running(60_000), filesAt }], suite, rules, NOW).ok;
  assert.equal(files(null), false, 'admitted a minute ago, still in its typecheck');
  assert.equal(files(NOW - 5_000), false);
  assert.equal(files(NOW - SETTLE_MS), true);
  const mem = judge({ ...idle, available: 6 * GiB }, [running(5_000)], suite, rules, NOW);
  assert.match(mem.reasons[0]!, /^6 GiB of memory available, plus 1\.5 GiB for a run that has just started \(this run needs about 1\.5 GiB above 4 GiB/);
});

test('a run always starts when no other is in progress', () => {
  const v = judge({ ...idle, cpu: 15, disk: 100, pressure: 90, available: 1 * GiB }, [], suite, rules, NOW);
  assert.equal(v.ok, true);
  assert.equal(v.alone, true);
});

test('CALLBOARD_TEST_SLOTS, when set, is the most runs at once, however idle the machine; unset, room alone decides', () => {
  const two = [running(60_000), running(60_000)];
  const tiny = { cpu: 0.3, memory: 0, disk: 0 };
  const v = judge(idle, two, tiny, { ...rules, cap: 2 }, NOW);
  assert.equal(v.ok, false);
  assert.deepEqual(v.reasons, ['at most 2 at once (CALLBOARD_TEST_SLOTS)']);
  assert.equal(judge(idle, [...two, ...two, ...two], tiny, rules, NOW).ok, true);
});

test('unknown figures never hold a run', () => {
  const v = judge({ cores: 16, cpu: null, disk: null, device: null, available: null, pressure: null }, settled, suite, rules, NOW);
  assert.equal(v.ok, true);
  assert.equal(v.summary, 'CPU use unknown on 16 cores, 1 run in progress');
});

test('what a run added: its sustained CPU and disk above admission, and the most memory it took', () => {
  assert.equal(high([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), 8);
  assert.equal(high([-2, -1, -3]), 0, 'never below zero');
  const base: Usage = { ...idle, cpu: 2, disk: 4, available: 20 * GiB };
  const w = (cpu: number, disk: number, availableGiB: number): Usage => ({ ...idle, cpu, disk, available: availableGiB * GiB });
  const a = added(base, [w(5, 6, 19), w(8, 14, 18.5), w(7, 4, 19.5), w(2, 4, 20)]);
  assert.equal(a.cpu, 6, 'the 80th percentile (nearest rank) of 3, 6, 5, 0');
  assert.equal(a.disk, 10);
  assert.equal(a.memory, 1.5 * GiB);
  assert.deepEqual(added(base, [w(5, 6, 19), w(8, 14, 18.5)]), { cpu: null, memory: null, disk: null }, 'too few windows to learn from');
  assert.equal(added({ ...base, cpu: null }, [w(5, 6, 19), w(8, 14, 18.5), w(7, 4, 19.5)]).cpu, null);
});

test('a run is gone only when no process has its pid, not when signalling it is refused', { skip: process.getuid?.() === 0 && 'root may signal any process' }, () => {
  assert.equal(gone(process.pid), false);
  assert.equal(gone(1), false, 'init refuses the signal (EPERM), and is alive');
  assert.equal(gone(2 ** 22 + 1), true, 'above the largest pid Linux hands out');
  assert.equal(gone(0), true);
});

/** Whether bwrap can give a command a pid namespace of its own here, as a sandboxed agent's shell has. */
const pidNamespace = spawnSync('bwrap', ['--dev-bind', '/', '/', '--unshare-pid', '--proc', '/proc', 'true']).status === 0;

test('a live run\'s root is never taken for an orphan, from a pid namespace of its own that cannot see its pid, by this runner or one from before the lock', { skip: !pidNamespace && 'bwrap cannot make a pid namespace here' }, (t) => {
  // This process is the run: it holds its root's lock and marks the root, as test/run.ts does.
  const root = join(tempDir(t), 'cb-run-live');
  mkdirSync(root);
  const lock = holdRoot(root);
  // Runners in a sandbox with a pid namespace of their own, and the same temp directory, look at it: this one, and
  // one from before the lock (ce18f36's test/run.ts), which sweeps a root whose runner.pid names a pid it cannot see.
  const older = `(() => { let pid = 0; try { pid = Number(fs.readFileSync(${JSON.stringify(join(root, 'runner.pid'))}, 'utf8')) || 0; } catch { return false; } return a.gone(pid); })()`;
  const look = spawnSync('bwrap', ['--dev-bind', '/', '/', '--unshare-pid', '--proc', '/proc', process.execPath, '--disable-warning=ExperimentalWarning', '--input-type=module', '-e',
    `import * as fs from 'node:fs'; const a = await import(${JSON.stringify(join(import.meta.dirname, 'admission.ts'))}); console.log(JSON.stringify([a.gone(${process.pid}), a.orphaned(${JSON.stringify(root)}), ${older}]));`], { encoding: 'utf8' });
  assert.equal(look.status, 0, look.stderr);
  const [pidGone, taken, takenByOlder] = JSON.parse(look.stdout) as [boolean, boolean, boolean];
  assert.equal(pidGone, true, 'from inside, the live run\'s pid is no process: its pid is no proof');
  assert.equal(taken, false, 'its lock is held: the root is live');
  assert.equal(takenByOlder, false, 'an older runner finds no runner.pid: a root still being made, which it leaves');
  assert.equal(orphaned(root), false, 'and from here');
  // The run ends without removing its root (kill -9): the lock goes with it, and the root is orphaned.
  lock.close();
  assert.equal(orphaned(root), true);
});

test('a root removed by another sweep while this one looks at it is not an orphan, and its lock is not made again', (t) => {
  const dir = tempDir(t);
  const make = (name: string) => {
    const r = join(dir, name);
    mkdirSync(r);
    holdRoot(r).close();
    return r;
  };
  // Removed between finding its marker and opening its lock.
  const whole = make('cb-run-whole');
  assert.equal(orphaned(whole, { beforeProbe: () => rmSync(whole, { recursive: true, force: true }) }), false);
  assert.equal(existsSync(whole), false, 'nothing made again');
  // Its lock went first, as a recursive removal may take it.
  const part = make('cb-run-part');
  assert.equal(orphaned(part, { beforeProbe: () => rmSync(join(part, ROOT_LOCK)) }), false);
  assert.equal(existsSync(join(part, ROOT_LOCK)), false, 'the lock is not made again');
  assert.equal(lockHeld(join(dir, 'missing.lock')), null);
  assert.equal(existsSync(join(dir, 'missing.lock')), false);
});

test('the startup sweep says which orphaned root it could not remove, and passes over one another runner removed meanwhile', { skip: process.getuid?.() === 0 && 'root removes through permissions' }, (t) => {
  const base = tempDir(t);
  const orphan = (name: string) => {
    const r = join(base, name);
    mkdirSync(join(r, 'cb-e2e-x'), { recursive: true });
    writeFileSync(join(r, 'cb-e2e-x', 'callboard.db'), '');
    holdRoot(r).close();
    return r;
  };
  // A file the sweep cannot remove: its directory is read-only.
  const stuck = orphan('cb-run-stuck');
  chmodSync(join(stuck, 'cb-e2e-x'), 0o555);
  const said: string[] = [];
  try {
    sweepOrphans(base, (l) => said.push(l));
  } finally {
    chmodSync(join(stuck, 'cb-e2e-x'), 0o755);
  }
  assert.equal(said.length, 1, said.join('\n'));
  // The path as given, which may hold characters a pattern reads specially (CALLBOARD_TEST_TMP is the developer's to choose).
  assert.ok(said[0]!.startsWith(`could not remove the orphaned test root ${stuck}: `), said[0]);
  assert.match(said[0]!, /EACCES/);
  assert.ok(existsSync(join(stuck, 'cb-e2e-x', 'callboard.db')), 'left as it was');
  rmSync(stuck, { recursive: true });
  // Removed by another runner between being judged orphaned and being swept: gone either way, and nothing said.
  const raced = orphan('cb-run-raced');
  const racedSaid: string[] = [];
  sweepOrphans(base, (l) => racedSaid.push(l), { beforeSweep: (r) => rmSync(r, { recursive: true, force: true }) });
  assert.deepEqual(racedSaid, []);
  assert.equal(existsSync(raced), false);
  // And an orphan the sweep can remove goes, with nothing said.
  const plain = orphan('cb-run-plain');
  const plainSaid: string[] = [];
  sweepOrphans(base, (l) => plainSaid.push(l));
  assert.deepEqual(plainSaid, []);
  assert.equal(existsSync(plain), false);
});

test('a root an older runner made, with no lock, is orphaned only once its pid is gone and it has lain untouched for a while', (t) => {
  const dir = tempDir(t);
  const root = (name: string, pid: number | null, ageMs: number) => {
    const r = join(dir, name);
    mkdirSync(r);
    if (pid !== null) writeFileSync(join(r, 'runner.pid'), String(pid));
    writeFileSync(join(r, 'busy'), '1.00');
    const at = new Date(Date.now() - ageMs);
    for (const p of [join(r, 'busy'), r]) utimesSync(p, at, at);
    return r;
  };
  const dead = 2 ** 22 + 1;
  assert.equal(orphaned(root('fresh', dead, 60_000)), false, 'touched a minute ago: a live run its pid may not show');
  assert.equal(orphaned(root('old', dead, OLD_ROOT_IDLE_MS + 60_000)), true);
  assert.equal(orphaned(root('alive', process.pid, OLD_ROOT_IDLE_MS + 60_000)), false, 'its pid lives');
  assert.equal(orphaned(root('making', null, OLD_ROOT_IDLE_MS + 60_000)), false, 'no pid yet: still being made, or not a runner\'s');
});

test('a run waits for its turn, even on an empty machine, and says who goes first', () => {
  const v = judge(idle, [], suite, rules, NOW, { ...FREE, ahead: 2 });
  assert.equal(v.ok, false);
  assert.equal(waitingLine(v, 10_000), 'waiting for the machine: CPU 0.5 of 16 cores busy, 0 runs in progress, 2 earlier runs waiting first; next check in 10 s');
  assert.deepEqual(judge(idle, [], suite, rules, NOW, { ...FREE, ahead: 1, afterFast: true }).reasons, ['a run in the fast lane goes first']);
  assert.deepEqual(judge(idle, [], suite, rules, NOW, { ...FREE, ahead: 2, yields: true }, 44).reasons, ['1 earlier run waiting first', 'a run in the slow lane goes first: runs in the fast lane that cost 44.0 core-minutes have passed it']);
  assert.equal(judge(idle, [], suite, rules, NOW).ok, true);
  assert.equal(before({ pid: 9, arrived: 1 }, { pid: 1, arrived: 2 }), true);
  assert.equal(before({ pid: 1, arrived: 2 }, { pid: 9, arrived: 2 }), true, 'the pid breaks a tie');
  assert.equal(before({ pid: 9, arrived: 2 }, { pid: 1, arrived: 2 }), false);
});

test('two slow runs with end-to-end files at once by default; a third waits; a fast run\'s end-to-end files do not count', () => {
  const full: Run = { ...running(60_000), e2e: true, lane: 'slow' };
  const older: Run = { ...running(60_000), e2e: true };
  const quick: Run = { ...running(60_000), e2e: true, lane: 'fast' };
  const me: Waiter = { pid: 30, arrived: 30, e2e: true, e2eRuns: 2, lane: 'slow', coreMin: 37, line: 30 };
  const go = (inProgress: Run[], e2eRuns = 2) => judge(idle, inProgress, suite, { ...rules, e2eRuns }, NOW, queue({ ...me, e2eRuns }, [], inProgress));
  assert.equal(go([full]).ok, true, 'a second beside one');
  const third = go([full, full]);
  assert.equal(third.ok, false, 'a third waits');
  assert.deepEqual(third.reasons, ['2 runs are in their end-to-end tests (at most 2 runs with end-to-end tests at once; set CALLBOARD_TEST_E2E_RUNS to change it)']);
  assert.equal(go([full, older]).ok, false, 'an older runner\'s run counts as slow');
  assert.equal(go([full, quick, quick]).ok, true);
  assert.equal(go([full, full, full], 3).ok, false, 'three at the limit of three');
  const one = go([full], 1);
  assert.deepEqual(one.reasons, ['1 run is in its end-to-end tests (at most 1 run with end-to-end tests at once; set CALLBOARD_TEST_E2E_RUNS to change it)']);
  assert.equal(e2eLimit(1, 1), one.reasons[0]);
  assert.equal(go([], 1).ok, true, 'alone');
});

test('a run the quick place holds waits, however idle the machine, and says so', () => {
  const quick: Run = { ...running(60_000), e2e: false, lane: 'fast', place: true };
  const me: Waiter = { pid: 30, arrived: 30, e2e: false, e2eRuns: 2, lane: 'fast', coreMin: 22, line: 30, quick: true };
  const v = judge(idle, [quick], suite, rules, NOW, queue(me, [], [quick]));
  assert.equal(v.ok, false);
  assert.deepEqual(v.reasons, ['a quick run that costs more than 2 core-minutes is in progress, and those go one at a time']);
  assert.equal(judge(idle, [quick], suite, rules, NOW, queue({ ...me, coreMin: 0.4 }, [], [quick])).ok, true, 'a cheap one goes beside it');
});

test('the machine still holds a second run with end-to-end files', () => {
  const full: Run[] = [{ ...running(5 * 60_000), e2e: true, lane: 'slow' }];
  const second = (u: Partial<Usage>) => judge({ ...idle, ...u }, full, suite, rules, NOW);
  assert.equal(second({}).ok, true, 'room for it');
  const cpu = second({ cpu: 7 });
  assert.equal(cpu.ok, false, '7 + 6 passes 12.8');
  assert.equal(cpu.cpuHolds, true);
  assert.match(second({ disk: 75 }).reasons.join(), /^disk nvme0n1 busy 75%/);
  assert.match(second({ available: 5 * GiB }).reasons.join(), /resources\.min-available/);
  assert.match(second({ pressure: 25 }).reasons.join(), /resources\.max-pressure/);
  for (const v of [second({ disk: 75 }), second({ available: 5 * GiB }), second({ pressure: 25 })]) assert.equal(v.ok, false);
});

test('a run that waited says how long, once admitted', () => {
  const v = judge({ ...idle, cpu: 6 }, settled, suite, rules, NOW);
  assert.equal(admittedLine(v, 30_000), 'admitted after waiting 30 s: CPU 6.0 of 16 cores busy, 1 run in progress');
});

test('in progress beside the listed runs: an older runner\'s quick check, and a run that holds the quick place and could not list itself; each has the quick place', async (t) => {
  const dir = tempDir(t);
  const lock = async (name: string, text: string) => {
    writeFileSync(join(dir, name), text);
    const h = spawn('flock', [join(dir, name), '-c', 'echo held; exec cat'], { stdio: ['pipe', 'pipe', 'ignore'] });
    const gone = new Promise<void>((ok) => h.on('exit', () => ok()));
    t.after(() => h.kill());
    await new Promise<void>((ok) => h.stdout!.once('data', () => ok()));
    return { pid: h.pid!, release: () => (h.kill(), gone) };
  };
  const kinds = () => inProgress(dir, suite, false).map((r) => [r.pid, r.lane, r.place, r.unlisted ? 'unlisted' : '']);
  writeFileSync(join(dir, 'callboard-test-quick-place.lock'), '');
  assert.deepEqual(kinds(), [], 'the file alone is no run');
  const place = await lock('callboard-test-quick-place.lock', '');
  assert.deepEqual(kinds(), [[0, 'fast', true, 'unlisted']]);
  assert.match(inProgress(dir, suite, false)[0]!.unlisted!, new RegExp(`^${place.pid}:\\d+$`), 'the process that holds it, and when it started');
  writeFileSync(join(dir, 'callboard-test-quick-place.lock'), String(place.pid));
  assert.deepEqual(kinds(), [], 'a listed run that is just ending, its run lock gone first, holds nobody');
  const listed = await lock('callboard-test-run-21.lock', JSON.stringify({ pid: 21, started: 1, e2e: false, lane: 'fast', coreMin: 22, line: 30, quick: true, place: true, filesAt: null }));
  assert.deepEqual(kinds(), [[21, 'fast', true, '']], 'a listed run\'s hold is its own');
  await listed.release();
  await place.release();
  const quick = await lock('callboard-test-quick-22.lock', JSON.stringify({ pid: 22, started: 5, e2e: true }));
  assert.deepEqual(kinds(), [[22, 'fast', true, '']]);
  await quick.release();
  assert.deepEqual(kinds(), []);
});

test('a locked ticket without a pid holds nobody; an unlocked one is a dead waiter, swept', async (t) => {
  const dir = tempDir(t);
  const lock = async (name: string, text: string) => {
    writeFileSync(join(dir, name), text);
    const h = spawn('flock', [join(dir, name), '-c', 'echo held; exec cat'], { stdio: ['pipe', 'pipe', 'ignore'] });
    t.after(() => h.kill());
    await new Promise<void>((ok) => h.stdout!.once('data', () => ok()));
  };
  await lock('callboard-test-wait-11.ticket', JSON.stringify({ pid: 11, arrived: 5 })); // an older runner's: no kind
  await lock('callboard-test-wait-12.ticket', ''); // recreated empty by flock after a sweep
  await lock('callboard-test-wait-14.ticket', JSON.stringify({ pid: 14, arrived: 6, e2e: true, e2eRuns: 2 }));
  await lock('callboard-test-wait-15.ticket', JSON.stringify({ pid: 15, arrived: 7, e2e: false, e2eRuns: 2, lane: 'fast', coreMin: 22, line: 30, quick: true }));
  writeFileSync(join(dir, 'callboard-test-wait-13.ticket'), JSON.stringify({ pid: 13, arrived: 1 })); // its waiter died
  assert.deepEqual(waiters(dir, true).sort((a, b) => a.pid - b.pid), [{ pid: 11, arrived: 5 }, { pid: 14, arrived: 6, e2e: true, e2eRuns: 2 }, { pid: 15, arrived: 7, e2e: false, e2eRuns: 2, lane: 'fast', coreMin: 22, line: 30, quick: true }]);
  assert.ok(!existsSync(join(dir, 'callboard-test-wait-13.ticket')), 'the dead waiter\'s ticket was swept');
  assert.ok(existsSync(join(dir, 'callboard-test-wait-12.ticket')), 'a locked ticket is never swept');
});

test('a lock goes with the process that holds it, so no lock is seen without its holder: a run that ends is not taken for a sandboxed one', { skip: process.platform !== 'linux' && 'needs /proc' }, async (t) => {
  const file = join(tempDir(t), 'place.lock');
  const h = await hold(file, true);
  t.after(() => h!.release());
  assert.equal(flockHeld(file), true);
  // Looked at without a pause for Node to notice the exit, when it closes the pipe that the holder's command waits on.
  process.kill(h!.pid, 'SIGKILL');
  const ended = () => !existsSync(`/proc/${h!.pid}/stat`) || / Z /.test(readFileSync(`/proc/${h!.pid}/stat`, 'utf8'));
  const by = Date.now() + 10_000;
  while (!ended() && Date.now() < by);
  assert.ok(ended());
  assert.equal(flockHeld(file), false);
});

test('a quick place freed while it is looked at is held by nobody', (t) => {
  const dir = tempDir(t);
  writeFileSync(join(dir, 'callboard-test-quick-place.lock'), '');
  let looks = 0;
  assert.deepEqual(runsIn(dir, () => looks++ === 0), [], 'held at the first look, and free since');
});

test('a process that only looks at a lock is never taken for its holder, by a look or by /proc/locks', async (t) => {
  const dir = tempDir(t);
  const file = join(dir, 'callboard-test-quick-place.lock');
  writeFileSync(file, '');
  const reader = await pausedProbe(t, file);
  assert.deepEqual(runsIn(dir, flockHeld), [], 'looked at while the reader looks');
  assert.deepEqual(runsIn(dir, () => true).map((r) => r.unlisted), ['unknown'], 'and not named, when the holder went just before');
  assert.equal(await reader.release(), 0, 'the reader found it free');
  const h = await hold(file, true);
  t.after(() => h!.release());
  assert.match(runsIn(dir, flockHeld)[0]!.unlisted!, new RegExp(`^${h!.pid}:`), 'a real holder is seen and named');
});
