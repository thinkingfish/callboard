// The pure rules of the Check line's CI part (src/core/ci.ts), and how the
// PR poll reads the head's Actions jobs from gh's statusCheckRollup.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { githubRefPath, tipCommand } from '../src/core/check.ts';
import { CI_WORKFLOW, type CiJob, ciSentence, ciVerdict, errorsOf, fullPass, partsProblem, readCheckedNotice, readEndedRun, runToRead, type Spared, withEndedRun } from '../src/core/ci.ts';
import { readPoll } from '../src/prwatch.ts';
import { PARTS } from './parts.ts';

const H = 'a'.repeat(40);
const B = 'b'.repeat(40);
const notice = (message: string, o: Record<string, unknown> = {}) => ({ annotation_level: 'notice', title: 'callboard check', message, ...o });

test('only a notice titled callboard check that names a head and a base says what a job checked', () => {
  assert.deepEqual(readCheckedNotice([notice(`head ${H} merged with base ${B}`)]), { head: H, base: B });
  assert.deepEqual(readCheckedNotice([{ annotation_level: 'warning', title: 'x', message: 'y' }, notice(`head ${H} merged with base ${B}\n`)]), { head: H, base: B });
  assert.equal(readCheckedNotice([notice(`head ${H} merged with base ${B}`, { annotation_level: 'warning' })]), null, 'a warning is not the notice');
  assert.equal(readCheckedNotice([notice(`head ${H} merged with base ${B}`, { title: 'something else' })]), null, 'another title is not the notice');
  assert.equal(readCheckedNotice([notice(`head ${H.slice(0, 12)} merged with base ${B}`)]), null, 'a short commit is not a commit');
  assert.equal(readCheckedNotice([notice(`commit ${H}`)]), null, 'a run on a branch names no merge');
  assert.equal(readCheckedNotice({ message: 'not a list' }), null);
});

test('the poll keeps the head\'s jobs of the CI check, whatever their names, with each job\'s id and run from its link, and how each ended', () => {
  const p = readPoll(JSON.stringify({
    state: 'OPEN', statusCheckRollup: [
      { __typename: 'CheckRun', name: 'unit and CLI', workflowName: 'check', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: '2026-12-05T10:00:00Z', completedAt: '2026-12-05T10:06:00Z', detailsUrl: 'https://github.com/o/r/actions/runs/77/job/701' },
      { __typename: 'CheckRun', name: 'end-to-end', workflowName: 'check', status: 'IN_PROGRESS', conclusion: '', startedAt: '2026-12-05T10:00:00Z', completedAt: '0001-01-01T00:00:00Z', detailsUrl: 'https://github.com/o/r/actions/runs/77/job/702' },
      { __typename: 'CheckRun', name: 'end-to-end', workflowName: 'check', status: 'COMPLETED', conclusion: 'SKIPPED', detailsUrl: 'https://github.com/o/r/actions/runs/76/job/600' },
      { __typename: 'CheckRun', name: 'unit and CLI', workflowName: 'release', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'https://github.com/o/r/actions/runs/75/job/500' },
      { __typename: 'CheckRun', name: 'lint', workflowName: 'check', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'https://github.com/o/r/actions/runs/77/job/703' },
      { __typename: 'CheckRun', name: 'external', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: 'https://ci.example/build/3' },
      { __typename: 'StatusContext', context: 'legacy', state: 'SUCCESS', targetUrl: 'https://ci.example/4' },
    ],
  }), null);
  assert.deepEqual(p.jobs, [
    { id: '701', run: '77', name: 'unit and CLI', workflow: 'check', result: 'passed', startedAt: '2026-12-05T10:00:00Z', completedAt: '2026-12-05T10:06:00Z' },
    { id: '702', run: '77', name: 'end-to-end', workflow: 'check', result: 'running', startedAt: '2026-12-05T10:00:00Z', completedAt: null },
    { id: '600', run: '76', name: 'end-to-end', workflow: 'check', result: 'skipped', startedAt: null, completedAt: null },
    { id: '703', run: '77', name: 'lint', workflow: 'check', result: 'passed', startedAt: null, completedAt: null },
  ], 'a skipped job did not pass; another workflow\'s job, or a check run that is no Actions job, is not CI\'s');
  assert.equal(p.checks, 'failing', 'what the checks say as a whole is as before');
});

test('.github/workflows/check.yml runs each part of the tests once, and every job names its part and what it checked, so a run of Callboard\'s own check can stand in', () => {
  const yml = readFileSync(new URL('../.github/workflows/check.yml', import.meta.url), 'utf8');
  assert.equal(/^name: (.+)$/m.exec(yml)?.[1], CI_WORKFLOW);
  // Each job is a key two spaces in under jobs:, and its steps follow until the next.
  const jobs = yml.slice(yml.indexOf('\njobs:') + 6).split(/^ {2}(?=[\w-]+:)/m).filter((b) => b.trim());
  assert.equal(jobs.length, 1, 'one matrix job');
  const matrix = [...jobs[0]!.matchAll(/^ +- \{ part: (\d+), tests: (.+) \}$/gm)].map((m) => ({ part: Number(m[1]), tests: m[2]! }));
  assert.deepEqual(matrix, PARTS.map((tests, i) => ({ part: i + 1, tests })));
  // The total is written out: GitHub's own count of the jobs shrinks with the matrix, and would hide a part dropped from it.
  assert.equal(/ {4}name: (.+)/.exec(jobs[0]!)?.[1], `\${{ matrix.tests }} (part \${{ matrix.part }} of ${PARTS.length})`);
  assert.ok(jobs[0]!.includes(`node test/parts.ts \${{ matrix.part }} ${PARTS.length}`), 'the part named is the part run');
  assert.match(jobs[0]!, /^ {6}fail-fast: false$/m);
  assert.match(jobs[0]!, /run: \.github\/name-checked\.sh$/m);
});

test('.github/workflows/check.yml takes a run asked for with a base, and hands its inputs to a script by environment alone; a pull_request run and a push are as they were', () => {
  const yml = readFileSync(new URL('../.github/workflows/check.yml', import.meta.url), 'utf8');
  const code = yml.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  const on = code.slice(code.indexOf('\non:'), code.indexOf('\npermissions:'));
  assert.match(on, /^ {2}pull_request:$/m);
  assert.match(on, /^ {2}push:\n {4}branches: \[main\]$/m);
  assert.deepEqual([...on.slice(on.indexOf('workflow_dispatch:')).matchAll(/^ {6}(\w+):$/gm)].map((m) => m[1]), ['base', 'after', 'request']);
  assert.match(code, /^permissions:\n {2}contents: read\n\n/m, 'no other permission');
  assert.doesNotMatch(code, /secrets\./);
  assert.match(code, /persist-credentials: false/);
  // Everywhere an input is used: its own environment variable, the run's title, and the concurrency group. Never a line of shell.
  const uses = code.split('\n').filter((l) => /inputs\.|github\.event\.inputs/.test(l)).map((l) => l.trim());
  assert.deepEqual(uses.map((l) => l.split(':')[0]), ['run-name', 'group', 'BASE', 'AFTER']);
  const steps = code.split(/^ {6}- /m);
  assert.match(steps.find((s) => s.includes('name-checked.sh'))!, /if: github\.event_name != 'workflow_dispatch'\n/);
  const merge = steps.find((s) => s.includes('merge-checked.sh'))!;
  assert.match(merge, /if: github\.event_name == 'workflow_dispatch'\n/);
  assert.match(merge, /run: \.github\/merge-checked\.sh\n/);
  assert.match(code, /group: check-\$\{\{ github\.event_name == 'workflow_dispatch' && format\('asked-\{0\}-\{1\}', github\.ref, inputs\.after\) \|\| github\.event\.pull_request\.number \|\| github\.ref \}\}/);
  assert.match(code, /cache: \$\{\{ github\.event_name != 'workflow_dispatch' && 'npm' \|\| '' \}\}/, "a run asked for writes no cache");
});

test('.github/workflows/check.yml restores the built tmux before the setup, and saves one it built before any test runs, from one part, never in a run asked for', () => {
  const yml = readFileSync(new URL('../.github/workflows/check.yml', import.meta.url), 'utf8');
  const steps = yml.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n').split(/^ {6}- /m).slice(1);
  const at = (text: string) => steps.findIndex((s) => s.includes(text));
  const order = ['setup-runner.sh --cache', 'actions/cache/restore@', 'run: .github/setup-runner.sh\n', 'actions/cache/save@', 'run: npm ci', 'npm test'].map(at);
  assert.ok(order.every((n, i) => n >= 0 && (i === 0 || n > order[i - 1]!)), `the steps are at ${order.join(', ')}`);
  // actions/cache itself saves at the job's end, after the tests ran.
  assert.ok(!steps.some((s) => /uses: actions\/cache@/.test(s)));
  assert.match(steps[at('actions/cache/save@')]!, /if: github\.event_name != 'workflow_dispatch' && matrix\.part == 1 && steps\.tmux\.outputs\.cache-hit != 'true'\n/);
  for (const s of ['actions/cache/restore@', 'actions/cache/save@']) assert.match(steps[at(s)]!, /path: \$\{\{ steps\.tmux-cache\.outputs\.path \}\}\n +key: \$\{\{ steps\.tmux-cache\.outputs\.key \}\}/);
});

const t = { number: 4, repo: 'acme/demo', head: H, base: B, baseRef: 'main' };
const C = 'c'.repeat(40);
const job = (o: Partial<CiJob>): CiJob => ({ id: '1', run: '10', name: 'unit and CLI', workflow: 'check', result: 'passed', startedAt: null, completedAt: null, checked: { head: H, base: B }, runConclusion: 'success', ...o });
const both = (unit: Partial<CiJob>, e2e: Partial<CiJob>): CiJob[] => [job(unit), job({ id: '2', name: 'end-to-end', ...e2e })];

test('CI stands in only when every job of the check passed, each naming the polled head merged into the polled base', () => {
  assert.equal(ciSentence([], t), null);
  assert.equal(ciSentence([job({ workflow: 'release' })], t), null, 'another workflow\'s job');
  assert.match(ciSentence(both({}, {}), t)!, /^CI passed on it merged with main at b{12} \(run 10: unit and CLI passed, end-to-end passed\), so it stands in/);
  // A branch name is percent-encoded in the path, where gh would read # as a fragment and ? as a query, and quoted where a shell
  // would read what encoding leaves as something else.
  assert.match(ciSentence(both({}, {}), { ...t, baseRef: 'release-$series' })!, / and baseRefName release-\$series, and gh api repos\/acme\/demo\/git\/ref\/heads\/release-%24series --jq \.object\.sha must show b{40}\.$/);
  assert.equal(tipCommand('acme/demo', 'release#1'), 'gh api repos/acme/demo/git/ref/heads/release%231 --jq .object.sha');
  assert.equal(tipCommand('acme/demo', 'feat/a?b c'), 'gh api repos/acme/demo/git/ref/heads/feat/a%3Fb%20c --jq .object.sha', 'a slash still separates');
  assert.equal(tipCommand('acme/demo', "it's(1)"), `gh api 'repos/acme/demo/git/ref/heads/it'\\''s(1)' --jq .object.sha`);
  assert.equal(githubRefPath('acme/demo', 'release#1'), 'repos/acme/demo/git/ref/heads/release%231', 'the poll asks for the same path');
  // The lead confirms the head with the PR, and the base with the branch's tip on GitHub, which is what the poll read: not baseRefOid, which GitHub does not move.
  assert.match(ciSentence(both({}, {}), t)!, / if both still hold when you merge: gh pr view 4 --json headRefOid,baseRefName must show headRefOid a{40} and baseRefName main, and gh api repos\/acme\/demo\/git\/ref\/heads\/main --jq \.object\.sha must show b{40}\.$/);
  assert.match(ciSentence(both({}, { result: 'skipped' }), t)!, /^CI did not pass on it merged with main at b{12} \(run 10: unit and CLI passed, end-to-end skipped\), so it does not stand in/);
  assert.match(ciSentence(both({}, { result: 'neutral', checked: null }), t)!, /^CI did not pass .*end-to-end neutral\), so it does not stand in/);
  assert.match(ciSentence(both({ runConclusion: undefined }, { runConclusion: undefined }), t)!, /^CI passed on it merged with main at b{12} so far \(run 10: unit and CLI passed, end-to-end passed\), but run 10 has not ended as last polled, and a job of it may yet start, so it does not stand in/);
  assert.match(ciSentence(both({}, { runConclusion: undefined }), t)!, /but run 10 has not ended as last polled/, 'a job run again since the run ended');
  assert.match(ciSentence(both({}, { checked: undefined }), t)!, /^CI passed on it merged .* but what end-to-end checked is not read yet, so it does not stand in/);
  assert.match(ciSentence(both({}, { checked: null }), t)!, /^CI passed on it merged .* but end-to-end names no commits it checked, so it does not stand in/);
  assert.match(ciSentence(both({ checked: undefined }, { checked: undefined }), t)!, /^CI passed on this head \(run 10: .*\), but what unit and CLI checked is not read yet, and what end-to-end checked is not read yet, so/);
});

test('the latest run is read whether or not a job of it has named what it checks, and a job run again counts by its latest attempt', () => {
  const older = both({ id: '1', run: '9' }, { id: '2', run: '9' });
  const running = ciSentence([...older, job({ id: '3', run: '11', result: 'running', checked: undefined }), job({ id: '4', run: '11', name: 'end-to-end', result: 'running', checked: undefined })], t)!;
  assert.equal(running, 'CI is running on this head (run 11: unit and CLI running, end-to-end running); what it checks is read once a job finishes.');
  const failed = ciSentence([...older, job({ id: '3', run: '11', result: 'failed', checked: undefined }), job({ id: '4', run: '11', name: 'end-to-end', checked: undefined })], t)!;
  assert.match(failed, /^CI failed on this head \(run 11: unit and CLI failed, end-to-end passed\); gh run view 11 --log-failed shows why\.$/);
  // An older run failed; the later run on the same head passed.
  const later = ciSentence([...both({ run: '9', result: 'failed', checked: { head: H, base: C } }, { run: '9', checked: { head: H, base: C } }), ...both({ id: '3' }, { id: '4' })], t)!;
  assert.match(later, /^CI passed on it merged with main at b{12} \(run 10: unit and CLI passed, end-to-end passed\), so it stands in/);
  const rerun = ciSentence([...both({}, { result: 'failed', runConclusion: undefined }), job({ id: '5', name: 'end-to-end' })], t)!;
  assert.match(rerun, /^CI passed on it .*\(run 10: unit and CLI passed, end-to-end passed\), so it stands in/, 'the failed attempt is replaced by its rerun, as the ended run lists it');
  // Before the run ended, a job's latest attempt by name is what the line shows.
  const rerunning = ciSentence([...both({ runConclusion: undefined }, { result: 'failed', runConclusion: undefined }), job({ id: '5', name: 'end-to-end', result: 'running', runConclusion: undefined })], t)!;
  assert.match(rerunning, /^CI is running on it .*\(run 10: unit and CLI passed, end-to-end running\)\.$/);
});

test('jobs that disagree, or a pass on another head, stand in for nothing', () => {
  const differ = ciSentence(both({}, { checked: { head: H, base: C } }), t)!;
  assert.match(differ, /^CI: the jobs of run 10 say they checked different commits \(end-to-end: a{12} merged with c{12}\), so CI does not stand in/);
  const other = ciSentence(both({ checked: { head: 'd'.repeat(40), base: B } }, { checked: { head: 'd'.repeat(40), base: B } }), t)!;
  assert.match(other, /^CI passed on d{12} merged with main at b{12} \(run 10: unit and CLI passed, end-to-end passed\), which is not the PR's head as polled, so it does not stand in/);
});

test('a repository whose check workflow has one job of another name stands in on that job alone', () => {
  const one = (o: Partial<CiJob>) => job({ name: 'check', ...o });
  assert.match(ciSentence([one({})], t)!, /^CI passed on it merged with main at b{12} \(run 10: check passed\), so it stands in for the check before merging if both still hold/);
  assert.match(ciSentence([one({ result: 'failed' })], t)!, /^CI failed on it merged with main at b{12} \(run 10: check failed\)/);
  assert.match(ciSentence([one({ checked: null })], t)!, /^CI passed on this head \(run 10: check passed\), but check names no commits it checked, so it does not stand in/);
  assert.match(ciSentence([one({ runConclusion: undefined })], t)!, /^CI passed on it merged with main at b{12} so far \(run 10: check passed\), but run 10 has not ended as last polled/);
  assert.equal(ciSentence([one({ workflow: 'deploy' })], t), null, 'a job of another workflow is not CI\'s');
});

test('the run whose end the poll reads is the latest, once each of its jobs\' latest attempt has finished, until gh says it ended', () => {
  assert.equal(runToRead([]), null);
  assert.equal(runToRead(both({ runConclusion: undefined }, { runConclusion: undefined, result: 'running' })), null, 'a job still running: the run has not ended');
  assert.equal(runToRead(both({ runConclusion: undefined }, { runConclusion: undefined })), '10');
  assert.equal(runToRead(both({}, {})), null, 'gh said it ended');
  assert.equal(runToRead([...both({}, { result: 'failed' }), job({ id: '5', name: 'end-to-end', runConclusion: undefined })]), '10', 'a job run again since gh said the run ended: a later attempt');
  assert.equal(runToRead([job({ id: '5' }), job({ id: '2', name: 'end-to-end', result: 'failed', runConclusion: undefined })]), null, 'an earlier attempt the ended run does not list');
  assert.equal(runToRead([...both({ run: '9', runConclusion: undefined }, { run: '9', runConclusion: undefined }), ...both({ id: '3' }, { id: '4' })]), null, 'only the latest run counts');
});

/** gh api repos/<o>/<r>/actions/runs/<run>, and the pages of .../jobs?filter=all that --paginate --slurp gives. */
const runJson = (o: Record<string, unknown> = {}) => ({ id: 10, status: 'completed', conclusion: 'success', run_attempt: 1, ...o });
const ghJob = (o: Record<string, unknown> = {}) => ({ id: 1, run_id: 10, run_attempt: 1, name: 'check', workflow_name: 'check', status: 'completed', conclusion: 'success', started_at: '2026-12-05T10:00:00Z', completed_at: '2026-12-05T10:03:00Z', ...o });

test('an ended run\'s jobs are the ones gh lists for it, each finished', () => {
  const pages = [{ total_count: 3, jobs: [ghJob(), ghJob({ id: 2, name: 'lint', conclusion: 'failure' })] }, { total_count: 3, jobs: [ghJob({ id: 3, name: 'docs', conclusion: 'skipped' })] }];
  assert.deepEqual(readEndedRun(runJson(), pages), {
    conclusion: 'success',
    jobs: [
      { id: '1', run: '10', name: 'check', workflow: 'check', result: 'passed', startedAt: '2026-12-05T10:00:00Z', completedAt: '2026-12-05T10:03:00Z' },
      { id: '2', run: '10', name: 'lint', workflow: 'check', result: 'failed', startedAt: '2026-12-05T10:00:00Z', completedAt: '2026-12-05T10:03:00Z' },
      { id: '3', run: '10', name: 'docs', workflow: 'check', result: 'skipped', startedAt: '2026-12-05T10:00:00Z', completedAt: '2026-12-05T10:03:00Z' },
    ],
  }, 'every page counts');
  assert.equal(readEndedRun(runJson({ status: 'in_progress', conclusion: null }), [{ jobs: [ghJob()] }]), null, 'a run not ended');
  assert.equal(readEndedRun(runJson(), [{ jobs: [ghJob(), ghJob({ id: 2, status: 'queued', conclusion: null })] }]), null, 'a job not finished: an attempt started since');
  assert.equal(readEndedRun(runJson(), [{ total_count: 1, jobs: [ghJob({ run_attempt: 2 })] }]), null, 'a job of a later attempt than the run says: one started since');
  assert.equal(readEndedRun(runJson({ run_attempt: 2 }), [{ total_count: 1, jobs: [ghJob()] }]), null, 'no job of the attempt the run says: not listed yet');
  assert.equal(readEndedRun(runJson(), [{ jobs: [] }]), null, 'no job listed');
  assert.equal(readEndedRun(runJson(), { jobs: 'not a list' }), null);
});

test('the jobs of an ended run replace what the rollup showed of it: a job it left out is added, and an earlier attempt loses its place', () => {
  const ended = { conclusion: 'success', jobs: [
    { id: '1', run: '10', name: 'build', workflow: 'check', result: 'passed', startedAt: null, completedAt: null },
    { id: '7', run: '10', name: 'deploy check', workflow: 'check', result: 'passed', startedAt: null, completedAt: null },
  ] };
  // The rollup showed build with its notice read, and an earlier attempt of a job the run no longer lists; deploy check, which waited on build, not at all.
  const merged = withEndedRun([job({ id: '1', name: 'build', runConclusion: undefined }), job({ id: '0', name: 'deploy check', result: 'failed', checked: undefined, runConclusion: 'success' }), job({ id: '3', run: '9', runConclusion: undefined })], '10', ended);
  assert.deepEqual(merged.map((j) => [j.id, j.run, j.runConclusion, j.checked === undefined ? 'unread' : 'read']), [
    ['1', '10', 'success', 'read'],
    ['0', '10', undefined, 'unread'],
    ['3', '9', undefined, 'read'],
    ['7', '10', 'success', 'unread'],
  ]);
  // Until the job the rollup left out is read, the run does not stand in.
  assert.match(ciSentence(merged, t)!, /\(run 10: build passed, deploy check passed\), but what deploy check checked is not read yet, so it does not stand in/);
  assert.match(ciSentence(merged.map((j) => j.id === '7' ? { ...j, checked: null } : j), t)!, /but deploy check names no commits it checked, so it does not stand in/);
  assert.match(ciSentence(merged.map((j) => j.id === '7' ? { ...j, checked: { head: H, base: B } } : j), t)!, /\(run 10: build passed, deploy check passed\), so it stands in/);
});

test('two jobs of an ended run with one name are two jobs: each must pass and name what it checked', () => {
  const twins = [job({ id: '1', name: 'build', checked: null }), job({ id: '2', name: 'build' })];
  assert.match(ciSentence(twins, t)!, /\(run 10: build passed, build passed\), but build names no commits it checked, so it does not stand in/);
  assert.match(ciSentence([job({ id: '1', name: 'build', result: 'failed' }), job({ id: '2', name: 'build' })], t)!, /^CI failed on it .*\(run 10: build failed, build passed\)/);
  assert.match(ciSentence([job({ id: '1', name: 'build' }), job({ id: '2', name: 'build' })], t)!, /\(run 10: build passed, build passed\), so it stands in/);
});

test('a run that ended other than in success does not stand in, whatever its jobs say', () => {
  assert.match(ciSentence(both({ runConclusion: 'failure' }, { runConclusion: 'failure' }), t)!, /^CI's run 10 on it merged with main at b{12} ended failure \(run 10: unit and CLI passed, end-to-end passed\), so it does not stand in for the check before merging\.$/);
});

const page = (jobs: Record<string, unknown>[]) => [{ total_count: jobs.length, jobs }];

test('a list of an ended run\'s jobs that says it holds more, or fewer, jobs than it gives is not the whole run', () => {
  const two = [ghJob(), ghJob({ id: 2, name: 'lint' })];
  assert.notEqual(readEndedRun(runJson(), page(two)), null);
  assert.equal(readEndedRun(runJson(), [{ total_count: 2, jobs: [ghJob()] }]), null, 'a page short of its count');
  assert.equal(readEndedRun(runJson(), [{ total_count: 2, jobs: [ghJob()] }, { total_count: 2, jobs: [ghJob()] }]), null, 'one job given twice is one job');
  assert.equal(readEndedRun(runJson(), [{ total_count: 1, jobs: two }]), null, 'more jobs than its count');
  assert.equal(readEndedRun(runJson(), [{ total_count: 2, jobs: [ghJob()] }, { total_count: 3, jobs: [ghJob({ id: 2, name: 'lint' })] }]), null, 'pages that disagree');
  assert.equal(readEndedRun(runJson(), [{ jobs: two }]), null, 'no count');
});

test('a run run again in part keeps each job of an earlier attempt that no later attempt ran again', () => {
  // Attempt 1: unit and CLI passed, end-to-end failed; attempt 2 ran end-to-end alone.
  const jobs = [ghJob({ name: 'unit and CLI' }), ghJob({ id: 2, name: 'end-to-end', conclusion: 'failure' }), ghJob({ id: 3, name: 'end-to-end', run_attempt: 2 })];
  const ended = readEndedRun(runJson({ run_attempt: 2 }), page(jobs))!;
  assert.deepEqual(ended.jobs.map((j) => [j.id, j.name, j.result]), [['1', 'unit and CLI', 'passed'], ['3', 'end-to-end', 'passed']]);
  assert.equal(ended.ambiguous, undefined);
  // The rollup showed both attempts' jobs; the job not run again wrote no notice.
  const shown = [job({ id: '1', checked: null, runConclusion: undefined }), job({ id: '2', name: 'end-to-end', result: 'failed', runConclusion: undefined }), job({ id: '3', name: 'end-to-end', runConclusion: undefined })];
  const merged = withEndedRun(shown, '10', ended);
  assert.match(ciSentence(merged, t)!, /\(run 10: unit and CLI passed in 3m 00s, end-to-end passed in 3m 00s\), but unit and CLI names no commits it checked, so it does not stand in/);
  assert.equal(runToRead(merged), null, 'the run is read');
  const good = withEndedRun(shown.map((j) => j.id === '1' ? { ...j, checked: { head: H, base: B } } : j), '10', ended);
  assert.match(ciSentence(good, t)!, /\(run 10: unit and CLI passed in 3m 00s, end-to-end passed in 3m 00s\), so it stands in/);
  // The whole run run again: only the later attempt counts.
  const whole = readEndedRun(runJson({ run_attempt: 2 }), page([...jobs.slice(0, 2), ghJob({ id: 3, name: 'unit and CLI', run_attempt: 2 }), ghJob({ id: 4, name: 'end-to-end', run_attempt: 2 })]))!;
  assert.deepEqual(whole.jobs.map((j) => j.id), ['3', '4']);
  // A job of a later attempt that gh lists as running: the attempt has not ended.
  assert.equal(readEndedRun(runJson({ run_attempt: 2 }), page([...jobs.slice(0, 2), ghJob({ id: 3, name: 'end-to-end', run_attempt: 2, status: 'in_progress', conclusion: null })])), null);
});

test('a run run again in part whose jobs share a name cannot say which earlier job each later one replaced, and does not stand in', () => {
  // Two build jobs in attempt 1, one of which failed; attempt 2 ran one build again.
  const jobs = [ghJob({ name: 'build' }), ghJob({ id: 2, name: 'build', conclusion: 'failure' }), ghJob({ id: 3, name: 'build', run_attempt: 2 })];
  const ended = readEndedRun(runJson({ run_attempt: 2 }), page(jobs))!;
  assert.equal(ended.ambiguous, 'build');
  const merged = withEndedRun([job({ id: '1', name: 'build', runConclusion: undefined }), job({ id: '3', name: 'build', runConclusion: undefined })], '10', ended);
  assert.match(ciSentence(merged, t)!, /^CI's run 10 on it merged with main at b{12} was run again in part, and more than one of its jobs is named build, so which earlier job each later one replaced is unclear \(run 10: .*\), and it does not stand in for the check before merging\.$/);
  assert.equal(runToRead(merged), null, 'asking again would not settle it');
  // The same run, listed again and clear (say gh lists it whole now), is no longer unclear.
  const clear = readEndedRun(runJson({ run_attempt: 2 }), page([ghJob({ name: 'build' }), ghJob({ id: 3, name: 'build', run_attempt: 2 })]))!;
  assert.equal(withEndedRun(merged, '10', clear).some((j) => j.runAmbiguous !== undefined), false);
  // Jobs that share a name, in a run never run again, are two jobs (as above); in a name no later attempt ran, they are too.
  assert.equal(readEndedRun(runJson(), page([ghJob({ name: 'build' }), ghJob({ id: 2, name: 'build' })]))!.ambiguous, undefined);
  assert.equal(readEndedRun(runJson({ run_attempt: 2 }), page([ghJob({ name: 'build' }), ghJob({ id: 2, name: 'build' }), ghJob({ id: 3, name: 'lint', conclusion: 'failure' }), ghJob({ id: 4, name: 'lint', run_attempt: 2 })]))!.ambiguous, undefined);
  // Both build jobs run again: the later attempt replaced each.
  const both2 = readEndedRun(runJson({ run_attempt: 2 }), page([ghJob({ name: 'build' }), ghJob({ id: 2, name: 'build', conclusion: 'failure' }), ghJob({ id: 3, name: 'build', run_attempt: 2 }), ghJob({ id: 4, name: 'build', run_attempt: 2 })]))!;
  assert.equal(both2.ambiguous, undefined);
  assert.deepEqual(both2.jobs.map((j) => j.id), ['3', '4']);
});

// ---- merging before CI ends on a commit that only changes the journal

const EARLIER = { head: C, base: B, run: '9' };
const spared = (jobs: CiJob[], o: Partial<Spared> = {}, at = t) => ciSentence(jobs, at, { ...EARLIER, journalOnly: true, command: 'callboard check --task <task> --quick', check: { ok: true, words: '`npm run check:quick` passed on a clean tree' }, ...o });

test('a merge need not wait for CI on a commit that only changes the journal after one CI passed on, with the target where it was and the commit\'s own check passed', () => {
  const running = both({ result: 'running', runConclusion: undefined }, { result: 'running', runConclusion: undefined });
  const want = /The merge need not wait for CI on it: run 9 passed on c{12} merged with main at b{12}, only the journal changed since, and `npm run check:quick` passed on a clean tree\. It may go ahead if both still hold when you merge: gh pr view 4 --json headRefOid,baseRefName must show headRefOid a{40} and baseRefName main, and gh api repos\/acme\/demo\/git\/ref\/heads\/main --jq \.object\.sha must show b{40}\.$/;
  assert.match(spared(running)!, /^CI is running on it merged with main /);
  assert.match(spared(running)!, want);
  assert.match(spared([])!, /^CI has not started on it as last polled\. /);
  assert.match(spared([])!, want);
  assert.match(spared(both({ runConclusion: undefined }, { runConclusion: undefined }))!, want, 'every job seen passed, and the run has not ended');
  // Once CI passes on the commit itself, that is what the merge takes.
  assert.doesNotMatch(spared(both({}, {}))!, /need not wait/);
});

test('with one condition missing the merge waits for CI, and the line says which', () => {
  const running = both({ result: 'running', runConclusion: undefined }, { runConclusion: undefined });
  const moved = spared(running, { base: 'd'.repeat(40) })!;
  assert.match(moved, /The merge waits for CI: only the journal changed since c{12}, which run 9 passed on, but merged with main at d{12}, not at b{12} as polled\.$/);
  const unchecked = spared(running, { check: { ok: false, words: 'no check of it is recorded' } })!;
  assert.match(unchecked, /The merge waits for CI: only the journal changed since c{12}, which run 9 passed on, but no check of it is recorded\. Once callboard check --task <task> --quick passes on it, the merge need not wait\.$/);
  for (const text of [moved, unchecked]) assert.doesNotMatch(text, /may go ahead/);
  // A commit that changes more than the journal, or one git cannot compare: the line is as it was.
  assert.equal(spared(running, { journalOnly: false }), ciSentence(running, t));
  assert.equal(spared([], { journalOnly: false }), null);
  assert.equal(spared(running, { head: H }), ciSentence(running, t), 'the same commit');
  // CI failed on the commit, was cancelled, or ended in anything but success: its own word stands.
  for (const jobs of [both({ result: 'failed' }, {}), both({ result: 'failed', runConclusion: undefined }, { result: 'running', runConclusion: undefined }), both({ result: 'cancelled', runConclusion: undefined }, { runConclusion: undefined }), both({ runConclusion: 'failure' }, { runConclusion: 'failure' }), both({ runConclusion: 'cancelled' }, { runConclusion: 'cancelled' }), both({ checked: null }, {})]) {
    assert.equal(spared(jobs), ciSentence(jobs, t));
  }
});

test('a full pass is a run that ended in success with every job passed, each naming the same head and base', () => {
  assert.deepEqual(fullPass(both({}, {})), { head: H, base: B, run: '10' });
  for (const jobs of [[], both({ result: 'skipped' }, {}), both({ runConclusion: undefined }, { runConclusion: undefined }), both({ runConclusion: 'failure' }, { runConclusion: 'failure' }), both({ checked: null }, {}), both({ checked: { head: H, base: C } }, {}), both({ runAmbiguous: 'build' }, { runAmbiguous: 'build' })]) {
    assert.equal(fullPass(jobs), null, JSON.stringify(jobs));
  }
});

/** The jobs of a run in six parts, each passed on the polled head and base; `change` alters or drops them. */
const six = (change: (jobs: CiJob[]) => CiJob[] = (j) => j): CiJob[] =>
  change(PARTS.map((tests, i) => job({ id: String(i + 1), name: `${tests} (part ${i + 1} of 6)` })));
const swap = (n: number, o: Partial<CiJob>) => (jobs: CiJob[]) => jobs.map((j, i) => (i === n - 1 ? { ...j, ...o } : j));

test('a check in parts stands in only when each part passed once', () => {
  assert.match(ciSentence(six(), t)!, /^CI passed on it merged with main at b{12} \(run 10: unit and CLI \(part 1 of 6\) passed, .*end-to-end \(part 6 of 6\) passed\), so it stands in/);
  // The last part dropped: the five left all passed on the right commits, and the run ended in success.
  assert.match(ciSentence(six((j) => j.slice(0, 5)), t)!, /^CI passed on it .*, but no job of it is part 6 of 6, so it does not stand in for the check before merging\.$/);
  assert.match(ciSentence(six((j) => j.slice(2, 5)), t)!, /but no job of it is part 1, 2 or 6 of 6, so it does not stand in/);
  assert.match(ciSentence(six(swap(6, { name: 'end-to-end (part 5 of 6)' })), t)!, /does not stand in/);
  assert.match(ciSentence(six((j) => [...j, job({ id: '7', name: 'end-to-end, again (part 5 of 6)' })]), t)!, /but 2 jobs of it are part 5 of 6, so it does not stand in/);
  assert.match(ciSentence(six(swap(6, { name: 'end-to-end (part 6 of 7)' })), t)!, /but its jobs name parts of 6 and of 7, so it does not stand in/);
  assert.match(ciSentence(six((j) => [...j, job({ id: '7', name: 'more (part 7 of 6)' })]), t)!, /but a job of it is part 7 of 6, so it does not stand in/);
  assert.match(ciSentence(six(swap(3, { name: 'unit and CLI' })), t)!, /but no job of it is part 3 of 6, so it does not stand in/, 'a job that names no part is none');
  assert.match(ciSentence(six(swap(3, { result: 'failed' })), t)!, /^CI failed on it/);
  assert.match(ciSentence(six(swap(3, { result: 'skipped' })), t)!, /^CI did not pass on it/);
});

test('a part run again takes the place of the one that failed', () => {
  const list = PARTS.map((tests, i) => ghJob({ id: i + 1, name: `${tests} (part ${i + 1} of 6)`, conclusion: i === 4 ? 'failure' : 'success' }));
  const ended = readEndedRun(runJson({ run_attempt: 2 }), page([...list, ghJob({ id: 9, name: 'end-to-end (part 5 of 6)', run_attempt: 2 })]))!;
  const merged = withEndedRun([], '10', ended).map((j) => ({ ...j, checked: { head: H, base: B } }));
  assert.equal(merged.length, 6);
  assert.match(ciSentence(merged, t)!, /so it stands in/);
});

test('partsProblem asks nothing of jobs that name no part, and lets one stand beside the parts', () => {
  assert.equal(partsProblem([]), null);
  assert.equal(partsProblem(both({}, {})), null, 'the two jobs Callboard ran before');
  assert.equal(partsProblem([job({ name: 'build (part 1 of 6) on linux' })]), null, 'a part is the end of the name');
  assert.equal(partsProblem(six((j) => [...j, job({ id: '7', name: 'lint' })])), null);
});

test('a run missing a part of the check is no full pass, so no later commit rests on it', () => {
  assert.deepEqual(fullPass(six()), { head: H, base: B, run: '10' });
  assert.equal(fullPass(six((j) => j.slice(0, 5))), null);
  assert.equal(fullPass(six((j) => [...j, job({ id: '7', name: 'end-to-end, again (part 5 of 6)' })])), null);
});

test('the verdict on a head: a pass is every job passed on it and one base, whichever base; a failure names each failed job; anything else says what it is', () => {
  const running = { runConclusion: undefined, checked: undefined, result: 'running' };
  assert.deepEqual(ciVerdict([], H), { kind: 'none' });
  assert.deepEqual(ciVerdict([job({ workflow: 'release', result: 'failed' })], H), { kind: 'none' }, "another workflow's job is no run of CI");
  assert.deepEqual(ciVerdict(both({}, {}), H), { kind: 'passed', pass: { head: H, base: B, run: '10' } });
  assert.deepEqual(ciVerdict(both({ checked: { head: H, base: C } }, { checked: { head: H, base: C } }), H), { kind: 'passed', pass: { head: H, base: C, run: '10' } }, 'an older base passes the head; the merge rule asks for the current one');
  assert.deepEqual(ciVerdict(both({ startedAt: '2026-12-05T10:01:00Z', ...running }, { startedAt: '2026-12-05T10:00:00Z', ...running }), H), { kind: 'running', run: '10', startedAt: '2026-12-05T10:00:00Z' });
  assert.equal(ciVerdict(both({ runConclusion: undefined }, { runConclusion: undefined }), H).kind, 'running', 'every job seen passed, but the run has not ended');
  assert.equal(ciVerdict(both({}, { checked: undefined }), H).kind, 'running', 'what a job checked is still to be read');
  // A failure waits for the run's other jobs, so that the author hears of every failure at once.
  assert.equal(ciVerdict(both({ result: 'failed', runConclusion: undefined }, running), H).kind, 'running');
  assert.deepEqual(ciVerdict(both({ result: 'failed', runConclusion: 'failure', errors: ['test/a.test.ts: one'] }, { runConclusion: 'failure' }), H),
    { kind: 'failed', run: '10', failed: [{ name: 'unit and CLI', run: '10', errors: ['test/a.test.ts: one'] }] });
  assert.equal(ciVerdict(both({ result: 'failed', runConclusion: undefined, checked: undefined }, { runConclusion: undefined }), H).kind, 'failed', 'its end is not read, but no job of it is running');
  const unclear = (jobs: CiJob[], why: RegExp) => {
    const v = ciVerdict(jobs, H);
    assert.equal(v.kind, 'unclear');
    assert.match((v as { why: string }).why, why);
  };
  unclear(both({ runConclusion: 'failure' }, { runConclusion: 'failure' }), /^run 10 ended in failure, but no failed job of it is named$/);
  unclear(both({ runConclusion: 'cancelled' }, { runConclusion: 'cancelled', result: 'cancelled' }), /^run 10 ended cancelled$/);
  unclear(both({}, { result: 'skipped' }), /^run 10 ended in success, but end-to-end ended skipped$/);
  unclear(both({}, { checked: null }), /^run 10 passed, but end-to-end names no commits it checked$/);
  unclear(both({}, { checked: { head: H, base: C } }), /^run 10 passed, but its jobs checked different commits$/);
  unclear(both({ checked: { head: C, base: B } }, { checked: { head: C, base: B } }), /^run 10 passed on c{12}, not on this commit$/);
  unclear([job({ name: 'tests (part 1 of 2)' })], /^run 10 passed, but no job of it is part 2 of 2$/);
  unclear(both({ runAmbiguous: 'unit and CLI', result: 'failed' }, { runAmbiguous: 'unit and CLI' }), /^run 10 was run again in part, and which of its jobs named unit and CLI count is unclear$/);
});

test("a failed job's error annotations are its failures, cleaned and cut: control characters go, and no more than ten are kept", () => {
  const error = (message: string, title = '') => ({ annotation_level: 'failure', title, message });
  assert.deepEqual(errorsOf([notice(`head ${H} merged with base ${B}`), error('it broke\nat line 3', 'test/a.test.ts: one'), error('Process completed with exit code 1.')]), ['test/a.test.ts: one: it broke at line 3']);
  assert.deepEqual(errorsOf([error('Process completed with exit code 1.')]), [], "GitHub's own line for any failed step says nothing");
  assert.deepEqual(errorsOf([error('\u001b[31mred\u0007 \u009b2J\u202ereversed')]), ['[31mred 2Jreversed']);
  assert.equal(errorsOf([error('x'.repeat(5000))])[0]!.length, 200);
  assert.equal(errorsOf(Array.from({ length: 30 }, (_, i) => error(`failure ${i}`))).length, 10);
  assert.deepEqual(errorsOf('no list'), []);
});
