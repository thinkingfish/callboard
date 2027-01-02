// What Callboard publishes once the developer approves a PR body: a failed
// push or gh raised to the developer with the command to run by hand, and
// tried again only when they ask; a rebased branch never force-pushed; a
// body edited on GitHub shown with its difference, restored or kept; a new
// approved body set on the open PR; a parked task's PR opened with no
// session; a PR opened only on the converged commit, and a failure that a
// later push does not hide; a private name in an approved body held back; a
// PR-body question that waits for its review to converge, so it never holds
// a newer one; and a branch with no commits, whose decision fits only the
// round it was asked for, and whose "close it" waits for its sessions. Fake
// gh and a bare origin. Every task but the parked one and the last converges
// seeded (seededConverged), with no session, and the test makes the author's
// and reviewer's later moves; those two run in tmux, with the fake harness.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from '../../src/spawn.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { advance, agentDid, atPrompt, basicInitiative, fakeGh, openGate, rows, seededConverged, seededPair, setup, typeInto, waitFor, waitForScreen, type Env, type FakeGh, type Seeded } from '../helpers.ts';

const converged = (body = 'Nothing actionable.') => [{ checkout: '' }, { note: { role: 'reviewer', verdict: 'converged', body } }];

/**
 * A pair task converged with its PR-body question open, seeded with no
 * session (seededConverged): the author committed draft.md (or files) and
 * submitted, the reviewer converged, and the author asked for the PR body as
 * prompted. before runs once fakeGh is set up and before the task converges;
 * author gives the author's session its script, for a test that starts it.
 */
function pairTask(e: Env, opts: { author?: unknown[]; files?: { file: string; text: string; message?: string }[]; before?: (gh: FakeGh) => void } = {}): { task: string; gh: FakeGh; s: Seeded } {
  const gh = fakeGh(e);
  const prof = e.profile('acme', { author: [...(opts.author ?? []), ...[1, 2, 3].map(() => ({ match: 'answered your PR-body question', do: [{ say: 'nothing to do' }] }))] });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('config', 'set', 'pr-poll', '0');
  opts.before?.(gh);
  const s = seededConverged(e, { task, files: opts.files, prBody: true });
  return { task, gh, s };
}

/** The same task brought there by a fake author and reviewer in tmux: the exchange end to end. */
function exchangeTask(e: Env, extra: { author?: unknown[]; reviewer?: unknown[] } = {}): { task: string; gh: FakeGh; prof: string } {
  const gh = fakeGh(e);
  const prof = e.profile('acme', {
    author: [
      ...(extra.author ?? []),
      { match: 'You are the author', do: [{ commit: { file: 'draft.md', text: 'draft v1\n', message: 'Draft' } }, { submit: { inputs: [] } }] },
      { match: 'draft the PR body', do: [{ askAsPrompted: true }] },
      // A rule answers one prompt: one for each answer and review a test may bring.
      ...[1, 2, 3].map(() => ({ match: 'answered your PR-body question', do: [{ say: 'nothing to do' }] })),
    ],
    reviewer: [...(extra.reviewer ?? []), ...[1, 2, 3, 4, 5].map(() => ({ match: 'Review request|answered in round|submitted a revision of', do: converged() }))],
  });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('config', 'set', 'pr-poll', '0');
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('delivery', 'on', 'demo');
  e.cb('start', task);
  return { task, gh, prof };
}

const onOrigin = (gh: FakeGh, branch: string) => {
  try {
    return execFileSync('git', ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: gh.remote, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
};

const openQuestion = (e: Env) => rows<{ id: number; status: string; commit_sha: string }>(e, "SELECT id, status, commit_sha FROM questions WHERE kind = 'pr-body' AND status = 'open'")[0];
const authorWorktree = (e: Env, task: string) => rows<{ worktree: string }>(e, "SELECT worktree FROM participants WHERE id = ?", `${task}.author`)[0]!.worktree;
const asAuthor = (task: string) => ({ CALLBOARD_PARTICIPANT: `${task}.author`, CALLBOARD_TASK: task, CALLBOARD_LAUNCH: '1' });

/** Commits in the author's worktree and submits it, as the author would; the reviewer's round is the test's to sign (s.review). */
function submitAsAuthor(s: Seeded, file: string, text: string, opts: { resetTo?: string } = {}): string {
  if (opts.resetTo) execFileSync('git', ['reset', '-q', '--soft', opts.resetTo], { cwd: s.worktree, stdio: 'ignore' });
  s.commit(file, text);
  return s.submit();
}

test('a failed push and a failed gh pr create go to the developer with the command to run by hand; Callboard tries again only when asked, and never forces', async (t) => {
  const e = setup(t);
  const { task, gh } = pairTask(e);
  await e.tickUntil('the PR-body question', () => openQuestion(e));
  const commit = e.git('rev-parse', 'feat/demo');
  // Someone else pushed to the branch: the push is rejected, not forced.
  const other = e.git('commit-tree', '-m', 'Someone else', `${e.git('rev-parse', 'main')}^{tree}`);
  execFileSync('git', ['push', '-q', gh.remote, `${other}:refs/heads/feat/demo`], { cwd: e.repo, stdio: 'ignore' });
  // Nobody here fetched it. Git 2.56 moves origin/feat/demo on that push all the same (the path is origin's push URL), which would
  // make this the rebased-branch case below; without it, Callboard pushes and origin rejects the push.
  execFileSync('git', ['update-ref', '-d', 'refs/remotes/origin/feat/demo'], { cwd: e.repo });
  gh.failCreate('GraphQL: Resource not accessible by integration (createPullRequest)');

  e.cb('answer', `Q${openQuestion(e)!.id}`, 'open it');
  await e.tickUntil('the push refused', () => /\[publish\]/.test(e.cb('attention')));
  let att = e.cb('attention');
  assert.match(att, new RegExp(`Callboard could not push ${commit.slice(0, 10)}, the converged commit, to feat/demo on origin: .*rejected.*\\. It tries again only when you ask; nothing was forced\\.`));
  assert.ok(att.includes(`→ run it by hand: git -C ${e.repo} push origin ${commit}:refs/heads/feat/demo\n     or fix the cause\n     then callboard pr retry demo.1`), att);
  assert.equal(onOrigin(gh, 'feat/demo'), other, 'the remote kept what it had');
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.equal(rows(e, "SELECT 1 FROM publishes WHERE step = 'push'").length, 1, 'not tried again on its own');

  // The developer clears the way and asks again: the push goes, then gh pr create fails.
  execFileSync('git', ['update-ref', '-d', 'refs/heads/feat/demo'], { cwd: gh.remote });
  assert.match(e.cb('pr', 'retry', task), /Callboard tries again on its next pass/);
  await e.tickUntil('the PR refused', () => /could not open the PR/.test(e.cb('attention')));
  assert.equal(onOrigin(gh, 'feat/demo'), commit);
  att = e.cb('attention');
  assert.match(att, /Callboard could not open the PR for feat\/demo with the body you approved in Q1: GraphQL: Resource not accessible by integration \(createPullRequest\)\./);
  assert.match(att, /→ run it by hand: gh pr create --repo acme\/demo --base main --head feat\/demo --title 'Change feat\/demo' --body-file \S+v1-agent\.md\n {5}then record it: callboard pr --task demo\.1 --url <the URL gh printed>\n {5}or fix the cause\n {5}then callboard pr retry demo\.1/);
  assert.doesNotMatch(att, /could not push/, 'the push is done');

  gh.failCreate(null);
  e.cb('pr', 'retry', task);
  await e.tickUntil('the PR opened', () => rows(e, 'SELECT 1 FROM prs').length === 1);
  assert.doesNotMatch(e.cb('attention'), /\[publish\]/);
  assert.match(e.cb('log', task), /Callboard opened PR #7 with the body you approved in Q1/);
  assert.match(e.cbRaw({}, 'pr', 'retry', task).out, /nothing it could not publish/);
});

test('a rebased branch is never force-pushed: the developer gets the command, and once it is pushed by hand the item goes', async (t) => {
  const e = setup(t);
  const { task, gh, s } = pairTask(e);
  await e.tickUntil('the PR-body question', () => openQuestion(e));
  e.cb('answer', `Q${openQuestion(e)!.id}`, 'open it');
  await e.tickUntil('the PR opened', () => rows(e, 'SELECT 1 FROM prs').length === 1);
  const old = onOrigin(gh, 'feat/demo')!;

  // The author rewrites the branch (as a rebase does) and its review converges.
  const rebased = submitAsAuthor(s, 'draft.md', 'draft v1, rebased\n', { resetTo: 'main' });
  s.review('converged');
  await e.tickUntil('the push refused', () => /\[publish\]/.test(e.cb('attention')));
  const att = e.cb('attention');
  assert.match(att, new RegExp(`does not descend from ${old.slice(0, 10)}, the head of feat/demo on origin \\(the branch was rebased, or someone else pushed to it\\); Callboard never force-pushes`));
  const cmd = new RegExp(`run it by hand: (git -C \\S+ push --force-with-lease=refs/heads/feat/demo:${old} origin ${rebased}:refs/heads/feat/demo)\\n`).exec(att)?.[1];
  assert.ok(cmd, att);
  assert.equal(onOrigin(gh, 'feat/demo'), old);

  // The developer runs it: origin/<branch> moves, and the item goes without a retry.
  execFileSync('sh', ['-c', cmd!], { stdio: 'ignore' });
  assert.equal(onOrigin(gh, 'feat/demo'), rebased);
  e.cb('tick');
  assert.doesNotMatch(e.cb('attention'), /\[publish\]/);
  assert.equal(rows(e, "SELECT 1 FROM publishes WHERE step = 'push' AND status = 'failed'").length, 1, 'Callboard tried once, without force');
});

test('a body edited on GitHub is shown against the approved one, then restored or kept; a newly approved body is set on the open PR; journal shows the recorded PR', async (t) => {
  const e = setup(t);
  mkdirSync(join(e.repo, 'docs', 'journal'), { recursive: true });
  writeFileSync(join(e.repo, 'docs', 'journal', 'README.md'), '# Journal\n');
  e.git('add', '.');
  e.git('commit', '-qm', 'journal');
  const entry = 'docs/journal/2026-12-02-demo.md';
  const { task, gh, s } = pairTask(e, {
    author: [{ match: 'close the engineering journal entry', do: [{ say: 'later' }] }],
    files: [{ file: entry, text: '---\nstatus: open\nopened: 2026-12-02\n---\n# Demo entry\n', message: 'Open the entry' }],
  });
  // The answer to the author's next question is delivered to its session.
  s.start('author');
  await e.tickUntil('the PR-body question', () => openQuestion(e));
  e.cb('answer', `Q${openQuestion(e)!.id}`, 'open it');
  await e.tickUntil('the PR opened and polled', () => rows(e, 'SELECT 1 FROM prs WHERE body IS NOT NULL').length === 1);
  const approved = rows<{ text: string }>(e, 'SELECT text FROM documents WHERE question_id = 1')[0]!.text;
  assert.equal(gh.view(7).body, approved);
  assert.doesNotMatch(e.cb('attention'), /pr-body-edited/);
  // The entry's frontmatter names no PR yet; the journal shows the one Callboard recorded.
  assert.match(e.cb('journal', '--repo', authorWorktree(e, task)), /2026-12-02 {2}open {4}#7 {2}Demo entry/);

  gh.editBody(7, `${approved}\nEdited on GitHub.\n`);
  await e.tickUntil('the edit seen', () => /\[pr-body-edited\]/.test(e.cb('attention')));
  let att = e.cb('attention');
  assert.match(att, /PR #7 \(https:\/\/github\.com\/acme\/demo\/pull\/7\) has a body that differs from the one you approved in Q1: someone edited it on GitHub\. 2 lines added \(- yours, \+ GitHub's\):\n {5}\+ \n {5}\+ Edited on GitHub\./);
  assert.match(att, /→ put yours back: callboard pr restore demo\.1\n {5}or keep GitHub's as the approved body: callboard pr keep demo\.1/);
  // A name marked private since the approval is not put back: the body says "## Summary".
  e.cb('pref', 'set', 'privacy.names', 'Summary');
  const refused = e.cbRaw({}, 'pr', 'restore', task);
  assert.equal(refused.status, 2, refused.out);
  assert.match(refused.out, /the body you approved in Q1 holds a name marked private \(not shown here\), at \S+v1-agent\.md:5, so Callboard does not put it back/);
  assert.doesNotMatch(refused.out, /Summary/);
  assert.match(gh.view(7).body ?? '', /Edited on GitHub/, 'GitHub keeps the edited body');
  e.cb('pref', 'unset', 'privacy.names');
  assert.match(e.cb('pr', 'restore', task), /PR #7 carries the body you approved in Q1 again/);
  assert.equal(gh.view(7).body, approved);
  await e.tickUntil('the item gone', () => !/\[pr-body-edited\]/.test(e.cb('attention')));

  gh.editBody(7, 'Rewritten on GitHub.\n');
  await e.tickUntil('the second edit seen', () => /\[pr-body-edited\]/.test(e.cb('attention')));
  assert.match(e.cb('pr', 'keep', task), /PR #7's body as edited on GitHub is the approved one now, saved as \S+v2-developer\.md/);
  e.cb('tick');
  assert.doesNotMatch(e.cb('attention'), /\[pr-body-edited\]/);

  // The author wants a different body: a new question, and on approval Callboard sets it on the PR.
  const wt = authorWorktree(e, task);
  const file = join(wt, '..', 'pr-bodies', 'next.md');
  mkdirSync(join(wt, '..', 'pr-bodies'), { recursive: true });
  writeFileSync(file, '## TL;DR\n\nA better body.\n\n## Summary\n\nMore.\n');
  const asked = e.cbRaw(asAuthor(task), 'ask', '--task', task, '--kind', 'pr-body', '--title', 'Do the demo', '--file', file, 'PR body for feat/demo, again');
  assert.equal(asked.status, 0, asked.out);
  await e.tickUntil('the new question open', () => openQuestion(e)?.id === 2);
  e.cb('answer', 'Q2', '--approve');
  await e.tickUntil('the new body on the PR', () => gh.view(7).body === '## TL;DR\n\nA better body.\n\n## Summary\n\nMore.\n');
  assert.equal(gh.view(7).title, 'Do the demo');
  assert.ok(gh.calls().some((c) => /^pr edit https:\/\/github\.com\/acme\/demo\/pull\/7 --title Do the demo --body-file \S+Q2\/v1-agent\.md$/.test(c)));
  await e.tickUntil('the answer sent', () => rows(e, "SELECT 1 FROM handoffs WHERE kind = 'answer' AND trigger_key = 'answer:Q2' AND status = 'sent'").length);
  assert.match(rows<{ prompt: string }>(e, "SELECT prompt FROM handoffs WHERE trigger_key = 'answer:Q2'")[0]!.prompt, /Callboard sets the approved title and body on PR #7/);
  e.cb('tick');
  assert.doesNotMatch(e.cb('attention'), /\[pr-body-edited\]|\[publish\]/);
});

test('a parked task gets its PR opened on approval with no session started; the answer waits for the resume', async (t) => {
  const e = setup(t);
  const note = (who: string) => ({
    match: 'The developer is parking task[\\s\\S]*callboard handoff-note --task \\S+ --file - <<',
    do: [{ cb: ['handoff-note', '--task', '{task}', '--file', '-'], input: `NOTE-${who}: waiting on the PR body\n` }],
  });
  const { task, gh } = exchangeTask(e, { author: [note('author')], reviewer: [note('reviewer')] });
  await e.tickUntil('the PR-body question', () => openQuestion(e));
  await e.tickUntil('both sessions idle', () => rows(e, "SELECT 1 FROM participants WHERE task_id = ? AND status = 'running' AND state = 'idle'", task).length === 2);
  e.cb('park', task, '--reason', 'waiting on the body');
  await e.tickUntil('the task parked', () => rows(e, 'SELECT 1 FROM tasks WHERE id = ? AND parked_at IS NOT NULL', task).length);
  assert.equal(e.sessions().length, 0);
  const launches = rows(e, 'SELECT 1 FROM launches').length;

  e.cb('answer', `Q${openQuestion(e)!.id}`, 'open it');
  await e.tickUntil('the PR opened', () => rows(e, 'SELECT 1 FROM prs').length === 1);
  assert.equal(onOrigin(gh, 'feat/demo'), e.git('rev-parse', 'feat/demo'));
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.equal(e.sessions().length, 0, 'no session started');
  assert.equal(rows(e, 'SELECT 1 FROM launches').length, launches);
  assert.deepEqual(rows(e, "SELECT status FROM handoffs WHERE kind = 'answer'").map((r) => (r as { status: string }).status), ['pending'], 'the answer waits for the resume');
  assert.match(e.cb('status'), /PR #7/);
});

test('a PR-body question waits while a newer revision is under review, never holds that review, and goes back to its author, who asks again for the commit that converged', async (t) => {
  const e = setup(t);
  const { task, s } = pairTask(e);
  const first = await e.tickUntil('the PR-body question', () => openQuestion(e));
  assert.equal(first.commit_sha, e.git('rev-parse', 'feat/demo'));
  assert.match(e.cb('attention'), /\[decision\]/);

  // The author submits again before the developer answers: the review goes ahead, and the question waits.
  const next = submitAsAuthor(s, 'draft.md', 'draft v2\n');
  await e.tickUntil('the question waiting', () => rows(e, "SELECT 1 FROM questions WHERE id = ? AND status = 'waiting'", first.id).length);
  assert.doesNotMatch(e.cb('attention'), /\[decision\]/);
  assert.match(e.cbRaw({}, 'answer', `Q${first.id}`, 'open it').out, /Q1 waits: the review of demo\.1's latest revision has not converged, so its PR body is not before you yet/);
  // The review of the new revision goes to the reviewer, held only because no reviewer session runs here (seeded), not for the question.
  const sub = rows<{ id: number }>(e, 'SELECT id FROM submissions WHERE task_id = ? AND commit_sha = ?', task, next)[0]!.id;
  assert.deepEqual(rows<{ to_participant: string; status: string; hold_reason: string }>(e, 'SELECT to_participant, status, hold_reason FROM handoffs WHERE trigger_key = ?', `submission:${sub}`).map((h) => ({ ...h })),
    [{ to_participant: `${task}.reviewer`, status: 'pending', hold_reason: 'waiting: fake-reviewer is planned' }], 'the review of the new revision is not held for the question');
  s.review('converged');
  // The change moved on since the text was written: its author looks at it first, and asks again, here with the same text.
  await e.tickUntil('the author asked to renew the text', () => rows(e, "SELECT 1 FROM handoffs WHERE kind = 'pr-body' AND trigger_key LIKE 'converged:%:text:Q1:%'").length === 1);
  assert.equal(openQuestion(e), undefined, 'the developer is not asked about the old text');
  const again = s.askPrBody();
  assert.equal(openQuestion(e)?.id, again.id);
  assert.equal(again.commit_sha, next);
  assert.equal(rows(e, "SELECT 1 FROM handoffs WHERE kind IN ('re-review', 'first-review') AND hold_reason LIKE 'paused%'").length, 0, 'no review was paused on it');
  assert.equal(rows(e, "SELECT 1 FROM handoffs WHERE kind = 'pr-body'").length, 2, 'the author is asked once');

  // A body asked for while a review is under way waits for it; a newer one replaces it.
  submitAsAuthor(s, 'draft.md', 'draft v3\n');
  const file = join(e.dir, 'body.md');
  writeFileSync(file, '## TL;DR\n\nv3\n');
  for (const title of ['One', 'Two']) assert.equal(e.cbRaw(asAuthor(task), 'ask', '--task', task, '--kind', 'pr-body', '--title', title, '--file', file, 'Again?').status, 0);
  e.cb('tick');
  const states = rows<{ id: number; status: string; title: string }>(e, "SELECT id, status, title FROM questions WHERE kind = 'pr-body' ORDER BY id");
  assert.deepEqual(states.map((q) => `${q.title}:${q.status}`), ['Change feat/demo:withdrawn', 'Change feat/demo:withdrawn', 'One:withdrawn', 'Two:waiting']);
  assert.match(e.cbRaw({}, 'answer', 'Q1', 'open it').out, /Q1 withdrawn: Q2 replaces its PR body\. Nothing was recorded/);
});

test('a failed gh pr create stays before the developer after a later push; on retry the PR opens only if origin still has the converged commit', async (t) => {
  const e = setup(t);
  const { task, gh, s } = pairTask(e);
  await e.tickUntil('the PR-body question', () => openQuestion(e));
  gh.failCreate('HTTP 502: Bad Gateway');
  e.cb('answer', `Q${openQuestion(e)!.id}`, 'open it');
  await e.tickUntil('the PR refused', () => /could not open the PR/.test(e.cb('attention')));

  // A later revision converges, and the developer approves the text for it: it is pushed, and the failure to open the PR is theirs to see.
  const next = submitAsAuthor(s, 'draft.md', 'draft v2\n');
  s.review('converged');
  await e.tickUntil('the question again', () => openQuestion(e));
  const again = openQuestion(e)!.id;
  e.cb('answer', `Q${again}`, '--approve');
  await e.tickUntil('the new commit pushed', () => onOrigin(gh, 'feat/demo') === next);
  await e.tickUntil('the PR refused again', () => /could not open the PR/.test(e.cb('attention')));
  assert.match(e.cb('attention'), new RegExp(`\\[publish\\][^\\n]*\\n {3}Callboard could not open the PR for feat/demo with the body you approved in Q${again}: HTTP 502: Bad Gateway\\.`));

  // Someone else pushes on top of it before the developer asks again: the PR is not opened on their commit.
  const other = e.git('commit-tree', '-p', next, '-m', 'Someone else', `${next}^{tree}`);
  execFileSync('git', ['push', '-q', gh.remote, `${other}:refs/heads/feat/demo`], { cwd: e.repo, stdio: 'ignore' });
  gh.failCreate(null);
  const creates = gh.calls().filter((c) => c.startsWith('pr create')).length;
  e.cb('pr', 'retry', task);
  await e.tickUntil('the moved branch reported', () => /is no longer the converged commit/.test(e.cb('attention')));
  const att = e.cb('attention');
  assert.match(att, new RegExp(`Callboard could not open the PR for feat/demo with the body you approved in Q${again}: feat/demo on origin is no longer the converged commit ${next.slice(0, 10)}: pushing it again to check, git refused \\(.*rejected.*\\)\\. Callboard opens the PR only on the commit whose review converged`));
  assert.match(att, /→ fix the cause\n {5}then callboard pr retry demo\.1/);
  assert.equal(gh.calls().filter((c) => c.startsWith('pr create')).length, creates, 'gh pr create was not run');
  assert.equal(onOrigin(gh, 'feat/demo'), other, 'nothing was forced');
  assert.equal(rows(e, 'SELECT 1 FROM prs').length, 0);
});

test('origin pushing to another repository than the one Callboard checks is refused before any push; a failed push stays shown though origin is ahead of it', async (t) => {
  const e = setup(t);
  const { task, gh } = pairTask(e);
  await e.tickUntil('the PR-body question', () => openQuestion(e));
  const commit = e.git('rev-parse', 'feat/demo');
  // A push URL pointing at a fork: Callboard would check acme/demo and publish to someone/fork.
  e.git('config', 'remote.origin.pushurl', 'https://github.com/someone/fork.git');
  e.cb('answer', `Q${openQuestion(e)!.id}`, 'open it');
  await e.tickUntil('the push refused', () => /\[publish\]/.test(e.cb('attention')));
  const att = e.cb('attention');
  assert.match(att, new RegExp(`could not push ${commit.slice(0, 10)}, the converged commit, to feat/demo on origin: origin fetches from https://github\\.com/acme/demo\\.git but pushes to https://github\\.com/someone/fork\\.git, a different repository\\.`));
  assert.match(att, /→ fix the cause\n {5}then callboard pr retry demo\.1/);
  assert.equal(onOrigin(gh, 'feat/demo'), null, 'nothing was pushed');
  assert.deepEqual(gh.calls().filter((c) => /^pr (create|edit)/.test(c)), []);

  // An ssh host alias names no repository Callboard can read, so it is refused too.
  e.git('config', 'remote.origin.pushurl', 'fork:someone/fork.git');
  e.cb('pr', 'retry', task);
  await e.tickUntil('the alias refused', () => /cannot tell is the same repository/.test(e.cb('attention')));
  assert.match(e.cb('attention'), /but pushes to fork:someone\/fork\.git, which Callboard cannot tell is the same repository\./);
  assert.equal(onOrigin(gh, 'feat/demo'), null, 'nothing was pushed');

  // An alias for both URLs: git can push through it, but Callboard cannot tell which repository to check or open the PR in, so it does not push.
  e.git('config', '--unset', 'remote.origin.pushurl');
  e.git('remote', 'set-url', 'origin', 'work-github:acme/demo.git');
  e.git('config', `url.${gh.remote}.pushInsteadOf`, 'work-github:acme/demo.git');
  e.cb('pr', 'retry', task);
  await e.tickUntil('the alias for origin refused', () => /cannot tell is a GitHub repository/.test(e.cb('attention')));
  assert.match(e.cb('attention'), /origin fetches from work-github:acme\/demo\.git, which Callboard cannot tell is a GitHub repository \(an ssh host alias, or another host\), so it can neither check it for private names nor open the PR there\./);
  assert.equal(onOrigin(gh, 'feat/demo'), null, 'nothing was pushed, though git could have');
  e.git('remote', 'set-url', 'origin', 'https://github.com/acme/demo.git');

  // Fixed, but meanwhile someone pushed on top, and this machine fetched it: the push is refused, and stays shown.
  const other = e.git('commit-tree', '-p', commit, '-m', 'Someone else', `${commit}^{tree}`);
  execFileSync('git', ['push', '-q', gh.remote, `${other}:refs/heads/feat/demo`], { cwd: e.repo, stdio: 'ignore' });
  e.git('update-ref', 'refs/remotes/origin/feat/demo', other);
  e.cb('pr', 'retry', task);
  await e.tickUntil('the refusal shown', () => /does not descend from/.test(e.cb('attention')));
  assert.match(e.cb('attention'), new RegExp(`could not push ${commit.slice(0, 10)}, the converged commit, to feat/demo on origin: the converged commit ${commit.slice(0, 10)} does not descend from ${other.slice(0, 10)}`));
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.match(e.cb('attention'), /\[publish\]/, 'still shown: origin being ahead does not make it pushed');
  assert.equal(rows(e, 'SELECT 1 FROM prs').length, 0);
});

test('every push goes only where Callboard checks: the push before opening the PR too, and every push URL of origin; a credential in a URL is never shown or kept', async (t) => {
  const e = setup(t);
  const { task, gh, s } = pairTask(e);
  await e.tickUntil('the PR-body question', () => openQuestion(e));
  const commit = e.git('rev-parse', 'feat/demo');
  gh.failCreate('HTTP 502: Bad Gateway');
  e.cb('answer', `Q${openQuestion(e)!.id}`, 'open it');
  await e.tickUntil('the PR refused', () => /could not open the PR/.test(e.cb('attention')));
  assert.equal(onOrigin(gh, 'feat/demo'), commit, 'pushed to origin');

  // Before the developer asks again, origin pushes to a mirror too, its URL carrying a token: the push before gh pr create is refused.
  const token = 'sekret-token-123';
  e.git('config', '--add', 'remote.origin.pushurl', gh.remote);
  e.git('config', '--add', 'remote.origin.pushurl', `https://dev:${token}@github.com/someone/mirror.git`);
  gh.failCreate(null);
  const creates = gh.calls().filter((c) => c.startsWith('pr create')).length;
  e.cb('pr', 'retry', task);
  await e.tickUntil('the mirror refused', () => /someone\/mirror/.test(e.cb('attention')));
  assert.match(e.cb('attention'), /Callboard could not open the PR for feat\/demo with the body you approved in Q1: origin fetches from https:\/\/github\.com\/acme\/demo\.git but also pushes to https:\/\/github\.com\/someone\/mirror\.git, a different repository\. Callboard pushes only to the repository it checks for private names and opens the PR in; to publish from Callboard, remove origin's push URL so that git pushes where it fetches \(git config --unset-all remote\.origin\.pushurl\), or push and open the PR by hand/);
  assert.equal(gh.calls().filter((c) => c.startsWith('pr create')).length, creates, 'gh pr create was not run');

  // A later revision converges: its push is refused too, so it reaches neither the mirror nor origin.
  const next = submitAsAuthor(s, 'draft.md', 'draft v2\n');
  s.review('converged');
  await e.tickUntil('the question again', () => openQuestion(e));
  e.cb('answer', `Q${openQuestion(e)!.id}`, '--approve');
  await e.tickUntil('the push refused', () => e.cb('attention').includes(`could not push ${next.slice(0, 10)}`));
  assert.equal(onOrigin(gh, 'feat/demo'), commit, 'nothing pushed');
  for (const [what, text] of [['attention', e.cb('attention')], ['publishes', JSON.stringify(rows(e, 'SELECT * FROM publishes'))], ['events', JSON.stringify(rows(e, 'SELECT * FROM events'))]]) {
    assert.ok(!text!.includes(token), `${what} never holds the token`);
  }
});

test('a commit cleared for a private origin is checked again once origin is a public repository, and its push is held', async (t) => {
  const e = setup(t);
  const { gh } = pairTask(e, {
    files: [{ file: 'notes.md', text: 'Zanzibar\n', message: 'Notes' }],
    before: (g) => {
      g.visibility('PRIVATE', 'acme/demo');
      e.cb('pref', 'set', 'privacy.names', 'Zanzibar');
    },
  });
  await e.tickUntil('the PR-body question', () => openQuestion(e));
  const commit = e.git('rev-parse', 'feat/demo');
  assert.deepEqual(rows<{ hits_json: string; visibility: string }>(e, 'SELECT hits_json, visibility FROM private_checks WHERE commit_sha = ?', commit).map((r) => ({ ...r })), [{ hits_json: '[]', visibility: 'private' }]);
  // Origin is now a public repository: the clean result was for acme/demo, so it does not hold.
  e.git('remote', 'set-url', 'origin', 'https://github.com/acme/public.git');
  e.cb('answer', `Q${openQuestion(e)!.id}`, 'open it');
  await e.tickUntil('the name raised', () => /\[private-name\]/.test(e.cb('attention')));
  assert.equal(rows<{ remote: string }>(e, 'SELECT remote FROM private_checks WHERE commit_sha = ?', commit)[0]!.remote, 'github.com/acme/public');
  assert.equal(onOrigin(gh, 'feat/demo'), null, 'nothing was pushed');
  assert.deepEqual(rows(e, 'SELECT 1 FROM publishes'), []);
});

test("a newly approved body is checked for private names against the PR's repository, wherever origin points now", async (t) => {
  const e = setup(t);
  const { task, gh, s } = pairTask(e);
  await e.tickUntil('the PR-body question', () => openQuestion(e));
  e.cb('answer', `Q${openQuestion(e)!.id}`, 'open it');
  await e.tickUntil('the PR opened', () => rows(e, 'SELECT 1 FROM prs').length === 1);
  // Origin is a private repository now; PR #7 stays on acme/demo, which is public (GitHub's acme/demo stays where it was).
  gh.githubAt(gh.remote);
  gh.visibility('PRIVATE', 'acme/secret');
  e.git('remote', 'set-url', 'origin', 'https://github.com/acme/secret.git');
  const wt = authorWorktree(e, task);
  const file = join(wt, '..', 'pr-bodies', 'next.md');
  mkdirSync(join(wt, '..', 'pr-bodies'), { recursive: true });
  writeFileSync(file, '## TL;DR\n\nA better body.\n\n## Summary\n\nMore.\n');
  const asked = e.cbRaw(asAuthor(task), 'ask', '--task', task, '--kind', 'pr-body', '--title', 'Do the demo', '--file', file, 'PR body for feat/demo, again');
  assert.equal(asked.status, 0, asked.out);
  await e.tickUntil('the new question open', () => openQuestion(e)?.id === 2);

  // At approval: the body would go to PR #7, so acme/demo's visibility counts.
  e.cb('pref', 'set', 'privacy.names', 'Summary');
  const refused = e.cbRaw({}, 'answer', 'Q2', '--approve');
  assert.notEqual(refused.status, 0, refused.out);
  assert.match(refused.out, /Q2 not approved: a name marked private \(not shown here\) is in/);

  // Marked private after the approval: the publisher checks the PR's repository too, and does not set the body.
  e.cb('pref', 'unset', 'privacy.names');
  e.cb('answer', 'Q2', '--approve');
  e.cb('pref', 'set', 'privacy.names', 'Summary');
  await e.tickUntil('the body refused', () => /could not set the body you approved in Q2/.test(e.cb('attention')));
  assert.match(e.cb('attention'), /the title or body you approved in Q2 holds a name marked private \(not shown here\)/);
  assert.ok(!gh.calls().some((c) => c.startsWith('pr edit')), 'gh pr edit was not run');

  // A later commit converges: it would go to acme/secret, not to PR #7's acme/demo, so it is not pushed to either.
  const secret = join(e.dir, 'secret.git');
  execFileSync('git', ['init', '-q', '--bare', secret], { stdio: 'ignore' });
  e.git('config', `url.${secret}.pushInsteadOf`, 'https://github.com/acme/secret.git');
  const pushedBefore = onOrigin(gh, 'feat/demo');
  const next = submitAsAuthor(s, 'draft.md', 'draft v2\n');
  s.review('converged');
  await e.tickUntil('the push refused', () => e.cb('attention').includes(`could not push ${next.slice(0, 10)}`));
  assert.match(e.cb('attention'), /origin is acme\/secret now, but PR #7 is on acme\/demo, so pushing there would not update the PR\. To publish from Callboard, point origin back at the PR's repository \(git remote set-url origin https:\/\/github\.com\/acme\/demo\.git\), or push by hand/);
  assert.equal(onOrigin(gh, 'feat/demo'), pushedBefore, "the PR's repository is unchanged");
  assert.equal(execFileSync('git', ['for-each-ref', 'refs/heads'], { cwd: secret, encoding: 'utf8' }), '', 'nothing reached acme/secret');
});

test("a push to a path on this machine counts only when GitHub has the commit; until then the failure stays shown", async (t) => {
  const e = setup(t);
  const { task, gh } = pairTask(e);
  await e.tickUntil('the PR-body question', () => openQuestion(e));
  const commit = e.git('rev-parse', 'feat/demo');
  // origin pushes to a mirror on this machine, which does not reach GitHub.
  const mirror = join(e.dir, 'mirror.git');
  execFileSync('git', ['init', '-q', '--bare', mirror], { stdio: 'ignore' });
  e.git('config', 'remote.origin.pushurl', mirror);
  gh.githubAt(gh.remote);
  e.cb('answer', `Q${openQuestion(e)!.id}`, 'open it');
  await e.tickUntil('the push reported', () => /\[publish\]/.test(e.cb('attention')));
  assert.match(e.cb('attention'), new RegExp(`could not push ${commit.slice(0, 10)}, the converged commit, to feat/demo on origin: git pushed ${commit.slice(0, 10)} to a path on this machine that origin pushes to, but feat/demo on acme/demo does not exist, so GitHub does not have the converged commit\\.`));
  // git moved origin/feat/demo to the commit; Callboard leaves it, and does not count it.
  assert.equal(e.git('rev-parse', 'refs/remotes/origin/feat/demo'), commit);
  assert.deepEqual(rows(e, "SELECT 1 FROM publishes WHERE step = 'push' AND status = 'done'"), []);
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.match(e.cb('attention'), /\[publish\]/, 'still shown');
  assert.equal(rows(e, 'SELECT 1 FROM prs').length, 0);
  assert.ok(!gh.calls().some((c) => c.startsWith('pr create')), 'no PR opened');

  // origin pushes to GitHub's stand-in again: the retry pushes, and the PR opens.
  e.git('config', '--unset', 'remote.origin.pushurl');
  e.cb('pr', 'retry', task);
  await e.tickUntil('the PR opened', () => rows(e, 'SELECT 1 FROM prs').length === 1);
  assert.equal(onOrigin(gh, 'feat/demo'), commit);
  assert.doesNotMatch(e.cb('attention'), /\[publish\]/);
});

test('with the PR open, a commit pushed by hand to a path on this machine counts only once the PR has it, even after origin pushes to GitHub again', async (t) => {
  const e = setup(t);
  const { task, gh, s } = pairTask(e);
  await e.tickUntil('the PR-body question', () => openQuestion(e));
  e.cb('answer', `Q${openQuestion(e)!.id}`, 'open it');
  await e.tickUntil('the PR opened', () => rows(e, 'SELECT 1 FROM prs').length === 1);
  const first = onOrigin(gh, 'feat/demo');
  // origin pushes to a mirror on this machine now, and the developer pushes the next revision there by hand: git moves origin/feat/demo.
  const mirror = join(e.dir, 'mirror.git');
  execFileSync('git', ['init', '-q', '--bare', mirror], { stdio: 'ignore' });
  e.git('config', 'remote.origin.pushurl', mirror);
  gh.githubAt(gh.remote);
  const next = submitAsAuthor(s, 'draft.md', 'draft v2\n');
  execFileSync('git', ['push', '-q', 'origin', `${next}:refs/heads/feat/demo`], { cwd: e.repo, stdio: 'ignore' });
  assert.equal(e.git('rev-parse', 'refs/remotes/origin/feat/demo'), next);
  s.review('converged');
  await e.tickUntil('the push reported', () => e.cb('attention').includes(`could not push ${next.slice(0, 10)}`));
  assert.match(e.cb('attention'), new RegExp(`but feat/demo on acme/demo is at ${first!.slice(0, 10)}, so GitHub does not have the converged commit`));
  assert.equal(onOrigin(gh, 'feat/demo'), first, "GitHub's branch, and so PR #7, is unchanged");
  assert.equal(e.git('rev-parse', 'refs/remotes/origin/feat/demo'), next, 'Callboard does not rewrite origin/feat/demo');

  // The developer removes the mirror, so origin pushes to GitHub again: origin/feat/demo is the commit, but PR #7 is not, so the item stays.
  e.git('config', '--unset', 'remote.origin.pushurl');
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.ok(e.cb('attention').includes(`could not push ${next.slice(0, 10)}`), 'still shown: the PR does not have the commit');
  assert.equal(onOrigin(gh, 'feat/demo'), first);
  // The retry pushes it, and PR #7 advances.
  e.cb('pr', 'retry', task);
  await e.tickUntil('PR #7 at the commit', () => rows<{ head_oid: string }>(e, 'SELECT head_oid FROM prs')[0]?.head_oid === next);
  assert.equal(onOrigin(gh, 'feat/demo'), next);
  assert.doesNotMatch(e.cb('attention'), /\[publish\]/);
});

test("a PR recorded by hand whose head is a fork's branch, or another branch, gets no push: the developer is told why", async (t) => {
  const e = setup(t);
  const { task, gh } = pairTask(e);
  await e.tickUntil('the PR-body question', () => openQuestion(e));
  const commit = e.git('rev-parse', 'feat/demo');
  // A PR from a fork, recorded with the normal command: its base is acme/demo, its head someone/demo's feat/demo, behind the converged commit.
  const behind = e.git('rev-parse', 'main');
  gh.pr(9, { head: behind, headRepo: 'someone/demo', headRef: 'feat/demo' });
  e.cb('pr', '--task', task, '--url', 'https://github.com/acme/demo/pull/9');
  e.cb('answer', `Q${openQuestion(e)!.id}`, 'open it');
  await e.tickUntil('the push refused', () => /PR #9 follows/.test(e.cb('attention')));
  assert.match(e.cb('attention'), new RegExp(`could not push ${commit.slice(0, 10)}, the converged commit, to feat/demo on origin: PR #9 follows feat/demo on someone/demo, not feat/demo on acme/demo, so pushing feat/demo would not update it\\. Push the converged commit to the PR's branch by hand, or record a PR whose head is feat/demo \\(callboard pr --task demo\\.1 --url <its URL>\\)`));
  assert.equal(onOrigin(gh, 'feat/demo'), null, 'nothing was pushed');

  // A PR in acme/demo from another branch: refused too.
  gh.pr(10, { head: behind, headRef: 'other' });
  e.cb('pr', '--task', task, '--url', 'https://github.com/acme/demo/pull/10');
  e.cb('pr', 'retry', task);
  await e.tickUntil('the push refused again', () => /PR #10 follows other on acme\/demo, not feat\/demo on acme\/demo/.test(e.cb('attention')));
  assert.equal(onOrigin(gh, 'feat/demo'), null, 'nothing was pushed');
});

test('an approved body that holds a name marked private since is not published; the item names the places, never the name', async (t) => {
  const e = setup(t);
  const { gh } = pairTask(e);
  await e.tickUntil('the PR-body question', () => openQuestion(e));
  e.cb('answer', `Q${openQuestion(e)!.id}`, 'open it');
  // Marked private after the approval, before Callboard's pass: the body says "## Summary".
  e.cb('pref', 'set', 'privacy.names', 'Summary');
  await e.tickUntil('the [publish] item', () => /\[publish\]/.test(e.cb('attention')));
  const att = e.cb('attention');
  assert.match(att, /could not open the PR for feat\/demo with the body you approved in Q1: the title or body you approved in Q1 holds a name marked private \(not shown here\), at \S+v1-agent\.md:5, so Callboard does not publish it/);
  assert.doesNotMatch(att.split('\n').filter((l) => /\[publish\]|Callboard could not/.test(l)).join('\n'), /Summary/);
  assert.deepEqual(gh.calls().filter((c) => /^pr (create|edit)/.test(c)), []);
});

/** A pair task whose author submits its branch as it was created, with no commits beyond main: seeded, with nothing submitted yet (seededPair). */
function emptyTask(e: Env): { task: string; gh: FakeGh; s: Seeded } {
  const gh = fakeGh(e);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('config', 'set', 'pr-poll', '0');
  return { task, gh, s: seededPair(e, task) };
}

/** The author submits the branch as it is, and the reviewer converges on it. */
function submitEmpty(s: Seeded): void {
  s.submit();
  s.review('converged', 'The artifact is done; nothing to review in the branch.');
}

test('a converged branch with no commits gets one decision, close with no PR, never a PR-body question; closing it touches no GitHub', async (t) => {
  const e = setup(t);
  const { task, gh, s } = emptyTask(e);
  submitEmpty(s);
  const [qn] = await e.tickUntil('the no-PR decision', () => {
    const r = rows<{ id: number; kind: string; text: string; raised_by: string }>(e, "SELECT id, kind, text, raised_by FROM questions WHERE status = 'open'");
    return r.length ? r : null;
  });
  assert.equal(qn!.kind, 'no-pr');
  assert.match(qn!.text, /^feat\/demo converged at commit [0-9a-f]{10}, but it has no commits beyond main: there is nothing to push and no PR to open\. Answer 'close it' to close demo\.1 with no PR, or say what you expected, and it goes back to its author\.$/);
  const att = e.cb('attention');
  assert.match(att, /\[decision\] Initiative demo · demo\.1/);
  assert.match(att, /→ close it with no PR: callboard answer Q1 "close it"\n {5}or send it back: callboard answer Q1 "<what you expected>"/);
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.equal(rows(e, "SELECT 1 FROM handoffs WHERE kind = 'pr-body'").length, 0, 'no PR body is asked for');
  assert.equal(rows(e, "SELECT 1 FROM questions").length, 1, 'one decision, raised once');

  // No session ran (seeded), so the answer closes the task at once.
  const closed = e.cb('answer', 'Q1', 'close it');
  assert.match(closed, /demo\.1 closed as converged \(round 1 acknowledged\): no PR: feat\/demo has no commits beyond main/);
  assert.match(rows<{ close_reason: string }>(e, 'SELECT close_reason FROM tasks WHERE id = ?', task)[0]!.close_reason, /^no PR: feat\/demo has no commits beyond main/);
  e.cb('tick');
  assert.equal(rows(e, "SELECT 1 FROM handoffs WHERE kind = 'answer'").length, 0, 'nothing goes to the author');
  assert.deepEqual(gh.calls().filter((c) => /^pr (create|edit)/.test(c)), []);
  assert.equal(onOrigin(gh, 'feat/demo'), null);
});

test('a PR body asked before the review converged waits, and a convergence with no commits withdraws it; nothing is pushed', async (t) => {
  const e = setup(t);
  const body = join(e.dir, 'early.md');
  const { task, gh, s } = emptyTask(e);
  // The author asks for its PR body first, then submits.
  writeFileSync(body, '## TL;DR\n\nEarly.\n');
  assert.equal(e.cbAt(s.worktree, 'ask', '--task', task, '--kind', 'pr-body', '--title', 'Change feat/demo', '--file', body, 'PR body ready early', '--as', 'fake-author').status, 0);
  s.submit();
  await e.tickUntil('the early question waiting', () => rows(e, "SELECT 1 FROM questions WHERE kind = 'pr-body' AND status = 'waiting'").length);
  assert.match(e.cbRaw({}, 'answer', 'Q1', 'open it').out, /Q1 waits/);
  s.review('converged', 'The artifact is done; nothing to review in the branch.');
  await e.tickUntil('the no-PR decision', () => rows(e, "SELECT 1 FROM questions WHERE kind = 'no-pr' AND status = 'open'").length);
  assert.deepEqual(rows<{ status: string }>(e, "SELECT status FROM questions WHERE kind = 'pr-body'").map((r) => r.status), ['withdrawn']);
  assert.match(e.cbRaw({}, 'answer', 'Q1', 'open it').out, /Q1 withdrawn: feat\/demo has no commits beyond main, so there is no PR to open; you decide its close instead/);
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.equal(rows(e, 'SELECT 1 FROM publishes').length, 0);
  assert.equal(onOrigin(gh, 'feat/demo'), null);
  assert.equal(rows(e, 'SELECT 1 FROM tasks WHERE id = ? AND closed_at IS NULL', task).length, 1);
});

test('a no-PR decision fits only its round: a newer submission withdraws it, and its answer then closes nothing; a review again at the same commit asks again', async (t) => {
  const e = setup(t);
  const { task, s } = emptyTask(e);
  submitEmpty(s);
  await e.tickUntil('the no-PR decision', () => rows(e, "SELECT 1 FROM questions WHERE kind = 'no-pr' AND status = 'open'").length);
  assert.deepEqual(rows<{ round: number }>(e, "SELECT round FROM questions WHERE id = 1").map((r) => r.round), [1]);

  // Sent back with nothing to change, the author submits the same commit; its review converges again: a fresh decision.
  e.cb('answer', 'Q1', 'Check the artifact once more');
  e.cb('tick');
  submitEmpty(s);
  await e.tickUntil('a second decision, for round 2', () => rows(e, "SELECT 1 FROM questions WHERE kind = 'no-pr' AND status = 'open' AND round = 2").length);
  const second = rows<{ id: number }>(e, "SELECT id FROM questions WHERE kind = 'no-pr' AND status = 'open'")[0]!.id;

  // Before the developer answers, the author commits and submits: the decision no longer fits, and goes.
  submitAsAuthor(s, 'draft.md', 'draft\n');
  await e.tickUntil('the decision withdrawn', () => rows(e, "SELECT 1 FROM questions WHERE id = ? AND status = 'withdrawn'", second).length);
  const r = e.cbRaw({}, 'answer', `Q${second}`, 'close it');
  assert.equal(r.status, 2);
  assert.match(r.out, new RegExp(`Q${second} withdrawn: a newer revision of feat/demo is under review\\. Nothing was recorded`));
  assert.equal(rows(e, 'SELECT 1 FROM tasks WHERE id = ? AND closed_at IS NULL', task).length, 1, 'not closed');
});

test('a branch with no commits sent back returns to the normal path once it has commits', async (t) => {
  const e = setup(t);
  const { task, s } = emptyTask(e);
  submitEmpty(s);
  await e.tickUntil('the no-PR decision', () => rows(e, "SELECT 1 FROM questions WHERE kind = 'no-pr' AND status = 'open'").length);
  e.cb('answer', 'Q1', 'I expected the draft in the repository');
  // The author commits the draft and submits; its review converges, and the author asks for the PR body as prompted.
  e.cb('tick');
  s.commit('draft.md', 'draft\n', 'Draft');
  s.submit();
  s.review('converged');
  s.askPrBody();
  await e.tickUntil('the PR-body question after the commits converged', () => rows(e, "SELECT 1 FROM questions WHERE kind = 'pr-body' AND status = 'open'").length);
  const back = rows<{ prompt: string }>(e, "SELECT prompt FROM handoffs WHERE kind = 'answer'")[0]!.prompt;
  assert.match(back, /The developer sent task demo\.1 back: feat\/demo has no commits beyond main, and they expected some\.\nTheir words: I expected the draft in the repository\n/);
  assert.match(back, /callboard submit --task demo\.1 --revision HEAD/);
  assert.equal(rows(e, "SELECT 1 FROM questions WHERE kind = 'no-pr'").length, 1);
  assert.equal(rows(e, 'SELECT 1 FROM tasks WHERE id = ? AND closed_at IS NULL', task).length, 1);
});

test('"close it" while the author still works: the author is sent nothing, and the watcher closes the task once the session is free, listing it only when it waits on the developer or too long', async (t) => {
  const e = setup(t);
  fakeGh(e);
  const prof = e.profile('acme', {
    author: [{ match: 'You are the author', do: [{ submit: { inputs: [] } }, { gate: 'busy' }] }],
    reviewer: [{ match: 'Review request', do: converged() }],
  });
  const task = basicInitiative(e, { profileDir: prof, delivery: 'on' });
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('start', task);
  await e.tickUntil('the no-PR decision', () => rows(e, "SELECT 1 FROM questions WHERE kind = 'no-pr' AND status = 'open'").length);
  await e.tickUntil('the reviewer idle', () => rows(e, "SELECT 1 FROM participants WHERE role = 'reviewer' AND state = 'idle'").length);

  assert.match(e.cb('answer', 'Q1', 'close it'), /Q1 answered\. demo\.1 is not closed yet: .*fake-author is working.*Callboard closes it once nothing blocks it/);
  for (let i = 0; i < 2; i++) e.cb('tick');
  const isOpen = () => rows(e, 'SELECT 1 FROM tasks WHERE id = ? AND closed_at IS NULL', task).length === 1;
  assert.ok(isOpen(), 'never closed under a working session');
  assert.deepEqual(rows(e, "SELECT id FROM handoffs WHERE kind = 'answer'"), [], '"close it" is not work for the author');
  assert.doesNotMatch(e.cb('attention'), /\[(close-waits|converged|decision)\]/, 'nothing for the developer to do while it finishes its turn');
  advance(e, 601_000);
  assert.match(e.cb('attention').replace(/\n\s+/g, ' '), /\[close-waits\][^→]*it waits on fake-author to be ready for \/exit: fake-author is working\. Callboard closes it once that ends/);

  // The developer types into the session: it is theirs until they release it.
  openGate(prof, 'busy');
  await waitFor('the author done', () => agentDid(prof, 'turn-end', { role: 'author' }) === 1, { env: e });
  const ref = rows<{ adapter_ref: string }>(e, 'SELECT adapter_ref FROM participants WHERE id = ?', `${task}.author`)[0]!.adapter_ref;
  await waitForScreen(e, ref, 'the author at its prompt', atPrompt);
  typeInto(e, ref, 'what is in the artifact?');
  await waitFor('the author to answer the developer', () => agentDid(prof, 'turn-end', { role: 'author' }) === 2, { env: e });
  await waitForScreen(e, ref, 'the author at its prompt', atPrompt);
  e.cb('tick');
  assert.ok(isOpen(), 'the developer is using it');
  assert.match(e.cb('attention').replace(/\n\s+/g, ' '), /\[close-waits\][^→]*→[^→]*callboard release demo\.1\.author/);

  e.cb('release', `${task}.author`);
  await e.tickUntil('the watcher to close it', () => !isOpen());
  assert.equal(e.sessions().length, 0, 'both sessions took /exit');
  assert.match(rows<{ close_reason: string }>(e, 'SELECT close_reason FROM tasks WHERE id = ?', task)[0]!.close_reason, /^no PR: feat\/demo has no commits beyond main/);
  assert.equal(agentDid(prof, 'prompt', { role: 'author' }), 2, 'its briefing and what the developer typed: nothing from the answer');
});
