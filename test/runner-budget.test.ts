// test/run.ts ends a test file that outlives its budget (test/file-budget.ts),
// in both of its phases, fails the run, and names the file and what it still
// ran. The budget's own rules are in test/file-budget.test.ts.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../src/db.ts';
import { testQueueView } from '../src/testqueue.ts';
import { TIMES_FILE } from './file-times.ts';
import { alive, atEnd, machine, quick, runner, summary, testDir, until } from './runner-helpers.ts';
import { noSockets } from './sockets.ts';

/** The pids the held-open fixture recorded: its own, and its child's. */
function heldPids(dir: string): number[] {
  const probe = readdirSync(dir).find((n) => n.startsWith('probe-'))!;
  return readFileSync(join(dir, probe, 'held-pids'), 'utf8').split(' ').map(Number);
}

/** Room for the fixture to start and its test to pass on a busy machine: the budget runs out after. */
const BUDGET = { CALLBOARD_TEST_FILE_BUDGET_MS: '10000' };

function leftNothing(t: TestContext, dir: string): void {
  assert.deepEqual(heldPids(dir).filter(alive), [], 'neither the file nor its child still runs');
  assert.deepEqual(readdirSync(dir).filter((n) => n.startsWith('cb-run-') || n.endsWith('.lock') && /-run-\d+/.test(n)), [], 'the run directory is gone, and its place is freed');
}

test('a unit file whose tests passed but which a child keeps running is ended once past its budget, with a child that ignores SIGTERM; the run fails, names both, and goes on', async (t) => {
  if (noSockets(t)) return;
  const dir = testDir(t);
  const run = await quick(t, dir, ['../runner/held-open.ts', 'test/e2e-pass.test.ts'], { ...machine(t, dir).env, ...BUDGET, RUNNER_STUBBORN: '1' }, 'full');
  assert.equal(run.code, 1, run.out);
  const [, child] = heldPids(dir);
  assert.match(run.out, new RegExp(`^\\.\\./runner/held-open\\.ts ran past its budget of 10s, so the runner ends it\\. It still ran:\\n  ${child} \\S*node\\S* -e .* stray-child$`, 'm'));
  assert.match(run.out, /\n    unit files: 1, failed in \d+s\n    CLI files: none\n  end-to-end files, 4 at once: 1, passed in \d+s\n  ended past its budget: \.\.\/runner\/held-open\.ts\n/);
  leftNothing(t, dir);
  const times = existsSync(join(dir, TIMES_FILE)) ? readFileSync(join(dir, TIMES_FILE), 'utf8') : '';
  assert.doesNotMatch(times, /held-open/, 'a file the runner ended teaches nothing of its time');
});

test('while a file runs, callboard tests has its time used and budget, and the output names it at each quarter of the budget; a run whose files are quick says nothing', async (t) => {
  const dir = testDir(t);
  const r = runner(t, dir, 'a', { ...machine(t, dir).env, CALLBOARD_TEST_FILE_BUDGET_MS: '20000' });
  const db = openDb(join(dir, 'queue.db'));
  atEnd(t, () => db.close());
  const files = () => testQueueView(db, { dir }).runs[0]?.files ?? [];
  await until('the open file has used some of its budget', () => (files()[0]?.ms ?? 0) > 0);
  const [f, ...rest] = files();
  assert.deepEqual([f!.file, f!.budgetMs, rest], ['test/fixtures/runner/still-running.ts', 20_000, []]);
  await until('the output names it', () => /still running/.test(r.stderr()));
  assert.match(r.stderr(), /^test\/fixtures\/runner\/still-running\.ts is still running: \d+s of its 20s budget used$/m);
  r.release();
  assert.equal(await r.exited, 0, r.stderr());
  assert.ok((r.stderr().match(/is still running/g) ?? []).length <= 3, r.stderr());
  assert.deepEqual(readdirSync(dir).filter((n) => n.endsWith('.files')), [], 'what it said goes with the run');

  const pass = await quick(t, dir, ['test/unit.test.ts'], machine(t, dir).env, 'full');
  assert.equal(pass.code, 0, pass.out);
  assert.doesNotMatch(pass.out, /still running/);
});

test('an end-to-end file that outlives its budget fails its tier, though it exits 0 when it is ended, and a quick check\'s summary names it', async (t) => {
  if (noSockets(t)) return;
  const dir = testDir(t);
  const q = await quick(t, dir, ['../runner/e2e-held-open.ts'], BUDGET);
  assert.equal(q.code, 1, q.out);
  assert.match(summary(q.out), /^Quick check failed [^]*\n  unit files: passed [^]*\n  end-to-end files: failed in \d+s, 1 \(2 at once\):\n    \.\.\/runner\/e2e-held-open\.ts\n  ended past its budget: \.\.\/runner\/e2e-held-open\.ts\n  left behind: nothing$/);
  leftNothing(t, dir);
});

test('a runner signalled while it ends a file waits for what the file ran, though node --test has ended', async (t) => {
  const dir = testDir(t);
  const r = runner(t, dir, 'a', { ...machine(t, dir).env, ...BUDGET, RUNNER_STUBBORN: '1' }, 'held-open.ts');
  await until('the fixture runs its child', () => existsSync(join(dir, 'probe-a', 'held-pids')));
  const [file, child] = heldPids(dir) as [number, number];
  atEnd(t, () => {
    if (alive(child)) process.kill(child, 'SIGKILL');
  });
  // node --test's process, the file's parent.
  const phase = Number(readFileSync(`/proc/${file}/stat`, 'utf8').split(') ')[1]!.split(' ')[1]);
  await until('the file and node --test have ended', () => !alive(file) && !alive(phase));
  assert.ok(alive(child), 'the child ignored SIGTERM, and has its grace time');
  r.child.kill('SIGTERM');
  assert.equal(await r.exited, 130);
  leftNothing(t, dir);
});

test('a file\'s recorded time gives it its budget whether or not the run passes node --test options of its own', async (t) => {
  const dir = testDir(t);
  const env = machine(t, dir).env;
  const file = 'test/unit.test.ts';
  assert.equal((await quick(t, dir, [file], env, 'full')).code, 0);
  // It took a minute last time, so it has ten: it now runs 4 s, past the least of 2 s.
  const store = JSON.parse(readFileSync(join(dir, TIMES_FILE), 'utf8')) as Record<string, Record<string, number>>;
  store[Object.keys(store)[0]!] = { [file]: 60_000 };
  for (const own of [[], ['--test-name-pattern=.*']]) {
    writeFileSync(join(dir, TIMES_FILE), JSON.stringify(store));
    const run = await quick(t, dir, [...own, file], { ...env, CALLBOARD_TEST_FILE_BUDGET_MS: '2000', RUNNER_OVERLAP_MS: '4000' }, 'full');
    assert.equal(run.code, 0, `${own.join(' ')}\n${run.out}`);
  }
});
