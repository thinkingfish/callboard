// Closing and reopening do what the developer said, and say what blocks
// them, with no session: an answer "close it" that Callboard could not act
// on yet stays pending and never becomes the author's work; a converged task
// with an open question names the question, not its review; and a reopened
// task is no longer parked. The pair is seeded; e2e-publish and e2e-park
// cover the same with live sessions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { basicInitiative, fakeGh, rows, seededConverged, seededPair, setup, type Env, type Seeded } from './helpers.ts';

const sql = (e: Env, q: string, ...args: (string | number)[]) => {
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  db.prepare(q).run(...args);
  db.close();
};
const open = (e: Env, task: string) => rows(e, 'SELECT 1 FROM tasks WHERE id = ? AND closed_at IS NULL', task).length === 1;
/** Attention's item of a kind, on one line, or ''. */
const item = (e: Env, kind: string) => new RegExp(`\\[${kind}\\][^\\n]*\\n((?: {3}[^\\n]*\\n?)*)`).exec(e.cb('attention'))?.[1]?.replace(/\n\s+/g, ' ').trim() ?? '';

/** A pair converged with nothing beyond its base, and Callboard's decision Q1 before the developer. */
function emptyConverged(e: Env): { task: string; s: Seeded } {
  fakeGh(e);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('config', 'set', 'pr-poll', '0');
  const s = seededPair(e, task);
  s.submit();
  s.review('converged', 'The artifact is done; nothing to review in the branch.');
  e.cb('tick');
  assert.equal(rows(e, "SELECT 1 FROM questions WHERE id = 1 AND kind = 'no-pr' AND status = 'open'").length, 1);
  return { task, s };
}

test('"close it" while the author has an open question: the task stays listed with that reason, the author gets no work, and the answer to the question lets it close', (t) => {
  const e = setup(t);
  const { task, s } = emptyConverged(e);
  assert.equal(e.cbAt(s.worktree, 'ask', '--task', task, 'Keep the artifact?', '--as', 'fake-author').status, 0);
  e.cb('tick');
  const said = e.cb('answer', 'Q1', 'close it');
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.ok(open(e, task));
  assert.deepEqual(rows<{ prompt: string }>(e, "SELECT prompt FROM handoffs WHERE kind = 'answer'").map((h) => h.prompt), [], '"close it" is not work for the author');
  assert.match(said, /demo\.1 is not closed yet: .*Q2 from fake-author/);
  assert.match(said, /Callboard closes it once nothing blocks it/);
  assert.match(item(e, 'close-waits'), /You answered Q1 "close it", but demo\.1 is still open: it waits on your answer to Q2 from fake-author \("Keep the artifact\?"\)\..*→ callboard answer Q2 "<answer>"/);

  e.cb('answer', 'Q2', 'yes, keep it');
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.ok(!open(e, task), 'closed by the watcher');
  assert.match(rows<{ close_reason: string }>(e, 'SELECT close_reason FROM tasks WHERE id = ?', task)[0]!.close_reason, /^no PR: feat\/demo has no commits beyond main/);
  assert.equal(item(e, 'close-waits'), '');
});

test('"close it" overtaken by a newer submission closes nothing: it is listed with that reason until the review converges', (t) => {
  const e = setup(t);
  const { task, s } = emptyConverged(e);
  assert.equal(e.cbAt(s.worktree, 'ask', '--task', task, 'Keep the artifact?', '--as', 'fake-author').status, 0);
  e.cb('tick');
  e.cb('answer', 'Q1', 'close it');
  s.commit('draft.md', 'draft\n');
  s.submit();
  e.cb('answer', 'Q2', 'yes');
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.ok(open(e, task));
  assert.match(item(e, 'close-waits'), /a newer revision of feat\/demo is under review, so Callboard did not close demo\.1/);
  s.review('converged');
  e.cb('tick');
  assert.ok(open(e, task), 'the answer was about the round before');
  assert.equal(item(e, 'close-waits'), '');
});

test('"close it" closes nothing while the branch has commits nobody submitted, at the answer or on a later pass, and says so', (t) => {
  const e = setup(t);
  const { task, s } = emptyConverged(e);
  assert.equal(e.cbAt(s.worktree, 'ask', '--task', task, 'Keep the artifact?', '--as', 'fake-author').status, 0);
  e.cb('tick');
  e.cb('answer', 'Q1', 'close it');
  s.commit('draft.md', 'draft\n');
  e.cb('answer', 'Q2', 'yes');
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.ok(open(e, task), 'the commit came after the answer');
  assert.match(item(e, 'close-waits'), /You answered Q1 "close it", but feat\/demo has commits beyond main now, not submitted for review, so Callboard did not close demo\.1\..*callboard close demo\.1/);
  // Dropped again, the answer fits the branch once more.
  e.git('-C', s.worktree, 'reset', '-q', '--hard', 'main');
  e.cb('tick');
  assert.ok(!open(e, task));
});

test('"close it" answered when the branch already has an unsubmitted commit leaves the task open', (t) => {
  const e = setup(t);
  const { task, s } = emptyConverged(e);
  s.commit('draft.md', 'draft\n');
  assert.match(e.cb('answer', 'Q1', 'close it'), /Q1 answered\. demo\.1 is not closed: feat\/demo has commits beyond main now, not submitted for review/);
  e.cb('tick');
  assert.ok(open(e, task));
  assert.deepEqual(rows(e, "SELECT id FROM handoffs WHERE kind = 'answer'"), []);
});

for (const status of ['pending', 'uncertain']) {
  test(`a "close it" an older Callboard queued for the author, ${status}, is cancelled and never sent`, (t) => {
    const e = setup(t);
    const { task, s } = emptyConverged(e);
    assert.equal(e.cbAt(s.worktree, 'ask', '--task', task, 'Keep the artifact?', '--as', 'fake-author').status, 0);
    e.cb('tick');
    e.cb('answer', 'Q1', 'close it');
    sql(e, `INSERT INTO handoffs (task_id, trigger_key, kind, to_participant, branch, base_round, prompt, status, created_at)
      VALUES (?, 'answer:Q1', 'answer', ?, 'feat/demo', 1, 'Their words: close it', ?, '2026-12-01T10:00:00.000Z')`, task, `${task}.author`, status);
    e.cb('tick');
    const [h] = rows<{ status: string; hold_reason: string }>(e, "SELECT status, hold_reason FROM handoffs WHERE trigger_key = 'answer:Q1'");
    assert.equal(h!.status, 'cancelled', h!.hold_reason);
    assert.match(h!.hold_reason, /^superseded: "close it" is Callboard's to carry out/);
  });
}

test('a task closed by "close it" and reopened stays open, and its author is not sent the old answer', (t) => {
  const e = setup(t);
  const { task } = emptyConverged(e);
  assert.match(e.cb('answer', 'Q1', 'close it'), /demo\.1 closed as converged/);
  e.cb('reopen', task);
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.ok(open(e, task), 'the reopen came after the answer');
  assert.deepEqual(rows(e, "SELECT id FROM handoffs WHERE kind = 'answer'"), []);
  assert.equal(item(e, 'close-waits'), '');
});

test('a merged task with an open question names the question and who clears it, and is not listed to a delegate until it is answered', async (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('config', 'set', 'pr-poll', '0');
  const s = seededConverged(e, { task, prBody: true });
  const [body] = rows<{ id: number }>(e, "SELECT id FROM questions WHERE kind = 'pr-body' AND status = 'open'");
  e.cb('answer', `Q${body!.id}`, '--approve');
  await e.tickUntil('the PR opened', () => rows(e, 'SELECT 1 FROM prs WHERE head_oid IS NOT NULL').length === 1);
  e.cb('delegate', 'add', 'lead', '--what', 'converged', '--initiative', 'demo');
  assert.equal(e.cbAt(s.worktree, 'ask', '--task', task, 'Rerun the failed job?', '--as', 'fake-author').status, 0);
  const number = rows<{ number: number }>(e, 'SELECT number FROM prs')[0]!.number;
  gh.pr(number, { state: 'MERGED', head: e.git('rev-parse', 'feat/demo'), mergeCommit: 'a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5' });
  await e.tickUntil('the merge seen', () => rows(e, "SELECT 1 FROM prs WHERE state = 'MERGED'").length === 1);
  const asked = rows<{ id: number }>(e, "SELECT id FROM questions WHERE text = 'Rerun the failed job?'")[0]!.id;

  for (const cmd of ['ack', 'close']) {
    const as = e.cbRaw({}, cmd, task, '--as', 'lead');
    assert.equal(as.status, 2, as.out);
    assert.match(as.out, new RegExp(`demo\\.1 converged at round 1 \\(commit [0-9a-f]{10}\\), but its open question Q${asked} from fake-author \\("Rerun the failed job\\?"\\) blocks it until the developer answers: callboard answer Q${asked} "<answer>"`));
    const own = e.cbRaw({}, cmd, task);
    assert.notEqual(own.status, 0);
    assert.match(own.out, new RegExp(`its open question Q${asked} from fake-author .* blocks it until you answer: callboard answer Q${asked} "<answer>"`));
    for (const out of [as.out, own.out]) assert.doesNotMatch(out, /has not converged/);
  }
  assert.doesNotMatch(e.cb('delegated'), /\[merged\]/, 'a delegate can do nothing about it');
  const merged = item(e, 'merged');
  assert.match(merged, new RegExp(`it waits on your answer to Q${asked} from fake-author`));
  assert.doesNotMatch(merged, /its review to converge|close it now/);

  e.cb('answer', `Q${asked}`, 'no need, it merged');
  assert.match(e.cb('delegated'), /\[merged\]/, 'the delegate\'s again');
  e.cb('ack', task, '--as', 'lead');
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.ok(!open(e, task));
});

test('reopening a task closed while parked, or while being parked, ends the park', (t) => {
  const e = setup(t);
  const { task } = seededConverged(e);
  for (const state of ['parked', 'parking']) {
    const parkedAt = state === 'parked' ? "'2026-12-01T10:05:00.000Z'" : 'NULL';
    sql(e, `UPDATE tasks SET park_requested_at = '2026-12-01T10:00:00.000Z', parked_at = ${parkedAt}, parked_how = 'park', park_by = 'developer', resumed_at = NULL WHERE id = ?`, task);
    assert.match(e.cb('status'), state === 'parked' ? /parked since/ : /being parked since/);
    e.cb('close', task);
    e.cb('reopen', task);
    assert.doesNotMatch(e.cb('status'), /parked/, state);
    e.cb('tick');
    assert.doesNotMatch(e.cb('status'), /parked/, `${state}, after a pass`);
  }
});
