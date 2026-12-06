// The fake agent's own behavior where the end-to-end tests do not pin it:
// what it reads once /exit starts its shutdown. It runs on a pipe, not in
// tmux, with every hook dropped, so it starts no Callboard process.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, agentDid, openGate, tempDir, waitFor } from './helpers.ts';
import { withStdio } from '../src/stdio.ts';

/** Starts the fake agent with no prompt (its role is then "unknown"), its hooks dropped, once it has started. */
async function fakeAgent(dir: string, files: Record<string, string> = {}) {
  const profile = join(dir, 'profile');
  mkdirSync(profile);
  writeFileSync(join(profile, 'unknown.drop'), 'SessionStart,UserPromptSubmit,Stop,SessionEnd,Notification,transcript');
  for (const [name, text] of Object.entries(files)) writeFileSync(join(profile, name), text);
  const env = withStdio({ ...process.env, FAKE_PROFILE: profile, TMPDIR: dir });
  delete env['TMUX_PANE'];
  const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'test', 'fake-agent.ts')], { cwd: dir, env, stdio: ['pipe', 'ignore', 'inherit'] });
  const exited = once(p, 'exit') as Promise<[number | null, string | null]>;
  await waitFor('the fake agent to start', () => agentDid(profile, 'started'));
  return { p, profile, exited };
}

test('input in the same read as /exit goes unread: it starts no turn', async (t) => {
  const { p, profile, exited } = await fakeAgent(tempDir(t));
  p.stdin.write('/exit\rhello\r');
  assert.deepEqual(await exited, [0, null]);
  assert.equal(agentDid(profile, 'exited'), 1);
  assert.equal(agentDid(profile, 'prompt'), 0, 'the line after /exit started a turn');
});

test('input typed while /exit waits on its gate goes unread', async (t) => {
  const { p, profile, exited } = await fakeAgent(tempDir(t), { 'unknown.exit-gate': 'exit' });
  p.stdin.write('/exit\r');
  await waitFor('the agent to wait on its exit gate', () => agentDid(profile, 'waiting', { detail: 'exit' }));
  p.stdin.write('hello\r');
  openGate(profile, 'exit');
  assert.deepEqual(await exited, [0, null]);
  assert.equal(agentDid(profile, 'prompt'), 0, 'the line typed during shutdown started a turn');
});
