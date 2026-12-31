// A GitHub that cannot be reached: what the developer approved is published
// once it can be, with no retry of theirs, never twice and never over text
// someone else wrote; one outage is one attention item; and one call GitHub
// answers brings what waits forward. Beside it, what they did by hand
// counts, and an open lost under one approval guards the next one's. No
// session runs: the task converges seeded, with fake gh and a bare origin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../src/db.ts';
import { run } from '../src/store.ts';
import { advance, basicInitiative, fakeGh, rows, savedHome, seededConverged, setup, type Env, type FakeGh, type Seeded } from './helpers.ts';

const DOWN = 'error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com';
const TIMEOUT = 'Post "https://api.github.com/graphql": dial tcp 140.82.112.6:443: i/o timeout';
const A = '## TL;DR\n\nThe change.\n';
const B = '## TL;DR\n\nA better text.\n';

const calls = (gh: FakeGh, what: string) => gh.calls().filter((c) => c.startsWith(what)).length;
const item = (e: Env, kind: string) => new RegExp(`\\[${kind}\\][^\\n]*\\n {3}([^\\n]*)`).exec(e.cb('attention'))?.[1] ?? '';
const count = (e: Env, kind: string) => e.cb('attention').split(`[${kind}]`).length - 1;
const ticks = (e: Env, n = 2) => {
  for (let i = 0; i < n; i++) e.cb('tick');
};

interface Home { e: Env; gh: FakeGh; s: Seeded }
type Case = { from: 'asked' | 'open'; name: string; fn: (h: Home) => Promise<void> | void };
const cases: Case[] = [];
const on = (from: Case['from'], name: string, fn: Case['fn']) => cases.push({ from, name, fn });

const approve = (e: Env, id: number) => e.cb('answer', `Q${id}`, '--approve');
const opened = (e: Env) => rows(e, 'SELECT 1 FROM prs').length === 1;

on('open', 'an approved text GitHub could not be reached for is set once it can be, with no retry', async ({ e, gh, s }) => {
  gh.fail(DOWN);
  const q = s.askPrBody(B);
  approve(e, q.id);
  ticks(e, 3);
  assert.equal(count(e, 'publish'), 0, 'nothing asks for a retry');
  assert.match(e.cb('attention'), /callboard pr retry demo\.1/);
  assert.match(item(e, 'github'), new RegExp(`cannot reach GitHub.*error connecting to api\\.github\\.com.*keeps trying.*demo\\.1, PR #7: set the body you approved in Q${q.id}`));
  gh.fail(null);
  advance(e, 65_000);
  await e.tickUntil('the text', () => gh.view(7).body === B);
  ticks(e);
  assert.equal(count(e, 'github'), 0);
  assert.equal(calls(gh, 'pr edit'), 1);
});

const HUNG = 'non-200 OK status code: 499  body: ""';

on('open', 'an edit whose request was closed on the way (499) is made again by itself, and once GitHub took it, it is not', async ({ e, gh, s }) => {
  gh.failEdit(HUNG);
  approve(e, s.askPrBody(B).id);
  ticks(e, 3);
  assert.equal(count(e, 'publish'), 0, 'nothing asks for a retry');
  assert.match(item(e, 'github'), /499.*demo\.1, PR #7: set the body/);
  gh.failEdit(null);
  gh.failAfter('edit', HUNG);
  advance(e, 65_000);
  await e.tickUntil('the text', () => gh.view(7).body === B);
  ticks(e, 3);
  assert.equal(count(e, 'github') + count(e, 'publish'), 0, 'found on the PR, though the answer was lost');
  assert.equal(calls(gh, 'pr edit'), 2);
});

on('open', 'the pauses between tries grow, and pr retry tries at once', ({ e, gh, s }) => {
  gh.failEdit(TIMEOUT);
  approve(e, s.askPrBody(B).id);
  ticks(e, 3);
  assert.equal(calls(gh, 'pr edit'), 1, 'not on every pass');
  const pauses = () => rows<{ at: string; retry_at: string }>(e, "SELECT at, retry_at FROM publishes WHERE step = 'body' AND status = 'failed' ORDER BY id").map((r) => Math.round((Date.parse(r.retry_at) - Date.parse(r.at)) / 1000));
  assert.deepEqual(pauses(), [60]);
  e.cb('config', 'set', 'pr-poll', '86400');
  for (const s of [61, 121, 241, 481, 961, 1801]) {
    advance(e, s * 1000);
    e.cb('tick');
  }
  assert.deepEqual(pauses().slice(-3), [960, 1800, 1800]);
  assert.equal(rows(e, "SELECT 1 FROM events WHERE kind = 'publish-failed'").length, 1, 'logged once');
  const before = calls(gh, 'pr edit');
  e.cb('pr', 'retry', s.task);
  e.cb('tick');
  assert.equal(calls(gh, 'pr edit'), before + 1);
});

on('open', 'a text someone changed during the outage stays, and is asked about', async ({ e, gh, s }) => {
  gh.fail(DOWN);
  approve(e, s.askPrBody(B).id);
  ticks(e);
  gh.editBody(7, 'Someone else wrote this.\n');
  gh.fail(null);
  advance(e, 65_000);
  await e.tickUntil('the question which text stands', () => count(e, 'pr-body-edited') === 1);
  ticks(e);
  assert.equal(gh.view(7).body, 'Someone else wrote this.\n');
  assert.equal(calls(gh, 'pr edit'), 0);
});

on('asked', 'a PR GitHub was never read for keeps an edit someone made during the outage: the text it was opened with is what the edit may go over', async ({ e, gh, s }) => {
  // The PR opens, and nothing reads it: only gh pr view fails from here on.
  gh.failView(DOWN);
  approve(e, 1);
  await e.tickUntil('the PR', () => opened(e));
  approve(e, s.askPrBody(B).id);
  ticks(e, 3);
  assert.deepEqual(rows<{ body: string | null }>(e, 'SELECT body FROM prs').map((r) => r.body), [null], 'never read');
  gh.editBody(7, 'Someone else wrote this.\n');
  gh.failView(null);
  advance(e, 65_000);
  ticks(e, 3);
  assert.equal(gh.view(7).body, 'Someone else wrote this.\n');
  await e.tickUntil('the question which text stands', () => count(e, 'pr-body-edited') === 1);
  ticks(e);
  assert.equal(gh.view(7).body, 'Someone else wrote this.\n');
  assert.equal(calls(gh, 'pr edit'), 0);
});

on('asked', 'a PR recorded by hand and never read is not edited by itself after an outage: the developer decides', async ({ e, gh, s }) => {
  gh.pr(9, { head: '@feat/demo', headRef: 'feat/demo', headRepo: 'acme/demo', body: 'Written by hand.\n' });
  gh.failView(DOWN);
  e.cb('pr', '--task', s.task, '--url', 'https://github.com/acme/demo/pull/9');
  // Taken in before the approval: one recorded after it counts as opened with the approved text.
  e.cb('tick');
  approve(e, 1);
  // With a review under way there is nothing to push, which would wait for a read of the PR.
  s.commit('draft.md', 'draft v2\n');
  s.submit();
  ticks(e, 3);
  assert.match(item(e, 'publish'), /has never read.*It tries again only when you ask/);
  gh.failView(null);
  advance(e, 3_600_000);
  ticks(e, 3);
  assert.equal(gh.view(9).body, 'Written by hand.\n');
  e.cb('pr', 'retry', s.task);
  await e.tickUntil('the approved text', () => gh.view(9).body === A);
});

on('open', 'an outage only reads wait on offers no pr retry, which would do nothing', ({ e, gh }) => {
  gh.fail(DOWN);
  ticks(e);
  assert.match(item(e, 'github'), /demo\.1, PR #7: read it/);
  const action = /\[github\][^\n]*\n[^\n]*\n {3}→ ([^\n]*(?:\n {5}[^\n]*)*)/.exec(e.cb('attention'))![1]!;
  assert.match(action, /gh api user/);
  assert.doesNotMatch(action, /pr retry/);
});

on('asked', 'an open lost to an outage after GitHub took it is found, and no second PR is opened', async ({ e, gh }) => {
  gh.failAfter('create', TIMEOUT);
  gh.failList('headRefOid', DOWN);
  approve(e, 1);
  ticks(e, 3);
  assert.equal(calls(gh, 'pr create'), 1);
  assert.match(item(e, 'github'), /open the PR for feat\/demo/);
  gh.failAfter('create', null);
  gh.failList(null);
  advance(e, 65_000);
  await e.tickUntil('the PR', () => opened(e));
  ticks(e);
  assert.equal(calls(gh, 'pr create'), 1);
  assert.equal(count(e, 'github') + count(e, 'publish'), 0);
});

on('asked', 'a push and an open wait out an outage, named in one item', async ({ e, gh }) => {
  gh.fail(DOWN);
  approve(e, 1);
  ticks(e, 3);
  assert.equal(count(e, 'github'), 1);
  assert.equal(count(e, 'publish'), 0);
  gh.fail(null);
  advance(e, 65_000);
  await e.tickUntil('the PR', () => opened(e));
  assert.equal(gh.view(7).body, A);
});

on('open', 'a refusal by GitHub asks the developer at once, and is not tried again', ({ e, gh, s }) => {
  gh.failEdit('GraphQL: Resource not accessible by integration (updatePullRequest)');
  approve(e, s.askPrBody(B).id);
  ticks(e);
  advance(e, 3_600_000);
  ticks(e);
  assert.match(item(e, 'publish'), /It tries again only when you ask/);
  assert.equal(count(e, 'github'), 0);
  assert.equal(calls(gh, 'pr edit'), 1);
});

on('open', 'reads and writes that wait on one outage are one item, and an answer brings them all forward', async ({ e, gh, s }) => {
  e.cb('config', 'set', 'pr-poll', '600');
  for (const n of [2, 3]) {
    e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', `feat/pr-${n}`, '--title', `PR ${n}`, '--brief', 'Write it.');
    gh.pr(n, { head: e.git('rev-parse', 'main') });
    e.cb('pr', '--task', `demo.${n}`, '--url', `https://github.com/acme/demo/pull/${n}`);
  }
  gh.fail(DOWN);
  approve(e, s.askPrBody(B).id);
  ticks(e);
  const text = item(e, 'github');
  assert.match(text, /PR #7/);
  assert.match(text, /demo\.2, PR #2: read it; demo\.3, PR #3: read it/);
  assert.equal(count(e, 'github'), 1);
  assert.equal(count(e, 'pr-watch') + count(e, 'publish'), 0);
  // The network is back a minute on: the edit is due, the reads not for nine more.
  gh.fail(null);
  advance(e, 65_000);
  await e.tickUntil('the text', () => gh.view(7).body === B);
  await e.tickUntil('the reads', () => rows(e, 'SELECT 1 FROM prs WHERE error IS NOT NULL').length === 0);
  assert.equal(count(e, 'github'), 0);
});

on('open', 'a publish that gets through after it could not brings the others forward, though no read had failed; one that never failed so does not', async ({ e, gh, s }) => {
  // Another task's push, tried often enough to wait half an hour.
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/other', '--title', 'Other', '--brief', 'Write it.');
  const later = '2099-01-01T00:00:00.000Z';
  const db = openDb(join(e.home, 'callboard.db'));
  run(db, "INSERT INTO publishes (task_id, step, commit_sha, status, error, at, before_json, retry_at) VALUES ('demo.2', 'push', 'abc', 'failed', 'Connection timed out', ?, ?, ?)",
    '2026-12-01T00:00:00.000Z', JSON.stringify({ unreachable: { tries: 7, since: '2026-12-01T00:00:00.000Z' } }), later);
  db.close();
  const due = () => rows<{ retry_at: string }>(e, "SELECT retry_at FROM publishes WHERE task_id = 'demo.2'")[0]!.retry_at;
  approve(e, s.askPrBody(B).id);
  await e.tickUntil('the text', () => gh.view(7).body === B);
  ticks(e);
  assert.equal(due(), later, 'it never failed to reach GitHub');
  gh.failEdit(TIMEOUT);
  const C = '## TL;DR\n\nThe best text.\n';
  approve(e, s.askPrBody(C).id);
  ticks(e, 3);
  assert.equal(due(), later, 'it still cannot');
  assert.equal(rows(e, 'SELECT 1 FROM prs WHERE error IS NOT NULL').length, 0, 'every read got through');
  gh.failEdit(null);
  advance(e, 65_000);
  await e.tickUntil('the text', () => gh.view(7).body === C);
  ticks(e);
  assert.notEqual(due(), later);
});

on('open', 'an approved text set by hand on the PR, as [publish] offers, clears the failure with no retry', async ({ e, gh, s }) => {
  gh.failEdit('GraphQL: Resource not accessible by integration (updatePullRequest)');
  const q = s.askPrBody(B);
  approve(e, q.id);
  await e.tickUntil('the failure', () => count(e, 'publish') === 1);
  gh.set(7, { title: 'Change feat/demo', body: B });
  await e.tickUntil('the text seen', () => count(e, 'publish') === 0);
  assert.equal(count(e, 'pr-body-edited'), 0, "the developer's own edit is no one else's");
  assert.deepEqual(rows(e, 'SELECT body_question FROM prs').map((r) => ({ ...(r as object) })), [{ body_question: q.id }]);
  assert.equal(calls(gh, 'pr edit'), 1);
  // Edited after that, it is asked about.
  gh.editBody(7, 'Someone else wrote this.\n');
  await e.tickUntil('the edit seen', () => count(e, 'pr-body-edited') === 1);
});

on('asked', "an open under a new approval is guarded by what an earlier approval's lost open found", async ({ e, gh, s }) => {
  gh.failAfter('create', 'HTTP 502: Bad Gateway');
  gh.failList('headRefOid', 'HTTP 502: Bad Gateway');
  approve(e, 1);
  await e.tickUntil('the failure', () => count(e, 'publish') === 1);
  // The PR that GitHub took is closed, so GitHub itself would let a second one be opened.
  gh.set(7, { state: 'CLOSED' });
  gh.createNumber(8);
  gh.failAfter('create', null);
  gh.failList(null);
  approve(e, s.askPrBody(B).id);
  await e.tickUntil('the second attempt', () => rows(e, "SELECT 1 FROM publishes WHERE step = 'open'").length === 2);
  ticks(e);
  assert.equal(calls(gh, 'pr create'), 1);
  assert.match(item(e, 'pr-closed'), /PR #7 .*was closed without merging/);
  assert.equal(count(e, 'publish'), 0);
});

on('asked', 'a PR that an open lost under an earlier approval made is recorded with that text, and the newer one goes on it', async ({ e, gh, s }) => {
  gh.failAfter('create', 'HTTP 403: Forbidden');
  gh.failList('headRefOid', 'HTTP 403: Forbidden');
  approve(e, 1);
  await e.tickUntil('the failure', () => count(e, 'publish') === 1);
  gh.failAfter('create', null);
  gh.failList(null);
  // The edit waits, so what the PR was recorded with shows.
  gh.failEdit('GraphQL: Something is not right (updatePullRequest)');
  const newer = s.askPrBody(B).id;
  approve(e, newer);
  await e.tickUntil('the PR', () => opened(e));
  assert.deepEqual(rows<{ number: number; body_question: number }>(e, 'SELECT number, body_question FROM prs').map((r) => [r.number, r.body_question]), [[7, 1]], 'with the text it has');
  gh.failEdit(null);
  e.cb('pr', 'retry', s.task);
  await e.tickUntil('the newer text', () => gh.view(7).body === B);
  ticks(e);
  assert.equal(calls(gh, 'pr create'), 1);
  assert.equal(count(e, 'publish') + count(e, 'pr-body-edited'), 0);
  assert.deepEqual(rows<{ q: number }>(e, 'SELECT body_question AS q FROM prs').map((r) => r.q), [newer]);
});

const DROPPED = 'Post "https://api.github.com/graphql": unexpected EOF';

/** From here on each git push gets through to origin, and git then loses the answer and says so; null: it gives it. */
function losePush(e: Env, said: string | null): void {
  const path = join(e.dir, 'gh-bin', 'git');
  if (said === null) return rmSync(path);
  writeFileSync(path, `#!/bin/sh\nPATH="\${PATH#*:}"\nfor a in "$@"; do [ "$a" = push ] && lost=1; done\ngit "$@"; s=$?\n[ -z "$lost" ] && exit $s\necho "${said}" >&2\nexit 128\n`, { mode: 0o755 });
}

on('asked', 'a push GitHub took before the connection broke is done, and one that cannot be checked is tried again by itself', async ({ e, gh, s }) => {
  approve(e, 1);
  await e.tickUntil('the PR', () => opened(e));
  losePush(e, 'fatal: the remote end hung up unexpectedly');
  // Its first try finds the commit on GitHub, and is done; the next one cannot ask.
  const first = s.commit('more.md', 'v2\n');
  s.submit();
  s.review('converged');
  ticks(e);
  assert.deepEqual(rows<{ status: string }>(e, "SELECT status FROM publishes WHERE step = 'push' AND commit_sha = ?", first).map((r) => r.status), ['done']);
  const next = s.commit('more.md', 'v3\n');
  s.submit();
  gh.failRef(DROPPED);
  s.review('converged');
  ticks(e);
  assert.equal(count(e, 'publish'), 0);
  assert.match(item(e, 'github'), /push/);
  losePush(e, null);
  gh.failRef(null);
  advance(e, 65_000);
  // Pushed again, or seen as the PR's head: either way nothing waits on it.
  await e.tickUntil('nothing waiting', () => count(e, 'github') === 0);
  assert.equal(e.git('--git-dir', gh.remote, 'rev-parse', 'refs/heads/feat/demo'), next);
  ticks(e);
  assert.equal(count(e, 'github') + count(e, 'publish'), 0);
});

on('asked', 'an open whose connection broke after GitHub took it is found, and no second PR is opened', async ({ e, gh }) => {
  gh.failAfter('create', DROPPED);
  gh.failList('headRefOid', DROPPED);
  approve(e, 1);
  ticks(e, 3);
  assert.equal(count(e, 'publish'), 0);
  assert.match(item(e, 'github'), /open the PR/);
  gh.failAfter('create', null);
  gh.failList(null);
  advance(e, 65_000);
  await e.tickUntil('the PR', () => opened(e));
  assert.equal(calls(gh, 'pr create'), 1);
});

on('open', 'an edit whose connection broke after GitHub took it is found on the PR, and not made twice', async ({ e, gh, s }) => {
  gh.failAfter('edit', DROPPED);
  gh.failView(null);
  const q = s.askPrBody(B);
  e.cb('config', 'set', 'pr-poll', '86400');
  approve(e, q.id);
  await e.tickUntil('the text on record', () => rows(e, "SELECT 1 FROM publishes WHERE step = 'body' AND status = 'done' AND question_id = ?", q.id).length === 1);
  assert.equal(gh.view(7).body, B);
  assert.equal(calls(gh, 'pr edit'), 1);
  assert.equal(count(e, 'github') + count(e, 'publish'), 0);
});

on('open', 'an edit that did not get through before the connection broke goes by itself', async ({ e, gh, s }) => {
  gh.failEdit(DROPPED);
  approve(e, s.askPrBody(B).id);
  ticks(e, 3);
  assert.equal(count(e, 'publish'), 0);
  assert.match(item(e, 'github'), /set the body you approved/);
  gh.failEdit(null);
  advance(e, 65_000);
  await e.tickUntil('the text', () => gh.view(7).body === B);
});

on('asked', 'a ready whose connection broke after GitHub took it counts once the PR can be read', async ({ e, gh, s }) => {
  e.cb('answer', 'Q1', '--approve', '--draft');
  await e.tickUntil('the draft', () => opened(e));
  e.cb('config', 'set', 'pr-poll', '86400');
  ticks(e);
  gh.failAfter('ready', DROPPED);
  e.cb('pr', 'ready', s.task);
  await e.tickUntil('the ready on record', () => rows(e, "SELECT 1 FROM publishes WHERE step = 'ready' AND status = 'done'").length === 1);
  assert.equal(calls(gh, 'pr ready'), 1);
  assert.equal(count(e, 'github') + count(e, 'publish'), 0);
});

on('asked', 'a ready that did not get through before the connection broke goes by itself', async ({ e, gh, s }) => {
  e.cb('answer', 'Q1', '--approve', '--draft');
  await e.tickUntil('the draft', () => opened(e));
  ticks(e);
  gh.failReady(DROPPED);
  e.cb('pr', 'ready', s.task);
  ticks(e, 3);
  assert.equal(count(e, 'publish'), 0);
  assert.match(item(e, 'github'), /ready/);
  gh.failReady(null);
  advance(e, 65_000);
  await e.tickUntil('ready', () => gh.view(7)['isDraft'] === false);
});

on('open', 'a read whose connection broke is in the one [github] item, not [pr-watch]', ({ e, gh }) => {
  gh.fail(DROPPED);
  ticks(e);
  assert.match(item(e, 'github'), /demo\.1, PR #7: read it/);
  assert.equal(count(e, 'pr-watch'), 0);
});

test('when GitHub cannot be reached', async (t) => {
  const e = setup(t);
  const gh = fakeGh(e, { here: true });
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('config', 'set', 'pr-poll', '0');
  const s = seededConverged(e, { task });
  await e.tickUntil('the PR-body prompt', () => rows(e, "SELECT 1 FROM handoffs WHERE kind = 'pr-body'").length === 1);
  s.askPrBody(A);
  const asked = savedHome(t, e);
  approve(e, 1);
  await e.tickUntil('the PR opened and read', () => rows(e, 'SELECT 1 FROM prs WHERE body IS NOT NULL').length === 1);
  const states = { asked, open: savedHome(t, e) };
  for (const c of cases) {
    await t.test(c.name, async () => {
      states[c.from]();
      await c.fn({ e, gh, s });
    });
  }
});
