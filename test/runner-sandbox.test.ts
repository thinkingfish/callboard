// test/run.ts where the test queue's directory cannot be written, as in an
// agent's sandbox: a run takes its turn through the locks other runs left
// there, or says at once why it cannot. test/runner-lanes.test.ts has the
// lanes themselves.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from '../src/spawn.ts';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ends, FULL, quick, said, until, world } from './runner-helpers.ts';
import { noSockets } from './sockets.ts';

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
