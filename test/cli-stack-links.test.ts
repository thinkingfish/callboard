// Links made, changed, and cleared while the tasks run, and several tasks on
// one branch (test/stack.ts sets the stack up).
import assert from 'node:assert/strict';
import { logOf, merge, onTwo, rebase, runOnTwo } from './stack.ts';

onTwo('two tasks that depend on one both build on its branch, and both move to the base when it merges', (s) => {
  s.e.cb('task', 'add', 'demo', '--repo', s.e.repo, '--branch', 'feat/three', '--title', 'Task 3', '--brief', 'Go on.', '--after', 'demo.1');
  assert.deepEqual(s.ready(), ['demo.3']);
  assert.match(s.e.cb('plan', 'demo.3', '--template', 'fakepair'), new RegExp(`Branch feat/three in .*: new: starts from feat/demo of demo\\.1 at ${s.cut.slice(0, 10)}, where its review converged`));
  s.gh.createNumber(9);
  const c = s.start(3);
  c.converge({ files: [{ file: 'three.md', text: '3\n' }] });
  assert.equal(s.gh.view(9)['baseRefName'], 'feat/demo');
  assert.deepEqual(s.shown(9), ['three.md']);
  const squash = merge(s, 7, 'feat/demo');
  s.e.cb('tick');
  s.e.cb('tick');
  rebase(s, s.b, squash, s.cut);
  rebase(s, c, squash, s.cut);
  for (let i = 0; i < 3; i++) s.e.cb('tick');
  for (const n of [8, 9]) assert.equal(s.gh.view(n)['baseRefName'], 'main');
  assert.deepEqual([s.shown(8), s.shown(9)], [['two.md'], ['three.md']]);
});

onTwo('a link made to a running task moves it, but not one whose PR could be merged into the branch below', (s) => {
  s.e.cb('task', 'add', 'demo', '--repo', s.e.repo, '--branch', 'feat/three', '--title', 'Task 3', '--brief', 'Go on.');
  s.gh.createNumber(9);
  const c = s.start(3);
  const main = s.e.git('rev-parse', 'main');
  c.converge({ files: [{ file: 'three.md', text: '3\n' }] });
  assert.equal(s.gh.view(9)['baseRefName'], 'main');
  s.gh.set(9, { isDraft: false });
  s.e.cb('tick');
  const refused = s.e.cbRaw({}, 'task', 'after', 'demo.3', 'demo.2');
  assert.notEqual(refused.status, 0);
  assert.match(refused.out, /gh pr ready --undo/);
  s.gh.set(9, { isDraft: true });
  s.e.cb('tick');
  s.e.cb('task', 'after', 'demo.3', 'demo.2');
  s.e.cb('tick');
  s.e.cb('tick');
  assert.equal(s.gh.view(9)['baseRefName'], 'feat/two');
  rebase(s, c, s.e.git('rev-parse', 'feat/two'), main);
  s.e.cb('tick');
  s.e.cb('tick');
  assert.deepEqual(s.shown(9), ['three.md']);
  // Linked to the one at the bottom as well: the branch it builds on holds that already.
  s.e.cb('task', 'after', 'demo.3', 'demo.1');
  s.e.cb('tick');
  assert.equal(s.gh.view(9)['baseRefName'], 'feat/two');
  assert.doesNotMatch(logOf(s.e, 'demo.3'), /stand on demo\.1's branch/);
});

onTwo("the journal gives an entry of the task below that task's PR, not the one above", (s) => {
  s.a.commit('docs/journal/2026-12-30-below.md', '---\ntitle: Below\nstatus: open\n---\n');
  s.a.submit();
  s.a.review('converged');
  s.e.cb('tick');
  rebase(s, s.b, s.e.git('rev-parse', 'feat/demo'), s.cut);
  s.e.cb('tick');
  const { out } = s.e.cbAt(s.b.worktree, 'journal');
  assert.match(out, /2026-12-30-below/);
  assert.match(out, /#7/);
  assert.doesNotMatch(out, /#8/);
});

runOnTwo();
