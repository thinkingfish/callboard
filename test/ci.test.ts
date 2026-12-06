// The pure rules of the Check line's CI part (src/core/ci.ts), and how the
// PR poll reads the head's Actions jobs from gh's statusCheckRollup.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { type CiJob, ciSentence, readCheckedNotice } from '../src/core/ci.ts';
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

test('the poll keeps the head\'s Actions jobs, with each job\'s id and run from its link, and how each ended', () => {
  const p = readPoll(JSON.stringify({
    state: 'OPEN', statusCheckRollup: [
      { __typename: 'CheckRun', name: 'unit and CLI', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: '2026-12-05T10:00:00Z', completedAt: '2026-12-05T10:06:00Z', detailsUrl: 'https://github.com/o/r/actions/runs/77/job/701' },
      { __typename: 'CheckRun', name: 'end-to-end', status: 'IN_PROGRESS', conclusion: '', startedAt: '2026-12-05T10:00:00Z', completedAt: null, detailsUrl: 'https://github.com/o/r/actions/runs/77/job/702' },
      { __typename: 'CheckRun', name: 'old', status: 'COMPLETED', conclusion: 'CANCELLED', detailsUrl: 'https://github.com/o/r/actions/runs/76/job/600' },
      { __typename: 'CheckRun', name: 'external', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: 'https://ci.example/build/3' },
      { __typename: 'StatusContext', context: 'legacy', state: 'SUCCESS', targetUrl: 'https://ci.example/4' },
    ],
  }), null);
  assert.deepEqual(p.jobs, [
    { id: '701', run: '77', name: 'unit and CLI', result: 'passed', startedAt: '2026-12-05T10:00:00Z', completedAt: '2026-12-05T10:06:00Z' },
    { id: '702', run: '77', name: 'end-to-end', result: 'running', startedAt: '2026-12-05T10:00:00Z', completedAt: null },
    { id: '600', run: '76', name: 'old', result: 'cancelled', startedAt: null, completedAt: null },
  ]);
  assert.equal(p.checks, 'failing', 'what the checks say as a whole is as before');
});

test('CI says nothing where no job is the check\'s; the latest run is the one read; jobs that disagree, or a pass on another head, stand in for nothing', () => {
  const t = { number: 4, head: H, base: B, baseRef: 'main' };
  const job = (o: Partial<CiJob>): CiJob => ({ id: '1', run: '10', name: 'check', result: 'passed', startedAt: null, completedAt: null, ...o });
  assert.equal(ciSentence([], t), null);
  assert.equal(ciSentence([job({ checked: null })], t), null, 'a finished job of another workflow');
  assert.equal(ciSentence([job({})], t), null, 'a finished job gh would not give the annotations of');
  // An older run failed; the later run on the same head passed.
  const later = ciSentence([job({ id: '1', run: '9', result: 'failed', checked: { head: H, base: 'c'.repeat(40) } }), job({ id: '2', run: '10', checked: { head: H, base: B } })], t)!;
  assert.match(later, /^CI passed on it merged with main at b{12} \(run 10: check passed\), so it stands in/);
  const differ = ciSentence([job({ id: '1', checked: { head: H, base: B } }), job({ id: '2', name: 'e2e', checked: { head: H, base: 'c'.repeat(40) } })], t)!;
  assert.match(differ, /^CI: the jobs of run 10 say they checked different commits \(e2e: a{12} merged with c{12}\), so CI does not stand in/);
  const other = ciSentence([job({ checked: { head: 'd'.repeat(40), base: B } })], t)!;
  assert.match(other, /^CI passed on d{12} merged with main at b{12} \(run 10: check passed\), which is not the PR's head as polled, so it does not stand in/);
});
