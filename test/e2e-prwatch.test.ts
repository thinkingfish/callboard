// Callboard watches each task's PR with a fake gh: failing checks prompt the
// author once per head, review activity goes to the developer only, a merge
// tells the author to stop and, once the developer acknowledged the task and
// its sessions are ready for /exit, Callboard closes it, and another
// task's PR that now conflicts gets a rebase, which its reviewer compares with
// git range-diff. Callboard itself pushed each branch and opened each PR when
// the developer approved its body. A PR closed without merging, and a failing
// gh, need no session: they are in test/cli-prwatch.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { agentDid, basicInitiative, cbPaused, fakeGh, openGate, rows, seededConverged, setup, waitFor, type Env, type Seeded } from './helpers.ts';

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
async function twoOpenPrs(e: Env, onConflict: 'merge' | 'rebase' = 'merge'): Promise<{ gh: ReturnType<typeof fakeGh>; one: string; two: string; s1: Seeded; s2: Seeded }> {
  const gh = fakeGh(e);
  // An author does what the conflict prompt says: merge main in and submit, or rebase and submit with the old head.
  const conflict = onConflict === 'merge'
    ? [{ mergeFrom: 'main' }, { submit: { inputs: [] } }]
    : [{ rebaseOnto: 'main' }, { submit: { inputs: [], rebaseOf: '{rebase-of}' } }];
  const prof = e.profile('acme', {
    author: [
      { match: 'answered your PR-body question', do: [{ say: 'nothing to do' }] },
      { match: 'Checks failed on PR', do: [{ commit: { file: 'draft-{taskn}.md', text: 'draft {taskn}, fixed\n', message: 'Fix the test' } }, { submit: { inputs: [] } }] },
      { match: 'now conflicts with main', do: conflict },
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
  e.cb('workspace', 'set', 'other', '--fake', e.profile('other'));
  assert.doesNotMatch(e.cb('attention', '--workspace', 'other'), /pr-review/);
  assert.match(e.cb('status'), /changes requested/);
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.equal(followUps(e, one).length, before, 'nothing is sent to the author');
  assert.match(e.cbRaw({ CALLBOARD_PARTICIPANT: 'demo.1.author' }, 'pr', 'seen', one).out, /pr seen: this is the developer's action/);
  e.cb('pr', 'seen', one);
  assert.doesNotMatch(e.cb('attention'), /pr-review/);
});

test('a merge tells its author to stop and asks the developer to close; the other PR that now conflicts, in a repository that keeps its history linear, is rebased and compared', async (t) => {
  const e = setup(t);
  const { gh, one, two, s2 } = await twoOpenPrs(e, 'rebase');
  gh.mergeSettings({ linear: 'rules' });
  const old = e.git('rev-parse', 'refs/remotes/origin/feat/two');
  e.git('merge', '-q', '--no-ff', '-m', 'Merge feat/demo', 'feat/demo');
  gh.pr(1, { state: 'MERGED', head: '@refs/remotes/origin/feat/demo', mergeCommit: e.git('rev-parse', 'main') });
  gh.pr(2, { head: '@refs/remotes/origin/feat/two', mergeable: 'CONFLICTING' });
  await e.tickUntil('the pr-merged and rebase prompts sent', () => sent(e, one, 'pr-merged').length === 1 && sent(e, two, 'rebase').length === 1);
  // The author is rebasing; GitHub reports the conflict until the rebased branch is pushed.
  gh.pr(2, { head: '@refs/remotes/origin/feat/two' });
  const merged = sent(e, one, 'pr-merged')[0]!.prompt;
  assert.match(merged, new RegExp(`PR #1 \\(https://github\\.com/acme/demo/pull/1\\) merged as ${e.git('rev-parse', 'main')}\\. Your work on task demo\\.1 is done: stop here\\.`));
  assert.match(merged, /Callboard closes the task once the developer has acknowledged it, which ends this session and removes its worktree\./);
  // Once the author's turn on the merge prompt ended: until then the item names that session as well.
  const prof = rows<{ profile: string }>(e, 'SELECT profile FROM participants WHERE id = ?', `${one}.author`)[0]!.profile;
  await e.tickUntil("demo.1's author idle after the merge prompt", () => agentDid(prof, 'turn-end', { role: 'author', detail: 'merged as' }) > 0
    && rows(e, "SELECT 1 FROM participants WHERE id = ? AND state = 'idle'", `${one}.author`).length === 1);
  const att = e.cb('attention', '--workspace', 'acme');
  assert.match(att, /\[merged\] Initiative demo · demo\.1[^\n]*\n {3}PR #1 \(https:\/\/github\.com\/acme\/demo\/pull\/1\) merged as [0-9a-f]{10}\. Its author was told the work is done\. Callboard closes demo\.1 once nothing waits on its close: it waits on your acknowledgment of round 1 \(callboard ack demo\.1\)\.\n {3}→ callboard ack demo\.1; Callboard then closes it, or close it now: callboard close demo\.1/);
  e.cb('workspace', 'set', 'other', '--fake', e.profile('other'));
  assert.doesNotMatch(e.cb('attention', '--workspace', 'other'), /merged/);
  assert.match(e.cb('status'), /PR\s+PR #1 merged as [0-9a-f]{10}/);
  assert.equal(rows(e, 'SELECT closed_at FROM tasks WHERE id = ?', one)[0]!['closed_at' as never], null, 'Callboard does not close it before the developer acknowledges it');
  const rebase = sent(e, two, 'rebase')[0]!.prompt;
  assert.match(rebase, new RegExp(`PR #2 \\(https://github\\.com/acme/demo/pull/2\\) now conflicts with main: .* The PR's head is ${old}\\.`));
  assert.match(rebase, /Rebase rather than merge: the repository keeps main's history linear \(its rules for main require linear history\), so a merge commit could not land\./);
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

/**
 * demo.1 converged, its PR body approved, and PR #7 opened by Callboard, with
 * only its author's session running: its turn on the merge prompt does `onMerge`.
 */
async function authorOnPr(e: Env, onMerge: unknown[], more: unknown[] = []): Promise<{ gh: ReturnType<typeof fakeGh>; task: string; author: { worktree: string; profile: string; adapter_ref: string } }> {
  const gh = fakeGh(e);
  const prof = e.profile('acme', {
    author: [
      { match: 'answered your PR-body question', do: [{ say: 'nothing to do' }] },
      { match: 'merged as', do: onMerge },
      ...more,
    ],
  });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('config', 'set', 'pr-poll', '0');
  const s = seededConverged(e, { task, prBody: true });
  s.start('author');
  await e.tickUntil('the PR-body question', () => rows(e, "SELECT 1 FROM questions WHERE status = 'open'").length === 1);
  e.cb('answer', `Q${rows<{ id: number }>(e, "SELECT id FROM questions WHERE status = 'open'")[0]!.id}`, '--approve');
  await e.tickUntil('the PR opened and polled', () => rows(e, 'SELECT 1 FROM prs WHERE head_oid IS NOT NULL').length === 1);
  const author = rows<{ worktree: string; profile: string; adapter_ref: string }>(e, 'SELECT worktree, profile, adapter_ref FROM participants WHERE id = ?', `${task}.author`)[0]!;
  return { gh, task, author };
}

test('an acknowledged task whose PR merged waits for its author to finish its turn, then Callboard closes it', async (t) => {
  const e = setup(t);
  const { gh, task, author } = await authorOnPr(e, [{ gate: 'merged' }, { say: 'stopping' }]);
  e.cb('ack', task);

  // Squash-merged: main never gets the branch's commits, and Callboard's push set no upstream.
  gh.pr(7, { state: 'MERGED', head: '@refs/remotes/origin/feat/demo', mergeCommit: 'a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5' });
  await e.tickUntil('the author on its turn on the merge', () => agentDid(author.profile, 'waiting', { role: 'author', detail: 'merged' }) > 0
    && rows(e, "SELECT 1 FROM participants WHERE id = ? AND state = 'working'", `${task}.author`).length === 1);
  e.cb('tick');
  assert.equal(rows<{ closed_at: string | null }>(e, 'SELECT closed_at FROM tasks WHERE id = ?', task)[0]!.closed_at, null, 'not closed while its author works');
  const att = e.cb('attention').replace(/\n\s+/g, ' ');
  assert.match(att, /Callboard closes demo\.1 once nothing waits on its close: it waits on demo\.1\.author \(fake-author\) to be ready for \/exit: [^.;]+\. → nothing: Callboard closes it once that ends \(callboard close demo\.1 says what closing it now would take\)/);
  assert.doesNotMatch(att, /acknowledgment|docs/, 'only what still waits');

  openGate(author.profile, 'merged');
  await e.tickUntil('the task closed', () => rows(e, 'SELECT 1 FROM tasks WHERE id = ? AND closed_at IS NOT NULL', task).length === 1);
  assert.match(e.cb('log', task), /session-ended[^\n]*\/exit typed/);
  // The test made the author's worktree before its launch, so close keeps it: removing a pushed one is in cli-close-merged.test.ts.
  assert.match(e.cb('log', task), /worktree-kept[^\n]*it existed before Callboard launched the session/);
  assert.ok(existsSync(author.worktree));
  assert.equal(e.sessions().length, 0);
});

test('a merged task whose author turns busy after the close checked it stays open until the author is idle, then Callboard closes it', async (t) => {
  const e = setup(t);
  // Its harness starts a turn of its own once the author is idle again, as Claude Code does when a background command finishes.
  const { gh, task, author } = await authorOnPr(e, [{ say: 'stopping' }], [{ match: 'task-notification', do: [{ gate: 'writing' }, { say: 'written' }] }]);
  gh.pr(7, { state: 'MERGED', head: '@refs/remotes/origin/feat/demo', mergeCommit: 'a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5' });
  await e.tickUntil('the author idle after the merge prompt', () => agentDid(author.profile, 'turn-end', { role: 'author', detail: 'merged as' }) > 0
    && rows(e, "SELECT 1 FROM participants WHERE id = ? AND state = 'idle'", `${task}.author`).length === 1);
  e.cb('ack', task);

  // The pass's close finds the author ready for /exit; before it types /exit, the author's harness starts that turn.
  const pass = cbPaused(e, 'close-checked', 'tick');
  await pass.reached('the close to find every session ready for /exit');
  e.tmux('set-buffer', '-b', 'notification', '<task-notification>a background command finished</task-notification>');
  e.tmux('paste-buffer', '-p', '-d', '-b', 'notification', '-t', `=${author.adapter_ref}:`);
  e.tmux('send-keys', '-t', `=${author.adapter_ref}:`, 'Enter');
  await waitFor('the author working on the notification', () => agentDid(author.profile, 'waiting', { role: 'author', detail: 'writing' }) > 0, { env: e });
  pass.open();
  const r = await pass.done;
  assert.equal(r.status, 0, r.out);
  const closed = () => rows<{ closed_at: string | null }>(e, 'SELECT closed_at FROM tasks WHERE id = ?', task)[0]!.closed_at;
  assert.equal(closed(), null, `not closed while its author works:\n${r.out}`);
  assert.ok(e.sessions().includes(author.adapter_ref), 'the working author is left alone');
  assert.doesNotMatch(e.cb('log', task), /session-left/, 'nothing is left running');
  e.cb('tick');
  assert.equal(closed(), null, 'still not closed while its author works');
  assert.doesNotMatch(e.cb('attention'), /close-left/);
  assert.match(e.cb('attention').replace(/\n\s+/g, ' '), /it waits on demo\.1\.author \(fake-author\) to be ready for \/exit/);

  openGate(author.profile, 'writing');
  await e.tickUntil('the task closed', () => closed() !== null);
  assert.match(e.cb('log', task), /session-ended[^\n]*\/exit typed/);
  assert.equal(e.sessions().length, 0);
  assert.doesNotMatch(e.cb('attention'), /close-left/);
});

test('a merged task that waits on the acknowledgment never waits for its idle session to settle, in attention or in a pass', async (t) => {
  const e = setup(t);
  const { gh, task, author } = await authorOnPr(e, [{ say: 'stopping' }]);
  gh.pr(7, { state: 'MERGED', head: '@refs/remotes/origin/feat/demo', mergeCommit: 'a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5' });
  await e.tickUntil('the author idle after the merge prompt', () => agentDid(author.profile, 'turn-end', { role: 'author', detail: 'merged as' }) > 0
    && rows(e, "SELECT 1 FROM participants WHERE id = ? AND state = 'idle'", `${task}.author`).length === 1);
  // A minute between the two screen reads that tell an idle session has settled: a view or pass that settles it takes that long.
  e.tmux('set-option', '-t', `${author.adapter_ref}:`, '@callboard_settle_ms', '60000');
  const timed = (what: string, f: () => string): string => {
    const t0 = performance.now();
    const out = f();
    assert.ok(performance.now() - t0 < 30_000, `${what} settled the idle session (${Math.round(performance.now() - t0)} ms)`);
    return out;
  };
  const att = timed('attention', () => e.cb('attention')).replace(/\n\s+/g, ' ');
  assert.match(att, /it waits on your acknowledgment of round 1 \(callboard ack demo\.1\)\./);
  timed('a pass', () => e.cb('tick'));
  assert.equal(rows<{ closed_at: string | null }>(e, 'SELECT closed_at FROM tasks WHERE id = ?', task)[0]!.closed_at, null);

  // Once acknowledged, the close settles the session before it types /exit, at the fake harness's own pace.
  e.tmux('set-option', '-t', `${author.adapter_ref}:`, '@callboard_settle_ms', '100');
  e.cb('ack', task);
  await e.tickUntil('the task closed', () => rows(e, 'SELECT 1 FROM tasks WHERE id = ? AND closed_at IS NOT NULL', task).length === 1);
});

test('a PR that conflicts with main is fixed by merging main in, and Callboard pushes the merge without force (I106)', async (t) => {
  const e = setup(t);
  const { gh, one, two, s2 } = await twoOpenPrs(e);
  const old = e.git('rev-parse', 'refs/remotes/origin/feat/two');
  e.git('merge', '-q', '--no-ff', '-m', 'Merge feat/demo', 'feat/demo');
  gh.pr(1, { state: 'MERGED', head: '@refs/remotes/origin/feat/demo', mergeCommit: e.git('rev-parse', 'main') });
  gh.pr(2, { head: '@refs/remotes/origin/feat/two', mergeable: 'CONFLICTING' });
  await e.tickUntil('the conflict prompt sent', () => sent(e, one, 'pr-merged').length === 1 && sent(e, two, 'rebase').length === 1);
  const prompt = sent(e, two, 'rebase')[0]!.prompt;
  assert.match(prompt, /1\. git fetch origin, then git merge origin\/main, and resolve the conflicts in that one merge commit\. Do not rebase/);
  assert.doesNotMatch(prompt, /rebase-of|force push/);
  // The author merges main in and submits; GitHub reports the conflict until the merge is pushed.
  gh.pr(2, { head: '@refs/remotes/origin/feat/two' });
  await reviewSubmission(e, s2, 2, 'the merge submitted');
  const merged = rows<{ commit_sha: string; rebase_of: string | null }>(e, 'SELECT commit_sha, rebase_of FROM submissions WHERE task_id = ? ORDER BY id DESC', two)[0]!;
  assert.equal(merged.rebase_of, null, 'a merge is a normal revision');
  assert.equal(e.git('rev-list', '--parents', '-n', '1', merged.commit_sha).split(' ').length, 3, 'one merge commit, with the old head and main as parents');
  await e.tickUntil('the merge pushed', () => e.git('-C', gh.remote, 'rev-parse', 'refs/heads/feat/two') === merged.commit_sha);
  assert.equal(e.git('merge-base', '--is-ancestor', old, merged.commit_sha), '', 'the old head is kept: nothing was forced');
  assert.doesNotMatch(e.cb('attention'), /\[publish\][^\n]*demo\.2/, 'nothing is left for the developer to push');
  assert.equal(rows(e, "SELECT 1 FROM publishes WHERE task_id = ? AND step = 'push' AND status = 'failed'", two).length, 0);
});
