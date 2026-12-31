// Tasks of a stack that build on each other's branches: when one can start
// and from where, what its PR merges into and shows, and what goes to GitHub
// before what (test/stack.ts sets the stack up).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { logOf, merge, onTwo, rebase, runOnTwo, stack } from './stack.ts';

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
  const squash = merge(s, 7, 'feat/demo');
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
  // The one above is checked with the commits below it. Dismissed there alone, the name still holds the push below.
  s.e.cb('private-name', 'dismiss', 'demo.2');
  s.e.cb('tick');
  s.e.cb('answer', `Q${b.askPrBody().id}`, '--approve');
  s.e.cb('tick');
  s.e.cb('tick');
  assert.equal(s.there('feat/two'), null);
  assert.equal(s.there('feat/demo'), null);
});

runOnTwo();
