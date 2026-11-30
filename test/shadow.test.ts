// The evidence and the suggested mark for one shadow prediction
// (src/core/shadow.ts): what happened next in the exchange decides it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { type Observed, type Predicted, judge, laterBy, predictedText } from '../src/core/shadow.ts';

const T0 = '2026-11-29T10:00:00.000Z';
const at = (min: number) => new Date(Date.parse(T0) + min * 60_000).toISOString();

const pred = (id: number, min: number, next: string, o: Partial<Predicted> = {}): Predicted => ({
  id, at: at(min), rounds: 1, next, agent: next === 'author' ? 'claude-author' : next === 'reviewer' ? 'codex-reviewer' : null,
  profile: next === 'author' ? '~/.claude' : next === 'reviewer' ? '~/.codex' : null, reason: 'because', ...o,
});
const round = (n: number, min: number, role: 'author' | 'reviewer', agent: string): Observed => ({
  at: at(min), actor: role, agent, label: `r${n}`, round: n, text: `round ${n} by ${agent}${role === 'reviewer' ? ' (findings)' : ''}`,
});
const answer = (q: number, min: number): Observed => ({ at: at(min), actor: 'you', agent: null, label: `Q${q}`, decides: true, text: `your answer to Q${q}` });

test('right: the predicted reviewer wrote the next round', () => {
  const p = pred(1, 0, 'reviewer');
  const ev = judge(p, pred(2, 5, 'author', { rounds: 2 }), [round(1, -10, 'author', 'claude-author'), round(2, 4, 'reviewer', 'codex-reviewer')]);
  assert.equal(ev.judgeable, true);
  assert.equal(ev.next?.label, 'r2', 'round 1 was in the thread already');
  assert.equal(ev.after, '4 min later');
  assert.deepEqual(ev.suggestion, { mark: 'right', reason: null, text: 'right: round 2 by codex-reviewer (findings), 4 min later' });
  assert.equal(ev.none, null);
});

test('wrong, missed-pause: an agent was predicted, and the next event was your answer', () => {
  const p = pred(3, 0, 'author');
  const ev = judge(p, pred(4, 12, 'reviewer'), [answer(3, 10), round(2, 11, 'author', 'claude-author')]);
  assert.deepEqual(ev.suggestion, { mark: 'wrong', reason: 'missed-pause', text: 'wrong, missed-pause: the next event was your answer to Q3, 10 min later' });
  // Typing into a session does not say the exchange was waiting on you: no suggestion.
  const typed: Observed = { at: at(1), actor: 'you', agent: null, label: 'typed', decides: false, text: "your message typed into claude-author's session" };
  const t = judge(p, pred(4, 12, 'reviewer'), [typed]);
  assert.equal(t.suggestion, null);
  assert.match(t.none!, /^no suggestion: the next event was your message typed into claude-author's session, 60s later; decide whether/);
});

test('wrong, wrong-role: the author was predicted, and the reviewer wrote next', () => {
  const ev = judge(pred(1, 0, 'author'), pred(2, 3, 'author', { rounds: 2 }), [round(2, 2, 'reviewer', 'codex-reviewer')]);
  assert.deepEqual(ev.suggestion, { mark: 'wrong', reason: 'wrong-role', text: 'wrong, wrong-role: the next event was round 2 by codex-reviewer (findings), 2 min later, not claude-author' });
  // A pause was predicted, and an agent acted: wrong-role too.
  const pause = judge(pred(1, 0, 'waiting-on-yao'), pred(2, 3, 'author', { rounds: 2 }), [round(2, 2, 'reviewer', 'codex-reviewer')]);
  assert.equal(pause.suggestion?.reason, 'wrong-role');
  assert.match(pause.suggestion!.text, /the exchange was not waiting on you/);
});

test("the next step hasn't happened: no suggestion, and nothing to judge", () => {
  const ev = judge(pred(5, 0, 'reviewer'), null, [round(2, 4, 'reviewer', 'codex-reviewer')]);
  assert.equal(ev.judgeable, false);
  assert.equal(ev.next, null);
  assert.equal(ev.suggestion, null);
  assert.equal(ev.none, 'no suggestion: the predicted step has not happened yet');
});

test('a pause is right when your answer came next; a converged review is right when nothing followed', () => {
  const pause = judge(pred(4, 0, 'waiting-on-yao'), pred(5, 7, 'author'), [answer(1, 6)]);
  assert.deepEqual(pause.suggestion, { mark: 'right', reason: null, text: 'right: the next event was your answer to Q1, 6 min later' });
  const done = judge(pred(7, 0, 'converged', { rounds: 3 }), null, [round(3, -1, 'reviewer', 'codex-reviewer')]);
  assert.equal(done.judgeable, true);
  assert.equal(done.suggestion?.mark, 'right');
  // A round after convergence leaves it to you.
  const more = judge(pred(7, 0, 'converged', { rounds: 3 }), null, [round(4, 30, 'author', 'claude-author')]);
  assert.equal(more.suggestion, null);
  assert.match(more.none!, /decide whether the exchange had really ended/);
});

test('only what falls before the next prediction counts, and a different agent in the role is left to you', () => {
  // Nothing between P1 and P2 (a relaunch changed the profile); a round after P2 belongs to P2.
  const ev = judge(pred(1, 0, 'author'), pred(2, 5, 'author', { reason: 'relaunched under another profile' }), [round(2, 9, 'author', 'claude-author')]);
  assert.equal(ev.next, null);
  assert.match(ev.none!, /^no suggestion: nothing happened in the exchange before the next prediction, P2, so it changed for another reason \(relaunched under another profile\)$/);
  const other = judge(pred(1, 0, 'reviewer'), pred(2, 5, 'author', { rounds: 2 }), [round(2, 4, 'reviewer', 'other-reviewer')]);
  assert.equal(other.suggestion, null);
  assert.match(other.none!, /the reviewer, but other-reviewer, not codex-reviewer/);
});

test('the handoff that carried the turn is shown; the text names role, agent, and profile', () => {
  const ev = judge(pred(1, 0, 'reviewer'), pred(2, 5, 'author', { rounds: 2 }), [round(2, 4, 'reviewer', 'codex-reviewer')], [
    { at: at(-1), label: 'H1', text: 'an earlier one' },
    { at: at(0), label: 'H2', text: 'Callboard sent H2 (first-review) to codex-reviewer (reviewer)' },
  ]);
  assert.equal(ev.carried?.label, 'H2');
  assert.equal(predictedText(pred(1, 0, 'reviewer')), 'codex-reviewer (reviewer, profile ~/.codex): because');
  assert.equal(predictedText(pred(1, 0, 'waiting-on-yao', { reason: 'Q3 is open' })), 'waiting on you: Q3 is open');
  assert.equal(laterBy(at(0), at(0.5)), '30s later');
  assert.equal(laterBy(at(0), at(180)), '3 h later');
});
