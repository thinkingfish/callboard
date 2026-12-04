// Delegations that start a session: a delegate plans and starts a task that
// is [ready], and the developer starts a held one. The rest of delegation,
// with no session, is in test/cli-delegation.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { basicInitiative, rows, setup } from './helpers.ts';

test('a task added with nothing to wait for is [ready] at once, so a delegate plans and starts it; a held one stays the developer\'s until released', async (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('delegate', 'add', 'claude-lead', '--what', 'ready', '--initiative', 'demo');
  // demo.1 was added with no --after and no --hold: ready, and the delegate's.
  assert.match(e.cb('status'), /demo\.1[\s\S]*Stage {3}queued, ready\n/);
  assert.match(e.cb('delegated'), /\[ready\] Initiative demo · demo\.1 [^·\n]+ · [\s\S]*callboard plan demo\.1 --as claude-lead, then callboard start demo\.1 --as claude-lead/);

  // demo.2 is added held: no [ready], and plan and start under the delegation are refused, naming the hold.
  assert.match(e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/held', '--title', 'Held', '--brief', 'Later.', '--hold'),
    /demo\.2 is queued and held: it is not \[ready\], and no delegate starts it, until you release it with callboard task unhold demo\.2/);
  assert.match(e.cb('status'), /demo\.2[\s\S]*Stage {3}queued, held\n/);
  assert.doesNotMatch(e.cb('attention'), /demo\.2/);
  for (const cmd of ['plan', 'start']) {
    const r = e.cbRaw({}, cmd, 'demo.2', '--as', 'claude-lead');
    assert.equal(r.status, 2, r.out);
    assert.match(r.out, new RegExp(`${cmd}: demo\\.2 is held: the developer holds it back until releasing it with callboard task unhold demo\\.2`));
  }
  // Holding is the developer's, not a delegate's.
  assert.equal(e.cbRaw({}, 'task', 'unhold', 'demo.2', '--as', 'claude-lead').status, 2);
  assert.equal(rows(e, "SELECT 1 FROM participants WHERE task_id = 'demo.2'").length, 0);

  // The delegate plans and starts demo.1, which waits for nothing.
  e.cb('plan', 'demo.1', '--template', 'fakepair', '--as', 'claude-lead');
  assert.match(e.cb('start', 'demo.1', '--as', 'claude-lead'), /demo\.1\.author: started/);
  assert.match(e.cb('log', 'demo.1'), /start of demo\.1 \(.*\) by claude-lead under delegation \(ready\)/);
  await e.tickUntil('demo.1 running', () => rows(e, "SELECT 1 FROM participants WHERE task_id = 'demo.1' AND status = 'running'").length === 2);

  // Released, demo.2 is [ready] and the delegate's.
  assert.match(e.cb('task', 'unhold', 'demo.2'), /demo\.2 is released and \[ready\]/);
  assert.match(e.cb('delegated'), /\[ready\] Initiative demo · demo\.2/);
  e.cb('plan', 'demo.2', '--template', 'fakepair', '--as', 'claude-lead');
  assert.match(e.cb('log', 'demo.2'), /plan of demo\.2 .* by claude-lead under delegation \(ready\)/);
  assert.match(e.cb('log', 'demo.2'), /task-hold\s+demo\.2 released by the developer/);
});

test('the developer may start a held task, which ends the hold; a hold is refused once the task has started', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  assert.match(e.cb('task', 'hold', 'demo.1'), /demo\.1 is held/);
  e.cb('plan', 'demo.1', '--template', 'fakepair');
  const out = e.cb('start', 'demo.1');
  assert.match(out, /demo\.1\.author: started/);
  assert.match(out, /note: demo\.1 was held; starting it released the hold/);
  assert.equal(rows<{ held_at: string | null }>(e, "SELECT held_at FROM tasks WHERE id = 'demo.1'")[0]!.held_at, null);
  const r = e.cbRaw({}, 'task', 'hold', 'demo.1');
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /demo\.1 cannot be held: demo\.1\.\w+ has started/);
});
