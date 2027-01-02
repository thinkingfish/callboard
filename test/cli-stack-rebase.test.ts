// What the sessions of a stacked task are told when what it stands on
// changes: its author of the rebase it owes, and its reviewer of one that was
// made (test/stack.ts sets the stack up).
import assert from 'node:assert/strict';
import { rows } from './helpers.ts';
import { logOf, merge, onTwo, promptsOf, rebase, runOnTwo } from './stack.ts';

onTwo('the author is asked once for the rebase, with what changed below and the commands, whatever changed before it was typed', (s) => {
  const old = s.e.git('rev-parse', 'feat/two');
  s.a.commit('one.md', '1 again\n', 'Say it again');
  s.a.submit();
  s.a.review('converged');
  s.e.cb('tick');
  const next = s.a.commit('more.md', 'more\n', 'Say more');
  s.a.submit();
  s.a.review('converged');
  s.e.cb('tick');
  const open = promptsOf(s.e, 'demo.2', 'restack').filter((h) => h.status === 'pending');
  assert.equal(open.length, 1);
  const { prompt } = open[0]!;
  assert.match(prompt, /demo\.1, which feat\/two builds on, changed/);
  assert.match(prompt, /Say it again[\s\S]*Say more/);
  assert.match(prompt, /In "more\.md", "one\.md"/);
  assert.match(prompt, /git expects no conflict/);
  assert.ok(prompt.includes(`git rebase --onto ${next} ${s.cut}\n`), prompt);
  assert.ok(prompt.includes(`callboard submit --task demo.2 --revision HEAD --rebase-of ${old}\n`), prompt);
  // Those very commands do it, and nothing more is asked.
  rebase(s, s.b, next, s.cut);
  s.e.cb('tick');
  s.e.cb('tick');
  assert.equal(promptsOf(s.e, 'demo.2', 'restack').length, 2);
  assert.equal(promptsOf(s.e, 'demo.2', 're-review').length, 0);
});

onTwo('the files that changed below are named as they are, not as git quotes them (I544)', (s) => {
  s.a.commit('é.md', 'one\n', 'Add a file');
  s.a.submit();
  s.a.review('converged');
  s.e.cb('tick');
  const { prompt } = promptsOf(s.e, 'demo.2', 'restack').find((h) => h.status === 'pending')!;
  assert.match(prompt, /In "é\.md"/);
});

onTwo('a PR text asked for before a clean rebase comes back without a prompt to its author: the task\'s own change is the same (I402)', (s) => {
  s.e.cb('tick');
  const { id } = s.b.askPrBody();
  const old = s.e.git('rev-parse', 'feat/two');
  const next = s.a.commit('one.md', '1 again\n');
  s.a.submit();
  s.a.review('converged');
  s.e.cb('tick');
  const prompts = promptsOf(s.e, 'demo.2', 'pr-body').length;
  const head = rebase(s, s.b, next, s.cut);
  s.e.cb('tick');
  s.e.cb('tick');
  const [qn] = rows<{ status: string; text_commit: string; commit_sha: string }>(s.e, 'SELECT status, text_commit, commit_sha FROM questions WHERE id = ?', id);
  assert.deepEqual({ ...qn }, { status: 'open', text_commit: old, commit_sha: head });
  assert.equal(promptsOf(s.e, 'demo.2', 'pr-body').length, prompts);
  assert.match(s.e.cb('attention'), new RegExp(`Its text was written for commit ${old.slice(0, 10)}\\. It would now describe ${head.slice(0, 10)}, where only the journal or the base changed`));
});

onTwo('a commit that owes a rebase is not taken for review, but a plan is', (s) => {
  const next = s.a.commit('one.md', '1 again\n');
  s.a.submit();
  s.a.review('converged');
  s.e.cb('tick');
  s.b.commit('two.md', '2 again\n');
  s.b.submit();
  s.e.cb('tick');
  assert.equal(promptsOf(s.e, 'demo.2', 're-review').length, 0);
  const told = s.e.cb('attention');
  assert.match(told, /\[signal-rejected\][\s\S]*has to be rebased first/);
  assert.ok(told.includes(`git rebase --onto ${next} ${s.cut}`), told);
  s.b.submit({ plan: true });
  s.e.cb('tick');
  assert.equal(promptsOf(s.e, 'demo.2', 're-review').length, 1);
});

onTwo('a rebase with a conflict names the files, goes to the reviewer with the two versions to compare, and is pushed once it converges', (s) => {
  const both = s.a.commit('two.md', 'theirs\n');
  s.a.submit();
  s.a.review('converged');
  s.e.cb('tick');
  assert.match(promptsOf(s.e, 'demo.2', 'restack').at(-1)!.prompt, /will conflict in "two\.md"/);
  const old = s.e.git('rev-parse', 'feat/two');
  assert.throws(() => s.e.git('-C', s.b.worktree, 'rebase', '-q', '--onto', both, s.cut));
  s.e.git('-C', s.b.worktree, 'checkout', '--theirs', 'two.md');
  s.e.git('-C', s.b.worktree, 'add', 'two.md');
  s.e.git('-C', s.b.worktree, '-c', 'core.editor=true', 'rebase', '--continue');
  s.b.submit({ rebaseOf: old });
  s.e.cb('tick');
  const [asked] = promptsOf(s.e, 'demo.2', 're-review');
  const head = s.e.git('rev-parse', 'feat/two');
  assert.ok(asked!.prompt.includes(`the author rebased the branch, which was at ${old}`), asked!.prompt);
  assert.ok(asked!.prompt.includes(`git range-diff ${s.cut.slice(0, 12)}..${old.slice(0, 12)} ${both.slice(0, 12)}..${head.slice(0, 12)}`), asked!.prompt);
  assert.notEqual(s.there('feat/two'), head);
  s.b.review('converged');
  s.e.cb('tick');
  assert.equal(s.there('feat/two'), head);
});

onTwo('findings on a task that owes a rebase ask for it in the same revision, and the round that answers tells the reviewer of it', (s) => {
  const old = s.b.commit('two.md', '2 again\n');
  s.b.submit();
  s.e.cb('tick');
  const next = s.a.commit('one.md', '1 again\n');
  s.a.submit();
  s.a.review('converged');
  // Its review is under way: nothing is asked until the reviewer answers.
  assert.equal(promptsOf(s.e, 'demo.2', 'restack').length, 0);
  s.b.review('findings');
  const [findings] = promptsOf(s.e, 'demo.2', 'findings');
  assert.ok(findings!.prompt.includes(`git rebase --onto ${next} ${s.cut}`), findings!.prompt);
  assert.doesNotMatch(findings!.prompt, /git merge /);
  s.e.git('-C', s.b.worktree, 'rebase', '-q', '--onto', next, s.cut);
  s.b.commit('two.md', '2 at last\n');
  s.b.reply('1. fixed');
  const asked = promptsOf(s.e, 'demo.2', 're-review').at(-1)!;
  assert.ok(asked.prompt.includes(`the author rebased the branch, which was at ${old}`), asked.prompt);
});

onTwo('after the task below merged, the author is asked to rebase onto the base, and the commands leave none of its commits behind', (s) => {
  const squash = merge(s, 7, 'feat/demo');
  s.e.cb('tick');
  s.e.cb('tick');
  const { prompt } = promptsOf(s.e, 'demo.2', 'restack').at(-1)!;
  assert.match(prompt, /PR #7 of demo\.1, which feat\/two builds on, merged into main/);
  assert.ok(prompt.includes(`git rebase --onto ${squash} ${s.cut}\n`), prompt);
  rebase(s, s.b, squash, s.cut);
  s.e.cb('tick');
  s.e.cb('tick');
  assert.equal(s.e.git('rev-list', '--count', `${squash}..feat/two`), '1');
  assert.match(logOf(s.e, 'demo.2'), /stands on its own base/);
});

onTwo('a commit the task below took back is taken out of the branch above too', (s) => {
  const more = s.a.commit('more.md', 'more\n');
  s.a.submit();
  s.a.review('converged');
  s.e.cb('tick');
  rebase(s, s.b, more, s.cut);
  s.e.cb('tick');
  s.e.cb('tick');
  const old = s.a.commit('one.md', '1 again\n');
  s.e.git('-C', s.a.worktree, 'reset', '-q', '--hard', s.cut);
  assert.notEqual(old, s.cut);
  s.a.submit({ rebaseOf: more });
  s.a.review('converged');
  s.e.cb('tick');
  // The branch above contains the commit asked for, with the one taken back on top of it.
  const { prompt } = promptsOf(s.e, 'demo.2', 'restack').at(-1)!;
  assert.ok(prompt.includes(`git rebase --onto ${s.cut} ${more}\n`), prompt);
});

runOnTwo();
