// callboard ask --withdraw: a session takes back its own question once events
// settled it, so the developer need not answer it (I357). No session: the
// exchange is seeded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeGh, rows, seededPair, setup, type Env, type Seeded } from './helpers.ts';

const statuses = (e: Env) => rows<{ id: number; status: string }>(e, 'SELECT id, status FROM questions ORDER BY id').map((x) => `Q${x.id} ${x.status}`);
const as = (e: Env, s: Seeded, agent: string, ...args: string[]) => {
  const r = e.cbAt(s.worktree, 'ask', '--task', s.task, '--as', agent, ...args);
  e.cb('tick');
  return r;
};
const refusal = (e: Env) => rows<{ reason: string }>(e, 'SELECT reason FROM rejected_signals ORDER BY at DESC, rowid DESC LIMIT 1')[0]?.reason ?? '';

test('a session withdraws its own open question with a reason: the task goes on, and an answer is told why it is gone', (t) => {
  const e = setup(t);
  const s = seededPair(e);
  s.commit('draft.md', 'v1\n');
  s.submit();
  as(e, s, 'fake-author', 'Shall I rerun the job?');
  assert.match(e.cb('attention'), /Q1 from/);
  assert.equal(as(e, s, 'fake-author', '--withdraw', '--note', 'The PR merged.').status, 0);
  assert.deepEqual(statuses(e), ['Q1 withdrawn']);
  assert.doesNotMatch(e.cb('attention'), /Q1 from/);
  assert.match(e.cb('status'), /fake-reviewer's turn/);
  assert.match(e.cbRaw({}, 'answer', 'Q1', 'yes').out, /Q1 withdrawn: fake-author took it back: The PR merged\.\. Nothing was recorded|Q1 withdrawn: fake-author took it back: The PR merged\. Nothing was recorded/);
  assert.match(e.cb('log', s.task), /Q1 withdrawn: fake-author took it back: The PR merged/);
});

test('it withdraws none but its own, names one when several are open, and none already answered', (t) => {
  const e = setup(t);
  const s = seededPair(e);
  as(e, s, 'fake-author', 'One?');
  as(e, s, 'fake-author', 'Two?');
  as(e, s, 'fake-reviewer', '--withdraw', 'Q1', '--note', 'x');
  assert.match(refusal(e), /Q1 is not fake-reviewer's question/);
  as(e, s, 'fake-author', '--withdraw', '--note', 'x');
  assert.match(refusal(e), /fake-author has several open questions: Q1, Q2\. Name the one to withdraw/);
  as(e, s, 'fake-author', '--withdraw', 'Q2', '--note', 'Settled.');
  assert.deepEqual(statuses(e), ['Q1 open', 'Q2 withdrawn']);
  e.cb('answer', 'Q1', 'yes');
  as(e, s, 'fake-author', '--withdraw', 'Q1', '--note', 'x');
  assert.match(refusal(e), /Q1 is answered already/);
  as(e, s, 'fake-author', '--withdraw', '--note', 'x');
  assert.match(refusal(e), /fake-author has no open question/);
});

test('a PR body is replaced, never withdrawn; and a withdrawal says why', async (t) => {
  const e = setup(t);
  fakeGh(e, { here: true });
  const s = seededPair(e);
  s.converge();
  await e.tickUntil('the PR-body prompt', () => rows(e, "SELECT 1 FROM handoffs WHERE kind = 'pr-body'").length === 1);
  const { id } = s.askPrBody();
  as(e, s, 'fake-author', '--withdraw', `Q${id}`, '--note', 'x');
  assert.match(refusal(e), /Q1 asks for approval of a PR body: ask again with the new text, which replaces it/);
  assert.deepEqual(statuses(e), ['Q1 open']);
  assert.match(as(e, s, 'fake-author', '--withdraw').out, /--withdraw needs --note/);
  assert.match(as(e, s, 'fake-author', '--note', 'x', 'A question?').out, /--note goes with --withdraw/);
});

test('a question taken back takes its reason with --note, not a context', (t) => {
  const e = setup(t);
  const s = seededPair(e);
  as(e, s, 'fake-author', 'One?', '--context', 'Two readers.');
  for (const flag of [['--context', 'x'], ['--context-file', 'x.md']]) {
    assert.match(as(e, s, 'fake-author', '--withdraw', '--note', 'Settled.', ...flag).out, /--context goes with a question: why you take one back goes in --note/);
  }
  assert.deepEqual(statuses(e), ['Q1 open']);
  assert.equal(as(e, s, 'fake-author', '--withdraw', '--note', 'Settled.').status, 0);
  assert.deepEqual(statuses(e), ['Q1 withdrawn']);
});
