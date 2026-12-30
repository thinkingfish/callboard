// A delegate that types by hand announces it (callboard typing), types, and
// releases the session (callboard release). The release may come before
// Callboard has heard of the prompt: the next pass has not run, Claude Code
// queued it behind a running turn, or Codex reports it only when its turn
// ends. Either way the typing is the delegate's, released once. The
// developer's own typing holds as before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from '../src/spawn.ts';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { openDb, type DB } from '../src/db.ts';
import { all, q, run } from '../src/store.ts';
import { tick, typedHold, type Ctx } from '../src/engine.ts';
import { nowMs, sleepSync } from '../src/clock.ts';
import type { TmuxAdapter } from '../src/adapters/tmux.ts';
import type { SessionInfo } from '../src/adapters/types.ts';
import { holdCausedBy } from '../src/delegate.ts';
import { attention } from '../src/view.ts';
import { frozenClock, tempDir, type Cleanup } from './helpers.ts';
import { runInProcess } from './inprocess.ts';

/** Runs a Callboard command as a session's hook or the developer's shell does, in this process (test/inprocess.ts), which spares starting Node. */
const callboard = (args: string[], stdin?: string) => runInProcess(args, { cwd: process.cwd(), env: { ...process.env }, ...(stdin === undefined ? {} : { stdin }) });

const BIN = join(import.meta.dirname, '..', 'bin', 'callboard');

/** The same through bin/callboard, a process of its own that reads its real standard input, as a harness runs its hooks: one test of each harness takes it. */
const binary: typeof callboard = (args, stdin) => {
  const r = spawnSync(BIN, args, { env: process.env, encoding: 'utf8', input: stdin ?? '' });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, out: r.stdout + r.stderr };
};
const PID = 'demo.1.author';
const S = 1000;
const MIN = 60 * S;

interface World {
  db: DB;
  c: Ctx;
  advance: (ms: number) => void;
  /** Runs a Callboard command, from the developer's shell. */
  cb: (...args: string[]) => { status: number | null; out: string };
  /** Claude: the prompt hook fires for this prompt now. */
  submits: (prompt: string) => void;
  /** Claude: its turn ends now. */
  stops: () => void;
  /** Claude: a line in the transcript, stamped now. */
  transcript: (line: Record<string, unknown>) => void;
  /** Codex: the session takes a prompt now, as its rollout records it. */
  takes: (prompt: string) => void;
  /** Codex: its turn ends now: its notify reports every message it took so far, or those given, as a compacted thread does. */
  turnEnds: (messages?: string[]) => void;
}

/** A delivery-on task with one live author session of the harness, with claude-lead delegated own-holds. The clock is frozen: only the test moves it. */
function world(tc: Cleanup, harness: 'claude' | 'codex', by = callboard): World {
  const home = tempDir(tc);
  process.env['CALLBOARD_HOME'] = home;
  process.env['TMPDIR'] = home;
  for (const k of ['CALLBOARD_PARTICIPANT', 'CALLBOARD_TASK', 'CALLBOARD_LAUNCH']) delete process.env[k];
  const clock = frozenClock(tc, home);
  const repo = join(home, 'repo');
  const profile = join(home, 'profile');
  mkdirSync(repo);
  const log = harness === 'codex' ? join(profile, 'sessions', '2026', '01', '01', 'rollout-2026-01-01T00-00-00-thread-1.jsonl') : join(profile, 'projects', 'p', 'thread-1.jsonl');
  mkdirSync(dirname(log), { recursive: true });
  const iso = () => new Date(nowMs()).toISOString();
  const line = (l: Record<string, unknown>) => appendFileSync(log, `${JSON.stringify({ timestamp: iso(), ...l })}\n`);
  writeFileSync(log, '');
  // Codex begins with session_meta, then a user message of its own that its notify never reports (the project's instructions).
  const userItem = (text: string) => line({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
  if (harness === 'codex') {
    line({ type: 'session_meta', payload: { id: 'thread-1', source: 'cli' } });
    userItem('# AGENTS.md instructions');
  }
  const db = openDb(join(home, 'callboard.db'));
  tc.after(() => db.close());
  const t = '2026-01-01T00:00:00.000Z';
  run(db, `INSERT INTO clients (name, ${harness}_profile) VALUES ('acme', ?)`, profile);
  run(db, "INSERT INTO initiatives (id, name, client, delivery, created_at) VALUES ('demo', 'Demo', 'acme', 1, ?)", t);
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES ('demo.1', 'demo', ?, 'feat/demo', ?)", repo, t);
  run(db, `INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status, adapter_ref, adapter_tag, harness_session, verified)
           VALUES (?, 'demo.1', 'author', ?, ?, 'an-author', ?, 'running', 'ref', 'tag', 'thread-1', 1)`, PID, harness, repo, profile);
  run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status) VALUES ('demo.1.reviewer', 'demo.1', 'reviewer', 'claude', ?, 'me-reviewer', '/p', 'external')", repo);
  run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, harness_session, requested_at) VALUES (1, ?, 'confirmed', 'ref', 'thread-1', ?)", PID, t);
  for (const agent of ['claude-lead', 'codex-lead']) run(db, "INSERT INTO delegations (agent, kind, layer, scope, client, set_at) VALUES (?, 'own-holds', 'initiative', 'demo', 'acme', ?)", agent, t);
  const info = (): SessionInfo => ({ tag: 'tag', launchId: 1, alive: true, exitStatus: null, screen: '› ', rawScreen: '› ' });
  const adapter = {
    inspect: info,
    status: info,
    screenLooksIdle: () => ({ idle: true, why: 'empty input prompt with no dialog' }),
    settledIdle: () => ({ idle: true, why: 'empty input prompt with no dialog', info: info() }),
    deliver: () => ({ accepted: true, detail: 'pasted and submitted' }),
    attachCommand: (ref: string) => `tmux attach -t '=${ref}'`,
    readCommand: (ref: string) => `tmux capture-pane -p -J -S -80 -t '=${ref}:'`,
    sessions: () => new Map(),
  } as unknown as TmuxAdapter;
  const command = (args: string[], input?: string) => {
    const r = by(args, input);
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const hook = (ev: Record<string, unknown>) => assert.equal(command(['hook', 'claude', '--launch', '1'], JSON.stringify({ ...ev, session_id: 'thread-1', transcript_path: log })).status, 0);
  const taken: string[] = [];
  const w: World = {
    db, c: { db, adapter, out: () => {} }, advance: clock.advance,
    cb: (...args) => command(args),
    submits: (prompt) => hook({ hook_event_name: 'UserPromptSubmit', prompt }),
    stops: () => hook({ hook_event_name: 'Stop' }),
    transcript: line,
    takes: (prompt) => {
      taken.push(prompt);
      userItem(prompt);
    },
    turnEnds: (messages = taken) => assert.equal(command(['hook', 'codex', '--launch', '1', JSON.stringify({ type: 'agent-turn-complete', 'thread-id': 'thread-1', 'input-messages': messages })]).status, 0),
  };
  // The briefing's turn is over.
  const briefing = '[callboard launch L1]\nYou are the author on Callboard task demo.1 ...';
  if (harness === 'codex') {
    w.takes(briefing);
    sleepSync(S);
    w.turnEnds();
  } else {
    w.submits(briefing);
    sleepSync(S);
    w.stops();
  }
  tick(w.c);
  w.advance(20 * MIN);
  return w;
}

const author = (w: World) => q.participant(w.db, PID)!;
const typedItems = (w: World) => attention(w.c).filter((i) => i.kind === 'typed');
const announce = (w: World, agent = 'claude-lead') => {
  assert.equal(w.cb('typing', PID, '--as', agent).status, 0);
  w.advance(S);
};
const release = (w: World, agent = 'claude-lead') => {
  w.advance(S);
  const r = w.cb('release', PID, '--as', agent);
  w.advance(S);
  return r;
};

test('Claude: a release before the pass that records the hold is remembered, so no [typed] item appears', (t) => {
  const w = world(t, 'claude', binary);
  announce(w);
  w.submits('Please rebase onto main.');
  const r = release(w);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /demo\.1\.author released; the next pass will not hold it/);
  tick(w.c);
  assert.deepEqual(typedItems(w), []);
  assert.equal(typedHold(w.db, author(w)), null);
  assert.match(all<{ detail: string }>(w.db, "SELECT detail FROM events WHERE kind = 'released'").at(-1)?.detail ?? '', /claude-lead/);
});

test('Claude: a hold recorded before the release is listed as the delegate\'s, and its release ends it', (t) => {
  const w = world(t, 'claude');
  announce(w);
  w.submits('Please rebase onto main.');
  tick(w.c);
  const [item, ...more] = typedItems(w);
  assert.equal(more.length, 0);
  assert.equal(item?.delegated?.agent, 'claude-lead');
  assert.match(item!.text, /was typed into at .* by claude-lead/);
  assert.match(w.cb('status').out, /by claude-lead, held until: callboard release demo\.1\.author --as claude-lead/);
  const r = release(w);
  assert.equal(r.status, 0, r.out);
  tick(w.c);
  assert.deepEqual(typedItems(w), []);
});

test('Claude: a prompt whose hook ran just after the release is the one released; the next prompt is the developer\'s', (t) => {
  const w = world(t, 'claude');
  announce(w);
  assert.equal(release(w).status, 0);
  w.submits('Please rebase onto main.');
  tick(w.c);
  assert.deepEqual(typedItems(w), []);
  w.advance(2 * S);
  w.submits('What are you working on?');
  tick(w.c);
  assert.equal(typedItems(w).length, 1);
  assert.equal(holdCausedBy(w.db, author(w)), null);
});

test('Claude: the developer\'s typing after the delegate\'s early release holds as the developer\'s, though one pass reads both', (t) => {
  const w = world(t, 'claude');
  announce(w);
  w.submits('Please rebase onto main.');
  assert.equal(release(w).status, 0);
  w.submits('What are you working on?');
  tick(w.c);
  const [item] = typedItems(w);
  assert.ok(item, 'held');
  assert.equal(item.delegated, undefined);
  assert.equal(w.cb('release', PID, '--as', 'claude-lead').status, 2);
});

test('Claude: a prompt announced, released, and reported long after with nothing to say when it was typed is still the delegate\'s to release', (t) => {
  const w = world(t, 'claude');
  announce(w);
  assert.equal(release(w).status, 0);
  w.advance(5 * MIN);
  w.submits('Please rebase onto main.');
  tick(w.c);
  assert.equal(typedItems(w)[0]?.delegated?.agent, 'claude-lead', 'held, since the developer may have typed it, but not listed as theirs');
  assert.equal(release(w).status, 0);
  assert.deepEqual(typedItems(w), []);
});

test('Claude: a prompt queued behind a long turn counts from when it was typed, not from when the session took it', (t) => {
  const w = world(t, 'claude');
  const queued = (content: string) => w.transcript({ type: 'queue-operation', operation: 'enqueue', sessionId: 'thread-1', content });
  // Not released: the delegate's, 25 minutes on.
  announce(w);
  queued('Please rebase onto main.');
  w.advance(25 * MIN);
  w.submits('Please rebase onto main.');
  w.transcript({ type: 'queue-operation', operation: 'remove', sessionId: 'thread-1', content: 'Please rebase onto main.' });
  tick(w.c);
  assert.equal(typedItems(w)[0]?.delegated?.agent, 'claude-lead');
  assert.equal(release(w).status, 0);
  // Released while it waits: never held. The session took it at the end of its turn, joined with the developer's, which holds.
  w.advance(MIN);
  announce(w);
  queued('Then run the check.');
  assert.equal(release(w).status, 0);
  w.advance(25 * MIN);
  w.transcript({ type: 'queue-operation', operation: 'dequeue', sessionId: 'thread-1' });
  w.submits('Then run the check.');
  tick(w.c);
  assert.deepEqual(typedItems(w), []);
  announce(w);
  queued('And push nothing.');
  assert.equal(release(w).status, 0);
  queued('Why not?');
  w.advance(25 * MIN);
  w.submits('And push nothing.\nWhy not?');
  tick(w.c);
  assert.equal(typedItems(w).length, 1);
  assert.equal(holdCausedBy(w.db, author(w)), null);
  // Only times leave the hook.
  assert.equal(all(w.db, "SELECT 1 FROM hook_events WHERE payload LIKE '%rebase%' OR payload LIKE '%Why not%'").length, 0);
});

test('Codex: typing announced before a turn longer than the claim\'s window is the delegate\'s when the turn ends', (t) => {
  const w = world(t, 'codex');
  announce(w);
  w.takes('Please rebase onto main.');
  w.advance(45 * MIN);
  w.turnEnds();
  tick(w.c);
  const [item] = typedItems(w);
  assert.equal(item?.delegated?.agent, 'claude-lead');
  assert.equal(item!.delegated!.stale, false, 'the delegate has had it only since the turn ended');
  assert.equal(release(w).status, 0);
  assert.deepEqual(typedItems(w), []);
});

test('Codex: a release while the turn still runs is remembered until the turn ends', (t) => {
  const w = world(t, 'codex', binary);
  announce(w);
  w.takes('Please rebase onto main.');
  const r = release(w);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /demo\.1\.author released; the next pass will not hold it/);
  tick(w.c);
  w.advance(25 * MIN);
  w.turnEnds();
  tick(w.c);
  assert.deepEqual(typedItems(w), []);
});

test('Codex: what the developer typed into the same turn holds as theirs, before the delegate\'s typing or after its release', (t) => {
  for (const first of ['developer', 'delegate']) {
    const w = world(t, 'codex');
    if (first === 'developer') {
      w.takes('What are you working on?');
      w.advance(MIN);
    }
    announce(w);
    w.takes('Please rebase onto main.');
    assert.equal(release(w).status, 0);
    if (first === 'delegate') {
      w.advance(MIN);
      w.takes('What are you working on?');
    }
    w.advance(25 * MIN);
    w.turnEnds();
    tick(w.c);
    assert.equal(typedItems(w).length, 1, first);
    assert.equal(holdCausedBy(w.db, author(w)), null, first);
  }
});

test('Codex: an unreleased announcement does not take the developer\'s own message in the turn with it', (t) => {
  const w = world(t, 'codex');
  announce(w);
  w.takes('Please rebase onto main.');
  w.advance(15 * MIN);
  w.takes('What are you working on?');
  w.advance(MIN);
  w.turnEnds();
  tick(w.c);
  assert.equal(holdCausedBy(w.db, author(w)), null);
  assert.equal(w.cb('release', PID, '--as', 'claude-lead').status, 2);
});

test('release --as with nothing announced, or only another delegate\'s typing, is still refused', (t) => {
  const w = world(t, 'claude');
  assert.match(release(w).out, /demo\.1\.author is not held; there is nothing to release/);
  announce(w, 'codex-lead');
  w.submits('Please rebase onto main.');
  const r = release(w);
  assert.equal(r.status, 2);
  assert.match(r.out, /is not held; there is nothing to release/);
  tick(w.c);
  assert.equal(typedItems(w)[0]?.delegated?.agent, 'codex-lead');
  assert.equal(release(w, 'codex-lead').status, 0);
  // Released once: the same announcement releases nothing more.
  assert.match(release(w, 'codex-lead').out, /is not held; there is nothing to release/);
});

test('the developer\'s release covers a delegate\'s announced typing that is not recorded yet', (t) => {
  const w = world(t, 'codex');
  announce(w);
  w.takes('Please rebase onto main.');
  w.advance(MIN);
  assert.equal(w.cb('release', PID).status, 0);
  w.advance(25 * MIN);
  w.turnEnds();
  tick(w.c);
  assert.deepEqual(typedItems(w), []);
});

test('Codex: the developer\'s release while the turn runs covers what the session took before it, though reported when the turn ends', (t) => {
  const w = world(t, 'codex');
  w.takes('What are you working on?');
  w.advance(MIN);
  const r = w.cb('release', PID);
  assert.equal(r.status, 0, r.out);
  w.advance(25 * MIN);
  w.turnEnds();
  tick(w.c);
  assert.equal(typedHold(w.db, author(w)), null);
  assert.deepEqual(typedItems(w), []);
  assert.match(all<{ detail: string }>(w.db, "SELECT detail FROM events WHERE kind = 'typed-released'").at(-1)?.detail ?? '', /before the developer released it/);
});

test('Claude: the developer\'s release covers a prompt still waiting in the session\'s queue', (t) => {
  const w = world(t, 'claude');
  w.transcript({ type: 'queue-operation', operation: 'enqueue', sessionId: 'thread-1', content: 'What are you working on?' });
  w.advance(MIN);
  assert.equal(w.cb('release', PID).status, 0);
  w.advance(25 * MIN);
  w.transcript({ type: 'queue-operation', operation: 'dequeue', sessionId: 'thread-1' });
  w.submits('What are you working on?');
  tick(w.c);
  assert.deepEqual(typedItems(w), []);
});

test('Codex: what the developer types after their release holds, in the same turn or a later one', (t) => {
  for (const turn of ['same', 'later']) {
    const w = world(t, 'codex');
    w.takes('What are you working on?');
    w.advance(MIN);
    assert.equal(w.cb('release', PID).status, 0);
    w.advance(S);
    if (turn === 'later') {
      w.turnEnds();
      tick(w.c);
      assert.deepEqual(typedItems(w), []);
    }
    w.takes('Wait, stop.');
    w.advance(MIN);
    w.turnEnds();
    tick(w.c);
    assert.equal(typedItems(w).length, 1, turn);
    assert.equal(holdCausedBy(w.db, author(w)), null, turn);
  }
});

test('Codex: after the developer\'s release ends an announcement not yet used, the first prompt within 30 s is taken for the announced one', (t) => {
  for (const [wait, held] of [[10 * S, 0], [31 * S, 1]] as const) {
    const w = world(t, 'codex');
    w.takes('What are you working on?');
    w.advance(S);
    announce(w);
    assert.equal(w.cb('release', PID).status, 0);
    w.advance(wait);
    w.takes('Wait, stop.');
    w.advance(MIN);
    w.turnEnds();
    tick(w.c);
    assert.equal(typedItems(w).length, held, `${wait / S} s after the release`);
  }
});

test('Codex: a delegate\'s release of its own hold does not cover what the developer typed into the running turn', (t) => {
  const w = world(t, 'codex');
  announce(w);
  w.takes('Please rebase onto main.');
  w.turnEnds();
  tick(w.c);
  assert.equal(typedItems(w)[0]?.delegated?.agent, 'claude-lead');
  w.advance(15 * MIN);
  w.takes('What are you working on?');
  assert.equal(release(w).status, 0);
  w.advance(MIN);
  w.turnEnds();
  tick(w.c);
  assert.equal(typedItems(w).length, 1);
  assert.equal(holdCausedBy(w.db, author(w)), null);
});

test('Codex: with no record of when the session took a message, the developer\'s release does not cover its later report', (t) => {
  const w = world(t, 'codex');
  w.takes('What are you working on?');
  assert.equal(w.cb('release', PID).status, 0);
  w.advance(MIN);
  w.turnEnds(['[callboard launch L1]\nYou are the author on Callboard task demo.1 ...', 'Not in the rollout.']);
  tick(w.c);
  assert.equal(typedItems(w).length, 1);
});

test('the developer\'s release of a session that is not held says what it covers, and for Codex what it cannot', (t) => {
  const codex = world(t, 'codex');
  for (const first of [true, false]) {
    const { out } = codex.cb('release', PID);
    assert.match(out, first ? /released; it was not held/ : /was already released at/);
    assert.match(out, /A message Codex has not taken yet.*can hold it when the turn ends; check then/);
  }
  const claude = world(t, 'claude');
  const { out } = claude.cb('release', PID);
  assert.match(out, /prompts typed into it before now will not hold it/);
  assert.doesNotMatch(out, /Codex/);
});

test('the developer\'s own typing holds as before, with no announcement or one long past', (t) => {
  for (const harness of ['claude', 'codex'] as const) {
    const w = world(t, harness);
    announce(w);
    w.advance(20 * MIN);
    if (harness === 'claude') w.submits('What are you working on?');
    else {
      w.takes('What are you working on?');
      w.advance(MIN);
      w.turnEnds();
    }
    tick(w.c);
    const [item] = typedItems(w);
    assert.ok(item, harness);
    assert.equal(item.delegated, undefined, harness);
    assert.match(item.action, /callboard release demo\.1\.author$/);
  }
});

test('Codex: confirming a launch drops another thread\'s hold, though the delegate typed into the session and released it', (t) => {
  const w = world(t, 'codex');
  const started = new Date(nowMs()).toISOString();
  run(w.db, "UPDATE launches SET status = 'started', harness_session = NULL, started_at = ? WHERE id = 1", started);
  run(w.db, "UPDATE participants SET status = 'launching', verified = 0, harness_session = NULL WHERE id = ?", PID);
  // A thread no rollout names holds until the session's own is known.
  assert.equal(callboard(['hook', 'codex', '--launch', '1', JSON.stringify({ type: 'agent-turn-complete', 'thread-id': 'sub-1', 'input-messages': ['Read the draft as a new reader.'] })]).status, 0);
  w.advance(MIN);
  announce(w);
  w.takes('Please rebase onto main.');
  assert.equal(release(w).status, 0);
  w.turnEnds();
  tick(w.c);
  assert.equal(author(w).harness_session, 'thread-1', 'confirmed');
  assert.equal(typedHold(w.db, author(w)), null);
});

test('Claude: the developer\'s prompt with the text of one just taken from the queue is not dated by that one, in one pass or two', (t) => {
  for (const passes of [1, 2]) {
    const w = world(t, 'claude');
    announce(w);
    w.transcript({ type: 'queue-operation', operation: 'enqueue', sessionId: 'thread-1', content: 'continue' });
    assert.equal(release(w).status, 0);
    w.advance(25 * MIN);
    w.transcript({ type: 'queue-operation', operation: 'dequeue', sessionId: 'thread-1' });
    w.submits('continue');
    if (passes === 2) {
      tick(w.c);
      assert.deepEqual(typedItems(w), []);
    }
    w.advance(5 * S);
    w.submits('continue');
    tick(w.c);
    assert.equal(typedItems(w).length, 1, `${passes} pass(es)`);
    assert.equal(holdCausedBy(w.db, author(w)), null);
  }
});

test('Codex: a thread reported shorter dates a message by its latest place in the rollout, and never by one already reported', (t) => {
  for (const shown of [true, false]) {
    const w = world(t, 'codex');
    announce(w);
    w.takes('continue');
    assert.equal(release(w).status, 0);
    w.turnEnds();
    tick(w.c);
    assert.deepEqual(typedItems(w), []);
    w.advance(25 * MIN);
    // The developer's, the same text, in a compacted thread; the rollout may not show it.
    if (shown) w.takes('continue');
    w.advance(MIN);
    w.turnEnds(['continue']);
    tick(w.c);
    assert.equal(typedItems(w).length, 1, shown ? 'in the rollout' : 'not in the rollout');
    assert.equal(holdCausedBy(w.db, author(w)), null);
  }
});

test('Codex: another thread\'s prompt is not taken for the announced one', (t) => {
  const w = world(t, 'codex');
  announce(w);
  assert.equal(callboard(['hook', 'codex', '--launch', '1', JSON.stringify({ type: 'agent-turn-complete', 'thread-id': 'sub-1', 'input-messages': ['Read the draft as a new reader.'] })]).status, 0);
  assert.equal(release(w).status, 0);
  w.takes('Please rebase onto main.');
  w.advance(25 * MIN);
  w.turnEnds();
  tick(w.c);
  assert.deepEqual(typedItems(w), []);
});
