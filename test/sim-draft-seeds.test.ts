// A seed that runs with draft PRs on (pr.draft-at-convergence; withDrafts in
// test/sim/scheduler.ts), so the publish invariant judges what Callboard
// pushes and writes to GitHub before the developer approves a PR body. The
// other seeds keep the setting off. test/sim-publish.test.ts holds the named
// scenario; npm run sim -- --drafts --seeds N explores more.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { configFor, runSim, withDrafts, type RunResult } from './sim/scheduler.ts';
import { judge } from './sim/seeds.ts';

/** Where each thing a run printed that matches was, in order. */
function places(r: RunResult, re: RegExp): number[] {
  const notes = [...r.notes].sort(([a], [b]) => a - b).flatMap(([, ls]) => ls);
  return notes.flatMap((l, i) => (re.test(l) ? [i] : []));
}

/** Pushes to origin while the PR was an open draft no approval had reached. */
function pushesToDraft(r: RunResult): number {
  const opened = places(r, /opened draft PR #1/)[0] ?? Infinity;
  const approved = places(r, /callboard answer Q\d+ --approve/)[0] ?? Infinity;
  return places(r, /pushed [0-9a-f]+ to origin/).filter((i) => i > opened && i < approved).length;
}

// One seed, to keep npm test short: of those tried from 1 to 162 it is the
// shortest whose run has both cases asserted below. Should a change to
// Callboard turn it into a run without them, pick another.
test('draft seed 58: every invariant holds after every event, with a private name held off origin and a revision pushed before any approval', (t) => {
  const r = runSim(withDrafts(configFor(58)));
  judge(t, r);
  if (r.failure) return;
  assert.ok(places(r, /opened draft PR #1/).length, `no draft PR opened: ${JSON.stringify(r.kinds)}`);
  assert.ok(r.kinds['private-name'], 'the private name held no push');
  assert.ok(pushesToDraft(r) > 0, 'no revision reached the draft before the approval');
});

test('drafts change nothing in the run a seed names: configFor draws none, and withDrafts leaves its other draws alone', () => {
  for (let seed = 1; seed <= 200; seed++) {
    const cfg = configFor(seed);
    assert.equal(cfg.drafts, undefined, `seed ${seed}`);
    const { drafts, prFlow, dev: { revise, ...dev }, ...rest } = withDrafts(cfg);
    assert.ok(drafts && prFlow && revise !== undefined, `seed ${seed}: ${JSON.stringify({ drafts, prFlow, revise })}`);
    const { prFlow: _, ...was } = cfg;
    assert.deepEqual({ ...rest, dev }, was);
  }
});
