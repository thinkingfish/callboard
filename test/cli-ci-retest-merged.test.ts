// Where CI runs the full check, a PR that merged and lost its branch before
// Callboard read that (src/cirun.ts, src/retest.ts): what GitHub says of its
// missing branch is about that PR alone, and the others are still tested.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clockNow, rows } from './helpers.ts';
import { type Case, type Home, MIN, asked, checkLine, ciItems, draft, inDb, mainMoves, on, runReady, squash, ticks } from './ci-retest-home.ts';

const cases: Case[] = [];
/** A case that starts with three PRs, #1, #2 and #3, ready to merge in that order (runReady). */
const onReady = (name: string, fn: (h: Home) => void | Promise<void>) => cases.push({ name, fn });

const NO_REF = 'gh: No ref found for: feat/demo (HTTP 422)';
const branchGone = (h: Home) => h.e.git('--git-dir', h.gh.remote, 'update-ref', '-d', 'refs/heads/feat/demo');
const dispatches = (h: Home, branch: string) => h.gh.calls().filter((c) => c.includes('/dispatches ') && c.includes(`ref=${branch} `)).length;

onReady('a PR that merges between its poll and the request is not asked about, and the other PR is', async (h) => {
  const { e, gh } = h;
  // With #2 a draft still, no run of it after #1 is asked for, which would stand for the new main.
  draft(h, 2, 3);
  ticks(e, 1);
  // The poll of #1 has GitHub's word that it is open, and hangs at main's tip as #1 merges: every poll then names the new main.
  gh.real();
  const reads = () => gh.calls().filter((c) => c.startsWith('api repos/acme/demo/git/ref/heads/main')).length;
  const before = reads();
  gh.hold('api repos/acme/demo/git/ref/heads/main');
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '300';
  await e.tickUntil('every poll at main', () => reads() >= before + 3);
  const moved = squash(h, 1, h.main);
  branchGone(h);
  gh.set(2, { isDraft: false });
  gh.hold(null);
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '60000';
  await e.tickUntil('a run of #2 on the new main', () => asked(gh).includes(on('two', moved)));
  ticks(e);
  assert.equal(dispatches(h, 'feat/demo'), 0);
  assert.deepEqual(ciItems(e), []);
  assert.equal(rows(e, "SELECT 1 FROM prs WHERE number = 1 AND state = 'MERGED'").length, 1);
});

onReady('a request of the other PR after the one that merges so is dropped unsent, holds no place, and an ordinary run takes its turn', (h) => {
  const { e, gh } = h;
  draft(h, 2, 3);
  ticks(e, 1);
  // As polls leave them that read both open and ready before #1 merged, and main's tip after it: #2 is wanted after #1, on the very main that holds #1.
  gh.set(2, { isDraft: false });
  const moved = squash(h, 1, h.main);
  branchGone(h);
  inDb(e, `UPDATE prs SET draft = 0, base_oid = '${moved}', due_at = '${new Date(clockNow(e) + 60 * MIN).toISOString()}' WHERE number IN (1, 2)`);
  const views = () => gh.calls().filter((c) => c === 'pr view https://github.com/acme/demo/pull/1 --json state').length;
  ticks(e, 4);
  assert.equal(rows(e, "SELECT 1 FROM prs WHERE number = 1 AND state = 'MERGED'").length, 1);
  const after = rows<{ sent_at: string | null; outcome: string | null }>(e, "SELECT sent_at, outcome FROM ci_runs WHERE task_id = 'demo.2' AND after_task = 'demo.1'").map((r) => [r.sent_at, r.outcome]);
  assert.deepEqual(after, [[null, 'cancelled']], 'asked for once, and dropped unsent');
  assert.deepEqual(asked(gh), [on('two', moved)]);
  const before = views();
  assert.ok(before > 0);
  ticks(e);
  assert.equal(views(), before, 'and #1 is not asked about again');
});

onReady('GitHub has no branch of one PR: the others are tested all the same, and the request is dropped once the PR is read as merged', (h) => {
  const { e, gh } = h;
  // As above: no earlier run of #2 stands for the new main.
  draft(h, 2, 3);
  ticks(e, 1);
  gh.set(2, { isDraft: false });
  branchGone(h);
  const moved = mainMoves(h);
  ticks(e);
  assert.ok(dispatches(h, 'feat/demo') > 0, 'GitHub said that it is open');
  assert.ok(asked(gh).includes(on('two', moved)), asked(gh).join(', '));
  const [item, ...more] = ciItems(e);
  assert.match(item!, /GitHub refused to start the run of CI on PR #1[\s\S]*No ref found for: feat\/demo/, 'about that PR alone');
  assert.deepEqual(more, []);
  gh.set(1, { state: 'MERGED', mergedAt: '2026-11-29T12:00:00Z', mergeCommit: { oid: moved } });
  ticks(e);
  assert.deepEqual(ciItems(e), []);
  assert.equal(rows(e, "SELECT 1 FROM ci_runs WHERE task_id = 'demo.1' AND outcome IS NULL").length, 0);
});

onReady('a request whose PR GitHub is slow to show waits for a later pass, and is sent once', async (h) => {
  const { e, gh } = h;
  draft(h, 2, 3);
  ticks(e, 1);
  const moved = mainMoves(h);
  inDb(e, `UPDATE prs SET base_oid = '${moved}', due_at = '${new Date(clockNow(e) + 60 * MIN).toISOString()}'`);
  gh.hold('pr view https://github.com/acme/demo/pull/1 --json state');
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '50';
  ticks(e);
  assert.deepEqual(rows<{ sent_at: string | null; outcome: string | null }>(e, 'SELECT sent_at, outcome FROM ci_runs').map((r) => [r.sent_at, r.outcome]), [[null, null]], 'it stays, and is asked for once');
  assert.equal(dispatches(h, 'feat/demo'), 0);
  gh.hold(null);
  await e.tickUntil('the run', () => rows(e, 'SELECT 1 FROM ci_runs WHERE run IS NOT NULL').length === 1);
  ticks(e);
  assert.equal(dispatches(h, 'feat/demo'), 1);
  assert.deepEqual(asked(gh), [on('demo', moved)]);
});

onReady('a repository stopped by such a refusal before goes on by itself', (h) => {
  const { e, gh } = h;
  draft(h, 1, 3);
  ticks(e, 1);
  inDb(e, `INSERT INTO ci_runs (request, task_id, repo, branch, head, base_ref, base, asked_by, asked_at, sent_at, outcome, why, ended_at)
    SELECT 'refused', 'demo.1', repo, 'feat/demo', head_oid, 'main', base_oid, 'callboard', polled_at, polled_at, 'refused', '${NO_REF}', polled_at FROM prs WHERE number = 1`);
  const moved = mainMoves(h);
  ticks(e);
  assert.deepEqual(asked(gh), [on('two', moved)]);
  assert.doesNotMatch(checkLine(e, 2), /GitHub refused the last request/);
  assert.deepEqual(ciItems(e), []);
});

test('where CI runs the full check and a PR merged that Callboard has not read', (t) => runReady(t, cases));
