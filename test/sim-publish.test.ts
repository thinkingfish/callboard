// The simulator's publishing scenarios (test/sim/scenarios.ts): what reaches
// origin when the branch holds a private name, and when a convergence waits
// for a catch-up review after the PR opened, with a question open when the
// catch-up converges. The publish invariant
// (test/sim/invariants.ts), checked after every event, judges each push; a
// file of their own, so they run beside sim-scenarios.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runSim } from './sim/scheduler.ts';
import { catchUpAfterPr, DRAFT_TO_READY, journalClose, PRIVATE_NAME } from './sim/scenarios.ts';

test('the private-name hold: a draft holding a name marked private never reaches a public origin; its rewrite does', () => {
  const r = runSim(PRIVATE_NAME.cfg, { replay: PRIVATE_NAME.log });
  // The publish invariant, checked after every event, is what says the name never reached origin.
  assert.equal(r.failure, null, r.failure?.message);
  assert.equal(r.outcome, 'closed', r.why);
  // Callboard found the name in the first submission and held the push; the author's rewrite was submitted, converged, and pushed.
  assert.equal(r.kinds['private-name'], 1);
  assert.equal(r.kinds['submission'], 2);
  assert.ok((r.kinds['publish'] ?? 0) >= 1, JSON.stringify(r.kinds));
});

test('from draft to ready: the converged commit opens a draft before the approval, which sets the text and marks it ready', () => {
  const r = runSim(DRAFT_TO_READY.cfg, { replay: DRAFT_TO_READY.log });
  assert.equal(r.failure, null, r.failure?.message);
  assert.equal(r.outcome, 'closed', r.why);
  const notes = [...r.notes].sort(([a], [b]) => a - b).flatMap(([, ls]) => ls);
  const at = (re: RegExp) => notes.findIndex((l) => re.test(l));
  const order = [at(/opened draft PR #1/), at(/callboard answer Q\d+ --approve/), at(/PR #1 carries the body/), at(/PR #1 marked ready for review/), at(/PR #1 of demo\.1 merged/)];
  assert.ok(order.every((n, i) => n >= 0 && (i === 0 || n > order[i - 1]!)), `${order.join(' ')}\n${notes.join('\n')}`);
});

test('a convergence on a commit the author replaced, after the PR opened, is not pushed; the catch-up review\'s is, with a question open', () => {
  const sc = catchUpAfterPr();
  const r = runSim(sc.cfg, { replay: sc.log });
  // The publish invariant, checked after every event, is what says nothing unaccepted reached origin.
  assert.equal(r.failure, null, r.failure?.message);
  assert.equal(r.outcome, 'closed', r.why);
  const notes = [...r.notes].sort(([a], [b]) => a - b).flatMap(([, ls]) => ls);
  // The interval happened: the reviewer converged on X while Y waited for review.
  const waiting = notes.findIndex((l) => /converged on [0-9a-f]+, but the branch was at [0-9a-f]+ when it was signed; the newer commits need review/.test(l));
  assert.ok(waiting >= 0, notes.join('\n'));
  // The PR's first commit, then nothing until the catch-up review converged, then that.
  const pushes = notes.map((l, i) => [i, /pushed ([0-9a-f]+) to origin/.exec(l)?.[1]] as const).filter(([, c]) => c);
  assert.equal(pushes.length, 2, notes.join('\n'));
  assert.ok(pushes[0]![0] < waiting && pushes[1]![0] > waiting);
  // The author's question opened before the catch-up converged and was answered after its push: it held the turn, not the push.
  const opened = notes.findIndex((l) => /question Q2 opened/.test(l));
  const answered = notes.findIndex((l) => /callboard answer Q2 /.test(l));
  assert.ok(waiting < opened && opened < pushes[1]![0] && pushes[1]![0] < answered, notes.join('\n'));
});

for (const text of [0, 1] as const) {
  const sc = journalClose(text);
  test(sc.name, () => {
    const r = runSim(sc.cfg, { replay: sc.log });
    assert.equal(r.failure, null, r.failure?.message);
    assert.equal(r.outcome, 'closed', r.why);
    assert.equal(r.kinds['submission'], 2, JSON.stringify(r.kinds));
    assert.equal(r.kinds['convergence-carried'] ?? 0, text ? 0 : 1);
    assert.equal(r.kinds['convergence-not-carried'] ?? 0, text ? 1 : 0);
  });
}
