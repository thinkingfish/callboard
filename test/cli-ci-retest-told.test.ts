// Where CI runs the full check, what is said of a run Callboard asked CI for
// by itself when main moved (src/retest.ts): a failure goes to the author, a
// run that goes on too long or a conflict nobody was told of to the developer,
// and the Check line says what counts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advance, clockNow, rows } from './helpers.ts';
import { type Case, type Home, MIN, asked, checkLine, ciItems, draft, end, mainMoves, own, prompts, runReady, ticks } from './ci-retest-home.ts';

const cases: Case[] = [];
/** A case that starts with three PRs, #1, #2 and #3, ready to merge in that order (runReady). */
const onReady = (name: string, fn: (h: Home) => void | Promise<void>) => cases.push({ name, fn });

onReady('a failure goes to the author once, with the base and the tests that failed; one that main overtakes is withdrawn', (h) => {
  const { e, gh } = h;
  draft(h, 2, 3);
  const moved = mainMoves(h);
  ticks(e, 2);
  end(h, 0, 'failed', { ci: { jobs: [{ id: 95010, name: 'unit', result: 'failed', errors: [{ title: 'test/say.test.ts', message: 'say waits' }] }] } });
  ticks(e, 4);
  assert.equal(prompts(e).length, 1);
  const { prompt } = prompts(e)[0]!;
  assert.match(prompt, new RegExp(`main moved to ${moved}`));
  assert.match(prompt, /Checks failed on PR #1 .*: unit\./);
  assert.match(prompt, /unit: "test\/say\.test\.ts: say waits"/);
  assert.match(prompt, /gh run view 9501 --repo acme\/demo --log-failed/);
  assert.match(prompt, /git fetch origin, then git merge origin\/main/);
  assert.match(prompt, new RegExp(`gh run list --repo acme/demo --workflow check\\.yml --commit ${moved}`));
  assert.deepEqual(ciItems(e), [], 'the author has it');
  assert.match(checkLine(e, 1), /CI failed on it merged with main/);
  // Not delivered yet (no session runs), and main moves again: its result decides.
  mainMoves(h);
  ticks(e, 2);
  assert.equal(prompts(e)[0]!.status, 'cancelled');
  end(h, 1);
  ticks(e);
  assert.equal(prompts(e).length, 1);
});

onReady('a run that failed since the PR conflicts brings only the conflict prompt', (h) => {
  const { e } = h;
  draft(h, 2, 3);
  mainMoves(h);
  ticks(e, 2);
  end(h, 0, 'failed', { ci: { checked: undefined } });
  h.gh.set(1, { mergeable: 'UNKNOWN' });
  ticks(e);
  assert.equal(prompts(e).length, 0, 'not before GitHub says whether it conflicts');
  h.gh.set(1, { mergeable: 'CONFLICTING' });
  ticks(e);
  assert.equal(prompts(e).length, 0);
  assert.equal(rows(e, "SELECT 1 FROM handoffs WHERE kind = 'rebase' AND task_id = 'demo.1'").length, 1);
});

onReady('a later failure of the PR\'s own run, started again, outweighs the pass of a run asked for', (h) => {
  const { e } = h;
  draft(h, 2, 3);
  const moved = mainMoves(h);
  own(h, 1, { base: moved, result: 'passed', run: 101, ci: { attemptAt: new Date(clockNow(e)).toISOString() } });
  e.cb('ci', 'run', 'demo.1');
  ticks(e, 2);
  end(h, 0);
  ticks(e);
  assert.match(checkLine(e, 1), /CI passed on it .*run 9501/);
  const later = new Date(clockNow(e) + 5 * MIN).toISOString();
  own(h, 1, { base: moved, run: 101, ci: { attemptAt: later, jobs: [{ id: 1019, name: 'build', result: 'failed', attempt: 2, startedAt: later }] } });
  ticks(e);
  assert.match(checkLine(e, 1), /CI failed on it .*run 101/);
  assert.doesNotMatch(checkLine(e, 1), /stands in/);
});

onReady('a run that goes on too long shows as [ci]', (h) => {
  const { e } = h;
  draft(h, 2, 3);
  mainMoves(h);
  ticks(e, 2);
  advance(e, 28 * MIN);
  ticks(e, 1);
  assert.deepEqual(ciItems(e), []);
  advance(e, 4 * MIN);
  ticks(e, 1);
  assert.match(ciItems(e).join('\n'), /run 9501[\s\S]*has run for 3\dm/);
});

onReady('a stacked run that goes on too long shows as [ci] too, and says no merge waits for it', (h) => {
  const { e } = h;
  ticks(e, 2);
  advance(e, 32 * MIN);
  ticks(e, 1);
  const items = ciItems(e);
  assert.equal(items.length, 1);
  assert.match(items[0]!, /run 9501, asked for on PR #2 after PR #1's [0-9a-f]{12}, has run for 3\dm \d\ds, where it usually takes 5m 00s; it takes one of the 2 places for such runs in acme\/demo\./);
  assert.match(items[0]!, /gh run cancel 9501 --repo acme\/demo/);
  assert.doesNotMatch(items[0]!, /the merge waits|ask again/);
});

onReady('with delivery off, a conflict that a failed run met shows as [ci], since no prompt reaches the author', (h) => {
  const { e, gh } = h;
  mainMoves(h);
  ticks(e);
  gh.set(1, { mergeable: 'CONFLICTING' });
  end(h, asked(gh).length - 2, 'failed', { ci: { checked: undefined } });
  e.cb('delivery', 'off', 'demo');
  ticks(e);
  assert.match(ciItems(e).join('\n'), /PR #1 conflicts with main, which its run of CI there failed on\. Delivery is off for demo[\s\S]*callboard delivery on demo/);
});

onReady('a retry that fails again on the same commits is told to the author again', (h) => {
  const { e, gh } = h;
  draft(h, 2, 3);
  mainMoves(h);
  ticks(e, 2);
  end(h, 0, 'failed');
  ticks(e, 4);
  assert.equal(prompts(e).length, 1);
  e.cb('ci', 'run', 'demo.1');
  ticks(e, 2);
  assert.equal(gh.asked().length, 2);
  end(h, 1, 'failed');
  ticks(e, 4);
  assert.equal(prompts(e).length, 2);
  assert.match(prompts(e)[1]!.prompt, /gh run view 9502 --repo acme\/demo --log-failed/);
  assert.deepEqual(ciItems(e), [], 'the author has it');
});

test('where CI runs the full check and a run on a moved main ends or goes on', (t) => runReady(t, cases));
