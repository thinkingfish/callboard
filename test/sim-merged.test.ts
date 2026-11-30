// mergedDecision, checked exhaustively over a model of a task's branch
// (deterministic simulation, step 1). Every sequence of commits, rounds, and
// submissions up to a bound, with or without a report, with the branch kept
// or deleted, and the local and origin base refs each absent or holding the
// branch up to some commit. An oracle computes the answer from the
// sequence's own order, apart from the rounds_before arithmetic the code uses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergedDecision, type RecordedWork } from '../src/core/merged.ts';

type Step = 'commit' | 'round' | 'submit';
const STEPS: readonly Step[] = ['commit', 'round', 'submit'];
const BOUND = 5;

/** Branch commit k (1 is the first on the branch). */
const commit = (k: number) => `b${k}`;
const index = (c: string) => Number(c.slice(1));

function* sequences(): Generator<Step[]> {
  const walk = function* (seq: Step[]): Generator<Step[]> {
    yield seq;
    if (seq.length < BOUND) for (const s of STEPS) yield* walk([...seq, s]);
  };
  yield* walk([]);
}

interface Model {
  head: number;
  work: RecordedWork;
  /** The commit of the last round or submission, in the order they happened. */
  newest: string | null;
}

/** What the database holds after the sequence: the latest round and submission, as mergedInto reads them. */
function model(seq: Step[], report: boolean): Model {
  let head = 1;
  let rounds = 0;
  let newest: string | null = null;
  const work: RecordedWork = { round: null, submission: null, report };
  for (const s of seq) {
    if (s === 'commit') head++;
    if (s === 'round') work.round = { n: ++rounds, commit: (newest = commit(head)) };
    if (s === 'submit') work.submission = { commit: (newest = commit(head)), roundsBefore: rounds };
  }
  return { head, work, newest };
}

/** A base ref: absent (null), or holding the branch's commits 1..k (0: none of them, as after a squash merge). */
type Base = number | null;

test('mergedDecision: merged exactly when the branch tip, or its newest recorded revision once the branch is gone, is in a base', (t) => {
  let checked = 0;
  for (const seq of sequences()) {
    for (const report of [false, true]) {
      const m = model(seq, report);
      for (const branch of [true, false]) {
        const bases: Base[] = [null, ...Array.from({ length: m.head + 1 }, (_, k) => k)];
        for (const local of bases) {
          for (const origin of bases) {
            const asked: string[] = [];
            const refs = {
              branchTip: () => (asked.push('branch'), branch ? commit(m.head) : null),
              has: (ref: string) => (asked.push(`has ${ref}`), (ref === 'refs/heads/main' ? local : origin) !== null),
              isAncestor: (c: string, ref: string) => {
                asked.push(`ancestor ${ref}`);
                const k = ref === 'refs/heads/main' ? local : origin;
                assert.notEqual(k, null, `asked about ${ref}, which does not exist`);
                return index(c) <= k!;
              },
            };
            const got = mergedDecision(m.work, 'main', refs);
            checked++;
            const what = `${seq.join(' ') || '(no events)'}; report ${report}; branch ${branch ? 'kept' : 'deleted'}; local ${local}; origin ${origin}`;
            const hasWork = seq.some((s) => s !== 'commit') || report;
            if (!hasWork) {
              // An empty branch is in its base from the start: never merged, and git is not asked.
              assert.equal(got, null, what);
              assert.deepEqual(asked, [], what);
              continue;
            }
            const tip = branch ? commit(m.head) : m.newest;
            const into = tip === null ? null
              : local !== null && index(tip) <= local ? 'merged into main'
                : origin !== null && index(tip) <= origin ? 'merged into origin/main'
                  : null;
            assert.equal(got, into, what);
          }
        }
      }
    }
  }
  t.diagnostic(`${checked} decisions checked`);
  assert.ok(checked > 10_000, `checked ${checked}`);
});
