// The pure rules of a recorded check: which command a repository declares,
// which run counts for a commit, and what the author and reviewer are told.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkCommandOf, checkStanding, mergeCheckLine, ruleTargets, submitCheckLine, type CheckRecord } from '../src/core/check.ts';
import { briefing, catchUpPrompt, findingsPrompt, firstReviewPrompt, reReviewPrompt, reviewCheckLine, type PartCtx, type TaskCtx } from '../src/core/prompts.ts';
import { resolvePrefs } from '../src/core/prefs.ts';

const C = 'a'.repeat(40);
const run = (o: Partial<CheckRecord>): CheckRecord => ({
  commit: C, clean: true, unclean: null, result: 'pass', exit: 0, signal: null, command: 'npm run check',
  started_at: '2026-12-03T10:00:00.000Z', finished_at: '2026-12-03T10:09:12.000Z', duration_ms: 552_000, log: '/r/.git/callboard-checks/a/1.log',
  task: 'demo.1', by: 'demo.1.author', ...o,
});
const t: TaskCtx = { taskId: 'demo.1', title: 'T', initiative: 'I', goal: '', branch: 'feat/x', base: 'main', brief: 'Do it.', prefs: resolvePrefs([]), journal: false, pair: true, check: 'npm run check' };
const reviewer: PartCtx = { role: 'reviewer', agentName: 'codex-reviewer', worktree: '/w/r', context: [] };
const author: PartCtx = { role: 'author', agentName: 'claude-author', worktree: '/w/a', context: [] };

test('a repository declares its check command in package.json, else in its Makefile', () => {
  assert.equal(checkCommandOf({ packageJson: '{"scripts":{"check":"npm run typecheck && npm test"}}', makefile: 'check:\n\tmake test\n' }), 'npm run check');
  assert.equal(checkCommandOf({ packageJson: '{"scripts":{"test":"node --test"}}', makefile: '.PHONY: check\ncheck: build\n\tcargo test\n' }), 'make check');
  assert.equal(checkCommandOf({ packageJson: '{"scripts":{"check":""}}', makefile: null }), null);
  assert.equal(checkCommandOf({ packageJson: 'not json', makefile: 'check := yes\n' }), null, 'a variable named check is not a target');
  assert.equal(checkCommandOf({ packageJson: null, makefile: null }), null);
});

test('a check target counts in a list of targets, but not as a prerequisite or a variable', () => {
  assert.deepEqual([...ruleTargets('.PHONY: check test\ncheck test: build\n\tnpm test\ncheck := 1\nfoo ::= 2\nbar::\nx ?= y\n# lint: no\n')], ['.PHONY', 'check', 'test', 'bar']);
  assert.equal(checkCommandOf({ packageJson: null, makefile: '.PHONY: check test\ncheck test:\n\ttrue\n' }), 'make check');
  assert.equal(checkCommandOf({ packageJson: null, makefile: '.PHONY: check\nall: check\n' }), null, 'named only as .PHONY and as a prerequisite');
  assert.equal(checkCommandOf({ packageJson: null, makefile: 'unit \\\n  check: build\n' }), 'make check', 'a continued line');
});

test('the latest run on a clean tree counts for a commit; a run with uncommitted changes never does', () => {
  assert.deepEqual(checkStanding([]), { kind: 'none' });
  const pass = run({});
  const laterFail = run({ result: 'fail', exit: 1, started_at: '2026-12-03T11:00:00.000Z' });
  const dirtyPass = run({ clean: false, unclean: 'before the run, uncommitted changes: a.ts', started_at: '2026-12-03T12:00:00.000Z' });
  assert.equal(checkStanding([pass, laterFail]).kind, 'failed');
  assert.equal(checkStanding([laterFail, pass, dirtyPass]).kind, 'failed', 'the dirty pass is later, but does not count');
  assert.deepEqual(checkStanding([dirtyPass, pass]), { kind: 'passed', record: pass });
  assert.deepEqual(checkStanding([dirtyPass]), { kind: 'unclean', record: dirtyPass });
});

test('a review request for a commit with a passing check on a clean tree tells the reviewer not to rerun the full suite', () => {
  const passed = checkStanding([run({})]);
  const first = firstReviewPrompt(t, reviewer, { id: 7, revision: C, commit: C, inputs: [], note: '', check: passed });
  assert.match(first, /Recorded check of a{12}: `npm run check` passed on a clean tree \(exit 0, 9m 12s, finished 2026-12-03T10:09:12\.000Z, run by demo\.1\.author\); log: \/r\/\.git\/callboard-checks\/a\/1\.log\./);
  assert.match(first, /so do not run the full suite again: run the specific tests that bear on a finding\. Run the full suite only if you doubt the recorded result, and say why in your round\.\n\nSteps:/);
  assert.doesNotMatch(first, /Before you sign --verdict converged/);
  for (const p of [
    reReviewPrompt(t, reviewer, { id: 8, round: 2, repliesTo: 1, commit: C, priorRounds: [1], author: 'claude-author', inputs: [], check: passed }),
    catchUpPrompt(t, reviewer, { id: 9, round: 3, reviewed: 'b'.repeat(40), tip: C, check: passed }),
  ]) assert.match(p, /do not run the full suite again/);
});

test('a review request for a commit with a failed, unclean, or no check tells the reviewer to record the full check before it converges', () => {
  const yourself = /Before you sign --verdict converged, run the full check on this commit with callboard check --task demo\.1 \(it runs `npm run check` and records the result, which the lead's check before merging can reuse\), and converge only if it passes; a failure is a finding\. Until then, run the specific tests that bear on a finding\./;
  const failed = firstReviewPrompt(t, reviewer, { id: 7, revision: C, commit: C, inputs: [], note: '', check: checkStanding([run({ result: 'fail', exit: 1 })]) });
  assert.match(failed, /Recorded check of a{12}: `npm run check` failed on a clean tree \(exit 1,/);
  assert.match(failed, yourself);
  const unclean = reviewCheckLine(t, C, checkStanding([run({ clean: false, unclean: 'after the run, uncommitted changes: x' })]));
  assert.match(unclean, /^No check of a{12} counts: the latest, `npm run check` passed on a tree that was not clean \(after the run, uncommitted changes: x\)/);
  assert.match(unclean, yourself);
  assert.match(reviewCheckLine(t, C, { kind: 'none' }), /^No check of a{12} is recorded\. Before you sign --verdict converged, run the full check/);
  assert.doesNotMatch(reviewCheckLine(t, C, { kind: 'none' }), /do not run the full suite/);
  // A repository with no check command, and nothing recorded: the request says nothing, as before.
  assert.equal(reviewCheckLine({ ...t, check: null }, C, { kind: 'none' }), '');
  assert.doesNotMatch(firstReviewPrompt({ ...t, check: null }, reviewer, { id: 7, revision: C, commit: C, inputs: [], note: '', check: { kind: 'none' } }), /recorded check|full check|full suite/);
});

test('the author is told to run its full check through callboard check, when the repository declares one', () => {
  const b = briefing(t, author);
  assert.match(b, /When you run the repository's full check, run it in your worktree with everything committed, as callboard check --task demo\.1, instead of `npm run check` by itself\./);
  assert.doesNotMatch(briefing({ ...t, check: null }, author), /callboard check/);
  // When an author runs it is AGENTS.md's rule (callboard.101), so the findings prompt does not say.
  assert.match(findingsPrompt(t, author, { id: 3, round: 1, commit: C, reviewer: 'codex-reviewer' }), /3\. Commit your fixes, then sign one round:/);
});

test('status says the check before merging can reuse a run only on the exact head, with the base in it', () => {
  const head = { commit: C, what: "PR #4's head" };
  const base = { ref: 'origin/main', commit: 'd'.repeat(40), contained: true };
  const passed = checkStanding([run({ by: 'demo.1.reviewer' })]);
  assert.match(mergeCheckLine(head, passed, base), /^a{12} \(PR #4's head\): `npm run check` passed on a clean tree \(exit 0, 9m 12s, finished [^,]+, run by demo\.1\.reviewer\); log: \S+\. It contains origin\/main \(d{12}\), so the check before merging can reuse this run\.$/);
  assert.match(mergeCheckLine(head, passed, { ...base, contained: false }), /It does not contain origin\/main \(d{12}\), so the check before merging runs on the merged tree\.$/);
  assert.match(mergeCheckLine(head, passed, null), /could not be read, so the check before merging runs in full\.$/);
  assert.match(mergeCheckLine(head, { kind: 'none' }, base), /: no check is recorded for it\. The check before merging runs in full\.$/);
  assert.match(mergeCheckLine(head, checkStanding([run({ clean: false, unclean: 'x' })]), base), /its only check ran on a tree that was not clean\. The check before merging runs in full\.$/);
  assert.match(mergeCheckLine(head, checkStanding([run({ result: 'fail', exit: 1 })]), base), /its check failed: .*The check before merging runs in full\.$/);
});

test('submit tells the author what is recorded for the submitted commit', () => {
  assert.match(submitCheckLine(C, checkStanding([run({})]), 'npm run check', 'demo.1'), /^recorded check of a{12}: `npm run check` passed on a clean tree .*The reviewer is told it need not run the full suite again\.$/);
  assert.match(submitCheckLine(C, checkStanding([run({ result: 'fail', exit: 2 })]), 'npm run check', 'demo.1'), /failed on a clean tree \(exit 2,.*the reviewer runs the suite itself\.$/);
  assert.match(submitCheckLine(C, { kind: 'none' }, 'npm run check', 'demo.1'), /^no recorded check of a{12}\..*next time, run callboard check --task demo\.1 in this worktree before you submit\.$/);
  assert.match(submitCheckLine(C, { kind: 'none' }, null, 'demo.1'), /this repository declares no check command\.$/);
});
