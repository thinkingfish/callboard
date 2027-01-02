// A seed of several tasks in several workspaces (test/sim/many.ts), beside
// the named scenarios of sim-many.test.ts. It closes every task and guesses at
// no name: a seed that guesses runs twice, which is too long for npm test.
// npm run sim -- --many --seeds N explores more.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { manyFor, withMany } from './sim/many.ts';
import { configFor, runSim, withDrafts } from './sim/scheduler.ts';
import { judge } from './sim/seeds.ts';

test('seed 52 of several tasks: no workspace sees or ends another\'s work, each gets its turn, and every other invariant holds, after every event', (t) => {
  judge(t, runSim(manyFor(52)));
});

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

test('with drafts, each task draws its own developer, who now and then asks for a revision', () => {
  const drawn = Array.from({ length: 10 }, (_, i) => withMany(withDrafts(configFor(i + 1))).many!.tasks.map((x) => x.cfg)).flat();
  assert.ok(drawn.every((x) => x.drafts && x.prFlow && x.dev.revise !== undefined));
  assert.deepEqual([...new Set(drawn.map((x) => x.dev.revise))].sort(), [0, 0.1, 0.3]);
  assert.equal(withMany(configFor(1)).many!.tasks[0]!.cfg.dev.revise, undefined);
});
