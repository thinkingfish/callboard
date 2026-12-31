import { test } from 'node:test';
import assert from 'node:assert/strict';
import { currentExchangeStart, exchangeRounds, planVerdicts, predict, settleCarries, predictionKey, submitted, type Assigned } from '../src/core/predict.ts';
import type { Round } from '../src/core/thread.ts';
import { DEFAULT_MAX_ROUNDS } from '../src/core/prefs.ts';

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

test('the reviewer round with findings that reaches the cap holds', () => {
  const rounds: Round[] = [];
  for (let i = 1; i <= 9; i++) rounds.push(round(i, i % 2 === 1 ? 'reviewer' : 'author', i % 2 === 1 ? { verdict: 'findings' } : {}));
  const p = predict({ ...base, rounds, cap: 5 });
  assert.ok(p.next === 'waiting-on-yao' && p.why === 'round-cap');
  assert.match(p.reason, /^5 reviewer rounds without convergence \(cap 5\)$/);
  const four = predict({ ...base, rounds: rounds.slice(0, 7), cap: 5 });
  assert.equal(four.next, 'author');
});

test('without a cap from the caller, the cap is the default of review.max-rounds', () => {
  const rounds: Round[] = [];
  for (let i = 1; i <= 2 * DEFAULT_MAX_ROUNDS - 1; i++) rounds.push(round(i, i % 2 === 1 ? 'reviewer' : 'author', i % 2 === 1 ? { verdict: 'findings' } : {}));
  assert.equal(DEFAULT_MAX_ROUNDS, 10);
  assert.ok(predict({ ...base, rounds }).next === 'waiting-on-yao');
  assert.equal(predict({ ...base, rounds: rounds.slice(0, -2) }).next, 'author');
});

test('author round after convergence holds unless resubmitted', () => {
  const rounds = [round(1, 'reviewer', { verdict: 'converged' }), round(2, 'author')];
  const p = predict({ ...base, rounds });
  assert.ok(p.next === 'waiting-on-yao' && p.why === 'after-convergence');
  const p2 = predict({ ...base, rounds, submission: { id: 2, revision: 'r', commit: 'r', roundsBefore: 2 } });
  assert.ok(p2.next === 'reviewer' && p2.trigger === 'submission:2' && p2.submission?.id === 2);
});

test('the cap holds reviewer turns after the capped round, whatever the author does', () => {
  const rounds: Round[] = [];
  for (let i = 1; i <= 9; i++) rounds.push(round(i, i % 2 === 1 ? 'reviewer' : 'author', i % 2 === 1 ? { verdict: 'findings' } : {}));
  const submitted = predict({ ...base, rounds, submission: { id: 7, revision: 'r', commit: 'r', roundsBefore: 9 }, cap: 5 });
  assert.ok(submitted.next === 'waiting-on-yao' && submitted.why === 'round-cap', JSON.stringify(submitted));
  const replied = predict({ ...base, rounds: [...rounds, round(10, 'author', { repliesTo: 9 })], cap: 5 });
  assert.ok(replied.next === 'waiting-on-yao' && replied.why === 'round-cap', JSON.stringify(replied));
  const raised = predict({ ...base, rounds: [...rounds, round(10, 'author', { repliesTo: 9 })], cap: 6 });
  assert.equal(raised.next, 'reviewer');
  // Convergence starts the count again.
  const after = [round(1, 'reviewer', { verdict: 'converged' }), ...rounds.map((r) => ({ ...r, n: r.n + 1, commit: `c${r.n + 1}` })).slice(0, 7)];
  assert.equal(predict({ ...base, rounds: after, cap: 5 }).next, 'author');
});

test('a submission of a new commit after an author round gets its own trigger; the same commit stays with the round', () => {
  const rounds = [round(1, 'author', { commit: 'A' })];
  const newer = predict({ ...base, rounds, submission: { id: 4, revision: 'B', commit: 'B', roundsBefore: 1 } });
  assert.ok(newer.next === 'reviewer' && newer.trigger === 'submission:4' && newer.kind === 'first-review' && newer.submission?.commit === 'B');
  const same = predict({ ...base, rounds, submission: { id: 4, revision: 'A', commit: 'A', roundsBefore: 1 } });
  assert.ok(same.next === 'reviewer' && same.trigger === 'round:1' && same.submission?.id === 4);
});

test("the first review's submission still counts after an author round on its commit, and not after one on another", () => {
  const sub = { id: 4, revision: 'A', commit: 'A', roundsBefore: 0 };
  const same = predict({ ...base, rounds: [round(1, 'author', { commit: 'A' })], submission: sub });
  assert.ok(same.next === 'reviewer' && same.kind === 'first-review' && same.trigger === 'round:1' && same.round?.n === 1, JSON.stringify(same));
  assert.equal(same.next === 'reviewer' && same.submission?.id, 4);
  const other = predict({ ...base, rounds: [round(1, 'author', { commit: 'B' })], submission: sub });
  assert.ok(other.next === 'reviewer' && other.trigger === 'round:1' && other.submission === null, JSON.stringify(other));
  // The latest submission says what is to be reviewed: the round is on the one it replaced.
  const replaced = predict({ ...base, rounds: [round(1, 'author', { commit: 'A' })], submission: null, submissions: [sub, { id: 5, revision: 'B', commit: 'B', roundsBefore: 0 }] });
  assert.ok(replaced.next === 'reviewer' && replaced.submission === null, JSON.stringify(replaced));
});

test('a submission no review has covered still counts after an author round on its commit, though an earlier round converged', () => {
  const change = { id: 1, revision: 'A', commit: 'A', roundsBefore: 0 };
  const next = { id: 2, revision: 'B', commit: 'B', roundsBefore: 1 };
  const converged = round(1, 'reviewer', { verdict: 'converged', commit: 'A' });
  const after = (first: typeof change & { plan?: boolean }, commit: string, ...more: Round[]) =>
    predict({ ...base, rounds: [converged, round(2, 'author', { commit }), ...more], submission: next, submissions: [first, next] });
  const built = after({ ...change, plan: true }, 'B');
  assert.ok(built.next === 'reviewer' && built.kind === 'first-review' && built.trigger === 'round:2' && built.submission === next && built.implementsPlan, JSON.stringify(built));
  const reopened = after(change, 'B');
  assert.ok(reopened.next === 'reviewer' && reopened.kind === 're-review' && reopened.trigger === 'round:2' && reopened.submission === next, JSON.stringify(reopened));
  assert.deepEqual(reopened.covers, [next]);
  assert.equal(after(change, 'B', round(3, 'reviewer', { verdict: 'converged', commit: 'B' })).next, 'converged');
  // Nothing new submitted: the round is on a commit nobody submitted, or the submission was reviewed.
  const held = [after(change, 'C'), after(change, 'B', round(3, 'reviewer', { verdict: 'converged', commit: 'B' }), round(4, 'author', { commit: 'B' }))];
  for (const p of held) assert.ok(p.next === 'waiting-on-yao' && p.why === 'after-convergence', JSON.stringify(p));
});

test('a converged round signed after the branch moved asks the reviewer to catch up', () => {
  const sub = { id: 1, revision: 'A', commit: 'A', roundsBefore: 0 };
  const moved = predict({ ...base, rounds: [round(1, 'reviewer', { verdict: 'converged', commit: 'B' })], submission: sub });
  assert.ok(moved.next === 'reviewer' && moved.kind === 'catch-up' && moved.trigger === 'round:1:catch-up' && moved.reviewed === 'A', JSON.stringify(moved));
  assert.equal(predict({ ...base, rounds: [round(1, 'reviewer', { verdict: 'converged', commit: 'A' })], submission: sub }).next, 'converged');
  // After the catch-up round at the same tip, the exchange converges.
  const caught = predict({ ...base, rounds: [round(1, 'reviewer', { verdict: 'converged', commit: 'B' }), round(2, 'reviewer', { verdict: 'converged', commit: 'B' })], submission: sub });
  assert.equal(caught.next, 'converged');
  // An author round then a converged review of a later tip also needs catching up.
  const later = predict({ ...base, rounds: [round(1, 'reviewer', { verdict: 'findings', commit: 'A' }), round(2, 'author', { commit: 'B' }), round(3, 'reviewer', { verdict: 'converged', commit: 'C' })] });
  assert.ok(later.next === 'reviewer' && later.kind === 'catch-up' && later.reviewed === 'B');
});

test('a round stamped with the commit it reviewed, signed after the branch moved, asks for a catch-up from that commit to the tip', () => {
  // callboard.114: handed A (the journal close); the author merged main as B during the review; the round names A.
  const sub = { id: 1, revision: 'A', commit: 'A', roundsBefore: 0 };
  const named = round(1, 'reviewer', { verdict: 'converged', commit: 'A', tip: 'B' });
  const p = predict({ ...base, rounds: [named], submission: sub });
  assert.ok(p.next === 'reviewer' && p.kind === 'catch-up' && p.trigger === 'round:1:catch-up' && p.reviewed === 'A' && p.round === named, JSON.stringify(p));
  assert.equal(p.reason, 'reviewer round 1 converged on A, but the branch was at B when it was signed; the newer commits need review');
  // The catch-up round names the tip it reviewed: accepted.
  const caught = predict({ ...base, rounds: [named, round(2, 'reviewer', { verdict: 'converged', commit: 'B', tip: 'B' })], submission: sub });
  assert.ok(caught.next === 'converged' && caught.round.n === 2, JSON.stringify(caught));
  // A round that names the tip is accepted as it stands.
  assert.equal(predict({ ...base, rounds: [round(1, 'reviewer', { verdict: 'converged', commit: 'A', tip: 'A' })], submission: sub }).next, 'converged');
});

test('a round that names the commit it reviewed is taken at its word over the commit first handed', () => {
  // A is handed; B is submitted while the reviewer works; the reviewer reviews B and names it.
  const subs = [{ id: 1, revision: 'A', commit: 'A', roundsBefore: 0 }, { id: 2, revision: 'B', commit: 'B', roundsBefore: 0 }];
  const p = predict({ ...base, rounds: [round(1, 'reviewer', { verdict: 'converged', commit: 'B', tip: 'B' })], submission: subs[1]!, submissions: subs });
  assert.equal(p.next, 'converged', JSON.stringify(p));
  // A catch-up asked by a named round hands its tip: the next round that names that tip is accepted.
  const r = [round(1, 'reviewer', { verdict: 'converged', commit: 'A', tip: 'B' }), round(2, 'reviewer', { verdict: 'converged', commit: 'B' })];
  assert.equal(predict({ ...base, rounds: r, submission: subs[0]!, submissions: subs.slice(0, 1) }).next, 'converged');
});

test('missing reviewer assignment holds', () => {
  const p = predict({ ...base, reviewer: null, rounds: [], submission: { id: 1, revision: 'r', commit: 'r', roundsBefore: 0 } });
  assert.ok(p.next === 'waiting-on-yao' && p.why === 'missing-role');
});

test('a newer submission during a review does not hide the commits after the first one handed', () => {
  // A is submitted and handed; B is submitted while the reviewer works; the round is stamped B.
  const subs = [{ id: 1, revision: 'A', commit: 'A', roundsBefore: 0 }, { id: 2, revision: 'B', commit: 'B', roundsBefore: 0 }];
  const p = predict({ ...base, rounds: [round(1, 'reviewer', { verdict: 'converged', commit: 'B' })], submission: subs[1]!, submissions: subs });
  assert.ok(p.next === 'reviewer' && p.kind === 'catch-up' && p.reviewed === 'A', JSON.stringify(p));
  // The catch-up round signed at B is accepted.
  const done = predict({ ...base, rounds: [round(1, 'reviewer', { verdict: 'converged', commit: 'B' }), round(2, 'reviewer', { verdict: 'converged', commit: 'B' })], submission: subs[1]!, submissions: subs });
  assert.equal(done.next, 'converged');
});

test('catch-up rounds count toward the cap until a convergence is accepted', () => {
  const sub = { id: 1, revision: 'A', commit: 'A', roundsBefore: 0 };
  const rounds: Round[] = [];
  for (let i = 1; i <= 6; i++) rounds.push(round(i, 'reviewer', { verdict: 'converged', commit: `t${i}` }));
  const p = predict({ ...base, rounds, submission: sub, submissions: [sub], cap: 5 });
  assert.ok(p.next === 'waiting-on-yao' && p.why === 'round-cap', JSON.stringify(p));
  assert.equal(predict({ ...base, rounds: rounds.slice(0, 4), submission: sub, submissions: [sub], cap: 5 }).next, 'reviewer');
  // An accepted convergence resets the count: a converged round at an unchanged tip.
  const settled = [...rounds.slice(0, 4), round(5, 'reviewer', { verdict: 'converged', commit: 't4' })];
  assert.equal(predict({ ...base, rounds: settled, submission: sub, submissions: [sub], cap: 5 }).next, 'converged');
});

test('an author round hands its commit to the reviewer before any later submission', () => {
  // Findings; author replies at A (the re-review prompt names A); B is submitted while the reviewer works.
  const rounds = [round(1, 'reviewer', { verdict: 'findings', commit: 'R' }), round(2, 'author', { commit: 'A', repliesTo: 1 }), round(3, 'reviewer', { verdict: 'converged', commit: 'B' })];
  const sub = { id: 1, revision: 'B', commit: 'B', roundsBefore: 2 };
  const p = predict({ ...base, rounds, submission: sub, submissions: [sub] });
  assert.ok(p.next === 'reviewer' && p.kind === 'catch-up' && p.reviewed === 'A', JSON.stringify(p));
  // After an accepted convergence, an author round hands nothing; the submission does.
  const after = [round(1, 'reviewer', { verdict: 'converged', commit: 'R' }), round(2, 'author', { commit: 'A' }), round(3, 'reviewer', { verdict: 'converged', commit: 'B' })];
  assert.equal(predict({ ...base, rounds: after, submission: sub, submissions: [sub] }).next, 'converged');
});

test('an exchange starts after the convergence the task reopened from, and a catch-up stays in it', () => {
  const subs = [{ id: 1, revision: 'c0', commit: 'c0', roundsBefore: 0 }, { id: 2, revision: 'c3', commit: 'c3', roundsBefore: 3 }];
  const r = [
    round(1, 'reviewer', { verdict: 'findings', commit: 'c0' }),
    round(2, 'author'),
    round(3, 'reviewer', { verdict: 'converged', commit: 'c2' }),
    round(4, 'reviewer', { verdict: 'findings', commit: 'c3' }),
    round(5, 'author'),
    round(6, 'reviewer', { verdict: 'converged', commit: 'c5' }),
  ];
  assert.deepEqual(exchangeRounds(r, subs, r[2]!).map((x) => x.n), [1, 2, 3]);
  assert.deepEqual(exchangeRounds(r, subs, r[5]!).map((x) => x.n), [4, 5, 6]);
  // Round 3 converged on c2 while the branch was at c9: not accepted, so the catch-up in round 4 is the same exchange.
  const c = [r[0]!, r[1]!, round(3, 'reviewer', { verdict: 'converged', commit: 'c9' }), round(4, 'reviewer', { verdict: 'converged', commit: 'c9' })];
  assert.deepEqual(exchangeRounds(c, subs.slice(0, 1), c[3]!).map((x) => x.n), [1, 2, 3, 4]);
});

test('a task with no roles and nothing on it is queued: no turn and no hold', () => {
  const p = predict({ ...base, author: null, reviewer: null, rounds: [] });
  assert.deepEqual([p.next, predictionKey(p)], ['queued', 'queued']);
  // Whatever the caller says about sessions: none can have started without a role.
  assert.equal(predict({ ...base, author: null, reviewer: null, rounds: [], started: false }).next, 'queued');
});

test('a task whose roles are planned and whose sessions have not started is planned, not working', () => {
  const p = predict({ ...base, rounds: [], started: false });
  assert.deepEqual([p.next, predictionKey(p)], ['planned', 'planned']);
  // One role planned alone is still planned: nothing has started.
  assert.equal(predict({ ...base, reviewer: null, rounds: [], started: false }).next, 'planned');
  // Once a session has started, the author is working.
  const started = predict({ ...base, rounds: [], started: true });
  assert.ok(started.next === 'author' && started.trigger === null);
});

test('a task that has started and lacks a role it needs still holds', () => {
  const sub = { id: 1, revision: 'r', commit: 'r', roundsBefore: 0 };
  // A submission with no reviewer, even with no participant left at all.
  for (const author of [base.author, null]) {
    const p = predict({ ...base, author, reviewer: null, rounds: [], submission: sub, started: false });
    assert.ok(p.next === 'waiting-on-yao' && p.why === 'missing-role', JSON.stringify(p));
  }
  // An author round that needs a reviewer nobody planned.
  const r = predict({ ...base, reviewer: null, rounds: [round(1, 'author')], started: false });
  assert.ok(r.next === 'waiting-on-yao' && r.why === 'missing-role');
  // The reviewer started, the author was never planned.
  const a = predict({ ...base, author: null, rounds: [], started: true });
  assert.ok(a.next === 'waiting-on-yao' && a.why === 'missing-role');
});

test('a reason names the submitted commit, with the revision as typed when it was not that commit', () => {
  const sha = '3f2a9c1e07b5d4c3a2f1e0d9c8b7a6f5e4d3c2b1';
  const sub = (revision: string) => ({ id: 1, revision, commit: sha, roundsBefore: 0 });
  assert.equal(submitted(sub('HEAD')), '3f2a9c1e07 (HEAD)');
  assert.equal(submitted(sub('feat/demo')), '3f2a9c1e07 (feat/demo)');
  assert.equal(submitted(sub(sha)), '3f2a9c1e07');
  assert.equal(submitted(sub('3F2A9C1')), '3f2a9c1e07');
  const p = predict({ ...base, rounds: [], submission: sub('HEAD') });
  assert.equal(p.reason, 'author submitted 3f2a9c1e07 (HEAD) for review');
  const after = predict({ ...base, rounds: [round(1, 'reviewer', { verdict: 'findings' }), round(2, 'author')], submission: { ...sub('HEAD'), roundsBefore: 2 } });
  assert.equal(after.reason, 'author submitted 3f2a9c1e07 (HEAD) for review after round 2');
});

// ---------------------------------------------------------------- plans (submit --plan)

const planned = { id: 1, revision: 'A', commit: 'A', roundsBefore: 0, plan: true };

test('a review that converges on a plan is the author\'s turn to implement it', () => {
  const r1 = round(1, 'reviewer', { verdict: 'converged', commit: 'A' });
  const p = predict({ ...base, rounds: [r1], submission: planned });
  assert.ok(p.next === 'author' && p.kind === 'implement' && p.trigger === 'round:1:implement' && p.round === r1, JSON.stringify(p));
  assert.equal(p.reason, 'reviewer round 1 converged on the plan at A; the author implements it');
  assert.equal(predict({ ...base, rounds: [r1], submission: { ...planned, plan: false } }).next, 'converged');
});

test('an answer to findings on a plan is still the plan', () => {
  const rounds = [round(1, 'reviewer', { verdict: 'findings', commit: 'A' }), round(2, 'author', { commit: 'B', repliesTo: 1 }), round(3, 'reviewer', { verdict: 'converged', commit: 'B' })];
  const p = predict({ ...base, rounds, submission: planned });
  assert.ok(p.next === 'author' && p.kind === 'implement' && p.trigger === 'round:3:implement', JSON.stringify(p));
});

test('the implementation of a converged plan gets a first review with its submission, and then converges as a change', () => {
  const built = { id: 2, revision: 'B', commit: 'B', roundsBefore: 1 };
  const r1 = round(1, 'reviewer', { verdict: 'converged', commit: 'A' });
  const subs = { submission: built, submissions: [planned, built] };
  const p = predict({ ...base, ...subs, rounds: [r1] });
  assert.ok(p.next === 'reviewer' && p.kind === 'first-review' && p.submission === built, JSON.stringify(p));
  const again = predict({ ...base, ...subs, rounds: [r1, round(2, 'reviewer', { verdict: 'findings', commit: 'B' }), round(3, 'author', { commit: 'C' })] });
  assert.ok(again.next === 'reviewer' && again.kind === 're-review', JSON.stringify(again));
  assert.equal(predict({ ...base, ...subs, rounds: [r1, round(2, 'reviewer', { verdict: 'converged', commit: 'B' })] }).next, 'converged');
});

test('a catch-up names the submission made during the review, and none when only commits came', () => {
  const built = { id: 2, revision: 'B', commit: 'B', roundsBefore: 0 };
  const r1 = round(1, 'reviewer', { verdict: 'converged', commit: 'A', tip: 'B' });
  const p = predict({ ...base, rounds: [r1], submission: built, submissions: [planned, built] });
  assert.ok(p.next === 'reviewer' && p.kind === 'catch-up' && p.reviewed === 'A', JSON.stringify(p));
  assert.deepEqual(p.covers, [built]);
  const done = predict({ ...base, rounds: [r1, round(2, 'reviewer', { verdict: 'converged', commit: 'B', tip: 'B' })], submission: built, submissions: [planned, built] });
  assert.equal(done.next, 'converged', 'the implementation was submitted before the plan converged, so there is nothing left to implement');
  const commits = predict({ ...base, rounds: [r1], submission: planned });
  assert.ok(commits.next === 'reviewer' && commits.kind === 'catch-up', JSON.stringify(commits));
  assert.deepEqual(commits.covers, []);
});

test('a submission that says the author round\'s commit is no longer only a plan gets its own trigger, and keeps it', () => {
  const rounds = [round(1, 'reviewer', { verdict: 'findings', commit: 'A' }), round(2, 'author', { commit: 'B', repliesTo: 1 })];
  const same = (id: number, plan: boolean) => ({ id, revision: 'B', commit: 'B', roundsBefore: 2, plan });
  const triggers = (...later: ReturnType<typeof same>[]) => {
    const p = predict({ ...base, rounds, submission: later.at(-1)!, submissions: [planned, ...later] });
    return p.next === 'reviewer' ? p.trigger : p.next;
  };
  assert.equal(triggers(same(2, true)), 'round:2', 'still the plan');
  assert.equal(triggers(same(2, false)), 'submission:2');
  assert.equal(triggers(same(2, false), same(3, false)), 'submission:3');
  assert.equal(triggers(same(2, false), same(3, true)), 'submission:3', 'never back to the round\'s');
});

test('planVerdicts: a convergence at the implementation\'s commit is the plan\'s only when the last request sent before it was', () => {
  const built = { id: 2, revision: 'A', commit: 'A', roundsBefore: 0 };
  const converged = { ...round(1, 'reviewer', { verdict: 'converged', commit: 'A' }), seenAt: '2026-01-01T00:10:00.000Z' };
  const asked = (trigger: string, minute: string, commit = 'A') => ({ trigger, commit, at: `2026-01-01T00:${minute}:00.000Z` });
  const moved = (r: typeof converged, ...sent: ReturnType<typeof asked>[]) => [...planVerdicts([r], [planned, built], sent)];
  assert.deepEqual(moved(converged, asked('submission:1', '01')), [[2, 0]]);
  assert.deepEqual(moved(converged, asked('submission:1', '01'), asked('submission:2', '12')), [[2, 0]], 'the second went after the verdict');
  assert.deepEqual(moved(converged, asked('submission:1', '01'), asked('submission:2', '05')), [], 'the reviewer was told');
  assert.deepEqual(moved(converged), [], 'nothing sent: delivery is off');
  assert.deepEqual(moved(converged, asked('submission:1', '01', 'Z')), [], 'the request was of another commit');
  assert.deepEqual(moved({ ...converged, verdict: 'findings' }, asked('submission:1', '01')), [], 'the author answers findings first');
  // A verdict after that one is the implementation's: the task is not reviewed for ever.
  assert.deepEqual([...planVerdicts([converged, { ...converged, n: 2 }], [planned, built], [asked('submission:1', '01')])], [[2, 0]]);
});

test('a review request covers every submission no reviewer round has covered, oldest first', () => {
  const sub = (id: number, commit: string, roundsBefore: number) => ({ id, revision: commit, commit, roundsBefore });
  const covers = (submissions: ReturnType<typeof sub>[], rounds: Round[]) => {
    const p = predict({ ...base, rounds, submission: submissions.at(-1)!, submissions });
    assert.ok(p.next === 'reviewer', JSON.stringify(p));
    return p.covers?.map((s) => s.id);
  };
  const found = (n: number, commit: string, tip?: string) => round(n, 'reviewer', { verdict: 'findings', commit, tip });
  const [a, b, late] = [sub(1, 'A', 0), sub(2, 'B', 0), sub(2, 'B', 1)];
  assert.deepEqual(covers([a, b], []), [1, 2], 'both before any review');
  assert.deepEqual(covers([a, b], [found(1, 'A', 'B'), round(2, 'author', { commit: 'C' })]), [2], 'the second came during the review of the first');
  assert.deepEqual(covers([a, b], [found(1, 'B', 'B'), round(2, 'author', { commit: 'C' })]), [], 'the round names the second');
  assert.deepEqual(covers([a, late], [found(1, 'A'), round(2, 'author', { commit: 'B' })]), [2], 'made before the author\'s round');
  assert.deepEqual(covers([a, late], [found(1, 'A'), round(2, 'author', { commit: 'B' }), found(3, 'B', 'B'), round(4, 'author', { commit: 'C' })]), [], 'and covered by the round after it');
  // A round that names no commit covers for certain only the earliest it could have been handed.
  assert.deepEqual(covers([a, b], [found(1, 'B'), round(2, 'author', { commit: 'C' })]), [2]);
  // After an accepted convergence, only what is submitted later.
  assert.deepEqual(covers([a, sub(2, 'B', 1)], [round(1, 'reviewer', { verdict: 'converged', commit: 'A' })]), [2]);
});

test('an open question holds the turn to implement a plan', () => {
  const p = predict({ ...base, rounds: [round(1, 'reviewer', { verdict: 'converged', commit: 'A' })], submission: planned, openQuestions: [{ id: 4, text: 'which?' }] });
  assert.ok(p.next === 'waiting-on-yao' && p.why === 'question');
});

// ---- a convergence that carries over to a commit Callboard checked itself (src/carry.ts)

const journal = (id: number, commit: string, from: string, roundsBefore: number, onRound: number) =>
  ({ id, revision: commit, commit, roundsBefore, carry: { kind: 'journal' as const, round: onRound, from } });
const plain = (id: number, commit: string, roundsBefore: number) => ({ id, revision: commit, commit, roundsBefore });
const first = plain(1, 'c1', 0);
const done = round(1, 'reviewer', { verdict: 'converged' });

test('a carried submission keeps the convergence of the last round, which then stands on its commit', () => {
  const s2 = journal(2, 'k1', 'c1', 1, 1);
  const p = predict({ ...base, rounds: [done], submission: s2, submissions: [first, s2] });
  assert.ok(p.next === 'converged' && p.round.n === 1 && p.commit === 'k1', JSON.stringify(p));
  assert.deepEqual(p.next === 'converged' && p.carried.map((s) => s.id), [2]);
  assert.match(p.reason, /reviewer round 1 has verdict converged; the journal close k1 was checked by Callboard, not by a reviewer/);
  assert.equal(predictionKey(p), 'converged|1|S2');
  const s3 = { ...journal(3, 'k2', 'k1', 1, 1), carry: { kind: 'notes' as const, round: 1, from: 'k1' } };
  const both = predict({ ...base, rounds: [done], submission: s3, submissions: [first, s2, s3] });
  assert.ok(both.next === 'converged' && both.commit === 'k2' && both.carried.length === 2);
  const none = predict({ ...base, rounds: [done], submission: first });
  assert.ok(none.next === 'converged' && none.commit === 'c1' && none.carried.length === 0);
  assert.equal(predictionKey(none), 'converged|1');
});

test('a carry on another round, on a round that did not converge, or whose parent is not the commit that stands is reviewed as an ordinary submission', () => {
  const reviewed = (rounds: Round[], subs: Parameters<typeof predict>[0]['submissions'] & {}) => {
    const p = predict({ ...base, rounds, submission: subs.at(-1)!, submissions: subs });
    assert.ok(p.next === 'reviewer' && p.trigger === `submission:${subs.at(-1)!.id}`, JSON.stringify(p));
  };
  reviewed([done], [first, journal(2, 'k1', 'other', 1, 1)]);
  reviewed([done], [first, journal(2, 'k1', 'c1', 1, 9)]);
  reviewed([round(1, 'reviewer', { verdict: 'findings' })], [first, journal(2, 'k1', 'c1', 1, 1)]);
  reviewed([done, round(2, 'reviewer', { verdict: 'converged' })], [first, journal(2, 'k1', 'c1', 2, 1)]);
  reviewed([done], [first, plain(2, 'x', 1), journal(3, 'k1', 'c1', 1, 1)]);
  reviewed([done], [{ ...first, plan: true }, journal(2, 'k1', 'c1', 1, 1)]);
  reviewed([done], [first, journal(2, 'k1', 'c1', 1, 1), plain(3, 'k2', 1)]);
});

test('the round cap, the catch-up rule, and the exchange are as if a carried submission were not there', () => {
  // Round 2 reviewed S3 (the bridge names no commit): S2, carried before it, is not what the reviewer was handed.
  const s2 = journal(2, 'k1', 'c1', 1, 1);
  const s3 = plain(3, 'c2', 1);
  const again = predict({ ...base, rounds: [done, round(2, 'reviewer', { verdict: 'converged' })], submission: s3, submissions: [first, s2, s3] });
  assert.ok(again.next === 'converged' && again.commit === 'c2', JSON.stringify(again));
  const capped = predict({ ...base, rounds: [done], submission: s2, submissions: [first, s2], cap: 1 });
  assert.equal(capped.next, 'converged');
  const { ordinary } = settleCarries([done], [first, s2]);
  assert.deepEqual(ordinary, [first]);
  assert.equal(currentExchangeStart([done], ordinary), 0);
});
