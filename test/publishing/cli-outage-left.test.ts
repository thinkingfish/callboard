// A publish that GitHub could not be reached for, on a task that then
// changes: [github] names it only while Callboard is to try it again, whether
// GitHub answers by then or not, and names it again once it applies again; and
// so does [publish] for one that GitHub refused. No
// session runs: the task converges seeded, with fake gh and a bare origin.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../../src/db.ts';
import { run } from '../../src/store.ts';
import { advance, basicInitiative, clockNow, fakeGh, rows, savedHome, seededConverged, seededPair, setup, type Env, type FakeGh, type Seeded } from '../helpers.ts';

const TIMEOUT = 'Post "https://api.github.com/graphql": dial tcp 140.82.112.6:443: i/o timeout';
const NO_ROUTE = 'ssh: connect to host github.com port 22: Connection timed out';
const A = '## TL;DR\n\nThe change.\n';
const READY = /demo\.1, PR #7: mark PR #7 ready/;
const B = '## TL;DR\n\nA better text.\n';

/** The [github] item's text, or '' while there is none. */
const github = (e: Env) => /\[github\][^\n]*\n {3}([^\n]*)/.exec(e.cb('attention'))?.[1] ?? '';
/** The [publish] item's text, or '' while there is none. */
const publish = (e: Env) => /\[publish\][^\n]*\n {3}([^\n]*)/.exec(e.cb('attention'))?.[1] ?? '';
const REFUSED = 'GraphQL: Resource not accessible by integration (updatePullRequest)';
const ticks = (e: Env, n = 2) => {
  for (let i = 0; i < n; i++) e.cb('tick');
};
const approve = (e: Env, id: number) => e.cb('answer', `Q${id}`, '--approve');

/** Git pushes fail as they do with the network down (msg), before they reach origin, whose own words git would mark as the remote's; or go through again (null). */
function failPush(e: Env, msg: string | null): void {
  const path = join(e.dir, 'gh-bin', 'git');
  if (msg === null) rmSync(path);
  else writeFileSync(path, `#!/bin/sh\nPATH="\${PATH#*:}"\nfor a in "$@"; do [ "$a" = push ] && { echo '${msg}' >&2; exit 128; }; done\nexec git "$@"\n`, { mode: 0o755 });
}

/** The answer to an open is lost, and so is the look for the PR it made (msg); or both arrive again (null). */
function failOpen(gh: FakeGh, msg: string | null): void {
  gh.failAfter('create', msg);
  gh.failList(msg && 'headRefOid', msg ?? undefined);
}

interface Home { e: Env; gh: FakeGh; s: Seeded }

/** Runs each case as a subtest, from the saved home it names. */
async function each<S extends string>(t: TestContext, h: Home, states: Record<S, () => void>, cases: [S, string, (h: Home) => Promise<void> | void][]): Promise<void> {
  for (const [from, name, fn] of cases) {
    await t.test(name, async () => {
      states[from]();
      await fn(h);
    });
  }
}

test('a publish that waits for GitHub leaves [github] when the task changes', async (t) => {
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
  const open = savedHome(t, e);

  await each(t, { e, gh, s }, { asked, open }, [
    ['open', 'a push, once a new submission reopened the review; what converges then is pushed', async () => {
      failPush(e, NO_ROUTE);
      s.commit('draft.md', 'draft v2\n');
      s.submit();
      s.review('converged');
      assert.match(github(e), /demo\.1, PR #7: push /);
      s.commit('draft.md', 'draft v3\n');
      s.submit();
      failPush(e, null);
      e.cb('tick');
      assert.equal(github(e), '');
      const head = e.git('rev-parse', 'feat/demo');
      s.review('converged');
      await e.tickUntil('the push', () => rows(e, `SELECT 1 FROM publishes WHERE step = 'push' AND status = 'done' AND commit_sha = '${head}'`).length === 1);
      assert.equal(github(e), '');
    }],
    ['open', 'a push, while its commit holds a name marked private', () => {
      failPush(e, NO_ROUTE);
      s.commit('draft.md', 'draft for Umbrella\n');
      s.submit();
      s.review('converged');
      assert.match(github(e), /demo\.1, PR #7: push /);
      e.cb('pref', 'set', 'privacy.names', 'Umbrella');
      e.cb('tick');
      assert.equal(github(e), '');
      e.cb('pref', 'unset', 'privacy.names');
      assert.match(github(e), /demo\.1, PR #7: push /, 'it is tried again');
    }],
    ['asked', 'an open, once a new submission reopened the review: its approval counts no more, and the next one opens the PR', async () => {
      failOpen(gh, TIMEOUT);
      approve(e, 1);
      ticks(e, 3);
      assert.match(github(e), /demo\.1: open the PR for feat\/demo/);
      s.commit('draft.md', 'draft v2\n');
      s.submit();
      e.cb('tick');
      assert.equal(github(e), '');
      s.review('converged');
      ticks(e);
      assert.equal(github(e), '', 'nothing is opened with the older approval');
      approve(e, 2);
      ticks(e, 3);
      assert.match(github(e), /demo\.1: open the PR for feat\/demo/);
      failOpen(gh, null);
      advance(e, 65_000);
      await e.tickUntil('the PR', () => rows(e, 'SELECT 1 FROM prs').length === 1);
      assert.equal(github(e), '');
    }],
    ...(['CLOSED', 'MERGED'] as const).flatMap((state): ['open', string, () => Promise<void>][] => [
      ['open', `a text, once the PR is ${state.toLowerCase()}`, async () => {
        gh.failEdit(TIMEOUT);
        approve(e, s.askPrBody(B).id);
        ticks(e);
        assert.match(github(e), /demo\.1, PR #7: set the body/);
        gh.set(7, { state });
        gh.failEdit(null);
        await e.tickUntil('the PR read', () => rows(e, `SELECT 1 FROM prs WHERE state = '${state}'`).length === 1);
        assert.equal(github(e), '');
        if (state === 'MERGED') return;
        gh.set(7, { state: 'OPEN' });
        // A closed PR is read every ten minutes.
        advance(e, 601_000);
        gh.failEdit(TIMEOUT);
        await e.tickUntil('the PR read', () => rows(e, "SELECT 1 FROM prs WHERE state = 'OPEN'").length === 1);
        assert.match(github(e), /demo\.1, PR #7: set the body/, 'reopened, it is tried again');
      }],
      ['open', `marking it ready, once the PR is ${state.toLowerCase()}`, async () => {
        gh.set(7, { isDraft: true });
        ticks(e);
        gh.failReady(TIMEOUT);
        e.cb('pr', 'ready', s.task);
        ticks(e, 3);
        assert.match(github(e), READY);
        gh.set(7, { state });
        gh.failReady(null);
        await e.tickUntil('the PR read', () => rows(e, `SELECT 1 FROM prs WHERE state = '${state}'`).length === 1);
        assert.equal(github(e), '');
      }],
    ]),
    ['open', 'marking it ready, while another commit is on the PR', async () => {
      gh.set(7, { isDraft: true });
      ticks(e);
      gh.failReady(TIMEOUT);
      e.cb('pr', 'ready', s.task);
      ticks(e, 3);
      assert.match(github(e), READY);
      const head = e.git('rev-parse', 'feat/demo');
      const headIs = (oid: string) => e.tickUntil('the head read', () => rows(e, `SELECT 1 FROM prs WHERE head_oid = '${oid}'`).length === 1);
      gh.set(7, { headRefOid: 'b'.repeat(40) });
      await headIs('b'.repeat(40));
      assert.equal(github(e), '');
      gh.failReady(null);
      advance(e, 65_000);
      ticks(e, 3);
      assert.equal(github(e), '');
      assert.equal(gh.view(7)['isDraft'], true, 'no pass marks it ready');
      gh.failReady(TIMEOUT);
      gh.set(7, { headRefOid: head });
      await headIs(head);
      assert.match(github(e), READY, 'it is tried again');
      gh.failReady(null);
      advance(e, 180_000);
      await e.tickUntil('ready', () => gh.view(7)['isDraft'] === false);
      ticks(e);
      assert.equal(github(e), '');
    }],
    ['open', 'marking it ready stays while the PR could not be read since the push', async () => {
      gh.set(7, { isDraft: true });
      ticks(e);
      gh.failReady(TIMEOUT);
      e.cb('pr', 'ready', s.task);
      ticks(e, 3);
      const head = s.commit('draft.md', 'draft v2\n');
      gh.failView(TIMEOUT);
      s.submit();
      s.review('converged');
      await e.tickUntil('the push', () => rows(e, `SELECT 1 FROM publishes WHERE step = 'push' AND status = 'done' AND commit_sha = '${head}'`).length === 1);
      ticks(e);
      assert.equal(rows(e, `SELECT 1 FROM prs WHERE head_oid = '${head}'`).length, 0, 'the head on record is from before the push');
      assert.match(github(e), READY);
    }],
    ['open', 'a push that no longer applies does not hide a refusal that waits for the developer', () => {
      failPush(e, NO_ROUTE);
      gh.failEdit('GraphQL: Resource not accessible by integration (updatePullRequest)');
      s.commit('draft.md', 'draft v2\n');
      s.submit();
      s.review('converged');
      approve(e, s.askPrBody(B).id);
      ticks(e);
      assert.match(github(e), /demo\.1, PR #7: push /);
      // Findings on the same commit: the approval still counts, and there is nothing to push.
      s.review('findings');
      ticks(e);
      assert.equal(github(e), '');
      assert.match(e.cb('attention'), /\[publish\][^\n]*\n[^\n]*could not set the body/);
    }],
  ]);
});

test('a publish GitHub refused leaves [publish] once pr retry would do nothing, and comes back when it applies again', async (t) => {
  const e = setup(t);
  const gh = fakeGh(e, { here: true });
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('config', 'set', 'pr-poll', '0');
  const s = seededConverged(e, { task });
  await e.tickUntil('the PR-body prompt', () => rows(e, "SELECT 1 FROM handoffs WHERE kind = 'pr-body'").length === 1);
  s.askPrBody(A);
  approve(e, 1);
  await e.tickUntil('the PR opened and read', () => rows(e, 'SELECT 1 FROM prs WHERE body IS NOT NULL').length === 1);
  const open = savedHome(t, e);
  const stateIs = (state: string) => e.tickUntil('the PR read', () => rows(e, 'SELECT 1 FROM prs WHERE state = ?', state).length === 1);

  await each(t, { e, gh, s }, { open }, [
    ['open', 'an edit, while the PR is closed', async () => {
      gh.failEdit(REFUSED);
      approve(e, s.askPrBody(B).id);
      ticks(e);
      assert.match(publish(e), /could not set the body/);
      gh.set(7, { state: 'CLOSED' });
      await stateIs('CLOSED');
      assert.equal(publish(e), '');
      gh.set(7, { state: 'OPEN' });
      // A closed PR is read every ten minutes.
      advance(e, 601_000);
      await stateIs('OPEN');
      assert.match(publish(e), /could not set the body/);
      gh.failEdit(null);
      e.cb('pr', 'retry', task);
      await e.tickUntil('the text', () => gh.view(7).body === B);
      assert.equal(publish(e), '');
    }],
    ['open', 'an edit, once the PR merged', async () => {
      gh.failEdit(REFUSED);
      approve(e, s.askPrBody(B).id);
      ticks(e);
      assert.match(publish(e), /could not set the body/);
      gh.set(7, { state: 'MERGED' });
      await stateIs('MERGED');
      assert.equal(publish(e), '');
    }],
    ['open', 'marking it ready, once the PR is closed', async () => {
      gh.set(7, { isDraft: true });
      ticks(e);
      gh.failReady(REFUSED);
      e.cb('pr', 'ready', task);
      ticks(e, 3);
      assert.match(publish(e), /could not mark PR #7 ready/);
      gh.set(7, { state: 'CLOSED' });
      await stateIs('CLOSED');
      assert.equal(publish(e), '');
    }],
    ['open', 'a push, once a new submission reopened the review', () => {
      failPush(e, 'ERROR: Permission to acme/demo.git denied to dev.');
      s.commit('draft.md', 'draft v2\n');
      s.submit();
      s.review('converged');
      ticks(e);
      assert.match(publish(e), /could not push [0-9a-f]{10}, the converged commit/);
      s.commit('draft.md', 'draft v3\n');
      s.submit();
      e.cb('tick');
      assert.equal(publish(e), '');
      failPush(e, null);
      s.review('converged');
      ticks(e);
      assert.equal(publish(e), '', 'what converged then is pushed');
      assert.equal(e.git('--git-dir', gh.remote, 'rev-parse', 'refs/heads/feat/demo'), e.git('rev-parse', 'feat/demo'));
    }],
    ['open', 'an edit, once a new submission reopened the review: its approval counts no more, and the next one sets the text', () => {
      gh.failEdit(REFUSED);
      approve(e, s.askPrBody(B).id);
      ticks(e);
      s.commit('draft.md', 'draft v2\n');
      s.submit();
      ticks(e);
      assert.equal(publish(e), '');
      gh.failEdit(null);
      s.review('converged');
      ticks(e);
      assert.equal(gh.view(7).body, A, 'not with the older approval');
      const [again] = rows<{ id: number }>(e, "SELECT id FROM questions WHERE kind = 'pr-body' AND status = 'open'");
      approve(e, again!.id);
      ticks(e);
      assert.equal(gh.view(7).body, B);
      assert.equal(publish(e), '');
    }],
    ['open', 'an edit refused behind a push that is refused too: the push comes first, and the edit after it', () => {
      gh.failEdit(REFUSED);
      failPush(e, 'ERROR: Permission to acme/demo.git denied to dev.');
      s.commit('draft.md', 'draft v2\n');
      s.submit();
      s.review('converged');
      approve(e, s.askPrBody(B).id);
      ticks(e);
      assert.match(publish(e), /could not push/);
      failPush(e, null);
      e.cb('pr', 'retry', task);
      ticks(e, 3);
      assert.match(publish(e), /could not set the body/);
    }],
  ]);
});

test('a draft that waits for GitHub leaves [github] when the task may not have one', async (t) => {
  const e = setup(t);
  const gh = fakeGh(e, { here: true });
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('config', 'set', 'pr-poll', '0');
  e.cb('pref', 'set', '--workspace', 'acme', 'pr.draft-at-convergence', 'on');
  failOpen(gh, TIMEOUT);
  const s = seededPair(e, task).converge();
  ticks(e);
  const lost = savedHome(t, e);
  const DRAFT = /demo\.1: open a draft PR for feat\/demo/;
  assert.match(github(e), DRAFT);
  // As callboard park and resume leave the task, which need a session to act on.
  const now = () => new Date(clockNow(e)).toISOString();
  const park = (at: string | null) => {
    const db = openDb(join(e.home, 'callboard.db'));
    run(db, "UPDATE tasks SET parked_at = ?, parked_how = 'park' WHERE id = ?", at, task);
    db.close();
  };
  const goes = (change: () => void, back: () => void) => () => {
    change();
    assert.equal(github(e), '');
    failOpen(gh, null);
    ticks(e);
    assert.equal(github(e), '');
    failOpen(gh, TIMEOUT);
    back();
    assert.match(github(e), DRAFT, 'it is tried again');
  };
  await each(t, { e, gh, s }, { lost }, [
    ['lost', 'parked, until it is resumed', goes(() => park(now()), () => park(null))],
    ['lost', 'delivery off, until it is on', goes(() => e.cb('delivery', 'off', 'demo'), () => e.cb('delivery', 'on', 'demo'))],
    ['lost', 'a new submission that reopened the review', () => {
      s.commit('draft.md', 'draft v2\n');
      s.submit();
      e.cb('tick');
      assert.equal(github(e), '');
    }],
  ]);
});
