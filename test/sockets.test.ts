// A check where no socket can be opened, as in an agent's sandbox
// (test/sockets.ts): the runner leaves out the tests marked as needing one
// and the end-to-end files, names them, and says the run was partial. It
// leaves nothing out for any other failure, or in CI. The sandbox is stood in
// for by a preload that refuses each listen (test/fixtures/refuse-listen.cjs).
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './helpers.ts';
import { quick, summary, testDir } from './runner-helpers.ts';

const LISTENS = 'test/listens.test.ts: a test that needs a socket';
const E2E = 'test/e2e-one.test.ts';

/** Runs the fixture project's check where listen fails with this code, outside CI unless env says otherwise. */
function refused(t: TestContext, dir: string, code: string, files: string[], env: NodeJS.ProcessEnv = {}, mode: '--quick' | 'full' = '--quick') {
  return quick(t, dir, files, {
    CALLBOARD_TEST_PROJECT: join(ROOT, 'test', 'fixtures', 'sockets'), NODE_OPTIONS: `--require=${join(ROOT, 'test', 'fixtures', 'refuse-listen.cjs')}`,
    RUNNER_LISTEN: code, CI: '', GITHUB_ACTIONS: '', CALLBOARD_CHECK_PARTIAL: join(dir, 'partial.json'), ...env,
  }, mode);
}
const partial = (dir: string) => (existsSync(join(dir, 'partial.json')) ? JSON.parse(readFileSync(join(dir, 'partial.json'), 'utf8')) as unknown : null);

test('where sockets are refused, a quick check passes in part: it leaves out the marked tests and the end-to-end files, and names them', async (t) => {
  const dir = testDir(t);
  const q = await refused(t, dir, 'EPERM', [E2E]);
  assert.equal(q.code, 0, q.out);
  assert.deepEqual(q.ran, ['beside', 'unit'], 'the rest of the marked test\'s file still runs');
  const said = summary(q.out);
  assert.match(said, /^Quick check passed in part \(npm run check:quick, outside the test queue, \d+s\): it does not cover what it left out\n/);
  assert.match(said, /\n  end-to-end files: none run, 1 left out\n/);
  assert.ok(said.includes(`\n  left out, as this process may not open a socket (listen EPERM: refused by the test), for a run outside the agent's sandbox:\n    ${LISTENS}\n    ${E2E}\n`), said);
  assert.deepEqual(partial(dir), { why: 'this process may not open a socket (listen EPERM: refused by the test)', tests: [LISTENS], files: [E2E] });
});

test('a full run where sockets are refused says the same with its tiers; one that names only end-to-end files ran nothing, and fails', async (t) => {
  const dir = testDir(t);
  const q = await refused(t, dir, 'EPERM', [], {}, 'full');
  assert.equal(q.code, 0, q.out);
  assert.deepEqual(q.ran, ['beside', 'unit']);
  assert.match(q.out, /\nSuite passed in part, in \d+s: it does not cover what it left out\n/);
  assert.match(q.out, /\n  end-to-end files: none run, 1 left out\n/);
  assert.ok(q.out.includes(`    ${LISTENS}\n    ${E2E}\n`), q.out);

  const only = await refused(t, dir, 'EPERM', [E2E], {}, 'full');
  assert.equal(only.code, 1, only.out);
  assert.deepEqual(only.ran, []);
  assert.match(only.out, /\nSuite failed, in \d+s: every file it was given needs a socket, so it ran nothing\n/);
});

test('a partial run with a failing test fails, and still names what it left out', async (t) => {
  const dir = testDir(t);
  const q = await refused(t, dir, 'EPERM', [], { RUNNER_FAIL_UNIT: '1' });
  assert.equal(q.code, 1, q.out);
  assert.match(summary(q.out), /^Quick check failed \(/);
  assert.ok(summary(q.out).includes(`\n    ${LISTENS}\n`), q.out);
  assert.deepEqual((partial(dir) as { tests: string[] }).tests, [LISTENS]);
});

test('a run that leaves nothing out is not partial, though sockets are refused', async (t) => {
  const dir = testDir(t);
  const q = await refused(t, dir, 'EPERM', ['test/unit.test.ts'], {}, 'full');
  assert.equal(q.code, 0, q.out);
  assert.match(q.out, /\nSuite took \d+s:\n/);
  assert.equal(partial(dir), null);
});

test('a probe that fails for any reason but a refusal leaves nothing out, and says so', async (t) => {
  const dir = testDir(t);
  const q = await refused(t, dir, 'EMFILE', [E2E]);
  assert.equal(q.code, 0, q.out);
  assert.deepEqual(q.ran, ['beside', 'e2e', 'listens', 'unit']);
  assert.match(q.out, /cannot open a socket \(listen EMFILE: refused by the test\), which no sandbox's refusal explains, so every test runs/);
  assert.match(summary(q.out), /^Quick check passed \(/);
  assert.equal(partial(dir), null);
});

for (const codes of ['EPERM,EMFILE', 'EMFILE,EPERM']) {
  test(`a refusal of one kind of socket does not hide another failure of the other (${codes}): every test runs, and the run says so`, async (t) => {
    const dir = testDir(t);
    const q = await refused(t, dir, codes, [E2E]);
    assert.equal(q.code, 0, q.out);
    assert.deepEqual(q.ran, ['beside', 'e2e', 'listens', 'unit']);
    assert.match(q.out, /cannot open a socket \(listen EMFILE: refused by the test\), which no sandbox's refusal explains, so every test runs/);
    assert.equal(partial(dir), null);
  });
}

for (const ci of [{ CI: 'true' }, { GITHUB_ACTIONS: 'true' }]) {
  test(`with ${Object.keys(ci)[0]} set, nothing is ever left out, and the run says a socket was refused`, async (t) => {
    const dir = testDir(t);
    const q = await refused(t, dir, 'EPERM', [E2E], ci);
    assert.equal(q.code, 0, q.out);
    assert.deepEqual(q.ran, ['beside', 'e2e', 'listens', 'unit']);
    assert.match(q.out, /cannot open a socket \(listen EPERM: refused by the test\), and CI leaves no test out, so every test runs/);
    assert.equal(partial(dir), null);
  });
}

test('a mark inherited from another run leaves nothing out where sockets work', async (t) => {
  const dir = testDir(t);
  const q = await refused(t, dir, '', [], { CALLBOARD_TEST_NO_SOCKETS: join(dir, 'inherited') });
  if (partial(dir)) return t.skip('sockets are refused here too');
  assert.equal(q.code, 0, q.out);
  assert.deepEqual(q.ran, ['beside', 'listens', 'unit']);
  assert.ok(!existsSync(join(dir, 'inherited')));
});

test('a partial run that cannot say so to the check that records it fails', async (t) => {
  const dir = testDir(t);
  const q = await refused(t, dir, 'EPERM', [], { CALLBOARD_CHECK_PARTIAL: join(dir, 'missing', 'partial.json') });
  assert.equal(q.code, 1, q.out);
  assert.match(q.out, /cannot write what this run left out to /);
});
