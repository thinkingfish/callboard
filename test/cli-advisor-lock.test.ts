// The advisor commands that end sessions and start others do it between two
// passes: a pass fills the slot such a command frees, and the two would end
// each other's sessions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { basicInitiative, frozenClock, setup, tickLockHolder, clockNow } from './helpers.ts';

test('advisor free and advisor restart wait for a pass that is running, and end nothing while it holds the tick lock', async (t) => {
  const e = setup(t);
  frozenClock(t, e.dir);
  basicInitiative(e, { profileDir: e.profile('acme', {}) });
  await tickLockHolder(e, "a watcher's pass", clockNow(e));
  for (const [args, undone] of [[['free', 'advisor-acme.advisor'], 'nothing was freed'], [['restart', '--workspace', 'acme'], 'nothing was restarted']] as const) {
    const r = e.cbRaw({}, 'advisor', ...args);
    assert.notEqual(r.status, 0);
    assert.match(r.out, new RegExp(`${undone}\\. callboard process \\d+.* still holds the tick lock after 30s; try again`));
  }
});
