// A GitHub that cannot be reached: what the developer approved is published
// once it can be, with no retry of theirs, never twice and never over text
// someone else wrote; one outage is one attention item; and one call GitHub
// answers brings what waits forward. Beside it, what they did by hand
// counts, and an open lost under one approval guards the next one's. No
// session runs: the task converges seeded, with fake gh and a bare origin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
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
  assert.equal(calls(gh, 'pr create'), 1);
  assert.match(item(e, 'publish'), /an earlier attempt may have opened one.*#7/);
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
