// A tmux server that stops answering under a running session: the watcher's
// passes still end, attention says so, no session is taken for gone, and
// what waited goes to the session once, when tmux answers again. And a
// server whose socket file is gone while it runs: no second agent starts
// in the worktree where the first still works, until the server has exited.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renameSync, rmSync } from 'node:fs';
import { advance, agentDid, basicInitiative, rows, setup, waitFor } from './helpers.ts';
import { serverSocket } from './tmux-server.ts';

test('a stopped tmux server shows in attention, ends and fails nothing, and the prompt that waited is delivered once it goes on', async (t) => {
  const e = setup(t);
  e.env['CALLBOARD_TMUX_TIMEOUT_MS'] = '1500';
  const prof = e.profile('acme', {
    worker: [
      { match: 'You are the worker', do: [{ ask: 'Which table?' }] },
      { match: 'The progress one', do: [{ done: 'Surveyed the progress table.\n' }] },
    ],
  });
  basicInitiative(e, { profileDir: prof, delivery: 'on' });
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'chore/survey', '--title', 'Survey', '--brief', 'Survey a table.');
  e.cb('template', 'set', 'fakesolo', '--worker', 'fake');
  e.cb('plan', 'demo.2', '--template', 'fakesolo');
  e.cb('start', 'demo.2');
  const worker = () => rows<{ status: string; state: string; adapter_ref: string }>(e, "SELECT status, state, adapter_ref FROM participants WHERE id = 'demo.2.worker'")[0]!;
  await e.tickUntil('the question asked and the worker idle', () => rows(e, 'SELECT 1 FROM questions').length === 1 && agentDid(prof, 'turn-end') === 1 && worker().state === 'idle');
  const before = worker();

  const pid = Number(e.tmux('display-message', '-p', '#{pid}'));
  assert.ok(pid > 0);
  const go = () => {
    try {
      process.kill(pid, 'SIGCONT');
    } catch { /* it has exited */ }
  };
  // Before the cleanup, which asks this server to end.
  e.stopFirst(go);
  process.kill(pid, 'SIGSTOP');
  e.cb('answer', 'Q1', 'The progress one');
  e.cb('tick');
  e.cb('tick');
  const att = e.cb('attention');
  assert.match(att, /^Something looks wrong \(1\)\n1\. \[tmux\]/, att);
  assert.match(att, new RegExp(`tmux -L ${e.server} list-sessions`));
  assert.deepEqual(worker(), before, 'still running, as the last answered pass saw it');
  assert.deepEqual(rows<{ status: string }>(e, 'SELECT status FROM launches').map((r) => r.status), ['confirmed']);
  const answer = () => rows<{ status: string; hold_reason: string | null }>(e, "SELECT status, hold_reason FROM handoffs WHERE kind = 'answer'")[0]!;
  assert.deepEqual({ ...answer() }, { status: 'pending', hold_reason: 'waiting: tmux is not answering' });

  // Each command has an adapter of its own, so none waits out the pause after a timeout.
  go();
  await e.tickUntil('the answer delivered and the report in', () => rows(e, 'SELECT 1 FROM reports').length === 1);
  assert.equal(answer().status, 'sent');
  await waitFor('the worker to end its turn', () => agentDid(prof, 'turn-end') === 2, { env: e });
  assert.equal(agentDid(prof, 'prompt', { detail: /handoff H/ }), 1, 'typed once');
  assert.doesNotMatch(e.cb('attention'), /\[tmux\]/);
  assert.equal(e.sessions().length, 1);
});

test('while a running server cannot be reached no session is taken for ended and none is started; once it has exited, resume starts one', async (t) => {
  const e = setup(t);
  const prof = e.profile('acme', { worker: [{ match: 'You are the worker', do: [] }] });
  basicInitiative(e, { profileDir: prof, delivery: 'on' });
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'chore/survey', '--title', 'Survey', '--brief', 'Survey a table.');
  e.cb('template', 'set', 'fakesolo', '--worker', 'fake');
  e.cb('plan', 'demo.2', '--template', 'fakesolo');
  e.cb('start', 'demo.2');
  const worker = () => rows<{ status: string; state: string; adapter_ref: string }>(e, "SELECT status, state, adapter_ref FROM participants WHERE id = 'demo.2.worker'")[0]!;
  await e.tickUntil('the worker idle', () => agentDid(prof, 'turn-end') === 1 && worker().state === 'idle');
  const before = worker();
  const launches = () => rows(e, 'SELECT 1 FROM launches').length;

  const pid = Number(e.tmux('display-message', '-p', '#{pid}'));
  const agent = Number(e.tmux('display-message', '-p', '-t', `=${before.adapter_ref}:`, '#{pane_pid}'));
  assert.ok(pid > 0 && agent > 0);
  const alive = (p: number) => {
    try {
      process.kill(p, 0);
      return true;
    } catch {
      return false;
    }
  };
  // The cleanup reaches a server by its socket, so not this one.
  e.stopFirst(() => {
    if (alive(pid)) process.kill(pid, 'SIGKILL');
  });
  const socket = serverSocket(e.server);
  renameSync(socket, `${socket}.moved`);
  // Never put back: the path is then the second server's, by which the cleanup reaches it.
  e.stopFirst(() => rmSync(`${socket}.moved`, { force: true }));

  e.cb('tick');
  advance(e, 5 * 60_000);
  e.cb('tick');
  assert.ok(alive(agent), 'the agent works on');
  assert.deepEqual(worker(), before, 'still running, as the last answered pass saw it');
  const att = e.cb('attention');
  assert.match(att, /^Something looks wrong \(1\)\n1\. \[tmux\]/, att);
  assert.doesNotMatch(att, /\[session-ended\]|\[parked\]/);
  e.cbRaw({}, 'resume', 'demo.2');
  e.cbRaw({}, 'retry', 'demo.2.worker');
  assert.equal(launches(), 1, 'no second agent');

  // The developer starts tmux to look: a new server takes the path, and answers without the session.
  e.tmux('new-session', '-d', '-s', 'look', 'cat');
  e.cb('tick');
  assert.deepEqual(worker(), before);
  assert.match(e.cb('attention'), /\[tmux\]/);

  // The old server exits, as at a reboot, and its session with it.
  process.kill(pid, 'SIGKILL');
  await waitFor('the server and its agent to exit', () => !alive(pid) && !alive(agent), { env: e });
  e.cb('tick');
  assert.equal(worker().status, 'offline');
  assert.doesNotMatch(e.cb('attention'), /\[tmux\]/);
  advance(e, 5 * 60_000);
  e.cb('tick');
  e.cb('resume', 'demo.2');
  await e.tickUntil('the fresh worker idle', () => worker().status === 'running' && worker().state === 'idle' && agentDid(prof, 'turn-end') === 2);
  assert.equal(launches(), 2);
});
