// Codex's notify fires when a turn ends, which is also when the session turns
// idle. The pass that ingests that event is the pass that would deliver, so
// the hold must be recorded before delivery in the same tick.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, type DB } from '../src/db.ts';
import { all, run, one, type ParticipantRow } from '../src/store.ts';
import { deliverable, releaseHold, tick, type Ctx } from '../src/engine.ts';
import type { TmuxAdapter } from '../src/adapters/tmux.ts';
import type { SessionInfo } from '../src/adapters/types.ts';
import { promptsOf } from '../src/speakers.ts';
import { readSpool } from '../src/spool.ts';
import { tempDir, type Cleanup } from './helpers.ts';
import { runInProcess } from './inprocess.ts';

/** The environment before any test here changed it: each test puts it back when it ends. */
const ENV_BEFORE = { home: process.env['CALLBOARD_HOME'], tmp: process.env['TMPDIR'] };
/** Runs a Callboard command as a session's hook or the developer's shell does, in this process (test/inprocess.ts), which spares starting Node. */
const callboard = (args: string[], stdin?: string) => runInProcess(args, { cwd: process.cwd(), env: { ...process.env }, ...(stdin === undefined ? {} : { stdin }) });

/** A delivery-on task whose reviewer (Codex unless named) is confirmed, with no turn ended yet. */
function world(tc: Cleanup, harness: 'codex' | 'claude' = 'codex'): { c: Ctx; sent: string[] } {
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
  // The hook runs as a session's would, not as the session running these tests (an author Callboard launched).
  for (const k of ['CALLBOARD_PARTICIPANT', 'CALLBOARD_TASK', 'CALLBOARD_LAUNCH']) delete process.env[k];
  const repo = join(home, 'repo');
  mkdirSync(repo);
  const db: DB = openDb(join(home, 'callboard.db'));
  const t = '2026-01-01T00:00:00.000Z';
  run(db, "INSERT INTO clients (name, codex_profile) VALUES ('acme', '/p/codex')");
  run(db, "INSERT INTO initiatives (id, name, client, delivery, created_at) VALUES ('demo', 'Demo', 'acme', 1, ?)", t);
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES ('demo.1', 'demo', ?, 'feat/demo', ?)", repo, t);
  run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status) VALUES ('demo.1.author', 'demo.1', 'author', 'claude', ?, 'me-author', '/p/claude', 'external')", repo);
  run(db, `INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status, adapter_ref, adapter_tag, harness_session, verified)
           VALUES ('demo.1.reviewer', 'demo.1', 'reviewer', ?, ?, 'codex-reviewer', '/p/codex', 'running', 'ref', 'tag', 'thread-1', 1)`, harness, repo);
  run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, harness_session, requested_at) VALUES (1, 'demo.1.reviewer', 'confirmed', 'ref', 'thread-1', ?)", t);
  run(db, "INSERT INTO submissions (task_id, revision, commit_sha, inputs_json, rounds_before, created_at) VALUES ('demo.1', 'abc', 'abc0000000000000000000000000000000000000', '[]', 0, ?)", t);
  const info: SessionInfo = { tag: 'tag', launchId: 1, alive: true, exitStatus: null, screen: '›', rawScreen: '› ' };
  const sent: string[] = [];
  const adapter = {
    inspect: () => info,
    screenLooksIdle: () => ({ idle: true, why: 'empty input prompt with no dialog' }),
    settledIdle: () => ({ idle: true, why: 'empty input prompt with no dialog', info }),
    deliver: (_ref: string, text: string) => {
      sent.push(text);
      return { accepted: true, detail: 'pasted and submitted' };
    },
    attachCommand: (ref: string) => `tmux attach -t '=${ref}'`,
    sessions: () => new Map(),
  } as unknown as TmuxAdapter;
  return { c: { db, adapter, out: () => {} }, sent };
}

/** Codex's notify for a turn that ended, through the real hook command. */
function notify(inputMessages: string[], thread = 'thread-1'): void {
  const r = callboard(['hook', 'codex', '--launch', '1', JSON.stringify({ type: 'agent-turn-complete', 'thread-id': thread, 'input-messages': inputMessages })]);
  assert.equal(r.status, 0);
}

/** Claude Code's hooks for a turn on one prompt, UserPromptSubmit then Stop, through the real hook command. */
function claudeSubmits(prompt: string): void {
  for (const ev of [{ hook_event_name: 'UserPromptSubmit', prompt }, { hook_event_name: 'Stop' }]) {
    const r = callboard(['hook', 'claude', '--launch', '1'], JSON.stringify({ ...ev, session_id: 'thread-1' }));
    assert.equal(r.status, 0);
  }
}

function handoff(c: Ctx) {
  return one<{ id: number; status: string; hold_reason: string | null }>(c.db, "SELECT id, status, hold_reason FROM handoffs WHERE kind = 'first-review'")!;
}

function hold(c: Ctx) {
  return one<{ typed_at: string | null; typed_hook: string | null }>(c.db, "SELECT typed_at, typed_hook FROM participants WHERE id = 'demo.1.reviewer'")!;
}

test('a turn that ends with a Callboard prompt is delivered to in the same pass', (t) => {
  const { c, sent } = world(t);
  tick(c);
  assert.equal(handoff(c).status, 'pending', 'no turn has ended, so the state is unknown');
  notify(['[callboard launch L1]\nYou are the reviewer ...']);
  tick(c);
  assert.equal(sent.length, 1, 'the pass that ingests the notify delivers');
  assert.equal(handoff(c).status, 'sent');
  assert.equal(hold(c).typed_at, null);
});

test('a turn that ends with a typed prompt is held in the pass that would have delivered', (t) => {
  const { c, sent } = world(t);
  tick(c);
  notify(['what does the retry budget cover?']);
  tick(c);
  assert.equal(sent.length, 0, 'nothing is pasted');
  const h = handoff(c);
  assert.equal(h.status, 'pending');
  assert.match(h.hold_reason ?? '', /codex-reviewer was typed into at .* \(agent-turn-complete\).*callboard release demo\.1\.reviewer/);
  const held = hold(c);
  assert.ok(held.typed_at && held.typed_hook);
  const ev = one<{ payload: string }>(c.db, 'SELECT payload FROM hook_events WHERE spool_name = ?', held.typed_hook!)!;
  assert.doesNotMatch(ev.payload, /retry budget/, 'the prompt text is not stored');

  // Further passes leave it pending; nothing is cancelled or resent.
  tick(c);
  assert.equal(sent.length, 0);
  assert.equal(handoff(c).status, 'pending');
});

test('a turn whose input mixes a Callboard prompt with a typed one is held', (t) => {
  const { c, sent } = world(t);
  tick(c);
  notify(['[callboard launch L1]\nYou are the reviewer ...', 'Wait, explain the retry budget first.']);
  tick(c);
  assert.equal(sent.length, 0, 'the unmarked message holds even though the turn also carries a nonce');
  assert.ok(hold(c).typed_at);
});

test('a turn whose inputs all carry Callboard nonces, or that has no input, does not hold', (t) => {
  const { c, sent } = world(t);
  tick(c);
  notify([]);
  tick(c);
  assert.equal(hold(c).typed_at, null, 'no input message, nothing typed');
  notify(['[callboard launch L1]\nYou are the reviewer ...', '[callboard shadow relay]\nReview request ...']);
  tick(c);
  assert.equal(hold(c).typed_at, null);
  assert.equal(sent.length, 1);
  // The stored event keeps only its fields, nonces, and the internal and typed flags, never the prompt.
  for (const r of all<{ payload: string }>(c.db, "SELECT payload FROM hook_events WHERE harness = 'codex'")) {
    assert.deepEqual(Object.keys(JSON.parse(r.payload)).sort(), ['internal', 'nonces', 'notification_type', 'transcript_path', 'typed']);
  }
});

const TASK_NOTE = '<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>Background command "npm test" completed (exit code 0)</summary>\n</task-notification>';

test('a harness-internal input message does not hold; typed text beside it does', (t) => {
  const { c, sent } = world(t);
  tick(c);
  notify([TASK_NOTE]);
  tick(c);
  assert.equal(hold(c).typed_at, null, 'the harness submitted it, nobody typed');
  assert.equal(sent.length, 1, 'delivery proceeds');
  const ev = all<{ payload: string }>(c.db, "SELECT payload FROM hook_events WHERE harness = 'codex'").map((r) => JSON.parse(r.payload) as { internal: boolean });
  assert.deepEqual(ev.map((p) => p.internal), [true]);
  assert.ok(ev.every((p) => !JSON.stringify(p).includes('npm test')), 'the prompt text is not stored');

  const w = world(t);
  tick(w.c);
  notify([TASK_NOTE, 'Also, what does the retry budget cover?']);
  tick(w.c);
  assert.ok(hold(w.c).typed_at, 'the typed message holds even beside an internal one');
  assert.equal(w.sent.length, 0);

  const x = world(t);
  tick(x.c);
  notify([`${TASK_NOTE}\nAlso, what does the retry budget cover?`]);
  tick(x.c);
  assert.ok(hold(x.c).typed_at, 'text after the notification in the same message holds');
  assert.equal(x.sent.length, 0);
});

// Claude Code raises UserPromptSubmit for prompts it submits by itself, such
// as the <task-notification> fed to the model when a background command
// finishes (shape from a Claude Code 2.1.332 transcript).
test("Claude Code's own UserPromptSubmit, such as a task notification, does not hold; typed text after it in the prompt does", (t) => {
  const { c, sent } = world(t, 'claude');
  tick(c);
  claudeSubmits(TASK_NOTE);
  tick(c);
  const ev = all<{ payload: string }>(c.db, "SELECT payload FROM hook_events WHERE harness = 'claude' AND event = 'UserPromptSubmit'").map((r) => JSON.parse(r.payload) as { nonces: string[]; internal: boolean; typed: boolean });
  assert.deepEqual(ev.map(({ nonces, internal, typed }) => ({ nonces, internal, typed })), [{ nonces: [], internal: true, typed: false }]);
  assert.equal(hold(c).typed_at, null, 'the harness submitted it, nobody typed');
  assert.equal(sent.length, 1, 'delivery proceeds');
  assert.equal(handoff(c).status, 'sent');
  assert.equal(all(c.db, "SELECT 1 FROM hook_events WHERE payload LIKE '%npm test%'").length, 0, 'the prompt text is not stored');

  const w = world(t, 'claude');
  tick(w.c);
  claudeSubmits(`${TASK_NOTE}\nAlso, what changed in draft.md?`);
  tick(w.c);
  assert.ok(hold(w.c).typed_at, 'the typed text holds even after a notification');
  assert.match(handoff(w.c).hold_reason ?? '', /codex-reviewer was typed into at .* \(UserPromptSubmit\)/);
  tick(w.c);
  assert.equal(w.sent.length, 0, 'held, not sent');
  assert.equal(handoff(w.c).status, 'pending');
});

test('a prompt from another Codex thread does not hold', (t) => {
  const { c } = world(t);
  notify(['title this conversation'], 'thread-hidden');
  tick(c);
  assert.equal(hold(c).typed_at, null);
});

test('release lets the next pass deliver; a prompt typed before the release never holds', (t) => {
  const { c, sent } = world(t);
  tick(c);
  notify(['what does the retry budget cover?']);
  tick(c);
  assert.equal(sent.length, 0);
  const p = one<ParticipantRow>(c.db, "SELECT * FROM participants WHERE id = 'demo.1.reviewer'")!;
  assert.ok(releaseHold(c.db, p), 'a hold was in force');
  tick(c);
  assert.equal(sent.length, 1);
  assert.equal(handoff(c).status, 'sent');

  // Typed, then released before any pass ingested the prompt.
  const w = world(t);
  tick(w.c);
  notify(['one more question']);
  assert.equal(releaseHold(w.c.db, one<ParticipantRow>(w.c.db, "SELECT * FROM participants WHERE id = 'demo.1.reviewer'")!), null);
  tick(w.c);
  assert.equal(hold(w.c).typed_at, null);
  assert.equal(w.sent.length, 1);
});

// Codex's notify reports every user message of the thread so far at each
// turn's end (observed with Codex 0.172), so a turn's own prompts are the
// messages past those reported before.
const BRIEF = '[callboard launch L1]\nYou are the reviewer ...';
const ASKED = 'what does the retry budget cover?';
const reviewer = (c: Ctx) => one<ParticipantRow>(c.db, "SELECT * FROM participants WHERE id = 'demo.1.reviewer'")!;
const holdsPlaced = (c: Ctx) => all(c.db, "SELECT 1 FROM events WHERE kind = 'typed'").length;
const turns = (c: Ctx) => all<{ payload: string }>(c.db, "SELECT payload FROM hook_events WHERE harness = 'codex' AND session_id = 'thread-1' ORDER BY at, spool_name")
  .map((r) => JSON.parse(r.payload) as { nonces: string[]; typed: boolean });

test('a message typed once into a Codex thread holds it once; later turns carry it without holding it again', (t) => {
  const { c, sent } = world(t);
  tick(c);
  notify([BRIEF, ASKED]);
  const spooled = readSpool().find((e) => e.data['kind'] === 'hook')!;
  assert.doesNotMatch(JSON.stringify(spooled.data), /retry budget|You are the reviewer/, 'no message text leaves the hook');
  tick(c);
  assert.ok(hold(c).typed_at, 'turn 1 holds');
  assert.equal(sent.length, 0);
  releaseHold(c.db, reviewer(c));
  tick(c);
  assert.equal(sent.length, 1, 'released, the first review is delivered');

  notify([BRIEF, ASKED, sent[0]!]);
  tick(c);
  assert.equal(hold(c).typed_at, null, 'turn 2 carries the typed message again and places no hold');
  assert.equal(promptsOf(c.db, reviewer(c))[0]!.speaker.who, 'callboard', 'Callboard spoke last, not the developer');
  notify([BRIEF, ASKED, sent[0]!, '[callboard shadow relay]\nReview request ...']);
  tick(c);
  assert.equal(hold(c).typed_at, null, 'nor does turn 3');
  assert.equal(holdsPlaced(c), 1);
  // Each stored turn keeps only its own prompts' nonces and flags.
  assert.deepEqual(turns(c), [
    { nonces: ['[callboard launch L1]'], typed: true, internal: false, notification_type: null, transcript_path: null },
    { nonces: ['[callboard handoff H1]'], typed: false, internal: false, notification_type: null, transcript_path: null },
    { nonces: ['[callboard shadow relay]'], typed: false, internal: false, notification_type: null, transcript_path: null },
  ]);
});

test('a message typed in a later turn of a Codex thread holds it', (t) => {
  const { c, sent } = world(t);
  tick(c);
  notify([BRIEF]);
  tick(c);
  assert.equal(sent.length, 1);
  notify([BRIEF, sent[0]!]);
  tick(c);
  assert.equal(hold(c).typed_at, null);
  notify([BRIEF, sent[0]!, 'one more question']);
  tick(c);
  assert.ok(hold(c).typed_at, 'the message typed in turn 3 holds');
  assert.equal(holdsPlaced(c), 1);
});

test('a Codex thread reported shorter or different than judged is judged whole again, and the event log says so', (t) => {
  const { c, sent } = world(t);
  tick(c);
  notify([BRIEF]);
  tick(c);
  notify([BRIEF, sent[0]!]);
  tick(c);
  assert.equal(hold(c).typed_at, null);
  // Resumed or compacted: fewer messages than judged, one of them typed.
  notify(['and after the resume?']);
  tick(c);
  assert.ok(hold(c).typed_at, 'the typed message in the shorter thread holds');
  const shorter = one<{ detail: string }>(c.db, "SELECT detail FROM events WHERE kind = 'prompts-rejudged'")!;
  assert.match(shorter.detail, /codex-reviewer \(launch L1\): Codex reported 1 input messages for thread thread-1, fewer than the 2 already judged .*judged again/);
  assert.doesNotMatch(shorter.detail, /resume\?/, 'the event names counts, not text');

  // As long as judged, but not the same messages.
  const w = world(t);
  tick(w.c);
  notify([BRIEF]);
  tick(w.c);
  notify([BRIEF, w.sent[0]!]);
  tick(w.c);
  notify([BRIEF, 'not what was judged']);
  tick(w.c);
  assert.ok(hold(w.c).typed_at);
  assert.match(one<{ detail: string }>(w.c.db, "SELECT detail FROM events WHERE kind = 'prompts-rejudged'")!.detail, /reported 2 input messages .*not beginning with the 2 already judged/);
});

test('another Codex thread of the session neither holds nor moves the main thread\'s place', (t) => {
  const { c, sent } = world(t);
  tick(c);
  notify([BRIEF]);
  tick(c);
  assert.equal(sent.length, 1);
  notify([BRIEF, 'title this conversation'], 'thread-hidden');
  tick(c);
  assert.equal(hold(c).typed_at, null, 'the other thread is not the session\'s conversation');
  notify([BRIEF, sent[0]!]);
  tick(c);
  assert.equal(hold(c).typed_at, null);
  notify([BRIEF, sent[0]!, 'a real question']);
  tick(c);
  assert.ok(hold(c).typed_at);
  assert.equal(all(c.db, "SELECT 1 FROM events WHERE kind = 'prompts-rejudged'").length, 0);
});

test('a hold that fails to commit takes the turn\'s event and the thread\'s place with it, so the next turn holds', (t) => {
  const { c, sent } = world(t);
  tick(c);
  // The hold's write fails after the event and the cursor are written.
  run(c.db, `CREATE TRIGGER fail_hold BEFORE UPDATE OF typed_at ON participants WHEN NEW.typed_at IS NOT NULL
             BEGIN SELECT RAISE(ABORT, 'simulated failure placing the hold'); END`);
  notify([BRIEF, ASKED]);
  tick(c);
  assert.equal(hold(c).typed_at, null);
  assert.equal(all(c.db, "SELECT 1 FROM hook_events WHERE harness = 'codex'").length, 0, 'the event is rolled back with the hold');
  assert.equal(all(c.db, 'SELECT 1 FROM prompt_cursors').length, 0, 'and so is the cursor');
  assert.equal(sent.length, 0, 'no turn end was recorded, so nothing is pasted');
  run(c.db, 'DROP TRIGGER fail_hold');
  // The next turn carries the typed message again, unjudged: it holds.
  notify([BRIEF, ASKED, '[callboard shadow relay]\nReview request ...']);
  tick(c);
  assert.ok(hold(c).typed_at, 'the typed message holds on the next turn');
  assert.equal(sent.length, 0);
});

// ---------------------------------------------------------------- a turn whose notify never came

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
const turnEnd = (c: Ctx) => one<{ state: string }>(c.db, "SELECT state FROM participants WHERE id = 'demo.1.reviewer'")!.state;

/**
 * Codex runs its notify with every message of the thread in one argument,
 * which Linux refuses past 128 KiB: the turn then ends with no word of it but
 * the rollout's (I541). The reviewer's rollout, its first turn reported, the
 * review request typed ten minutes ago, and the messages and last line given.
 */
function unreported(t: Cleanup, typed: string[], end: Record<string, unknown>, at = minutesAgo(5)): { c: Ctx; sent: string[]; rollout: string } {
  const { c, sent } = world(t);
  const profile = join(process.env['CALLBOARD_HOME']!, 'codex');
  const day = join(profile, 'sessions', '2026', '01', '01');
  mkdirSync(day, { recursive: true });
  run(c.db, "UPDATE participants SET profile = ? WHERE id = 'demo.1.reviewer'", profile);
  tick(c);
  notify([BRIEF]);
  tick(c);
  assert.equal(sent.length, 1, 'the review request went to it');
  run(c.db, "UPDATE hook_events SET at = CASE event WHEN 'delivered' THEN ? ELSE ? END", minutesAgo(10), minutesAgo(12));
  const line = (when: string, payload: Record<string, unknown>) => JSON.stringify({ timestamp: when, type: 'event_msg', payload });
  const said = (when: string, text: string) => line(when, { type: 'item_completed', thread_id: 'thread-1', item: { type: 'UserMessage', content: [{ type: 'text', text }] } });
  const rollout = join(day, 'rollout-2026-01-01T00-00-00-thread-1.jsonl');
  writeFileSync(rollout, [
    line(minutesAgo(13), { type: 'task_started', turn_id: 'turn-1' }), said(minutesAgo(13), BRIEF), line(minutesAgo(12), { type: 'task_complete', turn_id: 'turn-1' }),
    line(minutesAgo(10), { type: 'task_started', turn_id: 'turn-2' }), ...[sent[0]!, ...typed].map((x) => said(minutesAgo(9), x)), line(at, { turn_id: 'turn-2', ...end }),
  ].join('\n') + '\n');
  tick(c);
  tick(c);
  return { c, sent, rollout };
}

test('a Codex turn whose notify never came is over once its rollout says so, and its prompts are judged as the notify\'s are', (t) => {
  const { c, sent } = unreported(t, [], { type: 'task_complete' });
  assert.equal(turnEnd(c), 'idle', 'not at work for good');
  assert.equal(hold(c).typed_at, null, 'nobody typed');
  // The next notify that comes, with the whole thread, finds its place where the rollout left it.
  notify([BRIEF, sent[0]!]);
  tick(c);
  assert.equal(all(c.db, "SELECT 1 FROM events WHERE kind = 'prompts-rejudged'").length, 0);
  assert.equal(hold(c).typed_at, null);
});

test('what the developer typed in a Codex turn whose notify never came holds delivery', (t) => {
  const { c } = unreported(t, [ASKED], { type: 'task_complete' });
  assert.equal(turnEnd(c), 'idle');
  assert.ok(hold(c).typed_at, 'Callboard types nothing there until it is released');
});

test('an interrupted Codex turn, which runs no notify, is over', (t) => {
  const { c } = unreported(t, [], { type: 'turn_aborted', reason: 'interrupted' });
  assert.equal(turnEnd(c), 'idle');
});

test('a Codex turn that ended within the last minute may still be reported, and one that runs is not over', (t) => {
  assert.equal(turnEnd(unreported(t, [], { type: 'task_complete' }, new Date(Date.now() - 20_000).toISOString()).c), 'working');
  assert.equal(turnEnd(unreported(t, [], { type: 'task_started', turn_id: 'turn-3' }).c), 'working');
});

/** The minute a notify may still come in passes, with what usage last read of the rollout as it was. */
const graceOver = (c: Ctx, at: string) => run(c.db, "UPDATE session_usage SET state = json_set(state, '$.turnEnd', ?), read_at = ?", at, new Date().toISOString());
/** Usage reads the rollout again on the next pass. */
const readAgain = (c: Ctx) => run(c.db, 'UPDATE session_usage SET read_at = ?', minutesAgo(1));

/** An answer waits for the reviewer's session: a pass sends it as soon as the session is open to it, whatever the thread says. */
const answerWaits = (c: Ctx) => run(c.db, "INSERT INTO handoffs (task_id, trigger_key, kind, to_participant, branch, round, base_round, prompt, status, created_at) VALUES ('demo.1', 'answer:Q1', 'answer', 'demo.1.reviewer', 'feat/demo', 0, 0, '[callboard handoff H99]', 'pending', ?)", minutesAgo(1));

test('a newer turn the rollout has, which usage has not read yet, keeps the one before it from counting as over', (t) => {
  // The turn ends; usage reads that within the minute, and the developer then types and interrupts.
  const ended = new Date(Date.now() - 20_000).toISOString();
  const { c, sent, rollout } = unreported(t, [], { type: 'task_complete' }, ended);
  assert.equal(turnEnd(c), 'working');
  answerWaits(c);
  const old = minutesAgo(3);
  writeFileSync(rollout, readFileSync(rollout, 'utf8').replaceAll(ended, old));
  const line = (when: string, payload: Record<string, unknown>) => `${JSON.stringify({ timestamp: when, type: 'event_msg', payload })}\n`;
  const aborted = minutesAgo(2);
  appendFileSync(rollout, line(minutesAgo(2.5), { type: 'task_started', turn_id: 'turn-3' })
    + line(minutesAgo(2.4), { type: 'item_completed', thread_id: 'thread-1', item: { type: 'UserMessage', content: [{ type: 'text', text: ASKED }] } })
    + line(aborted, { type: 'turn_aborted', turn_id: 'turn-3' }));
  graceOver(c, old);
  tick(c);
  assert.equal(turnEnd(c), 'working', 'the turn usage knew is not the last');
  assert.equal(sent.length, 1, 'nothing is typed over the developer');
  readAgain(c);
  tick(c);
  tick(c);
  assert.equal(turnEnd(c), 'idle');
  assert.ok(hold(c).typed_at, 'the newer turn is the one taken, with what was typed in it');
  assert.equal(sent.length, 1);
});

/** The developer types into the idle session and interrupts that turn, ten seconds ago: when, as its rollout has it. */
function interrupts(rollout: string): string {
  const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();
  const line = (when: string, payload: Record<string, unknown>) => `${JSON.stringify({ timestamp: when, type: 'event_msg', payload })}\n`;
  const aborted = ago(10);
  appendFileSync(rollout, line(ago(20), { type: 'task_started', turn_id: 'turn-3' })
    + line(ago(19), { type: 'item_completed', thread_id: 'thread-1', item: { type: 'UserMessage', content: [{ type: 'text', text: ASKED }] } })
    + line(aborted, { type: 'turn_aborted', turn_id: 'turn-3' }));
  return aborted;
}

test('a turn the developer typed into an idle Codex session and interrupted keeps delivery off until it is judged', (t) => {
  const { c, sent, rollout } = unreported(t, [], { type: 'task_complete' });
  assert.equal(turnEnd(c), 'idle', 'its last turn is known to be over');
  const aborted = interrupts(rollout);
  answerWaits(c);
  // Whether usage has read the newer turn yet or not.
  tick(c);
  assert.equal(sent.length, 1, 'nothing is typed over the developer');
  readAgain(c);
  tick(c);
  tick(c);
  assert.equal(sent.length, 1);
  assert.match(deliverable(c, one<ParticipantRow>(c.db, "SELECT * FROM participants WHERE id = 'demo.1.reviewer'")!).why, /had a turn that ended at .*, which Codex did not report/);
  // The minute passes: the turn is taken, and what was typed in it holds.
  const old = minutesAgo(2);
  writeFileSync(rollout, readFileSync(rollout, 'utf8').replaceAll(aborted, old));
  graceOver(c, old);
  tick(c);
  assert.ok(hold(c).typed_at);
  assert.equal(sent.length, 1);
});

test('such a turn keeps delivery off before usage has read the session\'s rollout at all', (t) => {
  const { c, sent, rollout } = unreported(t, [], { type: 'task_complete' });
  interrupts(rollout);
  // As for a session confirmed in this pass, after the watcher was stopped: usage is read at a pass's end.
  run(c.db, 'DELETE FROM session_usage');
  answerWaits(c);
  tick(c);
  assert.equal(sent.length, 1);
});

test('such a turn, once known, keeps delivery off while its rollout cannot be read, and holds once it can', (t) => {
  const { c, sent, rollout } = unreported(t, [], { type: 'task_complete' });
  const aborted = interrupts(rollout);
  readAgain(c);
  tick(c);
  renameSync(rollout, `${rollout}.gone`);
  answerWaits(c);
  tick(c);
  assert.equal(sent.length, 1, 'the turn is known, and not who typed it');
  const old = minutesAgo(2);
  writeFileSync(rollout, readFileSync(`${rollout}.gone`, 'utf8').replaceAll(aborted, old));
  graceOver(c, old);
  tick(c);
  assert.ok(hold(c).typed_at);
  assert.equal(sent.length, 1);
});

test('the developer\'s release opens a session whose rollout is gone for good', (t) => {
  const { c, sent, rollout } = unreported(t, [], { type: 'task_complete' });
  interrupts(rollout);
  readAgain(c);
  tick(c);
  rmSync(rollout);
  answerWaits(c);
  tick(c);
  const p = () => one<ParticipantRow>(c.db, "SELECT * FROM participants WHERE id = 'demo.1.reviewer'")!;
  assert.match(deliverable(c, p()).why, /callboard release/);
  releaseHold(c.db, p());
  tick(c);
  assert.equal(sent.length, 2);
});

test('a Codex session whose last turn was taken from its rollout gets what waits for it', (t) => {
  const { c, sent } = unreported(t, [], { type: 'task_complete' });
  answerWaits(c);
  tick(c);
  assert.equal(sent.length, 2);
});

test('a rollout that cannot be read says nothing of who typed: its turn end waits until it can', (t) => {
  const { c, sent, rollout } = unreported(t, [ASKED], { type: 'task_complete' }, new Date(Date.now() - 20_000).toISOString());
  const old = minutesAgo(3);
  writeFileSync(rollout, readFileSync(rollout, 'utf8').replace(/("timestamp":")[^"]*("[^\n]*\n)$/, `$1${old}$2`));
  graceOver(c, old);
  renameSync(rollout, `${rollout}.gone`);
  tick(c);
  assert.equal(turnEnd(c), 'working');
  assert.equal(sent.length, 1);
  renameSync(`${rollout}.gone`, rollout);
  tick(c);
  assert.equal(turnEnd(c), 'idle');
  assert.ok(hold(c).typed_at, 'the developer typed in it');
});

test('a Codex turn end that was reported is not taken from the rollout again', (t) => {
  const { c, sent } = unreported(t, [], { type: 'task_complete' }, new Date(Date.now() - 20_000).toISOString());
  notify([BRIEF, sent[0]!]);
  tick(c);
  // The minute it may still come in passes.
  run(c.db, "UPDATE session_usage SET state = json_set(state, '$.turnEnd', ?)", minutesAgo(2));
  tick(c);
  assert.equal(turnEnd(c), 'idle');
  assert.equal(all(c.db, "SELECT 1 FROM hook_events WHERE spool_name LIKE 'rollout-%'").length, 0);
});
