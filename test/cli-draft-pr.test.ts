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
import { basicInitiative, fakeGh, seededConverged, seededPair, setup, type Env } from './helpers.ts';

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
