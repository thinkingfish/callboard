// A turn that ended on an error from the API: Callboard asks the session to
// go on by itself, after a pause that grows, and [stopped] says so once it no
// longer does. A usage limit waits for its reset instead.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { all, q, run } from '../src/store.ts';
import { closeTask, reopenTask } from '../src/close.ts';
import { tick } from '../src/engine.ts';
import { goOnPass } from '../src/turnerrors.ts';
import { attention, statusText } from '../src/view.ts';
import { nowMs } from '../src/clock.ts';
import { claudeFailedTurn, codexFailedTurn } from '../src/agents.ts';
import { limitReset, turnErrorKind } from '../src/core/turnerrors.ts';
import type { Cleanup } from './helpers.ts';
import { stubWorld } from './stub-sessions.ts';

const MIN = 60_000;
const iso = () => new Date(nowMs()).toISOString();
const LOST = 'API Error: Connection lost mid-response. The response above may be incomplete.';

/** The line Claude Code 2.1.358 writes when a turn ends on an error. */
const errorLine = (text: string, error = 'server_error', at = iso()) => `${JSON.stringify({
  type: 'assistant', uuid: `u-${at}`, timestamp: at, isSidechain: false, isApiErrorMessage: true, error, apiError: error === 'server_error' ? 'connection_failed' : undefined,
  message: { id: `m-${at}`, model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text }], usage: { input_tokens: 0, output_tokens: 0 } },
})}\n`;

/** A solo task whose worker runs, got its briefing, and writes its transcript. */
function world(t: Cleanup) {
  const w = stubWorld(t);
  const { db } = w;
  const at = iso();
  const log = join(w.profile, 's1.jsonl');
  writeFileSync(log, '');
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, title, created_at) VALUES ('demo.1', 'demo', ?, 'feat/one', 'A chore', ?)", w.repo, at);
  run(db, `INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status, state, state_at, adapter_ref, adapter_tag, harness_session, verified)
    VALUES ('demo.1.worker', 'demo.1', 'worker', 'fake', ?, 'fake-worker', ?, 'running', 'working', ?, 'r1', 'tag', 's1', 1)`, w.repo, w.profile, at);
  run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, harness_session, requested_at, started_at) VALUES (1, 'demo.1.worker', 'confirmed', 'r1', 's1', ?, ?)", at, at);
  w.panes.set('r1', { launchId: 1, alive: true, screen: '❯', argv: [] });
  let n = 0;
  const hook = (event: string, payload: object) => {
    w.advance(1000);
    run(db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, session_id, payload) VALUES (?, ?, 1, 'demo.1.worker', 'fake', ?, 's1', ?)",
      `h${n++}`, iso(), event, JSON.stringify({ transcript_path: log, ...payload }));
  };
  hook('UserPromptSubmit', { nonces: ['[callboard launch L1]'], typed: false });
  return {
    ...w, hook,
    fails: (text = LOST, error?: string) => { w.advance(1000); appendFileSync(log, errorLine(text, error)); },
    /** Two passes, half a minute after the last one: the first reads the transcript again, and the second finds the session idle. */
    pass: () => { w.advance(30_000); tick(w.c); w.advance(1000); tick(w.c); },
    stopped: () => attention(w.c).filter((i) => i.kind === 'stopped'),
  };
}
type World = ReturnType<typeof world>;

/** The session takes the last prompt typed, as its hook reports it. */
const takes = (w: World) => w.hook('UserPromptSubmit', { nonces: [/^\[callboard handoff H\d+\]/.exec(w.typed.at(-1)!.text)![0]], typed: false });

test('a turn that ends on a connection error is asked to go on after 5 minutes, 30 minutes, and 2 hours; then [stopped] says it ended on this error', (t) => {
  const w = world(t);
  w.fails();
  w.pass();
  let n = 0;
  for (const pause of [5, 30, 120]) {
    w.advance(3 * MIN);
    assert.deepEqual(w.stopped(), [], 'nothing to do while Callboard asks');
    assert.match(statusText(w.c), /its turn ended on an error \("API Error: Connection lost.*"\); Callboard asks it to go on at (?:\d{4}-\d\d-\d\d )?\d\d:\d\d/);
    w.advance((pause - 3) * MIN - 32_000);
    tick(w.c);
    assert.equal(w.typed.length, n, `not before ${pause} minutes`);
    w.advance(2000);
    tick(w.c);
    assert.equal(w.typed.length, ++n, `after ${pause} minutes`);
    assert.match(w.typed.at(-1)!.text, /^\[callboard handoff H\d+\]\nYour last turn on task demo\.1 ended on an error from the service your harness runs on, not on anything you did: "API Error: Connection lost[^"]*"\.\nGo on/);
    takes(w);
    tick(w.c);
    w.fails();
    w.pass();
  }
  w.advance(24 * 60 * MIN);
  tick(w.c);
  assert.equal(w.typed.length, 3);
  const [item, ...more] = w.stopped();
  assert.deepEqual(more, []);
  assert.match(item!.text, /Its turn ended on an error from its provider, 4 times in a row, so it did not finish what was asked: "API Error: Connection lost mid-response\. The response above may be incomplete\."/);
  assert.doesNotMatch(item!.text, /asked something/);
});

test('a turn that ends well starts the count again, and a prompt the session got meanwhile takes the place of the one to go on', (t) => {
  const w = world(t);
  w.fails();
  w.pass();
  w.advance(5 * MIN);
  tick(w.c);
  assert.equal(w.typed.length, 1);
  takes(w);
  w.hook('Stop', {});
  w.pass();
  w.hook('UserPromptSubmit', { nonces: ['[callboard launch L1]'], typed: false });
  w.fails();
  w.pass();
  w.advance(4 * MIN);
  tick(w.c);
  w.advance(MIN);
  tick(w.c);
  assert.equal(w.typed.length, 2, 'after 5 minutes again, not 30');
  takes(w);
  w.fails();
  w.pass();
  // The developer types into it: it is theirs.
  w.hook('UserPromptSubmit', { nonces: [], typed: true });
  w.fails();
  w.pass();
  w.advance(24 * 60 * MIN);
  tick(w.c);
  assert.equal(w.typed.length, 2);
});

test('a prompt to go on that could not be typed at once is not typed after a turn has ended well', (t) => {
  for (const recovered of [false, true]) {
    const w = world(t);
    const adapter = w.c.adapter as unknown as { deliver: (ref: string, text: string) => { accepted: boolean; detail: string } };
    const deliver = adapter.deliver;
    adapter.deliver = () => ({ accepted: false, detail: 'copy mode' });
    w.fails();
    w.pass();
    w.advance(5 * MIN);
    tick(w.c);
    assert.equal(all(w.db, "SELECT 1 FROM handoffs WHERE kind = 'go-on' AND status = 'pending'").length, 1);
    adapter.deliver = deliver;
    if (recovered) w.hook('Stop', {});
    tick(w.c);
    assert.equal(w.typed.length, recovered ? 0 : 1);
  }
});

/** What stops Callboard typing for a while, or leaves nothing to go on with, and what ends it. */
const PAUSES: Record<string, [on: (w: World) => void, off: (w: World) => void, status: string]> = {
  'delivery is off': [(w) => run(w.db, 'UPDATE initiatives SET delivery = 0'), (w) => run(w.db, 'UPDATE initiatives SET delivery = 1'), 'pending'],
  'the task is being parked': [(w) => run(w.db, 'UPDATE tasks SET park_requested_at = ?', iso()), (w) => run(w.db, 'UPDATE tasks SET park_requested_at = NULL'), 'pending'],
  'the session is held': [
    (w) => run(w.db, "UPDATE participants SET typed_at = ?, typed_hook = (SELECT spool_name FROM hook_events WHERE event = 'UserPromptSubmit' LIMIT 1)", iso()),
    (w) => run(w.db, 'UPDATE participants SET typed_at = NULL, typed_hook = NULL'), 'pending'],
  'it has nothing left to do, until it has again': [(w) => SIGNALS['a submission']!(w), (w) => run(w.db, 'DELETE FROM submissions'), 'cancelled'],
};
for (const [what, [on, off, status]] of Object.entries(PAUSES)) test(`a prompt to go on that could not be typed at once is typed after a pass in which ${what}`, (t) => {
  const w = world(t);
  const adapter = w.c.adapter as unknown as { deliver: (ref: string, text: string) => { accepted: boolean; detail: string } };
  const deliver = adapter.deliver;
  adapter.deliver = () => ({ accepted: false, detail: 'copy mode' });
  w.fails();
  w.pass();
  w.advance(5 * MIN);
  tick(w.c);
  adapter.deliver = deliver;
  on(w);
  goOnPass(w.c);
  assert.equal(goOns(w), 0);
  assert.deepEqual(all(w.db, "SELECT status FROM handoffs WHERE kind = 'go-on'").map((h) => (h as { status: string }).status), [status]);
  off(w);
  w.advance(MIN);
  goOnPass(w.c);
  assert.equal(goOns(w), 1);
});

for (const unsure of [true, false]) test(`a prompt to go on that ${unsure ? 'may have been typed' : 'was refused'} before its task was closed and reopened, its session still running, ${unsure ? 'is uncertain again, and typed only if the developer says so' : 'is typed then'}`, (t) => {
  const w = world(t);
  const adapter = w.c.adapter as unknown as { deliver: (ref: string, text: string) => { accepted: boolean; detail: string; unsure?: boolean } };
  const deliver = adapter.deliver;
  const status = () => all<{ status: string }>(w.db, "SELECT status FROM handoffs WHERE kind = 'go-on'").map((h) => h.status);
  adapter.deliver = () => ({ accepted: false, detail: unsure ? 'tmux timed out' : 'copy mode', unsure });
  w.fails();
  w.pass();
  w.advance(5 * MIN);
  tick(w.c);
  assert.deepEqual(status(), [unsure ? 'uncertain' : 'pending']);
  adapter.deliver = () => ({ accepted: false, detail: 'copy mode' });
  const closed = closeTask(w.c, q.task(w.db, 'demo.1')!, { abandon: true, reason: 'not now' });
  assert.ok(w.db.prepare("SELECT 1 FROM tasks WHERE closed_at IS NOT NULL").get(), JSON.stringify(closed));
  assert.deepEqual(status(), ['cancelled']);
  reopenTask(w.db, q.task(w.db, 'demo.1')!);
  assert.equal(q.participant(w.db, 'demo.1.worker')!.status, 'running');
  adapter.deliver = deliver;
  w.pass();
  w.pass();
  assert.equal(goOns(w), unsure ? 0 : 1);
  assert.deepEqual(status(), [unsure ? 'uncertain' : 'sent']);
  if (!unsure) return;
  assert.match(attention(w.c).find((i) => i.kind === 'handoff-uncertain')?.text ?? '', /may or may not have arrived/);
  assert.match(statusText(w.c), /delivery uncertain; needs the developer/);
  // It had arrived: the session's own report of it settles it.
  w.hook('UserPromptSubmit', { nonces: [`[callboard handoff H${all<{ id: number }>(w.db, "SELECT id FROM handoffs WHERE kind = 'go-on'")[0]!.id}]`], typed: false });
  w.pass();
  assert.equal(goOns(w), 0);
  assert.deepEqual(status(), ['sent']);
});

test('nothing is typed where delivery is off, or into a parked task', (t) => {
  const w = world(t);
  w.fails();
  w.pass();
  run(w.db, 'UPDATE initiatives SET delivery = 0');
  w.advance(10 * MIN);
  tick(w.c);
  assert.equal(w.typed.length, 0);
  assert.match(w.stopped()[0]!.text, /Its turn ended on an error from its provider, so/, 'so the developer is told');
  run(w.db, 'UPDATE initiatives SET delivery = 1');
  run(w.db, "UPDATE tasks SET park_requested_at = ? WHERE id = 'demo.1'", iso());
  goOnPass(w.c);
  assert.equal(w.typed.filter((x) => /ended on an error/.test(x.text)).length, 0, 'its handoff note is asked for, nothing else');
  run(w.db, 'UPDATE tasks SET park_requested_at = NULL');
  goOnPass(w.c);
  assert.equal(w.typed.filter((x) => /ended on an error/.test(x.text)).length, 1);
});

test('a turn that ends at a usage limit waits for the reset it names, and [stopped] says when that is', (t) => {
  const w = world(t);
  const at = new Date(nowMs() + 5 * 60 * MIN);
  const h = at.getHours() % 12 || 12;
  w.fails(`You've hit your session limit · resets ${h}:${String(at.getMinutes()).padStart(2, '0')}${at.getHours() < 12 ? 'am' : 'pm'}`, 'rate_limit');
  w.pass();
  w.advance(3 * 60 * MIN);
  tick(w.c);
  assert.equal(w.typed.length, 0, 'not on the pauses of an error');
  assert.match(w.stopped()[0]!.text, /Its account is at a usage limit, so it did not finish what was asked: "You've hit your session limit · resets .*"\. Callboard asks it to go on once the limit resets, at \d{4}-/);
  w.advance(2 * 60 * MIN + MIN);
  tick(w.c);
  assert.equal(w.typed.length, 1);
});

/** What a session does that hands its turn over, or leaves the answer to the developer. */
const SIGNALS: Record<string, (w: World) => void> = {
  'a submission': (w) => run(w.db, "INSERT INTO submissions (task_id, revision, commit_sha, inputs_json, rounds_before, by_participant, created_at) VALUES ('demo.1', 'HEAD', ?, '[]', 0, 'demo.1.worker', ?)", 'a'.repeat(40), iso()),
  'a round': (w) => run(w.db, "INSERT INTO rounds (task_id, n, agent, role, commit_sha, hash, seen_at) VALUES ('demo.1', 1, 'fake-worker', 'author', ?, 'h', ?)", 'a'.repeat(40), iso()),
  'an open question': (w) => run(w.db, "INSERT INTO questions (id, task_id, raised_by, text, status, created_at) VALUES (3, 'demo.1', 'demo.1.worker', 'Which base?', 'open', ?)", iso()),
};
const goOns = (w: World) => w.typed.filter((x) => /ended on an error|usage limit/.test(x.text)).length;

for (const [what, signal] of Object.entries(SIGNALS)) test(`a session that sent ${what} before its turn broke off owes nothing, so it is not asked to go on`, (t) => {
  for (const [text, error] of [[LOST, undefined], ["You've hit your session limit · resets 3am", 'rate_limit']] as const) {
    const w = world(t);
    w.advance(1000);
    signal(w);
    w.fails(text, error);
    w.pass();
    assert.doesNotMatch(statusText(w.c), /asks it to go on/);
    w.advance(25 * 60 * MIN);
    tick(w.c);
    assert.equal(goOns(w), 0);
    assert.deepEqual(w.stopped(), []);
  }
});

test('a session a delegate gave work is asked to go on once the delegate lets go of it, whatever it had signalled before, but not once it answered', (t) => {
  for (const answered of [false, true]) {
    const w = world(t);
    w.advance(1000);
    SIGNALS['an open question']!(w);
    run(w.db, "INSERT INTO says (id, participant_id, launch_id, agent, text, at) VALUES (1, 'demo.1.worker', 1, 'lead', 'Fix the title too.', ?)", iso());
    w.hook('UserPromptSubmit', { nonces: ['[callboard say M1]'], typed: false });
    if (answered) { w.advance(1000); SIGNALS['a submission']!(w); }
    w.fails();
    w.pass();
    run(w.db, "UPDATE participants SET typed_at = ?, typed_hook = (SELECT spool_name FROM hook_events WHERE payload LIKE '%say M1%') WHERE id = 'demo.1.worker'", iso());
    w.advance(10 * MIN);
    goOnPass(w.c);
    assert.equal(goOns(w), 0, 'not while the delegate holds it');
    run(w.db, "UPDATE participants SET typed_at = NULL, typed_hook = NULL WHERE id = 'demo.1.worker'");
    goOnPass(w.c);
    assert.equal(goOns(w), answered ? 0 : 1);
  }
});

test("a delegate's message is done with once a turn ends well, its own or the one that went on: a later turn that breaks off is not asked to go on for it", (t) => {
  for (const retried of [false, true]) {
    const w = world(t);
    w.advance(1000);
    SIGNALS['a submission']!(w);
    run(w.db, "INSERT INTO says (id, participant_id, launch_id, agent, text, at) VALUES (1, 'demo.1.worker', 1, 'lead', 'Which file is it?', ?)", iso());
    w.hook('UserPromptSubmit', { nonces: ['[callboard say M1]'], typed: false });
    if (retried) {
      w.fails();
      w.pass();
      w.advance(5 * MIN);
      tick(w.c);
      assert.equal(goOns(w), 1);
      takes(w);
    }
    w.hook('Stop', {});
    w.pass();
    // What became of its message to another task: a prompt that asks for nothing.
    run(w.db, "INSERT INTO handoffs (id, task_id, trigger_key, kind, to_participant, branch, round, base_round, prompt, status, created_at) VALUES (90, 'demo.1', 'message:1', 'message-outcome', 'demo.1.worker', 'feat/one', 0, 0, '', 'sent', ?)", iso());
    w.hook('UserPromptSubmit', { nonces: ['[callboard handoff H90]'], typed: false });
    w.fails();
    w.pass();
    w.advance(24 * 60 * MIN);
    tick(w.c);
    assert.equal(goOns(w), retried ? 1 : 0);
    assert.deepEqual(w.stopped(), []);
  }
});

// The memory-maker is a participant of the advisor's initiative with the advisor's role.
test("the advisor's, the memory-maker's, and the writer's sessions go on, though their briefing asks for no signal", (t) => {
  for (const [lifecycle, role] of [['advisor', 'advisor'], ['writer', 'writer']] as const) {
    const w = world(t);
    w.fails();
    w.pass();
    run(w.db, 'UPDATE initiatives SET lifecycle = ?', lifecycle);
    run(w.db, 'UPDATE participants SET role = ?', role);
    w.advance(5 * MIN);
    goOnPass(w.c);
    assert.equal(goOns(w), 1, role);
  }
});

test('a usage limit with no reset time asks the developer at once', (t) => {
  const w = world(t);
  w.fails("You've hit your usage limit.", 'rate_limit');
  w.pass();
  w.advance(24 * 60 * MIN);
  tick(w.c);
  assert.equal(w.typed.length, 0);
  assert.match(w.stopped()[0]!.text, /Its account is at a usage limit, .*Typing into the session has it try again\./);
});

test("which of a harness's lines say a turn ended on an error, and of which kind", () => {
  const at = '2026-12-31T06:30:13.779Z';
  assert.deepEqual(claudeFailedTurn(errorLine(LOST, 'server_error', at)), { turn: `u-${at}`, at, error: LOST, of: 'connection' });
  assert.equal(claudeFailedTurn(errorLine("You've hit your weekly limit · resets Jan 4, 5pm (Europe/Paris)", 'rate_limit', at))!.of, 'limit');
  // Claude Code goes on by itself after this one.
  assert.equal(claudeFailedTurn(errorLine('too long', 'max_output_tokens', at)), null);
  // A subagent's error, a reply that quotes one, and a line cut short end no turn.
  assert.equal(claudeFailedTurn(errorLine(LOST, 'server_error', at).replace('"isSidechain":false', '"isSidechain":true')), null);
  assert.equal(claudeFailedTurn(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: '"isApiErrorMessage":true' }] } })), null);
  assert.equal(claudeFailedTurn(errorLine(LOST).slice(0, 80)), null);
  const codex = (message: string) => codexFailedTurn(JSON.stringify({ type: 'event_msg', timestamp: at, payload: { type: 'task_complete', turn_id: 't1', error: { message } } }))!.of;
  assert.equal(codex("You've hit your usage limit. Upgrade to Pro or try again at Jan 4th, 2027 5:50 PM."), 'limit');
  assert.equal(codex('stream disconnected before completion: error sending request for url (https://x.invalid/)'), 'connection');
  assert.equal(codex('The model gpt-x does not exist'), 'other');
  assert.equal(turnErrorKind('unexpected status 503 Service Unavailable'), 'connection');
  assert.equal(turnErrorKind('exceeded retry limit, last status: 429 Too Many Requests'), 'connection', 'a rate, not a quota: it passes by itself');
});

test('when a limit resets, as each harness says it, in local time', () => {
  const from = new Date(2026, 11, 31, 14, 0).getTime();
  const reads = (text: string) => { const at = limitReset(text, from); return at && new Date(at).toString().slice(4, 21); };
  assert.equal(reads("You've hit your session limit · resets 3:45pm"), 'Dec 31 2026 15:45');
  assert.equal(reads("You've hit your session limit · resets 2am (Europe/Paris)"), 'Jan 01 2027 02:00', 'tomorrow, once that hour has passed');
  assert.equal(reads("You've hit your weekly limit · resets Jan 4, 5pm (Europe/Paris)"), 'Jan 04 2027 17:00', 'the next such day');
  const late = Date.parse(limitReset('resets Jan 4, 5pm', from)!) + 60_000;
  assert.equal(limitReset('resets Jan 4, 5pm', late), new Date(late - 60_000).toISOString(), 'first read just after it: over, not a year away');
  assert.equal(new Date(limitReset('resets Dec 31, 11pm', new Date(2027, 0, 1, 0, 5).getTime())!).getFullYear(), 2026);
  assert.equal(reads("You've hit your usage limit. Upgrade to Pro or try again at Jan 4th, 2027 5:50 PM."), 'Jan 04 2027 17:50');
  assert.equal(reads("You've hit your usage limit. Try again at 5:50 PM."), 'Dec 31 2026 17:50');
  assert.equal(reads('Wait until quota resets Jan 4 at 5:50 PM'), 'Jan 04 2027 17:50');
  assert.equal(reads('Wait until quota resets at 12:05 AM'), 'Jan 01 2027 00:05');
  for (const none of ["You've hit your usage limit.", 'resets soon', 'try again at 99:99 PM', 'try again at Feb 31st, 2027 5:50 PM']) assert.equal(limitReset(none, from), null, none);
});

test('each error is one row, however often its file is read', (t) => {
  const w = world(t);
  w.fails();
  w.pass();
  run(w.db, 'DELETE FROM session_usage');
  w.pass();
  assert.equal(all(w.db, "SELECT 1 FROM hook_events WHERE event = 'turn-failed'").length, 1);
});
