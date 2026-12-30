// When the console's page says its board is old, and the pause between two
// builds (src/core/boardage.ts), driven on a clock of the test's own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OLD_MS, PAUSE_MAX_MS, boardAge, pauseAfter } from '../src/core/boardage.ts';

/** Runs builds that each take `took` ms, one after another with only the pause between them, and returns every second's word on the board's age. */
function run(took: number, forMs: number): { said: (number | null)[]; busy: number } {
  const b = boardAge();
  const said: (number | null)[] = [];
  let since: number | null = 0;
  let busy = 0;
  for (let now = 0; now <= forMs; now += 100) {
    if (since !== null && now - since >= took) {
      b.built(since, now);
      since = null;
    }
    if (since === null && b.rested(now)) since = now;
    if (since !== null) busy += 100;
    if (now % 1000 === 0) said.push(b.old(now));
  }
  return { said, busy: busy / forMs };
}

/** How often the notice came or went. */
const changes = (said: (number | null)[]) => said.filter((x, i) => i > 0 && (x === null) !== (said[i - 1] === null)).length;

test('builds of 4 s one after another never show the notice, and keep the build thread busy half the time', () => {
  const r = run(4_000, 600_000);
  assert.deepEqual(r.said.filter((x) => x !== null), []);
  assert.ok(r.busy < 0.52, String(r.busy));
});

test('no build length makes the notice come and go with each build', () => {
  for (let took = 500; took <= 60_000; took += 500) {
    const { said } = run(took, 1_200_000);
    assert.ok(changes(said) <= 1, `builds of ${took} ms: it changed ${changes(said)} times`);
  }
});

test('the notice shows once the board is over 30 s old, stays through a failed build, and goes with a fresh board', () => {
  const b = boardAge();
  assert.equal(b.old(99_000), null, 'no board yet: nothing to call old');
  b.built(0, 1_000);
  assert.equal(b.old(OLD_MS), null);
  assert.equal(b.old(OLD_MS + 1), OLD_MS + 1);
  b.failed(40_000, 41_000);
  assert.equal(b.old(42_000), 42_000);
  b.built(43_000, 44_000);
  assert.equal(b.old(44_000), null);
});

test('the pause after a build is as long as the build, up to 5 s, after a failed one too', () => {
  assert.equal(pauseAfter(300), 300);
  assert.equal(pauseAfter(20_000), PAUSE_MAX_MS);
  const b = boardAge();
  assert.equal(b.rested(0), true, 'the first build waits for nothing');
  b.built(0, 2_000);
  assert.equal(b.rested(3_999), false);
  assert.equal(b.rested(4_000), true);
  b.failed(4_000, 24_000);
  assert.equal(b.rested(28_999), false);
  assert.equal(b.rested(29_000), true);
});
