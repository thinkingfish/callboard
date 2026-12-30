// test/run.ts's two lanes: quick checks and other runs that cost little wait
// in the fast lane, the rest in the slow one. What each run costs comes from
// records the tests write, and the room from a fake machine, so nothing here
// depends on the machine that runs it. The order itself is in
// test/testlanes.test.ts.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from '../src/spawn.ts';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { alive, logLines, machine, quick, QUICK_PROJECT, recordCosts, startQuick, type Started, testDir, until } from './runner-helpers.ts';
import { noSockets } from './sockets.ts';

const HOLD = { RUNNER_HOLD: '1' };
/**
 * The fixture project's costs in core-minutes: a suite of 40.2, so a line of
 * 32.2 and a bound of 64.3. A quick check costs 25.35 on one core, the full
 * run of the three files below 40.1, and the CLI file alone 0.1. The
 * end-to-end file uses 30 cores, so the full run fits only on a machine with
 * no other run.
 */
const COSTS = {
  'test/unit.test.ts': { cpu: 25, took: 25 }, 'test/cli-pass.test.ts': { cpu: 0.1, took: 0.1 },
  'test/e2e-pass.test.ts': { cpu: 15, took: 0.5 }, 'test/e2e-fail.test.ts': { cpu: 0.1, took: 0.1 },
};
const FULL = ['test/unit.test.ts', 'test/cli-pass.test.ts', 'test/e2e-pass.test.ts'];
const said = (q: Started) => /waiting for the machine/.test(q.out());
const ends = async (q: Started) => {
  q.release();
  assert.equal(await q.exited, 0, q.out());
};
function world(t: TestContext) {
  const dir = testDir(t);
  const m = machine(t, dir);
  const env = { ...m.env, ...HOLD };
  /** Starts a run, the costs recorded anew: a run that passed before it recorded what the fixture's files really cost. */
  const start = (files: string[] = [], mode: '--quick' | 'full' = '--quick', o: { queueDir?: string; wrap?: string[]; env?: NodeJS.ProcessEnv } = {}) => {
    recordCosts(o.queueDir ?? dir, QUICK_PROJECT, COSTS);
    return startQuick(t, dir, files, { ...env, ...o.env }, mode, o);
  };
  return { dir, m, start };
}

test('two quick checks do not run at once, however idle the machine: the second waits, says so at once, and starts when the first ends', async (t) => {
  const { dir, start } = world(t);
  const a = start();
  await until('the first runs its files', a.ran);
  const b = start();
  await until('the second says why it waits, or runs', () => said(b) || b.ran());
  assert.equal(b.ran(), false, 'the second waits');
  assert.match(b.out(), /1 run in progress, a quick run that costs more than 2 core-minutes is in progress, and those go one at a time/);
  assert.ok(existsSync(join(dir, `callboard-test-wait-${b.child.pid}.ticket`)), 'it holds a place in line');
  await ends(a);
  await until('the second runs', b.ran);
  await ends(b);
  const log = logLines(dir).filter((l) => / admitted /.test(l));
  assert.deepEqual(log.map((l) => / lane=(\w+) core-min=([\d.]+) /.exec(l)?.slice(1)), [['fast', '25.35'], ['fast', '25.35']]);
});

test('a quick check waits for room on the CPU, as a full run does', async (t) => {
  const { m, start } = world(t);
  const a = start(['test/cli-pass.test.ts'], 'full');
  await until('a run of one file runs', a.ran);
  m.set({ cpu: 14 });
  const b = start();
  await until('the quick check says why it waits, or runs', () => said(b) || b.ran());
  assert.equal(b.ran(), false);
  assert.match(b.out(), /CPU 1[34]\.\d of 16 cores busy.* \(this run adds about 1, and starts while the total stays within 12\.8\)/);
  m.set({ cpu: 1 });
  await until('it runs once there is room', b.ran);
});

test('a run of one short file starts beside a quick check', async (t) => {
  const { dir, start } = world(t);
  const a = start();
  await until('the quick check runs', a.ran);
  const b = start(['test/cli-pass.test.ts'], 'full');
  await until('the run of one file starts', b.ran);
  assert.match(logLines(dir).at(-1)!, / in-progress=1 .* lane=fast core-min=0\.10 /);
});

test('a run of one short file starts though an earlier quick check waits for the quick place', async (t) => {
  const { start } = world(t);
  const a = start();
  await until('a quick check runs', a.ran);
  const b = start();
  await until('another waits', () => said(b));
  const one = start(['test/cli-pass.test.ts'], 'full');
  await until('the run of one file runs, or says why it waits', () => one.ran() || said(one));
  assert.equal(one.ran(), true, one.out());
  assert.equal(b.ran(), false);
});

test('a quick check goes before a full run that asked first, and once quick checks have passed it by twice the line, the full run goes first', async (t) => {
  if (noSockets(t)) return;
  const { dir, start } = world(t);
  const a = start();
  await until('the first quick check runs', a.ran);
  const full = start(FULL, 'full');
  await until('the full run waits', () => said(full));
  const b = start();
  await until('the second quick check waits, or runs', () => said(b) || b.ran());
  assert.equal(b.ran(), false, 'the second waits for the first');
  await ends(a);
  await until('it goes before the full run', b.ran);
  assert.equal(full.ran(), false);
  const passed = () => (JSON.parse(readFileSync(join(dir, 'callboard-test-lanes.json'), 'utf8')) as { passed: number }).passed;
  assert.equal(passed().toFixed(2), '25.35', 'what the full run was passed by');
  const c = start();
  await until('the third waits', () => said(c));
  await ends(b);
  await until('it goes before the full run too', c.ran);
  assert.equal(passed().toFixed(2), '50.70');
  const d = start();
  await until('the fourth waits', () => said(d));
  await ends(c);
  await until('the full run goes: a third pass would make 76, and twice the line is 64', full.ran);
  assert.equal(d.ran(), false);
  assert.match(d.out(), /a run in the slow lane goes first: runs in the fast lane that cost 50\.7 core-minutes have passed it/);
  assert.equal(passed(), 0, 'the count starts again');
  await ends(full);
  await until('then the fourth', d.ran);
});

test('a quick check killed with kill -9 frees the quick place', async (t) => {
  const { start } = world(t);
  const a = start();
  await until('the first runs its files', a.ran);
  const b = start();
  await until('the second waits, or runs', () => said(b) || b.ran());
  assert.equal(b.ran(), false);
  const pid = Number(readFileSync(join(a.probe, 'ran-unit'), 'utf8'));
  a.child.kill('SIGKILL');
  a.release(); // its files, which outlive it
  await until('the second runs', b.ran);
  await until('the killed run\'s file has ended', () => !alive(pid));
});

/** Whether bwrap can show a command a directory it may not write, as an agent's sandbox does. */
const readOnly = spawnSync('bwrap', ['--dev-bind', '/', '/', '--ro-bind', '/tmp', '/tmp', 'true']).status === 0;
const skip = { skip: !readOnly && 'bwrap cannot make a read-only view here' };

test('what passed a slow run that left the line does not count for the next one', async (t) => {
  if (noSockets(t)) return;
  const { dir, start } = world(t);
  const count = join(dir, 'callboard-test-lanes.json');
  const a = start();
  await until('a quick check runs', a.ran);
  const gone = start(FULL, 'full');
  await until('a full run waits', () => said(gone));
  // As after two quick checks passed it.
  writeFileSync(count, JSON.stringify({ passed: 50.7, charged: null }));
  // Killed, it takes no last look, and with no other run waiting nobody looks at the empty lane.
  gone.child.kill('SIGKILL');
  await gone.exited;
  assert.equal((JSON.parse(readFileSync(count, 'utf8')) as { passed: number }).passed, 50.7);
  const slow = start(FULL, 'full');
  await until('another full run waits', () => said(slow));
  assert.equal((JSON.parse(readFileSync(count, 'utf8')) as { passed: number }).passed, 0, 'nothing has passed it');
  const b = start();
  await until('a second quick check waits', () => said(b));
  assert.doesNotMatch(b.out(), /a run in the slow lane goes first/);
  await ends(a);
  await until('the second quick check goes before it', b.ran);
  assert.equal(slow.ran(), false);
  await ends(b);
  await until('then the full run', slow.ran);
});

/** The world with the queue's directory apart, and what starts a run that sees it read-only. */
function sandbox(t: TestContext) {
  const w = world(t);
  const queueDir = join(w.dir, 'queue');
  mkdirSync(queueDir);
  const wrap = ['bwrap', '--dev-bind', '/', '/', '--ro-bind', queueDir, queueDir, '--die-with-parent'];
  return {
    ...w, queueDir,
    inside: (files: string[] = [], mode: '--quick' | 'full' = '--quick', env = {}) => w.start(files, mode, { queueDir, wrap, env }),
    outside: (files: string[] = [], mode: '--quick' | 'full' = '--quick', env = {}) => w.start(files, mode, { queueDir, env }),
    /** As any run outside a sandbox leaves the directory. */
    ready: () => ['callboard-test-admit.lock', 'callboard-test-quick-place.lock'].forEach((n) => writeFileSync(join(queueDir, n), '')),
  };
}
const unlisted = /cannot write the test queue's directory/;

test('where the queue\'s directory is read-only and holds no lock files yet, a run fails at once and says what to do', skip, async (t) => {
  const w = sandbox(t);
  for (const q of [w.inside(), w.inside(['test/cli-pass.test.ts'], 'full')]) {
    const code = await Promise.race([q.exited, new Promise<'late'>((r) => setTimeout(() => r('late'), 15_000))]);
    assert.equal(code, 1, q.out());
    assert.match(q.out(), unlisted);
    assert.match(q.out(), /callboard-test-admit\.lock and callboard-test-quick-place\.lock are missing\. Any test run outside the sandbox makes them: run one, then this one again/);
    assert.equal(q.ran(), false);
  }
});

test('a slow run in a sandbox fails at once and says to run it outside', skip, async (t) => {
  if (noSockets(t)) return;
  const w = sandbox(t);
  w.ready();
  const q = w.inside(FULL, 'full');
  const code = await Promise.race([q.exited, new Promise<'late'>((r) => setTimeout(() => r('late'), 15_000))]);
  assert.equal(code, 1, q.out());
  assert.match(q.out(), /costs about 40\.1 core-minutes.*Run it outside the sandbox/);
});

test('two quick checks in sandboxes never overlap, nor one in a sandbox and one outside, whichever comes first', skip, async (t) => {
  const w = sandbox(t);
  w.ready();
  const order = [w.inside, w.inside, w.outside, w.inside];
  let last = order[0]!();
  await until('the first runs', last.ran);
  assert.match(last.out(), /later runs may go before it/);
  for (const [i, start] of order.slice(1).entries()) {
    const next = start();
    await until(`run ${i + 2} waits, or runs`, () => said(next) || next.ran());
    assert.equal(next.ran(), false, `run ${i + 2} waits while run ${i + 1} goes\n${next.out()}`);
    assert.match(next.out(), /1 run in progress, a quick run that costs more than 2 core-minutes is in progress/);
    await ends(last);
    await until(`run ${i + 2} runs`, next.ran);
    last = next;
  }
  await ends(last);
});

test('a slow quick check is passed by at most two sandboxed runs: each that holds the quick place is charged once, and the third yields', skip, async (t) => {
  if (noSockets(t)) return;
  const w = sandbox(t);
  w.ready();
  const passed = () => {
    const f = join(w.queueDir, 'callboard-test-lanes.json');
    return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as { passed: number }).passed : 0;
  };
  // A run of one file goes on throughout. The slow quick check, which expects 30 cores for its end-to-end file, fits
  // only once that ends, so which of the waiting runs goes next never depends on whose check comes first.
  const beside = w.outside(['test/cli-pass.test.ts'], 'full');
  await until('the run of one file goes', beside.ran);
  const one = w.inside();
  await until('the first sandboxed check runs', one.ran);
  // 40.35 core-minutes: in the slow lane, and it needs the quick place too.
  const slow = w.outside(['test/e2e-pass.test.ts']);
  await until('the slow quick check waits', () => said(slow));
  await until('the first holder is charged', () => passed() > 0);
  await new Promise((r) => setTimeout(r, 1500)); // many checks, 0.2 s apart
  assert.equal(passed().toFixed(2), '32.16', 'one line, once, however many checks see it');
  const two = w.inside();
  await until('the second sandboxed check waits', () => said(two));
  await ends(one);
  await until('the second goes', two.ran);
  await until('the second holder is charged', () => passed() > 33);
  assert.equal(passed().toFixed(2), '64.32');
  const three = w.inside();
  await until('the third waits', () => said(three));
  await ends(two);
  await until('the third yields', () => /a run in the slow lane goes first/.test(three.out()));
  assert.equal(three.ran(), false);
  await ends(beside);
  await until('the slow quick check goes', slow.ran);
  assert.equal(three.ran(), false);
  await ends(slow);
  await until('then the third', three.ran);
  await ends(three);
});

test("a request to move a task's next run first is for its next listed run: a sandboxed one, which could not spend it, waits its turn", skip, async (t) => {
  const w = sandbox(t);
  w.ready();
  const env = { CALLBOARD_TASK: 'demo.1', CALLBOARD_PARTICIPANT: 'demo.1.author', CALLBOARD_HOME_ID: 'home-1' };
  const request = join(w.queueDir, 'callboard-test-first-task-home-1-demo.1.json');
  const a = w.outside();
  await until('a quick check runs', a.ran);
  const b = w.outside();
  await until('another waits', () => said(b));
  writeFileSync(request, JSON.stringify({ at: Date.now(), by: 'developer', task: 'demo.1', home: 'home-1' }));
  const inside = w.inside([], '--quick', env);
  await until('the sandboxed one waits', () => said(inside));
  assert.match(inside.out(), /1 earlier run waiting first/);
  assert.doesNotMatch(inside.out(), /moved to the head/);
  const listed = w.outside([], '--quick', env);
  await until('the listed one waits', () => said(listed));
  assert.match(listed.out(), /moved to the head of the queue by the developer/);
  assert.doesNotMatch(listed.out(), /earlier run/);
  await ends(a);
  await until('the listed one goes first', listed.ran);
  assert.equal(existsSync(request), false, 'and spends the request');
  assert.equal(inside.ran() || b.ran(), false);
});

test("a part of CI's tests, alone on its machine, waits in no queue: it starts at its first check, with no file on record and the machine busy", async (t) => {
  if (noSockets(t)) return;
  const dir = testDir(t);
  const m = machine(t, dir);
  m.set({ cpu: 15.5, disk: 95, pressure: 60, available: 1 });
  const times = join(dir, 'ci-times.json');
  writeFileSync(times, '{}');
  const q = await quick(t, dir, ['test/e2e-pass.test.ts'], { ...m.env, CI: 'true', CALLBOARD_TEST_TIMES: times }, 'full');
  assert.equal(q.code, 0, q.out);
  assert.doesNotMatch(q.out, /waiting/);
  assert.match(logLines(dir)[0]!, / admitted .* waited=[0-2]s by=alone /);
  assert.match(q.out, /^file time: test\/e2e-pass\.test\.ts \d+ ms$/m);
});
