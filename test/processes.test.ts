// The tests' own view of processes (test/processes.ts): what ps prints on
// macOS, from captured lines, and the same answers from this system for a
// real process.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, mkdirSync, openSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WRAPPER } from '../src/github.ts';
import { homeProcs, openFiles, parsePs, processesOf, procOf, running, zombiesOf } from './processes.ts';
import { spawnSync } from '../src/spawn.ts';
import { tempDir, waitFor } from './helpers.ts';

test('ps on macOS: states, and the processes of a home, those under them included', () => {
  assert.deepEqual(parsePs('  501     1   501 Ss\n25337 25259 25337 S+\n25340 25337 25337 Z\n'), [
    { pid: 501, ppid: 1, pgid: 501, state: 'S' }, { pid: 25337, ppid: 25259, pgid: 25337, state: 'S' }, { pid: 25340, ppid: 25337, pgid: 25337, state: 'Z' },
  ]);
  const home = '/private/tmp/cb-run-1/cb-e2e-a/home';
  const ps = [
    `  700     1 tmux -L cb-test-cb12 new-session -d SHELL=/bin/zsh CALLBOARD_HOME=${home} LANG=C`,
    '  701   700 -zsh',
    '  702   701 sleep 30',
    `  703     1 /usr/local/bin/node hook.ts CALLBOARD_HOME=${home}`,
    `  704     1 /usr/local/bin/node hook.ts CALLBOARD_HOME=${home}x LANG=C`,
    `  705   650 /usr/local/bin/node a.test.ts CALLBOARD_HOME=${home} LANG=C`,
    '  706   705 git status',
    '  707     1 sleep 99',
    `  708     1 /bin/sh -c ${WRAPPER} ${home}/github/1 gh pr merge`,
    '  709   708 gh pr merge',
    `  710     1 /bin/sh -c ${WRAPPER} ${home}x/github/1 gh pr merge`,
    `  711     1 /bin/sh -c ${WRAPPER} ${home}/github/2 gh pr merge`,
    `  712     1 /usr/bin/tail -f ${home}/events.log`,
    `  713     1 /usr/local/bin/editor ${home}/github/1 CALLBOARD_HOME=/home/dev/.callboard LANG=C`,
    '  714   713 editor-helper',
    `  715     1 /usr/bin/grep -F CALLBOARD_HOME=${home}`,
    `  716     1 /usr/local/bin/node watch.ts CALLBOARD_HOME=${home} LANG=C`,
    '  717   716 sleep 98',
    `  718     1 /usr/local/bin/node new.ts CALLBOARD_HOME=${home} LANG=C`,
    `  719     1 /usr/local/bin/node reused.ts CALLBOARD_HOME=${home} LANG=C`,
  ].map((l) => l.replace(/^( *\d+ +\d+) /, '$1 Tue Dec 29 19:07:38 2026     ')).join('\n');
  // The commands alone: without the environment, but with an argument that reads like one (715, 716). 718 became another program between the two lists, and 719's pid another process.
  const commands = ps.split('\n').map((l) => (/^ *71[56] /.test(l) ? l.replace(/ LANG=C$/, '') : l.replace(/ (SHELL|CALLBOARD_HOME)=.*$/, '')))
    .map((l) => (/^ *718 /.test(l) ? l.replace('new.ts', 'old.ts') : /^ *719 /.test(l) ? l.replace('19:07:38', '19:07:37') : l)).join('\n');
  assert.deepEqual(homeProcs(ps, commands, home, 705, (dir) => (dir.startsWith(`${home}/`) ? 708 : 710)), [
    { pid: 700, cmd: 'tmux -L cb-test-cb12 new-session -d' }, { pid: 701, cmd: '-zsh' }, { pid: 702, cmd: 'sleep 30' }, { pid: 703, cmd: '/usr/local/bin/node hook.ts' },
    { pid: 708, cmd: `/bin/sh -c ${WRAPPER} ${home}/github/1 gh pr merge` }, { pid: 709, cmd: 'gh pr merge' },
  ], 'not another home\'s, a wrapper whose pid is not on file, a reader or an editor of the home\'s files, one with the variable among its arguments, one that changed between the lists, nor the test\'s own process and what it runs');
});

test('a real process: running, its files, and gone once it ends', async (t) => {
  const file = join(tempDir(t), 'open');
  writeFileSync(file, '');
  const fd = openSync(file, 'r');
  const child = spawn('sleep', ['60'], { stdio: ['ignore', 'ignore', 'ignore', fd] });
  closeSync(fd);
  t.after(() => child.kill('SIGKILL'));
  await waitFor('the child running', () => running(child.pid!));
  assert.equal(procOf(child.pid!)!.ppid, process.pid);
  await waitFor('its files', () => openFiles(child.pid!).get(3) === realpathSync(file));
  assert.equal(openFiles(child.pid!).get(0), '/dev/null');
  child.kill('SIGKILL');
  await once(child, 'exit');
  assert.equal(running(child.pid!), false);
  assert.deepEqual(zombiesOf(process.pid).includes(child.pid!), false);
});

test('a GitHub call\'s wrapper and what it runs are the home\'s; someone reading a file of the home, or looking for its variable, and what that runs, are not', async (t) => {
  const home = realpathSync(tempDir(t));
  const dir = join(home, 'github', '1');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(home, 'events.log'), '');
  const start = (args: string[], env: NodeJS.ProcessEnv, stdin: 'ignore' | 'pipe' = 'ignore') => {
    const child = spawn('/bin/sh', ['-c', ...args], { detached: true, stdio: [stdin, 'ignore', 'ignore'], env: { PATH: process.env['PATH'], ...env } });
    t.after(() => {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        /* already gone */
      }
    });
    return child.pid!;
  };
  const wrapper = start([WRAPPER, dir, 'sleep', '60'], { CALLBOARD_HOME: home });
  const reader = start(['tail -f "$0"; true', join(home, 'events.log')], {});
  const editor = start(['tail -f "$0"; true', join(dir, 'pid')], { CALLBOARD_HOME: join(home, 'other') });
  const grep = start(['grep -F "$0"; true', `CALLBOARD_HOME=${home}`], {}, 'pipe');
  const under = (pid: number) => Number(spawnSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' }).stdout.trim());
  await waitFor('what each runs', () => [wrapper, reader, editor, grep].every((p) => under(p) > 0));
  assert.deepEqual(processesOf(home).map((p) => p.pid).sort(), [wrapper, under(wrapper)].sort());
});
