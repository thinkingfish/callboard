// test/run.ts, the runner behind npm test: a signal sent to its pid alone
// must stop its test processes before it removes the run's directory and
// releases its machine-wide slot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, tempDir } from './helpers.ts';

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('a runner sent SIGTERM stops its tests, then removes its directory and frees its slot', async (t) => {
  const dir = tempDir(t);
  const probe = join(dir, 'probe');
  mkdirSync(probe);
  // Its own temp root and its own semaphore, apart from the run this test is part of.
  const runner = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'test', 'run.ts'), join(ROOT, 'test', 'fixtures', 'runner', 'still-running.ts')], {
    env: { ...process.env, CALLBOARD_TEST_TMP: dir, XDG_RUNTIME_DIR: dir, RUNNER_PROBE: probe }, stdio: 'ignore',
  });
  const exited = new Promise<number | null>((ok) => runner.on('exit', (code) => ok(code)));
  t.after(() => runner.kill('SIGKILL'));
  const pidFile = join(probe, 'pid');
  const end = Date.now() + 30_000;
  while (!existsSync(pidFile) && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
  const testPid = Number(readFileSync(pidFile, 'utf8'));
  assert.ok(alive(testPid), 'the test is running');
  const root = readdirSync(dir).find((n) => n.startsWith('cb-run-'))!;
  assert.ok(existsSync(join(dir, root, 'cb-test-still-running')));
  assert.equal(spawnSync('flock', ['-n', join(dir, 'callboard-test-slot-1.lock'), 'true']).status, 1, 'the run holds its slot');

  runner.kill('SIGTERM'); // this pid only, not a terminal's process group
  assert.equal(await exited, 130);
  assert.ok(!alive(testPid), 'the test process was stopped');
  await new Promise((r) => setTimeout(r, 500));
  assert.ok(!existsSync(join(dir, root)), 'the run directory is gone and not recreated');
  assert.equal(spawnSync('flock', ['-n', join(dir, 'callboard-test-slot-1.lock'), 'true']).status, 0, 'the slot is free');
});
