// The client's one memory, shared by its advisor sessions: a change to a
// note another session changed after this one started is refused, never
// applied over it; other changes go in order, each logged with what the
// session that made it was doing. No tmux: the rows a pool of two sessions
// leaves, written directly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openDb, type DB } from '../src/db.ts';
import { busyReason, dropStaleRefusals, ingestMemory, memoryConflict, memoryText } from '../src/advisor.ts';
import { q, run } from '../src/store.ts';
import { setPref } from '../src/prefs.ts';
import type { Ctx } from '../src/engine.ts';
import { tempDir } from './helpers.ts';

function pool(t: { after: (fn: () => void) => void }): { db: DB; c: Ctx } {
  const db = openDb(join(tempDir(t), 'callboard.db'));
  t.after(() => db.close());
  run(db, "INSERT INTO clients (name) VALUES ('acme')");
  run(db, "INSERT INTO initiatives (id, name, client, lifecycle, created_at) VALUES ('advisor-acme', 'Advisor for acme', 'acme', 'advisor', '2026-12-01T09:00:00.000Z')");
  run(db, "INSERT INTO initiatives (id, name, client, created_at) VALUES ('demo', 'Demo', 'acme', '2026-12-01T09:00:00.000Z')");
  for (const task of ['advisor-acme', 'advisor-acme-2']) {
    run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES (?, 'advisor-acme', '/h', ?, '', '', '2026-12-01T09:00:00.000Z')", task, task);
    run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status) VALUES (?, ?, 'advisor', 'fake', '/h', ?, 'running')", `${task}.advisor`, task, `fake-${task}`);
  }
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES ('demo.1', 'demo', '/r', 'feat/x', 'main', '', '2026-12-01T09:00:00.000Z')");
  // Session 1 started at 10:00 and briefs demo.1; session 2 started at 10:05 for idea I2.
  run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at, started_at) VALUES (1, 'advisor-acme.advisor', 'confirmed', 'r1', '2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z')");
  run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at, started_at) VALUES (2, 'advisor-acme-2.advisor', 'confirmed', 'r2', '2026-12-01T10:05:00.000Z', '2026-12-01T10:05:00.000Z')");
  run(db, "INSERT INTO briefings (task_id, round, commit_sha, client, status, advisor, launch_id, created_at) VALUES ('demo.1', 1, 'abc', 'acme', 'briefing', 'advisor-acme.advisor', 1, '2026-12-01T10:00:00.000Z')");
  run(db, "INSERT INTO advisor_sessions (participant, client, task_id, item, assigned_at, launch_id) VALUES ('advisor-acme.advisor', 'acme', 'demo.1', 'briefing:demo.1', '2026-12-01T10:00:00.000Z', 1)");
  run(db, "INSERT INTO advisor_sessions (participant, client, task_id, item, assigned_at, launch_id) VALUES ('advisor-acme-2.advisor', 'acme', NULL, 'idea:I2', '2026-12-01T10:05:00.000Z', 2)");
  return { db, c: { db, adapter: {} as Ctx['adapter'], out: () => {} } };
}

const remember = (c: Ctx, who: string, at: string, extra: Record<string, unknown>) =>
  ingestMemory(c, { participant: who, action: 'remember', note_kind: 'asks', topic: 'retries', because: `${who} learned it`, at, ...extra });

test("a note another session changed after this one started is not changed over: the refusal says what it reads now", (t) => {
  const { db, c } = pool(t);
  // Session 1 adds N1 before session 2 starts; session 2 reads it at its start.
  remember(c, 'advisor-acme.advisor', '2026-12-01T10:01:00.000Z', { text: 'Asks about limits.', task: 'demo.1' });
  // Session 1 changes it again after session 2 started.
  remember(c, 'advisor-acme.advisor', '2026-12-01T10:06:00.000Z', { text: 'Asks how a limit was chosen.', replaces: 'N1', task: 'demo.1' });
  const s2 = q.participant(db, 'advisor-acme-2.advisor')!;
  assert.match(memoryConflict(db, s2, 1)!, /^N1 was changed by another advisor session at 2026-12-01T10:06:00\.000Z \(change 2, because: advisor-acme\.advisor learned it\), after yours started; it now reads: asks \[retries\] Asks how a limit was chosen\. Read your notes again \(callboard advisor memory\) and decide again; to make your change over it, run the same command with --over 2$/);
  assert.throws(() => remember(c, 'advisor-acme-2.advisor', '2026-12-01T10:07:00.000Z', { text: 'Asks about storage.', replaces: 'N1' }), /advisor memory: N1 was changed by another advisor session/);
  assert.throws(() => ingestMemory(c, { participant: 'advisor-acme-2.advisor', action: 'forget', replaces: 'N1', because: 'stale', at: '2026-12-01T10:07:00.000Z' }), /N1 was changed by another advisor session/);
  // The session's own changes, and session 1's, are no conflict to themselves.
  assert.equal(memoryConflict(db, q.participant(db, 'advisor-acme.advisor')!, 1), null);
  // A new note from session 2 goes in, after the others, logged with what it was doing.
  remember(c, 'advisor-acme-2.advisor', '2026-12-01T10:08:00.000Z', { text: 'Asks first where data is stored.' });
  const log = memoryText(db, 'acme', true);
  assert.match(log, /N1 add \(demo\.1\): asks \[retries\] Asks about limits\.\n    because: advisor-acme\.advisor learned it\n    during: writing briefing B1 on demo\.1/);
  assert.match(log, /N1 change \(demo\.1\): asks \[retries\] Asks how a limit was chosen\.\n    was: asks \[retries\] Asks about limits\./);
  assert.match(log, /N2 add: asks \[retries\] Asks first where data is stored\.\n    because: advisor-acme-2\.advisor learned it\n    during: answering your questions about idea I2$/);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM advisor_memory_log').get() as { n: number }).n, 3, 'the refused changes left no trace');
});

test('once a session starts after a change, it may change that note', (t) => {
  const { db, c } = pool(t);
  remember(c, 'advisor-acme.advisor', '2026-12-01T10:01:00.000Z', { text: 'Asks about limits.' });
  remember(c, 'advisor-acme-2.advisor', '2026-12-01T10:06:00.000Z', { text: 'Asks about limits, and who chose them.', replaces: 'N1' });
  assert.equal((db.prepare("SELECT text FROM advisor_notes WHERE id = 1").get() as { text: string }).text, 'Asks about limits, and who chose them.');
});

test('a session that read the change it was refused over may make its own, over that change; a change that came in between is still refused', (t) => {
  const { db, c } = pool(t);
  remember(c, 'advisor-acme.advisor', '2026-12-01T10:01:00.000Z', { text: 'Asks about limits.' });
  remember(c, 'advisor-acme.advisor', '2026-12-01T10:06:00.000Z', { text: 'Asks how a limit was chosen.', replaces: 'N1' });
  const s2 = q.participant(db, 'advisor-acme-2.advisor')!;
  // Refused, naming change 2; read, and decided again: over change 2, it goes in.
  assert.throws(() => remember(c, 'advisor-acme-2.advisor', '2026-12-01T10:07:00.000Z', { text: 'Asks who chose a limit.', replaces: 'N1' }), /run the same command with --over 2$/);
  assert.equal(memoryConflict(db, s2, 1, 2), null);
  // Session 1 changes it again before session 2 sends: over 2 no longer covers it.
  remember(c, 'advisor-acme.advisor', '2026-12-01T10:08:00.000Z', { text: 'Asks how a limit was measured.', replaces: 'N1' });
  assert.throws(() => remember(c, 'advisor-acme-2.advisor', '2026-12-01T10:09:00.000Z', { text: 'Asks who chose a limit.', replaces: 'N1', over: 2 }), /\(change 3, because: [^)]*\), after change 2, which you read; .*--over 3$/);
  remember(c, 'advisor-acme-2.advisor', '2026-12-01T10:10:00.000Z', { text: 'Asks who chose a limit, and how it was measured.', replaces: 'N1', over: 3 });
  assert.equal((db.prepare('SELECT text FROM advisor_notes WHERE id = 1').get() as { text: string }).text, 'Asks who chose a limit, and how it was measured.');
  ingestMemory(c, { participant: 'advisor-acme-2.advisor', action: 'forget', replaces: 'N1', because: 'the developer said it is wrong', at: '2026-12-01T10:11:00.000Z' });
  assert.equal((db.prepare('SELECT removed_at FROM advisor_notes WHERE id = 1').get() as { removed_at: string | null }).removed_at, '2026-12-01T10:11:00.000Z', "its own change is no conflict to itself");
});

test("in a lane, where the command cannot check, a refused change is typed back into the session that made it, not left for the developer", (t) => {
  const { db, c } = pool(t);
  setPref(db, { layer: 'client', scope: 'acme' }, 'lanes.enabled', 'on');
  remember(c, 'advisor-acme.advisor', '2026-12-01T10:01:00.000Z', { text: 'Asks about limits.' });
  remember(c, 'advisor-acme.advisor', '2026-12-01T10:06:00.000Z', { text: 'Asks how a limit was chosen.', replaces: 'N1' });
  // No throw, so the signal is not a rejected one for the developer; nothing is changed.
  remember(c, 'advisor-acme-2.advisor', '2026-12-01T10:07:00.000Z', { text: 'Asks about storage.', replaces: 'N1' });
  assert.equal((db.prepare('SELECT text FROM advisor_notes WHERE id = 1').get() as { text: string }).text, 'Asks how a limit was chosen.');
  const hs = db.prepare("SELECT kind, to_participant, prompt FROM handoffs WHERE kind = 'advisor-memory-refused'").all() as { to_participant: string; prompt: string }[];
  assert.equal(hs.length, 1);
  assert.equal(hs[0]!.to_participant, 'advisor-acme-2.advisor');
  // It carries what the note now reads, and no read command the lane refuses.
  assert.match(hs[0]!.prompt, /did not save your last change to your notes: N1 was changed by another advisor session .*it now reads: asks \[retries\] Asks how a limit was chosen\. Decide again on what it now reads; to make your change over it, run the same command with --over 2/);
  assert.doesNotMatch(hs[0]!.prompt, /callboard advisor memory/);
  // The same signal ingested again is not typed twice; over the change it names, the change goes in.
  remember(c, 'advisor-acme-2.advisor', '2026-12-01T10:07:00.000Z', { text: 'Asks about storage.', replaces: 'N1' });
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM handoffs WHERE kind = 'advisor-memory-refused'").get() as { n: number }).n, 1);
  remember(c, 'advisor-acme-2.advisor', '2026-12-01T10:08:00.000Z', { text: 'Asks about storage.', replaces: 'N1', over: 2 });
  assert.equal((db.prepare('SELECT text FROM advisor_notes WHERE id = 1').get() as { text: string }).text, 'Asks about storage.');
});

test("a laned refusal keeps its session's slot until read, and is never typed into a fresh session that replaced it", (t) => {
  const { db, c } = pool(t);
  setPref(db, { layer: 'client', scope: 'acme' }, 'lanes.enabled', 'on');
  remember(c, 'advisor-acme.advisor', '2026-12-01T10:01:00.000Z', { text: 'Asks about limits.' });
  remember(c, 'advisor-acme.advisor', '2026-12-01T10:06:00.000Z', { text: 'Asks how a limit was chosen.', replaces: 'N1' });
  remember(c, 'advisor-acme-2.advisor', '2026-12-01T10:07:00.000Z', { text: 'Asks about storage.', replaces: 'N1' });
  const s2 = () => q.participant(db, 'advisor-acme-2.advisor')!;
  const refusals = () => db.prepare("SELECT trigger_key, status FROM handoffs WHERE kind = 'advisor-memory-refused'").all() as { trigger_key: string; status: string }[];
  assert.match(refusals()[0]!.trigger_key, /#L2$/, 'it names the launch that made the change');
  // Pending, it keeps the slot busy, so no waiting unit takes the slot first.
  assert.equal(busyReason(c, s2()), 'it has a refused change to your notes to read');
  dropStaleRefusals(db, s2());
  assert.equal(refusals()[0]!.status, 'pending', 'its own session is still live');
  // The slot's session is replaced (it exited, or the developer restarted it): the refusal is cancelled, not typed into L3.
  run(db, "UPDATE launches SET status = 'ended' WHERE id = 2");
  run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at, started_at) VALUES (3, 'advisor-acme-2.advisor', 'confirmed', 'r3', '2026-12-01T10:09:00.000Z', '2026-12-01T10:09:00.000Z')");
  dropStaleRefusals(db, s2());
  assert.deepEqual(refusals().map((h) => h.status), ['cancelled']);
  assert.equal(busyReason(c, s2()), null);
  // A refused change ingested only after its session was replaced types nothing at all.
  remember(c, 'advisor-acme.advisor', '2026-12-01T10:10:00.000Z', { text: 'Asks how a limit was measured.', replaces: 'N1' });
  remember(c, 'advisor-acme-2.advisor', '2026-12-01T10:08:00.000Z', { text: 'Asks about storage.', replaces: 'N1' });
  assert.equal(refusals().length, 1);
  assert.equal((db.prepare('SELECT text FROM advisor_notes WHERE id = 1').get() as { text: string }).text, 'Asks how a limit was measured.');
});
