// The pure rules of a recorded check: which command a repository declares,
// which run counts for a commit, and what the author and reviewer are told.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkCommandOf, checkEntryOf, checkStanding, describeRun, mergeCheckLine, ruleTargets, standingFor, standingWords, submitCheckLine, type CheckRecord } from '../src/core/check.ts';
import { briefing, catchUpPrompt, findingsPrompt, firstReviewPrompt, implementPrompt, reReviewPrompt, reviewCheckLine, type PartCtx, type TaskCtx } from '../src/core/prompts.ts';
import { resolvePrefs } from '../src/core/prefs.ts';

const C = 'a'.repeat(40);
const LATER = '2026-12-03T11:00:00.000Z';
const run = (o: Partial<CheckRecord>): CheckRecord => ({
  commit: C, clean: true, unclean: null, result: 'pass', exit: 0, signal: null, command: 'npm run check',
  started_at: '2026-12-03T10:00:00.000Z', finished_at: '2026-12-03T10:09:12.000Z', duration_ms: 552_000, log: '/r/.git/callboard-checks/a/1.log',
  task: 'demo.1', by: 'demo.1.author', ...o,
});
const left = (o: Partial<CheckRecord> = {}) => run({ partial: { why: 'this process may not open a socket', tests: ['test/a.test.ts: one', 'test/a.test.ts: two'], files: ['test/e2e-a.test.ts'] }, ...o });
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

/** What no text for a reviewer may ask: a run of the suite, of the quick check, or of the author's tests. */
const ASKS_A_RUN = /(?<!\b(?:no|never|not|author|CI) )\b(?:run|runs|rerun|repeat|record|records) (?:it|the (?:full|quick|whole|specific|repository|author)|callboard check|`?npm|a passing one)/i;
const requests = (o: { check?: ReturnType<typeof checkStanding>; at?: Partial<TaskCtx> }) => [
  firstReviewPrompt({ ...t, ...o.at }, reviewer, { id: 7, revision: C, commit: C, inputs: [], note: '', check: o.check }),
  reReviewPrompt({ ...t, ...o.at }, reviewer, { id: 8, round: 2, repliesTo: 1, commit: C, priorRounds: [1], author: 'claude-author', check: o.check }),
  catchUpPrompt({ ...t, ...o.at }, reviewer, { id: 9, round: 3, reviewed: 'b'.repeat(40), tip: C, check: o.check }),
];
const FULL_NEED = { need: { kind: 'full' as const }, baseRef: 'main', base: 'b'.repeat(40), why: ['engine (always the full check): src/engine.ts'] };
const toCi = (o: Partial<CheckRecord> = {}) => run({ command: 'npm run check:quick -- test/e2e-a.test.ts', scope: { kind: 'quick', e2e: ['test/e2e-a.test.ts'], ci: true }, ...o });

test('no review request asks for a run of tests, whatever is recorded, whether or not a scope or a check command is declared, and whoever runs the full check', () => {
  const standings = [undefined, checkStanding([]), checkStanding([run({})]), checkStanding([run({ result: 'fail', exit: 1 })]), checkStanding([left()]),
    checkStanding([run({ clean: false, unclean: 'x' })]), standingFor([toCi()], { kind: 'full' }), standingFor([toCi({ result: 'fail', exit: 1 })], { kind: 'full' })];
  for (const at of [{}, { check: null }, { need: FULL_NEED }, { need: FULL_NEED, ci: { quick: true } }, { ci: { quick: false } }] as Partial<TaskCtx>[]) {
    for (const check of standings) {
      for (const text of requests({ check, at })) {
        assert.doesNotMatch(text, ASKS_A_RUN);
        assert.match(text, /Run no test suite, no quick check, and none of the author's tests again/);
        assert.match(text, /Judge the author's evidence instead: the command, the test files, and the result, for the commit under review\./);
        assert.match(text, /Missing evidence, a failure, or a risk the tests do not cover is a finding, for the author to answer\./);
        assert.match(text, /You may run an experiment of your own to show a bug you suspect, .* with only the files it needs: undo it before you sign, and say in your round what you ran and what it showed\./);
      }
    }
  }
});

test('a review request shows the recorded check of its commit, or that there is none and where the evidence is then', () => {
  const [first] = requests({ check: checkStanding([run({})]) });
  assert.match(first!, /Recorded check of a{12}: `npm run check` passed on a clean tree \(exit 0, 9m 12s, finished 2026-12-03T10:09:12\.000Z, run by demo\.1\.author\); log: \/r\/\.git\/callboard-checks\/a\/1\.log\.\n/);
  const failed = reviewCheckLine(t, C, checkStanding([run({ result: 'fail', exit: 1 })]));
  assert.match(failed, /^Recorded check of a{12}: `npm run check` failed on a clean tree \(exit 1,.*That failure is a finding\.\n$/);
  const elsewhere = /The author's evidence is then in the submission's note or their round\.\n$/;
  assert.match(reviewCheckLine(t, C, checkStanding([run({ clean: false, unclean: 'after the run, uncommitted changes: x' })])), /^No check of a{12} counts: the latest, `npm run check` passed on a tree that was not clean .*, ran with changes that are not in the commit\. /);
  assert.match(reviewCheckLine(t, C, { kind: 'none' }), /^No check of a{12} is recorded\. /);
  for (const s of [checkStanding([left()]), { kind: 'none' as const }]) assert.match(reviewCheckLine(t, C, s), elsewhere);
  assert.equal(reviewCheckLine({ ...t, check: null }, C, { kind: 'none' }), '', 'a repository with no check command, and nothing recorded');
  const need = { ...t, need: FULL_NEED };
  assert.match(reviewCheckLine(need, C, checkStanding([run({})])), /^a{12}: its change against main needs the full check \(engine .*\)\. A recorded check covers it: /);
  assert.match(reviewCheckLine(need, C, { kind: 'none' }), /No recorded check covers it\. /);
});

test('a run that leaves the rest to CI covers no full scope, and is shown for what it is: passed or failed, with what it ran', () => {
  const s = standingFor([toCi()], { kind: 'full' });
  assert.deepEqual(s, { kind: 'rest-to-ci', record: toCi() });
  assert.equal(standingFor([run({}), toCi({ started_at: LATER })], { kind: 'full' }).kind, 'passed', 'a full run still covers it');
  assert.equal(standingFor([run({ result: 'fail', exit: 1 }), toCi({ started_at: LATER })], { kind: 'full' }).kind, 'failed', 'nor does it answer a full run that failed');
  assert.equal(standingFor([toCi({ clean: false, unclean: 'x' })], { kind: 'full' }).kind, 'unclean');
  assert.match(describeRun(toCi()), /^`npm run check:quick -- test\/e2e-a\.test\.ts` passed on a clean tree \(exit 0, .*, quick check with 1 end-to-end file, leaving the rest to CI, run by demo\.1\.author\)/);
  assert.match(standingWords(s), /^check passed on a clean tree, leaving the rest to CI \(/);
  const need = { ...t, need: FULL_NEED };
  assert.match(reviewCheckLine(need, C, s), /The author's recorded check leaves the rest to CI: `npm run check:quick -- test\/e2e-a\.test\.ts` passed .*CI runs the full check once the review converges\.\n$/);
  assert.match(reviewCheckLine(need, C, standingFor([toCi({ result: 'fail', exit: 1 })], { kind: 'full' })), /failed .*That failure is a finding\.\n$/);
  const pr = { kind: 'pr' as const, number: 4, repo: 'acme/demo', head: C, base: 'd'.repeat(40), baseRef: 'main', polledAt: null, contained: true };
  assert.match(mergeCheckLine(pr, s, FULL_NEED), /its only check left the rest to CI, so it does not cover it: .*The check before merging runs the full check/);
  assert.doesNotMatch(mergeCheckLine(pr, s, FULL_NEED), /may reuse/);
});

test('the author is told to run its full check through callboard check, when the repository declares one', () => {
  const b = briefing(t, author);
  assert.match(b, /The reviewer runs no tests: they judge the command, the test files, and the result you give for the exact commit, in the submission's --note, your round, or a recorded check\./);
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

test('submit tells the author what is recorded for the submitted commit, and, with nothing that covers it, to give the evidence', () => {
  const give = /The reviewer runs no tests, and takes missing evidence for a finding: record a check of this commit \(callboard check --task demo\.1\), or give the command, the test files, and the result for it in --note or your round\.$/;
  assert.match(submitCheckLine(C, checkStanding([run({})]), 'npm run check', null, 'demo.1'), /^recorded check of a{12}: `npm run check` passed on a clean tree .*The review request shows it\.$/);
  assert.match(submitCheckLine(C, checkStanding([run({ result: 'fail', exit: 2 })]), 'npm run check', null, 'demo.1'), /failed on a clean tree \(exit 2,.*The review request shows the failure, which is a finding until a later run passes\.$/);
  assert.match(submitCheckLine(C, { kind: 'none' }, 'npm run check', null, 'demo.1'), give);
  assert.equal(submitCheckLine(C, { kind: 'none' }, null, null, 'demo.1'),
    'no recorded check of aaaaaaaaaaaa; this repository declares no check command. The reviewer runs no tests, and takes missing evidence for a finding: give the command, the test files, and the result for this commit in --note or your round.');
  assert.match(submitCheckLine(C, { kind: 'none' }, 'npm run check', FULL_NEED, 'demo.1'), give);
  for (const s of [checkStanding([]), checkStanding([run({})]), checkStanding([left()]), checkStanding([run({ clean: false, unclean: 'x' })])]) {
    for (const nv of [null, FULL_NEED]) for (const ci of [null, { quick: true }]) assert.doesNotMatch(submitCheckLine(C, s, 'npm run check', nv, 'demo.1', ci), /the reviewer (?:records|runs callboard)/i);
  }
});

test('where CI runs the full check, submit and the briefing ask for one recorded quick check, never the full one, and say what is left to CI', () => {
  const quick = /callboard check --task demo\.1 --quick \[<end-to-end test file> \.\.\.\]/;
  const none = submitCheckLine(C, { kind: 'none' }, 'npm run check', FULL_NEED, 'demo.1', { quick: true });
  assert.match(none, quick);
  assert.match(none, /CI runs the full check once the review converges\.$/);
  const ran = submitCheckLine(C, standingFor([toCi()], { kind: 'full' }), 'npm run check', FULL_NEED, 'demo.1', { quick: true });
  assert.match(ran, /The recorded check leaves the rest to CI: `npm run check:quick -- test\/e2e-a\.test\.ts` passed .*The review request shows it\. CI runs the full check once the review converges\.$/);
  const undeclared = submitCheckLine(C, { kind: 'none' }, 'npm run check', null, 'demo.1', { quick: false });
  assert.match(undeclared, /give the command, the test files, and the result for this commit in --note or your round\. CI runs the full check once the review converges\.$/);
  for (const line of [none, ran, undeclared]) assert.doesNotMatch(line, /callboard check --task demo\.1(?! --quick)/);

  const b = briefing({ ...t, ci: { quick: true } }, author);
  assert.match(b, /CI runs this repository's full check, on the draft PR Callboard opens once the review converges: do not run it here, before a submission or after\./);
  assert.match(b, /Between commits, run the type check and the tests of what changed since the last commit whose tests passed\./);
  assert.match(b, /For each submission or round, commit everything and run one recorded check: callboard check --task demo\.1 --quick \[<end-to-end test file> \.\.\.\], naming the end-to-end files your change affects; say in --note or your round why those\./);
  assert.doesNotMatch(b, /When you run the repository's full check/);
  const plain = briefing({ ...t, ci: { quick: false } }, author);
  assert.match(plain, /For each submission or round, commit everything and run the tests your change affects once\./);
  assert.doesNotMatch(plain, /--quick/);
  for (const prompt of [findingsPrompt({ ...t, ci: { quick: true } }, author, { id: 3, round: 1, commit: C, reviewer: 'r' }), implementPrompt({ ...t, ci: { quick: true } }, { id: 3, round: 1, commit: C, reviewer: 'r' })]) {
    assert.match(prompt, /run one recorded check of what your change affects \(callboard check --task demo\.1 --quick \[<end-to-end test file> \.\.\.\]; CI runs the full check\)/i);
  }
});

test('the check command comes with the file that declares it, read the way make reads makefiles', () => {
  const files = (m: Record<string, string>) => (f: string) => m[f] ?? null;
  assert.deepEqual(checkEntryOf(files({ 'package.json': '{"scripts":{"check":"x"}}', Makefile: 'check:\n' })), { command: 'npm run check', file: 'package.json' });
  assert.deepEqual(checkEntryOf(files({ Makefile: 'check:\n' })), { command: 'make check', file: 'Makefile' });
  assert.deepEqual(checkEntryOf(files({ GNUmakefile: 'check:\n', Makefile: 'check:\n' })), { command: 'make check', file: 'GNUmakefile' });
  assert.equal(checkEntryOf(files({ GNUmakefile: 'all:\n', Makefile: 'check:\n' })), null, 'make reads GNUmakefile only');
});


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

test('the review request, submit, status, and the log say a partial pass covers nothing, and submit asks for a run that leaves nothing out', () => {
  const s = checkStanding([left()]);
  const ran = '`npm run check` passed in part on a clean tree, leaving out 2 tests and 1 test file (this process may not open a socket)';
  assert.ok(describeRun(left()).startsWith(ran), describeRun(left()));
  assert.ok(describeRun(left({ result: 'fail', exit: 1 })).startsWith('`npm run check` failed on a clean tree, leaving out 2 tests and 1 test file ('), 'a failure says what it left out too');
  const nv = { need: { kind: 'full' as const }, baseRef: 'main', base: 'b'.repeat(40), why: [] };
  for (const line of [reviewCheckLine({ ...t, need: nv }, C, s), reviewCheckLine(t, C, s), submitCheckLine(C, s, 'npm run check', nv, 'demo.1'), submitCheckLine(C, s, 'npm run check')]) {
    assert.ok(line.includes(ran), line);
    assert.match(line, /does not cover what it left out/);
  }
  for (const line of [submitCheckLine(C, s, 'npm run check', nv, 'demo.1'), submitCheckLine(C, s, 'npm run check')]) assert.match(line, /outside the agent's sandbox/);
  const pr = { kind: 'pr' as const, number: 4, repo: 'acme/demo', head: C, base: 'd'.repeat(40), baseRef: 'main', polledAt: null, contained: true };
  for (const line of [mergeCheckLine(pr, s), mergeCheckLine(pr, s, nv)]) {
    assert.match(line, /its only check(?: that covers it)? passed in part, which does not cover what it left out: /);
    assert.match(line, /The check before merging runs (?:in full|the full check)/);
    assert.doesNotMatch(line, /may reuse/);
  }
  assert.match(mergeCheckLine({ kind: 'no-pr', tip: C }, s), /passed in part, which does not cover what it left out/);
  assert.equal(standingWords(s), 'no counted check: the latest passed in part, leaving out 2 tests and 1 test file');
});
