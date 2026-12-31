// Where CI runs the full check, Callboard has CI test the second PR ahead of
// the first one's merge (src/retest.ts): when that result counts on the new
// main, and when an ordinary run starts instead. Also what follows when
// GitHub refuses to start runs, and that nothing changes without the setting.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advance, clockNow } from './helpers.ts';
import { type Case, type Home, MIN, asked, checkLine, ciItems, draft, end, mainMoves, mergedTree, on, own, prompts, squash, ticks, runReady, inDb } from './ci-retest-home.ts';

const cases: Case[] = [];
/** A case that starts with three PRs, #1, #2 and #3, ready to merge in that order (runReady). */
const onReady = (name: string, fn: (h: Home) => void | Promise<void>) => cases.push({ name, fn });

for (const when of ['before', 'after'] as const) {
  onReady(`the first PR merges and the stacked run ends ${when} that: its result counts for the second on the new main, with no other run for it`, (h) => {
    const { e, gh, main, heads } = h;
    draft(h, 3);
    ticks(e);
    assert.deepEqual(asked(gh), [on('two', main, heads[1])]);
    const tree = mergedTree(h, 1, main);
    if (when === 'before') { end(h, 0, 'passed', { tree }); ticks(e); }
    const moved = squash(h, 1, main);
    ticks(e);
    if (when === 'after') {
      assert.equal(gh.calls().filter((c) => /\/cancel /.test(c)).length, 0, 'not cancelled');
      assert.equal(gh.asked().length, 1, 'and nothing beside it');
      end(h, 0, 'passed', { tree });
    }
    ticks(e, 4);
    assert.match(checkLine(e, 2), new RegExp(`CI passed on it merged with main at ${moved.slice(0, 12)} \\(run 9501, .*so it stands in for the check before merging if both still hold when you merge: .* must show ${moved}\\.`));
    assert.equal(gh.asked().length, 1);
    assert.equal(gh.calls().filter((c) => c.includes(`git/commits/${moved}`)).length, 1, 'main\'s commit is read once');
    // The next move is another base: the ordinary retest.
    const next = mainMoves(h, moved, moved + '^{tree}');
    ticks(e);
    assert.deepEqual(asked(gh).slice(1), [on('two', next)]);
  });
}

onReady('a stacked result that matches and failed goes to the author', (h) => {
  const { e, main } = h;
  draft(h, 3);
  ticks(e);
  end(h, 0, 'failed', { tree: mergedTree(h, 1, main) });
  ticks(e);
  assert.equal(prompts(e, 'demo.2').length, 0, 'a note for the lead until the first merges');
  assert.match(checkLine(e, 2), /CI failed on it merged with main at [0-9a-f]{12} after PR #1's/);
  assert.deepEqual(ciItems(e), []);
  const moved = squash(h, 1, main);
  ticks(e);
  assert.equal(prompts(e, 'demo.2').length, 1);
  assert.match(prompts(e, 'demo.2')[0]!.prompt, new RegExp(`main moved to ${moved}`));
  assert.equal(h.gh.asked().length, 1);
});

onReady('a stacked pass does not count when main has another tree, another commit first, or cannot be read: one ordinary run starts', (h) => {
  const { e, gh, main } = h;
  draft(h, 3);
  ticks(e);
  end(h, 0, 'passed', { tree: 'e'.repeat(40) });
  ticks(e);
  gh.failCommit('gh: Server Error (HTTP 502)');
  const moved = squash(h, 1, main);
  ticks(e, 1);
  assert.equal(gh.asked().length, 1, 'it waits for what main is');
  assert.doesNotMatch(checkLine(e, 2), /so it stands in/);
  for (let i = 0; i < 4; i++) { advance(e, 3 * MIN); e.cb('tick'); }
  assert.deepEqual(asked(gh).slice(1), [on('two', moved)], 'after three reads that failed');
  assert.equal(gh.calls().filter((c) => c.includes('git/commits/')).length, 3);
  gh.failCommit(null);
  const next = mainMoves(h, moved, `${moved}^{tree}`);
  ticks(e, 4);
  assert.deepEqual(asked(gh).slice(2), [on('two', next)], 'its parent is not the base tested');
  assert.doesNotMatch(checkLine(e, 2), /so it stands in/);
});

onReady('a PR whose test on this main failed no longer holds the first place', (h) => {
  const { e, gh, heads } = h;
  const moved = mainMoves(h);
  ticks(e);
  end(h, 0, 'failed');
  end(h, 1);
  ticks(e);
  assert.deepEqual(asked(gh).slice(2), [on('two', moved), on('three', moved, heads[2])]);
});

onReady('GitHub refuses two requests: one item for the repository and no more requests; a run on demand for one leaves the other an item of its own', (h) => {
  const { e, gh } = h;
  gh.failDispatch("gh: Workflow does not have 'workflow_dispatch' trigger (HTTP 422)");
  draft(h, 3);
  ticks(e, 1); // The stacked run is refused too.
  mainMoves(h);
  const calls = () => gh.calls().filter((c) => /\/dispatches /.test(c)).length;
  for (let i = 0; i < 6; i++) { e.cb('tick'); advance(e, 3 * MIN); }
  const n = calls();
  for (let i = 0; i < 6; i++) { mainMoves(h); e.cb('tick'); advance(e, 3 * MIN); }
  assert.equal(calls(), n, 'none by itself, whatever main does');
  assert.equal(ciItems(e).length, 1);
  assert.match(ciItems(e)[0]!, /GitHub refused to start a run of CI in acme\/demo[\s\S]*HTTP 422[\s\S]*PR #1, PR #2[\s\S]*callboard ci run demo\.1/);
  gh.failDispatch(null);
  e.cb('ci', 'run', 'demo.1');
  ticks(e, 4);
  assert.ok(asked(gh).length >= 2, 'it starts them again');
});

onReady('GitHub refuses one request and starts another of the same pass: Callboard still asks for no more by itself until one on demand starts', (h) => {
  const { e, gh } = h;
  mainMoves(h);
  ticks(e, 1);
  assert.equal(gh.asked().length, 2, 'demo and two after it');
  inDb(e, "UPDATE ci_runs SET run = NULL, outcome = 'refused', why = 'gh: API rate limit exceeded (HTTP 403)', ended_at = sent_at WHERE id = (SELECT MIN(id) FROM ci_runs)");
  end(h, 1);
  const moved = mainMoves(h);
  ticks(e, 4);
  assert.equal(gh.asked().length, 2, 'the one it started itself ends no stop');
  const items = ciItems(e);
  assert.equal(items.length, 1);
  assert.match(items[0]!, /GitHub refused to start a run of CI in acme\/demo[\s\S]*PR #1, PR #2, PR #3/);
  e.cb('ci', 'run', 'demo.3');
  ticks(e, 3);
  assert.equal(asked(gh)[2], on('three', moved));
  assert.equal(gh.asked().length, 4, 'and then it goes on by itself');
});

onReady('a request of its own that waits when GitHub refuses one is dropped unsent, holds up none on demand, and is asked for after the stop', (h) => {
  const { e, gh } = h;
  draft(h, 2, 3);
  mainMoves(h);
  ticks(e, 1);
  assert.equal(gh.asked().length, 1);
  // Its request as it would stand unsent, and another PR's that GitHub refused meanwhile.
  inDb(e, `UPDATE ci_runs SET run = NULL, sent_at = NULL;
    INSERT INTO ci_runs (request, task_id, repo, branch, head, base_ref, base, asked_by, asked_at, sent_at, outcome, why, ended_at)
    SELECT 'refused', 'demo.2', repo, 'feat/two', '${h.heads[2]!}', base_ref, base, 'callboard', asked_at, asked_at, 'refused', 'gh: Not Found (HTTP 404)', asked_at FROM ci_runs`);
  ticks(e, 2);
  assert.equal(gh.asked().length, 1, 'not sent');
  assert.match(checkLine(e, 1), /once a run someone asks for has started/);
  e.cb('ci', 'run', 'demo.2');
  ticks(e, 3);
  assert.deepEqual(asked(gh).slice(1).map((x) => x.split(' ')[0]), ['two', 'demo']);
});

onReady('a request refused beside one that started keeps an item of its own until it has a result', (h) => {
  const { e, gh } = h;
  draft(h, 2, 3);
  gh.failDispatch('gh: API rate limit exceeded (HTTP 403)');
  mainMoves(h);
  ticks(e);
  gh.failDispatch(null);
  gh.set(2, { isDraft: false });
  own(h, 2, { base: h.main });
  e.cb('ci', 'run', 'demo.2');
  ticks(e, 4);
  const items = ciItems(e);
  assert.equal(items.length, 1);
  assert.match(items[0]!, /GitHub refused to start the run of CI on PR #1[\s\S]*HTTP 403[\s\S]*callboard ci run demo\.1/);
  assert.equal(asked(gh).filter((x) => x.startsWith('demo ')).length, 0, 'and is not asked for again by itself');
  e.cb('ci', 'run', 'demo.1');
  ticks(e, 2);
  assert.deepEqual(ciItems(e), []);
});

onReady('a refused run on a PR that is not ready shows as [ci] while requests are stopped, beside the item for those that are', (h) => {
  const { e, gh } = h;
  draft(h, 2, 3);
  gh.failDispatch('gh: Not Found (HTTP 404)');
  mainMoves(h);
  ticks(e);
  assert.equal(ciItems(e).length, 1);
  assert.match(ciItems(e)[0]!, /refused to start a run of CI in acme\/demo/);
  e.cb('delivery', 'off', 'demo');
  ticks(e, 2);
  assert.equal(ciItems(e).length, 1, 'still one, though Callboard asks for none for it');
  assert.match(ciItems(e)[0]!, /GitHub refused to start the run of CI on PR #1[\s\S]*HTTP 404[\s\S]*callboard ci run demo\.1/);
  // One asked for by hand while delivery is off is refused too: the same.
  e.cb('ci', 'run', 'demo.1');
  ticks(e, 2);
  assert.equal(ciItems(e).length, 1);
  assert.match(ciItems(e)[0]!, /GitHub refused to start the run of CI on PR #1[\s\S]*callboard ci run demo\.1/);
  e.cb('delivery', 'on', 'demo');
  ticks(e, 2);
  assert.equal(ciItems(e).length, 1, 'never both for one PR');
  assert.match(ciItems(e)[0]!, /refused to start a run of CI in acme\/demo[\s\S]*PR #1/);
});

onReady('with check.full unset, GitHub is asked for nothing more than before, and nothing is said', (h) => {
  const { e, gh } = h;
  e.cb('pref', 'unset', '--repo', e.repo, 'check.full');
  mainMoves(h);
  const n = gh.calls().length;
  ticks(e);
  assert.deepEqual(gh.calls().slice(n).filter((c) => !/^pr view |git\/ref\/heads\/main|^api user/.test(c)), []);
  assert.deepEqual(asked(gh), []);
  assert.deepEqual(ciItems(e), []);
  assert.doesNotMatch(checkLine(e, 1), /by itself/);
});

/** A run of demo.1's within its stack (test/cli-stack-ci.test.ts has one asked for): on main alone, as its branch holds demo.2's commits. */
function within(h: Home, outcome: 'passed' | null): void {
  const at = new Date(clockNow(h.e)).toISOString();
  inDb(h.e, `INSERT INTO ci_runs (request, task_id, repo, branch, head, base_ref, base, after_task, after_commit, after_head, asked_by, asked_at, sent_at, run, outcome, jobs_json, ended_at, due_at)
    VALUES ('cb-within', 'demo.1', 'acme/demo', 'feat/demo', '${h.heads[1]!}', 'main', '${h.main}', 'demo.2', '${h.heads[2]!}', '${h.heads[2]!}', 'developer', '${at}', '${at}', '900',
      ${outcome === null ? 'NULL, NULL, NULL' : `'${outcome}', '[]', '${at}'`}, '${new Date(clockNow(h.e) + 60 * MIN).toISOString()}')`);
}

onReady('a run within a stack that goes on when main moves holds up no ordinary run', (h) => {
  draft(h, 2, 3);
  within(h, null);
  const moved = mainMoves(h);
  ticks(h.e);
  assert.deepEqual(asked(h.gh), [on('demo', moved)]);
  assert.equal(h.gh.calls().filter((c) => /git\/commits\//.test(c)).length, 0, 'what the new commit is matters to no run');
});

onReady('a run within a stack on the main the PR merges into is told once, and decides nothing', (h) => {
  draft(h, 2, 3);
  within(h, 'passed');
  ticks(h.e);
  const said = checkLine(h.e, 1);
  assert.equal(said.match(/run 900/g)?.length, 1, said);
  assert.match(said, /with PR #2's \w{12} in it .*does not stand in for the check before merging/);
});

test('where CI runs the full check and the first PR merges, or GitHub refuses a run', (t) => runReady(t, cases));
