// A message between tasks' sessions, delivered through the handoff path
// (src/message.ts): Deliver types it into an idle target at once, or waits
// for a busy or parked one; it goes with delivery off too; the sender is told
// once it is typed; and a send cut short by a crash counts as delivered only
// on the message's own marker, never on the target's unrelated work.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from '../src/spawn.ts';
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
import { deliverMessage } from '../src/message.ts';
import { frozenClock, tempDir, type Cleanup } from './helpers.ts';

const BIN = join(import.meta.dirname, '..', 'bin', 'callboard');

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
  const r = spawnSync(BIN, ['hook', 'codex', '--launch', String(n), JSON.stringify({ type: 'agent-turn-complete', 'thread-id': `thread-${n}`, 'input-messages': inputMessages })], { env: process.env });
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
