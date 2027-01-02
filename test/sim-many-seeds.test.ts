// Seeds of several tasks in several workspaces (test/sim/many.ts), beside the
// named scenarios of sim-many.test.ts. Of seeds 1 to 300, these two are the
// shortest that close every task and guess at no name: a seed that guesses
// runs twice, which is too long for npm test.
// npm run sim -- --many --seeds N explores more.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { manyFor, withMany } from './sim/many.ts';
import { configFor, runSim } from './sim/scheduler.ts';
import { judge } from './sim/seeds.ts';

for (const seed of [4, 52]) {
  test(`seed ${seed} of several tasks: no workspace sees or ends another's work, each gets its turn, and every other invariant holds, after every event`, (t) => {
    judge(t, runSim(manyFor(seed)));
  });
}

test('the option for several tasks is drawn beside a run\'s configuration, and changes nothing of it', () => {
  const cfg = configFor(4);
  const before = JSON.stringify(cfg);
  const many = withMany(cfg);
  assert.equal(JSON.stringify(cfg), before);
  assert.equal(cfg.many, undefined);
  const { many: added, maxEvents, fairEvents, ...rest } = many;
  assert.ok(added && added.tasks.length >= 3 && added.workspaces.length >= 2 && maxEvents && fairEvents);
  for (const [k, v] of Object.entries(rest)) if (k in cfg && k !== 'closing') assert.deepEqual(v, cfg[k as keyof typeof cfg], k);
});
