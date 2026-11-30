// The deterministic simulator in npm test: the real engine and CLI against a
// simulated runtime, harnesses, developer, clock, and gh (test/sim/). A run
// is the same run every time; the named scenarios reproduce what they name;
// and every regression the shrinker kept replays. test/sim-seeds.test.ts
// runs a fixed set of seeds; npm run sim -- --seeds N explores more.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { configFor, runSim } from './sim/scheduler.ts';
import { HANDOFF_RACE } from './sim/scenarios.ts';
import { REGRESSIONS, type Regression } from './sim/shrink.ts';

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

test('the handoff race: the reviewer replies before Callboard records the delivery, which is stamped after its Stop', () => {
  const r = runSim(HANDOFF_RACE.cfg, { replay: HANDOFF_RACE.log });
  assert.equal(r.failure, null, r.failure?.message);
  // The reviewer's whole turn happened inside the delivering pass, right after the Enter.
  assert.deepEqual(r.log.find((x) => x.e.k === 'tick')?.during, [[2, Array.from({ length: 4 }, () => ({ k: 'actor', who: 'reviewer' }))]]);
  assert.match(r.stuck ?? '', /claude-reviewer is idle at its prompt .* its last event is delivered-H1 at \S+, after the session's own Stop at \S+$/);
  const [, delivered, stop] = /delivered-H1 at (\S+), after the session's own Stop at (\S+)$/.exec(r.stuck!)!;
  assert.ok(stop! < delivered!, `the reviewer's Stop (${stop}) precedes Callboard's record of the delivery (${delivered})`);
  // The same every time.
  assert.deepEqual(runSim(HANDOFF_RACE.cfg, { replay: HANDOFF_RACE.log }).log, r.log);
});

test('the handoff race: the exchange goes on after the reviewer replied early', { todo: 'callboard.31 decides delivery by events in order' }, () => {
  const r = runSim(HANDOFF_RACE.cfg, { replay: HANDOFF_RACE.log });
  assert.equal(r.stuck, null);
  assert.equal(r.outcome, 'closed', r.why);
});

const regressions = (() => {
  try {
    return readdirSync(REGRESSIONS).filter((f) => f.endsWith('.json')).sort();
  } catch {
    return [];
  }
})();

for (const f of regressions) {
  const reg = JSON.parse(readFileSync(join(REGRESSIONS, f), 'utf8')) as Regression;
  test(`regression ${f}: ${reg.name}`, reg.todo ? { todo: reg.todo } : {}, () => {
    const r = runSim(reg.cfg, { replay: reg.log });
    assert.equal(r.failure, null, r.failure?.message);
  });
}
