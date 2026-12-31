// The order a stack merges in, and what is said when the task below will not
// merge as planned (test/stack.ts sets the stack up).
import assert from 'node:assert/strict';
import { exec, logOf, merge, onTwo, promptsOf, rebase, runOnTwo, type Two } from './stack.ts';
import { advance } from './helpers.ts';

/** What attention says of a kind, one item each. */
const items = (s: Two, kind: string) => s.e.cb('attention').split(/\n(?=\s*\d*\.?\s*\[)/).filter((i) => i.includes(`[${kind}]`));

onTwo('an upper PR is not to be merged before the one below, wherever a merge is decided', (s) => {
  const checkOf = () => /Check +(.*)/.exec(s.e.cb('status', 'demo.2'))?.[1] ?? '';
  assert.match(checkOf(), /Not to merge yet: it waits for PR #7 \(demo\.1\), below it/);
  assert.match(items(s, 'converged').find((i) => i.includes('demo.2'))!, /PR #8 waits for PR #7 \(demo\.1\), below it/);
  s.e.cb('delegate', 'add', 'lead', '--what', 'converged', '--initiative', 'demo');
  const refused = s.e.cbRaw({}, 'ack', 'demo.2', '--as', 'lead');
  assert.notEqual(refused.status, 0);
  assert.match(refused.out, /waits for PR #7 \(demo\.1\)/);
  const squash = merge(s, 7, 'feat/demo');
  s.e.cb('tick');
  s.e.cb('tick');
  assert.match(checkOf(), /Not to merge yet: it is to be rebased onto main/);
  rebase(s, s.b, squash, s.cut);
  for (let i = 0; i < 3; i++) s.e.cb('tick');
  assert.doesNotMatch(checkOf(), /it waits for|to be rebased/);
});

onTwo('a PR merged into the branch below does not count as merged, and the developer is told', (s) => {
  s.gh.set(8, { state: 'MERGED', mergedAt: new Date().toISOString(), mergeCommit: { oid: s.there('feat/two') }, headRefOid: s.there('feat/two') });
  s.e.cb('tick');
  s.e.cb('tick');
  assert.equal(promptsOf(s.e, 'demo.2', 'pr-merged').length, 0);
  assert.equal(items(s, 'merged').length, 0);
  assert.match(items(s, 'stack').join('\n'), /PR #8 of demo\.2 was merged into feat\/demo, the branch below it, and not into main/);
});

onTwo('a task below that is parked stops nothing above: its author and the developer are told, once', (s) => {
  // No session of it runs, so there is nothing for callboard park to end: as it records a park.
  const set = (what: string) => exec(s.e, `UPDATE tasks SET ${what} WHERE id = 'demo.1'`);
  set(`parked_at = '${new Date().toISOString()}', parked_how = 'park'`);
  s.e.cb('tick');
  s.e.cb('tick');
  const told = promptsOf(s.e, 'demo.2', 'stack-note');
  assert.equal(told.length, 1);
  assert.match(told[0]!.prompt, /demo\.1, which feat\/two builds on, was parked/);
  assert.match(told[0]!.prompt, /Go on with your work\. Nothing is asked of you yet/);
  assert.match(items(s, 'stack').join('\n'), /demo\.1 was parked[\s\S]*demo\.2 builds on its branch/);
  set('parked_at = NULL');
  s.e.cb('tick');
  assert.equal(items(s, 'stack').length, 0);
});

onTwo('when the task below is abandoned, dropping it asks the author above to rebase onto the base without it', (s) => {
  s.a.commit('one.md', 'no good\n');
  s.a.submit();
  s.e.cb('tick');
  s.e.cb('close', 'demo.1', '--abandon', '--reason', 'Another way', '--force');
  s.e.cb('tick');
  s.e.cb('tick');
  assert.match(promptsOf(s.e, 'demo.2', 'stack-note')[0]!.prompt, /was abandoned/);
  const [item] = items(s, 'stack');
  assert.match(item!, /callboard task after demo\.2 --clear demo\.1/);
  assert.match(item!, /callboard reopen demo\.1/);
  assert.equal(promptsOf(s.e, 'demo.2', 'restack').length, 0);
  assert.equal(s.gh.view(8)['baseRefName'], 'feat/demo');
  s.e.cb('task', 'after', 'demo.2', '--clear', 'demo.1');
  s.e.cb('tick');
  s.e.cb('tick');
  assert.equal(items(s, 'stack').length, 0);
  assert.equal(s.gh.view(8)['baseRefName'], 'main');
  const [asked] = promptsOf(s.e, 'demo.2', 'restack');
  const main = s.e.git('--git-dir', s.gh.remote, 'rev-parse', 'main');
  assert.match(asked!.prompt, /demo\.2 no longer depends on demo\.1/);
  assert.ok(asked!.prompt.includes(`git rebase --onto ${main} ${s.cut}`), asked!.prompt);
  rebase(s, s.b, main, s.cut);
  s.e.cb('tick');
  s.e.cb('tick');
  assert.deepEqual(s.shown(8), ['two.md']);
  assert.match(logOf(s.e, 'demo.2'), /stands on its own base/);
});

onTwo('a new plan below, or its PR closed, is told as a change of mind', (s) => {
  s.gh.set(7, { state: 'CLOSED', closedAt: new Date().toISOString() });
  s.e.cb('tick');
  s.e.cb('tick');
  assert.match(items(s, 'stack').join('\n'), /PR #7 of demo\.1 was closed without merging/);
  s.gh.set(7, { state: 'OPEN', closedAt: null });
  // A closed PR is polled less often.
  advance(s.e, 6 * 3600_000);
  s.e.cb('tick');
  s.e.cb('tick');
  assert.equal(items(s, 'stack').length, 0);
  s.a.commit('plan.md', 'another way\n');
  s.a.submit({ plan: true });
  s.e.cb('tick');
  s.e.cb('tick');
  assert.match(items(s, 'stack').join('\n'), /demo\.1 has a new plan/);
  assert.match(promptsOf(s.e, 'demo.2', 'stack-note').at(-1)!.prompt, /has a new plan/);
});

onTwo('a PR and those it builds on are not told as conflicting with each other, but another one is', (s) => {
  s.e.cb('task', 'add', 'demo', '--repo', s.e.repo, '--branch', 'feat/other', '--title', 'Other', '--brief', 'Go on.');
  s.gh.createNumber(9);
  const o = s.start(3);
  o.converge({ files: [{ file: 'two.md', text: 'mine\n' }] });
  // The one below changes the same file as the one above, which has not been rebased yet.
  s.a.commit('two.md', 'theirs\n');
  s.a.submit();
  s.a.review('converged');
  s.e.cb('tick');
  s.e.cb('tick');
  const check = /Check +(.*)/.exec(s.e.cb('status', 'demo.2'))![1]!;
  assert.match(check, /PR #8 conflicts with open PR #9 \(demo\.3\) in "two\.md": once one of them merges, the other may conflict with main/);
  assert.doesNotMatch(check, /conflicts with[^.]*PR #7/);
});

onTwo('closing the task below says not to delete a branch that a PR above still goes into', (s) => {
  assert.match(s.e.cb('close', 'demo.1', '--force'), /do not delete feat\/demo on GitHub: PR #8 of demo\.2 goes into it/);
});

onTwo('GitHub closes a PR whose base branch is deleted: the PR below says to keep it, and the closed one how to bring it back', (s) => {
  s.e.cb('tick');
  const check = (task: string) => /Check +(.*)/.exec(s.e.cb('status', task))?.[1] ?? '';
  assert.match(check('demo.1'), /When it merges, keep feat\/demo on GitHub until Callboard has moved PR #8 off it: deleting it can close that PR\./);
  assert.doesNotMatch(check('demo.2'), /keep feat/);
  const head = s.there('feat/demo')!;
  merge(s, 7, 'feat/demo');
  // As gh pr merge --delete-branch leaves it.
  s.e.git('--git-dir', s.gh.remote, 'update-ref', '-d', 'refs/heads/feat/demo');
  s.gh.set(8, { state: 'CLOSED', closedAt: new Date().toISOString() });
  s.e.cb('tick');
  s.e.cb('tick');
  const att = s.e.cb('attention');
  assert.match(att, /\[pr-closed\][^\n]*demo\.2/);
  assert.ok(att.includes(`git -C ${s.e.repo} push origin ${head}:refs/heads/feat/demo && gh pr reopen https://github.com/acme/demo/pull/8 && gh pr edit https://github.com/acme/demo/pull/8 --base main`), att);
  // The developer does so.
  s.e.git('push', '-q', s.gh.remote, `${head}:refs/heads/feat/demo`);
  s.gh.set(8, { state: 'OPEN', closedAt: null, baseRefName: 'main' });
  s.e.cb('pr', 'seen', 'demo.2');
  s.e.cb('tick');
  rebase(s, s.b, s.e.git('--git-dir', s.gh.remote, 'rev-parse', 'main'), s.cut);
  for (let i = 0; i < 3; i++) s.e.cb('tick');
  assert.equal(s.there('feat/two'), s.e.git('rev-parse', 'feat/two'));
  assert.deepEqual(s.shown(8), ['two.md']);
});

runOnTwo();
