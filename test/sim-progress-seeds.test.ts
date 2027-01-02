// Seeds that run with main moving on, an author who rebases and now and then
// drops a commit as they do, more lost hooks, and a developer who, once the
// run is fair, does only what attention asks (withProgress in
// test/sim/progress.ts). Scenarios are in test/sim-progress.test.ts;
// npm run sim -- --progress --seeds N explores more.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { configFor, runSim } from './sim/scheduler.ts';
import { withProgress } from './sim/progress.ts';
import { judge } from './sim/seeds.ts';

// Few, to keep npm test short. Should a change to Callboard turn one into a run without its case, pick another.
const SEEDS = [
  // I574 stopped this one: the question waited for an author who had answered everything.
  { seed: 7, what: 'a rebase between an answer to the advisor and the question that counts its fix', kinds: ['sim:points-both', 'sim:rebase', 'advice-settled'], replay: true },
  { seed: 8, what: 'a rebase that drops the fix', kinds: ['sim:points-both', 'sim:rebase-dropped', 'advice-open'] },
];

for (const { seed, what, kinds, replay } of SEEDS) {
  test(`progress seed ${seed}, ${what}: every invariant holds, and the task closes`, (t) => {
    const r = runSim(withProgress(configFor(seed)));
    judge(t, r);
    if (r.failure) return;
    assert.equal(r.outcome, 'closed', r.why);
    for (const k of kinds) assert.ok(r.kinds[k], `no ${k}: ${JSON.stringify(r.kinds)}`);
    if (replay) assert.deepEqual(runSim(r.cfg, { replay: r.log }).log, r.log, 'the same run on replay');
  });
}

test('progress changes nothing in the run a seed names: configFor draws none of it', () => {
  for (let seed = 1; seed <= 200; seed++) {
    assert.equal(configFor(seed).progress, undefined, `seed ${seed}`);
    assert.deepEqual(withProgress(configFor(seed)), withProgress(configFor(seed)));
  }
});
