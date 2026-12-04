// The deterministic simulator in npm test: the real engine and CLI against a
// simulated runtime, harnesses, developer, clock, and gh (test/sim/). A run
// is the same run every time. Seed 30 stays: of the 50 seeds from 0 to 54
// run on 2026-12-04, none had every kind of event its run has (typed
// prompts, the PR flow, the advisor's standby, a session that left), and
// none of those near it ran fewer events. This test has a file of its own,
// so its three runs go beside the rest. test/sim-scenarios.test.ts holds
// the named scenarios and the regressions; test/sim-seeds-*.test.ts run a
// fixed set of seeds; npm run sim -- --seeds N explores more.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { configFor, runSim } from './sim/scheduler.ts';

test('a run is the same run every time: the same seed gives the same events and the same outcome', () => {
  const a = runSim(configFor(30));
  const b = runSim(configFor(30));
  assert.deepEqual(b.log, a.log);
  assert.equal(b.outcome, a.outcome);
  assert.deepEqual(b.kinds, a.kinds);
  // A replay of the log is that run again.
  const c = runSim(configFor(30), { replay: a.log });
  assert.deepEqual(c.log, a.log);
  assert.deepEqual(c.kinds, a.kinds);
});
