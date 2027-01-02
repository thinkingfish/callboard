// The tmux server Callboard runs sessions on: CALLBOARD_TMUX_SERVER, else
// the tmux-server setting, else the user's default server. A real tmux
// server, of this test's own, checks that the adapter runs every command
// there and nowhere else.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from '../src/spawn.ts';
import { TMUX_COMMAND_MAX, TmuxAdapter, adapterNow, commandBytes, respawnArgs, tmuxServer } from '../src/adapters/tmux.ts';
import { buildLaunch } from '../src/adapters/harness.ts';
import { noSockets } from './sockets.ts';
import { killServer } from './tmux-server.ts';
import { tempDir } from './base.ts';

function withEnv(t: TestContext, vars: Record<string, string | undefined>): void {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  const set = (v: Record<string, string | undefined>) => {
    for (const [k, x] of Object.entries(v)) if (x === undefined) delete process.env[k]; else process.env[k] = x;
  };
  set(vars);
  t.after(() => set(saved));
}

test('the variable names the server over the setting; neither means the default server; a path is refused', (t) => {
  withEnv(t, { CALLBOARD_TMUX_SERVER: undefined });
  assert.equal(tmuxServer(''), '');
  assert.equal(tmuxServer('work'), 'work');
  withEnv(t, { CALLBOARD_TMUX_SERVER: 'cb-test-x' });
  assert.equal(tmuxServer('work'), 'cb-test-x');
  // Set but empty: the default server, whatever the setting says.
  withEnv(t, { CALLBOARD_TMUX_SERVER: '' });
  assert.equal(tmuxServer('work'), '');
  withEnv(t, { CALLBOARD_TMUX_SERVER: '../x' });
  assert.throws(() => tmuxServer(''), /not a socket name/);
});

test('a long-running process follows the setting as it changes, unless the variable names the server', (t) => {
  withEnv(t, { CALLBOARD_TMUX_SERVER: undefined });
  let setting = 'one';
  const adapter = adapterNow(() => setting, () => []);
  const first = adapter();
  assert.equal(first.server, 'one');
  assert.equal(adapter(), first, 'the same adapter while the server stays');
  setting = 'two';
  assert.equal(adapter().server, 'two');
  setting = '';
  assert.equal(adapter().server, '');
  withEnv(t, { CALLBOARD_TMUX_SERVER: 'cb-test-x' });
  setting = 'three';
  assert.equal(adapter().server, 'cb-test-x');
});

test('the attach command names the server only when it is not the default one', () => {
  assert.equal(new TmuxAdapter().attachCommand('cb1a2b-demo-1-author-L1'), "tmux attach -t '=cb1a2b-demo-1-author-L1'");
  assert.equal(new TmuxAdapter('cb-test-1a2b').attachCommand('cb1a2b-demo-1-author-L1'), "tmux -L cb-test-1a2b attach -t '=cb1a2b-demo-1-author-L1'");
});

const spec = {
  launchId: 7, participantId: 't.1.author', taskId: 't.1', harness: 'fake' as const, model: '', permissionMode: '',
  worktree: '/w', repoRoot: '/r', profile: '/p', sessionId: null, briefing: 'brief', briefingFile: null, callboardBin: '/cb/bin/callboard', callboardHome: '/h', tmpDir: '/t',
};

test("a session's own callboard commands get the server named in Callboard's environment, and lose a stray one otherwise", (t) => {
  withEnv(t, { CALLBOARD_TMUX_SERVER: 'cb-test-x' });
  const on = buildLaunch(spec);
  assert.equal(on.env['CALLBOARD_TMUX_SERVER'], 'cb-test-x');
  assert.ok(!on.unset.includes('CALLBOARD_TMUX_SERVER'));
  withEnv(t, { CALLBOARD_TMUX_SERVER: undefined });
  const off = buildLaunch(spec);
  assert.equal(off.env['CALLBOARD_TMUX_SERVER'], undefined);
  assert.ok(off.unset.includes('CALLBOARD_TMUX_SERVER'), 'read from the setting in the home instead');
});

test('an adapter on a named server launches, inspects, and kills there, and nothing reaches the default server', (t) => {
  if (noSockets(t)) return;
  const server = `cb-test-unit-${process.pid}`;
  t.after(() => killServer(server));
  const dir = tempDir(t);
  const ref = `cbunit-${process.pid}-author-L1`;
  const a = new TmuxAdapter(server);
  a.launch(ref, 1, { argv: ['sleep', '300'], env: {}, unset: [], cwd: dir });
  const on = (args: string[]) => spawnSync('tmux', ['-L', server, ...args], { encoding: 'utf8' });
  assert.match(on(['list-sessions', '-F', '#{session_name}']).stdout, new RegExp(`^${ref}$`, 'm'));
  const dflt = spawnSync('tmux', ['list-sessions', '-F', '#{session_name}'], { encoding: 'utf8' }).stdout ?? '';
  assert.doesNotMatch(dflt, new RegExp(ref), 'not on the default server');
  assert.equal(a.inspect(ref)?.launchId, 1);
  assert.ok(a.sessions().has(ref));
  // Another session keeps the server running: tmux 3.6 then answers a gone session with empty fields, not an error.
  const other = `cbunit-${process.pid}-reviewer-L2`;
  a.launch(other, 2, { argv: ['sleep', '300'], env: {}, unset: [], cwd: dir });
  a.kill(ref);
  assert.equal(a.inspect(ref), null, 'a session that is gone is not reported, whatever else runs on the server');
  assert.equal(a.inspect(other)?.launchId, 2);
  a.kill(other);
  assert.equal(a.inspect(other), null);
});

test('a launch command of TMUX_COMMAND_MAX bytes starts, and one byte more is what tmux refuses', (t) => {
  if (noSockets(t)) return;
  // Each argument counts with its NUL; measured on tmux 3.6, 16,384 bytes less 20 for the message header and argument count.
  assert.equal(TMUX_COMMAND_MAX, 16_364);
  assert.equal(commandBytes(['respawn-pane', '-k']), 13 + 3);
  const server = `cb-test-unit-limit-${process.pid}`;
  t.after(() => killServer(server));
  const dir = tempDir(t);
  const a = new TmuxAdapter(server);
  const sized = (ref: string, bytes: number) => {
    const cmd = { argv: ['true', ''], env: {}, unset: [], cwd: dir };
    cmd.argv[1] = 'x'.repeat(bytes - commandBytes(respawnArgs(ref, cmd)));
    assert.equal(commandBytes(respawnArgs(ref, cmd)), bytes);
    return cmd;
  };
  const fits = sized(`cbunit-${process.pid}-author-L1`, TMUX_COMMAND_MAX);
  assert.equal(a.commandProblem(`cbunit-${process.pid}-author-L1`, fits), null);
  a.launch(`cbunit-${process.pid}-author-L1`, 1, fits);
  const over = sized(`cbunit-${process.pid}-author-L2`, TMUX_COMMAND_MAX + 1);
  assert.match(a.commandProblem(`cbunit-${process.pid}-author-L2`, over) ?? '', new RegExp(`is ${TMUX_COMMAND_MAX + 1} bytes, and tmux takes at most ${TMUX_COMMAND_MAX}`));
  // Asked anyway, tmux refuses it: the bound is tmux's own, not a guess.
  assert.throws(() => a.launch(`cbunit-${process.pid}-author-L2`, 2, over), /tmux respawn-pane: (failed to send command|command too long)/);
});
