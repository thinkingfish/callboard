// A session that failed to start is started again by Callboard itself, after
// a pause that grows (src/startagain.ts). No tmux: a stub adapter whose
// harness exits at startup while the network is down.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { all, one, q, run, sessionsStarted, type LaunchRow } from '../src/store.ts';
import { reconcileLaunches } from '../src/engine.ts';
import { attention, delegatedText, statusText } from '../src/view.ts';
import { retryParticipant, startTask, startWaiting } from '../src/launch.ts';
import { closeTask } from '../src/close.ts';
import { parkTask, resumeTask } from '../src/park.ts';
import { waitOf } from '../src/gate.ts';
import { checkDelegated } from '../src/delegate.ts';
import type { Cleanup } from './helpers.ts';
import { stubWorld } from './stub-sessions.ts';

const MIN = 60_000;
const WHO = 'demo.1.worker';

/** The stub world with one solo task, planned. */
function world(t: Cleanup) {
  const w = stubWorld(t);
  run(w.db, "INSERT INTO tasks (id, initiative_id, repo, branch, title, created_at) VALUES ('demo.1', 'demo', ?, 'feat/one', 'A chore', ?)", w.repo, new Date(0).toISOString());
  run(w.db, `INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status) VALUES (?, 'demo.1', 'worker', 'fake', ?, 'fake-worker', ?, 'planned')`,
    WHO, join(w.repo, '.callboard-worktrees', 'worker'), w.profile);
  w.net.down = true;
  return {
    ...w,
    /** A watcher pass, as far as launches go. */
    pass: () => { reconcileLaunches(w.c); startWaiting(w.c); },
    launches: () => all<LaunchRow>(w.db, 'SELECT * FROM launches WHERE participant_id = ? ORDER BY id', WHO),
    failedItems: () => attention(w.c).filter((i) => i.kind === 'launch-failed'),
  };
}
type World = ReturnType<typeof world>;

test('a launch keeps where its session was found at once, before any pass: the watcher may look at another place (I385)', (t) => {
  const w = world(t);
  const a = w.c.adapter;
  let at: string | undefined;
  const launch = a.launch.bind(a);
  const status = a.status.bind(a);
  a.launch = (...args) => { at = '/there/tmux-1/default'; return launch(...args); };
  a.status = (ref) => (at ? { tag: 't', launchId: 1, alive: true, exitStatus: null, place: at } : status(ref));
  startTask(w.db, a, 'demo.1');
  assert.deepEqual(w.launches().map((l) => l.place), ['/there/tmux-1/default']);
  assert.deepEqual(sessionsStarted(w.db).map((s) => ({ ...s })), [{ ref: w.launches()[0]!.adapter_ref, place: '/there/tmux-1/default' }]);
  // One that has ended is looked for nowhere.
  run(w.db, "UPDATE participants SET status = 'offline'");
  assert.deepEqual(sessionsStarted(w.db), []);
});

const statuses = (w: World) => w.launches().map((l) => l.status);

test('a session that failed to start is started again after 5 minutes, 30 minutes, and 2 hours, and only then asks', (t) => {
  const w = world(t);
  startTask(w.db, w.c.adapter, 'demo.1', undefined, { by: { by: 'delegate', agent: 'claude-lead' } });
  w.pass();
  assert.deepEqual(statuses(w), ['failed']);
  assert.deepEqual(w.failedItems(), [], 'not while Callboard tries again');
  assert.match(statusText(w.c), /starts again by itself at (?:\d{4}-\d\d-\d\d )?\d\d:\d\d \(try 2 of 4\), or now with: callboard retry demo\.1\.worker/);
  assert.match(statusText(w.c), /waiting to start: L1 did not start: harness exited with status 1: Error: account\/read failed/);
  let n = 1;
  for (const pause of [5, 30, 120]) {
    w.advance(pause * MIN - 1000);
    w.pass();
    assert.equal(w.launches().length, n, `not before ${pause} minutes`);
    w.advance(1000);
    w.pass();
    n++;
    assert.equal(w.launches().length, n, `after ${pause} minutes`);
    assert.equal(w.panes.size, 1, 'the empty session the failed start left is gone');
    w.pass();
    assert.equal(w.launches().at(-1)!.status, 'failed');
  }
  assert.equal(waitOf(w.db, WHO), undefined, 'the fourth is the last');
  const [item] = w.failedItems();
  assert.match(item!.text, /^fake-worker.* launch L4 failed, as the 3 before it did, which Callboard tried again by itself: harness exited with status 1/);
  assert.match(item!.action, /callboard retry demo\.1\.worker/);
  // Each is still the launch of whoever asked for the first, whose delegate may retry it.
  assert.deepEqual(w.launches().map((l) => l.requested_agent), Array(4).fill('claude-lead'));
  run(w.db, "INSERT INTO delegations (agent, kind, layer, scope, client, set_at) VALUES ('claude-lead', 'ready', 'client', 'acme', 'acme', ?)", new Date(0).toISOString());
  assert.match(delegatedText(w.c, attention(w.c)), /\[launch-failed\] Demo · demo\.1[\s\S]*callboard retry demo\.1\.worker --as claude-lead/);
  assert.ok(!('refuse' in checkDelegated(w.c, ['retry', WHO], 'claude-lead')));
});

test('once the network is back the next try starts it, and a later failure counts from the first again', (t) => {
  const w = world(t);
  startTask(w.db, w.c.adapter, 'demo.1');
  w.pass();
  w.net.down = false;
  w.advance(5 * MIN);
  w.pass();
  assert.deepEqual(statuses(w), ['failed', 'started']);
  assert.equal(waitOf(w.db, WHO), undefined);
  // It runs; then its session exits by itself, and the next one the developer starts fails.
  run(w.db, "UPDATE launches SET status = 'confirmed' WHERE id = 2");
  run(w.db, "UPDATE participants SET status = 'offline' WHERE id = ?", WHO);
  w.panes.clear();
  w.net.down = true;
  retryParticipant(w.db, w.c.adapter, WHO);
  w.pass();
  assert.equal(waitOf(w.db, WHO)!.failures, 1);
});

test('a session that failed once it took its prompt is not started again by itself', (t) => {
  const w = world(t);
  startTask(w.db, w.c.adapter, 'demo.1');
  run(w.db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, session_id, payload) VALUES ('p', ?, 1, ?, 'fake', 'UserPromptSubmit', 's', '{}')", new Date(0).toISOString(), WHO);
  w.pass();
  assert.deepEqual(statuses(w), ['failed']);
  assert.equal(waitOf(w.db, WHO), undefined);
  assert.match(w.failedItems()[0]!.text, /launch L1 failed: harness exited/);
});

test('starting the role by hand ends the pause, and its count', (t) => {
  const w = world(t);
  startTask(w.db, w.c.adapter, 'demo.1', undefined, { by: { by: 'delegate', agent: 'claude-lead' } });
  w.pass();
  w.advance(5 * MIN);
  w.pass();
  w.pass();
  assert.equal(waitOf(w.db, WHO)!.failures, 2);
  assert.match(retryParticipant(w.db, w.c.adapter, WHO, { by: { by: 'developer' } }).outcome, /^started/);
  assert.equal(waitOf(w.db, WHO), undefined);
  w.pass();
  assert.deepEqual({ failures: waitOf(w.db, WHO)!.failures, by: waitOf(w.db, WHO)!.requested_by }, { failures: 1, by: 'developer' });
  // By hand while memory is short: an ordinary wait, the developer's, for memory and not for a time.
  w.memory(1);
  assert.match(retryParticipant(w.db, w.c.adapter, WHO, { by: { by: 'developer' } }).outcome, /^waiting: /);
  assert.deepEqual({ failures: waitOf(w.db, WHO)!.failures, not_before: waitOf(w.db, WHO)!.not_before }, { failures: 0, not_before: null });
});

test('a pause that ends while memory is short waits for memory, and keeps its count', (t) => {
  const w = world(t);
  startTask(w.db, w.c.adapter, 'demo.1');
  w.pass();
  w.memory(1);
  w.advance(5 * MIN);
  w.pass();
  assert.deepEqual({ failures: waitOf(w.db, WHO)!.failures, not_before: waitOf(w.db, WHO)!.not_before }, { failures: 1, not_before: null });
  assert.match(statusText(w.c), /waiting to start since .*starts by itself once memory is available/);
  w.memory(64);
  w.pass();
  w.pass();
  assert.equal(waitOf(w.db, WHO)!.failures, 2);
});

test('parking the task ends the pause, and resuming it starts the role at once; closing the task ends it too', (t) => {
  const w = world(t);
  startTask(w.db, w.c.adapter, 'demo.1');
  w.pass();
  parkTask(w.c, q.task(w.db, 'demo.1')!);
  assert.equal(waitOf(w.db, WHO), undefined);
  w.advance(3 * 60 * MIN);
  w.pass();
  assert.equal(w.launches().length, 1, 'nothing starts in a parked task');
  resumeTask(w.c, q.task(w.db, 'demo.1')!);
  assert.equal(w.launches().length, 2);
  w.pass();
  assert.equal(waitOf(w.db, WHO)!.failures, 1);
  assert.deepEqual(closeTask(w.c, q.task(w.db, 'demo.1')!, { abandon: true, reason: 'no' }).refused, []);
  assert.equal(waitOf(w.db, WHO), undefined);
  w.advance(3 * 60 * MIN);
  w.pass();
  assert.equal(w.launches().length, 2);
});

test('a pause holds up no other launch', (t) => {
  const w = world(t);
  startTask(w.db, w.c.adapter, 'demo.1');
  w.pass();
  w.net.down = false;
  run(w.db, "INSERT INTO tasks (id, initiative_id, repo, branch, title, created_at) SELECT 'demo.2', 'demo', repo, 'feat/two', 'Another', created_at FROM tasks WHERE id = 'demo.1'");
  run(w.db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status) SELECT 'demo.2.worker', 'demo.2', role, harness, worktree || '-2', agent_name, profile, 'planned' FROM participants WHERE id = ?", WHO);
  w.memory(1);
  startTask(w.db, w.c.adapter, 'demo.2');
  w.memory(64);
  w.pass();
  assert.equal(one<{ n: number }>(w.db, "SELECT COUNT(*) AS n FROM launches WHERE participant_id = 'demo.2.worker'")!.n, 1);
});
