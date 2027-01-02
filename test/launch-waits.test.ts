// Launches that wait: a shortage nobody chose (memory, pressure), or the
// session limit the developer set. What each asks, of whom, and what status,
// attention, the delegated list, resources, and the console say of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from '../src/spawn.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, type DB } from '../src/db.ts';
import { all, one, q, run } from '../src/store.ts';
import { taskSnapshot, type Ctx } from '../src/engine.ts';
import { predictionKey } from '../src/core/predict.ts';
import type { TmuxAdapter } from '../src/adapters/tmux.ts';
import { attention, attentionText, statusText, type AttentionItem } from '../src/view.ts';
import { delegatedText } from '../src/view.ts';
import { checkDelegated, isHeld, isYours } from '../src/delegate.ts';
import { resourcesText, setCommand, TMUX_WAIT, trackMemory } from '../src/gate.ts';
import { setPref } from '../src/prefs.ts';
import { startTask, startWaiting } from '../src/launch.ts';
import { resumeTask } from '../src/park.ts';
import { shedStandby, statusLines } from '../src/advisor.ts';
import { buildBoard, consoleAct } from '../src/board.ts';
import { meminfo, pressureFile, ROOT, tempDir, type Cleanup } from './helpers.ts';

const MIN = 60_000;
const ago = (min: number) => new Date(Date.now() - min * MIN).toISOString();
const LIMIT = 'resources.max-sessions';

interface World {
  c: Ctx; db: DB; home: string;
  memory: (available: number, pressure?: number) => void;
  /** Sets the session limit on a workspace's layer, or globally. */
  limit: (n: number, client?: string | null) => void;
  /** A solo task whose worker's session is live. */
  session: (id: string, o?: { state?: string; idleMin?: number; finished?: boolean }) => void;
  /** A task whose roles' launches wait, asked for by the developer or a delegate. */
  waits: (id: string, o?: { by?: string; roles?: string[]; min?: number }) => void;
  delegate: (...kinds: string[]) => void;
  items: (task?: string) => AttentionItem[];
}

function world(t: Cleanup): World {
  const home = tempDir(t);
  const set = { CALLBOARD_HOME: home, TMPDIR: home, CALLBOARD_MEMINFO: join(home, 'meminfo'), CALLBOARD_PRESSURE: join(home, 'pressure'), CALLBOARD_MOUNTS: join(home, 'mounts'), CALLBOARD_PARTICIPANT: undefined };
  const before = Object.fromEntries(Object.keys(set).map((k) => [k, process.env[k]]));
  const apply = (env: Record<string, string | undefined>) => Object.entries(env).forEach(([k, v]) => (v === undefined ? delete process.env[k] : (process.env[k] = v)));
  apply(set);
  t.after(() => apply(before));
  writeFileSync(join(home, 'mounts'), '');
  const memory = (available: number, pressure = 0) => {
    writeFileSync(join(home, 'meminfo'), meminfo({ available, total: 96 }));
    writeFileSync(join(home, 'pressure'), pressureFile(pressure));
  };
  memory(64);
  const db = openDb(join(home, 'callboard.db'));
  const at = ago(24 * 60);
  const profile = join(home, 'profile');
  mkdirSync(profile);
  for (const [client, ini] of [['acme', 'demo'], ['globex', 'hush']]) {
    run(db, 'INSERT INTO clients (name, fake_profile) VALUES (?, ?)', client!, profile);
    run(db, 'INSERT INTO initiatives (id, name, client, delivery, created_at) VALUES (?, ?, ?, 1, ?)', ini!, `Initiative ${ini}`, client!, at);
  }
  const repo = (id: string) => {
    const dir = join(home, id);
    execFileSync('git', ['init', '-q', '-b', 'main', dir]);
    execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: dir });
    execFileSync('git', ['branch', 'feat/w'], { cwd: dir });
    return dir;
  };
  const addTask = (id: string) => {
    const dir = repo(id);
    run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, title, created_at) VALUES (?, ?, ?, 'feat/w', ?, ?)", id, id.split('.')[0]!, dir, `Task ${id}`, at);
    return dir;
  };
  const addRole = (id: string, role: string, dir: string, status: string) =>
    run(db, `INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status) VALUES (?, ?, ?, 'fake', ?, ?, ?, ?)`,
      `${id}.${role}`, id, role, join(dir, '.callboard-worktrees', role), `fake-${role}`, profile, status);
  const adapter = {
    name: 'tmux', server: 'cb-test-stub', timeouts: 0, inspect: () => null, status: () => null, sessions: () => new Map(), kill: () => {}, launch: () => 'tag', commandProblem: () => null,
    screenLooksIdle: () => ({ idle: true, why: 'idle' }), settledIdle: () => ({ idle: true, why: 'idle', info: null }),
    attachCommand: (ref: string) => `tmux attach -t '=${ref}'`, readCommand: (ref: string) => `tmux capture-pane -t '=${ref}'`,
  } as unknown as TmuxAdapter;
  const c: Ctx = { db, adapter, out: () => {} };
  return {
    c, db, home, memory,
    limit: (n, client = 'acme') => run(db, 'INSERT OR REPLACE INTO prefs (layer, scope, key, value, set_at) VALUES (?, ?, ?, ?, ?)', client ? 'client' : 'global', client ?? '', LIMIT, String(n), at),
    session: (id, o = {}) => {
      const dir = addTask(id);
      addRole(id, 'worker', dir, 'running');
      run(db, 'UPDATE participants SET adapter_ref = ?, state = ?, state_at = ?, last_seen_at = ? WHERE id = ?', `ref-${id}`, o.state ?? (o.finished ? 'idle' : 'working'), ago(o.idleMin ?? 3), ago(0), `${id}.worker`);
      run(db, "INSERT INTO launches (participant_id, status, adapter_ref, requested_at) VALUES (?, 'confirmed', ?, ?)", `${id}.worker`, `ref-${id}`, at);
      if (o.finished) run(db, "INSERT INTO reports (task_id, by_participant, text, at) VALUES (?, ?, 'Result: done.', ?)", id, `${id}.worker`, ago(o.idleMin ?? 3));
    },
    waits: (id, o = {}) => {
      const dir = addTask(id);
      for (const role of o.roles ?? ['author', 'reviewer']) {
        addRole(id, role, dir, 'planned');
        run(db, 'INSERT INTO launch_waits (participant_id, since, via, reason, checked_at, requested_by, requested_agent) VALUES (?, ?, ?, ?, ?, ?, ?)',
          `${id}.${role}`, ago(o.min ?? 1), 'start', 'as it was then', ago(o.min ?? 1), o.by ? 'delegate' : 'developer', o.by ?? null);
      }
    },
    delegate: (...kinds) => {
      for (const k of kinds) run(db, "INSERT INTO delegations (agent, kind, layer, scope, client, set_at) VALUES ('claude-lead', ?, 'client', 'acme', 'acme', ?)", k, at);
    },
    items: (task) => attention(c).filter((i) => i.kind.startsWith('waiting') && (!task || i.task === task)),
  };
}

/** An advisor of acme on standby, one of the two it keeps. */
function standby(w: World): void {
  run(w.db, "INSERT INTO initiatives (id, name, client, lifecycle, created_at) VALUES ('advisor-acme', 'Advisor for acme', 'acme', 'advisor', ?)", ago(99));
  run(w.db, "INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES ('advisor-acme', 'advisor-acme', ?, 'x', ?)", w.home, ago(99));
  run(w.db, `INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status, adapter_ref, state) VALUES ('advisor-acme.advisor', 'advisor-acme', 'advisor', 'fake', ?, 'advisor', 'running', 'sb', 'idle')`, w.home);
  run(w.db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at) VALUES (90, 'advisor-acme.advisor', 'confirmed', 'sb', ?)", ago(98));
  run(w.db, "INSERT INTO advisor_sessions (participant, client, item, round, assigned_at, launch_id) VALUES ('advisor-acme.advisor', 'acme', 'standby', 0, ?, 90)", ago(98));
  run(w.db, "INSERT INTO prefs (layer, scope, key, value, set_at) VALUES ('client', 'acme', 'advisor.standby', '2', ?)", ago(1));
  run(w.db, "INSERT INTO prefs (layer, scope, key, value, set_at) VALUES ('client', 'acme', 'advisor.harness', 'fake', ?)", ago(1));
}

test('a launch the developer started that waits its turn asks for nothing: status, resources, and the console give its place in line', (t) => {
  const w = world(t);
  w.limit(2);
  w.session('demo.1');
  w.session('demo.2');
  w.waits('demo.3', { min: 5 });
  w.waits('demo.4', { min: 2, roles: ['worker'] });
  assert.deepEqual(w.items(), []);
  assert.doesNotMatch(attentionText(w.c), /waiting:|memory/);
  const status = statusText(w.c);
  assert.match(status, /Stage {3}waiting to start: session limit: 1st and 2nd in line, 2 of 2 sessions \(resources\.max-sessions\)\n/);
  assert.match(status, /author {3}fake-author .* · waiting to start since [^:]*\d\d:\d\d: session limit: 1st in line, 2 of 2 sessions \(resources\.max-sessions\); starts by itself once a place is free, or now with: callboard start demo\.3 --role author --force/);
  assert.match(status, /worker {3}fake-worker .*session limit: 3rd in line, 2 of 2 sessions/);
  assert.doesNotMatch(status, /memory is available/);
  const res = resourcesText(w.c);
  assert.match(res, /^Waiting {4}demo\.4\.worker since .*: session limit: 3rd in line, 2 of 2 sessions \(resources\.max-sessions\)$/m);
  assert.match(resourcesText(w.c, 'acme'), /^Sessions .*; session limit: a launch waits its turn at 2 /m);
  const b = buildBoard(w.c).tasks.find((x) => x.id === 'demo.3')!;
  assert.equal(b.state, 'waiting');
  assert.equal(b.stage, 'waiting to start: session limit: 1st and 2nd in line, 2 of 2 sessions (resources.max-sessions)');
  assert.equal(b.sessions[0]!.waiting, 'waiting to start: session limit: 1st in line, 2 of 2 sessions (resources.max-sessions)');
});

test('memory that is short is one item for the task, labeled memory, and pressure is labeled pressure', (t) => {
  const w = world(t);
  w.waits('demo.3');
  w.memory(1.5);
  const items = w.items();
  assert.deepEqual(items.map((i) => [i.kind, i.task, i.section]), [['waiting: memory', 'demo.3', 'wrong']]);
  assert.match(items[0]!.text, /^author fake-author and reviewer fake-reviewer of demo\.3 wait to start \(start, since [^)]+\): 1\.5 GiB of memory is available, below the 4 GiB threshold \(resources\.min-available\)\. Largest consumers: /);
  assert.match(items[0]!.action, /raise the threshold: callboard pref set resources\.min-available <smaller size>; or start it now: callboard start demo\.3 --force$/);
  assert.doesNotMatch(items[0]!.action, /max-sessions/);
  assert.deepEqual(consoleAct(items[0]!), { command: 'start demo.3 --force', run: null });
  w.memory(64, 42);
  assert.deepEqual(w.items().map((i) => i.kind), ['waiting: pressure']);
  w.memory(64);
  assert.deepEqual(w.items(), [], 'there is room now: the next pass starts it');
});

test('short memory and a full session limit at once: both are named, with what helps each', (t) => {
  const w = world(t);
  w.limit(1);
  w.session('demo.1');
  w.waits('demo.3');
  w.memory(1.5);
  const [i, ...more] = w.items();
  assert.equal(more.length, 0);
  assert.equal(i!.kind, 'waiting: memory and session limit');
  assert.equal(i!.section, 'wrong');
  assert.match(i!.text, /1\.5 GiB of memory is available.*; session limit: 1st and 2nd in line, 1 of 1 sessions/);
  assert.match(i!.action, /resources\.min-available <smaller size>/);
  assert.match(i!.action, /callboard pref set --workspace acme resources\.max-sessions 3/);
});

test("a delegate's launch short of memory is the delegate's, and comes back to the developer when it goes quiet", (t) => {
  const w = world(t);
  w.delegate('ready');
  w.waits('demo.3', { by: 'claude-lead' });
  w.memory(1.5);
  const [i] = w.items();
  assert.equal(i!.delegated?.agent, 'claude-lead');
  assert.ok(isHeld(i!));
  assert.match(delegatedText(w.c, attention(w.c)), /\[waiting: memory\] Initiative demo · demo\.3/);
  assert.doesNotMatch(i!.delegated!.command, /--force/, 'starting past the gate stays the developer\'s');
  // It has waited its turn for an hour, and memory only now ran short: the delegate's time to answer starts now.
  run(w.db, 'UPDATE launch_waits SET since = ?', ago(60));
  assert.deepEqual([w.items()[0]!.delegated!.stale, w.items()[0]!.delegated!.quietMin], [false, 0]);
  assert.match(w.items()[0]!.text, /wait to start \(start, since [^)]*\d\d:\d\d\)/, 'how long it has waited is still said');
  trackMemory(w.db);
  const short = () => all<{ s: string | null }>(w.db, 'SELECT short_since AS s FROM launch_waits').map((x) => x.s);
  const since = short();
  assert.ok(since.every(Boolean));
  trackMemory(w.db);
  assert.deepEqual(short(), since, 'a shortage keeps the time it began');
  run(w.db, 'UPDATE launch_waits SET short_since = ?', ago(31));
  assert.ok(isYours(w.items()[0]!), 'short for 31 minutes with no status');
  w.memory(64);
  trackMemory(w.db);
  assert.deepEqual(short(), [null, null], 'and one that ended is forgotten');
});

test("a delegate is told of a wait on the session limit only when it can close a finished task", (t) => {
  const w = world(t);
  w.delegate('ready', 'cleanup');
  w.limit(2);
  w.session('demo.1');
  w.session('demo.2');
  // It has waited an hour, and only now can the delegate do something.
  w.waits('demo.3', { by: 'claude-lead', min: 60 });
  assert.deepEqual(w.items(), []);
  run(w.db, "UPDATE participants SET state = 'idle', state_at = ? WHERE id = 'demo.2.worker'", ago(29));
  run(w.db, "INSERT INTO reports (task_id, by_participant, text, at) VALUES ('demo.2', 'demo.2.worker', 'Result: done.', ?)", ago(29));
  assert.deepEqual(w.items(), [], 'cleanup lets it close the task only once attention lists it as idle');
  run(w.db, "UPDATE participants SET state_at = ? WHERE id = 'demo.2.worker'", ago(31));
  const [i, ...more] = w.items();
  assert.equal(more.length, 0);
  assert.deepEqual([i!.kind, i!.task, i!.section], ['waiting: session limit', 'demo.3', 'housekeeping']);
  assert.ok(isHeld(i!));
  assert.match(i!.text, /session limit: 1st and 2nd in line, 2 of 2 sessions/);
  assert.match(i!.text, /demo\.2 \(finished\)/);
  assert.doesNotMatch(i!.text, /memory/);
  assert.equal(i!.delegated!.command, 'callboard close demo.2 --as claude-lead');
  assert.ok(!('refuse' in checkDelegated(w.c, ['close', 'demo.2'], 'claude-lead')), 'and the command it is given is one it may run');
  assert.ok(i!.delegated!.quietMin <= 1, 'it could do nothing before the 30 minutes were up');
  run(w.db, "UPDATE participants SET state_at = ? WHERE id = 'demo.2.worker'", ago(62));
  assert.ok(isYours(w.items()[0]!), 'and 32 minutes later it is the developer\'s');
});

test('time a task spent parked, or its launch waited for tmux, is not time a delegate had to act', (t) => {
  const w = world(t);
  w.delegate('ready', 'park', 'cleanup');
  w.waits('demo.3', { by: 'claude-lead', min: 90 });
  const since = () => one<{ s: string | null }>(w.db, "SELECT short_since AS s FROM launch_waits WHERE participant_id = 'demo.3.reviewer'")!.s;
  const launchWait = one<{ since: string }>(w.db, "SELECT since FROM launch_waits WHERE participant_id = 'demo.3.reviewer'")!.since;
  w.memory(1.5);
  run(w.db, "UPDATE tasks SET parked_at = ?, parked_how = 'park' WHERE id = 'demo.3'", ago(70));
  trackMemory(w.db);
  assert.equal(since(), null, 'nobody is told of it while its task is parked');
  // Short since before the park, and resumed before a pass looked again.
  run(w.db, 'UPDATE launch_waits SET short_since = ?', ago(75));
  assert.deepEqual(w.items(), []);
  resumeTask(w.c, q.task(w.db, 'demo.3')!, { by: { by: 'delegate', agent: 'claude-lead' } });
  const [i, ...more] = w.items();
  assert.equal(more.length, 0);
  assert.equal(i!.kind, 'waiting: memory');
  assert.deepEqual([i!.delegated!.stale, i!.delegated!.quietMin], [false, 0]);
  assert.equal(one<{ since: string }>(w.db, "SELECT since FROM launch_waits WHERE participant_id = 'demo.3.reviewer'")!.since, launchWait, 'it keeps its place in line');
  // The session limit's item too: what it could close was done long before the resume.
  w.memory(64);
  w.limit(1);
  w.session('demo.2', { finished: true, idleMin: 90 });
  assert.deepEqual(w.items().map((x) => [x.kind, x.delegated!.stale]), [['waiting: session limit', false]]);
  // One that waits for tmux is no item, so it gives nobody time either.
  w.memory(1.5);
  run(w.db, 'UPDATE launch_waits SET reason = ?, short_since = NULL', TMUX_WAIT);
  trackMemory(w.db);
  assert.equal(since(), null);
});

test('when every place is held by work that waits on the developer, one item says which work, and it is theirs', (t) => {
  const w = world(t);
  w.delegate('ready');
  w.limit(2);
  w.session('demo.1', { finished: true, idleMin: 10 });
  w.session('demo.2', { state: 'idle' });
  w.waits('demo.3', { by: 'claude-lead' });
  w.waits('demo.4', { roles: ['worker'] });
  assert.deepEqual(w.items(), [], 'demo.2 may still go on by itself');
  run(w.db, "INSERT INTO questions (task_id, raised_by, text, status, created_at) VALUES ('demo.2', 'demo.2.worker', 'Which one?', 'open', ?)", ago(3));
  const [i, ...more] = w.items();
  assert.equal(more.length, 0, 'one item for the workspace, not one for each waiting task');
  assert.deepEqual([i!.kind, i!.section], ['waiting: you', 'housekeeping']);
  assert.ok(isYours(i!));
  assert.match(i!.text, /^Every session of workspace acme that holds a place waits on you, so demo\.3 and demo\.4 cannot start: demo\.1 \(finished\), demo\.2 \(your answer to Q1\)\./);
  assert.match(i!.action, /^demo\.1 is done: callboard close demo\.1; or settle demo\.2: your answer to Q1; or raise the session limit: callboard pref set --workspace acme resources\.max-sessions 5$/);
  assert.deepEqual(consoleAct(i!), { command: 'close demo.1', run: null });
  // A session that works ends the item: it can free a place by itself.
  run(w.db, "UPDATE participants SET state = 'working' WHERE id = 'demo.1.worker'");
  assert.deepEqual(w.items(), []);
});

test("a stopped session counts as waiting on the developer only when its [stopped] item is theirs, not a delegate's (I462)", (t) => {
  const w = world(t);
  w.limit(1);
  w.session('demo.1', { state: 'idle', idleMin: 10 });
  // Its briefing arrived, and it ended its turn with no signal.
  const launch = one<{ id: number }>(w.db, "SELECT id FROM launches WHERE participant_id = 'demo.1.worker'")!.id;
  for (const [n, event, nonces] of [[1, 'UserPromptSubmit', [`[callboard launch L${launch}]`]], [2, 'Stop', []]] as const) {
    run(w.db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, payload) VALUES (?, ?, ?, 'demo.1.worker', 'fake', ?, ?)",
      `h${n}`, ago(12 - n), launch, event, JSON.stringify({ nonces, typed: false, internal: false }));
  }
  // The pass that saw its turn begin.
  const p = taskSnapshot(w.c, q.task(w.db, 'demo.1')!).prediction;
  run(w.db, "INSERT INTO predictions (task_id, at, rounds, next, reason, key) VALUES ('demo.1', ?, 0, ?, '', ?)", ago(12), p.next, predictionKey(p));
  w.waits('demo.3', { roles: ['worker'], min: 20 });
  assert.match(w.items().map((i) => i.text).join(), /demo\.1 \(its \[stopped\] item\)/);
  w.delegate('own-holds');
  assert.deepEqual(w.items(), [], 'claude-lead answers it, and it goes on');
});

test('a session just prompted, or just gone quiet, may still go on: no place is called stuck for it', (t) => {
  const w = world(t);
  w.limit(1);
  w.session('demo.1', { finished: true, idleMin: 10 });
  w.waits('demo.3', { roles: ['worker'], min: 20 });
  assert.deepEqual(w.items().map((i) => i.kind), ['waiting: you']);
  // A follow-up typed after it went idle, which it has not taken up yet; Callboard never marks a follow-up as acted on.
  run(w.db, `INSERT INTO handoffs (task_id, trigger_key, kind, to_participant, branch, base_round, prompt, status, created_at, sending_at, sent_at, received_at)
             VALUES ('demo.1', 'x', 'answer', 'demo.1.worker', 'feat/w', 0, 'p', 'sent', ?, ?, ?, ?)`, ago(9), ago(9), ago(9), ago(9));
  assert.deepEqual(w.items(), []);
  run(w.db, "UPDATE participants SET state_at = ?", ago(1));
  assert.deepEqual(w.items(), [], 'quiet for a minute: it may have more to say');
  run(w.db, "UPDATE participants SET state_at = ?", ago(5));
  assert.deepEqual(w.items().map((i) => i.kind), ['waiting: you'], 'it took the prompt and went quiet again');
});

test("a full session limit in one workspace holds only its own launches; short memory holds every workspace's", (t) => {
  const w = world(t);
  w.limit(1);
  w.session('demo.1');
  w.waits('demo.3', { min: 10, roles: ['worker'] });
  w.waits('demo.4', { min: 8, roles: ['worker'] });
  w.waits('hush.1', { min: 5, roles: ['worker'] });
  w.memory(1.5);
  startWaiting(w.c);
  assert.equal(all(w.db, "SELECT 1 FROM launches WHERE participant_id != 'demo.1.worker'").length, 0, 'memory is short: nothing starts');
  w.memory(64);
  startWaiting(w.c);
  assert.deepEqual(all<{ participant_id: string }>(w.db, "SELECT participant_id FROM launches WHERE participant_id != 'demo.1.worker'").map((r) => r.participant_id), ['hush.1.worker']);
  assert.deepEqual(all<{ participant_id: string }>(w.db, 'SELECT participant_id FROM launch_waits ORDER BY since').map((r) => r.participant_id), ['demo.3.worker', 'demo.4.worker']);
});

test('a start takes no place an older launch of its workspace waits for, unless it is forced or there is room for both (I464)', (t) => {
  const w = world(t);
  const started = () => all<{ participant_id: string }>(w.db, "SELECT participant_id FROM launches WHERE participant_id NOT LIKE '%.1.worker' ORDER BY id").map((r) => r.participant_id);
  const confirm = () => run(w.db, "UPDATE launches SET status = 'confirmed'");
  const planned = (id: string) => { w.waits(id, { roles: ['worker'] }); run(w.db, 'DELETE FROM launch_waits WHERE participant_id = ?', `${id}.worker`); };
  const start = (id: string, force = false) => startTask(w.db, w.c.adapter, id, undefined, { force }).map((r) => r.outcome).join('; ');
  w.limit(2);
  w.session('demo.1');
  w.waits('demo.3', { min: 10, roles: ['worker'] });
  for (const id of ['demo.4', 'demo.5', 'hush.2']) planned(id);

  // One place is free, and demo.3 has waited for it: demo.4 stands in line behind it.
  assert.equal(start('demo.4'), 'waiting: session limit: 2nd in line, 1 of 2 sessions (resources.max-sessions), and a place is kept for demo.3.worker, which has waited longer. Callboard starts it by itself once a place is free (the watcher must be running); to start it now: callboard start demo.4 --role worker --force');
  assert.deepEqual(started(), []);
  // Another workspace's line is its own, and asking again for the one that waited longest starts it.
  assert.match(start('hush.2'), /^started /);
  assert.match(start('demo.3'), /^started /);
  confirm();
  // With room for the one that waits and for another, nobody is held.
  run(w.db, "UPDATE participants SET status = 'running' WHERE id IN ('demo.3.worker', 'hush.2.worker')");
  w.limit(4);
  assert.match(start('demo.5'), /^started /);
  run(w.db, "UPDATE participants SET status = 'running' WHERE id = 'demo.5.worker'");
  confirm();
  // The watcher then takes the line in its order.
  startWaiting(w.c);
  assert.deepEqual(started(), ['hush.2.worker', 'demo.3.worker', 'demo.5.worker', 'demo.4.worker']);
});

test("a start leaves each older launch the place it could take under its own initiative's limit, whatever limit the start has (I464)", (t) => {
  const w = world(t);
  run(w.db, "INSERT INTO initiatives (id, name, client, delivery, created_at) VALUES ('wide', 'Wide', 'acme', 1, ?)", ago(60));
  const cap = (ini: string, n: number | null) => (n === null
    ? run(w.db, "DELETE FROM prefs WHERE layer = 'initiative' AND scope = ?", ini)
    : run(w.db, "INSERT OR REPLACE INTO prefs (layer, scope, key, value, set_at) VALUES ('initiative', ?, ?, ?, ?)", ini, LIMIT, String(n), ago(60)));
  const start = (id: string) => {
    const before = all<{ id: number }>(w.db, 'SELECT id FROM launches').length;
    const outcome = startTask(w.db, w.c.adapter, id)[0]!.outcome;
    // Put back as it was: each case asks about the same line.
    if (all(w.db, 'SELECT id FROM launches').length > before) {
      run(w.db, 'DELETE FROM launches WHERE participant_id = ?', `${id}.worker`);
      run(w.db, "UPDATE participants SET status = 'planned', adapter_ref = NULL WHERE id = ?", `${id}.worker`);
    }
    run(w.db, 'DELETE FROM launch_waits WHERE participant_id = ?', `${id}.worker`);
    return outcome;
  };
  w.session('demo.1');
  w.waits('demo.3', { min: 10, roles: ['worker'] });
  w.waits('wide.1', { roles: ['worker'] });
  // One session runs. demo.3 may be the second; wide.1, started first, would be that one and leave demo.3 none.
  cap('demo', 2);
  const held = /^waiting: session limit: 2nd in line, 1 of 2 sessions \(resources\.max-sessions\), and a place is kept for demo\.3\.worker, which has waited longer\./;
  cap('wide', 3);
  assert.match(start('wide.1'), held);
  cap('wide', null);
  assert.match(start('wide.1'), held, 'nor with no limit of its own');
  // demo.3's own limit holds it already, so no start takes a place from it.
  cap('demo', 1);
  cap('wide', 3);
  assert.match(start('wide.1'), /^started /);
  // demo.3 has room beyond the limit of wide.1, which takes nothing from it.
  cap('demo', 3);
  cap('wide', 2);
  assert.match(start('wide.1'), /^started /);
});

test('a forced start goes ahead of the line, and a parked launch in it holds no place (I464)', (t) => {
  const w = world(t);
  const start = (id: string, force = false) => startTask(w.db, w.c.adapter, id, undefined, { force }).map((r) => r.outcome).join('; ');
  w.limit(2);
  w.session('demo.1');
  w.waits('demo.3', { min: 10, roles: ['worker'] });
  w.waits('demo.4', { min: 1, roles: ['worker'] });
  assert.match(start('demo.4'), /^waiting: session limit: 2nd in line/);
  run(w.db, "UPDATE tasks SET parked_at = ?, parked_how = 'park' WHERE id = 'demo.3'", ago(5));
  assert.match(start('demo.4'), /^started /);
  const x = world(t);
  x.limit(2);
  x.session('demo.1');
  x.waits('demo.3', { min: 10, roles: ['worker'] });
  x.waits('demo.4', { min: 1, roles: ['worker'] });
  assert.match(startTask(x.db, x.c.adapter, 'demo.4', undefined, { force: true })[0]!.outcome, /^started /);
});

test('a wait on the session limit ends no advisor on standby, since memory is not short', (t) => {
  const w = world(t);
  w.limit(1);
  w.session('demo.1');
  w.waits('demo.3');
  standby(w);
  const shed = () => !one(w.db, "SELECT 1 FROM advisor_sessions WHERE item = 'standby'");
  shedStandby(w.c);
  assert.ok(!shed());
  w.limit(3);
  shedStandby(w.c);
  assert.ok(!shed(), 'nor does a place that frees before the launch is tried again');
  assert.match(statusLines(w.c, 'acme').join('\n'), /standby refills when it may \(now: demo\.3\.\w+ is about to start\)/, 'work with room starts before one more standby');
  w.memory(1.5);
  shedStandby(w.c);
  assert.ok(shed(), 'and short memory still does');
});

test("what holds an advisor's standby names no launch of another workspace, and does name its own", (t) => {
  const w = world(t);
  standby(w);
  w.waits('hush.1', { roles: ['worker'] });
  const refill = () => /standby refills [^;\n]*/.exec(statusLines(w.c, 'acme').join('\n'))![0];
  assert.match(refill(), /now: a launch in another workspace is about to start\)/);
  w.memory(1.5);
  assert.match(refill(), /now: a launch in another workspace waits for memory\)/);
  shedStandby(w.c);
  const said = JSON.stringify([all(w.db, 'SELECT * FROM events'), all(w.db, "SELECT * FROM launches WHERE participant_id = 'advisor-acme.advisor'"), statusLines(w.c, 'acme')]);
  assert.match(said, /ended to free memory/);
  assert.doesNotMatch(said, /hush/, 'nor does the record of why it ended');
  run(w.db, 'DELETE FROM launch_waits');
  w.waits('demo.3', { roles: ['worker'] });
  assert.match(refill(), /now: demo\.3\.worker waits to start: 1\.5 GiB of memory/);
});

test('a converged review holds its places for the developer until its PR merges, and never when a delegate has the follow-up', (t) => {
  const w = world(t);
  w.limit(1);
  w.session('demo.1', { state: 'idle' });
  const repo = q.task(w.db, 'demo.1')!.repo;
  execFileSync('bash', [join(ROOT, 'bridge', 'install.sh')], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'] });
  run(w.db, `INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status) VALUES ('demo.1.reviewer', 'demo.1', 'reviewer', 'fake', ?, 'fake-reviewer', 'external')`, repo);
  run(w.db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status, adapter_ref, state, state_at) VALUES ('demo.1.author', 'demo.1', 'author', 'fake', ?, 'fake-author', 'running', 'ref-a', 'idle', ?)", repo, ago(5));
  run(w.db, "DELETE FROM launches");
  run(w.db, "DELETE FROM participants WHERE id = 'demo.1.worker'");
  const identity = ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid'];
  execFileSync('git', [...identity, 'review-note', '--as', 'fake-reviewer', '--role', 'reviewer', '--verdict', 'converged', '--branch', 'feat/w', '-m', 'Nothing actionable.'],
    { cwd: repo, env: { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' }, stdio: ['ignore', 'pipe', 'pipe'] });
  w.waits('demo.3', { roles: ['worker'] });
  const text = () => w.items().map((i) => `${i.kind} | ${i.text} | ${i.action}`).join('\n');
  assert.match(text(), /^waiting: you \| .*demo\.1 \(what to do with its converged review: callboard ack demo\.1\)/);
  assert.doesNotMatch(text(), /callboard close demo\.1/, 'not merged, so not offered for closing');
  w.delegate('converged');
  assert.equal(text(), '', 'its follow-up is the delegate\'s');
  run(w.db, "DELETE FROM delegations");
  const head = execFileSync('git', ['rev-parse', 'feat/w'], { cwd: repo, encoding: 'utf8' }).trim();
  run(w.db, "INSERT INTO prs (task_id, url, repo, number, recorded_at, state, head_oid, checks) VALUES ('demo.1', 'https://github.com/acme/demo/pull/7', 'acme/demo', 7, ?, 'OPEN', ?, 'passing')", ago(4), head);
  assert.match(text(), /demo\.1 \(your merge of PR #7\)/);
  run(w.db, "UPDATE prs SET checks = 'failing'");
  assert.equal(text(), '', 'a failing check is its author\'s to fix');
});

test('a prompt for a session whose launch waits its turn is no item, until the session it waits on can free no place', (t) => {
  const w = world(t);
  w.limit(2);
  w.session('demo.1');
  w.waits('demo.3', { by: 'claude-lead' });
  const repo = q.task(w.db, 'demo.3')!.repo;
  execFileSync('bash', [join(ROOT, 'bridge', 'install.sh')], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'] });
  // The author runs and has submitted; its reviewer still waits for a place.
  run(w.db, "DELETE FROM launch_waits WHERE participant_id = 'demo.3.author'");
  run(w.db, "UPDATE participants SET status = 'running', adapter_ref = 'ref-a', state = 'idle', state_at = ? WHERE id = 'demo.3.author'", ago(5));
  run(w.db, "INSERT INTO launches (participant_id, status, adapter_ref, requested_at) VALUES ('demo.3.author', 'confirmed', 'ref-a', ?)", ago(60));
  const head = execFileSync('git', ['rev-parse', 'feat/w'], { cwd: repo, encoding: 'utf8' }).trim();
  run(w.db, "INSERT INTO submissions (task_id, revision, commit_sha, inputs_json, rounds_before, created_at) VALUES ('demo.3', 'HEAD', ?, '[]', 0, ?)", head, ago(6));
  run(w.db, `INSERT INTO handoffs (task_id, trigger_key, kind, to_participant, branch, base_round, prompt, status, created_at, hold_reason)
             VALUES ('demo.3', 'submission:1', 'first-review', 'demo.3.reviewer', 'feat/w', 0, 'p', 'pending', ?, 'waiting: fake-reviewer is planned')`, ago(6));
  const mine = () => attention(w.c).filter((i) => i.task === 'demo.3');
  assert.deepEqual(mine().map((i) => i.kind), [], 'demo.1 works, and will free a place');
  // The author now holds the only place, and cannot go on without its reviewer.
  run(w.db, "UPDATE tasks SET closed_at = ? WHERE id = 'demo.1'", ago(1));
  run(w.db, "UPDATE participants SET status = 'ended' WHERE id = 'demo.1.worker'");
  w.limit(1);
  const [i, ...more] = mine();
  assert.equal(more.length, 0);
  assert.equal(i!.kind, 'waiting: you');
  assert.ok(isYours(i!));
  assert.match(i!.text, /demo\.3 \(its reviewer waits for a place too\)/);
  assert.match(i!.action, /^start it now: callboard start demo\.3 --role reviewer --force; or raise the session limit: callboard pref set --workspace acme resources\.max-sessions 2$/);
  // A reviewer that is planned with no launch waiting is a real block.
  run(w.db, 'DELETE FROM launch_waits');
  assert.deepEqual(mine().map((x) => x.kind), ['handoff-blocked']);
});

test('the raise command names the layer that set the limit', (t) => {
  const w = world(t);
  w.limit(1, null);
  w.session('demo.1', { finished: true });
  w.waits('demo.3', { roles: ['worker'] });
  assert.match(w.items()[0]!.action, /callboard pref set --workspace acme resources\.max-sessions 2$/, 'set globally: raised for this workspace alone');
  run(w.db, "UPDATE prefs SET layer = 'initiative', scope = 'demo'");
  assert.match(w.items()[0]!.action, /callboard pref set --initiative demo resources\.max-sessions 2$/);
  assert.equal(q.task(w.db, 'demo.3')!.closed_at, null);
  // A repository's value is stored under its address, for its workspace; the command takes the folder and the workspace.
  const repo = q.task(w.db, 'demo.3')!.repo;
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/demo.git'], { cwd: repo });
  setPref(w.db, { layer: 'repo', scope: repo, client: 'acme' }, LIMIT, '1');
  const command = setCommand(w.db, q.task(w.db, 'demo.3')!, LIMIT, '2');
  assert.equal(command, `callboard pref set --workspace acme --repo ${repo} ${LIMIT} 2`);
});
