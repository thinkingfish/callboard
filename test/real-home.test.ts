// The guard on the developer's Callboard home (test/real-home.ts): a run
// whose test opens a lock there fails, and says which. The "developer's home"
// here is a directory the test gives the runner it starts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './base.ts';
import { copyProject, quick, testDir } from './runner-helpers.ts';

/** A test file that does this with the locks (src/ticklock.ts) of whatever home its environment names. */
const file = (body: string) => `import { test } from 'node:test';
import { acquire, holderOf } from ${JSON.stringify(join(ROOT, 'src', 'ticklock.ts'))};
void acquire, holderOf;
test('a view', () => { ${body} });
`;

for (const [what, body, lock] of [
  ['looks at the watcher lock, though the code under test swallows the refusal', "try { holderOf('watch.lock'); } catch { /* a view goes on */ }", 'home/watch.lock'],
  ['takes the tick lock', "acquire('tick.lock', 'a test');", 'home/tick.lock.db'],
  ['looks at the tick lock of the default home, having unset the one it was given', "delete process.env['CALLBOARD_HOME']; holderOf('tick.lock');", 'user/.local/share/callboard/tick.lock'],
] as const) {
  test(`a run fails when a test ${what}`, async (t) => {
    const dir = testDir(t);
    const project = copyProject(join(dir, 'project'));
    writeFileSync(join(project, 'test', 'opens.test.ts'), file(body));
    mkdirSync(join(dir, 'user'));
    const q = await quick(t, dir, ['test/opens.test.ts'], { CALLBOARD_TEST_PROJECT: project, HOME: join(dir, 'user') }, 'full');
    assert.equal(q.code, 1, q.out);
    assert.ok(q.out.includes(`opened a lock of the real Callboard home, ${join(dir, lock)}: give the test a home of its own`), q.out);
    assert.equal(existsSync(join(dir, 'home', 'tick.lock.db')), false, 'nothing was made there');
  });
}

test('a run passes when its tests use the locks of a home of their own', async (t) => {
  const dir = testDir(t);
  const project = copyProject(join(dir, 'project'));
  writeFileSync(join(project, 'test', 'own.test.ts'), file(`process.env['CALLBOARD_HOME'] = ${JSON.stringify(join(dir, 'own'))}; holderOf('watch.lock'); const l = acquire('tick.lock', 'a test'); if ('release' in l) l.release(); else throw new Error('held');`));
  const q = await quick(t, dir, ['test/own.test.ts'], { CALLBOARD_TEST_PROJECT: project }, 'full');
  assert.equal(q.code, 0, q.out);
});
