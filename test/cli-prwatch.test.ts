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
  e.cb('workspace', 'set', 'other', '--fake', e.profile('other'));
  assert.doesNotMatch(e.cb('attention', '--workspace', 'other'), /pr-closed/);
  assert.equal(rows(e, `SELECT 1 FROM handoffs WHERE kind IN ${FOLLOW_UPS}`).length, 0, 'the author is told nothing');
  assert.match(e.cb('status'), /PR\s+PR #5 closed without merging/);
  assert.ok(!gh.calls().some((c) => c.startsWith('api graphql')), "the developer's own comment and a [bot] login need no lookup of their type");
  e.cb('pr', 'seen', task);
  assert.doesNotMatch(e.cb('attention'), /pr-closed/);
});

test('a conflicting PR\'s rule for fixing it is read again when the PR is retargeted while it still conflicts (review round 1, finding 4)', (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('config', 'set', 'pr-poll', '0');
  e.cb('pr', '--task', task, '--url', 'https://github.com/acme/demo/pull/5');
  const head = e.git('rev-parse', 'main');
  gh.pr(5, { head, mergeable: 'CONFLICTING' });
  e.cb('tick');
  const linear = () => rows<{ linear_history: string | null; base_ref: string }>(e, 'SELECT linear_history, base_ref FROM prs WHERE task_id = ?', task)[0]!;
  assert.deepEqual({ ...linear() }, { linear_history: null, base_ref: 'main' });
  // Retargeted to release, whose ruleset requires linear history, and still conflicting.
  gh.mergeSettings({ linear: 'rules' });
  gh.pr(5, { head, mergeable: 'CONFLICTING', baseRef: 'release' });
  e.cb('tick');
  assert.deepEqual({ ...linear() }, { linear_history: 'its rules for release require linear history', base_ref: 'release' });
});

test('a conflicting PR into a branch whose name holds # gets that branch\'s rule, not the branch its name starts with (review round 10)', (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('config', 'set', 'pr-poll', '0');
  e.cb('pr', '--task', task, '--url', 'https://github.com/acme/demo/pull/5');
  // Only release#1 keeps its history linear, by its ruleset; then by its classic protection.
  gh.mergeSettings({ linear: 'rules', branch: 'release#1' });
  gh.pr(5, { head: e.git('rev-parse', 'main'), mergeable: 'CONFLICTING', baseRef: 'release#1' });
  e.cb('tick');
  const linear = () => rows<{ linear_history: string | null }>(e, 'SELECT linear_history FROM prs WHERE task_id = ?', task)[0]!.linear_history;
  assert.equal(linear(), 'its rules for release#1 require linear history');
  gh.mergeSettings({ linear: 'protection', branch: 'release#1' });
  gh.pr(5, { head: e.git('rev-parse', 'main'), mergeable: 'MERGEABLE', baseRef: 'release#1' });
  e.cb('tick');
  gh.pr(5, { head: e.git('rev-parse', 'main'), mergeable: 'CONFLICTING', baseRef: 'release#1' });
  e.cb('tick');
  assert.equal(linear(), 'its branch protection for release#1 requires linear history');
});

test("a GitHub App's comment, its login without [bot], is a bot's and raises no [pr-review]; a person's comment still raises one", async (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('config', 'set', 'pr-poll', '60');
  e.cb('pr', '--task', task, '--url', 'https://github.com/acme/demo/pull/5');
  // gh pr view gives an App's login as GraphQL does, without the [bot] REST adds: only its type says it is a bot.
  const app = { login: 'cloudflare-workers-and-pages', type: 'Bot' as const, at: '2026-11-29T12:00:00Z' };
  gh.pr(5, { head: e.git('rev-parse', 'main'), comments: [app] });
  await e.tickUntil('the first poll', () => rows(e, 'SELECT 1 FROM prs WHERE polled_at IS NOT NULL').length === 1);
  assert.equal(rows<{ review_at: string | null }>(e, 'SELECT review_at FROM prs')[0]!.review_at, null, "an App's comment is no review activity");
  assert.doesNotMatch(e.cb('attention', '--workspace', 'acme'), /pr-review/);

  gh.pr(5, { head: e.git('rev-parse', 'main'), comments: [app, { login: 'maint', at: '2026-11-29T13:00:00Z' }] });
  advance(e, 61_000);
  await e.tickUntil('the [pr-review] item', () => /\[pr-review\]/.test(e.cb('attention', '--workspace', 'acme')));
  assert.equal(rows<{ review_at: string | null }>(e, 'SELECT review_at FROM prs')[0]!.review_at, '2026-11-29T13:00:00Z', "the person's comment, not the App's");
});

test("a failed lookup of the authors' types fails the poll once, names the lookup, and counts no one as a person", async (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('config', 'set', 'pr-poll', '60');
  e.cb('pr', '--task', task, '--url', 'https://github.com/acme/demo/pull/5');
  gh.pr(5, { head: e.git('rev-parse', 'main'), comments: [{ login: 'cloudflare-workers-and-pages', type: 'Bot', at: '2026-11-29T12:00:00Z' }] });
  gh.failGraphql('HTTP 502: Bad Gateway');
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.deepEqual(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'pr-watch-failed'").map((r) => r.detail),
    ["PR #5: gh api graphql's read of its authors' types failed: HTTP 502: Bad Gateway; trying again in 60s, then less often"], 'reported once, naming the lookup');
  assert.equal(rows<{ review_at: string | null }>(e, 'SELECT review_at FROM prs')[0]!.review_at, null, 'an author whose type is unknown is not taken for a person');
  assert.doesNotMatch(e.cb('attention', '--workspace', 'acme'), /pr-review/);
});

test("an App's comment followed by a hundred more is still a bot's: the type lookup reads every comment gh pr view gives", async (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('pr', '--task', task, '--url', 'https://github.com/acme/demo/pull/5');
  const mine = Array.from({ length: 100 }, (_, i) => ({ login: 'dev', at: `2026-11-29T13:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}Z` }));
  gh.pr(5, { head: e.git('rev-parse', 'main'), comments: [{ login: 'cloudflare-workers-and-pages', type: 'Bot', at: '2026-11-29T12:00:00Z' }, ...mine] });
  await e.tickUntil('the first poll', () => rows(e, 'SELECT 1 FROM prs WHERE polled_at IS NOT NULL').length === 1);
  assert.equal(rows<{ review_at: string | null }>(e, 'SELECT review_at FROM prs')[0]!.review_at, null, "the App's comment, 101st from the end, is no review activity");
});

test("a person whose login an App's comments also carry is still a person: each comment's own author type decides", async (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('pr', '--task', task, '--url', 'https://github.com/acme/demo/pull/5');
  // An App's slug and a user's login can be the same; GraphQL gives both without [bot].
  gh.pr(5, { head: e.git('rev-parse', 'main'), comments: [{ login: 'deploy', type: 'Bot', at: '2026-11-29T12:00:00Z' }, { login: 'deploy', type: 'User', at: '2026-11-29T13:00:00Z' }] });
  await e.tickUntil('the first poll', () => rows(e, 'SELECT 1 FROM prs WHERE polled_at IS NOT NULL').length === 1);
  assert.equal(rows<{ review_at: string | null }>(e, 'SELECT review_at FROM prs')[0]!.review_at, '2026-11-29T13:00:00Z', "the person's comment, not the App's");
});

test('a person and an App sharing a login, commenting in the same second: the person still raises [pr-review]', async (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('pr', '--task', task, '--url', 'https://github.com/acme/demo/pull/5');
  gh.pr(5, { head: e.git('rev-parse', 'main'), comments: [{ login: 'deploy', type: 'Bot', at: '2026-11-29T12:00:00Z' }, { login: 'deploy', type: 'User', at: '2026-11-29T12:00:00Z' }] });
  await e.tickUntil('the first poll', () => rows(e, 'SELECT 1 FROM prs WHERE polled_at IS NOT NULL').length === 1);
  assert.equal(rows<{ review_at: string | null }>(e, 'SELECT review_at FROM prs')[0]!.review_at, '2026-11-29T12:00:00Z', "the person's comment, though the App's has its login and time");
});
