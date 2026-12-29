// The limit on a unit or CLI file's CPU time (test/cpu-limit.ts): its rules,
// and a quick check on a small project whose file goes past it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './base.ts';
import { asCpuLimits, CPU_LIMITS_FILE, pastLimit } from './cpu-limit.ts';
import { copyProject, quick, summary, testDir } from './runner-helpers.ts';

const LIMITS = { seconds: 10, files: { 'test/big.test.ts': { seconds: 30, why: 'the whole engine' } } };

test('a file past the limit is named with its time, one with a limit of its own only past that, and one within it not at all', () => {
  const cpu = new Map([['test/a.test.ts', 10_400], ['test/b.test.ts', 9_900], ['test/big.test.ts', 29_000]]);
  assert.deepEqual(pastLimit(cpu, LIMITS), [{ file: 'test/a.test.ts', seconds: 10.4, limit: 10 }]);
  assert.deepEqual(pastLimit(new Map([['test/big.test.ts', 31_000]]), LIMITS), [{ file: 'test/big.test.ts', seconds: 31, limit: 30 }]);
});

test('a limit of its own needs a reason; a file that is not such a list of limits is an error', () => {
  assert.deepEqual(asCpuLimits(JSON.stringify(LIMITS)), LIMITS);
  assert.throws(() => asCpuLimits('{"seconds": 10, "files": {"test/a.test.ts": {"seconds": 20}}}'), /"why"/);
  assert.throws(() => asCpuLimits('{"files": {}}'), /"seconds"/);
});

test('this repository\'s limits are read, and name files that are there', () => {
  const l = asCpuLimits(readFileSync(join(ROOT, CPU_LIMITS_FILE), 'utf8'));
  for (const f of Object.keys(l.files)) assert.ok(existsSync(join(ROOT, f)), f);
});

test('a run fails when a file uses more CPU time than its limit, its children\'s time counted, and says what to do; in CI it only says so', async (t) => {
  const dir = testDir(t);
  const proj = copyProject(join(dir, 'proj'));
  writeFileSync(join(proj, CPU_LIMITS_FILE), JSON.stringify({ seconds: 1, files: {} }));
  // The test's own process waits; its child works.
  writeFileSync(join(proj, 'test', 'unit.test.ts'), `import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
test('works', () => { spawnSync(process.execPath, ['-e', 'const c = () => { const u = process.cpuUsage(); return u.user + u.system; }; while (c() < 1.5e6);']); });
`);
  const env = { CALLBOARD_TEST_PROJECT: proj, CI: '', GITHUB_ACTIONS: '' };
  const [here, ci] = await Promise.all([quick(t, dir, [], env), quick(t, dir, [], { ...env, CI: 'true' })]);
  assert.equal(here.code, 1, here.out);
  assert.match(summary(here.out), /\n  failed, past the limit on a file's CPU time \(test\/cpu-limits\.json\):\n    test\/unit\.test\.ts used \d+\.\d s, and may use 1 s\. Share its setup or split it by subject; if it needs the time, give it a limit of its own there, and say why\.\n/);
  assert.doesNotMatch(here.out, /cli-pass\.test\.ts used/);
  assert.equal(ci.code, 0, ci.out);
  assert.match(summary(ci.out), /\n  past the limit on a file's CPU time \(test\/cpu-limits\.json\), which a slower machine is not held to:\n    test\/unit\.test\.ts used/);
});
