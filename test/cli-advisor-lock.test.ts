// The advisor commands that end sessions and start others do it between two
// passes: a pass fills the slot such a command frees, and the two would end
// each other's sessions. And what pref set says of sessions already running.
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

test('pref set advisor.harness says that a running session keeps the old one, and which command turns them over', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme', {}) });
  const out = e.cb('pref', 'set', '--workspace', 'acme', 'advisor.harness', 'claude');
  assert.match(out, /one already running keeps the harness it started with\. To start them all again: callboard advisor restart --workspace acme/);
  assert.doesNotMatch(out, /next handoff prompt/);
  assert.match(e.cb('pref', 'set', 'advisor.model', 'm-1'), /keeps the model it started with\. .*callboard advisor restart --workspace <workspace>/);
});
