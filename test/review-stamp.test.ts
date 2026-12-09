// A reviewer round stamped with the commit its review request named: the
// prompts that ask for the round name that commit (`--commit`, bridge format
// 4), say what happens when the branch moves during the review, and a
// catch-up says what the round covered. The bridge's side is in
// test/thread.test.ts, the prediction in test/predict.test.ts, and the
// thread through the CLI in test/cli-restart.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolvePrefs } from '../src/core/prefs.ts';
import { catchUpPrompt, findingsPrompt, firstReviewPrompt, reReviewPrompt, type PartCtx, type TaskCtx } from '../src/core/prompts.ts';

const t: TaskCtx = { taskId: 'demo.1', title: 'T', initiative: 'I', goal: '', branch: 'feat/x', base: 'main', brief: 'Do it.', prefs: resolvePrefs([]), journal: false };
const p: PartCtx = { role: 'reviewer', agentName: 'codex-reviewer', worktree: '/w', context: [] };
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);

const prompts = (bridge: number) => ({
  first: [firstReviewPrompt({ ...t, bridge }, p, { id: 1, revision: A, commit: A, inputs: [], note: '' }), A],
  again: [reReviewPrompt({ ...t, bridge }, p, { id: 2, round: 3, repliesTo: 2, commit: A, priorRounds: [2], author: 'a', inputs: [] }), A],
  'catch-up': [catchUpPrompt({ ...t, bridge }, p, { id: 3, round: 4, reviewed: A, tip: B, named: true }), B],
}) as Record<string, [string, string]>;

const MOVES = /If the branch moves while you review, sign your round as usual: Callboard then sends you the newer commits to review, so there is nothing to ask the developer\./;

test('with bridge format 4, every review request has the round name the commit it asks to review', () => {
  for (const [name, [text, commit]] of Object.entries(prompts(4))) {
    assert.ok(text.includes(`  git review-note --as codex-reviewer --role reviewer --branch feat/x --commit ${commit} --verdict converged|findings -F <file>\n`), `${name}:\n${text}`);
    assert.match(text, MOVES, name);
  }
});

test('with an older bridge, no request passes --commit, which it would refuse, and each still says a moved branch needs no question', () => {
  for (const [name, [text]] of Object.entries(prompts(3))) {
    assert.doesNotMatch(text, /--commit/, name);
    assert.match(text, MOVES, name);
  }
  // Left unsaid, the format is taken for one without --commit.
  assert.doesNotMatch(firstReviewPrompt(t, p, { id: 1, revision: A, commit: A, inputs: [], note: '' }), /--commit/);
});

test('a catch-up says what the round covered: the commit it named, or the tip the bridge recorded in its place', () => {
  const named = catchUpPrompt({ ...t, bridge: 4 }, p, { id: 3, round: 4, reviewed: A, tip: B, named: true });
  assert.match(named, new RegExp(`Your round 4 on feat/x has verdict converged for commit ${A}, the commit it names, but the branch was at ${B} when you signed it\\. The commits in between have not been reviewed\\.\n`));
  assert.match(named, new RegExp(`git diff ${A} ${B}`));
  const stamped = catchUpPrompt({ ...t, bridge: 3 }, p, { id: 3, round: 4, reviewed: A, tip: B });
  assert.match(stamped, new RegExp(`Your round 4 on feat/x has verdict converged for commit ${A}, but the branch was at ${B} when you signed it, so the bridge recorded ${B}\\. The commits in between have not been reviewed\\.\n`));
});

test('where the task measures from origin\'s base (the local base is behind it, or missing), the review and every round name it as the bridge\'s base (review round 1, finding 2)', () => {
  const at = { ...t, bridge: 4, baseRef: 'origin/main' };
  const first = firstReviewPrompt(at, p, { id: 1, revision: A, commit: A, inputs: [], note: '' });
  assert.match(first, /2\. Review the changes since the merge base with origin\/main, following the review-exchange skill\./);
  for (const [name, text] of Object.entries({
    first,
    again: reReviewPrompt(at, p, { id: 2, round: 3, repliesTo: 2, commit: A, priorRounds: [2], author: 'a', inputs: [] }),
    'catch-up': catchUpPrompt(at, p, { id: 3, round: 4, reviewed: A, tip: B, named: true }),
  })) {
    assert.match(text, / --verdict converged\|findings --base origin\/main -F <file>\n/, name);
  }
  const reply = findingsPrompt(at, { ...p, role: 'author', agentName: 'claude-author' }, { id: 4, round: 1, commit: A, reviewer: 'codex-reviewer' });
  assert.match(reply, /git review-note --as claude-author --role author --branch feat\/x --replies-to 1 --base origin\/main -F <file>\n/);
});
