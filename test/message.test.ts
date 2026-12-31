// A message between tasks' sessions, delivered through the handoff path
// (src/message.ts): Deliver types it into an idle target at once, or waits
// for a busy or parked one; it goes with delivery off too; the sender is told
// once it is typed; and a send cut short by a crash counts as delivered only
// on the message's own marker, never on the target's unrelated work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, type DB } from '../src/db.ts';
import { all, one, run } from '../src/store.ts';
import { tick, type Ctx } from '../src/engine.ts';
import type { TmuxAdapter } from '../src/adapters/tmux.ts';
import type { SessionInfo } from '../src/adapters/types.ts';
import { nowMs, sleepSync } from '../src/clock.ts';
import { writeSpool } from '../src/spool.ts';
import { attention } from '../src/view.ts';
import { declineMessage, deliverMessage } from '../src/message.ts';
import { addDelegation, addNote, isHeld, removeDelegation, takeBack } from '../src/delegate.ts';
import { frozenClock, tempDir, type Cleanup } from './helpers.ts';
import { runInProcess } from './inprocess.ts';

/** Runs a Callboard command as a session's hook or the developer's shell does, in this process (test/inprocess.ts), which spares starting Node. */
const callboard = (args: string[], stdin?: string) => runInProcess(args, { cwd: process.cwd(), env: { ...process.env }, ...(stdin === undefined ? {} : { stdin }) });

interface World { c: Ctx; db: DB; sent: { ref: string; text: string }[] }

/**
 * Two delivery-on tasks of workspace acme, demo.1 and demo.2, each with an
 * author that is a confirmed Codex session (launch 1 in ref1, launch 2 in
 * ref2) and an external reviewer. The clock is frozen.
 */
function world(tc: Cleanup): World {
  const home = tempDir(tc);
  process.env['CALLBOARD_HOME'] = home;
  process.env['TMPDIR'] = home;
  for (const k of ['CALLBOARD_PARTICIPANT', 'CALLBOARD_TASK', 'CALLBOARD_LAUNCH']) delete process.env[k];
  frozenClock(tc, home);
  const repo = join(home, 'repo');
  mkdirSync(repo);
  const db = openDb(join(home, 'callboard.db'));
  const t = '2026-01-01T00:00:00.000Z';
  run(db, "INSERT INTO clients (name, codex_profile) VALUES ('acme', '/p/codex')");
  run(db, "INSERT INTO initiatives (id, name, client, delivery, created_at) VALUES ('demo', 'Demo', 'acme', 1, ?)", t);
  for (const n of [1, 2]) {
    run(db, 'INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES (?, \'demo\', ?, ?, ?)', `demo.${n}`, repo, `feat/d${n}`, t);
    run(db, `INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status, adapter_ref, adapter_tag, harness_session, verified)
             VALUES (?, ?, 'author', 'codex', ?, ?, '/p/codex', 'running', ?, ?, ?, 1)`, `demo.${n}.author`, `demo.${n}`, repo, `codex-author${n}`, `ref${n}`, `tag${n}`, `thread-${n}`);
    run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status) VALUES (?, ?, 'reviewer', 'claude', ?, 'me-reviewer', '/p/claude', 'external')", `demo.${n}.reviewer`, `demo.${n}`, repo);
    run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, harness_session, requested_at) VALUES (?, ?, 'confirmed', ?, ?, ?)", n, `demo.${n}.author`, `ref${n}`, `thread-${n}`, t);
  }
  const info = (ref: string): SessionInfo => {
    const n = Number(ref.slice(3));
    return { tag: `tag${n}`, launchId: n, alive: true, exitStatus: null, screen: '› ', rawScreen: '› ' };
  };
  const sent: { ref: string; text: string }[] = [];
  const adapter = {
    inspect: (ref: string) => info(ref),
    status: (ref: string) => info(ref),
    screenLooksIdle: () => ({ idle: true, why: 'empty input prompt with no dialog' }),
    settledIdle: (ref: string) => ({ idle: true, why: 'empty input prompt with no dialog', info: info(ref) }),
    deliver: (ref: string, text: string) => {
      sent.push({ ref, text });
      return { accepted: true, detail: 'pasted and submitted' };
    },
    attachCommand: (ref: string) => `tmux attach -t '=${ref}'`,
    readCommand: (ref: string) => `tmux capture-pane -p -J -S -80 -t '=${ref}:'`,
    sessions: () => new Map(),
  } as unknown as TmuxAdapter;
  return { c: { db, adapter, out: () => {} }, db, sent };
}

/** Codex's notify for a turn of launch n that ended, a second after what came before it. */
function turnEnds(n: number, inputMessages: string[]): void {
  sleepSync(1000);
  const r = callboard(['hook', 'codex', '--launch', String(n), JSON.stringify({ type: 'agent-turn-complete', 'thread-id': `thread-${n}`, 'input-messages': inputMessages })]);
  assert.equal(r.status, 0);
}

/** Both authors idle after their briefings, and demo.1's author's message X1 to demo.2's author recorded. */
function sentX1(w: World, text = 'I rewrote feat/d1; rebase feat/d2 onto it.'): void {
  turnEnds(1, ['[callboard launch L1]\nYou are the author on Callboard task demo.1 ...']);
  turnEnds(2, ['[callboard launch L2]\nYou are the author on Callboard task demo.2 ...']);
  writeSpool('message', { task: 'demo.1', participant: 'demo.1.author', launch: '1', to: 'demo.2.author', text });
  tick(w.c);
  assert.equal(one<{ status: string }>(w.db, 'SELECT status FROM messages WHERE id = 1')?.status, 'open');
}

const message = (db: DB, id = 1) => one<{ status: string; handoff_id: number | null; outcome_handoff: number | null }>(db, 'SELECT * FROM messages WHERE id = ?', id)!;
const handoff = (db: DB, id: number) => one<{ id: number; status: string; prompt: string; hold_reason: string | null }>(db, 'SELECT * FROM handoffs WHERE id = ?', id)!;
const outcomes = (db: DB) => all<{ id: number; status: string; prompt: string }>(db, "SELECT * FROM handoffs WHERE kind = 'message-outcome' ORDER BY id");

test('Deliver types the message into the idle target at once, naming the sender\'s task and role, and the sender is told it was delivered', (t) => {
  const w = world(t);
  sentX1(w);
  const r = deliverMessage(w.c, 1, 'developer', null);
  assert.ok(!('refuse' in r), JSON.stringify(r));
  assert.equal(w.sent.length, 1);
  assert.equal(w.sent[0]!.ref, 'ref2');
  const h = message(w.db).handoff_id!;
  assert.equal(w.sent[0]!.text.split('\n\n')[0],
    `[callboard handoff H${h}]\nA message from codex-author1, the author on task demo.1, relayed by the developer (X1):`);
  assert.ok(w.sent[0]!.text.includes('\n\nI rewrote feat/d1; rebase feat/d2 onto it.\n\n'));
  assert.equal(message(w.db).status, 'delivered');
  assert.equal(attention(w.c).filter((i) => i.kind === 'message').length, 0, 'settled: off attention');

  // The sender's outcome goes at the next pass.
  const [o, ...more] = outcomes(w.db);
  assert.equal(more.length, 0);
  assert.equal(message(w.db).outcome_handoff, o!.id);
  tick(w.c);
  assert.equal(w.sent.length, 2);
  assert.equal(w.sent[1]!.ref, 'ref1');
  assert.match(w.sent[1]!.text, new RegExp(`^\\[callboard handoff H${o!.id}\\]\\nThe developer delivered your message X1 to demo\\.2\\.author \\(codex-author2\\)\\.`));
});

test('Deliver to a busy target waits and goes once it is idle, with delivery off too; a parked target waits for the resume', (t) => {
  const w = world(t);
  sentX1(w);
  run(w.db, "UPDATE initiatives SET delivery = 0 WHERE id = 'demo'");
  // demo.2's author is working on a prompt typed after its turn ended.
  run(w.db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, payload) VALUES ('x-delivered', ?, 2, 'demo.2.author', 'callboard', 'delivered', '{\"nonces\":[]}')", new Date(nowMs() + 500).toISOString());
  tick(w.c);
  const r = deliverMessage(w.c, 1, 'developer', 'Rebase feat/d2 onto feat/d1\'s new head.');
  assert.ok(!('refuse' in r), JSON.stringify(r));
  assert.match((r as { waits: string | null }).waits ?? '', /codex-author2 is working/);
  assert.equal(w.sent.length, 0);
  assert.equal(message(w.db).status, 'delivering');
  tick(w.c);
  assert.equal(w.sent.length, 0, 'still working');

  turnEnds(2, ['[callboard launch L2]\nYou are the author on Callboard task demo.2 ...']);
  tick(w.c);
  assert.equal(w.sent.length, 1, 'idle: typed, though delivery is off');
  assert.ok(w.sent[0]!.text.includes("relayed by the developer (X1), who edited it:\n\nRebase feat/d2 onto feat/d1's new head.\n"));
  assert.equal(message(w.db).status, 'delivered');
  tick(w.c);
  assert.equal(w.sent.length, 2);
  assert.match(w.sent[1]!.text, /delivered your message X1 .*\nThe developer edited it; the text that went:\n\nRebase feat\/d2 onto feat\/d1's new head\./);

  // A parked task's session gets it only after the resume.
  writeSpool('message', { task: 'demo.1', participant: 'demo.1.author', launch: '1', to: 'demo.2.author', text: 'One more thing.' });
  tick(w.c);
  run(w.db, "UPDATE tasks SET parked_at = ?, parked_how = 'park', park_by = 'developer' WHERE id = 'demo.2'", new Date(nowMs()).toISOString());
  const p = deliverMessage(w.c, 2, 'developer', null);
  assert.match((p as { waits: string | null }).waits ?? '', /demo\.2 is parked: it goes after callboard resume demo\.2/);
  tick(w.c);
  assert.equal(w.sent.length, 2);
  assert.equal(message(w.db, 2).status, 'delivering');
});

test('a send cut short by a crash counts as delivered only on the message\'s own marker, not on the target\'s unrelated signal', (t) => {
  const w = world(t);
  sentX1(w);
  // Queued while the target works, then claimed for sending, and Callboard stops before typing it.
  run(w.db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, payload) VALUES ('x-delivered', ?, 2, 'demo.2.author', 'callboard', 'delivered', '{\"nonces\":[]}')", new Date(nowMs() + 1000).toISOString());
  tick(w.c);
  deliverMessage(w.c, 1, 'developer', null);
  const h = message(w.db).handoff_id!;
  sleepSync(1000);
  run(w.db, "UPDATE handoffs SET status = 'sending', sending_at = ?, launch_id = 2 WHERE id = ?", new Date(nowMs()).toISOString(), h);
  // The target goes on with its own work: a submission of its own, after the claim.
  sleepSync(1000);
  run(w.db, "INSERT INTO submissions (task_id, revision, commit_sha, inputs_json, rounds_before, by_participant, created_at) VALUES ('demo.2', 'HEAD', ?, '[]', 0, 'demo.2.author', ?)", 'a'.repeat(40), new Date(nowMs()).toISOString());
  tick(w.c);
  assert.equal(handoff(w.db, h).status, 'uncertain');
  assert.equal(message(w.db).status, 'delivering');
  assert.deepEqual(outcomes(w.db), [], 'the sender is not told it was delivered');
  assert.equal(w.sent.length, 0);

  // Its marker turns up after all: delivered, and the sender is told once.
  turnEnds(2, [`[callboard handoff H${h}]\nA message from codex-author1 ...`]);
  tick(w.c);
  assert.equal(handoff(w.db, h).status, 'sent');
  assert.equal(message(w.db).status, 'delivered');
  tick(w.c);
  tick(w.c);
  assert.equal(outcomes(w.db).length, 1);
});

/** Question Q<qid> of a task's author, answered by the developer through Callboard. */
function answered(db: DB, qid: number, task: string): void {
  run(db, "INSERT INTO questions (id, task_id, raised_by, text, status, created_at, answer, answered_via) VALUES (?, ?, ?, 'Which branch?', 'answered', ?, 'feat/d1', 'callboard')",
    qid, task, `${task}.author`, new Date(nowMs()).toISOString());
}

test('a message waits behind its target\'s answer: the answer goes first, and the message once the session is idle again (#135)', (t) => {
  const w = world(t);
  sentX1(w);
  // demo.2's author is working; the developer approves X1, then answers the author's question.
  run(w.db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, payload) VALUES ('x-delivered', ?, 2, 'demo.2.author', 'callboard', 'delivered', '{\"nonces\":[]}')", new Date(nowMs() + 500).toISOString());
  tick(w.c);
  deliverMessage(w.c, 1, 'developer', null);
  answered(w.db, 3, 'demo.2');
  tick(w.c);
  const a = one<{ id: number; status: string }>(w.db, "SELECT id, status FROM handoffs WHERE kind = 'answer'")!;
  assert.equal(a.status, 'pending');
  assert.equal(w.sent.length, 0);

  // Its turn ends: the answer goes, though the message was approved first.
  turnEnds(2, ['[callboard launch L2]\nYou are the author on Callboard task demo.2 ...']);
  tick(w.c);
  assert.equal(w.sent.length, 1);
  assert.match(w.sent[0]!.text, new RegExp(`^\\[callboard handoff H${a.id}\\]`), 'the answer first');
  assert.equal(message(w.db).status, 'delivering');
  // The session idle again after the answer: now the message.
  turnEnds(2, [`[callboard handoff H${a.id}]\nThe developer answered your question Q3 ...`]);
  tick(w.c);
  assert.equal(w.sent.length, 2);
  assert.match(w.sent[1]!.text, /A message from codex-author1/);
  assert.equal(message(w.db).status, 'delivered');
});

test('an answer whose send was interrupted holds a message and an outcome to its session, until it is settled (#135)', (t) => {
  const w = world(t);
  sentX1(w);
  answered(w.db, 3, 'demo.2');
  run(w.db, "INSERT INTO handoffs (task_id, trigger_key, kind, to_participant, branch, round, base_round, prompt, status, created_at) VALUES ('demo.2', 'answer:Q3', 'answer', 'demo.2.author', 'feat/d2', NULL, 0, 'x', 'uncertain', ?)", new Date(nowMs()).toISOString());
  const a = one<{ id: number }>(w.db, "SELECT id FROM handoffs WHERE kind = 'answer'")!.id;
  // The target is idle, but its answer may never have arrived: Deliver waits.
  const r = deliverMessage(w.c, 1, 'developer', null);
  assert.equal((r as { waits: string | null }).waits, `the answer to Q3 (H${a}) goes first`);
  tick(w.c);
  assert.equal(w.sent.length, 0);
  assert.equal(handoff(w.db, message(w.db).handoff_id!).hold_reason, `waiting: the answer to Q3 (H${a}) goes first`);
  assert.equal(attention(w.c).filter((i) => i.kind === 'handoff-blocked' && i.text.includes('message')).length, 0, 'attention lists the answer, not what waits behind it');

  // Settled as delivered: the message goes. Then the sender's own interrupted answer holds its outcome.
  run(w.db, "UPDATE handoffs SET status = 'sent', sent_at = ? WHERE id = ?", new Date(nowMs()).toISOString(), a);
  answered(w.db, 4, 'demo.1');
  run(w.db, "INSERT INTO handoffs (task_id, trigger_key, kind, to_participant, branch, round, base_round, prompt, status, created_at) VALUES ('demo.1', 'answer:Q4', 'answer', 'demo.1.author', 'feat/d1', NULL, 0, 'x', 'uncertain', ?)", new Date(nowMs()).toISOString());
  const a4 = one<{ id: number }>(w.db, "SELECT id FROM handoffs WHERE trigger_key = 'answer:Q4'")!.id;
  tick(w.c);
  assert.equal(w.sent.length, 1);
  assert.match(w.sent[0]!.text, /A message from codex-author1/);
  tick(w.c);
  assert.equal(w.sent.length, 1, 'the outcome waits behind demo.1\'s answer');
  assert.equal(outcomes(w.db)[0]!.status, 'pending');
  assert.equal(handoff(w.db, outcomes(w.db)[0]!.id).hold_reason, `waiting: the answer to Q4 (H${a4}) goes first`);
});

test('an answer recorded before the pass that makes its handoff still goes before a message Deliver sends at once (#135)', (t) => {
  const w = world(t);
  sentX1(w);
  // The developer answers demo.2's author, and delivers X1 before the watcher's next pass: the answer has no handoff yet.
  answered(w.db, 3, 'demo.2');
  const r = deliverMessage(w.c, 1, 'developer', null);
  assert.equal((r as { waits: string | null }).waits, 'the answer to Q3 goes first');
  assert.equal(w.sent.length, 0, 'nothing typed before the answer');
  assert.equal(attention(w.c).filter((i) => i.kind === 'handoff-blocked').length, 0, 'what waits behind an answer is not listed');
  // A question answered in the terminal, which Callboard does not deliver, holds nothing; nor does another session's answer.
  run(w.db, "INSERT INTO questions (id, task_id, raised_by, text, status, created_at, answer, answered_via) VALUES (4, 'demo.2', 'demo.2.author', 'x', 'answered', ?, 'y', 'terminal')", new Date(nowMs()).toISOString());
  answered(w.db, 5, 'demo.1');
  // The next pass: the answer goes, then X1 once the session is idle again.
  tick(w.c);
  const toTarget = () => w.sent.filter((x) => x.ref === 'ref2');
  assert.equal(toTarget().length, 1);
  const a = one<{ id: number }>(w.db, "SELECT id FROM handoffs WHERE trigger_key = 'answer:Q3'")!.id;
  assert.match(toTarget()[0]!.text, new RegExp(`^\\[callboard handoff H${a}\\]`));
  turnEnds(2, [`[callboard handoff H${a}]\nThe developer answered your question Q3 ...`]);
  tick(w.c);
  assert.ok(w.sent.some((s) => s.ref === 'ref2' && /A message from codex-author1/.test(s.text)));
  assert.equal(message(w.db).status, 'delivered');
});

// ---------------------------------------------------------------- signals Callboard refused

const refusals = (db: DB) => all<{ id: number; status: string; prompt: string; to_participant: string }>(db, "SELECT * FROM handoffs WHERE kind = 'signal-rejected' ORDER BY id");
const listedRefusals = (w: World, client?: string) => attention(w.c, client).filter((i) => i.kind === 'signal-rejected');
/** demo.1's author sends a message that fails at ingest, as one from a lane can: demo.1.reviewer is its own task's. */
const sendBad = () => writeSpool('message', { task: 'demo.1', participant: 'demo.1.author', launch: '1', to: 'demo.1.reviewer', text: 'Please rebase.' });
const idleAuthors = () => {
  turnEnds(1, ['[callboard launch L1]\nYou are the author on Callboard task demo.1 ...']);
  turnEnds(2, ['[callboard launch L2]\nYou are the author on Callboard task demo.2 ...']);
};

test('a session is told its signal was refused, and why, once it is idle; then only it can act, so the developer\'s list leaves it out (I303)', (t) => {
  const w = world(t);
  idleAuthors();
  sendBad();
  tick(w.c);
  const mine = w.sent.filter((s) => s.ref === 'ref1');
  assert.equal(mine.length, 1, JSON.stringify(w.sent));
  assert.match(mine[0]!.text, /^\[callboard handoff H\d+\]\nCallboard refused the message to demo\.1\.reviewer you sent for task demo\.1, and recorded nothing of it\.\nWhy: demo\.1\.reviewer is a session of your own task, demo\.1/);
  assert.match(mine[0]!.text, /send it again with callboard message send/);
  assert.equal(refusals(w.db)[0]!.status, 'sent');
  assert.deepEqual(listedRefusals(w), []);
  assert.deepEqual(listedRefusals(w, 'acme'), []);
  tick(w.c);
  assert.equal(w.sent.filter((s) => s.ref === 'ref1').length, 1, 'told once');
});

test('a refusal waits for a busy session, and is not superseded by the review\'s turn', (t) => {
  const w = world(t);
  idleAuthors();
  run(w.db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, payload) VALUES ('x-delivered', ?, 1, 'demo.1.author', 'callboard', 'delivered', '{\"nonces\":[]}')", new Date(nowMs() + 500).toISOString());
  sendBad();
  for (let i = 0; i < 2; i++) tick(w.c);
  assert.equal(refusals(w.db)[0]!.status, 'pending');
  assert.deepEqual(listedRefusals(w), [], 'on its way to a running session');
  turnEnds(1, ['[callboard launch L1]\nYou are the author on Callboard task demo.1 ...']);
  tick(w.c);
  assert.equal(refusals(w.db)[0]!.status, 'sent');
});

test('a refusal nobody else hears of is the developer\'s: delivery off, a session that ended, or the same refusal again after the session was told', (t) => {
  let w = world(t);
  idleAuthors();
  run(w.db, "UPDATE initiatives SET delivery = 0 WHERE id = 'demo'");
  sendBad();
  tick(w.c);
  assert.equal(w.sent.length, 0, 'nothing is typed with delivery off');
  assert.deepEqual(listedRefusals(w, 'acme').map((i) => i.task), ['demo.1']);

  w = world(t);
  idleAuthors();
  run(w.db, "UPDATE participants SET status = 'ended', state = 'exited' WHERE id = 'demo.1.author'");
  sendBad();
  tick(w.c);
  assert.deepEqual(listedRefusals(w).map((i) => i.task), ['demo.1']);

  w = world(t);
  idleAuthors();
  sendBad();
  tick(w.c);
  assert.deepEqual(listedRefusals(w), []);
  sleepSync(1000);
  sendBad();
  tick(w.c);
  assert.equal(listedRefusals(w).length, 1, 'it was told, and sent the same again: it is stuck');
});

test('a refused signal asks nothing by itself: the prompt before it still owes what it owed', (t) => {
  const w = world(t);
  idleAuthors();
  run(w.db, "INSERT INTO submissions (task_id, revision, commit_sha, inputs_json, rounds_before, by_participant, created_at) VALUES ('demo.1', 'HEAD', ?, '[]', 0, 'demo.1.author', ?)", 'a'.repeat(40), new Date(nowMs()).toISOString());
  sendBad();
  tick(w.c);
  turnEnds(1, [refusals(w.db)[0]!.prompt]);
  tick(w.c);
  sleepSync(5 * 60_000);
  assert.deepEqual(attention(w.c).filter((i) => i.kind === 'stopped' && i.task === 'demo.1'), [], 'it submitted since its briefing');
  run(w.db, 'DELETE FROM submissions');
  tick(w.c);
  sleepSync(5 * 60_000);
  assert.equal(attention(w.c).filter((i) => i.kind === 'stopped' && i.task === 'demo.1').length, 1, 'its briefing still owes one');
});

/** Workspace acme's messages, delegated to an agent. */
const ACME = { layer: 'client', scope: 'acme', client: 'acme' } as const;
const grant = (w: World, agent: string) => addDelegation(w.db, agent, ['messages'], ACME);
const messageItem = (w: World) => attention(w.c).find((i) => i.kind === 'message')!;

test('a delegated message is judged again when it is acted on: a delegation removed, or a decision the developer made, since the gate', (t) => {
  const w = world(t);
  sentX1(w);
  grant(w, 'lead');
  removeDelegation(w.db, 'lead', null, null);
  for (const r of [deliverMessage(w.c, 1, 'lead', null), declineMessage(w.c, 1, 'lead', null)]) {
    assert.match((r as { refuse: string }).refuse, /no one delegation of lead's covers both demo\.1 and demo\.2/);
  }
  assert.equal(message(w.db).status, 'open');
  grant(w, 'lead');
  grant(w, 'other-lead');
  // Approved, and waiting for the parked target: whoever approved it withdraws it, or the developer.
  run(w.db, "UPDATE tasks SET parked_at = ?, parked_how = 'park', park_by = 'developer' WHERE id = 'demo.2'", new Date(nowMs()).toISOString());
  deliverMessage(w.c, 1, 'developer', null);
  assert.match((declineMessage(w.c, 1, 'lead', null) as { refuse: string }).refuse, /X1 was approved by the developer, so only the developer can withdraw it/);
  assert.equal(message(w.db).status, 'delivering');
  writeSpool('message', { task: 'demo.1', participant: 'demo.1.author', launch: '1', to: 'demo.2.author', text: 'One more thing.' });
  tick(w.c);
  deliverMessage(w.c, 2, 'lead', null);
  assert.match((declineMessage(w.c, 2, 'other-lead', null) as { refuse: string }).refuse, /X2 was approved by lead, so only lead or the developer can withdraw it/);
  assert.ok('told' in declineMessage(w.c, 2, 'lead', null));
  assert.equal(message(w.db, 2).status, 'declined');
});

test("the sender is told which delegate delivered its message, with the delegate's edit", (t) => {
  const w = world(t);
  sentX1(w);
  grant(w, 'lead');
  assert.ok('handoff' in deliverMessage(w.c, 1, 'lead', 'Rebase feat/d2.'));
  assert.equal(message(w.db).status, 'delivered');
  assert.match(outcomes(w.db)[0]!.prompt, /\nlead, whom the developer lets pass messages on, delivered your message X1 to demo\.2\.author \(codex-author2\)\.\nlead edited it; the text that went:\n\nRebase feat\/d2\.\n/);
});

test('a [message] goes to the first covering delegate that did not send it, and comes back once stale, taken back, or no longer covered', (t) => {
  const w = world(t);
  sentX1(w);
  assert.equal(messageItem(w).delegated, undefined);
  // The sender's own name covers nothing: the item stays the developer's until another delegate can act.
  grant(w, 'codex-author1');
  assert.equal(messageItem(w).delegated, undefined);
  grant(w, 'lead');
  assert.equal(messageItem(w).delegated?.agent, 'lead');
  assert.ok(isHeld(messageItem(w)));

  sleepSync(31 * 60_000);
  assert.equal(messageItem(w).delegated?.stale, true);
  addNote(w.db, 'demo.1', 'lead', 'Checking the branch first');
  assert.ok(isHeld(messageItem(w)));
  sleepSync(1000);
  assert.ok(takeBack(w.db, attention(w.c), 'message:X1').ok);
  assert.equal(messageItem(w).takenBack?.agent, 'lead');
  removeDelegation(w.db, 'lead', null, null);
  assert.equal(messageItem(w).takenBack, undefined);

  // The recipient's task closed: only decline is left, for a delegate too.
  grant(w, 'late-lead');
  run(w.db, "UPDATE tasks SET closed_at = ?, outcome = 'abandoned' WHERE id = 'demo.2'", new Date(nowMs()).toISOString());
  assert.match(messageItem(w).delegated!.command, /^callboard message decline X1 --as late-lead/);
});

test("a target's task that closes before a delegate's approved message is typed: the sender is told who approved it, and why it did not go", (t) => {
  const w = world(t);
  sentX1(w);
  grant(w, 'lead');
  run(w.db, "UPDATE tasks SET parked_at = ?, parked_how = 'park', park_by = 'developer' WHERE id = 'demo.2'", new Date(nowMs()).toISOString());
  deliverMessage(w.c, 1, 'lead', null);
  run(w.db, "UPDATE tasks SET closed_at = ?, outcome = 'abandoned' WHERE id = 'demo.2'", new Date(nowMs()).toISOString());
  tick(w.c);
  assert.equal(message(w.db).status, 'undelivered');
  assert.match(outcomes(w.db)[0]!.prompt, /\nlead, whom the developer lets pass messages on, approved your message X1 to demo\.2\.author, but it was not delivered: demo\.2 closed before it could be delivered\.\n/);
});
