// Tasks that wait their turn, through the CLI: a task added with no roles is
// queued, a planned task that has not started is planned, neither asks the
// developer anything, and a task added --after another is listed as [ready]
// once that task closes. Nothing here starts a session.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { basicInitiative, rows, setup, type Env } from './helpers.ts';

const envs: Env[] = [];
after(() => envs.forEach((e) => e.cleanup()));

/** The status block of one task: from its ▸ line to the next task or initiative. */
function block(status: string, task: string): string {
  const at = status.indexOf(`▸ ${task} `);
  assert.ok(at >= 0, `status shows ${task}:\n${status}`);
  const rest = status.slice(at + 1);
  const end = rest.search(/\n {2}▸ |\n\n/);
  return `▸${end < 0 ? rest : rest.slice(0, end)}`;
}

test('a queued task, then one queued after it: no hold, no attention item, until the first closes and the second is [ready]', () => {
  const e = setup();
  envs.push(e);
  const first = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('tick');
  // Reported: "Next: nobody, waiting on Yao (missing-role)" and [hold-missing-role].
  let st = block(e.cb('status'), first);
  assert.match(st, /\n {4}Stage {3}queued\n/);
  assert.match(st, /\n {4}Next {4}nobody yet: the task is queued, with no roles planned\n/);
  assert.match(st, /\n {4}Start {3}when you choose: callboard plan demo\.1, then callboard start demo\.1/);
  assert.doesNotMatch(st, /waiting on Yao|missing-role|no participants assigned/);
  assert.equal(e.cb('attention').trim(), 'Nothing needs your attention.');
  assert.equal(rows(e, 'SELECT 1 FROM predictions').length, 0, 'a task that has not started has no turn to predict');

  // A second task changes the same files, so it waits for the first.
  const added = e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/next', '--title', 'Next task', '--after', first);
  assert.match(added, /demo\.2 is queued after demo\.1; attention lists it as \[ready\] once that task closes or merges/);
  st = block(e.cb('status'), 'demo.2');
  assert.match(st, /Stage {3}queued after demo\.1\n/);
  assert.match(st, /Start {3}waits for demo\.1 to close or merge; attention then lists it as \[ready\]\. To start it sooner: callboard plan demo\.2, then callboard start demo\.2/);

  // Planned, never started: not "the author is working".
  e.cb('plan', 'demo.2', '--template', 'fakepair');
  e.cb('tick');
  st = block(e.cb('status'), 'demo.2');
  assert.match(st, /Stage {3}planned after demo\.1, not started\n/);
  assert.match(st, /Next {4}nobody yet: the task is planned, not started\n/);
  assert.match(st, /author {3}fake-author .* planned\/unknown, seen never\n {13}planned, not started\n/);
  assert.doesNotMatch(st, /is working|waiting on Yao/);
  assert.equal(e.cb('attention').trim(), 'Nothing needs your attention.');

  // The first task closes: the second can start now, and that needs the developer.
  e.cb('close', first, '--abandon', '--reason', 'superseded');
  e.cb('tick');
  const att = e.cb('attention');
  assert.match(att, /1\. \[ready\] Initiative demo · demo\.2/);
  assert.match(att, /Task demo\.2 "Next task" can start now: demo\.1 closed as abandoned\. It is planned, not started; Callboard does not start it by itself\.\n {3}→ callboard start demo\.2/);
  st = block(e.cb('status'), 'demo.2');
  assert.match(st, /Stage {3}planned after demo\.1 \(closed as abandoned\), not started\n/);
  assert.match(st, /Start {3}ready: callboard start demo\.2/);
  assert.equal(e.sessions().length, 0, 'Callboard started nothing by itself');
});

test('task after sets and clears what a task waits for, and refuses a loop', () => {
  const e = setup();
  envs.push(e);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/b');
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/c', '--after', 'demo.2');
  assert.match(e.cb('task', 'after', 'demo.2', 'demo.1'), /^demo\.2 waits for demo\.1$/m);
  assert.match(e.cb('task', 'after', 'demo.2', 'demo.1'), /already waits for demo\.1/);
  const loop = e.cbRaw({}, 'task', 'after', 'demo.1', 'demo.3');
  assert.notEqual(loop.status, 0);
  assert.match(loop.out, /demo\.3 already waits for demo\.1, so demo\.1 waiting for demo\.3 would leave both waiting forever/);
  assert.match(e.cbRaw({}, 'task', 'after', 'demo.1', 'demo.1').out, /cannot wait for itself/);
  assert.match(e.cbRaw({}, 'task', 'after', 'demo.1', 'demo.9').out, /no task demo\.9/);
  assert.match(e.cbRaw({}, 'task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/d', '--after', 'demo.9').out, /--after: no task demo\.9/);
  assert.match(block(e.cb('status'), 'demo.3'), /Stage {3}queued after demo\.2\n/);

  // Cleared, a waiting task raises no [ready]: it starts when the developer chooses.
  assert.match(e.cb('task', 'after', 'demo.3', '--clear', 'demo.2'), /demo\.3 no longer waits for demo\.2/);
  assert.match(e.cb('task', 'after', 'demo.2', '--clear'), /demo\.2 no longer waits for demo\.1/);
  assert.match(e.cb('task', 'after', 'demo.2', '--clear'), /demo\.2 waits for no task/);
  assert.match(block(e.cb('status'), 'demo.3'), /Stage {3}queued\n/);
  e.cb('close', 'demo.1', '--abandon', '--reason', 'x');
  assert.equal(e.cb('attention').trim(), 'Nothing needs your attention.');
});
