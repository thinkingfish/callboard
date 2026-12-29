// A draft PR opened when the review converges, before the developer approves
// its title and body (pr.draft-at-convergence), and the approval that marks
// it ready, with no session: tasks converge seeded (seededConverged), with
// fake gh and a bare origin. Also a draft anyone else opened: nobody is told
// to merge one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../src/db.ts';
import { mergeWait } from '../src/view.ts';
import { basicInitiative, fakeGh, rows, seededConverged, seededPair, setup, type Env, type FakeGh, type Seeded } from './helpers.ts';

/** What a converged task's merge waits on, as a delegate's attention has it. */
function waitOf(e: Env, task: string, commit: string): string | undefined {
  const db = openDb(join(e.home, 'callboard.db'));
  try {
    return mergeWait(db, task, commit);
  } finally {
    db.close();
  }
}

test('a draft PR recorded by hand is not yours to merge until it is marked ready', (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('config', 'set', 'pr-poll', '0');
  seededConverged(e, { task });
  const commit = e.git('rev-parse', 'feat/demo');
  gh.pr(5, { head: commit, checks: 'passing', headRef: 'feat/demo' });
  gh.set(5, { isDraft: true });
  e.cb('pr', '--task', task, '--url', 'https://github.com/acme/demo/pull/5');
  e.cb('tick');
  assert.match(e.cb('status'), /PR {6}PR #5 draft · checks passing/);
  assert.equal(waitOf(e, task, commit), 'PR #5, a draft, to be marked ready (gh pr ready https://github.com/acme/demo/pull/5), then your merge of it');
  gh.set(5, { isDraft: false });
  e.cb('tick');
  assert.match(e.cb('status'), /PR {6}PR #5 open · checks passing/);
  assert.equal(waitOf(e, task, commit), 'your merge of PR #5');
});

test("the Check line of a draft says first that it is not to merge yet", (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('config', 'set', 'pr-poll', '0');
  writeFileSync(join(e.repo, 'package.json'), JSON.stringify({ name: 'demo', scripts: { check: 'true' } }));
  e.git('add', 'package.json');
  e.git('commit', '-qm', 'Add a check');
  seededConverged(e, { task });
  gh.pr(5, { head: e.git('rev-parse', 'feat/demo'), headRef: 'feat/demo' });
  gh.set(5, { isDraft: true });
  e.cb('pr', '--task', task, '--url', 'https://github.com/acme/demo/pull/5');
  e.cb('tick');
  assert.match(e.cb('status'), /Check {3}Not to merge yet: PR #5 is a draft \(to mark it ready: gh pr ready https:\/\/github\.com\/acme\/demo\/pull\/5\)\. /);
  gh.set(5, { isDraft: false });
  e.cb('tick');
  assert.match(e.cb('status'), /Check {3}/);
  assert.doesNotMatch(e.cb('status'), /Not to merge yet/);
});

const DRAFTS = 'pr.draft-at-convergence';

test('the setting is a workspace\'s or a repository\'s, never global or an initiative\'s; a repository\'s off goes before its workspace\'s on; status says what it does and where it came from', (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  for (const layer of [[], ['--initiative', 'demo']]) {
    const r = e.cbRaw({}, 'pref', 'set', ...layer, DRAFTS, 'on');
    assert.notEqual(r.status, 0);
    assert.match(r.out, /pr\.draft-at-convergence is set only on a workspace or repo layer: it makes work public before you approve its text/);
  }
  seededPair(e, task);
  assert.doesNotMatch(e.cb('status'), /none yet: Callboard opens a draft/);
  e.cb('pref', 'set', '--workspace', 'acme', DRAFTS, 'on');
  assert.match(e.cb('status'), /PR {6}none yet: Callboard opens a draft once the review converges \(pr\.draft-at-convergence, workspace acme\)/);
  e.cb('pref', 'set', '--repo', e.repo, DRAFTS, 'off');
  assert.doesNotMatch(e.cb('status'), /none yet: Callboard opens a draft/);
  e.cb('pref', 'unset', '--repo', e.repo, DRAFTS);
  assert.match(e.cb('status'), /workspace acme\)/);
  e.cb('delivery', 'off', 'demo');
  assert.doesNotMatch(e.cb('status'), /none yet: Callboard opens a draft/, 'with delivery off, Callboard only predicts');
});

const PLACEHOLDER = 'Callboard opened this draft when the review of its commits converged, so that CI can run. ' +
  'The title and description are placeholders until the maintainer approves them. Please do not merge it yet.';

/** A pair task with its worktree made and delivery on, fake gh, and drafts at convergence on for its workspace (unless off is asked). */
function drafting(e: Env, o: { off?: true } = {}): { task: string; gh: FakeGh; s: Seeded } {
  const gh = fakeGh(e);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('config', 'set', 'pr-poll', '0');
  if (!o.off) e.cb('pref', 'set', '--workspace', 'acme', DRAFTS, 'on');
  return { task, gh, s: seededPair(e, task) };
}

/** The commit feat/demo is at where origin pushes, or null. */
function onOrigin(e: Env, gh: FakeGh, branch = 'feat/demo'): string | null {
  try {
    return e.git('--git-dir', gh.remote, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`);
  } catch {
    return null;
  }
}

const creates = (gh: FakeGh) => gh.calls().filter((c) => c.startsWith('pr create'));
const draftOpen = (e: Env) => rows(e, 'SELECT 1 FROM prs WHERE number = 7').length === 1;

test('a converged review is pushed and opened as a draft whose text gives nothing of the task away; a later converged commit goes to it, an unconverged one does not', async (t) => {
  const e = setup(t);
  const { task, gh, s } = drafting(e);
  s.commit('draft.md', 'v1\n');
  s.submit();
  e.cb('tick');
  assert.equal(onOrigin(e, gh), null, 'nothing is pushed before the review converges');
  s.review('converged');
  await e.tickUntil('the draft', () => draftOpen(e));
  assert.deepEqual(creates(gh), [`pr create --repo acme/demo --base main --head feat/demo --title Draft: feat/demo --body ${PLACEHOLDER} --draft`]);
  assert.equal(onOrigin(e, gh), e.git('rev-parse', 'feat/demo'));
  assert.equal(gh.view(7)['isDraft'], true);
  e.cb('tick');
  assert.match(e.cb('status'), /PR {6}PR #7 draft · title and body not approved yet/);
  assert.match(e.cb('status'), /Not to merge yet: you have not approved the title and body of PR #7, a draft\./);

  const first = onOrigin(e, gh);
  s.commit('draft.md', 'v2\n');
  s.submit();
  s.review('findings');
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.equal(onOrigin(e, gh), first, 'an unconverged commit stays here');
  const next = s.commit('draft.md', 'v3\n');
  s.reply('1. fixed');
  s.review('converged');
  await e.tickUntil('the push', () => onOrigin(e, gh) === next);
  assert.equal(creates(gh).length, 1);
  assert.equal(rows(e, "SELECT 1 FROM publishes WHERE task_id = ? AND status = 'failed'", task).length, 0);
});

test('nothing is published before an approval when the setting is off, delivery is off, the task is parked, or only a plan converged', (t) => {
  const e = setup(t);
  const { task, gh, s } = drafting(e, { off: true });
  const quiet = (why: string) => {
    for (let i = 0; i < 2; i++) e.cb('tick');
    assert.equal(onOrigin(e, gh), null, why);
    assert.deepEqual(creates(gh), [], why);
  };
  s.converge();
  quiet('the setting is off');
  // On afterwards: what had converged is not published, and status promises nothing.
  e.cb('pref', 'set', '--workspace', 'acme', DRAFTS, 'on');
  quiet('it converged before the setting was on');
  assert.doesNotMatch(e.cb('status'), /none yet: Callboard opens a draft/);
  s.commit('plan.md', 'a plan\n');
  s.submit({ plan: true });
  s.review('converged');
  quiet('a plan is not what the PR is for');
  e.cb('delivery', 'off', 'demo');
  s.commit('draft.md', 'v2\n');
  s.submit();
  s.review('converged');
  quiet('with delivery off, Callboard only predicts');
  // Parked, as callboard park records it for a task whose sessions ran.
  const db = openDb(join(e.home, 'callboard.db'));
  db.prepare("UPDATE tasks SET parked_at = '2026-12-01T09:00:00.000Z', parked_how = 'park' WHERE id = ?").run(task);
  db.close();
  e.cb('delivery', 'on', 'demo');
  quiet('a parked task is set aside');
});

test('removing a repository\'s off publishes nothing that converged under it; the next convergence opens the draft', async (t) => {
  const e = setup(t);
  const { gh, s } = drafting(e);
  e.cb('pref', 'set', '--repo', e.repo, DRAFTS, 'off');
  s.converge();
  e.cb('pref', 'unset', '--repo', e.repo, DRAFTS);
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.equal(onOrigin(e, gh), null);
  assert.deepEqual(creates(gh), []);
  s.commit('draft.md', 'v2\n');
  s.submit();
  s.review('converged');
  await e.tickUntil('the draft', () => draftOpen(e));
});

test('the setting turned off again stops the pushes to a draft not approved yet, and leaves the draft', async (t) => {
  const e = setup(t);
  const { gh, s } = drafting(e);
  s.converge();
  await e.tickUntil('the draft', () => draftOpen(e));
  const first = onOrigin(e, gh);
  e.cb('pref', 'set', '--workspace', 'acme', DRAFTS, 'off');
  s.commit('draft.md', 'v2\n');
  s.submit();
  s.review('converged');
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.equal(onOrigin(e, gh), first);
  assert.match(e.cb('status'), /PR #7 draft/);
});

test('a private name in a commit, or in the branch name the draft would carry, holds the push and the draft', (t) => {
  const e = setup(t);
  const { gh, s } = drafting(e);
  e.cb('pref', 'set', 'privacy.names', 'orchardco');
  s.converge({ files: [{ file: 'draft.md', text: 'for OrchardCo\n', message: 'Draft' }] });
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.equal(onOrigin(e, gh), null);
  assert.deepEqual(creates(gh), []);
  assert.match(e.cb('attention'), /\[private-name\]/);
  // The name on a later list, held by the branch alone.
  const e2 = setup(t);
  const two = drafting(e2);
  e2.cb('pref', 'set', 'privacy.names', 'demo');
  two.s.converge();
  for (let i = 0; i < 2; i++) e2.cb('tick');
  assert.equal(onOrigin(e2, two.gh), null);
  assert.deepEqual(creates(two.gh), []);
});

test('a draft whose answer was lost is found by its text and not opened again; one GitHub refused waits for a retry, also when a newer commit converges', async (t) => {
  const e = setup(t);
  const { gh, s } = drafting(e);
  gh.failCreate('GraphQL: Draft pull requests are not supported in this repository.');
  s.converge();
  await e.tickUntil('the refusal', () => /\[publish\]/.test(e.cb('attention')));
  assert.match(e.cb('attention'), /Callboard could not open a draft PR for feat\/demo: GraphQL: Draft pull requests are not supported in this repository\.\. It tries again only when you ask/);
  assert.match(e.cb('attention'), /→ [^\n]*callboard pr retry demo\.1, or turn drafts off: callboard pref set --repo [^\n]* pr\.draft-at-convergence off/);
  assert.doesNotMatch(e.cb('attention'), /gh pr create/, 'a PR opened by hand would not wait for the approval');
  const next = s.commit('draft.md', 'v2\n');
  s.submit();
  s.review('converged');
  await e.tickUntil('the newer commit pushed', () => onOrigin(e, gh) === next);
  e.cb('tick');
  assert.equal(creates(gh).length, 1, 'not opened again by itself');
  gh.failCreate(null);
  gh.lose('create');
  e.cb('pr', 'retry', 'demo.1');
  await e.tickUntil('the draft found', () => draftOpen(e));
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.equal(creates(gh).length, 2);
  assert.match(e.cb('status'), /PR #7 draft · title and body not approved yet/);
  assert.doesNotMatch(e.cb('attention'), /\[publish\]/);
});
