// A session that failed to start is started again by Callboard itself, after
// a pause that grows (src/startagain.ts). No tmux: a stub adapter whose
// harness exits at startup while the network is down.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from '../src/spawn.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, type DB } from '../src/db.ts';
import { all, one, q, run, type LaunchRow } from '../src/store.ts';
import { reconcileLaunches, type Ctx } from '../src/engine.ts';
import type { TmuxAdapter } from '../src/adapters/tmux.ts';
import { attention, delegatedText, statusText } from '../src/view.ts';
import { retryParticipant, startTask, startWaiting } from '../src/launch.ts';
import { closeTask } from '../src/close.ts';
import { parkTask, resumeTask } from '../src/park.ts';
import { waitOf } from '../src/gate.ts';
import { checkDelegated } from '../src/delegate.ts';
import { frozenClock, meminfo, pressureFile, tempDir, type Cleanup } from './helpers.ts';

const MIN = 60_000;
const ERROR = 'Error: account/read failed: account/read failed: workspace routing discovery timed out (code -32603)';
const WHO = 'demo.1.worker';

interface World {
  c: Ctx; db: DB;
  /** Whether a harness that starts exits at once, as Codex does with no network. */
  net: { down: boolean };
  /** The sessions there are, by name: their launch, and whether the harness still runs. */
  panes: Map<string, { launchId: number; alive: boolean }>;
  advance: (ms: number) => void;
  /** A watcher pass, as far as launches go. */
  pass: () => void;
  launches: () => LaunchRow[];
  failedItems: () => ReturnType<typeof attention>;
  memory: (available: number) => void;
}

function world(t: Cleanup): World {
  const home = tempDir(t);
  const { advance } = frozenClock(t, home);
  const set = { CALLBOARD_HOME: home, TMPDIR: home, CALLBOARD_MEMINFO: join(home, 'meminfo'), CALLBOARD_PRESSURE: join(home, 'pressure'), CALLBOARD_MOUNTS: join(home, 'mounts'), CALLBOARD_PARTICIPANT: undefined };
  const before = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]));
  const apply = (env: Record<string, string | undefined>) => Object.entries(env).forEach(([k, v]) => (v === undefined ? delete process.env[k] : (process.env[k] = v)));
  apply(set);
  t.after(() => apply(before));
  writeFileSync(join(home, 'mounts'), '');
  writeFileSync(join(home, 'pressure'), pressureFile(0));
  const memory = (available: number) => writeFileSync(join(home, 'meminfo'), meminfo({ available, total: 96 }));
  memory(64);
  const repo = join(home, 'repo');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: repo });
  const profile = join(home, 'profile');
  mkdirSync(profile);
  const db = openDb(join(home, 'callboard.db'));
  const at = new Date(0).toISOString();
  run(db, "INSERT INTO clients (name, fake_profile) VALUES ('acme', ?)", profile);
  run(db, "INSERT INTO initiatives (id, name, client, delivery, created_at) VALUES ('demo', 'Demo', 'acme', 1, ?)", at);
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, title, created_at) VALUES ('demo.1', 'demo', ?, 'feat/one', 'A chore', ?)", repo, at);
  run(db, `INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status) VALUES (?, 'demo.1', 'worker', 'fake', ?, 'fake-worker', ?, 'planned')`,
    WHO, join(repo, '.callboard-worktrees', 'worker'), profile);
  const net = { down: true };
  const panes: World['panes'] = new Map();
  const info = (ref: string) => {
    const s = panes.get(ref);
    return s ? { tag: 'tag', launchId: s.launchId, alive: s.alive, exitStatus: s.alive ? null : 1, screen: s.alive ? '❯' : ERROR, rawScreen: '' } : null;
  };
  const adapter = {
    name: 'tmux', server: 'cb-test-stub', timeouts: 0, inspect: info, status: info,
    sessions: () => new Map([...panes].map(([ref, s]) => [ref, { ...s, pid: undefined }])),
    absent: (ref: string) => !panes.has(ref), kill: (ref: string) => void panes.delete(ref),
    launch: (ref: string, launchId: number) => { panes.set(ref, { launchId, alive: !net.down }); return 'tag'; },
    commandProblem: () => null, screenLooksIdle: () => ({ idle: true, why: 'idle' }), settledIdle: () => ({ idle: true, why: 'idle', info: null }),
    attachCommand: (ref: string) => `tmux attach -t '=${ref}'`, readCommand: (ref: string) => `tmux capture-pane -t '=${ref}'`,
  } as unknown as TmuxAdapter;
  const c: Ctx = { db, adapter, out: () => {} };
  return {
    c, db, net, panes, advance, memory,
    pass: () => { reconcileLaunches(c); startWaiting(c); },
    launches: () => all<LaunchRow>(db, 'SELECT * FROM launches WHERE participant_id = ? ORDER BY id', WHO),
    failedItems: () => attention(c).filter((i) => i.kind === 'launch-failed'),
  };
}

const statuses = (w: World) => w.launches().map((l) => l.status);

test('a session that failed to start is started again after 5 minutes, 30 minutes, and 2 hours, and only then asks', (t) => {
  const w = world(t);
  startTask(w.db, w.c.adapter, 'demo.1', undefined, { by: { by: 'delegate', agent: 'claude-lead' } });
  w.pass();
  assert.deepEqual(statuses(w), ['failed']);
  assert.deepEqual(w.failedItems(), [], 'not while Callboard tries again');
  assert.match(statusText(w.c), /starts again by itself at \d\d:\d\d \(try 2 of 4\), or now with: callboard retry demo\.1\.worker/);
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
