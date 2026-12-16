// A message between two tasks' sessions, through the developer, end to end:
// demo.1's author sends one to demo.2's author with callboard message send;
// the developer delivers it, and Callboard types it into demo.2's author's
// session and tells demo.1's author; the developer declines the next one, and
// demo.1's author is told why.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentDid, basicInitiative, rows, setup } from './helpers.ts';

const FIRST = 'I rewrote feat/demo onto main; rebase feat/two onto its new head before you submit.';
const SECOND = 'Also: the config file moved to etc/.';

test('Deliver types a message into the other task\'s session and tells the sender; Decline tells the sender why', async (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {
    author: [
      { match: 'You are the author on Callboard task demo\\.1', do: [{ cb: ['message', 'send', '--task', 'demo.1', '--to', 'demo.2.author', FIRST] }] },
      { match: 'The developer delivered your message X1', do: [{ cb: ['message', 'send', '--task', 'demo.1', '--to', 'demo.2.author', SECOND] }] },
    ],
  });
  basicInitiative(e, { profileDir: prof });
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/two', '--title', 'Two', '--brief', 'Build on feat/demo.');
  for (const task of ['demo.1', 'demo.2']) e.cb('plan', task, '--template', 'fakepair');
  e.cb('delivery', 'on', 'demo');
  e.cb('start', 'demo.2', '--role', 'author');
  e.cb('start', 'demo.1', '--role', 'author');

  const message = (id: number) => rows<{ status: string; handoff_id: number | null; outcome_handoff: number | null }>(e, 'SELECT * FROM messages WHERE id = ?', id)[0];
  const state = (p: string) => rows<{ state: string }>(e, 'SELECT state FROM participants WHERE id = ?', p)[0]?.state;
  await e.tickUntil('X1 recorded and both authors idle', () => message(1)?.status === 'open' && state('demo.1.author') === 'idle' && state('demo.2.author') === 'idle');
  assert.match(e.cb('attention'), /\[message\] Initiative demo · demo\.1[\s\S]*X1 from fake-author \(author on demo\.1\) to demo\.2\.author/);

  // Deliver: typed into demo.2's author's session at once.
  assert.match(e.cb('message', 'deliver', 'X1'), /X1 typed into demo\.2\.author \(fake-author\)/);
  const h = message(1)!.handoff_id!;
  await e.tickUntil('demo.2\'s author to submit the message', () => agentDid(prof, 'prompt', { detail: `[callboard handoff H${h}]` }) === 1);
  const [typed] = rows<{ prompt: string; to_participant: string }>(e, 'SELECT prompt, to_participant FROM handoffs WHERE id = ?', h);
  assert.equal(typed!.to_participant, 'demo.2.author');
  assert.match(typed!.prompt, /A message from fake-author, the author on task demo\.1, relayed by the developer \(X1\):\n\nI rewrote feat\/demo onto main/);

  // The sender is told, and its script sends X2.
  await e.tickUntil('X2 recorded after demo.1\'s author is told X1 was delivered', () => message(2)?.status === 'open');
  const o1 = message(1)!.outcome_handoff!;
  assert.equal(agentDid(prof, 'prompt', { detail: `[callboard handoff H${o1}]` }), 1);

  // Decline, with a reason: the sender is told why.
  assert.match(e.cb('message', 'decline', 'X2', '--reason', 'Not needed: the move is in the brief.'), /X2 declined/);
  const o2 = message(2)!.outcome_handoff!;
  await e.tickUntil('demo.1\'s author to submit the decline', () => agentDid(prof, 'prompt', { detail: `[callboard handoff H${o2}]` }) === 1);
  const [declined] = rows<{ prompt: string }>(e, 'SELECT prompt FROM handoffs WHERE id = ?', o2);
  assert.match(declined!.prompt, /The developer declined your message X2 to demo\.2\.author\.\nTheir reason: Not needed: the move is in the brief\./);
  // demo.2's author never got X2.
  assert.equal(agentDid(prof, 'prompt', { role: 'author', detail: /^\[callboard handoff/ }), 3, 'X1, and the two outcomes');
});
