// A briefing's depth, its docs-task sections, its note for the docs, and the
// evidence for whether briefing every convergence is worth it. No tmux: the
// rows an advisor and a task leave, written directly, and the functions
// that read them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openDb, type DB } from '../src/db.ts';
import {
  briefingEvidence, briefingLine, briefingsOnClose, depthDefault, evidenceText, ingestAdvisorAsk, ingestBriefing, itemText, lastLooked, latestBriefing, noteOf, showBriefing, skipBriefing,
} from '../src/advisor.ts';
import { FOR_DOCS_SECTIONS, briefingLines } from '../src/core/advisor.ts';
import { OLD_CODE, OLD_DOCS, REFERENCE, briefing, docsBriefing } from './briefing-fixtures.ts';
import { q, run } from '../src/store.ts';
import type { Ctx } from '../src/engine.ts';
import { tempDir } from './helpers.ts';

const AT = '2026-12-01T10:00:00.000Z';
const CODE = briefing();
const DOCS = docsBriefing();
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

test('a briefing is stored with the depth the advisor chose and its note for the docs, or why it has none; anything less is refused', (t) => {
  const { db, c } = world(t);
  inProgress(db, 'demo.1');
  assert.throws(() => submit(c, 'demo.1', { text: CODE, docs: NOTE }), /--depth is short, normal, or deep, not ""/);
  assert.throws(() => submit(c, 'demo.1', { text: CODE, depth: 'brief', docs: NOTE }), /not "brief"/);
  assert.throws(() => submit(c, 'demo.1', { text: CODE, depth: 'short' }), /--docs <file>, or say why nothing is with --no-docs "<why>"; one of them/);
  assert.throws(() => submit(c, 'demo.1', { text: CODE, depth: 'short', docs: NOTE, no_docs: 'nothing' }), /one of them/);
  assert.throws(() => submit(c, 'demo.1', { text: CODE, depth: 'short', docs: NOTE.replace(/^# .*\n/, '') }), /the note for the docs: its first line is "# <title>"/);
  submit(c, 'demo.1', { text: CODE, depth: 'deep', docs: NOTE });
  const b = db.prepare("SELECT status, depth, docs_note, docs_none FROM briefings WHERE task_id = 'demo.1'").get() as Record<string, string | null>;
  assert.deepEqual({ ...b }, { status: 'written', depth: 'deep', docs_note: NOTE, docs_none: null });
});

test("a briefing in the old structure is refused, for a code change and a docs task alike; each kind's own structure is stored", (t) => {
  const { db, c } = world(t);
  inProgress(db, 'demo.1');
  inProgress(db, 'demo.2');
  assert.throws(() => submit(c, 'demo.1', { text: OLD_CODE, depth: 'normal', no_docs: 'n' }), /no ## heading for TL;DR, If you …, Action Items, Addendum: validation \(optional\)/);
  assert.throws(() => submit(c, 'demo.2', { text: OLD_DOCS, depth: 'normal', no_docs: 'n' }), /no ## heading for Summary, Action Items/);
  submit(c, 'demo.1', { text: CODE, depth: 'normal', no_docs: 'n' });
  submit(c, 'demo.2', { text: DOCS, depth: 'normal', no_docs: 'it documents everything it found' });
  assert.deepEqual(db.prepare("SELECT task_id, status FROM briefings ORDER BY task_id").all().map((r) => ({ ...r })),
    [{ task_id: 'demo.1', status: 'written' }, { task_id: 'demo.2', status: 'written' }]);
});

/** Submits demo.1's briefing with this TL;DR: null when it is stored, else why it is refused. */
function tldr(c: Ctx, text: string): string | null {
  try {
    submit(c, 'demo.1', { text: briefing({ tldr: text }), depth: 'normal', no_docs: 'n' });
  } catch (e) {
    return (e as Error).message;
  }
  run(c.db, "UPDATE briefings SET status = 'briefing', text = NULL WHERE task_id = 'demo.1'");
  return null;
}
const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');

test('a TL;DR of two sentences is stored: abbreviations, versions, file names, code spans, and quotes end no sentence', (t) => {
  const { db, c } = world(t);
  inProgress(db, 'demo.1');
  for (const ok of [
    'Retries stop after three tries. Action Items has one decision for you.',
    'Retries stop after three tries, and the status\nline says why',
    'Some tools, e.g. git, i.e. most of them, need Node 22.18.1 vs. 20. See Action Items.',
    'It reads config.toml, AGENTS.md, etc. and nothing else. The rest is Node.js.',
    'Run `a. b. c. d` first. `e. f` comes after.',
    'It asks "Are you sure?" before a close. The answer (yes!) is kept.',
    'Issue No. 5 and the U.S. dates are fixed. Nothing waits on you.',
    'The "If you …" sections stay. The rest... goes.',
    '**Retries stop.** Nothing waits on you.',
    'Reads https://example.com/a/b.html and/or CI/CD output. Done.',
    'Type /clear, or read https://example.com/a/b.yml#L12. It covers client/server and/or 24/7 use.',
    'It runs bin/callboard at 16:9/4:3, on acme/demo#12 and https://example.com/bin/tool:12. Client/server: 2 of each.',
    `${words(25)}. ${words(25)}.`,
  ]) assert.equal(tldr(c, ok), null, ok);
});

test('a TL;DR over the limit is refused, however it hides it: sentences, one long sentence, paragraphs, lists, labels, and paths', (t) => {
  const { db, c } = world(t);
  inProgress(db, 'demo.1');
  for (const [text, why] of [
    ['One. Two. Three.', /has 3 sentences; the limit is 2/],
    ['One is done! Is two? callboard does three. `four` too.', /has 4 sentences/],
    ['**One.** "Two." (Three.)', /has 3 sentences/],
    ['It is on 22.18. It reads a.md. It ends etc. Then it stops.', /has 4 sentences/],
    ['One paragraph\n\nanother\n\na third', /has 3 sentences/],
    [`${words(51)}.`, /has 51 words; the limit is 50/],
    [`${words(26)}; ${words(25)}`, /has 51 words/],
    ['\u0060'.concat(words(51), '\u0060'), /has 51 words/],
    [Array.from({ length: 51 }, () => 'w').join('—'), /has 51 words/],
    ['Two fixes:\n- one\n- two', /has a list/],
    ['Two fixes:\n1. one\n2. two', /has a list/],
    ['It works [checked: git diff].', /has a source label, \[checked: git diff\]/],
    ['It works `[unverified]`.', /has a source label, \[unverified\]/],
    ['It is in `src/core/advisor.ts`.', /names a file path or line, src\/core\/advisor\.ts/],
    ['It is at advisor.ts:67.', /names a file path or line, advisor\.ts:67/],
    ['See .github/workflows/check.yml#L12.', /names a file path or line, \.github\/workflows\/check\.yml#L12/],
    ['See check.yml#L12-L14.', /names a file path or line, check\.yml#L12-L14/],
    ['See bin/callboard#L12.', /names a file path or line, bin\/callboard#L12/],
    ['See `bin/callboard:12`.', /names a file path or line, bin\/callboard:12/],
    ['See Makefile#L12-L14.', /names a file path or line, Makefile#L12-L14/],
    ['Run ./bin/callboard now.', /names a file path or line, \.\/bin\/callboard/],
    ['It is in `~/bin/callboard`.', /names a file path or line, ~\/bin\/callboard/],
    ['It is in /usr/bin/env.', /names a file path or line, \/usr\/bin\/env/],
    ['Short.\n\n## TL;DR\nOne. Two. Three.', /has more than one ## heading for: TL;DR/],
  ] as const) assert.match(tldr(c, text) ?? '(stored)', why, text);
  assert.match(tldr(c, '') ?? '(stored)', /the TL;DR is empty/);
});

test('a code change\'s briefing has each section once, but as many "If you" sections as it has readers', (t) => {
  const { db, c } = world(t);
  inProgress(db, 'demo.1');
  const sub = (text: string) => submit(c, 'demo.1', { text, depth: 'normal', no_docs: 'n' });
  assert.throws(() => sub(`${CODE}\n\n## action items\nMore.`), /has more than one ## heading for: Action Items/);
  sub(briefing({ audiences: ['If you run leads', 'If you are new', 'If you are new'] }));
});

test("a docs task's Summary is stored up to 150 words, in plain prose; over that, or with a list or a label, it is refused", (t) => {
  const { db, c } = world(t);
  inProgress(db, 'demo.2');
  const sub = (summary: string) => submit(c, 'demo.2', { text: docsBriefing({ summary }), depth: 'normal', no_docs: 'n' });
  assert.throws(() => sub(words(151)), /the Summary has 151 words; the limit is 150/);
  assert.throws(() => sub('It says:\n- one'), /the Summary has a list/);
  assert.throws(() => sub('It says so [reviewer].'), /the Summary has a source label/);
  assert.throws(() => submit(c, 'demo.2', { text: `${docsBriefing()}\n\n## Why it exists\nX.`, depth: 'normal', no_docs: 'n' }), /only Summary and Action Items; leave out: Why it exists/);
  assert.throws(() => sub('Short.\n\n## summary\n- Extra [checked]'), /has more than one ## heading for: Summary/);
  assert.throws(() => submit(c, 'demo.2', { text: `${docsBriefing()}\n\n## Action Items\nMore.`, depth: 'normal', no_docs: 'n' }), /has more than one ## heading for: Action Items/);
  assert.throws(() => sub('Short.\n\n# More\nA third section.'), /only Summary and Action Items; leave out: More/);
  // Inside a fence a heading is code, and a title line above the first section is no section.
  submit(c, 'demo.2', { text: `# The guide\n\n${docsBriefing({ actions: '**Read for yourself**\n```md\n## Summary\n# x\n```\n- Read it.' })}`, depth: 'normal', no_docs: 'n' });
  run(db, "UPDATE briefings SET status = 'briefing', text = NULL WHERE task_id = 'demo.2'");
  sub(`One. Two. Three. ${words(147)}`);
});

/** A briefing stored before the new structure: written directly, as ingest no longer takes one. */
const stored = (db: DB, task: string, round: number, text: string, o: { status?: string; depth?: string; created?: string; written?: string } = {}) =>
  run(db, `INSERT INTO briefings (task_id, round, commit_sha, client, status, text, depth, created_at, written_at, audience) VALUES (?, ?, 'abcdef1234567', 'acme', ?, ?, ?, ?, ?, 'pr')`,
    task, round, o.status ?? 'written', o.status && o.status !== 'written' ? null : text, o.depth ?? 'normal', o.created ?? AT, o.status && o.status !== 'written' ? null : (o.written ?? AT)).lastId;

test('a briefing stored in the old structure still shows whole, its questions under old keys still count, and the PR-body prompt quotes none of it', (t) => {
  const { db } = world(t);
  const id = stored(db, 'demo.1', 1, OLD_CODE, { depth: 'short' });
  for (const section of ['judgment', 'open', 'judgment']) {
    run(db, "INSERT INTO advisor_questions (briefing_id, task_id, section, text, asked_by, asked_at) VALUES (?, 'demo.1', ?, 'q', 'advisor-acme.advisor', ?)", id, section, AT);
  }
  const shown = showBriefing(db, 'demo.1', { developer: true });
  assert.match(shown, /It asked the author 3 questions \(Judgment calls: 2; Questions the advisor couldn't settle: 1\)\./);
  assert.ok(shown.endsWith(OLD_CODE), 'shown as stored, at short depth too: it has no addendum to leave out');
  assert.deepEqual(briefingEvidence(db, 'acme').rows.map((r) => [r.task, r.reads, r.asked]), [['demo.1', 1, 3]]);
  assert.deepEqual(noteOf(latestBriefing(db, 'demo.1')!), { kind: 'ready' });
});

test("a docs task's briefing stored with a code change's sections still shows, at short depth without its addendum", (t) => {
  const { db } = world(t);
  stored(db, 'demo.2', 1, REFERENCE, { depth: 'short' });
  const shown = showBriefing(db, 'demo.2', { developer: true });
  assert.match(shown, /## TL;DR\n\nA new guide page/);
  assert.match(shown, /## Addendum: validation \(optional\)\nLeft out at short depth/);
  assert.ok(showBriefing(db, 'demo.2', { developer: true, full: true }).endsWith(REFERENCE));
});

test("the advisor asks the author under the sections its task's briefing has: Summary for a docs task, not a code change's", (t) => {
  const { db, c } = world(t);
  for (const task of ['demo.1', 'demo.2']) {
    inProgress(db, task);
    run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status) VALUES (?, ?, 'author', 'fake', '/w', 'fake-author', 'running')", `${task}.author`, task);
  }
  const ask = (task: string, section: string) => ingestAdvisorAsk(c, { participant: 'advisor-acme.advisor', task, section, text: 'Why?' });
  ask('demo.2', 'summary');
  ask('demo.2', 'actions');
  ask('demo.1', 'tldr');
  assert.throws(() => ask('demo.2', 'insight'), /--section is one of summary, actions, not "insight"/);
  assert.throws(() => ask('demo.1', 'summary'), /--section is one of tldr, why, insight, audience, actions, validation, not "summary"/);
  assert.deepEqual(db.prepare('SELECT task_id, section FROM advisor_questions ORDER BY id').all().map((r) => ({ ...r })),
    [{ task_id: 'demo.2', section: 'summary' }, { task_id: 'demo.2', section: 'actions' }, { task_id: 'demo.1', section: 'tldr' }]);
});

test("briefing show at short depth leaves the validation addendum out, and --full shows it; normal depth shows it", (t) => {
  const { db, c } = world(t);
  inProgress(db, 'demo.1');
  submit(c, 'demo.1', { text: CODE, depth: 'short', no_docs: 'n' });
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
const check = (db: DB, qn: number, at: string) =>
  run(db, "INSERT INTO advisor_checks (client, question_id, task_id, version, status, requested_at) VALUES ('acme', ?, 'demo.1', 2, 'waiting', ?)", qn, at);
const ROUND1 = briefing({ actions: '**Review judgment calls**\n- ROUND1-CALL: three tries. Accept, or overrule.' });
const ROUND2 = briefing({ actions: '**Review judgment calls**\n- ROUND2-CALL: five tries. Accept, or overrule.' });

test("the PR body's item carries the Action Items of the briefing shown at approval: as of the check's request, written by then", (t) => {
  const { db } = world(t);
  const qn = prBody(db);
  // Round 1 written; the check is requested; round 2 is written while it waits: the developer saw round 1's.
  stored(db, 'demo.1', 1, ROUND1, { created: '2026-12-01T09:00:00.000Z', written: '2026-12-01T09:30:00.000Z' });
  check(db, qn, '2026-12-01T10:00:00.000Z');
  stored(db, 'demo.1', 2, ROUND2, { created: '2026-12-01T10:05:00.000Z', written: '2026-12-01T10:30:00.000Z' });
  const item = itemText(db, `pr-body:Q${qn}`);
  assert.match(item, /The developer edited this\.[\s\S]*The author drafted this\.[\s\S]*The briefing's Action Items \(B1\), as the developer saw it when they approved:\n\n\*\*Review judgment calls\*\*\n- ROUND1-CALL/);
  assert.doesNotMatch(item, /ROUND2-CALL/);
});

test("the PR body's item carries no Action Items when the approval showed no briefing: a later round's failed, or was not written by the check", (t) => {
  const { db } = world(t);
  const qn = prBody(db);
  // Round 1 written, round 2 failed: the dialog shows round 2's state, not round 1's text.
  stored(db, 'demo.1', 1, ROUND1, { created: '2026-12-01T09:00:00.000Z', written: '2026-12-01T09:30:00.000Z' });
  stored(db, 'demo.1', 2, '', { status: 'failed', created: '2026-12-01T09:40:00.000Z' });
  check(db, qn, '2026-12-01T10:00:00.000Z');
  const item = itemText(db, `pr-body:Q${qn}`);
  assert.match(item, /The approval showed no briefing\./);
  assert.doesNotMatch(item, /ROUND1-CALL/);
});

test("the PR body's item carries no Action Items from a briefing still being written when the check was requested, though written since", (t) => {
  const { db } = world(t);
  const qn = prBody(db);
  stored(db, 'demo.1', 1, ROUND1, { created: '2026-12-01T09:00:00.000Z', written: '2026-12-01T10:30:00.000Z' });
  check(db, qn, '2026-12-01T10:00:00.000Z');
  assert.match(itemText(db, `pr-body:Q${qn}`), /The approval showed no briefing\./);
  assert.doesNotMatch(itemText(db, `pr-body:Q${qn}`), /ROUND1-CALL/);
});

test("the PR body's item: an old briefing gives its judgment calls; with no check waiting it reads as the dialog shows now", (t) => {
  const { db } = world(t);
  const qn = prBody(db);
  stored(db, 'demo.1', 1, OLD_CODE);
  assert.match(itemText(db, `pr-body:Q${qn}`), /The briefing's judgment calls \(B1\), as the developer sees it beside the body:\n\nJUDGMENT-OLD: three tries, not five\./);
  stored(db, 'demo.1', 2, ROUND2, { created: '2026-12-01T11:00:00.000Z', written: '2026-12-01T11:30:00.000Z' });
  assert.match(itemText(db, `pr-body:Q${qn}`), /\(B2\)[\s\S]*ROUND2-CALL/);
});

test('the default depth is briefing.depth, by initiative, workspace, or for all work', (t) => {
  const { db } = world(t);
  const task = q.task(db, 'demo.1')!;
  assert.deepEqual(depthDefault(db, task), { depth: 'normal', from: 'the default' });
  run(db, "INSERT INTO prefs (layer, scope, key, value, set_at) VALUES ('client', 'acme', 'briefing.depth', 'short', '')");
  assert.deepEqual(depthDefault(db, task), { depth: 'short', from: 'set for workspace acme' });
  run(db, "INSERT INTO prefs (layer, scope, key, value, set_at) VALUES ('initiative', 'demo', 'briefing.depth', 'deep', '')");
  assert.deepEqual(depthDefault(db, task), { depth: 'deep', from: 'set for initiative demo' });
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
  submit(c, 'demo.1', { text: CODE, depth: 'normal', no_docs: 'nothing new' });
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
  submit(c, 'demo.1', { text: CODE, depth: 'normal', no_docs: 'nothing new' });
  // Round 3's briefing is queued, then written; the console still shows round 1 (B1).
  run(db, "INSERT INTO briefings (task_id, round, commit_sha, client, status, created_at) VALUES ('demo.1', 3, 'c3', 'acme', 'queued', ?)", AT);
  const reads = () => db.prepare("SELECT round, reads FROM briefings WHERE task_id = 'demo.1' ORDER BY round").all().map((r) => [(r as { round: number }).round, (r as { reads: number }).reads]);
  showBriefing(db, 'demo.1', { developer: true, id: 1 });
  assert.deepEqual(reads(), [[1, 1], [3, 0]]);
  run(db, "UPDATE briefings SET status = 'briefing', advisor = 'advisor-acme.advisor', launch_id = 1 WHERE round = 3");
  ingestBriefing(c, { participant: 'advisor-acme.advisor', task: 'demo.1', at: '2026-12-01T12:00:00.000Z', text: CODE, depth: 'short', no_docs: 'nothing new' });
  showBriefing(db, 'demo.1', { developer: true, id: 1 });
  assert.deepEqual(reads(), [[1, 2], [3, 0]], 'round 3 is not credited with a read of round 1');
  assert.throws(() => showBriefing(db, 'demo.2', { developer: true, id: 1 }), /demo\.2 has no briefing B1/);
});

test("at close, the note for the docs becomes the developer's proposed idea, labeled docs, once; none says why; an abandoned task proposes nothing", (t) => {
  const { db, c } = world(t);
  inProgress(db, 'demo.1');
  submit(c, 'demo.1', { text: CODE, depth: 'normal', docs: NOTE });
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

  // Nothing worth documenting: the close says so, and why.
  inProgress(db, 'demo.2');
  submit(c, 'demo.2', { text: DOCS, depth: 'short', no_docs: 'it documents everything it found' });
  run(db, "UPDATE tasks SET closed_at = ?, outcome = 'converged' WHERE id = 'demo.2'", AT);
  assert.equal(briefingsOnClose(c, q.task(db, 'demo.2')!)[0], 'for the docs: nothing proposed; the advisor found nothing in its briefing worth documenting (it documents everything it found)');

  // Abandoned: the change the note describes never landed.
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES ('demo.3', 'demo', '/r', 'feat/gone', 'main', '', ?)", AT);
  inProgress(db, 'demo.3');
  submit(c, 'demo.3', { text: CODE, depth: 'normal', docs: NOTE });
  run(db, "UPDATE tasks SET closed_at = ?, outcome = 'abandoned' WHERE id = 'demo.3'", AT);
  assert.equal(briefingsOnClose(c, q.task(db, 'demo.3')!)[0], 'for the docs: nothing proposed; the task was abandoned, so the change the note describes did not land');
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM ideas').get() as { n: number }).n, 1);
  // The evidence keeps what became of each note: proposed, none, or dropped.
  assert.deepEqual(briefingEvidence(db, 'acme').rows.map((r) => [r.task, r.docs]), [['demo.1', 'I1'], ['demo.2', 'none'], ['demo.3', 'dropped']]);
});

test("at close, every briefing's note is proposed: a later briefing with nothing new for the docs leaves an earlier one's note standing", (t) => {
  const { db, c } = world(t);
  inProgress(db, 'demo.1', 1);
  submit(c, 'demo.1', { text: CODE, depth: 'normal', docs: NOTE });
  inProgress(db, 'demo.1', 3);
  ingestBriefing(c, { participant: 'advisor-acme.advisor', task: 'demo.1', at: '2026-12-01T12:00:00.000Z', text: CODE, depth: 'short', no_docs: 'a journal-only catch-up' });
  run(db, "UPDATE tasks SET closed_at = ?, outcome = 'converged' WHERE id = 'demo.1'", AT);
  const lines = briefingsOnClose(c, q.task(db, 'demo.1')!);
  assert.deepEqual(lines.slice(0, 2), [
    'for the docs (round 1): the advisor proposed I1 "Explain lanes to new operators", labeled docs; accept, drop, or queue it (queued, it is a docs task): callboard idea show I1',
    'for the docs (round 3): nothing proposed; the advisor found nothing in its briefing worth documenting (a journal-only catch-up)',
  ]);
  assert.deepEqual(briefingEvidence(db, 'acme').rows.map((r) => [r.round, r.docs]), [[1, 'I1'], [3, 'none']]);
});

test('the evidence per workspace: each briefing read and questioned how often, and the questions to authors it took', (t) => {
  const { db, c } = world(t);
  assert.match(evidenceText(db, 'acme'), /None yet/);
  // demo.1 is briefed twice: round 1, then round 2; the developer's question after round 2 was written is about round 2.
  for (const round of [1, 2]) {
    inProgress(db, 'demo.1', round);
    ingestBriefing(c, { participant: 'advisor-acme.advisor', task: 'demo.1', at: `2026-12-01T1${round}:00:00.000Z`, text: CODE, depth: round === 1 ? 'deep' : 'short', no_docs: 'nothing new' });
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
  assert.deepEqual(ev.rows.map((r) => [r.task, r.round, r.depth, r.reads, r.questioned, r.asked, r.docs]), [
    ['demo.1', 1, 'deep', 0, 1, 2, 'none'],
    ['demo.1', 2, 'short', 2, 2, 0, 'none'],
  ]);
  const text = evidenceText(db, 'acme');
  assert.match(text, /^Briefings for workspace acme: how often you read and questioned each, and how many questions to the author each took\.\n2 briefings written \(1 not: the advisor was off; 1 not: you went on without it\); you opened 1 of them, 2 times in all; read 0 in a digest; questioned 2, with 3 questions; they took 2 questions to authors; 0 posted on their PR\.\n\nTask +Round/);
  assert.match(text, /\ndemo\.1 +2 +\S+ \S+ +short +2 +- +- +2 +0 +none\n/);
  assert.match(text, /callboard pref set \[--workspace acme \| --initiative <id>\] advisor off$/);
});

test('reads are counted where Callboard sees them: opened here, or in a digest you read; a comment on the PR is posted, its reads unseen', (t) => {
  const { db, c } = world(t);
  // Round 1 posted on the PR and carried by a digest you read; round 2 opened here, and carried by a digest you have not read.
  for (const round of [1, 2]) {
    inProgress(db, 'demo.1', round);
    ingestBriefing(c, { participant: 'advisor-acme.advisor', task: 'demo.1', at: `2026-12-01T1${round}:00:00.000Z`, text: CODE, depth: 'normal', no_docs: 'nothing new' });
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
  assert.match(text, /\nTask +Round +Written +Depth +Opened +Digest +On PR +Your questions +To authors +For the docs\n/);
  assert.match(text, /\ndemo\.1 +1 +\S+ \S+ +normal +0 +read +posted +0 +0 +none\n/);
  assert.match(text, /\ndemo\.1 +2 +\S+ \S+ +normal +1 +- +- +0 +0 +none\n/);
});

test('briefing skip lets the PR-body prompt go without the briefing, whether it is being written or only due; the evidence counts it; nothing left to skip is refused', (t) => {
  const { db } = world(t);
  inProgress(db, 'demo.1');
  assert.match(briefingLine(db, latestBriefing(db, 'demo.1')!), /To go on without it: callboard briefing skip demo\.1$/);
  assert.equal(skipBriefing(db, 'demo.1'), 'demo.1: the PR-body prompt goes out without a briefing on the next pass');
  const b = latestBriefing(db, 'demo.1')!;
  assert.deepEqual([b.status, b.reason], ['failed', 'the developer went on without it']);
  // What the gate hands the author's prompt, and what the developer sees.
  const note = noteOf(b);
  assert.deepEqual(note, { kind: 'none', reason: 'the developer went on without it' });
  assert.equal(briefingLines(note as Exclude<typeof note, 'wait'>), 'The advisor did not brief the developer on this change (the developer went on without it).\n');
  assert.equal(briefingLine(db, b), 'no briefing: the developer went on without it');
  assert.throws(() => skipBriefing(db, 'demo.1'), /demo\.1 has no briefing waiting to be written/);
  assert.throws(() => skipBriefing(db, 'demo.2'), /demo\.2 has no briefing waiting to be written/);

  // A briefing only queued is skipped the same way.
  run(db, "INSERT INTO briefings (task_id, round, commit_sha, client, status, created_at) VALUES ('demo.2', 1, 'c1', 'acme', 'queued', ?)", AT);
  skipBriefing(db, 'demo.2');
  assert.equal(latestBriefing(db, 'demo.2')!.status, 'failed');
  assert.deepEqual(briefingEvidence(db, 'acme').notWritten.map((r) => ({ ...r })), [{ why: 'you went on without it', n: 2 }]);
});
