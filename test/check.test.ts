// The pure rules of a recorded check: which command a repository declares,
// which run counts for a commit, and what the author and reviewer are told.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkCommandOf, checkEntryOf, checkStanding, describeRun, mergeCheckLine, ruleTargets, standingFor, standingWords, submitCheckLine, type CheckRecord } from '../src/core/check.ts';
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
  assert.doesNotMatch(first, /If the repository's agent instructions keep a full check for converging on this revision/);
  for (const p of [
    reReviewPrompt(t, reviewer, { id: 8, round: 2, repliesTo: 1, commit: C, priorRounds: [1], author: 'claude-author', inputs: [], check: passed }),
    catchUpPrompt(t, reviewer, { id: 9, round: 3, reviewed: 'b'.repeat(40), tip: C, check: passed }),
  ]) assert.match(p, /do not run the full suite again/);
});

test('a review request for a commit with a failed, unclean, or no check tells the reviewer to record the full check before it converges', () => {
  const yourself = /Run the specific tests that bear on a finding\. If the repository's agent instructions keep a full check for converging on this revision, run it on this commit with callboard check --task demo\.1, which runs `npm run check` and records the result for the lead's check before merging to reuse, before you sign --verdict converged, and converge only if it passes; a failure is a finding\./;
  const failed = firstReviewPrompt(t, reviewer, { id: 7, revision: C, commit: C, inputs: [], note: '', check: checkStanding([run({ result: 'fail', exit: 1 })]) });
  assert.match(failed, /Recorded check of a{12}: `npm run check` failed on a clean tree \(exit 1,/);
  assert.match(failed, yourself);
  const unclean = reviewCheckLine(t, C, checkStanding([run({ clean: false, unclean: 'after the run, uncommitted changes: x' })]));
  assert.match(unclean, /^No check of a{12} counts: the latest, `npm run check` passed on a tree that was not clean \(after the run, uncommitted changes: x\)/);
  assert.match(unclean, yourself);
  assert.match(reviewCheckLine(t, C, { kind: 'none' }), /^No check of a{12} is recorded\. Run the specific tests that bear on a finding\. If the repository's agent instructions keep a full check/);
  assert.doesNotMatch(reviewCheckLine(t, C, { kind: 'none' }), /do not run the full suite/);
  // A repository with no check command, and nothing recorded: the request says nothing, as before.
  assert.equal(reviewCheckLine({ ...t, check: null }, C, { kind: 'none' }), '');
  assert.doesNotMatch(firstReviewPrompt({ ...t, check: null }, reviewer, { id: 7, revision: C, commit: C, inputs: [], note: '', check: { kind: 'none' } }), /Recorded check of|No check of|callboard check/, 'nothing about this commit; the generic line that follows the repository rule remains');
});

test('an unchecked revision, docs-only or code, is not told unconditionally to run the full check: the repository decides which revisions need it', () => {
  // A journal close reaches the reviewer as a catch-up; a code revision as a first review. Neither has a record.
  const docsOnly = catchUpPrompt(t, reviewer, { id: 9, round: 8, reviewed: 'b'.repeat(40), tip: C, check: { kind: 'none' } });
  const code = firstReviewPrompt(t, reviewer, { id: 7, revision: C, commit: C, inputs: [], note: '', check: { kind: 'none' } });
  for (const p of [docsOnly, code]) {
    assert.match(p, /If the repository's agent instructions keep a full check for converging on this revision, run it on this commit with callboard check --task demo\.1/);
    assert.doesNotMatch(p, /Before you sign --verdict converged, run the full check/);
  }
  assert.doesNotMatch(submitCheckLine(C, { kind: 'none' }, 'npm run check'), /the reviewer records a passing full check on the commit before/);
});

test('the author is told to run its full check through callboard check, when the repository declares one', () => {
  const b = briefing(t, author);
  assert.match(b, /When you run the repository's full check, run it in your worktree with everything committed, as callboard check --task demo\.1, instead of `npm run check` by itself\./);
  assert.doesNotMatch(briefing({ ...t, check: null }, author), /callboard check/);
  // When an author runs it is the repository's rule (AGENTS.md), which the findings prompt points at without naming callboard check.
  assert.match(findingsPrompt(t, author, { id: 3, round: 1, commit: C, reviewer: 'codex-reviewer' }), /3\. Commit your fixes, run the check your repository asks of an author round, then sign one round:/);
});

test('status says the check before merging may reuse a run only on the PR\'s polled head, containing its polled base, and to confirm both at merge', () => {
  const D = 'd'.repeat(40);
  const pr = { kind: 'pr' as const, number: 4, repo: 'acme/demo', head: C, base: D, baseRef: 'main', polledAt: '2026-12-03T12:00:00Z', contained: true };
  const passed = checkStanding([run({ by: 'demo.1.reviewer' })]);
  assert.equal(mergeCheckLine(pr, passed),
    "aaaaaaaaaaaa (PR #4's head as polled at 2026-12-03T12:00:00Z): `npm run check` passed on a clean tree (exit 0, 9m 12s, finished 2026-12-03T10:09:12.000Z, run by demo.1.reviewer); log: /r/.git/callboard-checks/a/1.log. " +
    `It contains its base, main at dddddddddddd, so the check before merging may reuse this run if both still hold when you merge: gh pr view 4 --json headRefOid,baseRefName must show headRefOid ${C} and baseRefName main, and git merge-base --is-ancestor <the commit gh api repos/acme/demo/git/ref/heads/main --jq .object.sha shows> aaaaaaaaaaaa must succeed.`);
  assert.match(mergeCheckLine({ ...pr, contained: false }, passed), /It does not contain its base, main at d{12}, so the check before merging runs on the merged tree\.$/);
  assert.match(mergeCheckLine({ ...pr, contained: null }, passed), /Its base, main at d{12}, is not in this repository \(git fetch\), so the check before merging runs in full\.$/);
  // Not polled yet: nothing is reusable, whatever is recorded.
  for (const missing of [{ head: null }, { base: null }]) {
    assert.equal(mergeCheckLine({ ...pr, ...missing }, passed), 'PR #4: its head and base are not polled yet, so nothing is reusable; the check before merging runs in full.');
  }
  assert.match(mergeCheckLine(pr, { kind: 'none' }), /: no check is recorded for it\. The check before merging runs in full\.$/);
  assert.match(mergeCheckLine(pr, checkStanding([run({ clean: false, unclean: 'x' })])), /its only check ran on a tree that was not clean\. The check before merging runs in full\.$/);
  assert.match(mergeCheckLine(pr, checkStanding([run({ result: 'fail', exit: 1 })])), /its check failed: .*The check before merging runs in full\.$/);
  // Before there is a PR, a passing tip says what it is, and that reuse waits for the PR.
  const tip = mergeCheckLine({ kind: 'no-pr', tip: C }, passed);
  assert.match(tip, /^a{12} \(branch tip\): `npm run check` passed on a clean tree .*There is no PR yet; whether the check before merging may reuse a run is decided on the PR's head and base as polled\.$/);
  assert.doesNotMatch(tip, /may reuse this run/);
});

test('submit tells the author what is recorded for the submitted commit, and what the reviewer does, not when to run it', () => {
  assert.match(submitCheckLine(C, checkStanding([run({})]), 'npm run check'), /^recorded check of a{12}: `npm run check` passed on a clean tree .*The reviewer is told it need not run the full suite again\.$/);
  assert.match(submitCheckLine(C, checkStanding([run({ result: 'fail', exit: 2 })]), 'npm run check'), /failed on a clean tree \(exit 2,.*The review request says it failed; where the repository keeps a full check for converging on this revision, the reviewer records a passing one on the commit before it converges\.$/);
  assert.equal(submitCheckLine(C, { kind: 'none' }, 'npm run check'), 'no recorded check of aaaaaaaaaaaa; where the repository keeps a full check for converging on this revision, the reviewer records a passing one on the commit before it converges.');
  assert.equal(submitCheckLine(C, { kind: 'none' }, null), 'no recorded check of aaaaaaaaaaaa; this repository declares no check command.');
  for (const s of [checkStanding([run({})]), { kind: 'none' as const }]) assert.doesNotMatch(submitCheckLine(C, s, 'npm run check'), /before you submit|next time/);
});

test('the check command comes with the file that declares it, read the way make reads makefiles', () => {
  const files = (m: Record<string, string>) => (f: string) => m[f] ?? null;
  assert.deepEqual(checkEntryOf(files({ 'package.json': '{"scripts":{"check":"x"}}', Makefile: 'check:\n' })), { command: 'npm run check', file: 'package.json' });
  assert.deepEqual(checkEntryOf(files({ Makefile: 'check:\n' })), { command: 'make check', file: 'Makefile' });
  assert.deepEqual(checkEntryOf(files({ GNUmakefile: 'check:\n', Makefile: 'check:\n' })), { command: 'make check', file: 'GNUmakefile' });
  assert.equal(checkEntryOf(files({ GNUmakefile: 'all:\n', Makefile: 'check:\n' })), null, 'make reads GNUmakefile only');
});

const left = (o: Partial<CheckRecord> = {}) => run({ partial: { why: 'this process may not open a socket', tests: ['test/a.test.ts: one', 'test/a.test.ts: two'], files: ['test/e2e-a.test.ts'] }, ...o });
const LATER = '2026-12-03T11:00:00.000Z';

test('a pass that left tests out counts for nothing, whatever it left out; a failure counts though it left some out', () => {
  assert.deepEqual(checkStanding([left()]), { kind: 'partial', record: left() });
  assert.deepEqual(checkStanding([run({}), left({ started_at: LATER })]), { kind: 'passed', record: run({}) }, 'an earlier whole pass still counts');
  assert.equal(checkStanding([run({ result: 'fail', exit: 1 }), left({ started_at: LATER })]).kind, 'failed', 'a partial pass does not answer an earlier failure');
  assert.equal(checkStanding([run({}), left({ started_at: LATER, result: 'fail', exit: 1 })]).kind, 'failed');
  assert.equal(checkStanding([left({ clean: false, unclean: 'x' })]).kind, 'unclean');
  // A quick need too, with no end-to-end file: the tests left out may be the ones it needs.
  assert.equal(standingFor([left({ scope: { kind: 'quick', e2e: [] } })], { kind: 'quick', e2e: [] }).kind, 'partial');
  assert.equal(standingFor([left({ scope: { kind: 'quick', e2e: [] } })], { kind: 'full' }).kind, 'none', 'its scope would not cover the need whole either');
});

test('the review request, submit, status, and the log say a partial pass covers nothing and ask for a run that leaves nothing out', () => {
  const s = checkStanding([left()]);
  const ran = '`npm run check` passed in part on a clean tree, leaving out 2 tests and 1 test file (this process may not open a socket)';
  assert.ok(describeRun(left()).startsWith(ran), describeRun(left()));
  assert.ok(describeRun(left({ result: 'fail', exit: 1 })).startsWith('`npm run check` failed on a clean tree, leaving out 2 tests and 1 test file ('), 'a failure says what it left out too');
  const nv = { need: { kind: 'full' as const }, baseRef: 'main', base: 'b'.repeat(40), why: [] };
  for (const line of [reviewCheckLine({ ...t, need: nv }, C, s), reviewCheckLine(t, C, s), submitCheckLine(C, s, 'npm run check', nv, 'demo.1'), submitCheckLine(C, s, 'npm run check')]) {
    assert.ok(line.includes(ran), line);
    assert.match(line, /does not cover what it left out/);
    assert.match(line, /outside the agent's sandbox/);
    assert.doesNotMatch(line, /not to run it again|need not run|do not run the full suite again|Do not run it again/);
  }
  const pr = { kind: 'pr' as const, number: 4, repo: 'acme/demo', head: C, base: 'd'.repeat(40), baseRef: 'main', polledAt: null, contained: true };
  for (const line of [mergeCheckLine(pr, s), mergeCheckLine(pr, s, nv)]) {
    assert.match(line, /its only check(?: that covers it)? passed in part, which does not cover what it left out: /);
    assert.match(line, /The check before merging runs (?:in full|the full check)/);
    assert.doesNotMatch(line, /may reuse/);
  }
  assert.match(mergeCheckLine({ kind: 'no-pr', tip: C }, s), /passed in part, which does not cover what it left out/);
  assert.equal(standingWords(s), 'no counted check: the latest passed in part, leaving out 2 tests and 1 test file');
});
