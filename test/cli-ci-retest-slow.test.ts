// Where CI runs the full check, what Callboard asks CI for by itself while
// GitHub is slow (src/retest.ts, src/cirun.ts): nothing is asked for, and no
// request that waits is sent, on what a PR said before a read under way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advance, clockNow, rows } from './helpers.ts';
import { type Case, type Home, MIN, asked, checkLine, draft, end, inDb, mainMoves, on, own, runReady, squash, ticks } from './ci-retest-home.ts';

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

/** What a read of a PR that hangs says once GitHub answers it. */
const ANSWERS: [string, (h: Home, n: number) => void, boolean][] = [
  ['a new head', (h, n) => h.gh.set(n, { headRefOid: h.heads[3]! }), false],
  ['a close', (h, n) => h.gh.set(n, { state: 'CLOSED' }), false],
  ['nothing new', () => {}, true],
];
const POLL = (n: number) => `pr view https://github.com/acme/demo/pull/${n}`;
const dispatches = (h: Home) => h.gh.calls().filter((c) => /\/dispatches /.test(c)).length;
const unsent = (h: Home) => rows<{ after: string | null }>(h.e, 'SELECT after_commit AS after FROM ci_runs WHERE sent_at IS NULL AND outcome IS NULL');
const answered = (h: Home, n: number) => h.e.tickUntil('the poll', () => rows(h.e, 'SELECT 1 FROM prs WHERE number = ? AND poll_started_at IS NULL AND error IS NULL', n).length === 1);

/**
 * One request of #2's is under way and the other waits unsent for it, while a
 * read of PR #n hangs: for n = 2 the ordinary one waits, and for n = 1 the
 * stacked one, whose first PR that is. change is what GitHub has by then.
 */
async function oneWaits(h: Home, n: 1 | 2, change: () => void): Promise<string> {
  const { e, gh } = h;
  draft(h, 2, 3);
  const moved = mainMoves(h);
  own(h, 1, { base: moved, run: 11 });
  own(h, 2);
  ticks(e);
  assert.equal(rows(e, 'SELECT 1 FROM ci_runs').length, 0);
  // #2 is ready with no poll due, so one pass asks for both.
  gh.set(2, { isDraft: false });
  inDb(e, `UPDATE prs SET due_at = '${new Date(clockNow(e) + 60 * MIN).toISOString()}'; UPDATE prs SET draft = 0 WHERE number = 2`);
  gh.hold('api repos/acme/demo/actions/workflows');
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '0';
  e.cb('tick');
  assert.equal(rows(e, 'SELECT 1 FROM ci_runs').length, 2);
  // Before one is sent, GitHub is asked whether its PRs are open. That can take longer than a pass waits, and either may be answered first: the ordinary one is out of the way until the stacked one is sent.
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '300';
  inDb(e, "UPDATE ci_runs SET outcome = 'lost' WHERE after_commit IS NULL");
  await e.tickUntil('the stacked one on its way', () => rows(e, 'SELECT 1 FROM ci_runs WHERE after_commit IS NOT NULL AND sent_at IS NOT NULL').length === 1);
  inDb(e, 'UPDATE ci_runs SET outcome = NULL WHERE after_commit IS NULL');
  assert.deepEqual(unsent(h).map((r) => r.after), [null]);
  if (n === 1) {
    // The other way round: the ordinary one is on its way, and the stacked one waits.
    inDb(e, `UPDATE ci_runs SET after_task = iif(sent_at IS NULL, 'demo.1', NULL), after_commit = iif(sent_at IS NULL, '${h.heads[1]!}', NULL)`);
  }
  change();
  // The first call goes on, and the poll hangs.
  gh.hold(POLL(n));
  inDb(e, 'UPDATE prs SET due_at = asked.at FROM (SELECT MIN(asked_at) AS at FROM ci_runs) AS asked');
  await e.tickUntil('the first request answered', () => rows(e, 'SELECT 1 FROM ci_runs WHERE run IS NOT NULL').length === 1);
  assert.equal(rows(e, "SELECT 1 FROM prs WHERE number = ? AND poll_started_at IS NOT NULL AND state = 'OPEN'", n).length, 1);
  return moved;
}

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

test('where CI runs the full check and GitHub is slow', (t) => runReady(t, cases));
