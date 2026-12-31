// A stack of three from its first drafts to the last merge, through changes
// below, a conflict, and the merges, in the order a test gives. Each author
// does exactly what the prompt it gets says (test/stack.ts sets the stack up).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rows, savedHome, type Seeded } from './helpers.ts';
import { merge, promptsOf, stack, type Stack } from './stack.ts';

const FILES = ['one.md', 'two.md', 'three.md'];
const BRANCHES = ['feat/demo', 'feat/two', 'feat/three'];

export interface Three { s: Stack; tasks: Seeded[]; done: Set<string>; merged: Set<number>; reviews: number[] }

/** A pass, then each author who was asked for a rebase does it, with the commands of its prompt, until nothing more is asked. */
export function settle(w: Three): void {
  const { s } = w;
  for (let i = 0; i < 12; i++) {
    s.e.cb('tick');
    let did = false;
    for (const n of [1, 2]) {
      const up = w.tasks[n]!;
      const p = promptsOf(s.e, up.task, 'restack').at(-1);
      if (!p || p.status === 'cancelled' || w.done.has(p.prompt)) continue;
      w.done.add(p.prompt);
      did = true;
      const [, onto, cut] = /git rebase --onto (\w+) (\w+)\n/.exec(p.prompt)!;
      const [, old] = /--rebase-of (\w+)\n/.exec(p.prompt)!;
      const git = (...a: string[]) => s.e.git('-C', up.worktree, ...a);
      const conflict = /will conflict in/.test(p.prompt);
      if (conflict) {
        assert.throws(() => git('rebase', '-q', '--onto', onto!, cut!));
        git('checkout', '--theirs', '.');
        git('add', '-A');
        git('-c', 'core.editor=true', 'rebase', '--continue');
      } else git('rebase', '-q', '--onto', onto!, cut!);
      up.submit({ rebaseOf: old });
      if (conflict) {
        w.reviews[n]!++;
        up.review('converged');
      }
    }
    if (!did && i > 1) break;
  }
  // Criterion 1: each open PR shows its own file alone, on what it goes into now.
  for (const [n, file] of FILES.entries()) {
    if (w.merged.has(n)) continue;
    assert.deepEqual(s.shown(7 + n), [file], `PR #${7 + n}`);
    assert.equal(s.there(BRANCHES[n]!), s.e.git('rev-parse', BRANCHES[n]!));
    assert.equal(s.gh.view(7 + n)['baseRefName'], n === 0 || w.merged.has(n - 1) ? 'main' : BRANCHES[n - 1]);
  }
}

export const change = (w: Three, n: number, text: string, file = FILES[n]!) => {
  w.tasks[n]!.commit(file, text);
  w.tasks[n]!.submit();
  w.reviews[n]!++;
  w.tasks[n]!.review('converged');
};
export const lands = (w: Three, n: number) => {
  assert.equal(w.s.gh.view(7 + n)['baseRefName'], 'main', 'nothing merges into a branch below');
  merge(w.s, 7 + n, BRANCHES[n]!);
  w.merged.add(n);
};

export interface Order {
  name: string;
  run: (w: Three) => void;
  /** How many times each task's change was reviewed. */
  reviews: number[];
}

export const runOrders = (orders: Order[]) => test('a stack of three', async (t) => {
  const s = stack(t, 3);
  const tasks = FILES.map((file, i) => {
    s.gh.createNumber(7 + i);
    return s.start(i + 1).converge({ files: [{ file, text: `${i + 1}\n` }] });
  });
  const restore = savedHome(t, s.e);
  for (const o of orders) {
    await t.test(o.name, () => {
      restore();
      const w: Three = { s, tasks, done: new Set(), merged: new Set(), reviews: [1, 1, 1] };
      settle(w);
      o.run(w);
      // Criterion 2: a reviewer saw each commit that a rebase alone does not explain, and no other.
      assert.deepEqual(w.reviews, o.reviews);
      for (const [i, x] of tasks.entries()) {
        const [{ n: rounds }] = rows<{ n: number }>(s.e, "SELECT COUNT(*) AS n FROM rounds WHERE task_id = ? AND verdict = 'converged'", x.task) as [{ n: number }];
        assert.equal(rounds, o.reviews[i], `${x.task}'s converged rounds`);
      }
      const main = s.e.git('--git-dir', s.gh.remote, 'log', '--format=%s', 'main').split('\n').slice(0, 3);
      assert.deepEqual(main, ['Merged (#9)', 'Merged (#8)', 'Merged (#7)']);
      for (const [i, file] of FILES.entries()) assert.match(s.e.git('--git-dir', s.gh.remote, 'show', `main:${file}`), new RegExp(`^${i + 1}`));
    });
  }
});
