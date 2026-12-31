// A task of a stack closed around its PR's merge, before Callboard read it
// (test/stack.ts sets the stack up): the one above goes on, whether GitHub
// answers the close, answers later, or merges the PR after it.
import assert from 'node:assert/strict';
import { merge, onTwo, promptsOf, rebase, runOnTwo, type Two } from './stack.ts';
import { advance, rows } from './helpers.ts';

const DOWN = 'error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com';

/** What attention says of a kind, one item each. */
const items = (s: Two, kind: string) => s.e.cb('attention').split(/\n(?=\s*\d*\.?\s*\[)/).filter((i) => i.includes(`[${kind}]`));
const stateOf7 = (s: Two) => rows<{ state: string }>(s.e, "SELECT state FROM prs WHERE task_id = 'demo.1'")[0]!.state;
const ticks = (s: Two, n = 2) => { for (let i = 0; i < n; i++) s.e.cb('tick'); };

/** demo.2 is asked to rebase onto main at the merge, and nobody was told that demo.1 did not merge. */
function goesOn(s: Two, squash: string): void {
  assert.equal(stateOf7(s), 'MERGED');
  assert.deepEqual(items(s, 'stack'), []);
  assert.deepEqual(promptsOf(s.e, 'demo.2', 'stack-note'), []);
  const [asked] = promptsOf(s.e, 'demo.2', 'restack');
  assert.ok(asked?.prompt.includes(`git rebase --onto ${squash} ${s.cut}`), asked?.prompt);
}

onTwo('a close right after the merge reads the PR first, and the task above is asked to rebase onto the base', (s) => {
  const squash = merge(s, 7, 'feat/demo');
  s.e.cb('close', 'demo.1');
  assert.equal(stateOf7(s), 'MERGED', 'read by the close itself');
  assert.deepEqual(items(s, 'stack'), [], 'before the next pass too');
  ticks(s);
  goesOn(s, squash);
  rebase(s, s.b, squash, s.cut);
  ticks(s);
  assert.equal(s.gh.view(8)['baseRefName'], 'main');
  assert.deepEqual(s.shown(8), ['two.md']);
});

onTwo('a close while GitHub cannot be reached goes through, and the read is made once it can be', (s) => {
  const squash = merge(s, 7, 'feat/demo');
  s.gh.fail(DOWN);
  assert.match(s.e.cb('close', 'demo.1'), /demo\.1 closed as converged/);
  ticks(s);
  assert.deepEqual(items(s, 'stack'), [], 'whether it merged is not known, so nobody is told that it did not');
  assert.deepEqual(promptsOf(s.e, 'demo.2', 'stack-note'), []);
  assert.match(items(s, 'github').join('\n'), /demo\.2.*whether PR #7 of demo\.1, which closed, merged/);
  assert.match(/Check +(.*)/.exec(s.e.cb('status', 'demo.2'))?.[1] ?? '', /demo\.1, which closed, and GitHub has not said yet whether PR #7 merged/);
  s.gh.fail(null);
  advance(s.e, 65_000);
  ticks(s, 3);
  goesOn(s, squash);
  assert.deepEqual(items(s, 'github'), []);
});

onTwo('a close does not wait for a GitHub that is slow to answer', (s, t) => {
  const squash = merge(s, 7, 'feat/demo');
  s.gh.real(t);
  s.e.env['CALLBOARD_GITHUB_WAIT_MS'] = '0';
  t.after(() => { delete s.e.env['CALLBOARD_GITHUB_WAIT_MS']; });
  s.gh.hold('pr view');
  t.after(() => s.gh.hold(null));
  s.e.cb('close', 'demo.1');
  assert.equal(stateOf7(s), 'OPEN');
  ticks(s);
  assert.deepEqual(items(s, 'stack'), []);
  s.gh.hold(null);
  s.e.env['CALLBOARD_GITHUB_WAIT_MS'] = '60000';
  ticks(s, 3);
  goesOn(s, squash);
});

onTwo('a PR that merges after its task closed is still read while a task builds on its branch', (s) => {
  s.e.cb('close', 'demo.1');
  ticks(s);
  assert.match(items(s, 'stack').join('\n'), /demo\.1 was closed as converged, and its work is not in main/);
  assert.equal(promptsOf(s.e, 'demo.2', 'stack-note').length, 1);
  const squash = merge(s, 7, 'feat/demo');
  ticks(s);
  assert.equal(stateOf7(s), 'MERGED');
  assert.deepEqual(items(s, 'stack'), []);
  assert.ok(promptsOf(s.e, 'demo.2', 'restack')[0]?.prompt.includes(squash));
});

onTwo('a PR GitHub will not show leaves the closed task to the developer, as before', (s) => {
  s.gh.failView('GraphQL: Could not resolve to a PullRequest with the number of 7. (repository.pullRequest)');
  s.e.cb('close', 'demo.1');
  ticks(s);
  assert.match(items(s, 'stack').join('\n'), /demo\.1 was closed as converged, and its work is not in main/);
});

onTwo('with no task on its branch, the PR of a closed task is read once more and then left alone', (s) => {
  s.e.cb('close', 'demo.2');
  const reads = () => s.gh.calls().filter((c) => c.startsWith('pr view') && c.includes('/pull/8')).length;
  ticks(s);
  const n = reads();
  ticks(s, 3);
  assert.equal(reads(), n);
  s.gh.set(8, { state: 'MERGED' });
  ticks(s);
  assert.equal(reads(), n);
});

runOnTwo();
