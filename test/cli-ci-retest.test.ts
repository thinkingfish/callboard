// Where CI runs the full check, Callboard asks CI by itself to test each PR
// that is ready to merge again when main moves (src/retest.ts): what it asks
// for, and what it never asks for twice. Who is told what of a run is in
// test/cli-ci-retest-told.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advance, rows } from './helpers.ts';
import { type Case, type Home, MIN, asked, checkLine, ciItems, draft, end, mainMoves, on, own, parked, runReady, ticks } from './ci-retest-home.ts';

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

test('where CI runs the full check and main moves', (t) => runReady(t, cases));
