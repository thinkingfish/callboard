// A fixed set of simulator seeds in npm test (see test/sim/): each runs one
// pair task from its start to its close, or as far as it gets, with
// invariants 1, 2, 3, and 6, and the advisor's memory and pool, checked
// after every event. npm run sim -- --seeds N
// explores more; test/sim-engine.test.ts holds the scenarios and regressions.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { configFor, runSim, type RunResult } from './sim/scheduler.ts';
import { knownIssue } from './sim/known.ts';

/**
 * Chosen so that together they cover both harnesses, the PR flow, and every
 * misbehavior: held, late, and lost hooks, a prompt left in the input box or
 * submitted late, the exit dialog, a crash, questions, a round without a
 * verdict, typed prompts and releases, and an unconfirmed launch.
 */
const SEEDS = [4, 7, 9, 11, 18, 30, 33];

/** Fails the test on an invariant violation; marks it todo for a known issue. */
function judge(t: TestContext, r: RunResult): void {
  if (!r.failure) return;
  const k = knownIssue(r.failure.inv, r.failure.message);
  if (k) {
    t.todo(`known issue ${k.id}: ${k.what}`);
    t.diagnostic(r.failure.message.split('\n').slice(0, 2).join('\n'));
    return;
  }
  assert.fail(r.failure.message);
}

for (const seed of SEEDS) {
  test(`seed ${seed}: invariants 1, 2, 3, and 6, and the advisor's memory and pool, hold after every event`, (t) => {
    judge(t, runSim(configFor(seed)));
  });
}
