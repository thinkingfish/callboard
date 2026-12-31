// The workspace's writer end to end, with the fake harness: one session at a
// time takes its queue oldest first, starts a docs task from a docs idea
// under the ready delegation's rules, closes a request that needs nothing
// with a reason, keeps its notes, and ends when nothing waits. From its
// session, the developer's steps are refused, delegation or not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advance, agentDid, basicInitiative, openGate, rows, setup, waitFor, type Env } from './helpers.ts';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const READER = 'a new user who wants to install it';

/** Acme with a fake writer; the docs template runs on the fake harness too. */
function writerWorld(e: Env, writer: unknown[]): string {
  const prof = e.profile('acme', {
    author: [{ match: 'You are the author', do: [{ say: 'reading the brief' }] }],
    reviewer: [{ match: 'Review request', do: [{ say: 'reading' }] }],
  });
  writeFileSync(join(prof, 'writer.script.json'), JSON.stringify(writer));
  basicInitiative(e, { profileDir: prof });
  e.cb('template', 'set', 'docs', '--author', 'fake', '--reviewer', 'fake');
  e.cb('pref', 'set', '--workspace', 'acme', 'writer.harness', 'fake');
  return prof;
}

const writerLaunches = (e: Env) => rows<{ id: number; status: string; cause: string | null }>(e,
  "SELECT id, status, cause FROM launches WHERE participant_id = 'writer-acme.writer' ORDER BY id");
const input = (e: Env, n: number) => rows<{ status: string; reason: string | null; task_id: string | null; launch_id: number | null }>(e,
  'SELECT status, reason, task_id, launch_id FROM writer_inputs WHERE id = ?', n)[0];
const writerSessions = (e: Env) => e.sessions().filter((s) => s.includes('-writer-acme-writer-'));

test('one writer session at a time takes the queue oldest first: a docs task from an idea, a request closed with a reason, and it ends when idle', async (t) => {
  const e = setup(t);
  const prof = writerWorld(e, [
    { match: 'labeled docs \\(open', do: [
      { gate: 'idea' },
      { write: { file: '{brief-file}', text: '# Explain the setup\n\nSay how to install the app, step by step, against spec.md.\n' } },
      { cb: ['writer', 'task', '{input}', '--brief-file', '{brief-file}', '--repo', e.repo, '--reader', READER, '--track', `${e.repo}:spec.md`] },
      { cb: ['writer', 'remember', '--kind', 'readers', '--topic', 'new users', '--because', 'idea I1 asked for setup docs', 'New users read the setup guide first.'] },
    ] },
    { match: "the developer's request, in their words", do: [
      { cb: ['writer', 'close', '{input}', '--because', 'The watcher restarts itself; no doc tells anyone to restart it.'] },
    ] },
  ]);
  e.cb('idea', 'add', 'Explain the setup', '--workspace', 'acme', '--initiative', 'demo');
  e.cb('idea', 'label', 'I1', 'docs');

  // Off by default: nothing happens until the developer turns it on.
  e.cb('tick');
  assert.deepEqual(rows(e, 'SELECT id FROM writer_inputs'), []);
  e.cb('pref', 'set', '--workspace', 'acme', 'writer', 'on');

  await e.tickUntil('the writer at its gate on W1', () => agentDid(prof, 'waiting', { role: 'writer', detail: 'idea' }) > 0);
  assert.equal(input(e, 1)!.status, 'working');
  // The developer's request queues behind it, and no second session starts for it.
  assert.match(e.cb('writer', 'ask', '--workspace', 'acme', 'Say how to restart the watcher.'), /^W2 queued for the writer of acme, after 1 input ahead of it\./);
  e.cb('tick');
  e.cb('tick');
  assert.equal(writerSessions(e).length, 1, 'one writer session per workspace');
  assert.equal(writerLaunches(e).length, 1);
  assert.equal(input(e, 2)!.status, 'waiting');
  const status = e.cb('writer', 'status', '--workspace', 'acme');
  assert.match(status, /queue \(1 input waiting, oldest first;.*\n {4}W1 idea I1 "Explain the setup", .*: the writer is on it\n {4}W2 your request "Say how to restart the watcher\.", .*: waiting/);

  openGate(prof, 'idea');
  await e.tickUntil('W1 tasked', () => input(e, 1)!.status === 'tasked');
  const w1 = input(e, 1)!;
  assert.equal(w1.task_id, 'demo.2');
  const [task] = rows<{ template: string; idea: number; title: string; brief: string }>(e, "SELECT template, idea, title, brief FROM tasks WHERE id = 'demo.2'");
  assert.deepEqual({ ...task }, { template: 'docs', idea: 1, title: 'Explain the setup', brief: '# Explain the setup\n\nSay how to install the app, step by step, against spec.md.' });
  assert.deepEqual(rows<{ text: string }>(e, "SELECT text FROM readers WHERE task_id = 'demo.2'").map((r) => r.text), [READER]);
  assert.deepEqual(rows<{ paths: string }>(e, "SELECT paths FROM tracked WHERE task_id = 'demo.2'").map((r) => r.paths), ['spec.md']);
  // Started as a delegate with ready would start it, in the writer's name.
  await e.tickUntil('the docs task started', () => rows(e, "SELECT 1 FROM launches WHERE participant_id = 'demo.2.author'").length > 0);
  const [docsLaunch] = rows<{ requested_by: string; requested_agent: string }>(e, "SELECT requested_by, requested_agent FROM launches WHERE participant_id = 'demo.2.author'");
  assert.deepEqual({ ...docsLaunch }, { requested_by: 'delegate', requested_agent: 'fake-writer' });

  // W2 gets a fresh session once W1's turn ended (its notes are in); the first session ended for it.
  await e.tickUntil('W2 closed', () => input(e, 2)!.status === 'closed');
  assert.equal(input(e, 2)!.reason, 'The watcher restarts itself; no doc tells anyone to restart it.');
  const ls = writerLaunches(e);
  assert.equal(ls.length, 2);
  assert.equal(ls[0]!.status, 'ended');
  assert.match(ls[0]!.cause ?? '', /replaced by a fresh session for W2|idle: no input waits/);
  assert.equal(input(e, 2)!.launch_id, ls[1]!.id);

  // Nothing waits: the session ends.
  await e.tickUntil('the idle writer ended', () => writerLaunches(e)[1]!.status === 'ended');
  assert.equal(writerLaunches(e)[1]!.cause, 'idle: no input waits');
  await e.tickUntil('no writer session in tmux', () => writerSessions(e).length === 0);

  const after = e.cb('writer', 'status', '--workspace', 'acme');
  assert.match(after, /W1 idea I1 "Explain the setup", .*: started demo\.2 \(/);
  assert.match(after, /W2 your request "Say how to restart the watcher\.", .*: closed: The watcher restarts itself/);
  assert.match(after, /memory: 1 note, 1 change/);
  assert.match(e.cb('writer', 'memory', '--workspace', 'acme', '--log'), /N1 add \(W1\): readers \[new users\] New users read the setup guide first\.\n {4}because: idea I1 asked for setup docs/);
  // The writer's own initiative is not the developer's work: status --all leaves it out.
  assert.doesNotMatch(e.cb('status', '--all'), /writer-acme/);
});

test("from the writer's session, the developer's steps are refused, with a delegation too; its own reads and questions go through", async (t) => {
  const e = setup(t);
  const prof = writerWorld(e, [{ match: 'You are the writer', do: [{ gate: 'never' }] }]);
  e.cb('pref', 'set', '--workspace', 'acme', 'writer', 'on');
  e.cb('delegate', 'add', 'fake-writer', '--what', 'ready,converged', '--workspace', 'acme');
  e.cb('writer', 'ask', '--workspace', 'acme', 'Document the config.');
  await e.tickUntil('the writer at its gate', () => agentDid(prof, 'waiting', { role: 'writer', detail: 'never' }) > 0);
  e.cb('plan', 'demo.1', '--template', 'fakepair');
  const me = { CALLBOARD_PARTICIPANT: 'writer-acme.writer', CALLBOARD_TASK: 'writer-acme', CALLBOARD_LAUNCH: String(writerLaunches(e)[0]!.id) };
  const refused = (args: string[], why: RegExp) => {
    const r = e.cbRaw(me, ...args);
    assert.notEqual(r.status, 0, `${args.join(' ')} ran: ${r.out}`);
    assert.match(r.out, why, args.join(' '));
  };
  const DEV = /the writer holds no delegation/;
  refused(['start', 'demo.1'], DEV);
  refused(['plan', 'demo.1'], DEV);
  refused(['close', 'demo.1'], DEV);
  refused(['answer', 'Q1', 'yes'], DEV);
  refused(['verdict', 'demo.1', 'accept'], DEV);
  refused(['docs', 'helped', 'demo.1', 'yes'], DEV);
  refused(['writer', 'track', e.repo], DEV);
  refused(['writer', 'ask', 'more docs'], DEV);
  refused(['pr', '--task', 'writer-acme', '--url', 'https://github.com/acme/demo/pull/1'], /the writer sends no task signal but callboard ask/);
  refused(['submit', '--task', 'writer-acme', '--revision', 'HEAD'], /the writer sends no task signal but callboard ask/);

  // Its own reads, and its question to the developer, go through.
  assert.match(e.cbRaw(me, 'writer', 'status').out, /Writer for workspace acme/);
  const asked = e.cbRaw(me, 'ask', '--task', 'writer-acme', 'Should the config doc cover the defaults?');
  assert.equal(asked.status, 0, asked.out);
  await e.tickUntil('the question recorded', () => rows(e, "SELECT 1 FROM questions WHERE task_id = 'writer-acme' AND status = 'open'").length > 0);
  assert.match(e.cb('attention').replace(/\s+/g, ' '), /Q\d+ from the writer fake-writer for workspace acme, about the docs: Should the config doc cover the defaults\?/);

  // The writer's signals are its own: another session, and the developer, are refused them.
  const author = { CALLBOARD_PARTICIPANT: 'demo.1.author', CALLBOARD_TASK: 'demo.1', CALLBOARD_LAUNCH: '999' };
  const r = e.cbRaw(author, 'writer', 'close', 'W1', '--because', 'nothing');
  assert.notEqual(r.status, 0);
  assert.match(r.out, /only a workspace's writer sends this/);
  const dev = e.cbRaw({}, 'writer', 'close', 'W1', '--because', 'nothing');
  assert.notEqual(dev.status, 0);
  assert.match(dev.out, /only a workspace's writer runs this/);
  assert.equal(input(e, 1)!.status, 'working');
});

test('a session that exits at startup, as Codex does when the network is down, is started again by itself after a pause, and leaves no empty session', async (t) => {
  const e = setup(t);
  const prof = writerWorld(e, [{ match: "the developer's request, in their words", do: [{ cb: ['writer', 'close', '{input}', '--because', 'The guide covers it.'] }] }]);
  const fail = join(prof, 'writer.fail');
  writeFileSync(fail, 'Error: account/read failed: workspace routing discovery timed out');
  e.cb('pref', 'set', '--workspace', 'acme', 'writer', 'on');
  e.cb('writer', 'ask', '--workspace', 'acme', 'Document the config.');
  await e.tickUntil('the first start failed', () => writerLaunches(e)[0]?.status === 'failed' && input(e, 1)!.status !== 'working');
  assert.equal(input(e, 1)!.status, 'waiting');
  assert.match(input(e, 1)!.reason!, /^its session L\d+ failed to start: .*account\/read failed: workspace routing discovery timed out.*; Callboard tries again at /);
  assert.equal(writerSessions(e).length, 0, 'the failed session is cleared');
  assert.doesNotMatch(e.cb('attention'), /writer-failed/);

  // The network is back: the next start, once the pause is over, decides the input.
  rmSync(fail);
  advance(e, 5 * 60_000);
  await e.tickUntil('W1 closed', () => input(e, 1)!.status === 'closed');
  assert.equal(writerLaunches(e).length, 2);
});

test('a session slow to start, whose close was refused before its launch was confirmed, is told once it is confirmed late, and decides (I512)', async (t) => {
  const e = setup(t);
  const prof = writerWorld(e, [
    { match: "the developer's request, in their words", do: [{ cb: ['writer', 'close', 'W9', '--because', 'The guide covers it.'] }] },
    { match: 'Callboard refused the reason to close the input you sent', do: [{ cb: ['writer', 'close', 'W1', '--because', 'The guide covers it.'] }] },
  ]);
  // No sign that it started reaches Callboard until the hooks are let go.
  const held = join(prof, 'writer.hooks-held');
  writeFileSync(held, '');
  writeFileSync(join(prof, 'writer.drop'), 'transcript');
  e.cb('pref', 'set', '--workspace', 'acme', 'writer', 'on');
  e.cb('writer', 'ask', '--workspace', 'acme', 'Document the config.');
  e.cb('tick');
  await waitFor("the writer's first turn to end", () => agentDid(prof, 'turn-end', { role: 'writer' }), { env: e });
  const notice = () => rows<{ status: string }>(e, "SELECT status FROM handoffs WHERE kind = 'signal-rejected'")[0]?.status;
  await e.tickUntil('the refusal recorded', () => rows(e, 'SELECT 1 FROM rejected_signals').length > 0);
  assert.equal(notice(), 'pending');
  advance(e, 61_000);
  await e.tickUntil('the launch unconfirmed', () => writerLaunches(e)[0]!.status === 'unconfirmed');
  e.cb('tick');
  assert.equal(notice(), 'pending', 'the notice waits for the launch');

  rmSync(held);
  await e.tickUntil('W1 closed', () => input(e, 1)!.status === 'closed');
  assert.equal(notice(), 'sent');
  assert.equal(writerLaunches(e).length, 1, 'by the session that was refused');
});
