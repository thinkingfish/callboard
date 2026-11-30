// The simulator's own failures fail: a worker of npm run sim that exits
// badly or reports no result is a failed seed, never a missing one, and an
// action that throws inside a run fails that run (test/sim/).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { ROOT, tempDir } from './helpers.ts';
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
function explore(env: Record<string, string>): { status: number | null; out: string } {
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'test', 'sim', 'main.ts'), '--seeds', '2', '--jobs', '2', '--no-shrink'],
    { cwd: ROOT, env: { ...process.env, ...env }, encoding: 'utf8' });
  return { status: r.status, out: r.stdout };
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
