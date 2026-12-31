// What a stacked task's push or open waits for when GitHub does not say what
// it has, which is read before anything goes there (test/stack.ts sets the
// stack up).
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { merge, onTwo, promptsOf, runOnTwo, stack, type Stack, type Two } from './stack.ts';
import { advance } from './helpers.ts';

const DOWN = 'error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com';
const LOGGED_OUT = 'HTTP 401: Bad credentials (https://api.github.com/graphql)\nTry authenticating with:  gh auth login';

const ticks = (s: Stack, n = 3) => { for (let i = 0; i < n; i++) s.e.cb('tick'); };
/** The reads of branches so far. */
const reads = (s: Stack) => s.gh.calls().filter((c) => /^api .*heads\//.test(c)).length;
const items = (s: Stack, kind: string) => s.e.cb('attention').split(/\n(?=\s*\d+\. )/).filter((i) => i.includes(`[${kind}]`)).join('\n');
/** demo.2's next commit, converged. */
const next = (s: Two): string => {
  const commit = s.b.commit('two.md', '2 again\n');
  s.b.submit();
  s.b.review('converged');
  return commit;
};

onTwo('a push that waits because GitHub cannot be reached for what it has is one [github] item, and is tried again with pauses', (s) => {
  const old = s.there('feat/two');
  s.gh.fail(DOWN);
  const commit = next(s);
  ticks(s, 1);
  const before = reads(s);
  assert.ok(before > 0);
  ticks(s);
  assert.equal(reads(s), before, 'not on every pass');
  assert.match(items(s, 'github'), new RegExp(`cannot reach GitHub.*error connecting to api\\.github\\.com.*demo\\.2, PR #8: push ${commit.slice(0, 10)}`));
  assert.equal(items(s, 'publish'), '');
  assert.equal(s.there('feat/two'), old);
  s.gh.fail(null);
  advance(s.e, 65_000);
  ticks(s);
  assert.equal(s.there('feat/two'), commit);
  assert.equal(items(s, 'github'), '');
});

onTwo('a push that waits because GitHub refuses to say what it has reaches the developer, who is told what to do', (s) => {
  const old = s.there('feat/two');
  s.gh.fail(LOGGED_OUT);
  const commit = next(s);
  ticks(s, 1);
  const before = reads(s);
  ticks(s);
  advance(s.e, 65_000);
  ticks(s);
  assert.equal(reads(s), before, 'not before the developer asks');
  const item = items(s, 'publish');
  assert.match(item, new RegExp(`could not push ${commit.slice(0, 10)}.*Bad credentials`));
  assert.match(item, /→ .*gh auth status.*\n {5}once it does: callboard pr retry demo\.2/);
  assert.equal(s.there('feat/two'), old);
  s.gh.fail(null);
  s.e.cb('pr', 'retry', 'demo.2');
  ticks(s);
  assert.equal(s.there('feat/two'), commit);
  assert.equal(items(s, 'publish'), '');
});

onTwo('once GitHub answers, a push that then waits for something else no longer counts as one GitHub is not reached for', (s) => {
  s.gh.fail(DOWN);
  next(s);
  ticks(s);
  assert.match(items(s, 'github'), /demo\.2, PR #8: push/);
  // The branch below is gone from GitHub, so the push waits for it.
  s.e.git('--git-dir', s.gh.remote, 'update-ref', '-d', 'refs/heads/feat/demo');
  s.gh.fail(null);
  advance(s.e, 65_000);
  ticks(s);
  assert.match(s.e.cb('log', 'demo.2'), /feat\/two is not published yet/);
  assert.equal(items(s, 'github'), '');
});

onTwo('attention asks GitHub nothing about a push that waits for it, and drops one that a new submission replaced', (s) => {
  s.gh.fail(DOWN);
  next(s);
  ticks(s);
  const calls = s.gh.calls().length;
  assert.match(items(s, 'github'), /demo\.2, PR #8: push/);
  assert.equal(s.gh.calls().length, calls);
  s.b.commit('two.md', '2 once more\n');
  s.b.submit();
  ticks(s, 1);
  assert.doesNotMatch(items(s, 'github'), /push/);
  s.b.review('converged');
  ticks(s, 1);
  assert.match(items(s, 'github'), /demo\.2, PR #8: push/, 'the new one waits now');
});

onTwo('a push that waits for GitHub leaves [github] once its author owes a rebase first', (s) => {
  s.gh.fail(DOWN);
  next(s);
  ticks(s);
  assert.match(items(s, 'github'), /demo\.2, PR #8: push/);
  s.e.git('-C', s.a.worktree, 'commit', '-q', '--amend', '-m', 'One, again');
  s.a.submit();
  s.a.review('converged');
  ticks(s);
  assert.doesNotMatch(items(s, 'github'), /demo\.2, PR #8: push/);
});

onTwo('a push whose own connection was lost leaves [github] too, once GitHub says the branch below is not there, and goes when it is', (s) => {
  // Before the push reaches origin: what origin itself says, git marks as the remote's.
  const git = join(s.e.dir, 'gh-bin', 'git');
  writeFileSync(git, `#!/bin/sh\nPATH="\${PATH#*:}"\nfor a in "$@"; do [ "$a" = push ] && { echo 'ssh: connect to host github.com port 22: Connection timed out' >&2; exit 128; }; done\nexec git "$@"\n`, { mode: 0o755 });
  const commit = next(s);
  ticks(s);
  assert.match(items(s, 'github'), /demo\.2, PR #8: push/);
  rmSync(git);
  const below = s.there('feat/demo')!;
  s.e.git('--git-dir', s.gh.remote, 'update-ref', '-d', 'refs/heads/feat/demo');
  advance(s.e, 65_000);
  ticks(s);
  assert.match(s.e.cb('log', 'demo.2'), /feat\/two is not published yet/);
  assert.equal(items(s, 'github'), '');
  s.e.git('--git-dir', s.gh.remote, 'update-ref', 'refs/heads/feat/demo', below);
  ticks(s);
  assert.equal(s.there('feat/two'), commit);
});

onTwo('a new base for a PR leaves [github] once that PR is closed', (s) => {
  s.gh.failEdit(DOWN);
  merge(s, 7, 'feat/demo');
  ticks(s);
  assert.match(items(s, 'github'), /demo\.2, PR #8: set the branch PR #8 merges into/);
  s.gh.set(8, { state: 'CLOSED' });
  ticks(s);
  assert.equal(items(s, 'github'), '');
});

/** demo.2 converges while GitHub fails so, with its commit on GitHub already: nothing is left to push, and no PR says where the branch is. */
function pushedAlready(t: TestContext, failing: string, o: { drafts?: 'off' } = {}): Stack {
  const s = stack(t, 2, o);
  s.start(1).converge({ files: [{ file: 'one.md', text: '1\n' }] });
  const b = s.start(2);
  const commit = b.commit('two.md', '2\n');
  s.e.git('push', '-q', s.gh.remote, `${commit}:refs/heads/feat/two`);
  s.e.git('fetch', '-q', 'origin');
  s.gh.fail(failing);
  b.submit();
  b.review('converged');
  ticks(s, 1);
  return s;
}
const readsOfTwo = (s: Stack) => s.gh.calls().filter((c) => /^api .*heads\/feat\/two/.test(c)).length;

test('a draft that waits because GitHub cannot be reached is named so, and opens by itself, with no reads meanwhile', (t) => {
  const s = pushedAlready(t, DOWN);
  const [all, own] = [reads(s), readsOfTwo(s)];
  assert.ok(own > 0);
  ticks(s);
  assert.deepEqual([reads(s), readsOfTwo(s)], [all, own], 'not on every pass');
  assert.match(items(s, 'github'), /demo\.2: open a draft PR for feat\/two/);
  assert.equal(promptsOf(s.e, 'demo.2', 'pr-body').length, 1);
  s.gh.fail(null);
  s.gh.createNumber(8);
  advance(s.e, 65_000);
  ticks(s);
  assert.equal(s.gh.view(8)['isDraft'], true);
  assert.match(s.e.cb('log', 'demo.2'), /stands on demo\.1's branch/);
});

test('while a draft waits for the developer, as GitHub refused the read before it, nothing of the task is read', (t) => {
  const s = pushedAlready(t, LOGGED_OUT);
  const own = readsOfTwo(s);
  advance(s.e, 65_000);
  ticks(s);
  assert.equal(readsOfTwo(s), own);
  s.gh.fail(null);
  s.gh.createNumber(8);
  s.e.cb('pr', 'retry', 'demo.2');
  ticks(s);
  assert.equal(s.gh.view(8)['isDraft'], true);
  assert.match(s.e.cb('log', 'demo.2'), /stands on demo\.1's branch/);
});

test('where nothing is to be published, whether GitHub shows a move is still asked with pauses', (t) => {
  const s = pushedAlready(t, DOWN, { drafts: 'off' });
  const own = readsOfTwo(s);
  assert.ok(own > 0);
  ticks(s);
  assert.equal(readsOfTwo(s), own);
  advance(s.e, 65_000);
  ticks(s);
  assert.equal(readsOfTwo(s), own + 1);
  s.gh.fail(null);
  advance(s.e, 65_000);
  ticks(s);
  assert.equal(readsOfTwo(s), own + 1, 'twice as long after the second');
  advance(s.e, 65_000);
  ticks(s, 1);
  assert.match(s.e.cb('log', 'demo.2'), /stands on demo\.1's branch/);
});

runOnTwo();
