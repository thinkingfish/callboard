// The pure rules of the Check line's CI part (src/core/ci.ts), and how the
// PR poll reads the head's Actions jobs from gh's statusCheckRollup.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { githubRefPath, tipCommand } from '../src/core/check.ts';
import { CI_WORKFLOW, type CiJob, ciSentence, readCheckedNotice, runToRead } from '../src/core/ci.ts';
import { readPoll } from '../src/prwatch.ts';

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

test('every job of .github/workflows/check.yml names what it checked, so a run of Callboard\'s own check can stand in', () => {
  const yml = readFileSync(new URL('../.github/workflows/check.yml', import.meta.url), 'utf8');
  assert.equal(/^name: (.+)$/m.exec(yml)?.[1], CI_WORKFLOW);
  // Each job is a key two spaces in under jobs:, and its steps follow until the next.
  const jobs = yml.slice(yml.indexOf('\njobs:') + 6).split(/^ {2}(?=[\w-]+:)/m).filter((b) => b.trim());
  assert.deepEqual(jobs.map((b) => / {4}name: (.+)/.exec(b)?.[1]), ['unit and CLI', 'end-to-end']);
  for (const b of jobs) assert.match(b, /run: \.github\/name-checked\.sh$/m, b.split('\n')[0]);
});

const t = { number: 4, repo: 'acme/demo', head: H, base: B, baseRef: 'main' };
const C = 'c'.repeat(40);
const job = (o: Partial<CiJob>): CiJob => ({ id: '1', run: '10', name: 'unit and CLI', workflow: 'check', result: 'passed', startedAt: null, completedAt: null, checked: { head: H, base: B }, runEnded: true, ...o });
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
  assert.match(ciSentence(both({ runEnded: undefined }, { runEnded: undefined }), t)!, /^CI passed on it merged with main at b{12} so far \(run 10: unit and CLI passed, end-to-end passed\), but run 10 has not ended as last polled, and a job of it may yet start, so it does not stand in/);
  assert.match(ciSentence(both({}, { runEnded: undefined }), t)!, /but run 10 has not ended as last polled/, 'a job run again since the run ended');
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
  const rerun = ciSentence([...both({}, { result: 'failed' }), job({ id: '5', name: 'end-to-end' })], t)!;
  assert.match(rerun, /^CI passed on it .*\(run 10: unit and CLI passed, end-to-end passed\), so it stands in/, 'the failed attempt is replaced by its rerun');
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
  assert.match(ciSentence([one({ runEnded: undefined })], t)!, /^CI passed on it merged with main at b{12} so far \(run 10: check passed\), but run 10 has not ended as last polled/);
  assert.equal(ciSentence([one({ workflow: 'deploy' })], t), null, 'a job of another workflow is not CI\'s');
});

test('the run whose end the poll reads is the latest, once each of its jobs\' latest attempt has finished, until gh says it ended', () => {
  assert.equal(runToRead([]), null);
  assert.equal(runToRead(both({ runEnded: undefined }, { runEnded: undefined, result: 'running' })), null, 'a job still running: the run has not ended');
  assert.equal(runToRead(both({ runEnded: undefined }, { runEnded: undefined })), '10');
  assert.equal(runToRead(both({}, {})), null, 'gh said it ended');
  assert.equal(runToRead([...both({}, { result: 'failed' }), job({ id: '5', name: 'end-to-end', runEnded: undefined })]), '10', 'a job run again since gh said the run ended');
  assert.equal(runToRead([...both({ run: '9', runEnded: undefined }, { run: '9', runEnded: undefined }), ...both({ id: '3' }, { id: '4' })]), null, 'only the latest run counts');
});
