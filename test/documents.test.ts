// Questions that carry a document, without tmux: ask --kind pr-body --file
// keeps a fixed copy; answer --approve, --comment, and --body produce the
// answer text and the developer's version; the answer prompt tells the
// author what to do with it; and the pure diff and answer text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { basicInitiative, fakeGh, rows, setup, type Env } from './helpers.ts';
import { approvedBefore, approves, closesWithNoPr, diffSummary, docAnswer, lineDiff } from '../src/core/document.ts';
import { answerPrompt, briefing } from '../src/core/prompts.ts';

const BODY = '## TL;DR\n\nAdds the answer dialog.\n\n## Testing\n\nnpm run check\n';

interface Doc { question_id: number; version: number; by: string; source: string | null; path: string; text: string }
const docs = (e: Env, qid: number) => rows<Doc>(e, 'SELECT question_id, version, by, source, path, text FROM documents WHERE question_id = ? ORDER BY version', qid);
const answer = (e: Env, qid: number) => rows<{ status: string; answer: string }>(e, 'SELECT status, answer FROM questions WHERE id = ?', qid)[0]!;

/** An initiative with one task, and a PR-body question on it from a session Callboard does not know; returns the question's number. */
function asked(e: Env, file: string, body = BODY): number {
  writeFileSync(file, body);
  const out = e.cb('ask', '--task', 'demo.1', '--kind', 'pr-body', '--title', 'Add the answer dialog', '--file', file, 'PR body ready for feat/demo: the answer dialog');
  assert.match(out, /keeps a copy of .* as it is now/);
  e.cb('tick');
  return rows<{ id: number }>(e, 'SELECT id FROM questions ORDER BY id DESC LIMIT 1')[0]!.id;
}

function init(t: Parameters<typeof setup>[0]): Env {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  // No advisor: with one, an approved body you edited goes to its check first (test/e2e-advisor-pool.test.ts).
  e.cb('pref', 'set', 'advisor', 'off');
  return e;
}

test('ask --kind pr-body --file keeps a copy that later edits to the file do not change', (t) => {
  const e = init(t);
  const file = join(e.dir, 'pr.md');
  writeFileSync(file, BODY);
  e.cb('ask', '--task', 'demo.1', '--kind', 'pr-body', '--title', 'Add the answer dialog', '--file', file, 'PR body ready');
  // Edited after asking, before Callboard's pass, and again after it.
  writeFileSync(file, 'changed before the tick\n');
  e.cb('tick');
  writeFileSync(file, 'changed after the tick\n');
  const [q] = rows<{ id: number; kind: string; status: string }>(e, 'SELECT id, kind, status FROM questions');
  assert.deepEqual({ ...q }, { id: 1, kind: 'pr-body', status: 'open' });
  const [v1] = docs(e, 1);
  assert.equal(v1!.text, BODY);
  assert.equal(v1!.by, 'agent');
  assert.equal(v1!.source, file);
  assert.equal(v1!.path, join(e.home, 'documents', 'Q1', 'v1-agent.md'));
  assert.equal(readFileSync(v1!.path, 'utf8'), BODY);
  assert.equal(statSync(v1!.path).mode & 0o222, 0, "Callboard's copy is read-only");
  assert.match(e.cb('attention'), new RegExp(`\\n\\n {3}PR body ready\\n\\n {3}The body to approve: ${v1!.path.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}; the PR's title: "Add the answer dialog"\\.`));
  assert.match(e.cb('attention'), /callboard answer Q1 --approve/);

  // A plain ask works as before.
  e.cb('ask', '--task', 'demo.1', 'Per request or per operation?');
  e.cb('tick');
  assert.deepEqual(rows(e, 'SELECT kind FROM questions WHERE id = 2').map((r) => ({ ...(r as object) })), [{ kind: null }]);
  assert.equal(docs(e, 2).length, 0);
});

test('ask refuses a bad kind, a kind without a file or a title, a file or a title without a kind, and an empty file', (t) => {
  const e = init(t);
  const file = join(e.dir, 'pr.md');
  writeFileSync(file, BODY);
  const ask = (...a: string[]) => e.cbRaw({}, 'ask', '--task', 'demo.1', ...a, 'q?');
  assert.match(ask('--kind', 'essay', '--file', file).out, /--kind is pr-body, not "essay"/);
  assert.match(ask('--kind', 'pr-body').out, /--kind pr-body needs --file <path>/);
  assert.match(ask('--file', file).out, /--file goes with --kind pr-body/);
  assert.match(ask('--kind', 'pr-body', '--file', file).out, /--kind pr-body needs --title "<the PR title>"/);
  assert.match(ask('--title', 'A title').out, /--title goes with --kind pr-body/);
  assert.match(ask('--kind', 'pr-body', '--title', 'x'.repeat(257), '--file', file).out, /the title is 257 characters; GitHub takes at most 256/);
  const pr = (...a: string[]) => ask('--kind', 'pr-body', '--title', 'A title', ...a);
  writeFileSync(file, '  \n');
  assert.match(pr('--file', file).out, /is empty/);
  assert.match(pr('--file', join(e.dir, 'missing.md')).out, /cannot read/);
  assert.notEqual(pr('--file', join(e.dir, 'missing.md')).status, 0);
});

test('Approve without edits answers "open it" and saves no version', (t) => {
  const e = init(t);
  const qid = asked(e, join(e.dir, 'pr.md'));
  const out = e.cb('answer', `Q${qid}`, '--approve');
  assert.match(out, /answered; Callboard delivers it/);
  assert.deepEqual({ ...answer(e, qid) }, { status: 'answered', answer: 'open it' });
  assert.equal(docs(e, qid).length, 1);
});

test("Approve with edits saves the developer's version and names it, with a diff summary", (t) => {
  const e = init(t);
  const qid = asked(e, join(e.dir, 'pr.md'));
  const edited = BODY.replace('Adds the answer dialog.', 'Adds the answer dialog to the console.');
  // The console sends the body on stdin.
  const r = e.cbIn(edited, {}, 'answer', `Q${qid}`, '--approve', '--body', '-');
  assert.equal(r.status, 0, r.out);
  const [v1, v2] = docs(e, qid);
  assert.equal(v2!.version, 2);
  assert.equal(v2!.by, 'developer');
  assert.equal(v2!.text, edited);
  assert.equal(v2!.path, join(e.home, 'documents', `Q${qid}`, 'v2-developer.md'));
  assert.equal(readFileSync(v2!.path, 'utf8'), edited);
  assert.match(r.out, new RegExp(`your version of the body is saved as ${v2!.path}`));
  assert.equal(answer(e, qid).answer,
    `open it. Use the body at ${v2!.path} exactly, without changes: it is the developer's version of the body you asked about ` +
    `(compared with the copy you asked about, ${v1!.path}: 1 line removed, 1 added).`);
  // Answering again with the same body says what happened; a different answer is refused.
  assert.match(e.cbIn(edited, {}, 'answer', `Q${qid}`, '--approve', '--body', '-').out, /already answered/);
  assert.notEqual(e.cbRaw({}, 'answer', `Q${qid}`, '--approve').status, 0);
  assert.equal(docs(e, qid).length, 2, 'no version from a refused answer');
});

test('Send comment answers with the comment; with edits, the answer carries both and the body is saved', (t) => {
  const e = init(t);
  const file = join(e.dir, 'pr.md');
  const q1 = asked(e, file);
  e.cb('answer', `Q${q1}`, '--comment', 'Say why in one sentence.');
  assert.equal(answer(e, q1).answer, 'Say why in one sentence.');
  assert.equal(docs(e, q1).length, 1);

  const q2 = asked(e, file);
  const edited = `${BODY}\nCloses #12.\n`;
  writeFileSync(join(e.dir, 'mine.md'), edited);
  e.cb('answer', `Q${q2}`, '--comment', 'Also shorten the summary.', '--body', join(e.dir, 'mine.md'));
  const [v1, v2] = docs(e, q2);
  assert.equal(v2!.text, edited);
  assert.equal(answer(e, q2).answer,
    `Also shorten the summary.\n\nThe developer also edited the body: their version is at ${v2!.path} ` +
    `(compared with the copy you asked about, ${v1!.path}: 2 lines added). Start your revision from it.`);

  // An unchanged body sent with a comment saves nothing.
  const q3 = asked(e, file);
  e.cbIn(BODY, {}, 'answer', `Q${q3}`, '--comment', 'ok, but later', '--body', '-');
  assert.equal(answer(e, q3).answer, 'ok, but later');
  assert.equal(docs(e, q3).length, 1);

  // Approve with a comment: the comment goes along as a note.
  const q4 = asked(e, file);
  e.cb('answer', `Q${q4}`, '--approve', '--comment', 'Merge after #15.');
  assert.equal(answer(e, q4).answer, 'open it\n\nA note from the developer: Merge after #15.');
});

test('a plain question takes a comment but not an approval; an agent session cannot answer', (t) => {
  const e = init(t);
  e.cb('ask', '--task', 'demo.1', 'Per request or per operation?');
  e.cb('tick');
  assert.match(e.cbRaw({}, 'answer', 'Q1', '--approve').out, /carries no document to approve or edit/);
  assert.match(e.cbRaw({}, 'answer', 'Q1', '--comment').out, /--comment/);
  // answer is in the developer's lane, approvals and comments included.
  for (const a of [['per request'], ['--approve'], ['--comment', 'per request']]) {
    assert.match(e.cbRaw({ CALLBOARD_PARTICIPANT: 'demo.1.author' }, 'answer', 'Q1', ...a).out, /answer: this is the developer's action/);
  }
  assert.equal(answer(e, 1).status, 'open');
  e.cb('answer', 'Q1', '--comment', 'per request');
  assert.deepEqual({ ...answer(e, 1) }, { status: 'answered', answer: 'per request' });
  // Plain text still answers, flags or not.
  e.cb('ask', '--task', 'demo.1', 'Next?');
  e.cb('tick');
  e.cb('answer', 'Q2', 'use', '--flagless', 'text');
  assert.equal(answer(e, 2).answer, 'use --flagless text');
});

test("the author's briefing points to the prompts after convergence; the answer prompt says to use the developer's version exactly", () => {
  const t = { taskId: 'demo.1', title: 'T', initiative: 'I', goal: '', branch: 'feat/x', base: 'main', brief: '', prefs: [], journal: true, pair: true };
  const b = briefing(t, { role: 'author', agentName: 'claude-author', worktree: '/w', context: [] });
  // The steps themselves arrive when they are due (convergedPrompt, then this answer), so the briefing does not repeat them.
  assert.match(b, /When the review converges, Callboard tells you each next step through to an open PR/);
  assert.match(b, /Callboard itself pushes feat\/x and opens the PR once the developer approves the body[^\n]*never push this branch or open its PR yourself/);
  assert.match(b, /- Callboard pushes this task's branch once the developer approves its PR body: never push it yourself\. Before any other push, ask the developer/);
  assert.doesNotMatch(b, /before every push/);
  assert.doesNotMatch(briefing(t, { role: 'reviewer', agentName: 'r', worktree: '/w', context: [] }), /draft|--kind pr-body/);
  const a = answerPrompt(t, { id: 9, qid: 3, question: 'PR body ready', answer: 'open it. Use the body at /h/v2-developer.md exactly', kind: 'pr-body', body: '/h/v2-developer.md', approved: true });
  assert.match(a, /^\[callboard handoff H9\]\n/);
  assert.match(a, /opens the PR with the approved title and body exactly \(\/h\/v2-developer\.md\); you do nothing for it\. Do not push/);
  assert.doesNotMatch(a, /--body-file|gh pr/);
  // A comment: the author revises from the copy the developer answered about.
  const c = answerPrompt(t, { id: 9, qid: 3, question: 'PR body ready', answer: 'shorter', kind: 'pr-body', body: '/h/v1-agent.md' });
  assert.match(c, /The body the developer answered about is Callboard's copy at \/h\/v1-agent\.md; your own file may differ from it\./);
  assert.match(c, /Revise the body as it says, starting from \/h\/v1-agent\.md/);
  assert.match(answerPrompt(t, { id: 9, qid: 3, question: 'q', answer: 'a' }), /Continue the work that was waiting on this answer\.$/);
});

test("approving the copy unchanged approves Callboard's copy, not the author's file, which changed since", (t) => {
  const e = init(t);
  e.cb('assign', 'demo.1', '--role', 'author', '--agent', 'fake-author', '--harness', 'fake', '--profile', e.profile('acme'));
  const file = join(e.dir, 'pr.md');
  writeFileSync(file, BODY);
  e.cb('ask', '--task', 'demo.1', '--as', 'fake-author', '--kind', 'pr-body', '--title', 'Add the answer dialog', '--file', file, 'PR body ready');
  e.cb('tick');
  writeFileSync(file, 'the author kept editing\n');
  const [v1] = docs(e, 1);
  e.cb('answer', 'Q1', '--approve');
  assert.equal(answer(e, 1).answer, 'open it');
  // Callboard writes the answer's prompt when it delivers; the session is never started, so nothing is sent.
  e.cb('delivery', 'on', 'demo');
  e.cb('tick');
  const [h] = rows<{ prompt: string }>(e, "SELECT prompt FROM handoffs WHERE kind = 'answer'");
  assert.ok(h, 'the answer handoff');
  assert.match(h!.prompt, /Answer: open it\n/);
  assert.equal(rows<{ approved_doc: number }>(e, 'SELECT approved_doc FROM questions WHERE id = 1')[0]!.approved_doc, 1, "Callboard's copy, v1, is the approved body");
  assert.ok(h!.prompt.includes(`opens the PR with the approved title and body exactly (${v1!.path}); you do nothing for it.`), h!.prompt);
});

test('only an unconditional answer approves: "open it" alone or the dialog\'s approval; "close it" alone closes', (t) => {
  for (const a of ['open it', 'Open it.', ' open it! ']) assert.ok(approves(a), a);
  // Typed text that only looks like the dialog's approval is not one: the dialog approves by its flag.
  for (const a of ['open it only after I confirm the release date', 'open it once CI is green', 'opening it later', 'do not open it', 'open it?',
    'open it. Use the body at draft.md exactly, without changes: only after I approve the release.', docAnswer({ approve: true, comment: 'thanks', edited: null })]) assert.ok(!approves(a), a);
  // Answers recorded before approvals were stored: the dialog's exact text names a saved version, a path with spaces too.
  const mine = [{ id: 12, path: '/home/a b/documents/Q3/v2-developer.md' }];
  const edited = docAnswer({ approve: true, comment: '', edited: { path: mine[0]!.path, base: 'v1', summary: '1 line changed' } });
  assert.equal(approvedBefore(edited, mine, 11), 12);
  assert.equal(approvedBefore('open it', mine, 11), 11);
  assert.equal(approvedBefore(docAnswer({ approve: true, comment: 'thanks', edited: null }), mine, 11), 11);
  assert.equal(approvedBefore('open it. Use the body at draft.md exactly, without changes: only after I approve the release.', mine, 11), undefined);
  assert.equal(approvedBefore('open it once CI is green', mine, 11), undefined);
  assert.ok(closesWithNoPr('close it') && closesWithNoPr('Close it.'));
  for (const a of ['close it after the artifacts are delivered', 'close it?', 'do not close it']) assert.ok(!closesWithNoPr(a), a);

  // Typed, a conditional answer is a comment: the body is not approved, so nothing is published.
  const e = init(t);
  const qid = asked(e, join(e.dir, 'pr.md'));
  e.cb('answer', `Q${qid}`, 'open it only after I confirm the release date');
  assert.deepEqual({ ...rows<{ answer: string; approved_doc: number | null }>(e, 'SELECT answer, approved_doc FROM questions WHERE id = ?', qid)[0]! },
    { answer: 'open it only after I confirm the release date', approved_doc: null });
});

test('an approval whose title or body holds a private name is refused before it is recorded; the places are shown, never the name', (t) => {
  const e = init(t);
  fakeGh(e);
  e.cb('pref', 'set', 'privacy.names', 'Globex');
  const file = join(e.dir, 'pr.md');
  const qid = asked(e, file);
  const mine = join(e.dir, 'mine.md');
  writeFileSync(mine, `${BODY}\nBuilt for Globex.\n`);
  const r = e.cbRaw({}, 'answer', `Q${qid}`, '--approve', '--body', mine);
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, new RegExp(`Q${qid} not approved: a name marked private \\(not shown here\\) is in your version of the body:9\\. Callboard would publish it as approved`));
  assert.doesNotMatch(r.out, /Globex/);
  assert.deepEqual({ ...answer(e, qid) }, { status: 'open', answer: null as unknown as string }, 'nothing recorded');
  assert.equal(docs(e, qid).length, 1, 'no version saved');
  // The copy it asked about is clean: approving it goes.
  e.cb('answer', `Q${qid}`, '--approve');
  assert.equal(answer(e, qid).status, 'answered');
});

test("a pair task's PR-body question waits when its review thread cannot be read, until a pass can read it", (t) => {
  const e = init(t);
  e.cb('assign', 'demo.1', '--role', 'reviewer', '--agent', 'rev', '--harness', 'codex', '--profile', e.dir);
  e.cb('assign', 'demo.1', '--role', 'author', '--agent', 'fake-author', '--harness', 'fake', '--profile', e.dir);
  // The task's repository is gone for now: its thread cannot be read.
  const repo = rows<{ repo: string }>(e, "SELECT repo FROM tasks WHERE id = 'demo.1'")[0]!.repo;
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  db.prepare("UPDATE tasks SET repo = ? WHERE id = 'demo.1'").run(join(e.dir, 'gone'));
  const file = join(e.dir, 'pr.md');
  writeFileSync(file, BODY);
  e.cb('ask', '--task', 'demo.1', '--as', 'fake-author', '--kind', 'pr-body', '--title', 'Add the answer dialog', '--file', file, 'PR body ready');
  e.cbRaw({}, 'tick');
  assert.deepEqual(rows<{ status: string }>(e, 'SELECT status FROM questions').map((r) => r.status), ['waiting']);
  db.prepare("UPDATE tasks SET repo = ? WHERE id = 'demo.1'").run(repo);
  db.close();
  assert.match(e.cbRaw({}, 'answer', 'Q1', 'open it').out, /Q1 waits/);
});

test('the line diff and the answer text', () => {
  assert.deepEqual(lineDiff('a\nb\nc\n', 'a\nB\nc\nd\n'), [
    { op: ' ', text: 'a' }, { op: '-', text: 'b' }, { op: '+', text: 'B' }, { op: ' ', text: 'c' }, { op: '+', text: 'd' },
  ]);
  assert.equal(diffSummary('a\n', 'a'), 'no line changed');
  assert.equal(diffSummary('a\nb\n', 'a\n'), '1 line removed');
  assert.equal(diffSummary('', 'x\ny\n'), '2 lines added');
  // A large rewrite falls back to removing and adding the middle, quickly.
  const big = Array.from({ length: 3000 }, (_, i) => `line ${i}`).join('\n');
  const start = performance.now();
  assert.equal(diffSummary(big, big.replaceAll('line', 'LINE')), '3000 lines removed, 3000 added');
  assert.ok(performance.now() - start < 2000);
  assert.equal(docAnswer({ approve: true, comment: '', edited: null }), 'open it');
  assert.equal(docAnswer({ approve: false, comment: '  revise  ', edited: null }), 'revise');
});
