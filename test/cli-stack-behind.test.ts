// A stack whose lower branches are behind what is asked: a PR that could not be
// opened, and a task below with nothing on GitHub (test/stack.ts sets it up).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { merge, promptsOf, rebase, stack, type Stack } from './stack.ts';

const ticks = (s: Stack, n = 3) => { for (let i = 0; i < n; i++) s.e.cb('tick'); };

test('a pushed branch whose PR could not be opened is rebased, pushed over, and opened on what is then below it', (t) => {
  const s = stack(t, 2);
  const a = s.start(1).converge({ files: [{ file: 'one.md', text: '1\n' }] });
  const cut = s.e.git('rev-parse', a.branch);
  s.gh.createNumber(8);
  s.gh.failCreate('HTTP 502');
  const b = s.start(2).converge({ files: [{ file: 'two.md', text: '2\n' }] });
  assert.equal(s.there('feat/two'), s.e.git('rev-parse', 'feat/two'));
  const squash = merge(s, 7, 'feat/demo');
  ticks(s);
  rebase(s, b, squash, cut);
  ticks(s);
  s.gh.failCreate(null);
  s.e.cb('pr', 'retry', 'demo.2');
  ticks(s);
  assert.equal(s.there('feat/two'), s.e.git('rev-parse', 'feat/two'));
  assert.equal(s.gh.view(8)['baseRefName'], 'main');
  assert.deepEqual(s.shown(8), ['two.md']);
});

test('with drafts off, a task below that rewrites its converged commit gives the exact cut to the start and to the rebase', (t) => {
  const s = stack(t, 3, { drafts: 'off' });
  const a = s.start(1).converge({ files: [{ file: 'one.md', text: '1\n' }] });
  const first = s.e.git('rev-parse', a.branch);
  const b = s.start(2).converge({ files: [{ file: 'two.md', text: '2\n' }] });
  assert.equal(s.e.git('rev-parse', 'feat/two^'), first);
  s.e.git('-C', a.worktree, 'commit', '-q', '--amend', '-m', 'Rewritten');
  a.submit({ rebaseOf: first });
  a.review('converged');
  s.e.cb('tick');
  const second = s.e.git('rev-parse', a.branch);
  const { prompt } = promptsOf(s.e, 'demo.2', 'restack').at(-1)!;
  assert.ok(prompt.includes(`git rebase --onto ${second} ${first}\n`), prompt);
  rebase(s, b, second, first);
  s.e.cb('tick');
  s.start(3);
  assert.equal(s.e.git('rev-parse', 'feat/three'), s.e.git('rev-parse', 'feat/two'));
  assert.equal(s.there('feat/demo'), null);
});
