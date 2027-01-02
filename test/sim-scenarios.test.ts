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
import { one } from '../src/store.ts';
import { Drive } from './sim/drive.ts';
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

test('a catch-up review that was typed and never submitted is not taken as received: the round it is about is the reviewer\'s own', (t) => {
  const d = new Drive(t);
  const reviewing = () => !!one(d.w.db, "SELECT 1 FROM handoffs WHERE kind = 'first-review' AND status = 'sent'") && d.w.actorOf('reviewer')!.busy;
  d.until('the reviewer to be asked', reviewing);
  d.do({ k: 'actor', who: 'reviewer' });
  d.do({ k: 'actor', who: 'reviewer' }); // It has checked out the submitted commit.
  d.w.git(d.w.actorOf('author')!.cwd, ['commit', '-q', '--allow-empty', '-m', 'One more']);
  d.finishTurn('reviewer');
  d.w.actorOf('reviewer')!.mis.unsubmitted = 1; // The next Enter only breaks the line.
  const asked = () => one<{ status: string; received_at: string | null; receipt: string | null }>(d.w.db, "SELECT status, received_at, receipt FROM handoffs WHERE kind = 'catch-up'");
  for (let i = 0; i < 4 && asked()?.status !== 'sent'; i++) d.tick();
  assert.equal(asked()?.status, 'sent');
  d.tick();
  assert.equal(asked()!.receipt, null);
  assert.equal(one(d.w.db, "SELECT 1 FROM events WHERE kind = 'handoff-read' AND detail LIKE '%passed round 1'"), undefined);
});
