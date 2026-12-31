// When a stacked task's PR may be merged and when its work is known to be
// where it should: a PR opened by an approval, a cut git cannot tell, a base
// read from the wrong place, and a merge Callboard sees only in git
// (test/stack.ts sets the stack up).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { execFileSync } from '../src/spawn.ts';
import { join } from 'node:path';
import { checkBase } from '../src/cut.ts';
import { needView } from '../src/scope.ts';
import { merge, onTwo, promptsOf, rebase, runOnTwo, stack, type Stack } from './stack.ts';
import { advance } from './helpers.ts';

const ticks = (s: Stack, n = 3) => { for (let i = 0; i < n; i++) s.e.cb('tick'); };

test('with drafts off, a PR approved as ready while it goes into the branch below opens as a draft, and is ready at the bottom', (t) => {
  const s = stack(t, 2, { drafts: 'off' });
  const a = s.start(1).converge({ files: [{ file: 'one.md', text: '1\n' }] });
  s.e.cb('answer', `Q${a.askPrBody().id}`, '--approve', '--ready');
  ticks(s);
  const cut = s.e.git('rev-parse', a.branch);
  s.gh.createNumber(8);
  const b = s.start(2).converge({ files: [{ file: 'two.md', text: '2\n' }] });
  s.e.cb('answer', `Q${b.askPrBody().id}`, '--approve', '--ready');
  ticks(s);
  assert.equal(s.gh.view(8)['baseRefName'], 'feat/demo');
  assert.equal(s.gh.view(8)['isDraft'], true);
  const squash = merge(s, 7, 'feat/demo');
  ticks(s);
  assert.equal(s.gh.view(8)['isDraft'], true);
  rebase(s, b, squash, cut);
  ticks(s, 4);
  assert.deepEqual(s.shown(8), ['two.md']);
  assert.equal(s.gh.view(8)['isDraft'], false);
});

test('a task started early is not marked ready while it waits for the one below, and a PR that is ready never goes into that branch', (t) => {
  const s = stack(t, 2);
  const main = s.e.git('rev-parse', 'main');
  const b = s.start(2);
  s.gh.createNumber(8);
  b.converge({ files: [{ file: 'two.md', text: '2\n' }] });
  s.e.cb('answer', `Q${b.askPrBody().id}`, '--approve', '--ready');
  ticks(s);
  assert.equal(s.gh.view(8)['isDraft'], true);
  assert.match(s.e.cb('pr', 'ready', 'demo.2'), /Callboard marks PR #8 ready for review once nothing below it is left to merge: it waits for demo\.1, below it/);
  // Someone marks it ready on GitHub all the same.
  s.gh.set(8, { isDraft: false });
  s.gh.createNumber(7);
  const a = s.start(1).converge({ files: [{ file: 'one.md', text: '1\n' }] });
  ticks(s);
  assert.equal(s.gh.view(8)['baseRefName'], 'main');
  assert.match(s.e.cb('attention'), /PR #8 is ready for review, so it could be merged into feat\/demo[\s\S]*gh pr ready --undo https:\/\/github\.com\/acme\/demo\/pull\/8/);
  s.gh.set(8, { isDraft: true });
  s.e.cb('pr', 'retry', 'demo.2');
  ticks(s);
  assert.equal(s.gh.view(8)['baseRefName'], 'feat/demo');
  rebase(s, b, s.e.git('rev-parse', a.branch), main);
  ticks(s);
  assert.deepEqual(s.shown(8), ['two.md']);
});

onTwo('work of a dropped task that a merge of the base hides is still found, and asked to go', (s) => {
  // main moves, and demo.2 takes it in; then its link to demo.1 is cleared.
  const scope = join(s.e.dir, 'scope.json');
  writeFileSync(scope, JSON.stringify({ quick: 'true', unit: ['test/*'], classes: [{ name: 'docs', check: 'quick', paths: ['*.md'] }] }));
  const blob = s.e.git('hash-object', '-w', scope);
  const index = { ...process.env, GIT_INDEX_FILE: join(s.e.dir, 'index') };
  const git = (...a: string[]) => execFileSync('git', a, { cwd: s.e.repo, env: index, encoding: 'utf8' }).trim();
  git('read-tree', 'main');
  git('update-index', '--add', '--cacheinfo', `100644,${blob},check-scope.json`);
  s.e.git('push', '-q', s.gh.remote, `${s.e.git('commit-tree', '-p', 'main', '-m', 'Newer', git('write-tree'))}:refs/heads/main`);
  s.e.git('fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main');
  s.e.git('-C', s.b.worktree, 'merge', '-q', '--no-edit', 'origin/main');
  s.b.submit();
  ticks(s, 1);
  s.b.review('converged');
  ticks(s, 1);
  assert.equal(s.there('feat/two'), s.e.git('rev-parse', 'feat/two'));
  // Neither demo.1's commit nor main's holds the other, so git cannot say where demo.2's own commits start: a check then runs in full.
  const need = needView(s.b.worktree, 'HEAD', checkBase(s.b.worktree, 'demo.2'));
  assert.deepEqual([need?.need.kind, need?.why], ['full', ["cannot tell what it needs: git does not tell where the change's own commits start"]]);
  s.e.cb('task', 'after', 'demo.2', '--clear', 'demo.1');
  ticks(s);
  assert.equal(promptsOf(s.e, 'demo.2', 'restack').length, 1);
  assert.match(s.e.cb('status', 'demo.2'), /it is to be rebased onto main/);
});

test('with drafts off, a commit that only an old copy of the base holds is not published by the PR above', (t) => {
  const s = stack(t, 2, { drafts: 'off' });
  const a = s.start(1).converge({ files: [{ file: 'one.md', text: 'not public\n' }] });
  const cut = s.e.git('rev-parse', a.branch);
  const b = s.start(2).converge({ files: [{ file: 'two.md', text: '2\n' }] });
  // origin/main is as another repository had it, before origin pointed here.
  const q = b.askPrBody().id;
  s.e.git('update-ref', 'refs/remotes/origin/main', cut);
  s.e.cb('answer', `Q${q}`, '--approve');
  ticks(s);
  assert.equal(s.there('feat/two'), null);
});

test('a task whose lower one was merged by hand, with no PR, starts from the base and may be merged', (t) => {
  const s = stack(t, 2, { drafts: 'off' });
  s.start(1).converge({ files: [{ file: 'one.md', text: '1\n' }] });
  s.e.git('merge', '-q', '--no-ff', '--no-edit', 'feat/demo');
  s.e.git('push', '-q', s.gh.remote, 'main');
  assert.ok(s.ready().includes('demo.2'));
  s.gh.createNumber(8);
  const b = s.start(2).converge({ files: [{ file: 'two.md', text: '2\n' }] });
  ticks(s);
  s.e.cb('answer', `Q${b.askPrBody().id}`, '--approve');
  ticks(s);
  assert.equal(s.gh.view(8)['baseRefName'], 'main');
  assert.doesNotMatch(s.e.cb('status', 'demo.2'), /waits for/);
});

test('a task waiting for one in another repository can start once that PR merged, before it closes', (t) => {
  const s = stack(t, 1);
  const other = `${s.e.dir}/other`;
  s.e.git('clone', '-q', s.e.repo, other);
  s.e.cb('task', 'add', 'demo', '--repo', other, '--branch', 'feat/two', '--title', 'Task 2', '--brief', 'Go on.', '--after', 'demo.1');
  s.start(1).converge({ files: [{ file: 'one.md', text: '1\n' }] });
  merge(s, 7, 'feat/demo');
  ticks(s, 1);
  assert.ok(existsSync(other));
  assert.match(s.e.cb('status', 'demo.1'), /merged/);
  assert.ok(s.ready().includes('demo.2'));
});

onTwo('one merged into the branch of another task does not let what waits for it start', (s) => {
  s.e.cb('task', 'add', 'demo', '--repo', s.e.repo, '--branch', 'feat/three', '--title', 'Task 3', '--brief', 'Go on.', '--after', 'demo.2');
  s.gh.set(8, { state: 'MERGED', mergedAt: new Date().toISOString(), headRefOid: s.there('feat/two') });
  ticks(s, 1);
  assert.match(s.e.cb('status', 'demo.3'), /waits for demo\.2/);
});

test('with drafts off, a first convergence settles while GitHub cannot be read, since nothing was ever pushed', (t) => {
  const s = stack(t, 2, { drafts: 'off' });
  s.start(1).converge({ files: [{ file: 'one.md', text: '1\n' }] });
  s.gh.fail('error connecting to api.github.com');
  s.start(2).converge({ files: [{ file: 'two.md', text: '2\n' }] });
  ticks(s, 1);
  assert.equal(promptsOf(s.e, 'demo.2', 'pr-body').length, 1);
  assert.match(s.e.cb('log', 'demo.2'), /stands on demo\.1's branch/);
});

test('a push that cannot go while GitHub is not read holds back nothing that needs no GitHub', (t) => {
  const s = stack(t, 2);
  s.start(1).converge({ files: [{ file: 'one.md', text: '1\n' }] });
  const b = s.start(2);
  s.gh.fail('error connecting to api.github.com');
  b.converge({ files: [{ file: 'two.md', text: '2\n' }] });
  ticks(s, 2);
  assert.equal(promptsOf(s.e, 'demo.2', 'pr-body').length, 1);
  assert.equal(s.there('feat/two'), null);
  assert.equal(s.e.cb('log', 'demo.2').match(/error connecting/g)!.length, 1);
  s.gh.fail(null);
  s.gh.createNumber(8);
  advance(s.e, 65_000);
  ticks(s, 2);
  assert.equal(s.there('feat/two'), s.e.git('rev-parse', 'feat/two'));
});

runOnTwo();
