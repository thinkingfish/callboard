// The deterministic simulator in npm test (test/sim/): the named scenarios
// reproduce what they name (the publishing ones are sim-publish.test.ts's),
// and every regression the shrinker kept replays.
// test/sim-engine.test.ts checks that a run is the same run every time;
// test/sim-seeds-*.test.ts run a fixed set of seeds; npm run sim -- --seeds N
// explores more.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { configFor, runSim } from './sim/scheduler.ts';
import { HANDOFF_RACE } from './sim/scenarios.ts';
import { REGRESSIONS, type Regression } from './sim/shrink.ts';

test('the handoff race: the reviewer replies before Callboard records the delivery, and the exchange goes on', () => {
  const r = runSim(HANDOFF_RACE.cfg, { replay: HANDOFF_RACE.log });
  assert.equal(r.failure, null, r.failure?.message);
  // The interleaving happened: the reviewer's whole turn ran inside the delivering pass, right after the Enter.
  assert.deepEqual(r.log.find((x) => x.e.k === 'tick')?.during, [[2, Array.from({ length: 4 }, () => ({ k: 'actor', who: 'reviewer' }))]]);
  // Until callboard.31, Callboard's record of the delivery ordered after the reviewer's Stop, and held it working for good.
  assert.equal(r.stuck, null);
  assert.equal(r.outcome, 'closed', r.why);
  // The same every time.
  assert.deepEqual(runSim(HANDOFF_RACE.cfg, { replay: HANDOFF_RACE.log }).log, r.log);
});

test('a daily schedule beside the pair task: runs queue at due times while the exchange runs, skip while one is open, and their windows never skip or overlap', () => {
  const said: string[] = [];
  for (const seed of [3, 29]) {
    const cfg = { ...configFor(seed), schedule: true, maxEvents: 200, fairEvents: 300 };
    const r = runSim(cfg);
    assert.equal(r.failure, null, r.failure?.message);
    said.push(...[...r.notes.values()].flat().filter((n) => /schedule nightly/.test(n)));
    assert.deepEqual(runSim(cfg).log, r.log, 'the same run every time');
  }
  // The schedule did what the invariant judges: it queued runs, and skipped due times while one was open.
  assert.ok(said.some((n) => /queued demo\.\d+ for its run due/.test(n)), said.join('\n'));
  assert.ok(said.some((n) => /skipped the run due [\d-]+; demo\.\d+ is still open/.test(n)), said.join('\n'));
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
