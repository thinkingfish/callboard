// Seeds that run with an author who fixes, keeps, or ignores the advisor's
// points (withAdvice in test/sim/scheduler.ts), so the advice invariant judges
// how long a question waits, how often points go back, and what counts as
// fixed. The other seeds' authors keep every point. test/cli-advice.test.ts
// holds the named cases; npm run sim -- --advice --seeds N explores more.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { configFor, runSim, withAdvice } from './sim/scheduler.ts';
import { judge } from './sim/seeds.ts';

// Few, to keep npm test short. Should a change to Callboard turn one into a run without its case, pick another.
const SEEDS = [
  { seed: 9, what: 'a fix in the code and the text, and the check of it', kinds: ['advice-points', 'advice-settled', 'sim:points-both'], looks: 2 },
  { seed: 105, what: 'points the author never answers', kinds: ['advice-points'], looks: 1 },
  { seed: 10, what: 'a wait that reaches its limit', kinds: [], looks: 1 },
];

for (const { seed, what, kinds, looks } of SEEDS) {
  test(`advice seed ${seed}, ${what}: every invariant holds after every event, and the task closes`, (t) => {
    const r = runSim(withAdvice(configFor(seed)));
    judge(t, r);
    if (r.failure) return;
    assert.equal(r.outcome, 'closed', r.why);
    for (const k of kinds) assert.ok(r.kinds[k], `no ${k}: ${JSON.stringify(r.kinds)}`);
    assert.equal(r.kinds['advisor-look'], looks);
    if (!kinds.length) assert.ok(r.log.some((x) => x.e.k === 'jump' && x.e.ms > 15 * 60_000), 'no wait past its limit');
    if (kinds.length === 1) assert.equal(r.kinds['advice-settled'], undefined, 'the author answered');
  });
}

test('advice changes nothing in the run a seed names: configFor draws none, and withAdvice leaves its other draws alone', () => {
  for (let seed = 1; seed <= 200; seed++) {
    const cfg = configFor(seed);
    assert.equal(cfg.advice, undefined, `seed ${seed}`);
    const { advice, prFlow, ...rest } = withAdvice(cfg);
    assert.ok(advice && prFlow, `seed ${seed}`);
    const { prFlow: _, ...was } = cfg;
    assert.deepEqual(rest, was);
  }
});
