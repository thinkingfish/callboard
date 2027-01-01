// The simulator's own failures fail: a worker of npm run sim that exits
// badly or reports no result is a failed seed, never a missing one, and an
// action that throws inside a run fails that run (test/sim/).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from '../src/spawn.ts';
import { mkdirSync, readdirSync, statfsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { meminfo, ROOT, tempDir } from './helpers.ts';
import { TMPFS_MAGIC } from './place.ts';
import { configFor, runSim, World } from './sim/scheduler.ts';
import { workerResult } from './sim/workers.ts';

const good = (seed: number) => JSON.stringify({ seed, outcome: 'closed', why: '', ms: 1, events: 3, failure: null, kinds: {}, stuck: null });

test('a worker result counts only from a worker that exited 0 and printed one result for its seed', () => {
  assert.equal(workerResult(7, 0, null, `${good(7)}\n`).failure, null);
  const failing = [
    workerResult(7, 1, null, ''),
    workerResult(7, 0, null, ''),
    workerResult(7, null, 'SIGKILL', ''),
    workerResult(7, 1, null, `${good(7)}\n`),
    workerResult(7, 0, null, `${good(7)}\n${good(7)}\n`),
    workerResult(7, 0, null, `${good(8)}\n`),
    workerResult(7, 0, null, 'not json\n'),
  ];
  for (const l of failing) {
    assert.equal(l.seed, 7);
    assert.equal(l.failure?.inv, 'simulator', JSON.stringify(l));
  }
  assert.match(failing[0]!.failure!.message, /exited with status 1 after printing 0 result line/);
  assert.match(failing[2]!.failure!.message, /killed by SIGKILL/);
  assert.match(failing[5]!.failure!.message, /reported seed 8/);
});

/** npm run sim with two seeds on two workers, in an environment of the test's making. */
function explore(env: Record<string, string>): { status: number | null; out: string; err: string } {
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'test', 'sim', 'main.ts'), '--seeds', '2', '--jobs', '2', '--no-shrink'],
    { cwd: ROOT, env: { ...process.env, ...env }, encoding: 'utf8' });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

test('npm run sim fails when its workers exit before reporting a result', () => {
  const r = explore({ CALLBOARD_SIM_WORKER_EXIT: '3' });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /seed 1: FAILED simulator/);
  assert.match(r.out, /seed 2: FAILED simulator/);
  assert.match(r.out, /2 seeds in \d+s: 2 failed/);
  assert.match(r.out, /the worker for seed 1 exited with status 3 after printing 0 result line/);
});

test('npm run sim fails when a seed cannot run at all', (t) => {
  // A temp root that does not exist: no run can make its world.
  const r = explore({ CALLBOARD_TEST_TMP: join(tempDir(t), 'gone') });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /2 seeds in \d+s: 2 failed/);
  assert.match(r.out, /seed 1 could not run: Error: ENOENT/);
});

test('npm run sim and its worker write all they have to say to a pipe whose reader is late, and keep their exit status (I411)', { skip: process.platform !== 'linux' && 'a pipe of 64 KiB' }, (t) => {
  // The pipe is full before the run starts, and read only after it had time to end: what it writes waits in the process.
  const env = { ...process.env, CALLBOARD_TEST_TMP: join(tempDir(t), 'gone') };
  const late = (...args: string[]) => {
    const r = spawnSync('sh', ['-c', '{ head -c 65536 /dev/zero; "$@"; echo "status $?" >&2; } | { sleep 3; tr -d "\\0"; }', 'sh',
      process.execPath, '--disable-warning=ExperimentalWarning', join(ROOT, 'test', 'sim', 'main.ts'), '--seed', '1', '--no-shrink', ...args], { cwd: ROOT, env, encoding: 'utf8' });
    return { out: r.stdout, status: /^status (\d+)$/m.exec(r.stderr)?.[1] };
  };
  const worker = late('--worker');
  assert.match(worker.out, /^\{"seed":1,.*seed 1 could not run.*\}\n$/);
  assert.equal(worker.status, '0');
  const driver = late();
  assert.match(driver.out, /1 seeds in \d+s: 1 failed[^]*seed 1 could not run: Error: ENOENT/);
  assert.equal(driver.status, '1');
});

test('npm run sim puts its seeds\' files in one root, in memory when it can, and removes it', { skip: process.platform !== 'linux' && 'no /dev/shm' }, (t) => {
  const dir = tempDir(t);
  const [shm, disk] = [join(dir, 'shm'), join(dir, 'disk')];
  for (const d of [shm, disk]) mkdirSync(d);
  writeFileSync(join(dir, 'meminfo'), meminfo({ available: 24 }));
  const r = explore({ CALLBOARD_TEST_TMP: '', CALLBOARD_SHM: shm, TMPDIR: disk, CALLBOARD_MEMINFO: join(dir, 'meminfo') });
  assert.equal(r.status, 0, r.out + r.err);
  // On the disk only where this suite's files are: one line, from the driver, not one from each worker.
  const inMemory = statfsSync(dir).type === TMPFS_MAGIC;
  assert.equal((r.err.match(/not in memory/g) ?? []).length, inMemory ? 0 : 1, r.err);
  assert.deepEqual([readdirSync(shm), readdirSync(disk)], [[], []]);
});

test('an action that throws inside a run fails the run, with its seed and event log', (t) => {
  const git = World.prototype.git;
  World.prototype.git = function (cwd: string, args: string[]) {
    if (args[0] === 'commit') throw new Error('injected commit failure');
    return git.call(this, cwd, args);
  };
  t.after(() => (World.prototype.git = git));
  const r = runSim(configFor(30));
  assert.equal(r.failure?.inv, 'simulator');
  assert.match(r.failure!.message, /step commit threw: injected commit failure/);
  assert.match(r.failure!.message, /seed 30; event log/);
});
