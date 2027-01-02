// What a point the author fixed in code counts for once a rebase replaced the
// fix's commit, with no session: it counts where the change is in the
// question's commit, holds the question no longer where it is gone, and is
// waited for while it is still to be submitted. The rest of what a question
// waits for is in test/cli-advice.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { adviceWorld, atLimit, type AdviceWorld } from './advice.ts';
import { shortBriefing } from './briefing-fixtures.ts';
import { savedHome } from './helpers.ts';

const ONE = shortBriefing({ disagree: '- Three tries is too few. `draft.md:1`', bigger: 'Two open tasks need the same budget.' });
const NEW_TEXT = '## TL;DR\nRetries stop after five tries.\n\n## Changes\n- Two.\n';

const tests: { name: string; fn: (w: AdviceWorld) => void }[] = [];
const it = (name: string, fn: (w: AdviceWorld) => void) => void tests.push({ name, fn });

/** A briefing's one point, answered as fixed by a commit, which a rebase onto a main that moved on then replaces before its review ends: `then` does the rebase. */
function rebasedFix(w: AdviceWorld, then: (git: (...a: string[]) => string) => void): { b: number; fix: string; q2: number } {
  const b = w.brief(ONE);
  w.look(null);
  const git = (...a: string[]) => w.e.git('-C', w.s.worktree, ...a);
  const fix = w.s.commit('tries.md', 'five tries\n', 'Try five times');
  w.settle(`B${b}.1 fixed in ${fix}: five tries`);
  w.s.submit();
  w.e.cb('tick');
  writeFileSync(join(w.e.repo, 'other.md'), 'more\n');
  w.e.git('add', 'other.md');
  w.e.git('commit', '-qm', 'Main moves on');
  then(git);
  w.s.submit({ rebaseOf: fix });
  w.s.review('converged');
  w.s.review('converged');
  return { b, fix, q2: w.ask(NEW_TEXT) };
}

it('a fix whose commit a rebase replaced before it counted still counts (I574)', (w) => {
  const { b, fix, q2 } = rebasedFix(w, (git) => git('rebase', '-q', 'main'));
  assert.equal(w.question(q2).advice, 'check', 'on to the check of the fixes');
  assert.ok(w.points()[0]!.fixed_at);
  w.look(null);
  assert.equal(w.question(q2).status, 'open');
  assert.match(w.e.cb('briefing', 'show', w.task), new RegExp(`B${b}\\.1[\\s\\S]*fixed in ${fix.slice(0, 10)}: five tries`));
});

for (const [advisor, off] of [['with the advisor at work', false], ['with no advisor to check', true]] as const) {
  it(`a fix that a rewrite of the branch dropped counts for nothing, and holds the question no longer, ${advisor}`, (w) => {
    const { b, q2 } = rebasedFix(w, (git) => {
      git('reset', '-q', '--hard', 'HEAD~1');
      git('rebase', '-q', 'main');
      w.s.commit('draft.md', 'draft v2\n', 'Something else');
      if (off) atLimit(w);
    });
    assert.equal(w.question(q2).status, 'open', 'the developer has it');
    assert.equal(w.points()[0]!.fixed_at, null);
    assert.match(w.e.cb('briefing', 'show', w.task), new RegExp(`B${b}\\.1[\\s\\S]*the author says it is fixed, but not in this commit`));
    assert.match(w.offer(q2)!, /Three tries is too few/, 'and the comment still has the point');
  });
}

it('a fix still on the branch, and not yet in the question, is waited for', (w) => {
  const b = w.brief(ONE);
  w.look(null);
  const fix = w.s.commit('tries.md', 'five tries\n', 'Try five times');
  w.settle(`B${b}.1 fixed in ${fix}: five tries`);
  w.e.cb('tick');
  const { status, advice } = w.question();
  assert.deepEqual({ status, advice }, { status: 'waiting', advice: 'author' });
});

test("the advisor's points and a rebase", async (t) => {
  const w = await adviceWorld(t);
  const back = savedHome(t, w.e);
  for (const x of tests) {
    await t.test(x.name, () => {
      back();
      x.fn(w);
    });
  }
});

// The branch made the same change before the point, and took it back: the point is made on a commit whose history has the fix's change, and whose files do not.
const AGAIN: { name: string; fn: (w: AdviceWorld) => void }[] = [
  {
    name: 'a fix that makes again a change the branch had taken back is waited for until it is submitted',
    fn(w) {
      const b = w.brief(ONE);
      w.look(null);
      const fix = w.s.commit('tries.md', 'five tries\n', 'Try five times again');
      assert.match(w.settle(`B${b}.1 fixed in ${fix}: five tries`), /taken|queued|recorded/i);
      const { status, advice } = w.question();
      assert.deepEqual({ status, advice, fixed: w.points()[0]!.fixed_at }, { status: 'waiting', advice: 'author', fixed: null });
    },
  },
  {
    name: 'the same, dropped by a rebase that keeps the earlier two commits: the point stands open',
    fn(w) {
      const { q2 } = rebasedFix(w, (git) => {
        git('reset', '-q', '--hard', 'HEAD~1');
        git('rebase', '-q', 'main');
        w.s.commit('draft.md', 'draft v2\n', 'Something else');
      });
      assert.deepEqual({ status: w.question(q2).status, fixed: w.points()[0]!.fixed_at }, { status: 'open', fixed: null });
      assert.match(w.offer(q2)!, /Three tries is too few/);
    },
  },
  {
    name: 'the same, rebased with the earlier two: it counts',
    fn(w) {
      const { q2 } = rebasedFix(w, (git) => git('rebase', '-q', 'main'));
      assert.equal(w.question(q2).advice, 'check');
      assert.ok(w.points()[0]!.fixed_at);
    },
  },
];

test('a fix that makes again what the branch had taken back', async (t) => {
  const w = await adviceWorld(t, { seed: { 'tries.md': 'three tries\n' }, files: [['tries.md', 'five tries\n'], ['tries.md', 'three tries\n']] });
  const back = savedHome(t, w.e);
  for (const x of AGAIN) {
    await t.test(x.name, () => {
      back();
      x.fn(w);
    });
  }
});
