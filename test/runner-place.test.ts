// test/run.ts keeps the tests' files in memory (test/place.ts): by default,
// up to a limit, falling back to the disk, and clearing what killed runs
// left. CALLBOARD_SHM stands in for /dev/shm: a directory of the test's own,
// itself in memory when this suite's files are.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, statfsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { holdRoot } from './admission.ts';
import { alive, logLines, machine, runner, testDir, until } from './runner-helpers.ts';
import { TMPFS_MAGIC } from './place.ts';

/** A stand-in for /dev/shm and for the system temp directory, and the environment that names them. Null, with the test skipped, where it would not be in memory. */
function places(t: TestContext) {
  const dir = testDir(t);
  if (process.platform !== 'linux' || statfsSync(dir).type !== TMPFS_MAGIC) return t.skip('the tests\' files are not in memory here'), null;
  const shm = join(dir, 'shm');
  const disk = join(dir, 'disk');
  for (const d of [shm, disk]) mkdirSync(d);
  const m = machine(t, dir);
  return { dir, shm, disk, m, env: { ...m.env, CALLBOARD_TEST_TMP: '', TMPDIR: disk, CALLBOARD_SHM: shm } };
}
const roots = (dir: string) => readdirSync(dir).filter((n) => n.startsWith('cb-run-'));

test('a run keeps its files in memory by default, sweeps what a killed run left there and on the disk, and touches nothing else', async (t) => {
  const p = places(t);
  if (!p) return;
  for (const d of [p.shm, p.disk]) {
    mkdirSync(join(d, 'cb-run-killed'));
    holdRoot(join(d, 'cb-run-killed')).close();
    mkdirSync(join(d, 'cb-run-unknown')); // no runner's mark: not known to have ended
    writeFileSync(join(d, 'someone-elses'), 'x');
  }
  const a = runner(t, p.dir, 'a', p.env);
  await until('the test runs', () => a.testPid() !== null);
  const mine = roots(p.shm).filter((n) => n !== 'cb-run-unknown');
  assert.equal(mine.length, 1, 'its own root, and not the killed run\'s');
  assert.notEqual(mine[0], 'cb-run-killed');
  assert.deepEqual(readdirSync(p.disk).sort(), ['cb-run-unknown', 'someone-elses']);
  assert.ok(existsSync(join(p.shm, 'someone-elses')));
  assert.doesNotMatch(a.stderr(), /not in memory/);
  a.release();
  assert.equal(await a.exited, 0, a.stderr());
  assert.deepEqual(readdirSync(p.shm).sort(), ['cb-run-unknown', 'someone-elses']);
  assert.match(logLines(p.dir).at(-1)!, / files=memory$/);
});

test('a run with little memory available keeps its files on the disk, and says so in one line', async (t) => {
  const p = places(t);
  if (!p) return;
  p.m.set({ available: 4.25 });
  const a = runner(t, p.dir, 'a', p.env);
  await until('the test runs', () => a.testPid() !== null);
  assert.equal(roots(p.disk).length, 1);
  assert.deepEqual(roots(p.shm), []);
  const said = a.stderr().split('\n').filter((l) => /not in memory/.test(l));
  assert.equal(said.length, 1, a.stderr());
  assert.match(said[0]!, new RegExp(`^the tests' files go under ${p.disk}, not in memory: 4\\.3 GiB of memory is available, `));
});

test('a run that keeps more in memory than its limit is stopped, fails, and names the largest directory and the files it was running', async (t) => {
  const p = places(t);
  if (!p) return;
  const a = runner(t, p.dir, 'a', { ...p.env, CALLBOARD_TEST_MEMORY_LIMIT: '4MiB' }, 'filler.ts');
  const late = setTimeout(() => a.child.kill('SIGKILL'), 45_000);
  const code = await a.exited;
  clearTimeout(late);
  assert.equal(code, 1, a.stderr());
  assert.match(a.stderr(), /this run keeps 6(\.\d)? MiB of files in memory, over its limit of 4 MiB \(CALLBOARD_TEST_MEMORY_LIMIT\), so it stops and fails\. The largest directory: \S+\/cb-test-runaway\/logs, 6 MiB\./);
  assert.match(a.stderr(), /Running then: test\/fixtures\/runner\/filler\.ts/);
  assert.deepEqual(roots(p.shm), [], 'its root is gone');
  assert.equal(alive(a.child.pid!), false);
});
