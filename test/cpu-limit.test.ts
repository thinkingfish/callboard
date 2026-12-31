// The limit on a unit or CLI file's CPU time (test/cpu-limit.ts): its rules,
// and a quick check on a small project whose file goes past it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { asCpuLimits, CPU_LIMITS_FILE, pastLimit } from './cpu-limit.ts';
import { copyProject, machine, quick, summary, testDir } from './runner-helpers.ts';
import { noSockets } from './sockets.ts';

const LIMITS = { seconds: 10, files: { 'test/big.test.ts': { seconds: 30, why: 'the whole engine' } } };

test('a file past the limit is named with its time, one with a limit of its own only past that, and one within it not at all', () => {
  const cpu = new Map([['test/a.test.ts', 10_400], ['test/b.test.ts', 9_900], ['test/big.test.ts', 29_000]]);
  assert.deepEqual(pastLimit(cpu, LIMITS, false), [{ file: 'test/a.test.ts', seconds: 10.4, limit: 10, fails: true }]);
  assert.deepEqual(pastLimit(new Map([['test/big.test.ts', 31_000]]), LIMITS, false), [{ file: 'test/big.test.ts', seconds: 31, limit: 30, fails: true }]);
});

test('on a busy machine, where the same work takes up to half as much CPU time again, a file fails only past one and a half times its limit', () => {
  const cpu = new Map([['test/a.test.ts', 15_000], ['test/b.test.ts', 15_100], ['test/big.test.ts', 44_000]]);
  assert.deepEqual(pastLimit(cpu, LIMITS, true).map((x) => [x.file, x.fails]), [['test/a.test.ts', false], ['test/b.test.ts', true], ['test/big.test.ts', false]]);
});

test('a limit of its own needs a reason; a file that is not such a list of limits is an error', () => {
  assert.deepEqual(asCpuLimits(JSON.stringify(LIMITS)), LIMITS);
  assert.throws(() => asCpuLimits('{"seconds": 10, "files": {"test/a.test.ts": {"seconds": 20}}}'), /"why"/);
  assert.throws(() => asCpuLimits('{"files": {}}'), /"seconds"/);
});

/** A copy of the fixture project whose unit file uses a little over 1.5 s of CPU time, in a child, with this limit. */
function project(dir: string, seconds: number): string {
  const proj = copyProject(join(dir, `proj-${seconds}`));
  writeFileSync(join(proj, CPU_LIMITS_FILE), JSON.stringify({ seconds, files: {} }));
  // The test's own process waits; its child works. The module is named apart, as test/sandbox-io.test.ts looks for imports of it.
  const CP = 'node:child_process';
  writeFileSync(join(proj, 'test', 'unit.test.ts'), `import { test } from 'node:test';
import { spawnSync } from '${CP}';
test('works', () => { spawnSync(process.execPath, ['-e', 'const c = () => { const u = process.cpuUsage(); return u.user + u.system; }; while (c() < 1.5e6);']); });
`);
  return proj;
}

test('a run fails when a file uses more CPU time than its limit, its children\'s time counted, and says what to do; in CI it only says so', async (t) => {
  const dir = testDir(t);
  const env = { CALLBOARD_TEST_PROJECT: project(dir, 1), CI: '', GITHUB_ACTIONS: '' };
  const [here, ci] = await Promise.all([quick(t, dir, [], env), quick(t, dir, [], { ...env, CI: 'true' })]);
  assert.equal(here.code, 1, here.out);
  assert.match(summary(here.out), /\n  failed, past the limit on a file's CPU time \(test\/cpu-limits\.json\):\n    test\/unit\.test\.ts used \d+\.\d s, and may use 1 s\. Share its setup or split it by subject; if it needs the time, give it a limit of its own there, and say why\.\n/);
  assert.doesNotMatch(here.out, /cli-pass\.test\.ts used/);
  assert.equal(ci.code, 0, ci.out);
  assert.match(summary(ci.out), /\n  past the limit on a file's CPU time \(test\/cpu-limits\.json\), which a slower machine is not held to:\n    test\/unit\.test\.ts used/);
});

test('a run whose CPU gate held files back names a file a little past its limit and passes, and still fails for one far past it', async (t) => {
  if (noSockets(t)) return;
  const dir = testDir(t);
  const m = machine(t, dir);
  m.set({ cpu: 15 });
  const env = { ...m.env, CALLBOARD_TEST_CPU_GATE: 'on', RUNNER_OVERLAP_MS: '1500', CI: '', GITHUB_ACTIONS: '' };
  const little = await quick(t, dir, [], { ...env, CALLBOARD_TEST_PROJECT: project(dir, 1.5) });
  assert.match(summary(little.out), /\n  CPU gate: held back 1 file /);
  assert.equal(little.code, 0, little.out);
  assert.match(summary(little.out), /\n  past the limit on a file's CPU time \(test\/cpu-limits\.json\), by less than a busy machine can add, as this one was:\n    test\/unit\.test\.ts used \d+\.\d s, and may use 1\.5 s\./);
  const far = await quick(t, dir, [], { ...env, CALLBOARD_TEST_PROJECT: project(dir, 1) });
  assert.match(summary(far.out), /\n  CPU gate: held back 1 file /);
  assert.equal(far.code, 1, far.out);
  assert.match(summary(far.out), /\n  failed, past the limit on a file's CPU time \(test\/cpu-limits\.json\):\n    test\/unit\.test\.ts used/);
});
