// What the rows of a briefing keep: what it said, its note for the docs, the
// developer's reads, and the evidence for whether briefings are worth it; and
// that briefings stored while they had other sections and a depth still show. No tmux: the
// rows an advisor and a task leave, written directly, and the functions
// that read them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openDb, type DB } from '../src/db.ts';
import {
  briefingEvidence, briefingLine, briefingsOnClose, evidenceText, ingestAdvisorAsk, ingestBriefing, ingestBriefingDocs, itemText, lastLooked, latestBriefing, readBriefing, showBriefing, skipBriefing,
} from '../src/advisor.ts';
import { FOR_DOCS_SECTIONS, NOTHING_TO_ADD } from '../src/core/advisor.ts';
import { OLD_CODE, REFERENCE, briefing, shortBriefing } from './briefing-fixtures.ts';
import { q, run } from '../src/store.ts';
import type { Ctx } from '../src/engine.ts';
import { tempDir } from './helpers.ts';

const AT = '2026-12-01T10:00:00.000Z';
const CODE = shortBriefing({ bigger: '- demo.2 documents it.' });
const OLD = briefing();
const NOTE = `# Explain lanes to new operators\n\n${FOR_DOCS_SECTIONS.map((s) => `## ${s.title}\n${s.title}.`).join('\n\n')}`;

function world(t: { after: (fn: () => void) => void }): { db: DB; c: Ctx } {
  const dir = tempDir(t);
  // Close removes the task's case under Callboard's home: this test's own.
  const saved = process.env['CALLBOARD_HOME'];
  process.env['CALLBOARD_HOME'] = join(dir, 'home');
  const db = openDb(join(dir, 'callboard.db'));
  t.after(() => {
    db.close();
    if (saved === undefined) delete process.env['CALLBOARD_HOME'];
    else process.env['CALLBOARD_HOME'] = saved;
  });
  run(db, "INSERT INTO clients (name) VALUES ('acme')");
  run(db, "INSERT INTO initiatives (id, name, client, lifecycle, created_at) VALUES ('advisor-acme', 'Advisor for acme', 'acme', 'advisor', ?)", AT);
  run(db, "INSERT INTO initiatives (id, name, client, created_at) VALUES ('demo', 'Demo', 'acme', ?)", AT);
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES ('advisor-acme', 'advisor-acme', '/h', 'advisor', '', '', ?)", AT);
  run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status) VALUES ('advisor-acme.advisor', 'advisor-acme', 'advisor', 'fake', '/h', 'fake-advisor', 'running')");
  run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at, started_at) VALUES (1, 'advisor-acme.advisor', 'confirmed', 'r1', ?, ?)", AT, AT);
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES ('demo.1', 'demo', '/r', 'feat/lanes', 'main', 'Lanes', ?)", AT);
  // demo.2 is a docs task: planned with the built-in docs template.
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at, template) VALUES ('demo.2', 'demo', '/r', 'docs/lanes', 'main', 'Lanes docs', ?, 'docs')", AT);
  return { db, c: { db, adapter: {} as Ctx['adapter'], out: () => {} } };
}

const inProgress = (db: DB, task: string, round = 1) =>
  run(db, "INSERT INTO briefings (task_id, round, commit_sha, client, status, advisor, launch_id, created_at, started_at) VALUES (?, ?, 'abcdef1234567', 'acme', 'briefing', 'advisor-acme.advisor', 1, ?, ?)",
    task, round, AT, AT).lastId;
const submit = (c: Ctx, task: string, extra: Record<string, unknown>) =>
  ingestBriefing(c, { participant: 'advisor-acme.advisor', task, at: '2026-12-01T11:00:00.000Z', ...extra });

const docs = (c: Ctx, task: string, text: string) => ingestBriefingDocs(c, { participant: 'advisor-acme.advisor', task, text });

test('a briefing is stored with what it says: whether it disagrees, whether it gives a bigger picture, and its words; anything else is refused', (t) => {
  const { db, c } = world(t);
  const row = () => ({ ...db.prepare("SELECT status, text, disagrees, bigger, words, flagged FROM briefings WHERE task_id = 'demo.1'").get() as Record<string, unknown> });
  inProgress(db, 'demo.1');
  assert.throws(() => submit(c, 'demo.1', { text: OLD, depth: 'normal', no_docs: 'n' }), /no ## heading for either of its sections[\s\S]*--nothing/);
  assert.throws(() => submit(c, 'demo.1', { text: `${CODE}\n\n## Summary\nX.` }), /leave out: Summary/);
  assert.throws(() => submit(c, 'demo.1', { text: '' }), /empty/);
  const both = shortBriefing({ disagree: '- Too few tries.', bigger: '- demo.2 needs it.' });
  submit(c, 'demo.1', { text: both });
  assert.deepEqual(row(), { status: 'written', text: both, disagrees: 1, bigger: 1, words: 12, flagged: '**Where the advisor disagrees**\n- Too few tries.\n**The bigger picture**\n- demo.2 needs it.' });
  run(db, "UPDATE briefings SET status = 'briefing', text = NULL");
  submit(c, 'demo.1', { nothing: true });
  assert.deepEqual(row(), { status: 'written', text: NOTHING_TO_ADD, disagrees: 0, bigger: 0, words: 0, flagged: null });
});

test("the note for the docs comes after the briefing, from the session that wrote it, and a later one replaces it", (t) => {
  const { db, c } = world(t);
  inProgress(db, 'demo.1');
  assert.throws(() => docs(c, 'demo.1', NOTE), /you have written no briefing on demo\.1; submit it first/);
  submit(c, 'demo.1', { nothing: true });
  assert.throws(() => docs(c, 'demo.1', NOTE.replace(/^# .*\n/, '')), /the note for the docs: its first line is "# <title>"/);
  docs(c, 'demo.1', NOTE);
  docs(c, 'demo.1', NOTE.replace('Explain', 'Show'));
  assert.match((db.prepare('SELECT docs_note FROM briefings').get() as { docs_note: string }).docs_note, /^# Show lanes/);
});

/** A briefing stored before the new structure: written directly, as ingest no longer takes one. */
const stored = (db: DB, task: string, round: number, text: string, o: { status?: string; depth?: string; created?: string; written?: string } = {}) =>
  run(db, `INSERT INTO briefings (task_id, round, commit_sha, client, status, text, depth, created_at, written_at, audience) VALUES (?, ?, 'abcdef1234567', 'acme', ?, ?, ?, ?, ?, 'pr')`,
    task, round, o.status ?? 'written', o.status && o.status !== 'written' ? null : text, o.depth ?? 'normal', o.created ?? AT, o.status && o.status !== 'written' ? null : (o.written ?? AT)).lastId;

test('a briefing stored in the old structure still shows whole, its questions under old keys still count, in full', (t) => {
  const { db } = world(t);
  const id = stored(db, 'demo.1', 1, OLD_CODE, { depth: 'short' });
  for (const section of ['judgment', 'open', 'judgment']) {
    run(db, "INSERT INTO advisor_questions (briefing_id, task_id, section, text, asked_by, asked_at) VALUES (?, 'demo.1', ?, 'q', 'advisor-acme.advisor', ?)", id, section, AT);
  }
  const shown = showBriefing(db, 'demo.1', { developer: true });
  assert.match(shown, /It asked the author 3 questions \(Judgment calls: 2; Questions the advisor couldn't settle: 1\)\./);
  assert.ok(shown.endsWith(OLD_CODE), 'shown as stored, at short depth too: it has no addendum to leave out');
  assert.deepEqual(briefingEvidence(db, 'acme').rows.map((r) => [r.task, r.reads, r.asked]), [['demo.1', 1, 3]]);
});

test("a docs task's briefing stored with a code change's sections still shows, at short depth without its addendum", (t) => {
  const { db } = world(t);
  stored(db, 'demo.2', 1, REFERENCE, { depth: 'short' });
  const shown = showBriefing(db, 'demo.2', { developer: true });
  assert.match(shown, /## TL;DR\n\nA new guide page/);
  assert.match(shown, /## Addendum: validation \(optional\)\nLeft out at short depth/);
  assert.ok(showBriefing(db, 'demo.2', { developer: true, full: true }).endsWith(REFERENCE));
});

test('the advisor asks the author for the briefing, naming no section', (t) => {
  const { db, c } = world(t);
  inProgress(db, 'demo.1');
  run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status) VALUES ('demo.1.author', 'demo.1', 'author', 'fake', '/w', 'fake-author', 'running')");
  ingestAdvisorAsk(c, { participant: 'advisor-acme.advisor', task: 'demo.1', text: 'Why?' });
  assert.deepEqual({ ...db.prepare('SELECT briefing_id, section, text FROM advisor_questions').get() as object }, { briefing_id: 1, section: null, text: 'Why?' });
});

test("briefing show of one stored at short depth leaves the validation addendum out, and --full shows it; normal depth shows it", (t) => {
  const { db } = world(t);
  stored(db, 'demo.1', 1, OLD, { depth: 'short' });
  const short = showBriefing(db, 'demo.1', { developer: true });
  assert.doesNotMatch(short, /VALIDATION-NEW/);
  assert.match(short, /## Addendum: validation \(optional\)\nLeft out at short depth: `callboard briefing show demo\.1 --full` shows it/);
  assert.match(showBriefing(db, 'demo.1', { developer: true, full: true }), /VALIDATION-NEW: tested at abc123\.$/);
  run(db, "UPDATE briefings SET depth = 'normal'");
  assert.match(showBriefing(db, 'demo.1', { developer: true }), /VALIDATION-NEW: tested at abc123\.$/);
});

/** demo.1's PR-body question Q<n>, with the author's draft and the developer's edit. */
function prBody(db: DB): number {
  const qn = run(db, "INSERT INTO questions (task_id, raised_by, text, status, created_at, kind) VALUES ('demo.1', 'demo.1.author', 'Approve?', 'open', ?, 'pr-body')", AT).lastId;
  run(db, "INSERT INTO documents (question_id, version, by, path, text, created_at) VALUES (?, 1, 'agent', '/w/b.md', 'The author drafted this.', ?)", qn, AT);
  run(db, "INSERT INTO documents (question_id, version, by, path, text, created_at) VALUES (?, 2, 'developer', '/w/b2.md', 'The developer edited this.', ?)", qn, AT);
  return Number(qn);
}
const check = (db: DB, qn: number, briefing: number | null, purpose = 'edit') =>
  run(db, "INSERT INTO advisor_checks (client, question_id, task_id, version, status, requested_at, briefing_id, purpose) VALUES ('acme', ?, 'demo.1', 2, 'waiting', ?, ?, ?)", qn, AT, briefing, purpose);

test("the PR body's item carries the briefing the approval named, not one that came while the check ran", (t) => {
  const { db, c } = world(t);
  const qn = prBody(db);
  inProgress(db, 'demo.1', 1);
  submit(c, 'demo.1', { text: shortBriefing({ disagree: '- ROUND1: three tries.' }) });
  run(db, "UPDATE briefings SET audience = 'pr'");
  assert.match(itemText(db, `pr-body:Q${qn}`), /The briefing B1, as the developer sees it beside the body:\n\n## Where I disagree\n- ROUND1/, 'with no check waiting');
  check(db, qn, 1);
  inProgress(db, 'demo.1', 2);
  submit(c, 'demo.1', { text: shortBriefing({ disagree: '- ROUND2: five tries.' }) });
  const item = itemText(db, `pr-body:Q${qn}`);
  assert.match(item, /The developer edited this\.[\s\S]*The author drafted this\.[\s\S]*The briefing B1, as the developer saw it when they approved:\n\n## Where I disagree\n- ROUND1/);
  assert.doesNotMatch(item, /ROUND2/);
  run(db, 'UPDATE advisor_checks SET briefing_id = NULL');
  assert.match(itemText(db, `pr-body:Q${qn}`), /The approval named no briefing\.$/);
  // The look at the author's own text needs none of it: the session wrote it.
  run(db, "UPDATE advisor_checks SET purpose = 'look'");
  assert.doesNotMatch(itemText(db, `pr-body:Q${qn}`), /ROUND1|briefing/);
});

test("a task with no briefing has an item to ask about all the same", (t) => {
  const { db } = world(t);
  assert.match(itemText(db, 'briefing:demo.1'), /^Task demo\.1, on which there is no briefing to read\n[\s\S]*None is due yet\. A question about it is about the change itself/);
  run(db, "INSERT INTO briefings (task_id, round, commit_sha, client, status, reason, created_at) VALUES ('demo.1', 1, 'a', 'acme', 'failed', 'its session exited', ?)", AT);
  assert.match(itemText(db, 'briefing:demo.1'), /No briefing: its session exited\. A question/);
});

test('the developer last looked at a task when they last answered, read, asked, acknowledged, or typed on it', (t) => {
  const { db } = world(t);
  assert.equal(lastLooked(db, 'demo.1'), null);
  run(db, "INSERT INTO questions (task_id, raised_by, text, status, answer, created_at, answered_at) VALUES ('demo.1', 'x', 'Which?', 'answered', 'This.', ?, '2026-12-01T10:10:00.000Z')", AT);
  assert.deepEqual(lastLooked(db, 'demo.1'), { at: '2026-12-01T10:10:00.000Z', what: 'answered Q1' });
  run(db, "INSERT INTO acks (task_id, round, commit_sha, at, via) VALUES ('demo.1', 1, 'abc', '2026-12-01T10:20:00.000Z', 'close')");
  assert.equal(lastLooked(db, 'demo.1')!.what, 'answered Q1', 'a close acknowledges without looking');
  // A delegate's ack is not the developer looking.
  run(db, "INSERT INTO acks (task_id, round, commit_sha, at, via, by_agent) VALUES ('demo.1', 2, 'abd', '2026-12-01T10:25:00.000Z', 'ack', 'claude-lead')");
  assert.equal(lastLooked(db, 'demo.1')!.what, 'answered Q1', "a delegate's ack is not theirs");
  // Typing: the prompt hooks say who typed. A delegate's say is not the developer's, and a release (typed_at cleared) erases nothing.
  run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status) VALUES ('demo.1.author', 'demo.1', 'author', 'fake', '/w', 'fake-author', 'running')");
  run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at, started_at) VALUES (2, 'demo.1.author', 'confirmed', 'r2', ?, ?)", AT, AT);
  run(db, "INSERT INTO says (id, participant_id, launch_id, agent, text, at) VALUES (1, 'demo.1.author', 2, 'claude-lead', 'Status?', '2026-12-01T10:35:00.000Z')");
  const hook = (name: string, at: string, payload: unknown) =>
    run(db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, payload) VALUES (?, ?, 2, 'demo.1.author', 'fake', 'UserPromptSubmit', ?)", name, at, JSON.stringify(payload));
  hook('typed', '2026-12-01T10:30:00.000Z', { nonces: [], typed: true });
  hook('said', '2026-12-01T10:35:00.000Z', { nonces: ['[callboard say M1]'], typed: false });
  assert.deepEqual(lastLooked(db, 'demo.1'), { at: '2026-12-01T10:30:00.000Z', what: 'typed into fake-author' });
  // Another thread of the harness, such as Codex's title generation, is not the developer typing.
  run(db, "UPDATE launches SET harness_session = 'thread-1' WHERE id = 2");
  run(db, "UPDATE hook_events SET session_id = 'thread-1'");
  run(db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, session_id, payload) VALUES ('title', '2026-12-01T10:36:00.000Z', 2, 'demo.1.author', 'fake', 'UserPromptSubmit', 'thread-hidden', ?)",
    JSON.stringify({ nonces: [], typed: true }));
  assert.deepEqual(lastLooked(db, 'demo.1'), { at: '2026-12-01T10:30:00.000Z', what: 'typed into fake-author' }, 'the hidden thread is not theirs');
  // Before a Codex launch is confirmed, a turn end counts only once its thread is known to be the session's (ownThread).
  run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status) VALUES ('demo.1.reviewer', 'demo.1', 'reviewer', 'codex', '/w2', 'codex-reviewer', 'running')");
  run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at, started_at) VALUES (3, 'demo.1.reviewer', 'started', 'r3', ?, ?)", AT, AT);
  const turn = (name: string, at: string, session: string, source?: string) =>
    run(db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, session_id, payload) VALUES (?, ?, 3, 'demo.1.reviewer', 'codex', 'agent-turn-complete', ?, ?)",
      name, at, session, JSON.stringify({ nonces: [], typed: true, ...(source ? { source } : {}) }));
  turn('child', '2026-12-01T10:37:00.000Z', 'thread-child', 'subagent');
  turn('unknown', '2026-12-01T10:38:00.000Z', 'thread-unknown');
  assert.deepEqual(lastLooked(db, 'demo.1'), { at: '2026-12-01T10:30:00.000Z', what: 'typed into fake-author' }, "a subagent's turn, or an unclassified thread's, is not theirs");
  turn('own', '2026-12-01T10:39:00.000Z', 'thread-own', 'session');
  assert.deepEqual(lastLooked(db, 'demo.1'), { at: '2026-12-01T10:39:00.000Z', what: 'typed into codex-reviewer' }, "the session's own thread is");
  run(db, "INSERT INTO advisor_consults (client, item, task_id, question, asked_at, status) VALUES ('acme', 'brief:demo.1', 'demo.1', 'Why?', '2026-12-01T10:40:00.000Z', 'waiting')");
  assert.deepEqual(lastLooked(db, 'demo.1'), { at: '2026-12-01T10:40:00.000Z', what: 'asked the advisor C1' });
});

test('a reread counts as looking when it happened, not when the briefing was first read', (t) => {
  const { db, c } = world(t);
  inProgress(db, 'demo.1');
  submit(c, 'demo.1', { text: CODE });
  showBriefing(db, 'demo.1', { developer: true });
  run(db, "UPDATE briefings SET read_at = ?, last_read_at = ? WHERE task_id = 'demo.1'", AT, AT);
  assert.deepEqual(lastLooked(db, 'demo.1'), { at: AT, what: 'read the briefing on round 1' });
  showBriefing(db, 'demo.1', { developer: true });
  const b = db.prepare("SELECT read_at, last_read_at, reads FROM briefings WHERE task_id = 'demo.1'").get() as { read_at: string; last_read_at: string; reads: number };
  assert.equal(b.read_at, AT, 'the first read stays');
  assert.equal(b.reads, 2);
  assert.ok(b.last_read_at > AT);
  assert.equal(lastLooked(db, 'demo.1')!.at, b.last_read_at);
});

test("the console's read counts against the briefing it showed, though a newer one has come since its board was read", (t) => {
  const { db, c } = world(t);
  inProgress(db, 'demo.1', 1);
  submit(c, 'demo.1', { text: CODE });
  // Round 3's briefing is queued, then written; the console still shows round 1 (B1).
  run(db, "INSERT INTO briefings (task_id, round, commit_sha, client, status, created_at) VALUES ('demo.1', 3, 'c3', 'acme', 'queued', ?)", AT);
  const reads = () => db.prepare("SELECT round, reads FROM briefings WHERE task_id = 'demo.1' ORDER BY round").all().map((r) => [(r as { round: number }).round, (r as { reads: number }).reads]);
  readBriefing(db, 'demo.1', 1);
  assert.deepEqual(reads(), [[1, 1], [3, 0]]);
  run(db, "UPDATE briefings SET status = 'briefing', advisor = 'advisor-acme.advisor', launch_id = 1 WHERE round = 3");
  ingestBriefing(c, { participant: 'advisor-acme.advisor', task: 'demo.1', at: '2026-12-01T12:00:00.000Z', text: CODE });
  readBriefing(db, 'demo.1', 1);
  assert.deepEqual(reads(), [[1, 2], [3, 0]], 'round 3 is not credited with a read of round 1');
  assert.throws(() => readBriefing(db, 'demo.2', 1), /demo\.2 has no briefing B1/);
});

test("at close, the note for the docs becomes the developer's proposed idea, labeled docs, once; with none it says nothing; an abandoned task proposes nothing", (t) => {
  const { db, c } = world(t);
  inProgress(db, 'demo.1');
  submit(c, 'demo.1', { text: CODE });
  docs(c, 'demo.1', NOTE);
  assert.match(showBriefing(db, 'demo.1', { developer: false }), /\nFor the docs: when the task closes, the advisor's note is proposed to you as an idea labeled docs: "Explain lanes to new operators"\.\n/);
  run(db, "UPDATE tasks SET closed_at = ?, outcome = 'converged' WHERE id = 'demo.1'", AT);
  const lines = briefingsOnClose(c, q.task(db, 'demo.1')!);
  assert.equal(lines[0], 'for the docs: the advisor proposed I1 "Explain lanes to new operators", labeled docs; accept, drop, or queue it (queued, it is a docs task): callboard idea show I1');
  assert.equal(lines[1], 'briefing: deleted (1 briefing)');
  const idea = db.prepare('SELECT client, initiative, title, brief, status, proposed_by, source FROM ideas WHERE id = 1').get() as Record<string, string>;
  assert.deepEqual({ ...idea }, { client: 'acme', initiative: 'demo', title: 'Explain lanes to new operators', brief: NOTE.replace(/^# .*\n\n/, ''), status: 'proposed', proposed_by: 'fake-advisor',
    source: 'proposed by fake-advisor (advisor, from its briefing on demo.1, round 1)' });
  assert.deepEqual(db.prepare('SELECT label FROM idea_labels WHERE idea_id = 1').all().map((r) => (r as { label: string }).label), ['docs']);
  // The note goes with the briefing; the idea keeps what it said.
  assert.equal((db.prepare("SELECT docs_note FROM briefings WHERE task_id = 'demo.1'").get() as { docs_note: string | null }).docs_note, null);
  // A second pass (a close finishing its shutdown) proposes nothing more.
  briefingsOnClose(c, q.task(db, 'demo.1')!);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM ideas').get() as { n: number }).n, 1);
  // Nor does a close that read the briefing before the first one deleted it: the note is claimed in the write.
  run(db, "UPDATE briefings SET deleted_at = NULL WHERE task_id = 'demo.1'");
  assert.equal(briefingsOnClose(c, q.task(db, 'demo.1')!)[0], 'for the docs: proposed as I1 by an earlier close');
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM ideas').get() as { n: number }).n, 1);

  // No note: the close says nothing of the docs. A briefing from when it had to say why keeps its line.
  inProgress(db, 'demo.2');
  submit(c, 'demo.2', { nothing: true });
  run(db, "UPDATE tasks SET closed_at = ?, outcome = 'converged' WHERE id = 'demo.2'", AT);
  assert.deepEqual(briefingsOnClose(c, q.task(db, 'demo.2')!), ['briefing: deleted (1 briefing)']);
  run(db, "UPDATE briefings SET deleted_at = NULL, docs_none = 'it documents everything' WHERE task_id = 'demo.2'");
  assert.equal(briefingsOnClose(c, q.task(db, 'demo.2')!)[0], 'for the docs: nothing proposed; the advisor found nothing in its briefing worth documenting (it documents everything)');

  // Abandoned: the change the note describes never landed.
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES ('demo.3', 'demo', '/r', 'feat/gone', 'main', '', ?)", AT);
  inProgress(db, 'demo.3');
  submit(c, 'demo.3', { text: CODE });
  docs(c, 'demo.3', NOTE);
  run(db, "UPDATE tasks SET closed_at = ?, outcome = 'abandoned' WHERE id = 'demo.3'", AT);
  assert.equal(briefingsOnClose(c, q.task(db, 'demo.3')!)[0], 'for the docs: nothing proposed; the task was abandoned, so the change the note describes did not land');
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM ideas').get() as { n: number }).n, 1);
  // The evidence keeps what became of each note: proposed, none, or dropped.
  assert.deepEqual(briefingEvidence(db, 'acme').rows.map((r) => [r.task, r.docs]), [['demo.1', 'I1'], ['demo.2', 'none'], ['demo.3', 'dropped']]);
});

test("at close, every briefing's note is proposed: a later briefing with nothing new for the docs leaves an earlier one's note standing", (t) => {
  const { db, c } = world(t);
  inProgress(db, 'demo.1', 1);
  submit(c, 'demo.1', { text: CODE });
  docs(c, 'demo.1', NOTE);
  inProgress(db, 'demo.1', 3);
  ingestBriefing(c, { participant: 'advisor-acme.advisor', task: 'demo.1', at: '2026-12-01T12:00:00.000Z', text: CODE });
  run(db, "UPDATE tasks SET closed_at = ?, outcome = 'converged' WHERE id = 'demo.1'", AT);
  const lines = briefingsOnClose(c, q.task(db, 'demo.1')!);
  assert.equal(lines[0],
    'for the docs: the advisor proposed I1 "Explain lanes to new operators", labeled docs; accept, drop, or queue it (queued, it is a docs task): callboard idea show I1');
  assert.deepEqual(briefingEvidence(db, 'acme').rows.map((r) => [r.round, r.docs]), [[1, 'I1'], [3, '']]);
});

test('the evidence per workspace: each briefing read and questioned how often, and the questions to authors it took', (t) => {
  const { db, c } = world(t);
  assert.match(evidenceText(db, 'acme'), /None yet/);
  // demo.1 is briefed twice: round 1, then round 2; the developer's question after round 2 was written is about round 2.
  for (const round of [1, 2]) {
    inProgress(db, 'demo.1', round);
    ingestBriefing(c, { participant: 'advisor-acme.advisor', task: 'demo.1', at: `2026-12-01T1${round}:00:00.000Z`, ...(round === 1 ? { text: CODE } : { nothing: true }) });
  }
  run(db, "INSERT INTO advisor_questions (briefing_id, task_id, section, text, asked_by, asked_at) VALUES (1, 'demo.1', 'why', 'Why?', 'advisor-acme.advisor', ?)", AT);
  run(db, "INSERT INTO advisor_questions (briefing_id, task_id, section, text, asked_by, asked_at) VALUES (1, 'demo.1', 'risks', 'Risk?', 'advisor-acme.advisor', ?)", AT);
  for (const at of ['2026-12-01T11:30:00.000Z', '2026-12-01T12:30:00.000Z', '2026-12-01T12:40:00.000Z']) {
    run(db, "INSERT INTO advisor_consults (client, item, task_id, question, asked_at, status) VALUES ('acme', 'briefing:demo.1', 'demo.1', 'q', ?, 'answered')", at);
  }
  showBriefing(db, 'demo.1', { developer: true });
  showBriefing(db, 'demo.1', { developer: true });
  showBriefing(db, 'demo.1', { developer: false });
  // A briefing the developer went on without, and one that was off.
  run(db, "INSERT INTO briefings (task_id, round, commit_sha, client, status, reason, created_at) VALUES ('demo.2', 1, 'a', 'acme', 'failed', 'the developer went on without it', ?)", AT);
  run(db, "INSERT INTO briefings (task_id, round, commit_sha, client, status, reason, created_at) VALUES ('demo.2', 2, 'b', 'acme', 'off', 'off', ?)", AT);
  const ev = briefingEvidence(db, 'acme');
  assert.deepEqual(ev.rows.map((r) => [r.task, r.round, r.words, r.says, r.reads, r.questioned, r.asked, r.docs]), [
    ['demo.1', 1, 6, 'bigger picture', 0, 1, 2, ''],
    ['demo.1', 2, 0, 'nothing', 2, 2, 0, ''],
  ]);
  const text = evidenceText(db, 'acme');
  assert.match(text, /^Briefings for workspace acme: what each said, how often you read and questioned it, and how many questions to the author it took\.\n2 briefings written \(1 not: the advisor was off; 1 not: you called it off\); of them, 0 disagreed, 1 gave a bigger picture, and 1 had nothing to add; you opened 1 of them, 2 times in all; read 0 in a digest; questioned 2, with 3 questions; they took 2 questions to authors; 0 posted on their PR\.\n\nTask +Round/);
  assert.match(text, /\ndemo\.1 +2 +\S+ \S+ +0 +nothing +2 +- +- +2 +0 +-\n/);
  // With a PR open: how many briefings it took. A stored briefing says nothing of what it said.
  run(db, "INSERT INTO prs (task_id, repo, number, url, recorded_by, recorded_at) VALUES ('demo.1', 'acme/demo', 7, 'u', 'callboard', ?)", AT);
  run(db, 'UPDATE briefings SET disagrees = NULL, bigger = NULL, words = NULL WHERE round = 1');
  assert.match(evidenceText(db, 'acme'), /; 2\.0 for each PR; of the 1 short ones, 0 disagreed, 0 gave a bigger picture, and 1 had nothing to add;/);
  assert.match(text, /To have every change read: callboard pref set \[--workspace acme \| --initiative <id>\] advisor every\n/);
  assert.match(text, /callboard pref set \[--workspace acme \| --initiative <id>\] advisor off$/);
});

test('reads are counted where Callboard sees them: opened here, or in a digest you read; a comment on the PR is posted, its reads unseen', (t) => {
  const { db, c } = world(t);
  // Round 1 posted on the PR and carried by a digest you read; round 2 opened here, and carried by a digest you have not read.
  for (const round of [1, 2]) {
    inProgress(db, 'demo.1', round);
    ingestBriefing(c, { participant: 'advisor-acme.advisor', task: 'demo.1', at: `2026-12-01T1${round}:00:00.000Z`, text: CODE });
  }
  run(db, "UPDATE briefings SET posted_at = ?, posted_url = 'https://github.com/acme/demo/pull/7#issuecomment-1' WHERE round = 1", AT);
  showBriefing(db, 'demo.1', { developer: true });
  const body = (id: number) => JSON.stringify({ tasks: [{ id: 'demo.1', title: 'Lanes', outcome: 'converged', merged: true, closed: true, pr: null, docs: null, briefing: { id, brief: null, flagged: null, url: null } }], drift: [], ideas: [], writerWait: [] });
  run(db, "INSERT INTO digests (client, day, since, until, body, written_at, read_at) VALUES ('acme', '2026-12-01', ?, ?, ?, ?, ?)", AT, AT, body(1), AT, AT);
  run(db, "INSERT INTO digests (client, day, since, until, body, written_at) VALUES ('acme', '2026-12-02', ?, ?, ?, ?)", AT, AT, body(2), AT);
  assert.deepEqual(briefingEvidence(db, 'acme').rows.map((r) => [r.round, r.reads, r.digest, r.onPr]), [
    [1, 0, true, 'posted'],
    [2, 1, false, '-'],
  ]);
  const text = evidenceText(db, 'acme');
  assert.match(text, /you opened 1 of them, 1 time in all; read 1 in a digest; questioned 0; they took 0 questions to authors; 1 posted on their PR, where Callboard does not see whether you read it\./);
  assert.match(text, /\nTask +Round +Written +Words +Says +Opened +Digest +On PR +Your questions +To authors +For the docs\n/);
  assert.match(text, /\ndemo\.1 +1 +\S+ \S+ +6 +bigger picture +0 +read +posted +0 +0 +-\n/);
  assert.match(text, /\ndemo\.1 +2 +\S+ \S+ +6 +bigger picture +1 +- +- +0 +0 +-\n/);
});

test('briefing skip calls off a briefing being written or only due, and a look still to come; the evidence counts it; nothing left to call off is refused', (t) => {
  const { db } = world(t);
  inProgress(db, 'demo.1');
  check(db, prBody(db), null, 'look');
  assert.match(briefingLine(db, latestBriefing(db, 'demo.1')!), /To call it off: callboard briefing skip demo\.1$/);
  assert.equal(skipBriefing(db, 'demo.1'), 'demo.1: the briefing on round 1 is called off. To ask for one later: callboard briefing ask demo.1');
  const b = latestBriefing(db, 'demo.1')!;
  assert.deepEqual([b.status, b.reason], ['failed', 'you called it off']);
  assert.equal((db.prepare('SELECT status FROM advisor_checks').get() as { status: string }).status, 'replaced');
  assert.equal(briefingLine(db, b), 'no briefing: you called it off');
  assert.throws(() => skipBriefing(db, 'demo.1'), /demo\.1 has no briefing waiting to be written/);
  assert.throws(() => skipBriefing(db, 'demo.2'), /demo\.2 has no briefing waiting to be written/);

  // A briefing only queued is called off the same way.
  run(db, "INSERT INTO briefings (task_id, round, commit_sha, client, status, created_at) VALUES ('demo.2', 1, 'c1', 'acme', 'queued', ?)", AT);
  skipBriefing(db, 'demo.2');
  assert.equal(latestBriefing(db, 'demo.2')!.status, 'failed');
  assert.deepEqual(briefingEvidence(db, 'acme').notWritten.map((r) => ({ ...r })), [{ why: 'you called it off', n: 2 }]);
});
