// A seed that runs with main moving on, an author who rebases and now and then
// drops a commit as they do, more lost hooks, and a developer who, once the
// run is fair, does only what attention asks (withProgress in
// test/sim/progress.ts). Scenarios are in test/sim-progress.test.ts;
// npm run sim -- --progress --seeds N explores more.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { configFor, runSim } from './sim/scheduler.ts';
import { withProgress } from './sim/progress.ts';
import { judge } from './sim/seeds.ts';

// One, to keep npm test short: I574 stopped it, as the question waited for an author who had answered everything, and it
// fails as well when a point counts as fixed once its commit has gone. Should a change to Callboard turn it into a run
// without its case, pick another.
test('progress seed 8, a rebase that drops the fix between an answer to the advisor and the question: every invariant holds, and the task closes', (t) => {
  const r = runSim(withProgress(configFor(8)));
  judge(t, r);
  if (r.failure) return;
  assert.equal(r.outcome, 'closed', r.why);
  for (const k of ['sim:points-both', 'sim:rebase-dropped', 'advice-open']) assert.ok(r.kinds[k], `no ${k}: ${JSON.stringify(r.kinds)}`);
});

test('progress changes nothing in the run a seed names: configFor draws none of it', () => {
  for (let seed = 1; seed <= 200; seed++) {
    assert.equal(configFor(seed).progress, undefined, `seed ${seed}`);
    assert.deepEqual(withProgress(configFor(seed)), withProgress(configFor(seed)));
  }
});
