// A stacked task's author is asked, in its session, for the rebase it owes:
// the prompt reaches it, it rebases with the commands given, and what it
// submits is pushed in place of what Callboard pushed. The rest of a stack's
// course needs no session: test/cli-stack-*.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stack } from './stack.ts';

test('a change below reaches the session of the task above, whose rebase takes the place of its pushed commit', async (t) => {
  const s = stack(t, 2, { author: [{ match: 'git rebase --onto', do: [{ rebaseOnto: '{onto}' }, { submit: { inputs: [], rebaseOf: '{rebase-of}' } }] }] });
  const a = s.start(1).converge({ files: [{ file: 'one.md', text: '1\n' }] });
  s.gh.createNumber(8);
  const b = s.start(2).converge({ files: [{ file: 'two.md', text: '2\n' }] });
  const was = s.there('feat/two');
  s.e.cb('delivery', 'on', 'demo');
  s.e.cb('start', b.task);
  const next = a.commit('one.md', '1 again\n');
  a.submit();
  a.review('converged');
  await s.e.tickUntil('the rebased commit pushed', () => s.there('feat/two') !== was && s.there('feat/two') === s.e.git('rev-parse', 'feat/two'));
  assert.equal(s.e.git('rev-parse', 'feat/two^'), next);
  assert.deepEqual(s.shown(8), ['two.md']);
});
