// The deterministic simulator in npm test: the real engine and CLI against a
// simulated runtime, harnesses, developer, clock, and gh (test/sim/). A run
// is the same run every time. Seed 30 stays: of 50 seeds from 0 to 54 run
// on 2026-12-04, no other had every kind of event its run has (typed
// prompts, the PR flow, the advisor's standby, a session that left), and
// the nearest ran more events. This test has a file of its own,
// so its three runs go beside the rest. test/sim-scenarios.test.ts holds
// the named scenarios and the regressions; test/sim-seeds-*.test.ts run a
// fixed set of seeds; npm run sim -- --seeds N explores more.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { githubBudget, githubRead } from '../src/github.ts';
import { configFor, runSim } from './sim/scheduler.ts';
import { SimClock, enterWorld, gitIn, makePaths, openWorldDb, removePaths } from './sim/world.ts';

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

test("a wait for GitHub moves the run's clock as much however long it takes in real time", () => {
  const paths = makePaths();
  const clock = new SimClock();
  const leave = enterWorld(paths, clock);
  try {
    const db = openWorldDb();
    const moved = (seconds: string) => {
      const from = clock.t;
      githubBudget(db, () => githubRead({ file: 'sleep', args: [seconds] }));
      return clock.t - from;
    };
    const quick = moved('0');
    assert.equal(moved('0.6'), quick, 'every reading of the clock moves it, so a wait may not read it once a look');
    db.close();
  } finally {
    leave();
    removePaths(paths);
  }
});

test('git reaches no network from a run: a read of origin fails at once, whatever the network does', () => {
  const paths = makePaths();
  const leave = enterWorld(paths, new SimClock());
  try {
    assert.throws(() => gitIn(paths.repo, ['ls-remote', '--heads', 'origin']), /transport 'https' not allowed/);
  } finally {
    leave();
    removePaths(paths);
  }
});
