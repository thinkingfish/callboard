import { test } from 'node:test';
import assert from 'node:assert/strict';
import { predict, type Assigned } from '../src/core/predict.ts';
import type { Round } from '../src/core/thread.ts';

const author: Assigned = { participantId: 't.author', agentName: 'claude-author', profile: '/p/claude', harness: 'claude' };
const reviewer: Assigned = { participantId: 't.reviewer', agentName: 'codex-reviewer', profile: '/p/codex', harness: 'codex' };

function round(n: number, role: 'author' | 'reviewer', extra: Partial<Round> = {}): Round {
  return {
    n,
    agent: role === 'author' ? 'claude-author' : 'codex-reviewer',
    role,
    verdict: null,
    branch: 'b',
    base: 'main',
    commit: `c${n}`,
    mergeBase: 'm',
    repliesTo: null,
    written: '',
    body: '',
    hash: `h${n}`,
    ...extra,
  };
}

const base = { author, reviewer, submission: null, openQuestions: [] };

test('author works until an explicit submission', () => {
  const p = predict({ ...base, rounds: [] });
  assert.equal(p.next, 'author');
  assert.equal(p.next === 'author' && p.trigger, null);
});

test('with no author assigned, nobody can start: waiting on the developer', () => {
  const p = predict({ ...base, author: null, rounds: [] });
  assert.equal(p.next, 'waiting-on-yao');
  assert.ok(p.next === 'waiting-on-yao' && p.why === 'missing-role');
});

test('submission makes it the reviewer turn with a first review', () => {
  const p = predict({ ...base, rounds: [], submission: { id: 1, revision: 'abc', commit: 'abc', roundsBefore: 0 } });
  assert.equal(p.next, 'reviewer');
  assert.ok(p.next === 'reviewer' && p.kind === 'first-review' && p.trigger === 'submission:1');
  assert.ok(p.next === 'reviewer' && p.target?.profile === '/p/codex');
});

test('reviewer findings go to the author; author reply goes back to the reviewer', () => {
  const r1 = round(1, 'reviewer', { verdict: 'findings' });
  const p1 = predict({ ...base, rounds: [r1] });
  assert.ok(p1.next === 'author' && p1.trigger === 'round:1' && p1.kind === 'findings');
  const p2 = predict({ ...base, rounds: [r1, round(2, 'author', { repliesTo: 1 })] });
  assert.ok(p2.next === 'reviewer' && p2.trigger === 'round:2' && p2.kind === 're-review');
});

test('converged verdict ends the exchange', () => {
  const p = predict({ ...base, rounds: [round(1, 'reviewer', { verdict: 'converged' })] });
  assert.equal(p.next, 'converged');
});

test('reviewer round without a verdict holds for Yao', () => {
  const p = predict({ ...base, rounds: [round(1, 'reviewer')] });
  assert.ok(p.next === 'waiting-on-yao' && p.why === 'no-verdict');
});

test('open question pauses the task', () => {
  const p = predict({ ...base, rounds: [round(1, 'reviewer', { verdict: 'findings' })], openQuestions: [{ id: 3, text: 'per request or per operation?' }] });
  assert.ok(p.next === 'waiting-on-yao' && p.why === 'question');
});

test('signature mismatch holds and names the problem', () => {
  const p = predict({ ...base, rounds: [round(1, 'reviewer', { verdict: 'findings', agent: 'claude-author' })] });
  assert.ok(p.next === 'waiting-on-yao' && p.why === 'signature-mismatch');
  assert.match(p.reason, /assigned as author/);
});

test('fifth reviewer round with findings hits the cap', () => {
  const rounds: Round[] = [];
  for (let i = 1; i <= 9; i++) rounds.push(round(i, i % 2 === 1 ? 'reviewer' : 'author', i % 2 === 1 ? { verdict: 'findings' } : {}));
  const p = predict({ ...base, rounds });
  assert.ok(p.next === 'waiting-on-yao' && p.why === 'round-cap');
  const four = predict({ ...base, rounds: rounds.slice(0, 7) });
  assert.equal(four.next, 'author');
});

test('author round after convergence holds unless resubmitted', () => {
  const rounds = [round(1, 'reviewer', { verdict: 'converged' }), round(2, 'author')];
  const p = predict({ ...base, rounds });
  assert.ok(p.next === 'waiting-on-yao' && p.why === 'after-convergence');
  const p2 = predict({ ...base, rounds, submission: { id: 2, revision: 'r', commit: 'r', roundsBefore: 2 } });
  assert.ok(p2.next === 'reviewer' && p2.trigger === 'round:2' && p2.submission?.id === 2);
});

test('missing reviewer assignment holds', () => {
  const p = predict({ ...base, reviewer: null, rounds: [], submission: { id: 1, revision: 'r', commit: 'r', roundsBefore: 0 } });
  assert.ok(p.next === 'waiting-on-yao' && p.why === 'missing-role');
});
