// What a pass does when the runtime does not go along: tmux refuses a send,
// the session was replaced or carries another launch by the time Callboard
// would type, or a launch Callboard recorded has no session (it stopped
// between asking for one and recording it). No tmux: a stub adapter, and the
// rows a confirmed, idle reviewer leaves, written directly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { execFileSync, spawnSync } from '../src/spawn.ts';
import { join } from 'node:path';
import { openDb, type DB } from '../src/db.ts';
import { all, one, q, run } from '../src/store.ts';
import { ingestSpool, reconcileLaunches, tick, type Ctx } from '../src/engine.ts';
import { removeEndedScratch, homeTagOf, waitOf } from '../src/gate.ts';
import { writeSpool } from '../src/spool.ts';
import { attention } from '../src/view.ts';
import { abandonLaunch, launchParticipant, startWaiting } from '../src/launch.ts';
import { attachOf } from '../src/board.ts';
import { runInProcess } from './inprocess.ts';
import { nowMs, sleepSync } from '../src/clock.ts';
import { dismissRejection, dismissTold } from '../src/rejected.ts';
import { processMark } from '../src/ticklock.ts';
import { TmuxTimeout, type TmuxAdapter } from '../src/adapters/tmux.ts';
import type { SessionInfo } from '../src/adapters/types.ts';
import { tempDir, type Cleanup } from './helpers.ts';

/** The environment before any test here changed it: each test puts it back when it ends. */
const ENV_BEFORE = { home: process.env['CALLBOARD_HOME'], tmp: process.env['TMPDIR'] };
const AT = '2026-01-01T00:00:00.000Z';

interface World {
  c: Ctx;
  db: DB;
  /** What the adapter typed into a session. */
  sent: string[];
  /** The session as the pass's refresh sees it (inspect), and as it is just before typing (settledIdle). */
  seen: { inspect: SessionInfo | null; settled: SessionInfo | null };
  /** The adapter's answer to the next send. */
  refuse: { detail: string | null; unsure?: boolean };
  /** What tmux does not answer: every call, or only the look just before typing. */
  silent: { all: boolean; settled: boolean; launch: boolean };
}

/** A delivery-on task whose Claude reviewer is confirmed and idle, with the first review due. */
function world(tc: Cleanup): World {
  const home = tempDir(tc);
  process.env['CALLBOARD_HOME'] = home;
  // The pass's sweep reads the temp directory: this test's own, until the test ends.
  process.env['TMPDIR'] = home;
  tc.after(() => {
    for (const [k, v] of [['CALLBOARD_HOME', ENV_BEFORE.home], ['TMPDIR', ENV_BEFORE.tmp]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  const repo = join(home, 'repo');
  mkdirSync(repo);
  const db = openDb(join(home, 'callboard.db'));
  run(db, "INSERT INTO clients (name, claude_profile) VALUES ('acme', '/p/claude')");
  run(db, "INSERT INTO initiatives (id, name, client, delivery, created_at) VALUES ('demo', 'Demo', 'acme', 1, ?)", AT);
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES ('demo.1', 'demo', ?, 'feat/demo', ?)", repo, AT);
  run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status) VALUES ('demo.1.author', 'demo.1', 'author', 'claude', ?, 'me-author', '/p/claude', 'external')", repo);
  run(db, `INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status, adapter_ref, adapter_tag, harness_session, verified)
           VALUES ('demo.1.reviewer', 'demo.1', 'reviewer', 'claude', ?, 'claude-reviewer', '/p/claude', 'running', 'ref', 'tag', 'sess-1', 1)`, repo);
  run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, harness_session, requested_at, started_at) VALUES (1, 'demo.1.reviewer', 'confirmed', 'ref', 'sess-1', ?, ?)", AT, AT);
  // Its turn ended: idle by its hooks.
  run(db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, session_id, payload) VALUES ('stop-1', ?, 1, 'demo.1.reviewer', 'claude', 'Stop', 'sess-1', '{}')", AT);
  run(db, "INSERT INTO submissions (task_id, revision, commit_sha, inputs_json, rounds_before, created_at) VALUES ('demo.1', 'abc', 'abc0000000000000000000000000000000000000', '[]', 0, ?)", AT);
  const info: SessionInfo = { tag: 'tag', launchId: 1, alive: true, exitStatus: null, screen: '❯', rawScreen: '❯ ' };
  const w: World = { c: undefined as unknown as Ctx, db, sent: [], seen: { inspect: info, settled: info }, refuse: { detail: null }, silent: { all: false, settled: false, launch: false } };
  const ask = (silent = w.silent.all) => {
    if (!silent) return;
    adapter.timeouts++;
    throw new TmuxTimeout('tmux did not answer within 10s');
  };
  const adapter = {
    timeouts: 0,
    server: 'cb-test-stub',
    inspect: () => (ask(), w.seen.inspect),
    status: () => (ask(), w.seen.inspect),
    screenLooksIdle: () => ({ idle: true, why: 'empty input prompt with no dialog' }),
    settledIdle: () => (ask(w.silent.all || w.silent.settled), { idle: true, why: 'empty input prompt with no dialog', info: w.seen.settled }),
    deliver: (_ref: string, text: string) => {
      if (w.refuse.detail) return { accepted: false, detail: w.refuse.detail, ...(w.refuse.unsure ? { unsure: true } : {}) };
      w.sent.push(text);
      return { accepted: true, detail: 'pasted and submitted' };
    },
    attachCommand: (ref: string) => `tmux attach -t '=${ref}'`,
    sessions: () => (ask(), new Map()),
    kill: () => ask(),
    launch: () => (ask(w.silent.all || w.silent.launch), 'tag-new'),
    commandProblem: () => null,
  } as unknown as TmuxAdapter & { timeouts: number };
  w.c = { db, adapter, out: () => {} };
  return w;
}

const review = (db: DB) => one<{ status: string; hold_reason: string | null }>(db, "SELECT status, hold_reason FROM handoffs WHERE kind = 'first-review'")!;

test('a send tmux refuses puts the handoff back to pending, saying why, and the next pass sends it', (t) => {
  const w = world(t);
  w.refuse.detail = 'the pane did not take the paste';
  tick(w.c);
  assert.deepEqual({ ...review(w.db) }, { status: 'pending', hold_reason: 'adapter refused: the pane did not take the paste' });
  assert.equal(w.sent.length, 0);
  w.refuse.detail = null;
  tick(w.c);
  assert.equal(review(w.db).status, 'sent');
  assert.equal(w.sent.length, 1);
});

test('a session replaced, or carrying another launch, by the time Callboard would type holds the handoff and types nothing', (t) => {
  const w = world(t);
  // The refresh at the start of the pass saw launch L1's session; just before typing, another stands under its name.
  w.seen.settled = { ...w.seen.inspect!, tag: 'other-tag' };
  tick(w.c);
  assert.deepEqual({ ...review(w.db) }, { status: 'pending', hold_reason: "waiting: claude-reviewer's session ref was replaced or is gone" });
  w.seen.settled = { ...w.seen.inspect!, launchId: 2 };
  tick(w.c);
  assert.deepEqual({ ...review(w.db) }, { status: 'pending', hold_reason: 'waiting: ref carries a different launch' });
  assert.equal(w.sent.length, 0, 'nothing typed into a session that is not the confirmed launch');
  w.seen.settled = w.seen.inspect;
  tick(w.c);
  assert.equal(review(w.db).status, 'sent');
});

test('a launch recorded as requested with no session fails, and its role with it; one whose session carries another launch is ambiguous', (t) => {
  const w = world(t);
  run(w.db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status) VALUES ('demo.1.helper', 'demo.1', 'helper', 'claude', '/r', 'h', '/p/claude', 'launching')");
  run(w.db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at) VALUES (2, 'demo.1.helper', 'requested', 'ref-2', ?)", AT);
  // Callboard stopped between asking the adapter for ref-2 and recording it, and no session came of it.
  w.seen.inspect = null;
  reconcileLaunches(w.c);
  const l2 = one<{ status: string; cause: string }>(w.db, 'SELECT status, cause FROM launches WHERE id = 2')!;
  assert.deepEqual({ ...l2 }, { status: 'failed', cause: 'launch was interrupted before a session started; no session exists' });
  assert.equal(one<{ status: string }>(w.db, "SELECT status FROM participants WHERE id = 'demo.1.helper'")!.status, 'failed');
  assert.ok(all(w.db, "SELECT 1 FROM events WHERE kind = 'launch-failed' AND detail LIKE 'L2 %'").length === 1);

  // A session stands under the name, but it was made for another launch.
  run(w.db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at) VALUES (3, 'demo.1.helper', 'requested', 'ref-3', ?)", AT);
  w.seen.inspect = { tag: 't3', launchId: 9, alive: true, exitStatus: null, screen: '', rawScreen: '' };
  reconcileLaunches(w.c);
  const l3 = one<{ status: string; cause: string }>(w.db, 'SELECT status, cause FROM launches WHERE id = 3')!;
  assert.deepEqual({ ...l3 }, { status: 'ambiguous', cause: 'a session named ref-3 exists but carries launch 9' });
});

// ---------------------------------------------------------------- a tmux that does not answer

const reviewer = (db: DB) => ({ ...one<{ status: string; state: string; verified: number }>(db, "SELECT status, state, verified FROM participants WHERE id = 'demo.1.reviewer'")! });
const stuckItems = (w: World) => attention(w.c).filter((i) => i.kind === 'tmux');

test('a pass whose tmux does not answer ends, takes no session for gone, and says so in attention until tmux answers', (t) => {
  const w = world(t);
  run(w.db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status) VALUES ('demo.1.helper', 'demo.1', 'helper', 'claude', '/r', 'h', '/p/claude', 'launching')");
  run(w.db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at) VALUES (2, 'demo.1.helper', 'requested', 'ref-2', ?)", AT);
  const before = reviewer(w.db);
  w.silent.all = true;
  tick(w.c);
  tick(w.c);
  assert.deepEqual(reviewer(w.db), before);
  assert.deepEqual({ ...one(w.db, 'SELECT status, cause FROM launches WHERE id = 2')! }, { status: 'requested', cause: null });
  assert.deepEqual({ ...review(w.db) }, { status: 'pending', hold_reason: 'waiting: tmux is not answering' });
  assert.equal(w.sent.length, 0);
  assert.deepEqual(all(w.db, "SELECT detail FROM events WHERE kind = 'error'"), [], 'one problem, not an error for each task and step');
  assert.ok(one(w.db, "SELECT 1 FROM settings WHERE key = 'last_pass_at'"), 'the pass went through to its end');
  const items = attention(w.c);
  assert.equal(items[0]?.kind, 'tmux', 'first: nothing moves until it answers');
  assert.equal(items[0]?.section, 'wrong');
  assert.match(items[0]!.text, /tmux has not answered Callboard/);
  assert.match(items[0]!.action, /list-sessions/);
  assert.equal(items.filter((i) => i.kind === 'tmux').length, 1);
  assert.deepEqual(items.filter((i) => i.kind === 'handoff-blocked'), [], 'not once more for every prompt that waits');

  w.silent.all = false;
  tick(w.c);
  assert.deepEqual(stuckItems(w), []);
  assert.equal(review(w.db).status, 'sent');
  assert.equal(w.sent.length, 1);
});

test('a tmux that stops answering just before Callboard would type holds the prompt, and is reported', (t) => {
  const w = world(t);
  w.silent.settled = true;
  tick(w.c);
  assert.deepEqual({ ...review(w.db) }, { status: 'pending', hold_reason: 'waiting: tmux is not answering' });
  assert.equal(stuckItems(w).length, 1);
});

test('a prompt tmux stopped answering for is uncertain: never typed again by itself, and settled by its receipt', (t) => {
  const w = world(t);
  Object.assign(w.refuse, { detail: 'tmux did not answer within 10s', unsure: true });
  tick(w.c);
  const h = one<{ id: number; status: string; launch_id: number; sending_at: string }>(w.db, "SELECT id, status, launch_id, sending_at FROM handoffs WHERE kind = 'first-review'")!;
  assert.equal(h.status, 'uncertain');
  assert.equal(h.launch_id, 1);
  assert.ok(h.sending_at);
  assert.match(review(w.db).hold_reason!, new RegExp(`tmux stopped answering while Callboard typed it.*callboard handoff resolve H${h.id} --delivered\\|--resend`));
  w.refuse.detail = null;
  tick(w.c);
  tick(w.c);
  assert.equal(w.sent.length, 0, 'not sent again');
  assert.equal(review(w.db).status, 'uncertain');
  // It had arrived: the session's prompt hook reports its marker.
  writeSpool('hook', { launch: 1, harness: 'claude', event: 'UserPromptSubmit', session_id: 'sess-1', typed: false, nonces: [`[callboard handoff H${h.id}]`], at: new Date().toISOString() });
  tick(w.c);
  assert.equal(review(w.db).status, 'sent');
  assert.equal(w.sent.length, 0);
});

test("a live session's scratch stays while tmux does not answer", (t) => {
  const w = world(t);
  const lanes = join(process.env['CALLBOARD_HOME']!, 'lanes');
  const dir = join(lanes, 'acme', `${homeTagOf(process.env['CALLBOARD_HOME']!)}demo-1-reviewer-L1`);
  mkdirSync(dir, { recursive: true });
  w.silent.all = true;
  assert.throws(() => removeEndedScratch(w.c, [lanes]), TmuxTimeout);
  assert.ok(existsSync(dir));
});

test('a launch tmux did not answer for stays requested, refuses a second, and is settled by the next look', (t) => {
  const w = world(t);
  // A solo task: one role, and no review thread.
  const profile = join(process.env['CALLBOARD_HOME']!, 'fake-profile');
  mkdirSync(profile);
  const repo = join(process.env['CALLBOARD_HOME']!, 'two');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: repo });
  execFileSync('git', ['branch', 'feat/two'], { cwd: repo });
  run(w.db, "UPDATE clients SET fake_profile = ? WHERE name = 'acme'", profile);
  run(w.db, "INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES ('demo.2', 'demo', ?, 'feat/two', ?)", repo, AT);
  run(w.db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status) VALUES ('demo.2.worker', 'demo.2', 'worker', 'fake', ?, 'fake-worker', ?, 'planned')", join(repo, '.callboard-worktrees', 'feat-two-worker'), profile);
  const p = () => q.participant(w.db, 'demo.2.worker')!;
  // It stops answering as the session is started; before that, the launch would wait.
  w.silent.launch = true;
  const r = launchParticipant(w.db, w.c.adapter, p(), { force: true });
  w.silent.all = true;
  assert.ok(r.launch, r.outcome);
  assert.match(r.outcome, /^started .*tmux did not answer/);
  const l = () => ({ ...one<{ status: string; adapter_ref: string }>(w.db, 'SELECT status, adapter_ref FROM launches WHERE id = ?', r.launch!)! });
  assert.equal(l().status, 'requested');
  assert.equal(p().status, 'launching');
  assert.match(launchParticipant(w.db, w.c.adapter, p(), { force: true }).outcome, /^refused: launch L\d+ is requested/);
  assert.throws(() => abandonLaunch(w.db, w.c.adapter, r.launch!), TmuxTimeout);
  assert.equal(l().status, 'requested', 'giving it up changes nothing while its session may be coming up');
  // tmux answers, and the session is there.
  w.silent.all = false;
  w.seen.inspect = { ...w.seen.inspect!, launchId: r.launch! };
  reconcileLaunches(w.c);
  assert.equal(l().status, 'started');
  assert.equal(p().adapter_tag, 'tag');
});

test('a launch that waited for tmux and is then blocked waits no more, so the next one gets its turn', (t) => {
  const w = world(t);
  const home = process.env['CALLBOARD_HOME']!;
  const profile = join(home, 'fake-profile');
  mkdirSync(profile);
  run(w.db, "UPDATE clients SET fake_profile = ?, codex_profile = ? WHERE name = 'acme'", profile, profile);
  // Three failed roles: the first's plan names a profile that is not bound; the second's harness cannot turn its task's plugin off; the third can start.
  for (const [id, harness, prof] of [['demo.2', 'codex', '/not/bound'], ['demo.3', 'codex', profile], ['demo.4', 'fake', profile]] as const) {
    const repo = join(home, id);
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: repo });
    execFileSync('git', ['branch', 'feat/w'], { cwd: repo });
    run(w.db, "INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES (?, 'demo', ?, 'feat/w', ?)", id, repo, AT);
    run(w.db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status) VALUES (?, ?, 'worker', ?, ?, 'worker', ?, 'failed')", `${id}.worker`, id, harness, join(repo, '.callboard-worktrees', 'w'), prof);
  }
  run(w.db, `UPDATE tasks SET plugins_off = '["extra@market"]' WHERE id = 'demo.3'`);
  const waiting = () => ['demo.2', 'demo.3', 'demo.4'].filter((id) => waitOf(w.db, `${id}.worker`));
  w.silent.all = true;
  for (const id of ['demo.2', 'demo.3', 'demo.4']) assert.match(launchParticipant(w.db, w.c.adapter, q.participant(w.db, `${id}.worker`)!, { force: true }).outcome, /^waiting: /);
  assert.deepEqual(waiting(), ['demo.2', 'demo.3', 'demo.4']);
  w.silent.all = false;
  startWaiting(w.c);
  assert.deepEqual(waiting(), ['demo.3', 'demo.4'], 'blocked once, and said so');
  startWaiting(w.c);
  startWaiting(w.c);
  assert.deepEqual(waiting(), []);
  assert.equal(q.latestLaunch(w.db, 'demo.4.worker')?.status, 'started');
});

test('while tmux does not answer, the attach line says so and does not call the session gone', (t) => {
  const w = world(t);
  w.silent.all = true;
  const a = attachOf(w.c, 'demo.1.reviewer', 'reviewer');
  assert.match(a.note, /tmux is not answering/);
  assert.doesNotMatch(a.note, /is gone/);
});

test('callboard cleanup of a session refuses with a plain error while tmux does not answer, and keeps the finding', (t) => {
  const w = world(t);
  run(w.db, "INSERT INTO cleanup_findings (key, kind, subject, detail, found_at) VALUES ('session:cb1a2b-demo-9-author-L9', 'session', 'cb1a2b-demo-9-author-L9', 'left over', ?)", AT);
  w.silent.all = true;
  const r = runInProcess(['cleanup', 'session', 'cb1a2b-demo-9-author-L9'], { cwd: process.env['CALLBOARD_HOME']!, env: { ...process.env }, adapter: w.c.adapter, db: w.db });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /tmux did not answer within 10s, so this command stopped/);
  assert.doesNotMatch(r.stderr, /\n\s+at /, 'no stack trace');
  assert.ok(one(w.db, "SELECT 1 FROM cleanup_findings WHERE key = 'session:cb1a2b-demo-9-author-L9'"));
});

/** A message the developer delivered to the reviewer: a handoff that goes with delivery off too. */
const message = (db: DB) =>
  run(db, "INSERT INTO handoffs (task_id, trigger_key, kind, to_participant, branch, base_round, prompt, status, created_at) VALUES ('demo.1', 'message:X1', 'message', 'demo.1.reviewer', 'feat/x', 0, 'News.', 'pending', ?)", AT);

/** Its first question to tmux in a pass goes unanswered; every later one is answered, as once the adapter's pause is over. */
function firstAskSilent(w: World): () => void {
  const a = w.c.adapter as unknown as { timeouts: number; sessions: () => Map<string, unknown> };
  const answers = a.sessions;
  a.sessions = () => {
    a.timeouts++;
    throw new TmuxTimeout('tmux did not answer within 10s');
  };
  return () => void (a.sessions = answers);
}

for (const delivery of [1, 0]) {
  test(`a pass that found tmux stuck types nothing for the rest of it, though tmux answers again, with delivery ${delivery ? 'on' : 'off'}: the next pass does`, (t) => {
    const w = world(t);
    run(w.db, 'UPDATE initiatives SET delivery = ?', delivery);
    if (!delivery) message(w.db);
    const answers = firstAskSilent(w);
    tick(w.c);
    assert.equal(w.sent.length, 0);
    const h = () => one<{ status: string; hold_reason: string | null }>(w.db, 'SELECT status, hold_reason FROM handoffs ORDER BY id LIMIT 1')!;
    assert.deepEqual({ ...h() }, { status: 'pending', hold_reason: 'waiting: tmux is not answering' }, 'made, and waiting');
    answers();
    tick(w.c);
    assert.equal(w.sent.length, 1);
    assert.equal(h().status, 'sent');
  });
}

test('a send tmux stopped answering for is the last of its pass, though tmux answers the next', (t) => {
  const w = world(t);
  message(w.db);
  const a = w.c.adapter as unknown as { timeouts: number; deliver: (ref: string, text: string) => object };
  let typed = 0;
  a.deliver = () => {
    if (typed++) return { accepted: true, detail: 'pasted and submitted' };
    a.timeouts++;
    return { accepted: false, unsure: true, detail: 'tmux did not answer within 10s' };
  };
  tick(w.c);
  assert.equal(typed, 1);
});

// ---------------------------------------------------------------- an advisor's or the writer's refused signal (I387)

/** Makes the stub's one session the advisor's or the writer's, on launch 10, working on its item. */
function standing(w: World, role: 'advisor' | 'writer'): string {
  const id = `${role}-acme.${role}`;
  // A profile of its own, so that a fresh session could start.
  const profile = join(process.env['CALLBOARD_HOME']!, 'claude');
  mkdirSync(profile);
  run(w.db, "UPDATE clients SET claude_profile = ? WHERE name = 'acme'", profile);
  run(w.db, "UPDATE participants SET status = 'external', adapter_ref = NULL WHERE id = 'demo.1.reviewer'");
  run(w.db, `INSERT INTO initiatives (id, name, client, lifecycle, delivery, created_at) VALUES ('${role}-acme', 'Acme', 'acme', '${role}', 1, ?)`, AT);
  run(w.db, `INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES ('${role}-acme', '${role}-acme', '/r', 'x', ?)`, AT);
  run(w.db, `INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status, adapter_ref, adapter_tag, harness_session, verified)
             VALUES (?, '${role}-acme', '${role}', 'claude', '/r', 'claude-${role}', '/p/claude', 'running', 'ref', 'tag', 'sess-10', 1)`, id);
  run(w.db, "INSERT INTO launches (id, participant_id, status, adapter_ref, harness_session, requested_at, started_at) VALUES (10, ?, 'confirmed', 'ref', 'sess-10', ?, ?)", id, AT, AT);
  w.seen.inspect = w.seen.settled = { ...w.seen.inspect!, launchId: 10 };
  run(w.db, "INSERT INTO prefs (layer, scope, key, value, set_at) VALUES ('client', 'acme', 'advisor.standby', '0', ?), ('client', 'acme', 'advisor.max-sessions', '1', ?), ('client', 'acme', 'advisor.harness', 'claude', ?), ('client', 'acme', 'writer.harness', 'claude', ?), ('client', 'acme', 'writer', 'on', ?)", AT, AT, AT, AT, AT);
  hook(w, id, 'UserPromptSubmit');
  if (role === 'advisor') {
    run(w.db, "INSERT INTO advisor_sessions (participant, client, task_id, item, round, assigned_at, launch_id) VALUES (?, 'acme', 'demo.1', 'briefing:demo.1', 1, ?, 10)", id, AT);
    run(w.db, "INSERT INTO briefings (task_id, round, commit_sha, client, status, advisor, launch_id, created_at, started_at) VALUES ('demo.1', 1, 'abc', 'acme', 'briefing', ?, 10, ?, ?)", id, AT, AT);
  } else {
    run(w.db, "INSERT INTO writer_inputs (client, kind, text, status, launch_id, created_at, started_at) VALUES ('acme', 'request', 'Explain it', 'working', 10, ?, ?), ('acme', 'request', 'And this', 'waiting', NULL, ?, NULL)", AT, AT, AT);
  }
  return id;
}

let events = 0;
const hook = (w: World, id: string, event: string) =>
  run(w.db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, session_id, payload) VALUES (?, ?, 10, ?, 'claude', ?, 'sess-10', ?)",
    `own-${++events}`, new Date(nowMs()).toISOString(), id, event, JSON.stringify({ nonces: ['[callboard launch L10]'], typed: false }));
const signal = (kind: string, participant: string, data: object, launch: string | null = '10') =>
  writeSpool(kind, { participant, launch, at: new Date(nowMs()).toISOString(), ...data });
const items = (w: World) => attention(w.c).filter((i) => i.kind === 'signal-rejected');
const live = (w: World) => one<{ status: string }>(w.db, 'SELECT status FROM launches WHERE id = 10')!.status;

test("an advisor's refused signal is told to its session once its turn ends, and not to the developer; its briefing goes on (I387)", (t) => {
  const w = world(t);
  const id = standing(w, 'advisor');
  signal('briefing', id, { task: 'demo.1', text: 'No headings at all.' });
  tick(w.c);
  assert.equal(w.sent.length, 0, 'its turn is not over');
  assert.deepEqual(items(w), []);
  hook(w, id, 'Stop');
  tick(w.c);
  assert.equal(w.sent.length, 1);
  assert.match(w.sent[0]!, /Callboard refused the briefing you sent, and recorded nothing of it\.\nWhy: briefing submit: /);
  assert.match(w.sent[0]!, /send it again with callboard briefing submit\./);
  assert.doesNotMatch(w.sent[0]!, /callboard ask/, 'an advisor sends no task signal');
  assert.deepEqual(items(w), []);
  assert.equal(one<{ status: string }>(w.db, 'SELECT status FROM briefings')!.status, 'briefing');
  // The same again, once told: the developer sees it.
  signal('briefing', id, { task: 'demo.1', text: 'No headings at all.' });
  hook(w, id, 'Stop');
  tick(w.c);
  assert.equal(items(w).length, 1);
});

test("a refusal from an advisor's first turn, before its launch is confirmed as with Codex, waits for the session too (I387)", (t) => {
  const w = world(t);
  const id = standing(w, 'advisor');
  run(w.db, "UPDATE participants SET status = 'launching', verified = 0 WHERE id = ?", id);
  signal('briefing', id, { task: 'demo.1', text: 'No headings at all.' });
  ingestSpool(w.c);
  assert.deepEqual(items(w), []);
  run(w.db, "UPDATE participants SET status = 'running', verified = 1 WHERE id = ?", id);
  hook(w, id, 'Stop');
  tick(w.c);
  assert.match(w.sent.join(), /Callboard refused the briefing you sent/);
});

test("an idle advisor with a refusal's notice waiting is not replaced for other work before it reads it (I387)", (t) => {
  const w = world(t);
  const id = standing(w, 'advisor');
  run(w.db, "UPDATE briefings SET status = 'written', written_at = ?, text = 'x'", AT);
  run(w.db, "INSERT INTO advisor_consults (client, item, question, asked_at, status) VALUES ('acme', 'idea:I1', 'Worth it?', ?, 'waiting')", AT);
  signal('briefing-docs', id, { task: 'demo.1', text: '' });
  // Its turn ended with the notice still to come: the briefing's work is done, so its slot would be free.
  hook(w, id, 'Stop');
  tick(w.c);
  assert.equal(live(w), 'confirmed');
  const consult = one<{ status: string; reason: string }>(w.db, 'SELECT status, reason FROM advisor_consults')!;
  assert.equal(consult.status, 'waiting');
  assert.match(consult.reason, /it is about to be told of a signal Callboard refused/);
  assert.match(w.sent.join('\n'), /Callboard refused the note for the docs you sent/);
  // It reads it: busy until that turn ends.
  tick(w.c);
  assert.equal(live(w), 'confirmed');
});

test('a refusal is told only to the session that sent it: after a restart, or with no launch named, the developer sees it (I387)', (t) => {
  let w = world(t);
  let id = standing(w, 'advisor');
  signal('briefing', id, { task: 'demo.1', text: 'No headings at all.' });
  tick(w.c);
  assert.deepEqual(items(w), []);
  run(w.db, "UPDATE launches SET status = 'ended' WHERE id = 10");
  run(w.db, "INSERT INTO launches (id, participant_id, status, adapter_ref, harness_session, requested_at, started_at) VALUES (11, ?, 'confirmed', 'ref', 'sess-11', ?, ?)", id, AT, AT);
  w.seen.inspect = w.seen.settled = { ...w.seen.inspect!, launchId: 11 };
  tick(w.c);
  assert.equal(w.sent.length, 0);
  assert.equal(items(w).length, 1);

  w = world(t);
  id = standing(w, 'advisor');
  signal('briefing', id, { task: 'demo.1', text: 'No headings at all.' }, null);
  tick(w.c);
  assert.equal(items(w).length, 1);
});

test("a writer's refused decision asks nothing of the developer while the writer is told and corrects it; a turn that then decides nothing does (I387)", (t) => {
  const w = world(t);
  const id = standing(w, 'writer');
  // Not long at it, or it would be listed for that.
  run(w.db, "UPDATE writer_inputs SET started_at = ? WHERE status = 'working'", new Date(nowMs() - 1000).toISOString());
  const about = () => attention(w.c).filter((i) => i.kind.startsWith('writer') || i.kind === 'signal-rejected').map((i) => i.kind);
  signal('writer-close', id, { input: 'W9', because: 'nothing to change' });
  hook(w, id, 'Stop');
  tick(w.c);
  assert.match(w.sent.join(), /Callboard refused the reason to close the input you sent/);
  assert.deepEqual(about(), []);
  hook(w, id, 'UserPromptSubmit');
  tick(w.c);
  assert.deepEqual(about(), []);
  hook(w, id, 'Stop');
  tick(w.c);
  assert.deepEqual(about(), ['writer-waiting']);
});

test("the writer's refused signal is told to its session, which the next input does not replace before it has read it (I387)", (t) => {
  const w = world(t);
  const id = standing(w, 'writer');
  signal('writer-close', id, { input: 'W1', because: 'nothing to change' });
  signal('writer-memory', id, { action: 'remember', note_kind: 'voice', topic: 'x', text: 'y', because: '' });
  hook(w, id, 'Stop');
  tick(w.c);
  assert.match(w.sent.join('\n'), /Callboard refused the change to your notes you sent/);
  assert.match(w.sent.join('\n'), /ask the developer: callboard ask --task writer-acme/);
  assert.equal(live(w), 'confirmed', 'W2 waits');
  assert.deepEqual(items(w), []);
  tick(w.c);
  assert.equal(live(w), 'confirmed', 'it is reading it');
  // Its turn on the notice ends: the next input takes the slot.
  hook(w, id, 'Stop');
  tick(w.c);
  assert.notEqual(live(w), 'confirmed');
});

/** The stub session's launch 10 not confirmed yet, or confirmed late, as on a slow network. */
function startIs(w: World, id: string, status: 'launching' | 'unconfirmed' | 'ambiguous' | 'confirmed' | 'failed'): void {
  const [launch, participant] = status === 'launching' ? ['started', 'launching'] : status === 'confirmed' ? ['confirmed', 'running'] : [status, status];
  run(w.db, 'UPDATE launches SET status = ?, started_at = ? WHERE id = 10', launch, new Date(nowMs()).toISOString());
  run(w.db, 'UPDATE participants SET status = ?, verified = ? WHERE id = ?', participant, status === 'confirmed' ? 1 : 0, id);
}

for (const before of ['launching', 'unconfirmed', 'ambiguous'] as const) {
  for (const role of ['writer', 'advisor'] as const) {
    test(`a refusal of what the ${role}'s session sent while its launch was ${before} waits while the launch is unconfirmed, and is told once it is confirmed (I512)`, (t) => {
      const w = world(t);
      const id = standing(w, role);
      startIs(w, id, before);
      signal(role === 'writer' ? 'writer-close' : 'briefing', id, role === 'writer' ? { input: 'W9', because: 'nothing to change' } : { task: 'demo.1', text: 'No headings at all.' });
      ingestSpool(w.c);
      startIs(w, id, 'unconfirmed');
      hook(w, id, 'Stop');
      tick(w.c);
      assert.deepEqual([w.sent, items(w)], [[], []], 'nothing is typed yet, and nothing is asked of the developer');
      assert.equal(one<{ status: string }>(w.db, "SELECT status FROM handoffs WHERE kind = 'signal-rejected'")?.status, 'pending');
      startIs(w, id, 'confirmed');
      tick(w.c);
      assert.match(w.sent.join('\n'), /Callboard refused the (reason to close the input|briefing) you sent/);
      assert.deepEqual(items(w), []);
    });
  }
}

test("a refusal of what a task's own session sent while its launch was unconfirmed waits for it too (I512)", (t) => {
  const w = world(t);
  const is = (launch: string, participant: string) => {
    run(w.db, 'UPDATE launches SET status = ? WHERE id = 1', launch);
    run(w.db, "UPDATE participants SET status = ? WHERE id = 'demo.1.reviewer'", participant);
  };
  is('unconfirmed', 'unconfirmed');
  signal('ask', 'demo.1.reviewer', { task: 'demo.9', text: 'Which one?' }, '1');
  ingestSpool(w.c);
  assert.deepEqual(items(w), []);
  is('confirmed', 'running');
  tick(w.c);
  assert.match(w.sent.join('\n'), /Callboard refused the question you sent/);
  assert.deepEqual(items(w), []);
});

test("a notice that waited for an unconfirmed launch is the developer's once that launch failed (I512)", (t) => {
  const w = world(t);
  const id = standing(w, 'writer');
  startIs(w, id, 'unconfirmed');
  signal('writer-close', id, { input: 'W9', because: 'nothing to change' });
  ingestSpool(w.c);
  assert.deepEqual(items(w), []);
  startIs(w, id, 'failed');
  assert.equal(items(w).length, 1);
});

/** A session's refused command, as the CLI records it. */
const refusedAs = (id: string) => (command: string, lane: string, names: object[] = []) =>
  writeSpool('refused', { participant: id, task: id.replace(/\.[^.]*$/, ''), launch: '10', lane, command, reason: 'no', names });

test('a dismissal holds for good: what was refused before it never counts again, however many refusals follow (I466)', (t) => {
  const w = world(t);
  const refused = refusedAs('demo.1.reviewer');
  const next = (command: string, lane: string, names?: object[]) => {
    refused(command, lane, names);
    ingestSpool(w.c);
    sleepSync(5);
    return items(w)[0]?.text ?? null;
  };
  run(w.db, "INSERT INTO clients (name) VALUES ('other')");
  const outside = [{ kind: 'workspace', name: 'other' }];
  const dismiss = () => dismissRejection(w.db, one<{ id: number }>(w.db, "SELECT id FROM rejected_signals WHERE spool_name = 'lane:demo.1.reviewer'")!.id);
  next('status', 'read', outside);
  assert.match(next('status', 'read', outside)!, /refused 2 commands .*: callboard status\./);
  dismiss();
  assert.equal(next('tick', 'developer'), null);
  assert.match(next('cap', 'developer')!, /refused 2 commands .*: callboard tick, callboard cap\./);
  assert.match(next('ack', 'developer')!, /refused 3 commands .*: callboard tick, callboard cap, callboard ack\./);
  assert.match(next('log', 'read', outside)!, /refused 4 commands .*: callboard tick, callboard cap, callboard ack, callboard log\./);
  // Both items say the same but for the outside read.
  const own = () => attention({ ...w.c, session: true }).filter((i) => i.kind === 'signal-rejected').map((i) => i.text);
  assert.match(own()[0]!, /refused 3 commands .*: callboard tick, callboard cap, callboard ack\./);
  dismiss();
  assert.deepEqual(own(), []);
  assert.equal(next('close', 'developer'), null);
  assert.match(next('verdict', 'developer')!, /refused 2 commands .*: callboard close, callboard verdict\./);
  assert.match(next('answer', 'developer')!, /refused 3 commands .*: callboard close, callboard verdict, callboard answer\./);
  // The session told of all of it: the developer's item goes with it, as the two say the same.
  dismissTold(w.db, one<{ id: number }>(w.db, "SELECT id FROM rejected_signals WHERE spool_name = 'lane-own:demo.1.reviewer'")!.id);
  assert.deepEqual(items(w), []);
});

test("a dismissal of an item the session's views never had changes nothing there, and once the session is told of every change the developer's item goes too (I466)", (t) => {
  const row = (w: World, key: string) => one<{ id: number }>(w.db, 'SELECT id FROM rejected_signals WHERE spool_name = ? AND dismissed = 0', `${key}:demo.1.reviewer`)?.id;
  const start = (outside: string) => {
    const w = world(t);
    run(w.db, "INSERT INTO clients (name) VALUES ('other')");
    const own: string[][] = [];
    const next = (command: string, lane: string, names?: object[]) => {
      refusedAs('demo.1.reviewer')(command, lane, names);
      ingestSpool(w.c);
      sleepSync(5);
      own.push(attention({ ...w.c, session: true }).filter((i) => i.kind === 'signal-rejected').map((i) => i.text));
    };
    const outsideRead = () => next('status', 'read', [{ kind: 'workspace', name: outside }]);
    next('tick', 'developer');
    outsideRead();
    const id = row(w, 'lane');
    assert.equal(id !== undefined, outside === 'other');
    if (id) dismissRejection(w.db, id);
    next('cap', 'developer');
    next('ack', 'developer');
    return { w, own, outsideRead };
  };
  // Were its count started over, the session would learn from the developer's dismissal that the name exists.
  const { w, own } = start('other');
  assert.deepEqual(own, start('nosuch').own);
  assert.match(items(w)[0]!.text, /refused 2 commands .*: callboard cap, callboard ack\./, 'the developer dismissed the first');
  dismissTold(w.db, row(w, 'lane-own')!);
  assert.deepEqual(items(w), []);
  // An outside read the session is never told of keeps the developer's.
  const x = start('other');
  x.outsideRead();
  dismissTold(x.w.db, row(x.w, 'lane-own')!);
  assert.match(items(x.w)[0]!.text, /refused 3 commands .*: callboard cap, callboard ack, callboard status\./);
});

test("the memory-maker's next batch says once what it was refused, and nothing of its tries at another workspace, which stay the developer's; a refused proposal of its own adds no notice (I466, I387)", (t) => {
  const w = world(t);
  const id = 'advisor-acme-memory.advisor';
  standing(w, 'advisor');
  run(w.db, "UPDATE briefings SET status = 'off'");
  run(w.db, "INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES ('advisor-acme-memory', 'advisor-acme', '/r', 'y', ?)", AT);
  run(w.db, `INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status, adapter_ref, adapter_tag, harness_session, verified)
             VALUES (?, 'advisor-acme-memory', 'advisor', 'claude', '/r', 'claude-memory-maker', '/p/claude', 'running', 'ref', 'tag', 'sess-10', 1)`, id);
  run(w.db, "UPDATE participants SET status = 'offline', adapter_ref = NULL WHERE id = 'advisor-acme.advisor'");
  run(w.db, 'UPDATE launches SET participant_id = ? WHERE id = 10', id);
  run(w.db, 'UPDATE hook_events SET participant_id = ? WHERE launch_id = 10', id);
  run(w.db, "INSERT INTO clients (name) VALUES ('other')");
  run(w.db, "INSERT INTO advisor_proposals (client, action, kind, topic, text, because, source, proposed_by, status, taken_by, proposed_at) VALUES ('acme', 'add', 'project', 'x', 'y', 'z', 'advisor', 'advisor-acme.advisor', 'waiting', 10, ?)", AT);
  run(w.db, `INSERT INTO handoffs (task_id, trigger_key, kind, to_participant, branch, base_round, prompt, status, created_at, sent_at, launch_id)
             VALUES ('advisor-acme-memory', 'memory:L10', 'memory-proposals', ?, 'y', 0, '', 'received', ?, ?, 10)`, id, AT, AT);
  const refused = refusedAs(id);
  refused('status', 'read', [{ kind: 'workspace', name: 'other' }]);
  refused('tick', 'developer');
  refused('cap', 'developer');
  signal('advisor-propose', id, { note_kind: 'project', topic: 'x', text: 'y', because: 'z' });
  hook(w, id, 'Stop');
  tick(w.c);
  const batch = w.sent.join('\n');
  assert.equal(batch.match(/was refused/g)?.length, 1, batch);
  assert.match(batch, /was refused 2 commands that a session cannot run: callboard tick, callboard cap\./);
  assert.match(batch, /you are the memory-maker/);
  assert.equal(one(w.db, "SELECT 1 FROM handoffs WHERE kind = 'signal-rejected'"), undefined);
  assert.deepEqual(items(w).map((i) => /refused 3 commands .*: callboard status, callboard tick, callboard cap\./.test(i.text)), [true]);
});

test('a requested launch with no session is left alone while the process that asked for it runs, and fails once that has gone', (t) => {
  const w = world(t);
  w.seen.inspect = null;
  const gone = spawnSync('true').pid;
  const at = new Date().toISOString();
  const cases: [string, string, string][] = [
    // With no instance recorded (no /proc), a live pid counts for as long as a launch may take, and no longer.
    [String(process.ppid), at, 'requested'],
    [String(process.ppid), AT, 'failed'],
    [`${process.ppid} another:1`, at, 'failed'],
    [String(gone), at, 'failed'],
    // This process has no launch under way.
    [processMark(), at, 'failed'],
  ];
  for (const [k, [launcher, requested, want]] of cases.entries()) {
    const id = 20 + k;
    run(w.db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status) VALUES (?, 'demo.1', ?, 'claude', '/r', 'h', '/p/claude', 'launching')", `demo.1.h${k}`, `h${k}`);
    run(w.db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at, launcher) VALUES (?, ?, 'requested', ?, ?, ?)", id, `demo.1.h${k}`, `ref-${id}`, requested, launcher);
    reconcileLaunches(w.c);
    assert.equal(one<{ status: string }>(w.db, 'SELECT status FROM launches WHERE id = ?', id)!.status, want, `${launcher} at ${requested}`);
  }
});
