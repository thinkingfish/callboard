// waitFor, the one wait of the end-to-end tests, and the fake agent's
// progress markers it waits on.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { processesOf } from './processes.ts';
import { agentDid, agentEvents, busyFactor, tempDir, waitFor } from './helpers.ts';

/** The run's root as this file found it: each test puts it back. */
const ROOT = process.env['CALLBOARD_TEST_TMP'];

/** Points busyFactor at a runner's report in a directory of this test's own. */
function busy(t: TestContext, factor: number | null): void {
  if (ROOT === undefined) delete process.env['CALLBOARD_TEST_TMP'];
  else process.env['CALLBOARD_TEST_TMP'] = ROOT;
  const root = tempDir(t);
  if (factor !== null) writeFileSync(join(root, 'busy'), String(factor));
  process.env['CALLBOARD_TEST_TMP'] = root;
  t.after(() => {
    if (ROOT === undefined) delete process.env['CALLBOARD_TEST_TMP'];
    else process.env['CALLBOARD_TEST_TMP'] = ROOT;
  });
}

test('waitFor returns what the predicate found', async (t) => {
  busy(t, 1);
  let n = 0;
  assert.equal(await waitFor('the third look', () => (++n >= 3 ? `look ${n}` : null), { budget: 5000 }), 'look 3');
});

test('a wait that runs out says what it waited for, how long, and how busy the machine was', async (t) => {
  busy(t, 1);
  await assert.rejects(waitFor('the impossible', () => false, { budget: 200 }), /timed out waiting for the impossible: [\d.]+s, budget 0\.2s \(machine busy up to 1\.0× during the wait\)/);
});

test('on a busy machine a second counts for less, so the same budget lasts longer', async (t) => {
  const at = Date.now() + 600;
  busy(t, 4);
  assert.ok(await waitFor('a slow step', () => Date.now() >= at, { budget: 300 }));
  busy(t, 1);
  const at2 = Date.now() + 600;
  await assert.rejects(waitFor('a slow step', () => Date.now() >= at2, { budget: 300 }), /timed out/);
});

test('busyFactor is at least 1, and at most the stretch limit, whatever the runner reports', (t) => {
  busy(t, 0.2);
  assert.equal(busyFactor(), 1);
  busy(t, 50);
  assert.equal(busyFactor(), 6);
  busy(t, 2.5);
  assert.equal(busyFactor(), 2.5);
  busy(t, null);
  assert.ok(busyFactor() >= 1, 'without a report, the load average stands in');
});

test("a fake agent's markers are read per session and role, oldest first, and a line still being written is skipped", (t) => {
  const profile = tempDir(t);
  mkdirSync(join(profile, 'events'));
  writeFileSync(join(profile, 'events', 'author-s1.log'), '100\tstarted\tL1\n300\tprompt\t[callboard handoff H2]\n');
  writeFileSync(join(profile, 'events', 'reviewer-s2.log'), '200\tstarted\tL2\n');
  appendFileSync(join(profile, 'events', 'reviewer-s2.log'), '400\tround\treviewer 1 fin');
  assert.deepEqual(agentEvents(profile).map((x) => `${x.role} ${x.event} ${x.detail}`), ['author started L1', 'reviewer started L2', 'author prompt [callboard handoff H2]']);
  assert.equal(agentDid(profile, 'started'), 2);
  assert.equal(agentDid(profile, 'started', { role: 'reviewer' }), 1);
  assert.equal(agentDid(profile, 'prompt', { detail: /handoff H2/ }), 1);
  assert.equal(agentDid(profile, 'round'), 0);
  assert.deepEqual(agentEvents(join(profile, 'none')), []);
});

test("a home's processes are found by the home in their environment, and only that home", async (t) => {
  const home = join(tempDir(t), 'home');
  // Not sleep: macOS hides the environment of the programs it ships.
  const args = ['-e', 'setTimeout(() => {}, 30000)'];
  const child = spawn(process.execPath, args, { env: { ...process.env, CALLBOARD_HOME: home }, stdio: 'ignore' });
  t.after(() => child.kill('SIGKILL'));
  const found = await waitFor('the child listed', () => processesOf(home).find((p) => p.pid === child.pid));
  assert.equal(found.cmd, [process.execPath, ...args].join(' '));
  assert.deepEqual(processesOf(`${home}x`), []);
  assert.deepEqual(processesOf(home.slice(0, -1)), []);
  child.kill('SIGKILL');
  await waitFor('the child gone', () => processesOf(home).length === 0);
});
