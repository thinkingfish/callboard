// The CLI tier's guard (setup in test/helpers.ts): a test in a cli-* file
// that starts a tmux server fails, whether its cleanup runs at the end or it
// calls e.cleanup() itself, and the cleanup still ends the server and
// removes the test's directory. Runs test/fixtures/guard/cli-guard.test.ts,
// whose tests start tmux sessions, so this is an end-to-end file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { killServer, ROOT, serverSocket, tempDir, testServer } from './helpers.ts';
import { serverRunning } from './tmux-server.ts';

test('a CLI file whose test starts a tmux server fails, even after an early cleanup, and its cleanup still ends the server', (t) => {
  const root = tempDir(t);
  const tags = () => (existsSync(join(root, 'tags.txt')) ? readFileSync(join(root, 'tags.txt'), 'utf8').split('\n').filter(Boolean) : []);
  t.after(() => tags().forEach((tag) => killServer(testServer(tag))));
  const env: NodeJS.ProcessEnv = { ...process.env, CALLBOARD_TEST_TMP: root };
  delete env['NODE_TEST_CONTEXT'];
  delete env['CALLBOARD_TEST_SHARED_TMUX'];
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--test', '--test-reporter=tap', join(ROOT, 'test', 'fixtures', 'guard', 'cli-guard.test.ts')], { env, encoding: 'utf8' });
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 1, out);
  const verdict = (name: string) => new RegExp(`^(not ok|ok) \\d+ - ${name}$`, 'm').exec(out)?.[1];
  assert.equal(verdict('starts a session'), 'not ok', out);
  assert.equal(verdict('starts a session and cleans up before it ends'), 'not ok', out);
  assert.equal(verdict('starts none'), 'ok', out);
  assert.equal(out.match(/belongs in a test\/e2e-\*\.test\.ts file, not a CLI file/g)?.length, 2, out);
  // The cleanup ran all the same: no server, no socket, no directory.
  assert.equal(tags().length, 3);
  for (const tag of tags()) {
    assert.ok(!serverRunning(testServer(tag)), `${testServer(tag)} is not running`);
    assert.ok(!existsSync(serverSocket(testServer(tag))), `${testServer(tag)}'s socket is gone`);
  }
  assert.deepEqual(readdirSync(root).filter((n) => n.startsWith('cb-e2e-')), []);
});
