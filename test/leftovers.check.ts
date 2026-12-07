// Run by test/run.ts after the suite, in the same run root: the suite must
// leave no test directory and no tmux session behind. Its name does not end
// in .test.ts, so the suite itself does not pick it up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from '../src/spawn.ts';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { holdingTag, serverRunning, serverSocket, testServer } from './tmux-server.ts';

const root = process.env['CALLBOARD_TEST_TMP'];

test('the suite leaves no cb-e2e-* or cb-test-* directory, no tmux session, no tmux server of its own, and no tag claimed behind', { skip: !root && 'run through npm test (test/run.ts), which sets CALLBOARD_TEST_TMP' }, () => {
  const dirs = readdirSync(root!).filter((n) => /^cb-(e2e|test)-/.test(n));
  // What is inside says which test, or which process that outlived it, left it.
  // A small file is shown too: a spool entry names the event, launch, and harness that wrote it.
  const inside = (d: string) => (readdirSync(join(root!, d), { recursive: true }) as string[]).slice(0, 40).map((p) => {
    const path = join(root!, d, p);
    try {
      if (!statSync(path).isFile() || statSync(path).size > 2048) return p;
      return `${p} ${JSON.stringify(readFileSync(path, 'utf8'))}`;
    } catch {
      return p;
    }
  }).join(', ');
  assert.deepEqual(dirs, [], `test directories left in ${root}: ${dirs.map((d) => `${d} (${inside(d)})`).join('; ')}`);

  let tags: string[] = [];
  try {
    tags = readFileSync(`${root}/tags.txt`, 'utf8').split('\n').filter(Boolean);
  } catch {
    tags = [];
  }
  const sessions = (spawnSync('tmux', ['list-sessions', '-F', '#{session_name}\t#{session_path}'], { encoding: 'utf8' }).stdout ?? '')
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
  for (const t of tags) {
    holdingTag(t, root!, (home) => {
      if (home) claims.push(`${t} (${home})`);
      const s = testServer(t);
      if (serverRunning(s) || existsSync(serverSocket(s))) servers.push(s);
    });
  }
  assert.deepEqual(servers, [], 'tmux servers (tmux -L) left by the suite, running or as socket files');
  assert.deepEqual(claims, [], 'tags the suite\'s homes still claim');
});
