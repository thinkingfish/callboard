// Run by test/run.ts after the suite, in the same run root: the suite must
// leave no test directory and no tmux session behind. Its name does not end
// in .test.ts, so the suite itself does not pick it up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from '../src/spawn.ts';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { leftIn } from './leftovers.ts';
import { holdingTag, type Listener, serverRunning, serverSocket, testServer, tmuxListeners } from './tmux-server.ts';

const root = process.env['CALLBOARD_TEST_TMP'];
/** How long a server the last test ended has to be gone. */
const EXIT_MS = 2000;
const named = (l: Listener) => `${l.path} (pid ${l.pid ?? 'unknown'})`;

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
  // Each test environment's own tmux server, and its socket file, and its
  // claim on its tag, which its cleanup lets go of. Each is looked at while
  // the run holds the tag: once its home let go, another run's home may
  // have claimed it and run a server under its name.
  const servers: string[] = [];
  const claims: string[] = [];
  // Servers a test ran in a socket directory of its own, in the run's root, are the run's by their path.
  const inRoot = () => tmuxListeners((path) => path.startsWith(`${realpathSync(root!)}/`));
  const until = Date.now() + EXIT_MS;
  while (inRoot().length && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
  servers.push(...inRoot().map(named));
  for (const t of tags) {
    holdingTag(t, root!, (home) => {
      if (home) claims.push(`${t} (${home})`);
      const s = testServer(t);
      // One whose socket file is gone answers no tmux command, but the kernel lists what it listens on.
      const lost = tmuxListeners((path) => path === serverSocket(s));
      if (lost.length) servers.push(...lost.map(named));
      else if (serverRunning(s) || existsSync(serverSocket(s))) servers.push(s);
    });
  }
  assert.deepEqual(servers, [], 'tmux servers (tmux -L) left by the suite, running or as socket files');
  assert.deepEqual(claims, [], 'tags the suite\'s homes still claim');
});
