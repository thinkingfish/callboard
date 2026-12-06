// Callboard watches a task's PR with a fake gh: a PR closed without merging
// goes to the developer only, and a failing gh is shown once and backs off.
// No session starts; the PR flows that need an author's session are in
// test/e2e-prwatch.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advance, basicInitiative, fakeGh, rows, setup } from './helpers.ts';

const FOLLOW_UPS = "('journal', 'pr-body', 'push', 'private', 'rebase', 'checks', 'pr-merged')";

test('a PR closed without merging goes to the developer only; a failing gh is shown once and backs off', async (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  // A minute between polls, so a failure backs off a minute: the passes below never outrun it.
  e.cb('config', 'set', 'pr-poll', '60');
  assert.match(e.cbRaw({}, 'pr', '--task', task, '--url', 'https://github.com/other/repo/pull/3').out, /queued/);
  e.cb('tick');
  assert.match(e.cb('attention'), /pr for demo\.1: https:\/\/github\.com\/other\/repo\/pull\/3 is in other\/repo, but the task's repository is acme\/demo/);
  e.cb('pr', '--task', task, '--url', 'https://github.com/acme/demo/pull/5');
  gh.fail('HTTP 502: Bad Gateway');
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.equal(rows(e, "SELECT 1 FROM events WHERE kind = 'pr-watch-failed'").length, 1, 'reported once');
  const watch = e.cb('attention', '--workspace', 'acme');
  assert.match(watch, /\[pr-watch\] Initiative demo · demo\.1[^\n]*\n {3}Callboard cannot read PR #5 \(https:\/\/github\.com\/acme\/demo\/pull\/5\): HTTP 502: Bad Gateway\./);
  assert.equal(watch.match(/\[pr-watch\]/g)?.length, 1);
  assert.ok(gh.calls().filter((c) => c.startsWith('pr view')).length <= 2, 'backs off instead of calling every pass');

  gh.fail(null);
  gh.pr(5, { state: 'CLOSED', head: e.git('rev-parse', 'main') });
  advance(e, 61_000);
  await e.tickUntil('the [pr-closed] item', () => /\[pr-closed\]/.test(e.cb('attention')));
  assert.doesNotMatch(e.cb('attention'), /pr-watch/);
  assert.match(e.cb('attention', '--workspace', 'acme'), /\[pr-closed\] Initiative demo · demo\.1[^\n]*\n {3}PR #5 \(https:\/\/github\.com\/acme\/demo\/pull\/5\) was closed without merging\. Its author has not been told\./);
  assert.doesNotMatch(e.cb('attention', '--workspace', 'other'), /pr-closed/);
  assert.equal(rows(e, `SELECT 1 FROM handoffs WHERE kind IN ${FOLLOW_UPS}`).length, 0, 'the author is told nothing');
  assert.match(e.cb('status'), /PR\s+PR #5 closed without merging/);
  e.cb('pr', 'seen', task);
  assert.doesNotMatch(e.cb('attention'), /pr-closed/);
});
