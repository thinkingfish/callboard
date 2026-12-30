// The fixed simulator seeds that npm test runs (test/sim-seeds-*.test.ts):
// each runs one pair task from its start to its close, or as far as it gets,
// with invariants 1, 2, 3, and 6, and the advisor's memory and pool, checked
// after every event. npm run sim -- --seeds N explores more;
// test/sim-engine.test.ts holds the scenarios and regressions.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { configFor, runSim, type RunResult } from './scheduler.ts';
import { knownIssue } from './known.ts';

/**
 * Chosen so that together they cover both harnesses, the PR flow, and every
 * misbehavior: held, late, and lost hooks, a prompt left in the input box or
 * submitted late, the exit dialog, a crash, questions, a round without a
 * verdict, typed prompts and releases, and an unconfirmed launch. A seed
 * runs one after another with the rest of its group, in one file; the
 * groups, about even in time, run side by side.
 */
export const SEED_GROUPS: readonly (readonly number[])[] = [[11, 9], [30, 18], [4, 33, 7]];

/** Fails the test on an invariant violation; marks it todo for a known issue. */
export function judge(t: TestContext, r: RunResult): void {
  if (!r.failure) return;
  const k = knownIssue(r.failure.inv, r.failure.message);
  if (k) {
    t.todo(`known issue ${k.id}: ${k.what}`);
    t.diagnostic(r.failure.message.split('\n').slice(0, 2).join('\n'));
    return;
  }
  assert.fail(r.failure.message);
}

/** A test for each seed of a group. */
export function seedTests(group: number): void {
  for (const seed of SEED_GROUPS[group]!) {
    test(`seed ${seed}: invariants 1, 2, 3, and 6, and the advisor's memory and pool, hold after every event`, (t) => {
      judge(t, runSim(configFor(seed)));
    });
  }
}
