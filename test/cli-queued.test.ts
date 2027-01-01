// Tasks that wait their turn, through the CLI: a task added with no roles is
// queued, a planned task that has not started is planned, neither asks the
// developer for a decision, a task with nothing to wait for is [ready] at
// once, and a task added --after another is listed as [ready] once that task
// closes. Nothing here starts a session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { basicInitiative, rows, setup } from './helpers.ts';

/** The status block of one task: from its ▸ line to the next task or initiative, without the line that joins a stack. */
function block(status: string, task: string): string {
  const at = status.indexOf(`▸ ${task} `);
  assert.ok(at >= 0, `status shows ${task}:\n${status}`);
  const rest = status.slice(at + 1);
  const end = rest.search(/\n {2}(?:[┌├└] )?▸ |\n\n/);
  const lines = `▸${end < 0 ? rest : rest.slice(0, end)}`;
  return /[┌├└] $/.test(status.slice(0, at)) ? lines.replace(/\n {2}[│ ] /g, '\n  ') : lines;
}

test('a queued task, then one queued after it: no hold; the first is [ready] at once, the second once the first closes', (t) => {
  const e = setup(t);
  const first = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('tick');
  // Reported: "Next: nobody, waiting on Yao (missing-role)" and [hold-missing-role].
  let st = block(e.cb('status'), first);
  assert.match(st, /\n {4}Stage {3}queued, ready\n/);
  assert.match(st, /\n {4}Next {4}nobody yet: the task is queued, with no roles planned\n/);
  assert.match(st, /\n {4}Start {3}ready: callboard plan demo\.1, then callboard start demo\.1/);
  assert.doesNotMatch(st, /waiting on the developer|missing-role|no participants assigned/);
  // It waits for nothing, so it is [ready], and nothing else.
  let att = e.cb('attention');
  assert.match(att, /^1\. \[ready\] Initiative demo · demo\.1 [^·\n]+ · .*\n {3}Task demo\.1 "Task of demo" can start now: nothing to wait for\. It is queued, with no roles planned; Callboard does not start it by itself\.\n {3}→ callboard plan demo\.1\n {5}then callboard start demo\.1/m);
  assert.doesNotMatch(att, /^2\. /m);
  assert.equal(rows(e, 'SELECT 1 FROM predictions').length, 0, 'a task that has not started has no turn to predict');

  // A second task changes the same files, so it waits for the first.
  const added = e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/next', '--title', 'Next task', '--after', first);
  assert.match(added, /demo\.2 is queued after demo\.1; it is \[ready\] once that task closes or merges/);
  st = block(e.cb('status'), 'demo.2');
  assert.match(st, /Stage {3}queued after demo\.1\n/);
  assert.match(st, /Start {3}waits for demo\.1 to close or merge; it is then \[ready\]\. To start it sooner: callboard plan demo\.2, then callboard start demo\.2/);

  // Planned, never started: not "the author is working".
  e.cb('plan', 'demo.2', '--template', 'fakepair');
  e.cb('tick');
  st = block(e.cb('status'), 'demo.2');
  assert.match(st, /Stage {3}planned after demo\.1, not started\n/);
  assert.match(st, /Next {4}nobody yet: the task is planned, not started\n/);
  assert.match(st, /author {3}fake-author .* planned\/unknown, seen never\n {13}planned, not started\n/);
  assert.doesNotMatch(st, /is working|waiting on the developer/);
  assert.doesNotMatch(e.cb('attention'), /demo\.2/);

  // The first task closes: the second can start now, and that needs the developer.
  e.cb('close', first, '--abandon', '--reason', 'superseded');
  e.cb('tick');
  att = e.cb('attention');
  assert.match(att, /1\. \[ready\] Initiative demo · demo\.2/);
  assert.match(att, /Task demo\.2 "Next task" can start now: demo\.1 closed as abandoned\. It is planned, not started; Callboard does not start it by itself\.\n {3}→ callboard start demo\.2/);
  st = block(e.cb('status'), 'demo.2');
  assert.match(st, /Stage {3}planned after demo\.1 \(closed as abandoned\), ready, not started\n/);
  assert.match(st, /Start {3}ready: callboard start demo\.2/);
  assert.equal(e.sessions().length, 0, 'Callboard started nothing by itself');
});

test('task after sets and clears what a task waits for, and refuses a loop', (t) => {
  const e = setup(t);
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

  assert.doesNotMatch(e.cb('attention'), /demo\.3/);

  // Cleared, a task waits for nothing, so it is [ready] at once.
  assert.match(e.cb('task', 'after', 'demo.3', '--clear', 'demo.2'), /demo\.3 no longer waits for demo\.2/);
  assert.match(e.cb('task', 'after', 'demo.2', '--clear'), /demo\.2 no longer waits for demo\.1/);
  assert.match(e.cb('task', 'after', 'demo.2', '--clear'), /demo\.2 waits for no task/);
  assert.match(block(e.cb('status'), 'demo.3'), /Stage {3}queued, ready\n/);
  e.cb('close', 'demo.1', '--abandon', '--reason', 'x');
  const att = e.cb('attention');
  assert.deepEqual([...att.matchAll(/\[ready\] Initiative demo · (demo\.\d)/g)].map((m) => m[1]), ['demo.2', 'demo.3']);
});

test('a queued task whose launch waits for memory has started: [waiting: memory], never "planned, not started" or [ready]', (t) => {
  const e = setup(t);
  const first = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/next', '--title', 'Next task', '--after', first);
  e.cb('plan', 'demo.2', '--template', 'fakepair');
  e.memory({ available: 1.5 });

  // Started before demo.1 closed: the gate holds the launch, and the note still says demo.1 is open.
  const out = e.cb('start', 'demo.2');
  assert.match(out, /demo\.2\.author: waiting: 1\.5 GiB of memory is available/);
  assert.match(out, /note: demo\.2 was waiting for demo\.1, which is still open/);
  assert.equal(e.sessions().length, 0, 'nothing started');

  const check = (when: string) => {
    e.cb('tick');
    const st = block(e.cb('status'), 'demo.2');
    assert.doesNotMatch(st, /planned, not started|Stage {3}planned|Start {3}|nobody yet/, `${when}: the task has started:\n${st}`);
    assert.match(st, /author {3}fake-author .* · waiting to start since (?:\d{4}-\d\d-\d\d )?\d\d:\d\d: 1\.5 GiB/, when);
    assert.match(st, /\n {13}waiting to start: 1\.5 GiB of memory is available/, `${when}: what the author waits for`);
    const att = e.cb('attention');
    assert.match(att, /\[waiting: memory\] Initiative demo · demo\.2/, when);
    assert.doesNotMatch(att, /\[ready\] Initiative demo · demo\.2/, `${when}: [ready] and [waiting: memory] never both appear for one task`);
  };
  check('demo.1 open');
  e.cb('close', first, '--abandon', '--reason', 'superseded');
  check('demo.1 closed');
  assert.equal(e.sessions().length, 0, 'still waiting for memory');
});

test('start on a task with no roles planned refuses, naming the command to run first, for the developer and a delegate alike; a closed one says it is closed (I475)', (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('delegate', 'add', 'claude-lead', '--what', 'ready', '--initiative', 'demo');
  for (const more of [[], ['--role', 'author'], ['--as', 'claude-lead']]) {
    const r = e.cbRaw({}, 'start', task, ...more);
    assert.equal(r.status, 2, `start ${more.join(' ')}: ${r.out}`);
    assert.match(r.out, /demo\.1 has no roles planned, so nothing was started\. First run: callboard plan demo\.1\n/);
  }
  assert.equal(rows(e, 'SELECT 1 FROM participants').length, 0, 'it plans nothing by itself');
  e.cb('close', task, '--abandon', '--reason', 'x');
  assert.match(e.cbRaw({}, 'start', task).out, /refused: task demo\.1 is closed/);
});
