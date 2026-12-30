// The admission rule behind npm test (test/admission.ts), on figures the
// test gives it: no machine is measured here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { spawnSync } from '../src/spawn.ts';
import { chmodSync, existsSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './helpers.ts';
import { added, admittedLine, before, capFor, DEFAULT, e2eLimit, gone, high, holdRoot, IN_MEMORY, lockHeld, OLD_ROOT_IDLE_MS, orphaned, ROOT_LOCK, sweepOrphans, judge, queue, waiters, project, runCost, SETTLE_MS, usage, waitingLine, type Footprint, type Rules, type Run, type Sample, type Usage, type Waiter } from './admission.ts';

const GiB = 1024 ** 3;
const NOW = 1_000_000_000;
const idle: Usage = { cores: 16, cpu: 0.5, disk: 2, device: 'nvme0n1', available: 24 * GiB, pressure: 0 };
const rules: Rules = { cap: 2, capSet: false, e2eRuns: 2, maxPressure: 20, minAvailable: 4 * GiB };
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

test('a run is sized by its concurrency, and the cap by its projected CPU', () => {
  assert.equal(runCost(30, 20, 8, 4), 8, 'the full suite with the defaults');
  assert.equal(runCost(1, 0, 8, 4), 0.5, 'one unit file');
  assert.equal(runCost(0, 2, 8, 4), 2, 'two end-to-end files');
  assert.equal(capFor(null, 16, 6), 2, 'unset: cores / projected CPU');
  assert.equal(capFor(null, 4, 8), 1, 'never below one');
  assert.equal(capFor(3, 16, 6), 3, 'CALLBOARD_TEST_SLOTS');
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
    'waiting for the machine: CPU 0.5 of 16 cores busy, plus 8 for a run started in the last 20 s (this run adds about 8, and starts while the total stays within 12.8), 1 run in progress; next check in 10 s');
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

test('a run admitted in the last 20 s counts with its projection, since the measurement does not show it yet', () => {
  assert.equal(judge({ ...idle, cpu: 4 }, [running(5_000)], suite, rules, NOW).ok, false, '4 + 6 + 6 passes 12.8');
  assert.equal(judge({ ...idle, cpu: 4 }, [running(SETTLE_MS)], suite, rules, NOW).ok, true, 'once settled, the measurement counts');
  const mem = judge({ ...idle, available: 6 * GiB }, [running(5_000)], suite, rules, NOW);
  assert.match(mem.reasons[0]!, /^6 GiB of memory available, plus 1\.5 GiB for a run started in the last 20 s \(this run needs about 1\.5 GiB above 4 GiB/);
});

test('a run always starts when no other is in progress', () => {
  const v = judge({ ...idle, cpu: 15, disk: 100, pressure: 90, available: 1 * GiB }, [], suite, rules, NOW);
  assert.equal(v.ok, true);
  assert.equal(v.alone, true);
});

test('the cap holds however idle the machine', () => {
  const two = [running(60_000), running(60_000)];
  const tiny = { cpu: 0.3, memory: 0, disk: 0 };
  const v = judge(idle, two, tiny, rules, NOW);
  assert.equal(v.ok, false);
  assert.deepEqual(v.reasons, ['at most 2 at once on 16 cores (set CALLBOARD_TEST_SLOTS to change it)']);
  assert.deepEqual(judge(idle, two, tiny, { ...rules, capSet: true }, NOW).reasons, ['at most 2 at once (CALLBOARD_TEST_SLOTS)']);
  assert.equal(judge(idle, two, tiny, { ...rules, cap: 3 }, NOW).ok, true);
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

test('first come, first served: a run waits while an earlier one waits, even on an empty machine', () => {
  const v = judge(idle, [], suite, rules, NOW, 2);
  assert.equal(v.ok, false);
  assert.equal(waitingLine(v, 10_000), 'waiting for the machine: CPU 0.5 of 16 cores busy, 0 runs in progress, 2 earlier runs waiting first; next check in 10 s');
  assert.equal(judge(idle, [], suite, rules, NOW, 0).ok, true);
  assert.equal(before({ pid: 9, arrived: 1 }, { pid: 1, arrived: 2 }), true);
  assert.equal(before({ pid: 1, arrived: 2 }, { pid: 9, arrived: 2 }), true, 'the pid breaks a tie');
  assert.equal(before({ pid: 9, arrived: 2 }, { pid: 1, arrived: 2 }), false);
});

test('two runs with end-to-end files at once by default; a third waits; unit-only runs start beside anything', () => {
  const unitOnly = { ...running(60_000), e2e: false };
  const full = { ...running(60_000), e2e: true };
  const roomy = { ...rules, cap: 8 }; // so only the end-to-end limit can hold a run
  assert.equal(judge(idle, [full], suite, roomy, NOW, 0, true).ok, true, 'a second beside one');
  const third = judge(idle, [full, full], suite, roomy, NOW, 0, true);
  assert.equal(third.ok, false, 'a third waits');
  assert.deepEqual(third.reasons, ['2 runs are in their end-to-end tests (at most 2 runs with end-to-end tests at once; set CALLBOARD_TEST_E2E_RUNS to change it)']);
  assert.equal(judge(idle, [full, running(60_000)], suite, roomy, NOW, 0, true).ok, false, 'a run of unknown kind counts as end-to-end');
  assert.equal(judge(idle, [full, unitOnly], suite, roomy, NOW, 0, true).ok, true, 'a unit-only run does not count');
  assert.equal(judge(idle, [full, full], suite, roomy, NOW, 0, false).ok, true, 'a unit-only run beside two full ones');
  assert.equal(judge(idle, [full, full, full], suite, { ...roomy, e2eRuns: 3 }, NOW, 0, true).ok, false, 'three at the limit of three');
});

test('CALLBOARD_TEST_E2E_RUNS=1 restores one run with end-to-end files at a time', () => {
  const full = { ...running(60_000), e2e: true };
  const one = { ...rules, cap: 8, e2eRuns: 1 };
  const v = judge(idle, [full], suite, one, NOW, 0, true);
  assert.equal(v.ok, false);
  assert.deepEqual(v.reasons, ['1 run is in its end-to-end tests (at most 1 run with end-to-end tests at once; set CALLBOARD_TEST_E2E_RUNS to change it)']);
  assert.equal(judge(idle, [{ ...full, e2e: false }], suite, one, NOW, 0, true).ok, true, 'beside a unit-only run');
  assert.equal(judge(idle, [], suite, one, NOW, 0, true).ok, true, 'alone');
  assert.equal(e2eLimit(1, 1), v.reasons[0]);
});

test('the machine still holds a second run with end-to-end files', () => {
  const full = [{ ...running(5 * 60_000), e2e: true }];
  const roomy = { ...rules, cap: 8 };
  const second = (u: Partial<Usage>, r: Rules = roomy, ahead = 0) => judge({ ...idle, ...u }, full, suite, r, NOW, ahead, true);
  assert.equal(second({}).ok, true, 'room for it');
  const cpu = second({ cpu: 7 });
  assert.equal(cpu.ok, false, '7 + 6 passes 12.8');
  assert.equal(cpu.cpuHolds, true);
  assert.match(second({ disk: 75 }).reasons.join(), /^disk nvme0n1 busy 75%/);
  assert.match(second({ available: 5 * GiB }).reasons.join(), /resources\.min-available/);
  assert.match(second({ pressure: 25 }).reasons.join(), /resources\.max-pressure/);
  assert.deepEqual(second({}, { ...roomy, cap: 1 }).reasons, ['at most 1 at once on 16 cores (set CALLBOARD_TEST_SLOTS to change it)']);
  assert.match(second({}, roomy, 1).reasons.join(), /1 earlier run waiting first/);
  for (const v of [cpu, second({ disk: 75 }), second({ available: 5 * GiB }), second({ pressure: 25 }), second({}, { ...roomy, cap: 1 }), second({}, roomy, 1)]) assert.equal(v.ok, false);
  // A second that just started counts toward the projection.
  assert.equal(judge(idle, [{ ...running(5_000), e2e: true }], suite, roomy, NOW, 0, true).ok, true, '0.5 + 6 + 6 is within 12.8');
  assert.equal(judge(idle, [{ ...running(5_000), e2e: true }, { ...running(5_000), e2e: false }], suite, roomy, NOW, 0, true).ok, false, '0.5 + 6 + 6 + 6 passes 12.8');
});

test('a run of unit files only goes ahead of earlier runs that wait on the end-to-end limit, and says so', () => {
  const full = { ...running(5 * 60_000), e2e: true };
  const twoFull = [full, full];
  const roomy = { ...rules, cap: 8 };
  const oneFile: Footprint = { cpu: 0.4, memory: 0.1 * GiB, disk: 1 };
  const waiting = (pid: number, e2e?: boolean, e2eRuns = 2): Waiter => ({ pid, arrived: pid, ...(e2e === undefined ? {} : { e2e, e2eRuns }) });
  const two = [waiting(21, true), waiting(22, true)];
  const me = { pid: 30, arrived: 30, e2e: false };

  // Two full runs in progress and two more waiting on the limit: a one-file unit run starts at once.
  assert.deepEqual(queue(me, [...two, me], twoFull), { ahead: 0, passing: 2 });
  const v = judge({ ...idle, cpu: 12 }, twoFull, oneFile, roomy, NOW, 0, false, 2);
  assert.equal(v.ok, true, '12 + 0.4 is within 12.8');
  assert.equal(admittedLine(v, 0, false),
    'starting ahead of 2 earlier runs that wait on the end-to-end limit (this run has no end-to-end files): CPU 12.0 of 16 cores busy, 2 runs in progress');
  assert.equal(admittedLine(v, 30_000, true),
    'admitted after waiting 30 s, ahead of 2 earlier runs that wait on the end-to-end limit (this run has no end-to-end files): CPU 12.0 of 16 cores busy, 2 runs in progress');
  assert.equal(admittedLine({ ...v, passing: 0 }, 0, false), null, 'a run that passed nobody and never waited says nothing');

  // Passing frees it from the line, not from the machine: one that would push the CPU over waits, and says whom it will pass.
  const hot = judge({ ...idle, cpu: 12.6 }, twoFull, oneFile, roomy, NOW, 0, false, 2);
  assert.equal(hot.ok, false);
  assert.equal(waitingLine(hot, 10_000),
    'waiting for the machine: CPU 12.6 of 16 cores busy (this run adds about 0.4, and starts while the total stays within 12.8), 2 runs in progress; ahead of 2 earlier runs that wait on the end-to-end limit (this run has no end-to-end files); next check in 10 s');

  // Only unit runs pass, and only full runs the limit holds now.
  assert.deepEqual(queue({ ...me, e2e: true }, two, twoFull), { ahead: 2, passing: 0 }, 'a full run keeps its place in line');
  assert.deepEqual(queue(me, [waiting(20, false), ...two], twoFull), { ahead: 1, passing: 2 }, 'an earlier unit run goes first');
  assert.deepEqual(queue(me, [waiting(20), ...two], twoFull), { ahead: 1, passing: 2 }, "an older runner's ticket, of unknown kind, goes first");
  assert.deepEqual(queue(me, [waiting(21, true, 3)], twoFull), { ahead: 1, passing: 0 }, 'one whose limit of three is not reached goes first');
  assert.deepEqual(queue(me, [...two, waiting(40, true)], twoFull), { ahead: 0, passing: 2 }, 'a later waiter is neither');
  assert.deepEqual(queue(me, two, [full, { ...full, e2e: false }]), { ahead: 2, passing: 0 }, 'a unit run in progress does not fill the limit');
});

test('a run of unit files only does not pass a full run that waits on the machine alone', () => {
  const roomy = { ...rules, cap: 8 };
  const oneFile: Footprint = { cpu: 0.4, memory: 0.1 * GiB, disk: 1 };
  const one = [{ ...running(5 * 60_000), e2e: true }];
  const w: Waiter = { pid: 21, arrived: 21, e2e: true, e2eRuns: 2 };
  const me = { pid: 30, arrived: 30, e2e: false };
  // One full run in progress, so the limit of two lets the waiter go; the CPU holds it.
  assert.equal(judge({ ...idle, cpu: 7 }, one, suite, roomy, NOW, 0, true).cpuHolds, true, 'the full run waits on the CPU: 7 + 6 passes 12.8');
  assert.deepEqual(queue(me, [w], one), { ahead: 1, passing: 0 });
  const v = judge({ ...idle, cpu: 7 }, one, oneFile, roomy, NOW, 1, false, 0);
  assert.equal(v.ok, false, 'the unit run would take CPU the full run waits for, though 7 + 0.4 fits');
  assert.equal(waitingLine(v, 10_000), 'waiting for the machine: CPU 7.0 of 16 cores busy, 1 run in progress, 1 earlier run waiting first; next check in 10 s');
  // The same goes for disk, memory, or pressure: none of them is the end-to-end limit.
  assert.deepEqual(queue(me, [w], []), { ahead: 1, passing: 0 }, 'nor onto an empty machine');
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
  writeFileSync(join(dir, 'callboard-test-wait-13.ticket'), JSON.stringify({ pid: 13, arrived: 1 })); // its waiter died
  assert.deepEqual(waiters(dir, true).sort((a, b) => a.pid - b.pid), [{ pid: 11, arrived: 5 }, { pid: 14, arrived: 6, e2e: true, e2eRuns: 2 }]);
  assert.ok(!existsSync(join(dir, 'callboard-test-wait-13.ticket')), 'the dead waiter\'s ticket was swept');
  assert.ok(existsSync(join(dir, 'callboard-test-wait-12.ticket')), 'a locked ticket is never swept');
});
