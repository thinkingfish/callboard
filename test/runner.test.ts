// test/run.ts, the runner behind npm test: a signal sent to its pid alone
// must stop its test processes before it removes the run's directory and
// releases its place; and a quick check runs what it names, says how each
// tier ended. When runs start is in
// test/runner-admission.test.ts, test/runner-queue.test.ts, and
// test/runner-lanes.test.ts.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { spawnSync } from '../src/spawn.ts';
import { withStdio } from '../src/stdio.ts';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gateListening } from './cpugate.ts';
import { CPU_FILE, TIMES_FILE } from './file-times.ts';
import { ROOT } from './base.ts';
import { fileTimesIn } from './parts.ts';
import { alive, inherited, logLines, machine, quick, runner, summary, testDir, until } from './runner-helpers.ts';
import { noSockets } from './sockets.ts';

test('a runner sent SIGTERM stops its tests, then removes its directory and frees its place', async (t) => {
  const dir = testDir(t);
  const r = runner(t, dir, 'a', machine(t, dir).env);
  await until('the test runs', () => r.testPid() !== null);
  const testPid = r.testPid()!;
  assert.ok(alive(testPid), 'the test is running');
  const root = readdirSync(dir).find((n) => n.startsWith('cb-run-'))!;
  assert.ok(existsSync(join(dir, root, 'still-running.stamp')));
  const lock = join(dir, `callboard-test-run-${r.child.pid}.lock`);
  assert.equal(spawnSync('flock', ['-n', lock, 'true']).status, 1, 'the run holds its place');

  r.child.kill('SIGTERM'); // this pid only, not a terminal's process group
  assert.equal(await r.exited, 130);
  assert.ok(!alive(testPid), 'the test process was stopped');
  await new Promise((res) => setTimeout(res, 500));
  assert.ok(!existsSync(join(dir, root)), 'the run directory is gone and not recreated');
  assert.ok(!existsSync(lock), 'its place is freed');
  assert.doesNotMatch(logLines(dir).join('\n'), / finished /, 'a run that was stopped teaches nothing');
});

test('a stopped runner waits for a test process that outlives node --test\'s, and only then removes its directory and frees its place', async (t) => {
  const dir = testDir(t);
  const r = runner(t, dir, 'a', machine(t, dir).env, 'slow-stop.ts');
  await until('the test runs', () => r.testPid() !== null);
  const root = readdirSync(dir).find((n) => n.startsWith('cb-run-'))!;

  r.child.kill('SIGTERM');
  assert.equal(await r.exited, 130);
  assert.ok(existsSync(join(dir, 'probe-a', 'cleaned')), 'the test process ended its cleanup, in the run\'s directory, before the runner exited');
  assert.ok(!alive(r.testPid()!), 'the test process has ended');
  assert.ok(!existsSync(join(dir, root)), 'the run directory is gone');
  assert.ok(!existsSync(join(dir, `callboard-test-run-${r.child.pid}.lock`)), 'its place is freed');
});

for (const again of ['SIGINT', 'SIGTERM'] as const) {
  test(`a runner sent ${again} while it stops still waits for its test processes, then removes its directory`, async (t) => {
    const dir = testDir(t);
    const r = runner(t, dir, 'a', machine(t, dir).env, 'slow-stop.ts');
    await until('the test runs', () => r.testPid() !== null);
    r.child.kill('SIGTERM');
    await until('the test process cleans up', () => existsSync(join(dir, 'probe-a', 'cleaning')));
    r.child.kill(again);
    assert.equal(await r.exited, 130);
    assert.ok(existsSync(join(dir, 'probe-a', 'cleaned')), 'the test process ended its cleanup before the runner exited');
    assert.deepEqual(readdirSync(dir).filter((n) => n.startsWith('cb-run-')), [], 'the run directory is gone');
  });
}

// The runner's tests run under test/ordered.ts, or, with an option of node --test's own, as end-to-end files do, under node --test.
for (const [reader, when, fixture, options] of [
  ['test/ordered.ts', 'still starting', 'stopped-starting.ts', []],
  ['node --test', 'still starting', 'stopped-starting.ts', ['--test-timeout=600000']],
  ['node --test', 'cleaning up', 'slow-stop.ts', ['--test-timeout=600000']],
] as const) {
  test(`a stopped runner keeps ${reader}, which reads the test files' reports, until they have ended: a file ${when} ends its cleanup`, async (t) => {
    const dir = testDir(t);
    const r = runner(t, dir, 'a', machine(t, dir).env, fixture, [...options]);
    await until('the test runs', () => r.testPid() !== null);
    r.child.kill('SIGTERM');
    assert.equal(await r.exited, 130);
    assert.ok(existsSync(join(dir, 'probe-a', 'cleaned')), 'the test process ended its cleanup');
    assert.deepEqual(readdirSync(dir).filter((n) => n.startsWith('cb-run-')), [], 'the run directory is gone');
  });
}

test('a quick check with no files named runs the typecheck and every unit and CLI file, and no end-to-end file', async (t) => {
  const dir = testDir(t);
  const q = await quick(t, dir, []);
  assert.equal(q.code, 0, q.out);
  assert.deepEqual(q.ran, ['cli', 'unit']);
  assert.match(summary(q.out), /^Quick check passed \(npm run check:quick, \d+s\):\n  typecheck \(tsc --noEmit\): passed in \d+s\n  unit files: passed in \d+s, every one in test\/ \(1\)\n  CLI files: passed in \d+s, every one in test\/ \(1\)\n  end-to-end files: none named\n  left behind: nothing$/);
});

test('a quick check runs the end-to-end files named, two at once, and says which', async (t) => {
  if (noSockets(t)) return;
  const dir = testDir(t);
  const q = await quick(t, dir, ['./test/e2e-pass.test.ts']);
  assert.equal(q.code, 0, q.out);
  assert.deepEqual(q.ran, ['cli', 'e2e-pass', 'unit']);
  assert.match(summary(q.out), /\n  end-to-end files: passed in \d+s, 1 \(2 at once\):\n    test\/e2e-pass\.test\.ts\n  left behind: nothing$/);
});

test('a quick check fails when a file it names fails, and still runs the rest', async (t) => {
  if (noSockets(t)) return;
  const dir = testDir(t);
  const q = await quick(t, dir, ['test/e2e-fail.test.ts', 'test/e2e-pass.test.ts']);
  assert.equal(q.code, 1, q.out);
  assert.deepEqual(q.ran, ['cli', 'e2e-fail', 'e2e-pass', 'unit']);
  assert.match(summary(q.out), /^Quick check failed .*\n  typecheck \(tsc --noEmit\): passed in \d+s\n  unit files: passed in \d+s, every one in test\/ \(1\)\n  CLI files: passed in \d+s, every one in test\/ \(1\)\n  end-to-end files: failed in \d+s, 2 \(2 at once\):\n    test\/e2e-fail\.test\.ts\n    test\/e2e-pass\.test\.ts\n/);
});

test('a failing CLI file fails the CLI tier and the check, and the unit tier still passes', async (t) => {
  const dir = testDir(t);
  const q = await quick(t, dir, [], { RUNNER_FAIL_CLI: '1' });
  assert.equal(q.code, 1, q.out);
  assert.deepEqual(q.ran, ['cli', 'unit']);
  assert.match(summary(q.out), /^Quick check failed .*\n  typecheck \(tsc --noEmit\): passed in \d+s\n  unit files: passed in \d+s, every one in test\/ \(1\)\n  CLI files: failed in \d+s, every one in test\/ \(1\)\n  end-to-end files: none named\n/);
});

test('a full run says how each tier ended and how long it took', async (t) => {
  if (noSockets(t)) return;
  const dir = testDir(t);
  const env = machine(t, dir).env;
  const run = await quick(t, dir, ['test/unit.test.ts', 'test/cli-pass.test.ts', 'test/e2e-pass.test.ts'], env, 'full');
  assert.equal(run.code, 0, run.out);
  assert.deepEqual(run.ran, ['cli', 'e2e-pass', 'unit']);
  assert.match(run.out, /\nSuite took \d+s:\n  unit and CLI files, 8 at once:\n    unit files: 1, passed in \d+s\n    CLI files: 1, passed in \d+s\n  end-to-end files, 4 at once: 1, passed in \d+s\nChecking that the run left nothing behind:\n/);
});

/** The times the runner recorded for the fixture project, the only project in the test's directory (test/file-times.ts). */
function recorded(dir: string): Record<string, number> {
  return Object.values(JSON.parse(readFileSync(join(dir, TIMES_FILE), 'utf8')) as Record<string, Record<string, number>>)[0]!;
}

/** Sets the fixture project's recorded times. */
function record(dir: string, times: Record<string, number>): void {
  const store = JSON.parse(readFileSync(join(dir, TIMES_FILE), 'utf8')) as Record<string, Record<string, number>>;
  store[Object.keys(store)[0]!] = times;
  writeFileSync(join(dir, TIMES_FILE), JSON.stringify(store));
}

test('the unit and CLI files start longest first, by the times they took when they last passed, and a file with no time first; a run with node --test options of its own keeps path order and records nothing', async (t) => {
  const dir = testDir(t);
  const env = { ...machine(t, dir).env, CALLBOARD_TEST_UNIT_CONCURRENCY: '1' };
  const files = ['test/unit.test.ts', 'test/cli-pass.test.ts'];
  // Nothing recorded: the unit file, then the CLI file. The run records both.
  const fresh = await quick(t, dir, files, env, 'full');
  assert.equal(fresh.code, 0, fresh.out);
  assert.deepEqual(fresh.order, ['unit', 'cli']);
  assert.deepEqual(Object.keys(recorded(dir)).sort(), ['test/cli-pass.test.ts', 'test/unit.test.ts']);
  assert.ok(Object.values(recorded(dir)).every((ms) => Number.isInteger(ms) && ms > 0), JSON.stringify(recorded(dir)));

  // The CLI file took longer last time: it starts first, in a quick check too.
  record(dir, { 'test/unit.test.ts': 1, 'test/cli-pass.test.ts': 5000 });
  assert.deepEqual((await quick(t, dir, files, env, 'full')).order, ['cli', 'unit']);
  record(dir, { 'test/unit.test.ts': 1, 'test/cli-pass.test.ts': 5000 });
  assert.deepEqual((await quick(t, dir, [], env)).order, ['cli', 'unit']);
  // In an agent's sandbox, every Node process of a run carries src/stdio.ts's preload in NODE_OPTIONS, quoted, from
  // whichever checkout started the run (an installed callboard's, say), here a copy at a path with a space: still ordered.
  const other = join(dir, 'another checkout', 'src');
  mkdirSync(other, { recursive: true });
  copyFileSync(join(ROOT, 'src', 'stdio.cjs'), join(other, 'stdio.cjs'));
  for (const preload of [withStdio({}, true)['NODE_OPTIONS']!, `--require=${JSON.stringify(join(other, 'stdio.cjs'))}`]) {
    // Longest first starts the unit file first; path order, the CLI file.
    record(dir, { 'test/unit.test.ts': 5000, 'test/cli-pass.test.ts': 1 });
    const sandboxed = await quick(t, dir, files, { ...env, NODE_OPTIONS: preload }, 'full');
    assert.equal(sandboxed.code, 0, sandboxed.out);
    assert.deepEqual(sandboxed.order, ['unit', 'cli'], preload);
    assert.ok(recorded(dir)['test/cli-pass.test.ts']! > 1, `${preload}: the run recorded its times`);
  }
  // A file with no time recorded starts before the longest.
  record(dir, { 'test/cli-pass.test.ts': 5000 });
  assert.deepEqual((await quick(t, dir, files, env, 'full')).order, ['unit', 'cli']);

  // A file that failed keeps the time it had; one that passed takes its new time.
  record(dir, { 'test/unit.test.ts': 1, 'test/cli-pass.test.ts': 5000 });
  const failing = await quick(t, dir, files, { ...env, RUNNER_FAIL_CLI: '1' }, 'full');
  assert.equal(failing.code, 1, failing.out);
  assert.equal(recorded(dir)['test/cli-pass.test.ts'], 5000);
  assert.ok(recorded(dir)['test/unit.test.ts']! > 1, JSON.stringify(recorded(dir)));

  // Options of its own go to node --test, which starts files in the order of their paths; the run records nothing.
  record(dir, { 'test/unit.test.ts': 5000, 'test/cli-pass.test.ts': 1 });
  const optioned = await quick(t, dir, ['--test-name-pattern=a ', ...files], env, 'full');
  assert.equal(optioned.code, 0, optioned.out);
  assert.deepEqual(optioned.order, ['cli', 'unit']);
  assert.deepEqual(recorded(dir), { 'test/unit.test.ts': 5000, 'test/cli-pass.test.ts': 1 });
});

test('with CALLBOARD_TEST_TIMES, every tier starts its files longest first by that file, and the run prints the time each took', async (t) => {
  if (noSockets(t)) return;
  const dir = testDir(t);
  const times = join(dir, 'times.json');
  const env = { ...machine(t, dir).env, CALLBOARD_TEST_UNIT_CONCURRENCY: '1', CALLBOARD_TEST_CONCURRENCY: '1', CALLBOARD_TEST_TIMES: times };
  const files = ['test/unit.test.ts', 'test/cli-pass.test.ts', 'test/e2e-fail.test.ts', 'test/e2e-pass.test.ts'];
  // Path order starts cli-pass and e2e-fail first.
  writeFileSync(times, JSON.stringify({ 'test/unit.test.ts': 9000, 'test/cli-pass.test.ts': 1, 'test/e2e-pass.test.ts': 9000, 'test/e2e-fail.test.ts': 1 }));
  const run = await quick(t, dir, files, env, 'full');
  assert.deepEqual(run.order, ['unit', 'cli', 'e2e-pass', 'e2e-fail'], run.out);
  const printed = fileTimesIn(run.out);
  assert.deepEqual([...printed.keys()].sort(), ['test/cli-pass.test.ts', 'test/e2e-pass.test.ts', 'test/unit.test.ts'], 'a file that failed teaches nothing');
  assert.ok([...printed.values()].every((ms) => ms > 0));

  const without = await quick(t, dir, files, { ...env, CALLBOARD_TEST_TIMES: '' }, 'full');
  assert.deepEqual(without.order.slice(2), ['e2e-fail', 'e2e-pass'], 'end-to-end files keep path order');
  assert.equal(fileTimesIn(without.out).size, 0);

  writeFileSync(times, 'not times');
  const bad = await quick(t, dir, files, env, 'full');
  assert.equal(bad.code, 2);
  assert.match(bad.out, /CALLBOARD_TEST_TIMES/);
  assert.deepEqual(bad.ran, []);
});

test('a file named twice, however spelled, runs once, and an absolute path finds the time recorded for it', async (t) => {
  const dir = testDir(t);
  const env = { ...machine(t, dir).env, CALLBOARD_TEST_UNIT_CONCURRENCY: '1' };
  const abs = (f: string) => join(ROOT, 'test', 'fixtures', 'quick', f);
  const twice = await quick(t, dir, ['test/unit.test.ts', './test/unit.test.ts', abs('test/unit.test.ts')], env, 'full');
  assert.equal(twice.code, 0, twice.out);
  assert.deepEqual(twice.order, ['unit']);
  assert.match(twice.out, /\n    unit files: 1, passed in \d+s\n/);
  assert.deepEqual(Object.keys(recorded(dir)), ['test/unit.test.ts']);
  record(dir, { 'test/unit.test.ts': 1, 'test/cli-pass.test.ts': 5000 });
  assert.deepEqual((await quick(t, dir, [abs('test/unit.test.ts'), abs('test/cli-pass.test.ts')], env, 'full')).order, ['cli', 'unit']);
});

test('a test filter in NODE_OPTIONS, however spelled, keeps node --test, which applies it to tests, not files: a failing test it matches still fails the run', async (t) => {
  const dir = testDir(t);
  const env = machine(t, dir).env;
  for (const filter of ['--test-name-pattern=a.CLI.file', '"--test-name-pattern=a CLI file"', '--test_name_pattern=a.CLI.file', '--"test-name-pattern=a CLI file"']) {
    const run = await quick(t, dir, ['test/cli-pass.test.ts'], { ...env, NODE_OPTIONS: filter, RUNNER_FAIL_CLI: '1' }, 'full');
    assert.equal(run.code, 1, `${filter}\n${run.out}`);
    assert.deepEqual(run.ran, ['cli'], filter);
    assert.match(run.out, /\n    CLI files: 1, failed in \d+s\n/, filter);
  }
});

test('a quick check that names a file that does not exist fails at once, naming it, and runs nothing', async (t) => {
  const dir = testDir(t);
  const q = await quick(t, dir, ['test/e2e-pass.test.ts', 'test/e2e-missing.test.ts']);
  assert.equal(q.code, 2, q.out);
  assert.match(q.out, /^no such test file: test\/e2e-missing\.test\.ts \(npm run check:quick takes the paths of test files\)$/m);
  assert.deepEqual(q.ran, []);
  assert.doesNotMatch(q.out, /Quick check passed/);
});

test('npm test passes its arguments on to node --test in their order: a glob, each file it takes in run in its own tier, a test name filter, an option and its value, and a reporter', async (t) => {
  if (noSockets(t)) return;
  const dir = testDir(t);
  const env = machine(t, dir).env;
  const glob = await quick(t, dir, ['test/e2e-pas*.test.ts'], env, 'full');
  assert.equal(glob.code, 0, glob.out);
  assert.deepEqual(glob.ran, ['e2e-pass']);
  const filter = await quick(t, dir, ['--test-name-pattern=a unit file', 'test/unit.test.ts'], env, 'full');
  assert.equal(filter.code, 0, filter.out);
  assert.deepEqual(filter.ran, ['unit']);
  // Options alone run the whole suite under them; a path or glob that names no file runs nothing, not the suite in its place.
  const optionsOnly = await quick(t, dir, ['--test-name-pattern=a unit file'], env, 'full');
  assert.equal(optionsOnly.code, 0, optionsOnly.out);
  assert.deepEqual(optionsOnly.ran, ['unit']);
  const typo = await quick(t, dir, ['test/e2e-typo.test.ts'], env, 'full');
  assert.equal(typo.code, 2, typo.out);
  assert.match(typo.out, /^no test file matches: test\/e2e-typo\.test\.ts \(npm test takes paths and globs of test files/m);
  assert.deepEqual(typo.ran, []);
  const nothing = await quick(t, dir, ['--test-name-pattern=a unit', 'test/unit.test.ts', 'test/e2e-typo*.test.ts'], env, 'full');
  assert.equal(nothing.code, 2, nothing.out);
  assert.match(nothing.out, /^no test file matches: test\/e2e-typo\*\.test\.ts /m);
  assert.deepEqual(nothing.ran, []);
  // A glob that takes in a failing file fails the run, and the files it took in are counted by their own names.
  const failing = await quick(t, dir, ['test/e2e-*.test.ts'], env, 'full');
  assert.equal(failing.code, 1, failing.out);
  assert.deepEqual(failing.ran, ['e2e-fail', 'e2e-pass']);
  assert.match(failing.out, /\n  end-to-end files, 4 at once: 2, failed in \d+s\n/);
  // A glob over every tier runs each file it takes in with its own tier: here the end-to-end files after the rest.
  const mixed = await quick(t, dir, ['test/*.test.ts'], env, 'full');
  assert.equal(mixed.code, 1, mixed.out);
  assert.deepEqual(mixed.ran, ['cli', 'e2e-fail', 'e2e-pass', 'unit']);
  assert.match(mixed.out, /\n    unit files: 1, passed in \d+s\n    CLI files: 1, passed in \d+s\n  end-to-end files, 4 at once: 2, failed in \d+s\n/);
  // A reporter the run names is node's only one; the runner adds its own beside it only when none is named.
  const reporter = await quick(t, dir, ['--test-reporter=spec', 'test/unit.test.ts'], env, 'full');
  assert.equal(reporter.code, 0, reporter.out);
  assert.deepEqual(reporter.ran, ['unit']);
  assert.match(reporter.out, /\n    unit files: 1, passed in \d+s\n/);
  // An option that reads its value from the next argument keeps it, ahead of the options after it.
  const valued = await quick(t, dir, ['--require', 'node:assert', '--test-name-pattern', 'a unit', 'test/unit.test.ts'], env, 'full');
  assert.equal(valued.code, 0, valued.out);
  assert.deepEqual(valued.ran, ['unit']);
  // So does any option that node --help shows with a value, such as a coverage threshold.
  const threshold = await quick(t, dir, ['--experimental-test-coverage', '--test-coverage-lines', '0', '--test-coverage-functions', '0', 'test/unit.test.ts'], env, 'full');
  assert.equal(threshold.code, 0, threshold.out);
  assert.deepEqual(threshold.ran, ['unit']);
  // A report file holds the whole run when one node --test process writes it, and a run that would need two is refused before either starts.
  const one = join(dir, 'one.tap');
  const written = await quick(t, dir, ['--test-reporter=tap', `--test-reporter-destination=${one}`, 'test/cli-pass.test.ts', 'test/unit.test.ts'], { ...env, RUNNER_FAIL_CLI: '1' }, 'full');
  assert.equal(written.code, 1, written.out);
  assert.match(readFileSync(one, 'utf8'), /^# pass 1\n# fail 1$/m);
  const two = join(dir, 'two.tap');
  const refused = await quick(t, dir, ['--test-reporter=tap', '--test-reporter-destination', two, 'test/cli-pass.test.ts', 'test/e2e-pass.test.ts'], env, 'full');
  assert.equal(refused.code, 2, refused.out);
  assert.match(refused.out, /^--test-reporter-destination=\S+two\.tap with end-to-end files and others: they run in two node --test processes, and the second would write over the first's report\. Run the end-to-end files apart from the rest, or report to stdout\.$/m);
  assert.deepEqual(refused.ran, []);
  assert.ok(!existsSync(two), 'no report file was written');
});

test('a quick check goes through the queue as a full run does: it is admitted and logged, records what its files cost, and leaves no file of its own', async (t) => {
  if (noSockets(t)) return;
  const dir = testDir(t);
  const q = await quick(t, dir, ['test/e2e-pass.test.ts'], machine(t, dir).env);
  assert.equal(q.code, 0, q.out);
  assert.deepEqual(q.ran, ['cli', 'e2e-pass', 'unit']);
  assert.doesNotMatch(q.out, /waiting|admitted/, 'with no other run it starts at once');
  assert.deepEqual(logLines(dir).map((l) => l.split(' ')[1]), ['admitted', 'finished']);
  assert.deepEqual(readdirSync(dir).filter((n) => n.includes(String(q.pid))), [], 'no ticket or lock of its own');
  // Nothing was on record: three files at one core-minute each, and the typecheck. The next run has all three, end-to-end files too.
  assert.match(logLines(dir)[0]!, / core-min=3\.25 /);
  for (const f of [TIMES_FILE, CPU_FILE]) {
    const store = Object.values(JSON.parse(readFileSync(join(dir, f), 'utf8')) as Record<string, Record<string, number>>)[0]!;
    assert.deepEqual(Object.keys(store).sort(), ['test/cli-pass.test.ts', 'test/e2e-pass.test.ts', 'test/unit.test.ts'], f);
    assert.ok(Object.values(store).every((ms) => ms > 0 && ms < 60_000), JSON.stringify(store));
  }
});

// The CPU gate (test/cpugate.ts), on a fake machine of 16 cores: the quick fixture's unit and CLI files run in one
// node --test process, two at once allowed, and each waits a while for the other to run beside it.
const busy = (t: TestContext, dir: string, cpu: number) => {
  const m = machine(t, dir);
  m.set({ cpu });
  return { ...m.env, CALLBOARD_TEST_CPU_GATE: 'on', RUNNER_OVERLAP_MS: '3000' };
};

test('on a busy CPU a quick check runs its files one at a time, finishes, says it held one back, and leaves no file of its own', async (t) => {
  if (noSockets(t)) return;
  const dir = testDir(t);
  const q = await quick(t, dir, [], { ...busy(t, dir, 15), RUNNER_OVERLAP_MS: '1500' });
  assert.equal(q.code, 0, q.out);
  assert.deepEqual(q.ran, ['cli', 'unit']);
  assert.deepEqual(q.overlap, [], 'neither file ran beside the other');
  assert.match(summary(q.out), /\n  end-to-end files: none named\n  CPU gate: held back 1 file for CPU, \d+ s in all; ran 1 file at once at the busiest\n  left behind: nothing$/);
  assert.deepEqual(readdirSync(dir).filter((n) => n.includes(String(q.pid))), [], 'no ticket, lock, or note of its own left');
});

test('on an idle CPU a quick check runs its files at once, and its summary says nothing of the gate', async (t) => {
  const dir = testDir(t);
  const q = await quick(t, dir, [], busy(t, dir, 0.5));
  assert.equal(q.code, 0, q.out);
  assert.deepEqual(q.overlap, ['cli', 'unit'], 'each file saw the other running');
  assert.doesNotMatch(q.out, /CPU gate/);
});

test('CALLBOARD_TEST_CPU_GATE=off runs a quick check\'s files at once on a busy CPU, as before the gate', async (t) => {
  const dir = testDir(t);
  const q = await quick(t, dir, [], { ...busy(t, dir, 15), CALLBOARD_TEST_CPU_GATE: 'off' });
  assert.equal(q.code, 0, q.out);
  assert.deepEqual(q.overlap, ['cli', 'unit']);
  assert.doesNotMatch(q.out, /CPU gate/);
});

test('a full run on a busy CPU holds its files back too, and says so with its tiers', async (t) => {
  if (noSockets(t)) return;
  const dir = testDir(t);
  const run = await quick(t, dir, ['test/unit.test.ts', 'test/cli-pass.test.ts'], { ...busy(t, dir, 15), RUNNER_OVERLAP_MS: '1500' }, 'full');
  assert.equal(run.code, 0, run.out);
  assert.deepEqual(run.overlap, []);
  assert.match(run.out, /\n  end-to-end files, 4 at once: none\n  CPU gate: held back 1 file for CPU, \d+ s in all; ran 1 file at once at the busiest\nChecking that the run left nothing behind:\n/);
  // The file held back waited at least the 1.5 s the other ran: the time recorded for it leaves the wait out.
  const t1 = recorded(dir);
  const [unit, cli] = [t1['test/unit.test.ts']!, t1['test/cli-pass.test.ts']!];
  assert.ok(unit > 1500 && cli > 1500 && Math.abs(unit - cli) < 1500, `recorded ${unit} ms and ${cli} ms`);
});

test('where the run\'s root is too long a path for a socket, the gate listens in the abstract namespace, and its files still reach it', async (t) => {
  if (noSockets(t)) return;
  const dir = testDir(t);
  const long = join(dir, 'a-temp-directory-whose-path-is-too-long-for-a-unix-socket-'.padEnd(90, 'x'));
  mkdirSync(long);
  const q = await quick(t, dir, [], { ...busy(t, dir, 15), RUNNER_OVERLAP_MS: '1500', CALLBOARD_TEST_TMP: long });
  assert.equal(q.code, 0, q.out);
  assert.deepEqual(q.overlap, [], 'the gate held one file while the other ran');
  assert.match(summary(q.out), /\n  CPU gate: held back 1 file for CPU, /);
});

test('a quick check sent SIGTERM while its gate measures its first window removes its directory and its lock', async (t) => {
  if (noSockets(t)) return;
  const dir = testDir(t);
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'test', 'run.ts'), '--quick'], {
    env: { ...inherited(), ...busy(t, dir, 0.5), CALLBOARD_TEST_GATE_FIRST_MS: '60000', CALLBOARD_TEST_TMP: dir, XDG_RUNTIME_DIR: dir, CALLBOARD_HOME: join(dir, 'home'), CALLBOARD_TEST_PROJECT: join(ROOT, 'test', 'fixtures', 'quick') },
    stdio: 'ignore',
  });
  const exited = new Promise<number | null>((ok) => child.on('exit', (code) => ok(code)));
  t.after(() => {
    child.kill('SIGKILL');
    return exited;
  });
  const roots = () => readdirSync(dir).filter((n) => n.startsWith('cb-run-'));
  // Its socket is a file in its root, or, where that path is too long (a long CALLBOARD_TEST_TMP), an abstract name.
  await until('the gate listens', () => gateListening(`@callboard-test-gate-${child.pid}`) || roots().some((r) => gateListening(join(dir, r, 'gate.sock'))));
  assert.ok(existsSync(join(dir, `callboard-test-run-${child.pid}.lock`)), 'callboard tests lists it');
  child.kill('SIGTERM');
  assert.equal(await exited, 130);
  assert.deepEqual(roots(), [], 'its directory is gone');
  assert.deepEqual(readdirSync(dir).filter((n) => n.includes(String(child.pid))), [], 'its lock is gone');
});

test('CALLBOARD_TEST_CPU_GATE takes on or off, and stops the run at once otherwise', async (t) => {
  const dir = testDir(t);
  const q = await quick(t, dir, [], { CALLBOARD_TEST_CPU_GATE: 'maybe' });
  assert.equal(q.code, 2);
  assert.match(q.out, /CALLBOARD_TEST_CPU_GATE is on or off, not "maybe"/);
  assert.deepEqual(q.ran, []);
});
