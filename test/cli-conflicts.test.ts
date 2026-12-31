// An author whose branch conflicts with its base is told which files, with
// the reviewer's findings while a round is in progress, or after the
// convergence; nobody is prompted while the reviewer has the turn. A conflict
// with another open PR is a note on the Check line. No session: tasks are
// seeded, with a fake gh.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from '../src/spawn.ts';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { advance, basicInitiative, fakeGh, rows, seededPair, setup, type Env, type FakeGh, type Seeded } from './helpers.ts';

const prompts = (e: Env, kind: string, task = 'demo.1') => rows<{ prompt: string }>(e, 'SELECT prompt FROM handoffs WHERE kind = ? AND task_id = ? ORDER BY id', kind, task).map((h) => h.prompt);
const kinds = (e: Env) => rows<{ kind: string }>(e, 'SELECT kind FROM handoffs ORDER BY id').map((h) => h.kind);

/** A commit on top of main that changes files, made without moving main or any checkout. */
function onMain(e: Env, files: Record<string, string>, parent = 'main'): string {
  const index = join(e.dir, 'index-of-main');
  const git = (args: string[], input?: string) => execFileSync('git', args, { cwd: e.repo, encoding: 'utf8', input, env: { ...process.env, ...e.env, GIT_INDEX_FILE: index } }).trim();
  git(['read-tree', parent]);
  for (const [name, text] of Object.entries(files)) git(['update-index', '--add', '--cacheinfo', `100644,${git(['hash-object', '-w', '--stdin'], text)},${name}`]);
  return e.git('commit-tree', git(['write-tree']), '-p', parent, '-m', 'main moves');
}

/** A pair task in a repository whose origin is a plain bare repository, so that a fetch works; main holds shared.md. */
function withOrigin(t: TestContext): { e: Env; s: Seeded; moveMain: (files: Record<string, string>) => string; origin: string } {
  const e = setup(t);
  writeFileSync(join(e.repo, 'shared.md'), 'shared\n');
  e.git('add', 'shared.md');
  e.git('commit', '-qm', 'Add shared.md');
  const origin = join(e.dir, 'plain-origin.git');
  execFileSync('git', ['init', '-q', '--bare', origin]);
  e.git('remote', 'add', 'origin', origin);
  e.git('push', '-q', 'origin', 'main');
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  const s = seededPair(e, task);
  // Only origin's main moves: neither the local main nor origin/main here does until something fetches.
  return { e, s, origin, moveMain: (files) => {
    const c = onMain(e, files);
    const before = e.git('rev-parse', 'refs/remotes/origin/main');
    // Origin takes it from here: from git 2.56 a push to origin's URL moves origin/main as a push to origin does.
    e.git('update-ref', 'refs/moved/main', c);
    e.git('--git-dir', origin, 'fetch', '-q', e.repo, '+refs/moved/main:refs/heads/main');
    assert.equal(e.git('rev-parse', 'refs/remotes/origin/main'), before, 'only a fetch moves origin/main here');
    return c;
  } };
}

test('main moves under a branch with no PR while it is under review: the reviewer goes on, and the findings bring the files and ask for the merge', (t) => {
  const { e, s, moveMain } = withOrigin(t);
  s.commit('shared.md', 'the branch\n');
  s.submit();
  e.cb('tick');
  const moved = moveMain({ 'shared.md': 'main\n', 'other.md': 'main\n' });
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.deepEqual(kinds(e), ['first-review'], 'nobody is interrupted');
  s.review('findings');
  const [text, ...more] = prompts(e, 'findings');
  assert.equal(more.length, 0);
  assert.equal(e.git('rev-parse', 'refs/remotes/origin/main'), moved, 'fetched for it');
  assert.match(text!, /These files conflict with origin\/main[^\n]*:\n {2}"shared\.md"\n\nSteps:/);
  assert.match(text!, /3\. In the same revision, merge main in: git fetch origin, then git merge origin\/main/);
});

test('findings on a branch that main moved beside without a conflict say nothing of it', (t) => {
  const { e, s, moveMain } = withOrigin(t);
  s.commit('draft.md', 'the branch\n');
  s.submit();
  moveMain({ 'shared.md': 'main\n' });
  s.review('findings');
  assert.equal(prompts(e, 'findings').length, 1);
  assert.doesNotMatch(prompts(e, 'findings')[0]!, /conflict/);
});

test('an author who merged main in while the review went on is not told of a conflict that is gone', (t) => {
  const { e, s, moveMain } = withOrigin(t);
  s.commit('shared.md', 'the branch\n');
  s.submit();
  e.cb('tick');
  const moved = moveMain({ 'shared.md': 'main\n' });
  const git = (...a: string[]) => execFileSync('git', a, { cwd: s.worktree, env: { ...process.env, ...e.env }, stdio: ['ignore', 'pipe', 'pipe'] });
  git('merge', '-q', '-s', 'ours', '-m', 'Merge main', moved);
  s.review('findings');
  assert.doesNotMatch(prompts(e, 'findings')[0]!, /conflict/);
});

test('a fetch that fails holds no findings: the base as last fetched is what they are read against', (t) => {
  const { e, s, moveMain } = withOrigin(t);
  s.commit('shared.md', 'the branch\n');
  s.submit();
  moveMain({ 'shared.md': 'main\n' });
  e.git('fetch', '-q', 'origin');
  e.git('remote', 'set-url', 'origin', join(e.dir, 'gone.git'));
  s.review('findings');
  assert.match(prompts(e, 'findings')[0]!, /These files conflict with origin\/main[^\n]*:\n {2}"shared\.md"\n/);
});

test('findings wait for a slow fetch for later passes, at most a minute, and then go without it', async (t) => {
  const { e, s, moveMain } = withOrigin(t);
  s.commit('shared.md', 'the branch\n');
  s.submit();
  e.cb('tick');
  moveMain({ 'shared.md': 'main\n' });
  // A fetch that never answers, over a transport of its own.
  const helper = join(e.dir, 'never.sh');
  writeFileSync(helper, '#!/bin/sh\nexec sleep 600\n', { mode: 0o755 });
  e.git('config', 'remote.origin.uploadpack', helper);
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '50';
  s.review('findings');
  assert.equal(prompts(e, 'findings').length, 0, 'the fetch has not answered');
  assert.equal(rows(e, "SELECT 1 FROM events WHERE kind = 'error'").length, 0);
  advance(e, 61_000);
  await e.tickUntil('the findings prompt', () => prompts(e, 'findings').length === 1);
  assert.doesNotMatch(prompts(e, 'findings')[0]!, /conflict/, 'main as last fetched does not conflict');
});

/** A pair task whose origin reads as GitHub's, with shared.md on main, and its PR #5 open. */
function withPr(t: TestContext): { e: Env; gh: FakeGh; s: Seeded; task: string } {
  const e = setup(t);
  writeFileSync(join(e.repo, 'shared.md'), 'shared\n');
  e.git('add', 'shared.md');
  e.git('commit', '-qm', 'Add shared.md');
  const gh = fakeGh(e, { here: true });
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('config', 'set', 'pr-poll', '0');
  const s = seededPair(e, task);
  return { e, gh, s, task };
}

const record = (e: Env, task: string, n: number) => e.cb('pr', '--task', task, '--url', `https://github.com/acme/demo/pull/${n}`);

test('a PR that conflicts after the convergence: its author is told once, with the files', (t) => {
  const { e, gh, s, task } = withPr(t);
  s.commit('shared.md', 'the branch\n');
  s.submit();
  s.review('converged');
  const moved = onMain(e, { 'shared.md': 'main\n', 'other.md': 'x\n' });
  // The fake's origin cannot be fetched: this is origin's main as last fetched.
  e.git('update-ref', 'refs/remotes/origin/main', moved);
  gh.pr(5, { head: e.git('rev-parse', 'feat/demo'), headRef: 'feat/demo', base: moved, mergeable: 'CONFLICTING' });
  record(e, task, 5);
  for (let i = 0; i < 3; i++) e.cb('tick');
  const told = prompts(e, 'rebase');
  assert.equal(told.length, 1);
  assert.match(told[0]!, /PR #5 [^\n]* now conflicts with main: [^\n]*\nThese files conflict with origin\/main[^\n]*:\n {2}"shared\.md"\n\nNext:/);
});

test('with a PR open, findings read the PR\'s base, wherever it was retargeted, and its rule for a linear history', (t) => {
  const { e, gh, s, task } = withPr(t);
  s.commit('shared.md', 'the branch\n');
  s.submit();
  e.git('update-ref', 'refs/remotes/origin/main', 'main');
  e.git('update-ref', 'refs/remotes/origin/release', onMain(e, { 'shared.md': 'release\n' }));
  gh.mergeSettings({ linear: 'rules' });
  // GitHub has not said yet that it conflicts.
  gh.pr(5, { head: e.git('rev-parse', 'feat/demo'), headRef: 'feat/demo', baseRef: 'release' });
  record(e, task, 5);
  s.review('findings');
  const [text] = prompts(e, 'findings');
  assert.match(text!, /release has moved [^\n]*These files conflict with origin\/release[^\n]*:\n {2}"shared\.md"\n/);
  assert.match(text!, /Do not merge release in or rebase in this revision: the repository keeps release's history linear \(its rules for release require linear history\)/);
  assert.equal(prompts(e, 'rebase').length, 0);
});

test('a conflict with another open PR is a note on the Check line, and prompts nobody', (t) => {
  const { e, gh, s, task } = withPr(t);
  s.commit('shared.md', 'the branch\n');
  s.submit();
  s.review('converged');
  const main = e.git('rev-parse', 'main');
  gh.pr(5, { head: e.git('rev-parse', 'feat/demo'), headRef: 'feat/demo', base: main });
  record(e, task, 5);
  const other = (n: number, files: Record<string, string>) => {
    e.git('branch', `feat/${n}`, onMain(e, files));
    e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', `feat/${n}`, '--title', `PR ${n}`, '--brief', 'Write it.');
    gh.pr(n, { head: e.git('rev-parse', `feat/${n}`), headRef: `feat/${n}`, base: main });
    record(e, `demo.${n - 4}`, n);
  };
  other(6, { 'shared.md': 'another branch\n' });
  other(7, { 'elsewhere.md': 'no conflict\n' });
  e.cb('tick');
  const before = kinds(e);
  e.cb('tick');
  const line = () => e.cb('status', task).split('\n').find((l) => /^ +Check /.test(l)) ?? '';
  assert.match(line(), /PR #5 conflicts with open PR #6 \(demo\.2\) in "shared\.md": once one of them merges, the other may conflict with main\./);
  assert.doesNotMatch(line(), /PR #7/);
  assert.deepEqual(kinds(e), before);
  assert.equal(prompts(e, 'rebase').length, 0);
  // Its own conflict with main is told already.
  gh.pr(6, { head: e.git('rev-parse', 'feat/6'), headRef: 'feat/6', base: main, mergeable: 'CONFLICTING' });
  e.cb('tick');
  assert.doesNotMatch(line(), /PR #6/);
  // Closed here while still open on GitHub: nothing polls it any more, so nothing is said of it.
  gh.pr(6, { head: e.git('rev-parse', 'feat/6'), headRef: 'feat/6', base: main });
  e.cb('tick');
  assert.match(line(), /PR #6/);
  e.cb('close', 'demo.2', '--abandon', '--reason', 'not needed');
  assert.equal(rows<{ state: string }>(e, "SELECT state FROM prs WHERE task_id = 'demo.2'")[0]!.state, 'OPEN');
  assert.doesNotMatch(line(), /PR #6/);
});

test('two PRs from different points of main whose heads conflict may still merge one after the other: the note says only that they may conflict', (t) => {
  const { e, gh, s, task } = withPr(t);
  // The branch and main make the same change to shared.md; the other PR starts from that main and changes it again.
  s.commit('shared.md', 'one\n');
  s.commit('a.md', 'a\n');
  s.submit();
  s.review('converged');
  const main = onMain(e, { 'shared.md': 'one\n', 'm.md': 'm\n' });
  const other = onMain(e, { 'shared.md': 'two\n' }, main);
  e.git('update-ref', 'refs/remotes/origin/main', main);
  e.git('branch', 'feat/6', other);
  gh.pr(5, { head: e.git('rev-parse', 'feat/demo'), headRef: 'feat/demo', base: main });
  record(e, task, 5);
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/6', '--title', 'PR 6', '--brief', 'Write it.');
  gh.pr(6, { head: other, headRef: 'feat/6', base: main });
  record(e, 'demo.2', 6);
  e.cb('tick');
  const merged = e.git('commit-tree', e.git('merge-tree', '--write-tree', main, 'feat/demo'), '-p', main, '-m', 'PR 5, squashed');
  e.git('merge-tree', '--write-tree', merged, other); // exits 0: no conflict once #5 has merged
  assert.match(e.cb('status', task), /conflicts with open PR #6 \(demo\.2\) in "shared\.md": once one of them merges, the other may conflict with main\./);
});

test('with delivery off, relay show gives the prompt that delivery would: the base fetched, and the files', (t) => {
  const { e, s, moveMain } = withOrigin(t);
  s.commit('shared.md', 'the branch\n');
  s.submit();
  e.cb('delivery', 'off', 'demo');
  s.review('findings');
  const moved = moveMain({ 'shared.md': 'main\n' });
  const shown = e.cb('relay', 'show', 'demo.1');
  assert.equal(e.git('rev-parse', 'refs/remotes/origin/main'), moved);
  assert.match(shown, /These files conflict with origin\/main[^\n]*:\n {2}"shared\.md"\n/);
  assert.match(shown, /git merge origin\/main/);
});

test('with delivery off and no PR, relay show asks for no merge where the base\'s rules keep its history linear', (t) => {
  const { e, gh, s } = withPr(t);
  s.commit('shared.md', 'the branch\n');
  s.submit();
  e.git('update-ref', 'refs/remotes/origin/main', onMain(e, { 'shared.md': 'main\n' }));
  gh.mergeSettings({ linear: 'rules' });
  e.cb('delivery', 'off', 'demo');
  s.review('findings');
  const shown = e.cb('relay', 'show', 'demo.1');
  assert.match(shown, /Do not merge main in or rebase in this revision: the repository keeps main's history linear \(its rules for main require linear history\)/);
  assert.doesNotMatch(shown, /git merge/);
});
