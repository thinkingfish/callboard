// Tasks of a stack that build on each other's branches: when one can start
// and from where, what its PR merges into and shows, and what goes to GitHub
// before what. Real git, with a fake gh and no session.
//
// origin is reached over ssh, by a stand-in for ssh that serves the bare
// repository: a push by a path on this machine never shows who put a commit
// on GitHub, so nothing here pushes that way.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../src/db.ts';
import { prepareWorktree } from '../src/launch.ts';
import { q } from '../src/store.ts';
import { basicInitiative, fakeGh, savedHome, seededPair, setup, type Env, type FakeGh, type Seeded } from './helpers.ts';

const ORIGIN = 'git@github.com:acme/demo.git';
const BRANCHES = ['feat/demo', 'feat/two', 'feat/three'];

interface Stack {
  e: Env;
  gh: FakeGh;
  /** Plans the n-th task and makes its author's worktree as a start does. */
  start: (n: number) => Seeded;
  /** The commit a branch is at on GitHub, or null. */
  there: (branch: string) => string | null;
  /** The files the PR of a task changes, as GitHub shows them: against the merge base with the branch it merges into. */
  shown: (pr: number) => string[];
  ready: () => string[];
}

/** demo.1 to demo.<n>, each depending on the one before it, with main on origin; drafts at convergence on unless off is asked. */
function stack(t: TestContext, n: number, o: { drafts?: 'off' } = {}): Stack {
  const e = setup(t);
  const gh = fakeGh(e, { origin: ORIGIN, here: true });
  e.git('config', '--unset-all', `url.${gh.remote}.pushInsteadOf`);
  const ssh = join(e.dir, 'ssh');
  // git runs it as: ssh [options] git@github.com "git-receive-pack 'acme/demo.git'".
  writeFileSync(ssh, `#!/bin/sh\nfor last; do :; done\nexec git "\${last%% *}" ${JSON.stringify(gh.remote)}\n`.replace('git "${last%% *}"', '"${last%% *}"'), { mode: 0o755 });
  e.git('config', 'core.sshCommand', ssh);
  for (const env of [e.env, process.env]) env['GIT_ALLOW_PROTOCOL'] = 'file:ssh';
  gh.githubAt(gh.remote);
  e.git('push', '-q', gh.remote, 'main');
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('config', 'set', 'pr-poll', '0');
  if (!o.drafts) e.cb('pref', 'set', '--workspace', 'acme', 'pr.draft-at-convergence', 'on');
  for (let i = 2; i <= n; i++) e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', BRANCHES[i - 1]!, '--title', `Task ${i}`, '--brief', 'Go on.', '--after', `demo.${i - 1}`);
  const git = (...a: string[]) => e.git('--git-dir', gh.remote, ...a);
  const there = (branch: string) => {
    try {
      return git('rev-parse', '--verify', '--quiet', `refs/heads/${branch}`);
    } catch {
      return null;
    }
  };
  return {
    e, gh, there,
    start(i) {
      const id = `demo.${i}`;
      e.cb('plan', id, '--template', 'fakepair');
      const db = openDb(join(e.home, 'callboard.db'));
      try {
        prepareWorktree(db, q.task(db, id)!, q.participantsOf(db, id).find((p) => p.role === 'author')!);
      } finally {
        db.close();
      }
      return seededPair(e, id);
    },
    shown(n) {
      const pr = gh.view(n);
      const [base, head] = [`refs/heads/${String(pr['baseRefName'])}`, `refs/heads/${String(pr['headRefName'])}`];
      return git('diff', '--name-only', `${base}...${head}`).split('\n').filter(Boolean);
    },
    ready: () => [...e.cb('attention').matchAll(/\[ready\] .*? · (demo\.\d)/g)].map((m) => m[1]!),
  };
}

test('a task is ready once the draft below is open, starts from the commit that converged there, and its PR shows only its own changes', (t) => {
  const s = stack(t, 3);
  const a = s.start(1);
  assert.ok(!s.ready().includes('demo.2'));
  a.converge({ files: [{ file: 'one.md', text: '1\n' }] });
  assert.equal(s.gh.view(7)['baseRefName'], 'main');
  assert.deepEqual(s.ready(), ['demo.2']);
  assert.match(s.e.cb('attention'), /Task demo\.2 "Task 2" can start now: it builds on demo\.1's branch, whose PR #7 is open/);
  const converged = s.there('feat/demo');
  // Not reviewed yet, so nothing starts from it.
  a.commit('later.md', 'more\n');

  s.gh.createNumber(8);
  const b = s.start(2);
  assert.equal(s.e.git('rev-parse', 'feat/two'), converged);
  b.converge({ files: [{ file: 'two.md', text: '2\n' }] });
  assert.equal(s.gh.view(8)['baseRefName'], 'feat/demo');
  assert.deepEqual(s.shown(8), ['two.md']);
  assert.deepEqual(s.ready(), ['demo.3']);
});

/** The pushes git was asked to make for a task, as its log says them. */
const logOf = (e: Env, task: string) => e.cb('log', task);

/** The author of an upper task rebases it as Callboard asked, and submits that. */
function rebase(s: Stack, up: Seeded, onto: string, cut: string): string {
  const old = s.e.git('rev-parse', up.branch);
  s.e.git('-C', up.worktree, 'rebase', '-q', '--onto', onto, cut);
  up.submit({ rebaseOf: old });
  return s.e.git('rev-parse', up.branch);
}

/** demo.1 and demo.2 converged, each with its draft open: PRs 7 and 8. cut: the commit of demo.1 that demo.2 started from. */
type Two = Stack & { a: Seeded; b: Seeded; cut: string };
const onTwos: { name: string; fn: (s: Two, t: TestContext) => void }[] = [];

/** A test that starts from two drafts open. All of them run in one home, at the end of the file, each from the same saved state of it. */
function onTwo(name: string, fn: (s: Two, t: TestContext) => void): void {
  onTwos.push({ name, fn });
}

onTwo('a converged change below holds the push above until its author rebases, and the rebased commit then takes the place of the one Callboard pushed', (s) => {
  const pushed = s.there('feat/two');
  assert.equal(pushed, s.e.git('rev-parse', 'feat/two'));
  // The change below is under review: nothing is asked above.
  const next = s.a.commit('one.md', '1 again\n');
  s.a.submit();
  s.e.cb('tick');
  assert.doesNotMatch(logOf(s.e, 'demo.2'), new RegExp(`stand on demo\\.1's branch at ${next.slice(0, 10)}`));
  s.a.review('converged');
  s.e.cb('tick');
  assert.equal(s.there('feat/demo'), next);
  assert.match(logOf(s.e, 'demo.2'), new RegExp(`stand on demo\\.1's branch at ${next.slice(0, 10)}`));
  // Only the rebase is owed: the PR stays as it was.
  assert.equal(s.there('feat/two'), pushed);

  const rebased = rebase(s, s.b, next, s.cut);
  s.e.cb('tick');
  s.e.cb('tick');
  assert.equal(s.there('feat/two'), rebased);
  assert.deepEqual(s.shown(8), ['two.md']);
  assert.match(logOf(s.e, 'demo.2'), new RegExp(`pushed ${rebased.slice(0, 10)} to feat/two on origin, in place of ${pushed!.slice(0, 10)}`));
  // No reviewer saw it: its own changes are the same, and the round that converged stands.
  assert.match(logOf(s.e, 'demo.2'), /round 1's convergence carries over from \w+ to \w+, checked by Callboard, not by a reviewer: two\.md/);
  assert.match(logOf(s.e, 'demo.2'), /demo\.2 stands on demo\.1's branch at \w+, as GitHub shows/);
});

onTwo('a forced push never replaces a commit someone else pushed, nor one that Callboard only found there', (s) => {
  const next = s.a.commit('one.md', '1 again\n');
  s.a.submit();
  s.a.review('converged');
  // Someone else pushes to the upper branch, from a checkout of their own.
  const theirs = s.e.git('commit-tree', '-p', 'feat/two', '-m', 'Theirs', 'feat/two^{tree}');
  s.e.git('push', '-q', s.gh.remote, `${theirs}:refs/heads/feat/two`);
  rebase(s, s.b, next, s.cut);
  s.e.cb('tick');
  s.e.cb('tick');
  assert.equal(s.there('feat/two'), theirs);
  assert.match(s.e.cb('attention'), new RegExp(`\\[publish\\][\\s\\S]*${theirs.slice(0, 10)}[\\s\\S]*callboard pr retry demo\\.2 --over ${theirs.slice(0, 10)}`));
  // The developer allows that one commit to go.
  s.e.cb('pr', 'retry', 'demo.2', '--over', theirs);
  s.e.cb('tick');
  assert.equal(s.there('feat/two'), s.e.git('rev-parse', 'feat/two'));
});

onTwo('a stack merges from the bottom: the PR above moves to main, is rebased, and is ready only then', (s) => {
  s.e.cb('answer', `Q${s.b.askPrBody().id}`, '--approve', '--ready');
  s.e.cb('tick');
  s.e.cb('tick');
  // Approved as ready, and a draft still: it would merge into the branch below.
  assert.equal(s.gh.view(8)['isDraft'], true);
  // PR 7 is squash-merged on GitHub.
  const tree = s.e.git('merge-tree', '--write-tree', 'main', 'feat/demo');
  const squash = s.e.git('commit-tree', '-p', 'main', '-m', 'One (#7)', tree);
  s.e.git('push', '-q', s.gh.remote, `${squash}:refs/heads/main`);
  s.gh.set(7, { state: 'MERGED', mergedAt: '2026-12-30T12:00:00Z', mergeCommit: { oid: squash }, headRefOid: s.cut });
  s.e.cb('tick');
  s.e.cb('tick');
  assert.equal(s.gh.view(8)['baseRefName'], 'main');
  // On main, but not rebased yet: a merge now would take the work below in twice.
  assert.equal(s.gh.view(8)['isDraft'], true);
  rebase(s, s.b, squash, s.cut);
  for (let i = 0; i < 3; i++) s.e.cb('tick');
  assert.equal(s.there('feat/two'), s.e.git('rev-parse', 'feat/two'));
  assert.deepEqual(s.shown(8), ['two.md']);
  assert.equal(s.gh.view(8)['isDraft'], false);
});

test('an upper branch is not pushed before the commit it builds on: a private name holds the push below, and so the one above', (t) => {
  const s = stack(t, 2, { drafts: 'off' });
  const a = s.start(1);
  s.e.cb('pref', 'set', '--workspace', 'acme', 'privacy.names', 'Umbrella');
  a.converge({ files: [{ file: 'one.md', text: 'for Umbrella\n' }] });
  const b = s.start(2);
  b.converge({ files: [{ file: 'two.md', text: '2\n' }] });
  s.e.cb('answer', `Q${b.askPrBody().id}`, '--approve');
  s.e.cb('tick');
  s.e.cb('tick');
  assert.equal(s.there('feat/two'), null);
  assert.equal(s.there('feat/demo'), null);
});

test('with two drafts open', async (t) => {
  const s = stack(t, 2);
  const a = s.start(1);
  a.converge({ files: [{ file: 'one.md', text: '1\n' }] });
  const cut = s.e.git('rev-parse', 'feat/demo');
  s.gh.createNumber(8);
  const b = s.start(2);
  b.converge({ files: [{ file: 'two.md', text: '2\n' }] });
  const restore = savedHome(t, s.e);
  for (const x of onTwos) {
    await t.test(x.name, (st) => {
      restore();
      x.fn({ ...s, a, b, cut }, st);
    });
  }
});
