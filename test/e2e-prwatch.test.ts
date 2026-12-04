// Callboard watches each task's PR with a fake gh: failing checks prompt the
// author once per head, review activity and a closed PR go to the developer
// only, a merge tells the author to stop and asks the developer to close, and
// another task's PR that now conflicts gets a rebase, which its reviewer
// compares with git range-diff. Callboard itself pushed each branch and
// opened each PR when the developer approved its body.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advance, basicInitiative, fakeGh, rows, seededConverged, setup, type Env, type Seeded } from './helpers.ts';

const FOLLOW_UPS = "('journal', 'pr-body', 'push', 'private', 'rebase', 'checks', 'pr-merged')";

function followUps(e: Env, task: string): { kind: string; trigger_key: string; status: string; prompt: string }[] {
  return rows(e, `SELECT kind, trigger_key, status, prompt FROM handoffs WHERE task_id = ? AND kind IN ${FOLLOW_UPS} ORDER BY id`, task);
}

const sent = (e: Env, task: string, kind: string) => followUps(e, task).filter((h) => h.kind === kind && h.status === 'sent');

/**
 * Two tasks in one repository, each converged with a PR body approved and its
 * PR opened and pushed by Callboard. Seeded (seededConverged): each author's
 * session runs, started from the converged task, for the prompts that come
 * after; no reviewer's session does, and the test signs the reviewer's
 * rounds (s.review).
 */
async function twoOpenPrs(e: Env): Promise<{ gh: ReturnType<typeof fakeGh>; one: string; two: string; s1: Seeded; s2: Seeded }> {
  const gh = fakeGh(e);
  const prof = e.profile('acme', {
    author: [
      { match: 'answered your PR-body question', do: [{ say: 'nothing to do' }] },
      { match: 'Checks failed on PR', do: [{ commit: { file: 'draft-{taskn}.md', text: 'draft {taskn}, fixed\n', message: 'Fix the test' } }, { submit: { inputs: [] } }] },
      { match: 'now conflicts with main', do: [{ rebaseOnto: 'main' }, { submit: { inputs: [], rebaseOf: '{rebase-of}' } }] },
      { match: 'merged as', do: [{ say: 'stopping' }] },
    ],
  });
  const one = basicInitiative(e, { profileDir: prof });
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/two', '--title', 'Second task');
  const two = 'demo.2';
  e.cb('config', 'set', 'pr-poll', '0');
  const [s1, s2] = [one, two].map((t, i) => {
    const s = seededConverged(e, { task: t, files: [{ file: `draft-${i + 1}.md`, text: `draft ${i + 1}\n`, message: `Draft ${i + 1}` }], prBody: true });
    s.start('author');
    return s;
  }) as [Seeded, Seeded];
  await e.tickUntil('both PR-body questions', () => rows(e, "SELECT 1 FROM questions WHERE status = 'open'").length === 2);
  // Approved one at a time, so that demo.1's PR is #1 and demo.2's is #2.
  for (const t of [one, two]) {
    const q = rows<{ id: number }>(e, "SELECT id FROM questions WHERE status = 'open' AND task_id = ?", t)[0]!;
    gh.createNumber(t === one ? 1 : 2);
    e.cb('answer', `Q${q.id}`, 'open it');
    await e.tickUntil(`${t}'s PR opened`, () => rows(e, 'SELECT 1 FROM prs WHERE task_id = ?', t).length === 1);
  }
  await e.tickUntil('both PRs polled', () => rows(e, 'SELECT 1 FROM prs WHERE head_oid IS NOT NULL').length === 2);
  assert.equal(rows(e, "SELECT 1 FROM handoffs WHERE kind = 'push'").length, 0, 'no author is asked to push');
  return { gh, one, two, s1, s2 };
}

/** Waits for the author's submission number n to be taken in, then signs the reviewer's converging round on it. */
async function reviewSubmission(e: Env, s: Seeded, n: number, what: string): Promise<void> {
  await e.tickUntil(what, () => rows(e, 'SELECT 1 FROM submissions WHERE task_id = ?', s.task).length >= n);
  s.review('converged', 'Reviewed; nothing actionable.');
}

test('failing checks prompt once per head; review activity goes to the developer of that workspace only', async (t) => {
  const e = setup(t);
  const { gh, one, s1 } = await twoOpenPrs(e);
  const head = e.git('rev-parse', 'refs/remotes/origin/feat/demo');
  gh.pr(1, { head: '@refs/remotes/origin/feat/demo', checks: 'failing', failingOn: head });
  await e.tickUntil('the checks prompt sent', () => sent(e, one, 'checks').length === 1);
  assert.match(e.cb('status'), /PR\s+PR #1 open · checks failing/);
  // GitHub reports the same failing head on every poll until the fix is pushed: one prompt.
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.equal(followUps(e, one).filter((h) => h.trigger_key === `checks:${head}`).length, 1, 'one prompt for the head');
  const checks = sent(e, one, 'checks')[0]!.prompt;
  assert.match(checks, new RegExp(`Checks failed on PR #1 \\(https://github\\.com/acme/demo/pull/1\\) at ${head}: test\\.`));
  assert.match(checks, /gh run view 4242 --repo acme\/demo --log-failed/);
  assert.match(checks, /callboard submit --task demo\.1 --revision HEAD/);
  // The fix is reviewed, and Callboard pushes it: the push is noticed at once, and the new head passes.
  await reviewSubmission(e, s1, 2, 'the fix submitted');
  await e.tickUntil('the fix pushed and seen', () => e.git('rev-parse', 'refs/remotes/origin/feat/demo') !== head
    && rows(e, 'SELECT 1 FROM prs WHERE task_id = ? AND head_oid != ?', one, head).length === 1);
  assert.match(e.cb('status'), /PR\s+PR #1 open · checks passing/);
  assert.deepEqual(followUps(e, one).filter((h) => h.kind === 'checks').map((h) => h.trigger_key), [`checks:${head}`], 'the fixed head passes, so no second prompt');

  // Changes requested: the developer of that workspace hears of it; the author is told nothing.
  const before = followUps(e, one).length;
  gh.pr(1, { head: '@refs/remotes/origin/feat/demo', review: 'CHANGES_REQUESTED' });
  await e.tickUntil('the [pr-review] item', () => /\[pr-review\]/.test(e.cb('attention')));
  assert.match(e.cb('attention', '--workspace', 'acme'), /\[pr-review\] Initiative demo · demo\.1[^\n]*\n {3}PR #1: changes are requested \(https:\/\/github\.com\/acme\/demo\/pull\/1\)\. The comments are not forwarded to the author\./);
  assert.doesNotMatch(e.cb('attention', '--workspace', 'other'), /pr-review/);
  assert.match(e.cb('status'), /changes requested/);
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.equal(followUps(e, one).length, before, 'nothing is sent to the author');
  assert.match(e.cbRaw({ CALLBOARD_PARTICIPANT: 'demo.1.author' }, 'pr', 'seen', one).out, /pr seen: this is the developer's action/);
  e.cb('pr', 'seen', one);
  assert.doesNotMatch(e.cb('attention'), /pr-review/);
});

test('a merge tells its author to stop and asks the developer to close; the other PR that now conflicts is rebased and compared', async (t) => {
  const e = setup(t);
  const { gh, one, two, s2 } = await twoOpenPrs(e);
  const old = e.git('rev-parse', 'refs/remotes/origin/feat/two');
  e.git('merge', '-q', '--no-ff', '-m', 'Merge feat/demo', 'feat/demo');
  gh.pr(1, { state: 'MERGED', head: '@refs/remotes/origin/feat/demo', mergeCommit: e.git('rev-parse', 'main') });
  gh.pr(2, { head: '@refs/remotes/origin/feat/two', mergeable: 'CONFLICTING' });
  await e.tickUntil('the pr-merged and rebase prompts sent', () => sent(e, one, 'pr-merged').length === 1 && sent(e, two, 'rebase').length === 1);
  // The author is rebasing; GitHub reports the conflict until the rebased branch is pushed.
  gh.pr(2, { head: '@refs/remotes/origin/feat/two' });
  const merged = sent(e, one, 'pr-merged')[0]!.prompt;
  assert.match(merged, new RegExp(`PR #1 \\(https://github\\.com/acme/demo/pull/1\\) merged as ${e.git('rev-parse', 'main')}\\. Your work on task demo\\.1 is done: stop here\\.`));
  const att = e.cb('attention', '--workspace', 'acme');
  assert.match(att, /\[merged\] Initiative demo · demo\.1[^\n]*\n {3}PR #1 \(https:\/\/github\.com\/acme\/demo\/pull\/1\) merged as [0-9a-f]{10}\. Its author was told the work is done\.\n {3}→ callboard close demo\.1: it ends the sessions and removes the worktrees/);
  assert.doesNotMatch(e.cb('attention', '--workspace', 'other'), /merged/);
  assert.match(e.cb('status'), /PR\s+PR #1 merged as [0-9a-f]{10}/);
  assert.equal(rows(e, 'SELECT closed_at FROM tasks WHERE id = ?', one)[0]!['closed_at' as never], null, 'Callboard does not close it by itself');
  const rebase = sent(e, two, 'rebase')[0]!.prompt;
  assert.match(rebase, new RegExp(`PR #2 \\(https://github\\.com/acme/demo/pull/2\\) now conflicts with main: .* The PR's head is ${old}\\.`));
  assert.match(rebase, new RegExp(`callboard submit --task demo\\.2 --revision HEAD --rebase-of ${old}`));

  // The rebased branch is reviewed as a rebase; it would need a force push, so Callboard gives the developer the command.
  await reviewSubmission(e, s2, 2, 'the rebase submitted');
  await e.tickUntil('the [publish] item for demo.2', () => /\[publish\][^\n]*demo\.2/.test(e.cb('attention')));
  const review = rows<{ prompt: string }>(e, "SELECT h.prompt FROM handoffs h JOIN submissions s ON h.trigger_key = 'submission:' || s.id WHERE s.rebase_of = ?", old)[0]!.prompt;
  assert.match(review, new RegExp(`This revision is a rebase: the author rebased the branch, which was at ${old}, onto main`));
  assert.match(review, /git range-diff [0-9a-f]{12}\.\.[0-9a-f]{12} [0-9a-f]{12}\.\.[0-9a-f]{12}/);
  assert.match(e.cb('attention'), new RegExp(`push --force-with-lease=refs/heads/feat/two:${old} origin [0-9a-f]{40}:refs/heads/feat/two`));
  assert.equal(e.git('rev-parse', 'refs/remotes/origin/feat/two'), old, 'nothing is forced');
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.equal(followUps(e, one).filter((h) => h.kind === 'pr-merged').length, 1, 'the merge is told once');
  assert.equal(followUps(e, two).filter((h) => h.kind === 'rebase').length, 1);
});

test('a PR closed without merging goes to the developer only; a failing gh is shown once and backs off', async (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  // A minute between polls, so a failure backs off a minute: the passes below never outrun it.
  e.cb('config', 'set', 'pr-poll', '60');
  assert.match(e.cbRaw({}, 'pr', '--task', task, '--url', 'https://github.com/other/repo/pull/3').out, /queued/);
  e.cb('tick');
  assert.match(e.cb('attention'), /pr for demo\.1: https:\/\/github\.com\/other\/repo\/pull\/3 is in other\/repo, but the task's repository is acme\/demo/);
  e.cb('pr', '--task', task, '--url', 'https://github.com/acme/demo/pull/5');
  gh.fail('HTTP 502: Bad Gateway');
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.equal(rows(e, "SELECT 1 FROM events WHERE kind = 'pr-watch-failed'").length, 1, 'reported once');
  const watch = e.cb('attention', '--workspace', 'acme');
  assert.match(watch, /\[pr-watch\] Initiative demo · demo\.1[^\n]*\n {3}Callboard cannot read PR #5 \(https:\/\/github\.com\/acme\/demo\/pull\/5\): HTTP 502: Bad Gateway\./);
  assert.equal(watch.match(/\[pr-watch\]/g)?.length, 1);
  assert.ok(gh.calls().filter((c) => c.startsWith('pr view')).length <= 2, 'backs off instead of calling every pass');

  gh.fail(null);
  gh.pr(5, { state: 'CLOSED', head: e.git('rev-parse', 'main') });
  advance(e, 61_000);
  await e.tickUntil('the [pr-closed] item', () => /\[pr-closed\]/.test(e.cb('attention')));
  assert.doesNotMatch(e.cb('attention'), /pr-watch/);
  assert.match(e.cb('attention', '--workspace', 'acme'), /\[pr-closed\] Initiative demo · demo\.1[^\n]*\n {3}PR #5 \(https:\/\/github\.com\/acme\/demo\/pull\/5\) was closed without merging\. Its author has not been told\./);
  assert.doesNotMatch(e.cb('attention', '--workspace', 'other'), /pr-closed/);
  assert.equal(rows(e, `SELECT 1 FROM handoffs WHERE kind IN ${FOLLOW_UPS}`).length, 0, 'the author is told nothing');
  assert.match(e.cb('status'), /PR\s+PR #5 closed without merging/);
  e.cb('pr', 'seen', task);
  assert.doesNotMatch(e.cb('attention'), /pr-closed/);
});
