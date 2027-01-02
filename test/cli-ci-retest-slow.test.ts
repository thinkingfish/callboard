// Where CI runs the full check, what Callboard asks CI for by itself while
// GitHub is slow (src/retest.ts, src/cirun.ts): nothing is asked for on what
// a PR said before a read under way, and a request that waits for such a read
// gives up its place when it no longer holds. Whether that request is sent is
// in test/cli-ci-retest-unsent.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rows } from './helpers.ts';
import { type Case, type Home, asked, checkLine, dispatches, draft, end, inDb, mainMoves, on, oneWaits, runReady, squash, ticks, unsent } from './ci-retest-home.ts';

const cases: Case[] = [];
/** A case that starts with three PRs, #1, #2 and #3, ready to merge in that order (runReady). */
const onReady = (name: string, fn: (h: Home) => void | Promise<void>) => cases.push({ name, fn });

for (const what of ['has a new head', 'has closed'] as const) {
  onReady(`nothing is asked for a PR while GitHub has not answered a newer read of it, which may say it ${what}`, async (h) => {
    const { e, gh } = h;
    draft(h, 3);
    mainMoves(h);
    ticks(e);
    assert.equal(gh.asked().length, 2, 'demo, and two after it, take both places');
    // #2's turn comes as its poll hangs.
    end(h, 0);
    end(h, 1);
    if (what === 'has closed') gh.set(2, { state: 'CLOSED' });
    else gh.set(2, { headRefOid: h.heads[3]! });
    gh.hold('pr view https://github.com/acme/demo/pull/2');
    e.env['CALLBOARD_GITHUB_WAIT_MS'] = '300';
    ticks(e, 4);
    assert.equal(rows(e, "SELECT 1 FROM prs WHERE number = 2 AND poll_started_at IS NOT NULL AND due_at IS NOT NULL AND state = 'OPEN'").length, 1, 'the last poll says it is open still');
    assert.equal(rows(e, "SELECT 1 FROM ci_runs WHERE outcome = 'passed'").length, 2, 'places are free');
    assert.equal(rows(e, 'SELECT 1 FROM ci_runs').length, 2, 'none asked for on the old read');
    assert.match(checkLine(e, 2), /once GitHub has answered the newer read of it/);
    gh.hold(null);
    e.env['CALLBOARD_GITHUB_WAIT_MS'] = '60000';
    await e.tickUntil('the poll', () => rows(e, 'SELECT 1 FROM prs WHERE number = 2 AND poll_started_at IS NULL').length === 1);
    ticks(e);
    assert.equal(rows(e, 'SELECT 1 FROM ci_runs').length, 2);
  });
}

for (const closes of [true, false]) {
  onReady(`a stacked request that waits unsent for a read of the first PR gives way to an ordinary run once that merged${closes ? ' and its task closed, so that nobody reads it again' : ''}`, async (h) => {
    const { e, gh, heads } = h;
    const moved = await oneWaits(h, 1, () => {});
    // #1 merges, which its hanging read does not say.
    const main = squash(h, 1, moved);
    if (closes) inDb(e, "UPDATE tasks SET closed_at = opened.at FROM (SELECT MIN(asked_at) AS at FROM ci_runs) AS opened WHERE id = 'demo.1'");
    await e.tickUntil('a run on the new main', () => gh.asked().some((a) => a.inputs['base'] === main));
    assert.equal(rows(e, "SELECT 1 FROM prs WHERE number = 1 AND state = 'OPEN' AND poll_started_at IS NOT NULL").length, 1);
    assert.equal(asked(gh).at(-1), on('two', main));
    assert.equal(gh.asked().filter((a) => a.inputs['after'] === heads[1]).length, 1, 'no stacked one but that under way from the start');
    assert.equal(unsent(h).length, 0, 'and holds no place');
  });
}

onReady('a request that waits unsent for a read holds no place while its initiative is archived, and is made again when it is active', async (h) => {
  const { e, gh } = h;
  await oneWaits(h, 2, () => {});
  inDb(e, "UPDATE initiatives SET lifecycle = 'archived' WHERE id = 'demo'");
  ticks(e, 2);
  assert.equal(unsent(h).length, 0);
  assert.equal(dispatches(h), 1);
  inDb(e, "UPDATE initiatives SET lifecycle = 'active' WHERE id = 'demo'");
  gh.hold(null);
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '60000';
  await e.tickUntil('both sent', () => dispatches(h) === 2);
});

test('where CI runs the full check and GitHub is slow', (t) => runReady(t, cases));
