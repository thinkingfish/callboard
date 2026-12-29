// test/run.ts ends a process that outlives its test file and still holds the
// file's output (test/left-output.ts), which keeps node:test, the run, and
// its queue place waiting; it says what it ended, and touches no other.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { alive, atEnd, machine, quick, summary, testDir } from './runner-helpers.ts';
import { noSockets } from './sockets.ts';

const probeOf = (dir: string) => join(dir, readdirSync(dir).find((n) => n.startsWith('probe-'))!);

/** The pid the fixture left. */
const leftPid = (dir: string) => Number(readFileSync(join(probeOf(dir), 'left-pids'), 'utf8'));

/** The runner looks ten times in a budget, and at least every 5 s: with this one, every 2 s. */
const LOOKS = { CALLBOARD_TEST_FILE_BUDGET_MS: '20000' };
/** A budget no fixture outlives: ending a file at its budget would end the run too, but fail it. */
const EVERY = { CALLBOARD_TEST_FILE_BUDGET_MS: '30000' };

/** Runs one fixture beside an end-to-end file. What the fixture left is killed when the test ends, whatever happened. */
async function run(t: TestContext, dir: string, fixture: string, env: NodeJS.ProcessEnv, mode: 'full' | '--quick' = 'full') {
  atEnd(t, () => {
    for (const name of ['left-pids', 'handed-pid']) {
      const file = join(probeOf(dir), name);
      if (existsSync(file) && alive(Number(readFileSync(file, 'utf8')))) process.kill(Number(readFileSync(file, 'utf8')), 'SIGKILL');
    }
  });
  return quick(t, dir, [fixture, 'test/e2e-pass.test.ts'], { ...machine(t, dir).env, ...EVERY, ...env }, mode);
}

for (const how of ['group', 'detached']) {
  test(`a process a passing test file left holding its output (${how}) is ended, and named; the run goes on, passes, and frees its place`, async (t) => {
    if (noSockets(t)) return;
    const dir = testDir(t);
    const r = await run(t, dir, '../runner/left-output.ts', { RUNNER_LEAVES: how });
    const pid = leftPid(dir);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, new RegExp(`^\\.\\./runner/left-output\\.ts has ended, but what it left running still held its output, which keeps the run waiting, so the runner ends it:\\n  ${pid} sleep 300$`, 'm'));
    assert.match(r.out, /\n  end-to-end files, 4 at once: 1, passed in \d+s\n  ended, left holding the output of a file that had ended: \.\.\/runner\/left-output\.ts \(sleep 300\)\n/);
    assert.ok(!alive(pid));
    assert.deepEqual(readdirSync(dir).filter((n) => n.startsWith('cb-run-') || n.endsWith('.lock') && /-run-\d+/.test(n)), [], 'the run directory is gone, and its place is freed');
  });
}

test('a process that hands the output on to another as it ends does not keep the run: the other is ended too, and named', async (t) => {
  const dir = testDir(t);
  const r = await run(t, dir, '../runner/left-output.ts', { RUNNER_LEAVES: 'handoff' });
  const handed = Number(readFileSync(join(probeOf(dir), 'handed-pid'), 'utf8'));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, new RegExp(`^  ${leftPid(dir)} sh -c `, 'm'));
  // Its pid, whatever command it had when the runner first saw it: that may be before it became sleep. What the shell's own
  // loop started in between may be named first.
  const since = r.out.split('../runner/left-output.ts: another process held its output since, so the runner ends it too:\n').slice(1).join('');
  const command = new RegExp(`^  ${handed} (.+)$`, 'm').exec(since)?.[1];
  assert.ok(command, r.out);
  const line = /^  ended, left holding the output of a file that had ended: \.\.\/runner\/left-output\.ts \((.*)\)$/m.exec(r.out)?.[1];
  assert.ok(line?.includes(`; ${command}`), r.out);
  assert.ok(!alive(leftPid(dir)) && !alive(handed));
});

test('a quick check\'s summary names what it ended', async (t) => {
  const dir = testDir(t);
  const r = await run(t, dir, '../runner/left-output.ts', { RUNNER_LEAVES: 'group' }, '--quick');
  assert.equal(r.code, 0, r.out);
  assert.match(summary(r.out), /\n  ended, left holding the output of a file that had ended: \.\.\/runner\/left-output\.ts \(sleep 300\)\n/);
});

test('a process that holds none of a file\'s output, and one no test started, run on', async (t) => {
  const dir = testDir(t);
  const other = spawn('sleep', ['300'], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  atEnd(t, () => other.kill('SIGKILL'));
  const r = await run(t, dir, '../runner/left-output.ts', { RUNNER_LEAVES: 'quiet' });
  const pid = leftPid(dir);
  assert.equal(r.code, 0, r.out);
  assert.ok(alive(pid), 'what holds no output holds no run');
  assert.ok(alive(other.pid!), 'another\'s process is never touched');
  assert.doesNotMatch(r.out, /still held its output|left holding/);
});

test('a process whose parent ended is the test\'s own while its file runs, whatever output it holds', async (t) => {
  const dir = testDir(t);
  const r = await run(t, dir, '../runner/orphan-output.ts', { ...LOOKS, RUNNER_RUNS_MS: '7000' });
  assert.equal(r.code, 0, r.out);
  assert.ok(existsSync(join(probeOf(dir), 'daemon-ran')));
  assert.doesNotMatch(r.out, /still held its output|left holding/);
});
