// The fake agent's own behavior where the end-to-end tests do not pin it:
// what it reads once /exit starts its shutdown. It runs with a FIFO for its
// input, not in tmux, with every hook dropped, so it starts no Callboard
// process. Not Node's pipe: that is a socket pair, which a Node child in
// Codex's sandbox cannot read (src/stdio.cjs).
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, mkdirSync, openSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, agentDid, openGate, tempDir, waitFor } from './helpers.ts';
import { withStdio } from '../src/stdio.ts';
import { spawnSync } from '../src/spawn.ts';

/** Starts the fake agent with no prompt (its role is then "unknown"), its hooks dropped, once it has started. */
async function fakeAgent(t: TestContext, files: Record<string, string> = {}) {
  const dir = tempDir(t);
  const profile = join(dir, 'profile');
  mkdirSync(profile);
  writeFileSync(join(profile, 'unknown.drop'), 'SessionStart,UserPromptSubmit,Stop,SessionEnd,Notification,transcript');
  for (const [name, text] of Object.entries(files)) writeFileSync(join(profile, name), text);
  const env = withStdio({ ...process.env, FAKE_PROFILE: profile, TMPDIR: dir });
  delete env['TMUX_PANE'];
  const fifo = join(dir, 'input');
  const made = spawnSync('mkfifo', [fifo], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  // Opened for reading and writing, so neither end waits for the other; the agent's end, and the test's own to write.
  const theirs = openSync(fifo, 'r+');
  const ours = openSync(fifo, 'w');
  const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'test', 'fake-agent.ts')], { cwd: dir, env, stdio: [theirs, 'ignore', 'inherit'] });
  closeSync(theirs);
  t.after(() => {
    p.kill('SIGKILL');
    closeSync(ours);
  });
  const exited = once(p, 'exit') as Promise<[number | null, string | null]>;
  /** Waits for a marker of the agent's, and fails at once if the agent exits first. */
  const did = (what: string, event: string, opts: { detail?: string } = {}) => waitFor(what, () => {
    if (agentDid(profile, event, opts)) return true;
    if (p.exitCode !== null || p.signalCode !== null) throw new Error(`the fake agent exited (${p.exitCode ?? p.signalCode}) before ${what}`);
    return false;
  });
  await did('it started', 'started');
  return { profile, exited, did, type: (text: string) => void writeSync(ours, text) };
}

test('input in the same read as /exit goes unread: it starts no turn', async (t) => {
  const { profile, exited, type } = await fakeAgent(t);
  type('/exit\rhello\r');
  assert.deepEqual(await exited, [0, null]);
  assert.equal(agentDid(profile, 'exited'), 1);
  assert.equal(agentDid(profile, 'prompt'), 0, 'the line after /exit started a turn');
});

test('input typed while /exit waits on its gate goes unread', async (t) => {
  const { profile, exited, did, type } = await fakeAgent(t, { 'unknown.exit-gate': 'exit' });
  type('/exit\r');
  await did('it waits on its exit gate', 'waiting', { detail: 'exit' });
  type('hello\r');
  openGate(profile, 'exit');
  assert.deepEqual(await exited, [0, null]);
  assert.equal(agentDid(profile, 'prompt'), 0, 'the line typed during shutdown started a turn');
});
