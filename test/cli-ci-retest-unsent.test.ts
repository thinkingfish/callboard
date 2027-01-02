// Where CI runs the full check, a request Callboard made of CI by itself but
// has not sent (src/retest.ts, src/cirun.ts): it is not sent on what a PR said
// before a read under way, and is once that read still allows it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advance, rows } from './helpers.ts';
import { type Case, type Home, ANSWERS, MIN, POLL, answered, dispatches, draft, mainMoves, oneWaits, runReady, ticks, unsent } from './ci-retest-home.ts';

const cases: Case[] = [];
/** A case that starts with three PRs, #1, #2 and #3, ready to merge in that order (runReady). */
const onReady = (name: string, fn: (h: Home) => void | Promise<void>) => cases.push({ name, fn });

for (const n of [2, 1] as const) for (const [what, change, sends] of n === 2 ? ANSWERS : ANSWERS.filter(([w]) => w !== 'a close')) {
  // #2 needs both runs, and one waits unsent for the other's call: the ordinary one, whose PR is read again, or the stacked one, whose first PR is.
  onReady(`a request that waits unsent is not sent while a read of PR ${n} hangs, and ${sends ? 'is' : 'never'} once it says ${what}`, async (h) => {
    const { e, gh } = h;
    await oneWaits(h, n, () => change(h, n));
    ticks(e);
    assert.equal(dispatches(h), 1, 'not on the old read');
    assert.equal(unsent(h).length, 1);
    gh.hold(null);
    e.env['CALLBOARD_GITHUB_WAIT_MS'] = '60000';
    await answered(h, n);
    ticks(e);
    assert.equal(dispatches(h), sends ? 2 : 1);
  });
}

for (const [what, change, sends] of ANSWERS.filter(([w]) => w !== 'a close')) {
  onReady(`a request made again for a lost one while a read of its PR hangs is not sent, and ${sends ? 'is' : 'never'} once that says ${what}`, async (h) => {
    const { e, gh } = h;
    draft(h, 2, 3);
    gh.failDispatch('error connecting to api.github.com');
    mainMoves(h);
    ticks(e);
    assert.equal(dispatches(h), 1);
    gh.failDispatch(null);
    change(h, 1);
    // By now it counts as lost: it is made again while the read goes on.
    advance(e, 6 * MIN);
    gh.hold(POLL(1));
    e.env['CALLBOARD_GITHUB_WAIT_MS'] = '300';
    await e.tickUntil('the repeat', () => rows(e, 'SELECT 1 FROM ci_runs WHERE repeat_of IS NOT NULL').length === 1);
    assert.equal(rows(e, 'SELECT 1 FROM ci_runs r JOIN prs p ON p.task_id = r.task_id WHERE r.repeat_of IS NOT NULL AND p.poll_started_at < r.asked_at').length, 1);
    ticks(e);
    assert.equal(dispatches(h), 1, 'not on the old read');
    gh.hold(null);
    e.env['CALLBOARD_GITHUB_WAIT_MS'] = '60000';
    await answered(h, 1);
    ticks(e);
    assert.equal(dispatches(h), sends ? 2 : 1);
  });
}

test('where CI runs the full check and a request waits for GitHub', (t) => runReady(t, cases));
