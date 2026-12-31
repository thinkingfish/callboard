// Where CI runs the full check, Callboard asks CI by itself to test each PR
// that is ready to merge again when main moves (src/retest.ts): what it asks
// for, what it never asks for twice, and who is told what.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advance, clockNow, rows } from './helpers.ts';
import { type Case, type Home, MIN, asked, checkLine, ciItems, draft, end, mainMoves, on, own, parked, prompts, ticks, runReady } from './ci-retest-home.ts';

const cases: Case[] = [];
/** A case that starts with three PRs, #1, #2 and #3, ready to merge in that order (runReady). */
const onReady = (name: string, fn: (h: Home) => void | Promise<void>) => cases.push({ name, fn });

onReady('while main stands still nothing is asked for but the second PR after the first', (h) => {
  ticks(h.e, 4);
  assert.deepEqual(asked(h.gh), [on('two', h.main, h.heads[1])]);
  assert.deepEqual(rows<{ by: string }>(h.e, 'SELECT asked_by AS by FROM ci_runs').map((r) => r.by), ['callboard']);
});

onReady('when main moves each ready PR is tested on it, two runs at a time, and a pass counts for the merge', (h) => {
  const { e, gh, heads } = h;
  const writes = () => gh.calls().filter((c) => /^pr (create|edit|merge|ready)/.test(c)).length;
  const before = writes();
  const pushed = e.git('--git-dir', gh.remote, 'for-each-ref', 'refs/heads/feat');
  const moved = mainMoves(h);
  ticks(e);
  assert.deepEqual(asked(gh), [on('demo', moved), on('two', moved, heads[1])]);
  assert.match(checkLine(e, 1), new RegExp(`CI is running on it merged with main at ${moved.slice(0, 12)} \\(run 9501, `));
  assert.match(checkLine(e, 3), /Callboard asks CI to test it on main at [0-9a-f]{12} by itself, once a place is free: 2 of its runs are in progress in acme\/demo\./);
  end(h, 0);
  end(h, 1);
  ticks(e);
  assert.deepEqual(asked(gh).slice(2), [on('two', moved), on('three', moved)]);
  assert.match(checkLine(e, 1), new RegExp(`CI passed on it merged with main at ${moved.slice(0, 12)} \\(run 9501, .*so it stands in for the check before merging`));
  assert.match(checkLine(e, 2), new RegExp(`CI passed on it merged with main at ${moved.slice(0, 12)} after PR #1's ${heads[1]!.slice(0, 12)} .*which does not stand in`));
  end(h, 2);
  end(h, 3);
  ticks(e, 6);
  assert.equal(gh.asked().length, 4, 'and nothing more');
  assert.deepEqual(ciItems(e), []);
  assert.equal(writes(), before);
  assert.equal(e.git('--git-dir', gh.remote, 'for-each-ref', 'refs/heads/feat'), pushed, 'nothing is pushed');
});

onReady('a draft, a parked task, a PR that conflicts, one with a newer submission, and one into another PR\'s branch are not tested, and the line says why', (h) => {
  const { e, gh, s } = h;
  draft(h, 1);
  own(h, 2, { mergeable: 'CONFLICTING' });
  own(h, 3, { baseRef: 'feat/two' });
  mainMoves(h);
  ticks(e);
  assert.deepEqual(asked(gh), []);
  assert.match(checkLine(e, 3), /Callboard does not have CI test it again by itself while it merges into feat\/two, not main\./);
  // On its task's own base again, it is tested like any other.
  own(h, 3);
  parked(e, 'demo.2');
  own(h, 2);
  s[0]!.commit('more.txt', 'more\n');
  s[0]!.submit();
  own(h, 1);
  gh.set(1, { isDraft: false });
  ticks(e);
  const base = e.git('--git-dir', gh.remote, 'rev-parse', 'refs/heads/main');
  assert.deepEqual(asked(gh), [on('three', base)]);
});

onReady('a failed, a cancelled, an unreadable, and a lost run are never asked for again by themselves; ci run does, and a new main does', (h) => {
  const { e, gh } = h;
  draft(h, 2, 3);
  const settle = (what: string, passes: number, run: () => void, want: RegExp | null) => {
    const moved = mainMoves(h);
    ticks(e, 2);
    const n = gh.asked().length;
    assert.equal(asked(gh).at(-1), on('demo', moved), what);
    run();
    for (let i = 0; i < passes; i++) { e.cb('tick'); advance(e, 2 * MIN); }
    assert.equal(gh.asked().length, n, `${what}: not again`);
    const items = ciItems(e);
    if (!want) assert.deepEqual(items, [], what);
    else {
      assert.equal(items.length, 1, what);
      assert.match(items[0]!, want);
      assert.match(items[0]!, /callboard ci run demo\.1/);
    }
  };
  settle('failed', 20, () => end(h, gh.asked().length - 1, 'failed'), null);
  settle('cancelled', 5, () => end(h, gh.asked().length - 1, 'cancelled'), /was cancelled/);
  settle('unreadable', 5, () => end(h, gh.asked().length - 1, 'passed', { ci: { checked: undefined } }), /names no commits it checked/);
  // By hand it is asked for again, and its pass ends the item.
  e.cb('ci', 'run', 'demo.1');
  ticks(e, 2);
  end(h, gh.asked().length - 1);
  ticks(e);
  assert.deepEqual(ciItems(e), []);
  assert.match(checkLine(e, 1), /so it stands in for the check before merging/);
  // A lost answer is asked for once more by the request itself, and then never.
  gh.failDispatch('error connecting to api.github.com');
  mainMoves(h);
  const calls = () => gh.calls().filter((c) => /\/dispatches /.test(c)).length;
  const before = calls();
  for (let i = 0; i < 10; i++) { e.cb('tick'); advance(e, 3 * MIN); }
  assert.equal(calls() - before, 2);
  assert.match(ciItems(e).join('\n'), /could not be found on GitHub[\s\S]*callboard ci run demo\.1/);
});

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

onReady('a PR closed during its run and reopened on the same main starts nothing and shows as [ci]', (h) => {
  const { e, gh } = h;
  draft(h, 2, 3);
  mainMoves(h);
  ticks(e, 2);
  gh.set(1, { state: 'CLOSED' });
  ticks(e);
  assert.deepEqual(ciItems(e), []);
  gh.set(1, { state: 'OPEN' });
  advance(e, 11 * MIN);
  ticks(e);
  assert.equal(gh.asked().length, 1);
  assert.equal(ciItems(e).length, 1);
  assert.match(ciItems(e)[0]!, /was cancelled[\s\S]*callboard ci run demo\.1/);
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

onReady('a PR whose journal entry is still open is not tested, nor is another after it, until the close is on GitHub', async (h) => {
  const { e, gh, heads } = h;
  draft(h, 3);
  const s = h.s[0]!;
  const entry = 'docs/journal/2026-12-30-demo.md';
  const push = async (status: string, message: string, run: number) => {
    heads[1] = s.commit(entry, `---\nstatus: ${status}\n---\n# Demo\n`, message);
    s.submit();
    // Callboard checks the close itself; what opens the entry is reviewed.
    if (status === 'open') s.review('converged');
    await e.tickUntil('the push', () => e.git('--git-dir', gh.remote, 'rev-parse', 'refs/heads/feat/demo') === heads[1]);
    own(h, 1, { run });
  };
  const first = heads[1]!;
  try {
    await push('open', 'Open the journal entry', 11);
    ticks(e, 2);
    const moved = mainMoves(h);
    ticks(e);
    assert.equal(rows(e, "SELECT 1 FROM handoffs WHERE task_id = 'demo.1' AND kind = 'journal'").length, 1, 'its author is asked to close it');
    assert.ok(!gh.asked().some((a) => a.ref === 'feat/demo' || a.inputs['after']), `neither on its own nor under another: ${asked(gh).join(', ')}`);
    assert.equal(asked(gh).at(-1), on('two', moved), 'the other goes on without it');
    assert.match(checkLine(e, 1), /Callboard asks CI to test it on main at [0-9a-f]{12} by itself, once its journal entry is closed\./);
    await push('shipped\nprs: [1]', 'Close the journal entry', 12);
    ticks(e);
    assert.ok(asked(gh).includes(on('demo', moved)), asked(gh).join(', '));
  } finally {
    heads[1] = first;
  }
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

test('where CI runs the full check and main moves', (t) => runReady(t, cases));
