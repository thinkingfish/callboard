// Run by test/run.ts after the suite, in the same run root: the suite must
// leave no test directory and no tmux session behind. Its name does not end
// in .test.ts, so the suite itself does not pick it up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from '../src/spawn.ts';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { leftIn, leftServers } from './leftovers.ts';

const root = process.env['CALLBOARD_TEST_TMP'];
/** How long a server the last test ended has to be gone. */
const EXIT_MS = 2000;

test('the suite leaves no cb-e2e-* or cb-test-* directory, no tmux session, no tmux server of its own, and no tag claimed behind', { skip: !root && 'run through npm test (test/run.ts), which sets CALLBOARD_TEST_TMP' }, async () => {
  const dirs = readdirSync(root!).filter((n) => /^cb-(e2e|test)-/.test(n));
  // What is inside says which test, or which process that outlived it, left it.
  const inside = (d: string) => leftIn(join(root!, d)).join(', ');
  assert.deepEqual(dirs, [], `test directories left in ${root}: ${dirs.map((d) => `${d} (${inside(d)})`).join('; ')}`);

  let tags: string[] = [];
  try {
    tags = readFileSync(`${root}/tags.txt`, 'utf8').split('\n').filter(Boolean);
  } catch {
    tags = [];
  }
  const sessions = (spawnSync('tmux', ['-u', 'list-sessions', '-F', '#{session_name}\t#{session_path}'], { encoding: 'utf8' }).stdout ?? '')
    .split('\n').filter(Boolean).map((l) => l.split('\t') as [string, string]);
  // Sessions on the default server working in this run's root and named
  // like a Callboard home's (a home this run made, or a demo). A session
  // elsewhere is not this run's, though a tag may match: tags collide.
  const left = sessions.filter(([name, path]) => path.startsWith(root!) && (tags.some((t) => name.startsWith(t)) || /^cb[0-9a-f]{4}-demo-/.test(name)));
  assert.deepEqual(left.map(([name]) => name), [], 'tmux sessions left by the suite');
  const { servers, claims } = await leftServers(root!, tags, EXIT_MS);
  assert.deepEqual(servers, [], 'tmux servers (tmux -L) left by the suite, running or as socket files');
  assert.deepEqual(claims, [], 'tags the suite\'s homes still claim');
});
