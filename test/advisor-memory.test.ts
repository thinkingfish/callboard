// The workspace's one memory, written by its memory-maker alone: advisor
// sessions propose changes, and the memory-maker settles each, in order,
// applied by a change that cites it or declined; a note that rests on the
// developer's words changes only with theirs; and each workspace's memory,
// proposals, and memory-maker are its own. No tmux: the rows a pool of two
// advisor sessions and a memory-maker leave, written directly, and the
// signals ingested as the watcher ingests them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, type DB } from '../src/db.ts';
import {
  advisorDirs, advisorLabel, advisorOf, advisorStanding, briefingsOnClose, caseDirOf, driveAdvisor, ingestDecline, ingestMemory, ingestPropose, legacyCaseDir, memoryMakerOf, memoryText, memoryView, statusLines,
} from '../src/advisor.ts';
import { setPref } from '../src/prefs.ts';
import { q, run, type HandoffRow } from '../src/store.ts';
import { eventState, sendHandoff, type Ctx } from '../src/engine.ts';
import { TmuxAdapter } from '../src/adapters/tmux.ts';
import { attention } from '../src/view.ts';
import { noteStartFailed } from '../src/advisordown.ts';
import { tempDir } from './helpers.ts';

const T0 = '2026-12-01T09:00:00.000Z';

function pool(t: { after: (fn: () => void) => void }): { db: DB; c: Ctx } {
  const db = openDb(join(tempDir(t), 'callboard.db'));
  t.after(() => db.close());
  for (const client of ['acme', 'beta']) {
    run(db, 'INSERT INTO clients (name) VALUES (?)', client);
    run(db, "INSERT INTO initiatives (id, name, client, lifecycle, created_at) VALUES (?, ?, ?, 'advisor', ?)", `advisor-${client}`, `Advisor for ${client}`, client, T0);
    for (const task of [`advisor-${client}`, `advisor-${client}-2`, `advisor-${client}-memory`]) {
      run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES (?, ?, '/h', ?, '', '', ?)", task, `advisor-${client}`, task, T0);
      run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status) VALUES (?, ?, 'advisor', 'fake', '/h', ?, 'running')", `${task}.advisor`, task, `fake-${task}`);
    }
  }
  run(db, "INSERT INTO initiatives (id, name, client, created_at) VALUES ('demo', 'Demo', 'acme', ?)", T0);
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES ('demo.1', 'demo', '/r', 'feat/x', 'main', '', ?)", T0);
  // acme: session 1 briefs demo.1, session 2 answers about idea I2, and the memory-maker runs as L3. beta's memory-maker is L4.
  const launch = (id: number, p: string, at: string) =>
    run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at, started_at) VALUES (?, ?, 'confirmed', ?, ?, ?)", id, p, `r${id}`, at, at);
  launch(1, 'advisor-acme.advisor', '2026-12-01T10:00:00.000Z');
  launch(2, 'advisor-acme-2.advisor', '2026-12-01T10:05:00.000Z');
  launch(3, 'advisor-acme-memory.advisor', '2026-12-01T10:06:00.000Z');
  launch(4, 'advisor-beta-memory.advisor', '2026-12-01T10:06:00.000Z');
  launch(5, 'advisor-beta.advisor', '2026-12-01T10:06:00.000Z');
  run(db, "INSERT INTO briefings (task_id, round, commit_sha, client, status, advisor, launch_id, created_at) VALUES ('demo.1', 1, 'abc', 'acme', 'briefing', 'advisor-acme.advisor', 1, ?)", T0);
  run(db, "INSERT INTO advisor_sessions (participant, client, task_id, item, assigned_at, launch_id) VALUES ('advisor-acme.advisor', 'acme', 'demo.1', 'briefing:demo.1', '2026-12-01T10:00:00.000Z', 1)");
  run(db, "INSERT INTO advisor_sessions (participant, client, task_id, item, assigned_at, launch_id) VALUES ('advisor-acme-2.advisor', 'acme', NULL, 'idea:I2', '2026-12-01T10:05:00.000Z', 2)");
  return { db, c: { db, adapter: {} as Ctx['adapter'], out: () => {} } };
}

const A1 = 'advisor-acme.advisor';
const A2 = 'advisor-acme-2.advisor';
const MM = 'advisor-acme-memory.advisor';

let clock = 0;
const at = () => new Date(Date.parse('2026-12-01T11:00:00.000Z') + ++clock * 60_000).toISOString();

const propose = (c: Ctx, who: string, extra: Record<string, unknown>) =>
  ingestPropose(c, { participant: who, note_kind: 'asks', topic: 'retries', because: `${who} learned it`, at: at(), ...extra });
const remember = (c: Ctx, forP: string, extra: Record<string, unknown>) =>
  ingestMemory(c, { participant: MM, action: 'remember', for: forP, note_kind: 'asks', topic: 'retries', at: at(), ...extra });
/** Callboard gives the waiting proposals to the memory-maker's session, as its pass does. */
const give = (db: DB, launch = 3, client = 'acme') =>
  run(db, "UPDATE advisor_proposals SET taken_by = ?, taken_at = ? WHERE client = ? AND status = 'waiting'", launch, at(), client);
const note = (db: DB, id: number) => db.prepare('SELECT text, source, removed_at FROM advisor_notes WHERE id = ?').get(id) as { text: string; source: string; removed_at: string | null };
const status = (db: DB) => (db.prepare('SELECT id, status FROM advisor_proposals ORDER BY id').all() as { id: number; status: string }[]).map((x) => `P${x.id} ${x.status}`);

test('proposals from two advisors are applied once each, in order, with no lost update', (t) => {
  const { db, c } = pool(t);
  propose(c, A1, { text: 'Asks about limits.', task: 'demo.1' });
  give(db);
  remember(c, 'P1', { text: 'Asks about limits.' });
  // Both sessions read N1 as it is now, and each proposes a change to it.
  propose(c, A1, { text: 'Asks how a limit was chosen.', replaces: 'N1', task: 'demo.1' });
  propose(c, A2, { text: 'Asks who chose a limit.', replaces: 'N1' });
  give(db);
  // Out of order is refused: P2 comes first, or with P3 in one change.
  assert.throws(() => remember(c, 'P3', { replaces: 'N1', text: 'Asks who chose a limit.' }), /settle P2 first: proposals are settled in order, or together in one change/);
  remember(c, 'P2', { replaces: 'N1', text: 'Asks how a limit was chosen.' });
  // P3 was proposed over the older text: the memory-maker reads that N1 changed since, and merges, so P2's change is not lost.
  const view = memoryView(db, 'acme');
  assert.match(view.waiting[0]!.text, /^P3, from fake-advisor-acme-2's own inference, answering your questions about idea I2: change N1 to asks \[retries\] Asks who chose a limit\. \(N1 changed after it was proposed; it now reads: asks \[retries\] Asks how a limit was chosen\.\)\. Because: advisor-acme-2\.advisor learned it$/);
  remember(c, 'P3', { replaces: 'N1', text: 'Asks how a limit was chosen, and who chose it.', because: 'merged with P2' });
  assert.equal(note(db, 1).text, 'Asks how a limit was chosen, and who chose it.');
  // Each applied once: a settled proposal is not settled again.
  assert.throws(() => remember(c, 'P2', { replaces: 'N1', text: 'Asks about limits.' }), /P2 is applied already/);
  assert.throws(() => ingestDecline(c, { participant: MM, proposal: 'P3', because: 'no', at: at() }), /P3 is applied already/);
  assert.deepEqual(status(db), ['P1 applied', 'P2 applied', 'P3 applied']);
  const changes = db.prepare('SELECT change_id, proposal_id FROM advisor_change_proposals ORDER BY change_id').all() as { change_id: number; proposal_id: number }[];
  assert.deepEqual(changes.map((x) => `${x.change_id}:P${x.proposal_id}`), ['1:P1', '2:P2', '3:P3']);
  const log = memoryText(db, 'acme', true);
  assert.match(log, /N1 add \(demo\.1\): asks \[retries\] Asks about limits\.\n    proposal P1, from fake-advisor-acme's own inference, writing briefing B1 on demo\.1: add asks \[retries\] Asks about limits\. Because: advisor-acme\.advisor learned it/);
  assert.match(log, /N1 change: asks \[retries\] Asks how a limit was chosen, and who chose it\.\n    was: asks \[retries\] Asks how a limit was chosen\.\n    because: merged with P2\n    proposal P3, from fake-advisor-acme-2's own inference, answering your questions about idea I2: change N1/);
});

test('one change may settle several proposals, and a proposal may be split into several notes until a later one is settled', (t) => {
  const { db, c } = pool(t);
  propose(c, A1, { text: 'Asks about limits.' });
  propose(c, A2, { text: 'Asks about limits first.' });
  propose(c, A2, { note_kind: 'depth', topic: 'storage', text: 'Goes deep on storage, and on its limits.' });
  give(db);
  // Duplicates: one note for both.
  remember(c, 'P1,P2', { text: 'Asks about limits first.' });
  // P3 split in two.
  remember(c, 'P3', { note_kind: 'depth', topic: 'storage', text: 'Goes deep on storage.' });
  remember(c, 'P3', { note_kind: 'depth', topic: 'limits', text: 'Goes deep on limits.' });
  assert.deepEqual(status(db), ['P1 applied', 'P2 applied', 'P3 applied']);
  // Once a later one is settled, an earlier one is done.
  propose(c, A1, { text: 'Asks about retries.' });
  give(db);
  remember(c, 'P4', { text: 'Asks about retries.' });
  assert.throws(() => remember(c, 'P3', { note_kind: 'depth', topic: 'x', text: 'More.' }), /P3 is applied already/);
});

test("the developer's correction wins over an advisor's inference: a note resting on their words changes only with theirs", (t) => {
  const { db, c } = pool(t);
  // The advisor inferred it; the developer corrected it later: in order, theirs is the note.
  propose(c, A1, { note_kind: 'understands', topic: 'scheduler', text: 'Knows the scheduler well.' });
  // A proposal names a note that exists.
  assert.throws(() => propose(c, A2, { note_kind: 'understands', topic: 'x', text: 'y', replaces: 'N1', developer: "I've never read the scheduler code" }), /workspace acme has no note N1/);
  give(db);
  remember(c, 'P1', { note_kind: 'understands', topic: 'scheduler', text: 'Knows the scheduler well.' });
  propose(c, A2, { note_kind: 'understands', topic: 'scheduler', text: 'Has not read the scheduler.', replaces: 'N1', developer: "I've never read the scheduler code" });
  give(db);
  remember(c, 'P2', { note_kind: 'understands', topic: 'scheduler', text: 'Has not read the scheduler code.', replaces: 'N1' });
  assert.deepEqual({ ...note(db, 1) }, { text: 'Has not read the scheduler code.', source: 'developer', removed_at: null });
  // An advisor's later inference against it is refused, whatever its form; declined, it changes nothing.
  propose(c, A1, { note_kind: 'understands', topic: 'scheduler', text: 'Reads the scheduler code.', replaces: 'N1', because: 'the briefing quoted it' });
  propose(c, A1, { forget: 'N1', because: 'it seems stale' });
  give(db);
  assert.throws(() => remember(c, 'P3', { note_kind: 'understands', topic: 'scheduler', text: 'Reads the scheduler code.', replaces: 'N1' }),
    /N1 rests on the developer's own words, and P3 is an advisor's inference; only a proposal of theirs changes it\. Decline the proposal, or add a note beside it/);
  assert.throws(() => ingestMemory(c, { participant: MM, action: 'forget', replaces: 'N1', for: 'P3,P4', at: at() }), /N1 rests on the developer's own words/);
  ingestDecline(c, { participant: MM, proposal: 'P3', because: "N1 is the developer's own word", at: at() });
  ingestDecline(c, { participant: MM, proposal: 'P4', because: "N1 is the developer's own word", at: at() });
  assert.equal(note(db, 1).text, 'Has not read the scheduler code.');
  assert.deepEqual(status(db), ['P1 applied', 'P2 applied', 'P3 declined', 'P4 declined']);
  // The developer's own word changes it again.
  propose(c, A2, { forget: 'N1', because: 'the developer said they read it now', developer: 'I read the scheduler last week' });
  give(db);
  ingestMemory(c, { participant: MM, action: 'forget', replaces: 'N1', for: 'P5', at: at() });
  assert.ok(note(db, 1).removed_at);
  const log = memoryText(db, 'acme', true);
  assert.match(log, /proposal P2, from the developer's own words, "I've never read the scheduler code", via fake-advisor-acme-2/);
  assert.match(log, /Declined proposals \(2\):\n.*P3, from fake-advisor-acme's own inference.*\n    declined: N1 is the developer's own word/);
  assert.match(memoryText(db, 'acme', false), /^What the advisor for acme remembers/);
});

test('only the memory-maker writes, only what it was given; advisors only propose; each workspace keeps its own', (t) => {
  const { db, c } = pool(t);
  propose(c, A1, { text: 'Asks about limits.' });
  assert.throws(() => ingestMemory(c, { participant: A1, action: 'remember', for: 'P1', note_kind: 'asks', topic: 'x', text: 'y', at: at() }),
    /only the memory-maker writes the memory; propose the change instead: callboard advisor propose/);
  assert.throws(() => ingestPropose(c, { participant: MM, note_kind: 'asks', topic: 'x', text: 'y', because: 'z', at: at() }), /you are the memory-maker/);
  assert.throws(() => ingestPropose(c, { participant: 'demo.1.author', note_kind: 'asks', topic: 'x', text: 'y', because: 'z' }), /comes only from a workspace's advisor/);
  // Not given to it yet: Callboard gives proposals in batches, each time the memory-maker's turn is over.
  assert.throws(() => remember(c, 'P1', { text: 'Asks about limits.' }), /P1 was not given to you/);
  give(db);
  // Another workspace's memory-maker cannot touch it, nor its advisors acme's notes.
  assert.throws(() => ingestMemory(c, { participant: 'advisor-beta-memory.advisor', action: 'remember', for: 'P1', note_kind: 'asks', topic: 'x', text: 'y', at: at() }), /workspace beta has no proposal P1/);
  remember(c, 'P1', { text: 'Asks about limits.' });
  assert.throws(() => propose(c, 'advisor-beta.advisor', { forget: 'N1' }), /workspace beta has no note N1/);
  assert.throws(() => propose(c, 'advisor-beta.advisor', { text: 'x', task: 'demo.1' }), /demo\.1 is not a task of workspace beta/);
  propose(c, 'advisor-beta.advisor', { text: 'Asks about uptime.' });
  give(db, 4, 'beta');
  ingestMemory(c, { participant: 'advisor-beta-memory.advisor', action: 'remember', for: 'P2', note_kind: 'asks', topic: 'uptime', text: 'Asks about uptime.', at: at() });
  assert.deepEqual(memoryView(db, 'acme').notes.map((n) => n.text), ['Asks about limits.']);
  assert.deepEqual(memoryView(db, 'beta').notes.map((n) => n.text), ['Asks about uptime.']);
  // A note's checks hold for a proposal as for a change.
  assert.throws(() => propose(c, A1, { text: 'x'.repeat(601) }), /a note is at most 600 characters/);
  assert.throws(() => propose(c, A1, { text: 'x', because: '' }), /--because says what prompted it/);
});

test('a memory signal the watcher reads again after a crash does nothing again; a change split over two signals is two changes', (t) => {
  const { db, c } = pool(t);
  const add = { participant: A1, note_kind: 'asks', topic: 'retries', because: 'the briefing', text: 'Asks about limits.' };
  // The same spool entry twice, as after a crash between its commit and its removal.
  ingestPropose(c, { ...add, at: at() }, 'propose-1');
  ingestPropose(c, { ...add, at: at() }, 'propose-1');
  ingestPropose(c, { ...add, text: 'Asks about budgets.', at: at() }, 'propose-2');
  assert.deepEqual(status(db), ['P1 waiting', 'P2 waiting']);
  give(db);
  const remember1 = { participant: MM, action: 'remember', for: 'P1', note_kind: 'asks', topic: 'retries', text: 'Asks about limits.' };
  ingestMemory(c, { ...remember1, at: at() }, 'remember-1');
  ingestMemory(c, { ...remember1, at: at() }, 'remember-1');
  // P1 split: a second signal of its own cites it again, and is a change of its own.
  ingestMemory(c, { ...remember1, topic: 'limits', text: 'Asks who chose a limit.', at: at() }, 'remember-2');
  ingestDecline(c, { participant: MM, proposal: 'P2', because: 'one note says it', at: at() }, 'decline-1');
  ingestDecline(c, { participant: MM, proposal: 'P2', because: 'one note says it', at: at() }, 'decline-1');
  assert.deepEqual(memoryView(db, 'acme').notes.map((n) => n.text).sort(), ['Asks about limits.', 'Asks who chose a limit.']);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM advisor_memory_log').get() as { n: number }).n, 2);
  assert.deepEqual(status(db), ['P1 applied', 'P2 declined']);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM advisor_memory_signals').get() as { n: number }).n, 5);
});

test("a seat whose ID is another workspace's is never this workspace's: workspace gamma's memory-maker is not workspace gamma-memory's first advisor", (t) => {
  const { db, c } = pool(t);
  for (const client of ['gamma', 'gamma-memory']) {
    run(db, 'INSERT INTO clients (name) VALUES (?)', client);
    run(db, "INSERT INTO initiatives (id, name, client, lifecycle, created_at) VALUES (?, ?, ?, 'advisor', ?)", `advisor-${client}`, `Advisor for ${client}`, client, T0);
  }
  // gamma-memory's first slot carries the ID gamma's memory-maker would have, and is live, idle on standby.
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES ('advisor-gamma-memory', 'advisor-gamma-memory', '/h', 'x', '', '', ?)", T0);
  run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status) VALUES ('advisor-gamma-memory.advisor', 'advisor-gamma-memory', 'advisor', 'fake', '/h', 'fake-gm', 'running')");
  run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at, started_at) VALUES (9, 'advisor-gamma-memory.advisor', 'confirmed', 'r9', ?, ?)", T0, T0);
  run(db, "INSERT INTO advisor_sessions (participant, client, task_id, item, assigned_at, launch_id) VALUES ('advisor-gamma-memory.advisor', 'gamma-memory', NULL, 'standby', ?, 9)", T0);
  assert.equal(advisorOf(db, 'gamma-memory')?.id, 'advisor-gamma-memory.advisor');
  assert.equal(memoryMakerOf(db, 'gamma'), undefined);
  // So is beta's memory-maker not workspace beta-memory's first advisor.
  run(db, 'INSERT INTO clients (name) VALUES (?)', 'beta-memory');
  run(db, "INSERT INTO initiatives (id, name, client, lifecycle, created_at) VALUES ('advisor-beta-memory', 'x', 'beta-memory', 'advisor', ?)", T0);
  assert.equal(advisorOf(db, 'beta-memory'), undefined);
  // A proposal waits for gamma: its memory-maker cannot be set up, and gamma-memory's session is left alone, given nothing.
  run(db, "INSERT INTO advisor_proposals (client, action, kind, topic, text, because, source, proposed_by, proposed_at, status) VALUES ('gamma', 'add', 'asks', 'x', 'y', 'z', 'advisor', 'advisor-gamma.advisor', ?, 'waiting')", T0);
  const quiet: Ctx = { db, adapter: { inspect: () => { throw new Error('touched a session'); }, status: () => { throw new Error('touched a session'); }, kill: () => { throw new Error('killed a session'); } } as unknown as Ctx['adapter'], out: () => {} };
  driveAdvisor(quiet, 'gamma');
  assert.equal(q.latestLaunch(db, 'advisor-gamma-memory.advisor')!.status, 'confirmed');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM handoffs WHERE task_id = 'advisor-gamma-memory'").get()!['n'], 0);
  void c;
});

test('a case written where cases were kept before they moved under the advisor home is still its session\'s to write, and goes when its task closes', (t) => {
  const { db } = pool(t);
  const was = process.env['CALLBOARD_HOME'];
  process.env['CALLBOARD_HOME'] = tempDir(t);
  t.after(() => (was === undefined ? delete process.env['CALLBOARD_HOME'] : (process.env['CALLBOARD_HOME'] = was)));
  const old = legacyCaseDir('demo.1');
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, 'briefing.md'), 'a draft');
  run(db, 'UPDATE briefings SET case_dir = ? WHERE task_id = ?', old, 'demo.1');
  run(db, 'UPDATE advisor_sessions SET case_dir = ? WHERE participant = ?', old, A1);
  const home = join(process.env['CALLBOARD_HOME']!, 'advisors', 'acme');
  assert.deepEqual(advisorDirs(db, q.participant(db, A1)!), [home, old]);
  assert.deepEqual(advisorDirs(db, q.participant(db, A2)!), [home]);
  // Closing demo.1 removes the case wherever it was written.
  mkdirSync(caseDirOf('acme', 'demo.1'), { recursive: true });
  const c: Ctx = { db, adapter: { inspect: () => null, status: () => null, kill: () => {} } as unknown as Ctx['adapter'], out: () => {} };
  briefingsOnClose(c, q.task(db, 'demo.1')!);
  assert.equal(existsSync(old), false);
  assert.equal(existsSync(caseDirOf('acme', 'demo.1')), false);
});

test('lowering advisor.max-sessions below a mixed pool ends the standby session it has no room for, before any work takes it', (t) => {
  const { db } = pool(t);
  // acme: slot 1 briefs demo.1, slot 2 answers about idea I2, and slot 3 waits on standby.
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES ('advisor-acme-3', 'advisor-acme', '/h', 'advisor-acme-3', '', '', ?)", T0);
  run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status) VALUES ('advisor-acme-3.advisor', 'advisor-acme-3', 'advisor', 'fake', '/h', 'fake-advisor-acme-3', 'running')");
  run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at, started_at) VALUES (6, 'advisor-acme-3.advisor', 'confirmed', 'r6', ?, ?)", T0, T0);
  run(db, "INSERT INTO advisor_sessions (participant, client, task_id, item, assigned_at, launch_id) VALUES ('advisor-acme-3.advisor', 'acme', NULL, 'standby', ?, 6)", T0);
  const c: Ctx = { db, adapter: { inspect: () => null, status: () => null, kill: () => {}, attachCommand: () => 'attach' } as unknown as Ctx['adapter'], out: () => {} };
  assert.match(statusLines(c, 'acme').join('\n'), /pool: 2 serving, 1 on standby, of 3\n/);
  setPref(db, { layer: 'client', scope: 'acme' }, 'advisor.max-sessions', '2');
  // A question arrives in the same pass: it waits for a free session, not the standby one.
  run(db, "INSERT INTO advisor_consults (client, task_id, item, question, asked_at, status) VALUES ('acme', NULL, 'idea:I9', 'Why?', ?, 'waiting')", T0);
  driveAdvisor(c, 'acme');
  assert.equal(q.latestLaunch(db, 'advisor-acme-3.advisor')!.status, 'ended');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM advisor_sessions WHERE item = 'standby'").get()!['n'], 0);
  assert.equal(db.prepare("SELECT advisor FROM advisor_consults WHERE item = 'idea:I9'").get()!['advisor'], null);
  assert.equal(q.latestLaunch(db, A1)!.status, 'confirmed');
  assert.equal(q.latestLaunch(db, A2)!.status, 'confirmed');
  assert.match(statusLines(c, 'acme').join('\n'), /pool: 2 serving, 0 on standby, of 2\n/);
});

test('lowered below its pool, with the work in a later slot, a workspace starts no fresh session in the slot standby left: the question waits', (t) => {
  const { db } = pool(t);
  // acme: slot 1 waits on standby; slot 2 answers the developer's question about idea I2.
  run(db, "DELETE FROM briefings WHERE advisor = 'advisor-acme.advisor'");
  run(db, "UPDATE advisor_sessions SET task_id = NULL, item = 'standby' WHERE participant = 'advisor-acme.advisor'");
  run(db, "INSERT INTO advisor_consults (client, task_id, item, question, asked_at, status, advisor, launch_id) VALUES ('acme', NULL, 'idea:I2', 'Why?', ?, 'waiting', 'advisor-acme-2.advisor', 2)", T0);
  const c: Ctx = { db, adapter: { inspect: () => null, status: () => null, kill: () => {}, attachCommand: () => 'attach' } as unknown as Ctx['adapter'], out: () => {} };
  assert.match(statusLines(c, 'acme').join('\n'), /pool: 1 serving, 1 on standby, of 3[;\n]/);
  setPref(db, { layer: 'client', scope: 'acme' }, 'advisor.max-sessions', '1');
  // A question on another item arrives in the same pass: the one session the pool allows is busy, so it waits.
  run(db, "INSERT INTO advisor_consults (client, task_id, item, question, asked_at, status) VALUES ('acme', NULL, 'idea:I9', 'And this?', ?, 'waiting')", T0);
  driveAdvisor(c, 'acme');
  assert.equal(q.latestLaunch(db, A1)!.status, 'ended', 'standby beyond the pool ended');
  const x = db.prepare("SELECT status, advisor, reason FROM advisor_consults WHERE item = 'idea:I9'").get() as { status: string; advisor: string | null; reason: string };
  assert.deepEqual({ status: x.status, advisor: x.advisor }, { status: 'waiting', advisor: null });
  assert.match(x.reason, /^waiting for a free advisor session: all 1 are busy \(fake-advisor-acme-2: it is answering your question C1 on idea:I2\)$/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM launches WHERE participant_id = 'advisor-acme.advisor'").get()!['n'], 1, 'no launch requested for slot 1');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM launch_waits').get()!['n'], 0, 'nor queued');
  assert.equal(q.latestLaunch(db, A2)!.status, 'confirmed');
});

test("a workspace in its lane keeps no standby: a standby session's lane is fixed at its start and would not hold a later checkout", (t) => {
  const { db } = pool(t);
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES ('advisor-acme-3', 'advisor-acme', '/h', 'advisor-acme-3', '', '', ?)", T0);
  run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status) VALUES ('advisor-acme-3.advisor', 'advisor-acme-3', 'advisor', 'fake', '/h', 'fake-advisor-acme-3', 'running')");
  run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at, started_at) VALUES (6, 'advisor-acme-3.advisor', 'confirmed', 'r6', ?, ?)", T0, T0);
  run(db, "INSERT INTO advisor_sessions (participant, client, task_id, item, assigned_at, launch_id) VALUES ('advisor-acme-3.advisor', 'acme', NULL, 'standby', ?, 6)", T0);
  const c: Ctx = { db, adapter: { inspect: () => null, status: () => null, kill: () => {}, attachCommand: () => 'attach' } as unknown as Ctx['adapter'], out: () => {} };
  setPref(db, { layer: 'client', scope: 'acme' }, 'advisor.standby', '2');
  setPref(db, { layer: 'client', scope: 'acme' }, 'lanes.enabled', 'on');
  driveAdvisor(c, 'acme');
  assert.equal(q.latestLaunch(db, 'advisor-acme-3.advisor')!.status, 'ended', 'the standby session goes, before any work takes it');
  assert.match((db.prepare("SELECT detail FROM events WHERE kind = 'advisor-standby-retired'").get() as { detail: string }).detail, /which a workspace in its lane does not keep/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM advisor_sessions WHERE item = 'standby'").get()!['n'], 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM launches WHERE participant_id = 'advisor-acme-3.advisor'").get()!['n'], 1, 'and none is started to refill it');
  assert.match(statusLines(c, 'acme').join('\n'), /none kept on standby in its lane, so each briefing or question starts a session/);
  // beta, with no lane, keeps its standby.
  assert.doesNotMatch(statusLines(c, 'beta').join('\n'), /in its lane/);
});

test("the agents view's pane for each advisor session: one serving a task or item, one on standby, and the memory-maker", (t) => {
  const { db, c } = pool(t);
  const p = (id: string) => q.participant(db, id)!;
  // Serving demo.1, writing its briefing; serving idea I2, with nothing more to do there.
  assert.deepEqual({ ...advisorStanding(c, p(A1)), sinceAgo: '' },
    { kind: 'advisor', client: 'acme', task: 'demo.1', item: 'briefing:demo.1', doing: 'it is writing the briefing on demo.1', since: '2026-12-01T10:00:00.000Z', sinceAgo: '' });
  assert.match((advisorStanding(c, p(A1)) as { sinceAgo: string }).sinceAgo, / ago$/);
  assert.deepEqual({ ...advisorStanding(c, p(A2)), sinceAgo: '' },
    { kind: 'advisor', client: 'acme', task: null, item: 'idea:I2', doing: 'idle, serving idea:I2: it keeps the case for your questions about it', since: '2026-12-01T10:05:00.000Z', sinceAgo: '' });
  // On standby, since it was put there.
  run(db, "UPDATE advisor_sessions SET task_id = NULL, item = 'standby', assigned_at = '2026-12-01T10:30:00.000Z' WHERE participant = ?", A2);
  assert.deepEqual({ ...advisorStanding(c, p(A2)), sinceAgo: '' }, { kind: 'standby', client: 'acme', since: '2026-12-01T10:30:00.000Z', sinceAgo: '', held: null });
  // A slot whose session ended has no pane: the agents view says how to see the pool.
  run(db, "UPDATE launches SET status = 'ended' WHERE id = 2");
  assert.equal(advisorStanding(c, p(A2)), null);
  // The memory-maker: the proposals waiting for it, and its last changes, newest first.
  propose(c, A1, { text: 'Asks about limits.', task: 'demo.1' });
  give(db);
  remember(c, 'P1', { text: 'Asks about limits.' });
  propose(c, A1, { text: 'Asks about retries.' });
  const mm = advisorStanding(c, p(MM));
  assert.equal(mm?.kind, 'memory-maker');
  if (mm?.kind !== 'memory-maker') return;
  assert.equal(mm.client, 'acme');
  assert.deepEqual([mm.notes, mm.changeCount, mm.waiting.length, mm.changes.length], [1, 1, 1, 1]);
  assert.match(mm.waiting[0]!, /^P2, from fake-advisor-acme's own inference, writing briefing B1: add asks \[retries\] Asks about retries\. Because: advisor-acme\.advisor learned it$/);
  assert.match(mm.changes[0]!, /^.* ago: N1 added: asks \[retries\] Asks about limits\. Because: /);
  // Another workspace's memory-maker shows its own.
  const beta = advisorStanding(c, p('advisor-beta-memory.advisor'));
  assert.deepEqual(beta?.kind === 'memory-maker' ? [beta.client, beta.waiting.length, beta.changeCount] : null, ['beta', 0, 0]);
  // A session that exited while its launch keeps its last status serves nothing: no pane, and no label that says it serves.
  assert.equal(advisorLabel(db, p(A1)), 'advisor · demo.1');
  run(db, "UPDATE participants SET status = 'offline', state = 'exited' WHERE id = ?", A1);
  assert.equal(advisorStanding(c, p(A1)), null);
  assert.equal(advisorLabel(db, p(A1)), 'advisor');
});

const RULE = '─'.repeat(40);
const EMPTY_BOX = `${RULE}\n>\n${RULE}\n? for shortcuts`;
const SURVEY = " How's the CLI experience so far? Help us improve:\n [1] Good  [2] Fine  [3] Bad  [0] Skip\n\n? for shortcuts";

/** acme's memory-maker as a session on agy whose turn is over, its screen what the test says; the keys pressed there are kept. */
function memoryMakerOnAgy(db: DB, c: Ctx, first: string): { screen: string; pressed: string[] } {
  run(db, "UPDATE participants SET harness = 'agy', verified = 1, harness_session = 's3', adapter_ref = 'r3', adapter_tag = 't3', state = 'idle' WHERE id = ?", MM);
  run(db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, session_id, payload) VALUES ('h3', '2026-12-01T10:10:00.000Z', 3, ?, 'agy', 'Stop', 's3', '{}')", MM);
  const pane = { screen: first, pressed: [] as string[] };
  const info = () => ({ tag: 't3', launchId: 3, alive: true, exitStatus: null, screen: pane.screen, rawScreen: pane.screen, pace: { pasteMs: 0, settleMs: 1 } });
  c.adapter = Object.assign(new TmuxAdapter(), {
    status: info, inspect: info, sessions: () => new Map(),
    press: (_: string, keys: string) => {
      pane.pressed.push(keys);
      return { accepted: true, detail: 'typed' };
    },
  }) as unknown as Ctx['adapter'];
  return pane;
}
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
/** Attention's items on proposals that wait for the memory-maker. */
const proposalsHeld = (c: Ctx, client?: string) => attention(c, client).filter((i) => i.kind === 'advisor-waiting' && /for the advisor's memory/.test(i.text));
/** A batch of proposals as Callboard's row of it stands, given to the memory-maker's session. */
function batch(db: DB, status: string, received: string | null): void {
  run(db, "DELETE FROM handoffs WHERE kind = 'memory-proposals'");
  give(db);
  run(db, `INSERT INTO handoffs (id, task_id, trigger_key, kind, to_participant, branch, base_round, prompt, status, created_at, received_at, launch_id)
           VALUES (5, 'advisor-acme-memory', 'memory:L3', 'memory-proposals', ?, '', 0, '', ?, ?, ?, 3)`, MM, status, hoursAgo(4.5), received);
}
const batches = (db: DB) => db.prepare("SELECT id FROM handoffs WHERE kind = 'memory-proposals'").all().length;

test("agy's survey over the memory-maker's input box is skipped, once in ten minutes, and the proposals then go to it", (t) => {
  const { db, c } = pool(t);
  const pane = memoryMakerOnAgy(db, c, SURVEY);
  propose(c, A1, { text: 'Asks about limits.' });
  driveAdvisor(c, 'acme');
  assert.deepEqual(pane.pressed, ['0'], 'Skip, and no rating');
  assert.equal(batches(db), 0);
  driveAdvisor(c, 'acme');
  assert.deepEqual(pane.pressed, ['0'], 'a survey that stays is not pressed on every pass');
  pane.screen = EMPTY_BOX;
  driveAdvisor(c, 'acme');
  assert.equal(batches(db), 1, 'given its proposals');
  assert.deepEqual(pane.pressed, ['0']);
});

test('no key is pressed in a session the developer typed into, one at work, or one whose screen is anything but the survey', (t) => {
  for (const [what, sql, screen] of [
    ['typed into', "UPDATE participants SET typed_at = '2026-12-01T10:09:00.000Z', typed_hook = 'h3' WHERE id = ?", SURVEY],
    ['at work', "UPDATE hook_events SET event = 'UserPromptSubmit' WHERE participant_id = ?", SURVEY],
    ['quoting it', 'SELECT ?', `${SURVEY}\n${EMPTY_BOX}`],
    ['another harness', "UPDATE participants SET harness = 'codex' WHERE id = ?", SURVEY],
  ] as const) {
    const { db, c } = pool(t);
    const pane = memoryMakerOnAgy(db, c, screen);
    db.prepare(sql).run(MM);
    if (what !== 'quoting it') propose(c, A1, { text: 'Asks about limits.' });
    try {
      driveAdvisor(c, 'acme');
    } catch { /* ending the session of an idle memory-maker needs a real tmux */ }
    assert.deepEqual(pane.pressed, [], what);
  }
});

test('proposals that wait over two hours beside an idle memory-maker are told to the developer, with why and what to do', (t) => {
  const { db, c } = pool(t);
  const pane = memoryMakerOnAgy(db, c, SURVEY);
  assert.deepEqual(proposalsHeld(c), [], 'none wait');
  propose(c, A1, { text: 'Asks about limits.', at: hoursAgo(1) });
  assert.deepEqual(proposalsHeld(c), [], 'not for long');
  run(db, 'UPDATE advisor_proposals SET proposed_at = ?', hoursAgo(5));
  propose(c, A1, { text: 'Asks about retries.', at: hoursAgo(1) });
  const items = proposalsHeld(c, 'acme');
  assert.equal(items.length, 1, 'one attention item says that proposals wait');
  const [item] = items;
  assert.match(item!.text, /^2 proposals for the advisor's memory wait, the oldest for 5h.*: fake-advisor-acme-memory is idle, and Callboard cannot type into it \(agy's survey covers its input box\)\.$/);
  assert.match(item!.action, /^clear what is on its screen: tmux .*attach -t '=r3'; or start fresh sessions, the whole advisor pool's too: callboard advisor restart --workspace acme$/);
  assert.equal(item!.participant, MM);
  assert.deepEqual(proposalsHeld(c, 'beta'), [], "another workspace's is not shown");
  assert.match(statusLines(c, 'acme').join('\n'), /2 proposals wait: .*agy's survey covers its input box/);

  // Its last turn ended a moment ago: not idle for hours, whatever the proposals' age.
  run(db, 'UPDATE hook_events SET at = ?', hoursAgo(0.1));
  assert.deepEqual(proposalsHeld(c), []);
  run(db, 'UPDATE hook_events SET at = ?', hoursAgo(4));
  // Working on them is not waiting, until its turn has run for hours.
  run(db, "UPDATE hook_events SET event = 'UserPromptSubmit', at = ?", hoursAgo(1));
  assert.deepEqual(proposalsHeld(c), []);
  run(db, "UPDATE hook_events SET event = 'Stop', at = ?", hoursAgo(4));

  // Given to it, and left unsettled as its turn ended: they wait for the next proposal.
  pane.screen = EMPTY_BOX;
  batch(db, 'sent', hoursAgo(4.5));
  assert.match(proposalsHeld(c)[0]!.text, /it ended its turn without settling them/);

  // Typed into: the way out is to release it.
  run(db, "UPDATE participants SET typed_at = ?, typed_hook = 'h3' WHERE id = ?", hoursAgo(4), MM);
  assert.match(proposalsHeld(c)[0]!.action, /callboard release advisor-acme-memory\.advisor/);

  // No session at all, and none coming.
  run(db, "UPDATE launches SET status = 'ended' WHERE id = 3");
  run(db, "INSERT INTO settings (key, value) VALUES ('memory_maker_problem:acme', 'the memory-maker cannot start: no profile')");
  assert.match(proposalsHeld(c)[0]!.text, /: the memory-maker cannot start: no profile\.$/);
});

test('a memory-maker on one turn for hours, or at a permission prompt, is told to the developer, with how to end or answer it', (t) => {
  const { db, c } = pool(t);
  memoryMakerOnAgy(db, c, EMPTY_BOX);
  propose(c, A1, { text: 'Asks about limits.', at: hoursAgo(5) });
  batch(db, 'sent', hoursAgo(4));
  run(db, "UPDATE hook_events SET event = 'UserPromptSubmit', at = ?", hoursAgo(4));
  run(db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, session_id, payload) VALUES ('h4', ?, 3, ?, 'agy', 'PostToolUse', 's3', '{}')", hoursAgo(3), MM);
  const [long, ...more] = proposalsHeld(c, 'acme');
  assert.equal(more.length, 0);
  assert.match(long!.text, /: fake-advisor-acme-memory has been on one turn for 4h[^.]*, and gets nothing more until it ends\.$/);
  assert.match(long!.action, /^look in its session: tmux .*attach -t '=r3'; if it is stuck, end it, and the advisor pool's sessions with it: callboard advisor restart --workspace acme$/);
  assert.match(statusLines(c, 'acme').join('\n'), /1 proposal waits: fake-advisor-acme-memory has been on one turn for 4h/);

  // At a prompt only the developer can answer, however short the wait.
  run(db, "UPDATE participants SET state = 'permission' WHERE id = ?", MM);
  run(db, 'UPDATE advisor_proposals SET proposed_at = ?', hoursAgo(0.1));
  const [asks] = proposalsHeld(c, 'acme');
  assert.match(asks!.text, /: fake-advisor-acme-memory is showing a permission prompt or dialog, which Callboard will not answer\.$/);
  assert.match(asks!.action, /^answer it in tmux .*attach -t '=r3'$/);
  assert.match(statusLines(c, 'acme').join('\n'), /is showing a permission prompt or dialog/);
});

test('a batch that may not have reached the idle memory-maker is said to be that, with how to settle it, never a turn that settled nothing', (t) => {
  const { db, c } = pool(t);
  const pane = memoryMakerOnAgy(db, c, EMPTY_BOX);
  propose(c, A1, { text: 'Asks about limits.', at: hoursAgo(5) });
  const resolve = 'callboard handoff show H5; then callboard handoff resolve H5 --delivered or --resend';

  // Callboard stopped while typing it. Nothing more goes to the session until the developer settles that, a new proposal neither.
  batch(db, 'uncertain', null);
  const uncertain = /: whether H5, the last proposal batch for fake-advisor-acme-memory, was typed is not known, and no other batch goes there until you settle that\.$/;
  const [item] = proposalsHeld(c, 'acme');
  assert.match(item!.text, uncertain);
  assert.equal(item!.action, resolve);
  assert.match(statusLines(c, 'acme').join('\n'), /1 proposal waits: whether H5, .* is not known/);
  propose(c, A1, { text: 'Asks about retries.' });
  driveAdvisor(c, 'acme');
  assert.equal(batches(db), 1);
  // The new one waits too, and H5 is not said to hold it.
  const [both] = proposalsHeld(c, 'acme');
  assert.match(both!.text, /^2 proposals /);
  assert.match(both!.text, uncertain);
  assert.equal(both!.action, resolve);
  // Whatever covers the input box as well: clearing it alone would not help.
  pane.screen = SURVEY;
  assert.equal(proposalsHeld(c)[0]!.action, resolve);
  pane.screen = EMPTY_BOX;

  // Not typed yet.
  batch(db, 'pending', null);
  assert.match(proposalsHeld(c)[0]!.text, /: H5, the last proposal batch for fake-advisor-acme-memory, is not typed yet\.$/);
  assert.equal(proposalsHeld(c)[0]!.action, 'callboard handoff show H5');
});

test('a batch Callboard typed that never arrived is told, though its own record of typing it leaves the session at work', (t) => {
  const { db, c } = pool(t);
  memoryMakerOnAgy(db, c, EMPTY_BOX);
  let typed = 0;
  Object.assign(c.adapter, { deliver: () => ({ accepted: true, detail: 'typed', n: ++typed }) });
  propose(c, A1, { text: 'Asks about limits.', at: hoursAgo(5) });
  driveAdvisor(c, 'acme'); // Makes the batch.
  const h = () => db.prepare("SELECT * FROM handoffs WHERE kind = 'memory-proposals'").get() as unknown as HandoffRow;
  if (h().status === 'pending') assert.ok(sendHandoff(c, q.task(db, 'advisor-acme-memory')!, h()));
  assert.equal(typed, 1);
  assert.equal(h().status, 'sent');
  assert.equal(eventState(db, q.participant(db, MM)!).state, 'working');
  assert.deepEqual(proposalsHeld(c), [], 'typed a moment ago');

  // Hours later, no hook has come.
  const sent = hoursAgo(4);
  run(db, "UPDATE settings SET value = '' WHERE key = 'receipts_since'"); // The home is older than the send.
  run(db, 'UPDATE handoffs SET sending_at = ?, sent_at = ?', sent, sent);
  run(db, "UPDATE hook_events SET at = ? WHERE event = 'delivered'", sent);
  const items = proposalsHeld(c);
  assert.equal(items.length, 1, 'one attention item says that the batch may be lost');
  const id = `H${h().id}`;
  assert.match(items[0]!.text, new RegExp(`: ${id}, the last proposal batch for fake-advisor-acme-memory, was typed, with no sign that it arrived\\.$`));
  assert.match(items[0]!.action, new RegExp(`^look in its session: tmux .*'=r3'; if .* input box, press Enter there; if it arrived, callboard handoff resolve ${id} --delivered; if it was lost, callboard handoff resolve ${id} --resend$`));
  assert.match(statusLines(c, 'acme').join('\n'), new RegExp(`1 proposal waits: ${id}, .* no sign that it arrived`));

  // Its screen shows a permission dialog: answering that comes first, and what is known of the batch is told again after.
  run(db, "UPDATE participants SET state = 'permission' WHERE id = ?", MM);
  assert.match(proposalsHeld(c)[0]!.text, /is showing a permission prompt or dialog/);
  assert.match(proposalsHeld(c)[0]!.action, /^answer it in tmux /);
  assert.match(statusLines(c, 'acme').join('\n'), /1 proposal waits: .* is showing a permission prompt or dialog/);
  run(db, "UPDATE participants SET state = 'working' WHERE id = ?", MM);
  assert.match(proposalsHeld(c)[0]!.text, /with no sign that it arrived/);

  // Any later hook of the session's own shows that the batch came, as its receipt does: what is told then is how long the turn runs.
  run(db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, session_id, payload) VALUES ('h4', ?, 3, ?, 'agy', 'PreToolUse', 's3', '{}')", hoursAgo(3), MM);
  assert.match(proposalsHeld(c)[0]!.text, /has been on one turn for 4h/, 'at work');
  run(db, "DELETE FROM hook_events WHERE spool_name = 'h4'");
  run(db, 'UPDATE handoffs SET received_at = ?', hoursAgo(4));
  assert.match(proposalsHeld(c)[0]!.text, /has been on one turn for 4h/, 'received');
});

test('a memory-maker that never gets to its first turn is told: one that fails to start again and again, and one whose launch is ambiguous', (t) => {
  const { db, c } = pool(t);
  memoryMakerOnAgy(db, c, EMPTY_BOX);
  propose(c, A1, { text: 'Asks about limits.', at: hoursAgo(5) });
  run(db, "UPDATE launches SET status = 'ended' WHERE id = 3");
  const launch = (id: number, status: string, cause: string | null) => {
    run(db, "INSERT INTO launches (id, participant_id, status, cause, adapter_ref, requested_at, started_at) VALUES (?, ?, ?, ?, ?, ?, ?)", id, MM, status, cause, `r${id}`, hoursAgo(0.1), hoursAgo(0.1));
    run(db, 'UPDATE participants SET status = ? WHERE id = ?', status === 'started' ? 'launching' : status, MM);
  };
  launch(6, 'started', null);
  assert.deepEqual(proposalsHeld(c), [], 'a first try is under way');
  run(db, "UPDATE launches SET status = 'failed', cause = 'it did not start: no sign that it runs 10m after it was launched' WHERE id = 6");
  for (const status of ['started', 'unconfirmed']) {
    launch(7, status, null);
    const items = proposalsHeld(c);
    assert.equal(items.length, 1, `one attention item while the next try is ${status}`);
    assert.match(items[0]!.text, /: the memory-maker's session does not start \(L6: no sign that it runs 10m after it was launched\), and Callboard is trying again with L7\.$/);
    assert.match(items[0]!.action, /^look in its session: tmux .*'=r7'/);
    assert.match(statusLines(c, 'acme').join('\n'), /1 proposal waits: the memory-maker's session does not start/);
    run(db, 'DELETE FROM launches WHERE id = 7');
  }

  launch(8, 'ambiguous', 'launch reported 2 different sessions: a, b');
  const [ambiguous] = proposalsHeld(c);
  assert.match(ambiguous!.text, /: Callboard cannot tell which session is the memory-maker's \(launch reported 2 different sessions: a, b\), and gives it nothing\.$/);
  assert.match(ambiguous!.action, /^look in its session: tmux .*'=r8'; then callboard launch abandon L8, and a fresh one starts on the next pass$/);
});

test('between two tries to start the memory-maker, status gives the failure and when the next try comes, and attention asks nothing', (t) => {
  const { db, c } = pool(t);
  memoryMakerOnAgy(db, c, EMPTY_BOX);
  propose(c, A1, { text: 'Asks about limits.', at: hoursAgo(5) });
  run(db, "UPDATE launches SET status = 'failed', cause = 'it did not start: agy says no models are available' WHERE id = 3");
  run(db, "UPDATE participants SET status = 'failed' WHERE id = ?", MM);
  setPref(db, { layer: 'client', scope: 'acme' }, 'advisor.harness', 'agy');
  noteStartFailed(db, q.participant(db, MM)!, q.latestLaunch(db, MM)!, 'agy says no models are available');
  const launches = () => db.prepare('SELECT COUNT(*) AS n FROM launches WHERE participant_id = ?').get(MM)!['n'];
  assert.match(statusLines(c, 'acme').join('\n'), /memory-maker: the advisor's sessions do not start \(L3: agy says no models are available\); Callboard tries again at \d{4}-/);
  assert.deepEqual(proposalsHeld(c), []);
  driveAdvisor(c, 'acme');
  assert.equal(launches(), 1, 'and it is not tried before then');
});

test('a memory-maker that exited and cannot be replaced is told, though its launch stays confirmed', (t) => {
  const { db, c } = pool(t);
  memoryMakerOnAgy(db, c, EMPTY_BOX);
  propose(c, A1, { text: 'Asks about limits.', at: hoursAgo(5) });
  run(db, "UPDATE hook_events SET event = 'SessionEnd'");
  run(db, "UPDATE participants SET status = 'offline', state = 'exited' WHERE id = ?", MM);
  run(db, "INSERT INTO settings (key, value) VALUES ('memory_maker_problem:acme', 'the memory-maker cannot start: no profile')");
  const items = proposalsHeld(c);
  assert.equal(items.length, 1, 'one attention item says why no session takes them');
  assert.match(items[0]!.text, /: the memory-maker cannot start: no profile\.$/);
  assert.match(statusLines(c, 'acme').join('\n'), /memory-maker: the memory-maker cannot start: no profile/);
});
