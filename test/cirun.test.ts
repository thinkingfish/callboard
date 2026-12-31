// The pure rules of a run of CI Callboard asked for (src/core/cirun.ts):
// what GitHub's answer says, which run is the request's, what counts as a
// pass, and what the Check line says of it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ActionsJob, Attempt, EndedRun, OwnRun } from '../src/core/ci.ts';
import { type AskedRun, askedOutcome, askedSentence, dispatchAnswer, ownIsLater, readAskedNotice, runTitled } from '../src/core/cirun.ts';

const [H, B, A, T, X] = ['a', 'b', 'c', 'd', 'e'].map((c) => c.repeat(40)) as [string, string, string, string, string];
const note = (message: string, o: Record<string, unknown> = {}) => ({ annotation_level: 'notice', title: 'callboard check', message, ...o });

test('the PR\'s own run is later than one asked for by its id, or by when a further attempt of it began', () => {
  const [before, sent, after] = ['2026-12-30T10:00:00Z', '2026-12-30T10:02:00Z', '2026-12-30T10:03:00Z'];
  const own = (run: string, o: Partial<OwnRun> = {}): OwnRun => ({ run, base: B, attempt: null, going: null, again: false, ...o });
  const later = (o: OwnRun, run: string | null = '102', attempt: Attempt | null = null) => ownIsLater(o, { run, at: sent, attempt });
  assert.equal(later(own('103', { attempt: { n: 1, at: before } })), true, 'a clock that differs changes nothing');
  assert.equal(later(own('99')), false, 'ids are numbers, not text');
  assert.equal(later(own('101', { attempt: { n: 1, at: after } })), false);
  assert.equal(later(own('101', { going: after })), false, 'a job of its first attempt waited for a runner');
  assert.equal(later(own('101', { attempt: { n: 2, at: after } })), true);
  assert.equal(later(own('101', { attempt: { n: 2, at: before } })), false);
  assert.equal(later(own('101', { going: after, again: true })), true);
  // The run asked for was started again: its attempt counts too, whichever id is larger.
  const [third, fourth] = ['2026-12-30T10:06:00Z', '2026-12-30T10:09:00Z'];
  assert.equal(later(own('101', { attempt: { n: 2, at: after } }), '102', { n: 2, at: third }), false, 'both again, the asked one last');
  assert.equal(later(own('101', { attempt: { n: 2, at: fourth } }), '102', { n: 2, at: third }), true);
  assert.equal(later(own('103', { attempt: { n: 1, at: after } }), '102', { n: 2, at: third }), false, 'a larger id, but begun before');
  assert.equal(later(own('103', { attempt: { n: 1, at: fourth } }), '102', { n: 2, at: third }), true);
  assert.equal(later(own('103'), '102', { n: 2, at: third }), true, 'a newer run none of whose jobs started yet');
  assert.equal(later(own('103', { attempt: { n: 1, at: before } }), '102', { n: 1, at: after }), true, 'neither again: the ids');
  // The request's run is not known: only the times are left.
  assert.equal(later(own('101', { attempt: { n: 1, at: after } }), null), true);
  assert.equal(later(own('101', { attempt: { n: 1, at: before } }), null), false);
  assert.equal(later(own('101'), null), false, 'nor when its own run began');
});

test('a notice names the head, the base, and, for a stacked run, the commit before it and the tree that gave', () => {
  assert.deepEqual(readAskedNotice([note(`head ${H} merged with base ${B}`)]), { head: H, base: B, after: null, tree: null });
  assert.deepEqual(readAskedNotice([{ x: 1 }, note(`head ${H} merged with base ${B} after ${A} giving tree ${T}\n`)]), { head: H, base: B, after: A, tree: T });
  for (const bad of [[note(`head ${H} merged with base ${B} after ${A}`)], [note(`head ${H} merged with base ${B}`, { title: 'other' })], [note(`head ${H} merged with base ${B}`, { annotation_level: 'warning' })], [], null, 'x']) assert.equal(readAskedNotice(bad), null);
});

test('GitHub\'s answer to a request is its run, a refusal, or none, which leaves the run to be looked for', () => {
  const said = (o: Partial<{ how: 'exited' | 'limit' | 'gone'; code: number | null; out: string; err: string }>) => dispatchAnswer({ how: 'exited', code: 0, out: '', err: '', ...o });
  assert.deepEqual(said({ out: '{"workflow_run_id":9501,"run_url":"u","html_url":"h"}' }), { kind: 'run', run: '9501' });
  assert.deepEqual(said({ code: 1, err: "gh: Workflow does not have 'workflow_dispatch' trigger (HTTP 422)\n" }), { kind: 'refused', why: "gh: Workflow does not have 'workflow_dispatch' trigger (HTTP 422)" });
  assert.equal(said({ code: 1, err: 'gh: Not Found (HTTP 404)' }).kind, 'refused');
  assert.equal(said({ code: 1, err: 'gh: API rate limit exceeded (HTTP 403)' }).kind, 'refused');
  assert.equal(said({ code: 127, err: 'sh: gh: not found' }).kind, 'refused', 'nothing was sent');
  assert.equal(said({ code: 4, err: 'To get started with GitHub CLI, please run:  gh auth login' }).kind, 'refused', 'gh is not logged in');
  for (const o of [{ out: '' }, { out: 'not JSON' }, { out: '{"workflow_run_id":"9501; rm"}' }, { out: 'null' }, { code: 1, err: 'gh: Server Error (HTTP 502)' }, { code: 1, err: 'gh: Timeout (HTTP 408)' }, { code: 1, err: 'error connecting to api.github.com' }, { how: 'limit' as const, code: null }, { how: 'gone' as const, code: null }]) {
    assert.deepEqual(said(o), { kind: 'lost' }, JSON.stringify(o));
  }
});

test('only the run whose title holds the request\'s own ID is the request\'s', () => {
  const runs = [{ total_count: 3, workflow_runs: [
    { id: 3, event: 'workflow_dispatch', display_title: 'check asked for by Callboard (cb-2222)' },
    { id: 2, event: 'pull_request', display_title: 'Explain cb-1111' },
    { id: 1, event: 'workflow_dispatch', display_title: 'check asked for by Callboard (cb-1111)' },
  ] }];
  assert.equal(runTitled(runs, 'cb-1111'), '1');
  assert.equal(runTitled(runs, 'cb-2222'), '3');
  assert.equal(runTitled(runs, 'cb-111'), null, 'a part of an ID is another ID');
  assert.throws(() => runTitled({ message: 'odd' }, 'cb-1111'), /no list of runs/, 'an answer that lists nothing is no word that there is none');
  const short = [{ ...runs[0]!, total_count: 4 }];
  assert.equal(runTitled(short, 'cb-1111'), '1');
  assert.throws(() => runTitled(short, 'cb-3333'), /3 of 4 runs/, 'nor is a list that is not whole');
});

const job = (o: Partial<ActionsJob> = {}): ActionsJob => ({ id: '1', run: '9', name: 'tests (part 1 of 2)', workflow: 'check', result: 'passed', startedAt: null, completedAt: null, ...o });
const two = (a: Partial<ActionsJob> = {}, b: Partial<ActionsJob> = {}) => [job(a), job({ id: '2', name: 'tests (part 2 of 2)', ...b })];
const asked = { head: H, base: B, after: null as string | null };
const plain = { head: H, base: B, after: null, tree: null };
const stacked = { head: H, base: B, after: A, tree: T };
const outcome = (e: Partial<EndedRun>, notes: (typeof plain | typeof stacked | null)[], want = asked) =>
  askedOutcome({ conclusion: 'success', jobs: two(), ...e }, new Map((e.jobs ?? two()).map((j, i) => [j.id, notes[i] ?? null])), want);

test('a run passed only when it ended in success, every part of it passed, and every job names the head, the base, and the commit before it asked for', () => {
  assert.deepEqual(outcome({}, [plain, plain]), { outcome: 'passed', why: null, tree: null });
  assert.deepEqual(outcome({}, [stacked, stacked], { ...asked, after: A }), { outcome: 'passed', why: null, tree: T });
  const bad = (o: ReturnType<typeof outcome>, why: RegExp) => {
    assert.equal(o.outcome, 'unreadable');
    assert.match(o.why!, why);
  };
  bad(outcome({}, [plain, null]), /^passed, but tests \(part 2 of 2\) names no commits it checked$/);
  bad(outcome({}, [plain, { ...plain, head: X }]), /^checked other commits than those asked for \(tests \(part 2 of 2\)\)$/);
  bad(outcome({}, [{ ...plain, base: X }, { ...plain, base: X }]), /^checked other commits/);
  bad(outcome({}, [stacked, stacked]), /^checked other commits/);
  bad(outcome({}, [plain, plain], { ...asked, after: A }), /^checked other commits/);
  bad(outcome({}, [{ ...stacked, after: X }, { ...stacked, after: X }], { ...asked, after: A }), /^checked other commits/);
  bad(outcome({}, [stacked, { ...stacked, tree: X }], { ...asked, after: A }), /^passed, but its jobs name different trees$/);
  bad(outcome({ jobs: [job()] }, [plain]), /^passed, but no job of it is part 2 of 2$/);
  bad(outcome({ jobs: two({}, { result: 'skipped' }) }, [plain, plain]), /^ended in success, but tests \(part 2 of 2\) ended skipped$/);
  bad(outcome({ ambiguous: 'build' }, [plain, plain]), /^was run again in part/);
  bad(outcome({ conclusion: 'neutral' }, [plain, plain]), /^ended neutral$/);
});

test('a run that failed is failed though it names no commits, as when its merge conflicts, but not when it names others; a cancelled one is cancelled', () => {
  const failed = two({ result: 'failed' }, { result: 'failed' });
  assert.equal(outcome({ conclusion: 'failure', jobs: failed }, [null, null]).outcome, 'failed');
  assert.equal(outcome({ conclusion: 'failure', jobs: two({}, { result: 'failed' }) }, [plain, plain]).outcome, 'failed');
  assert.equal(outcome({ conclusion: 'failure', jobs: two({}, { result: 'failed' }) }, [{ ...plain, base: X }, null]).outcome, 'unreadable');
  assert.equal(outcome({ conclusion: 'cancelled', jobs: two({}, { result: 'cancelled' }) }, [plain, null]).outcome, 'cancelled');
  assert.equal(outcome({ conclusion: 'cancelled', jobs: two({ result: 'failed' }, { result: 'cancelled' }) }, [plain, null]).outcome, 'cancelled', 'cancelled before it could say more');
});

test('the Check line says how the run asked for stands, and only a pass that is not stacked stands in', () => {
  const t = { number: 4, repo: 'acme/demo', head: H, base: B, baseRef: 'main' };
  const r: AskedRun = { task: 'demo.1', run: '9', outcome: null, why: null, after: null, afterTask: null, afterPr: null, askedAt: '2026-12-30T10:00:00Z', sentAt: '2026-12-30T10:00:05Z', error: null, jobs: two({ startedAt: '2026-12-30T10:01:00Z', completedAt: '2026-12-30T10:04:00Z' }) };
  const say = (o: Partial<AskedRun>) => askedSentence({ ...r, ...o }, t);
  assert.equal(say({ outcome: 'passed' }), 'CI passed on it merged with main at bbbbbbbbbbbb (run 9, asked for at 2026-12-30T10:00:00Z: tests (part 1 of 2) passed in 3m 00s, tests (part 2 of 2) passed), so it stands in for the check before merging if both still hold when you merge: ' +
    `gh pr view 4 --json headRefOid,baseRefName must show headRefOid ${H} and baseRefName main, and gh api repos/acme/demo/git/ref/heads/main --jq .object.sha must show ${B}.`);
  assert.equal(say({ run: null, sentAt: null, jobs: [] }), 'CI is to run on it merged with main at bbbbbbbbbbbb, as asked for at 2026-12-30T10:00:00Z; Callboard has not sent the request yet.');
  assert.match(say({ run: null, jobs: [] }), /; Callboard is finding out which run GitHub gave it\.$/);
  assert.match(say({ jobs: [] }), /^CI is running on it merged with main at b{12} \(run 9, asked for at 2026-12-30T10:00:00Z\)\.$/);
  assert.match(say({ jobs: [], error: 'gh: Server Error' }), /gh cannot read it: gh: Server Error/);
  assert.match(say({ outcome: 'failed', jobs: two({ result: 'failed' }) }), /^CI failed on it merged with main at b{12} \(run 9, .*part 1 of 2\) failed.*\); gh run view 9 --repo acme\/demo --log-failed shows why\.$/);
  for (const o of ['cancelled', 'lost', 'unreadable'] as const) {
    assert.match(say({ outcome: o, why: 'ended so' }), /^The run of CI asked for at 2026-12-30T10:00:00Z on it merged with main at b{12} \(run 9.*\) ended so, so it does not stand in for the check before merging; to ask again: callboard ci run demo\.1\.$/);
  }
  assert.match(say({ outcome: 'refused', run: null, why: 'gh: Not Found (HTTP 404)' }), /^GitHub refused to start the run of CI asked for at 2026-12-30T10:00:00Z: gh: Not Found \(HTTP 404\)\.$/);
  const s = say({ outcome: 'passed', after: A, afterTask: 'demo.2', afterPr: 2 });
  assert.match(s, /^CI passed on it merged with main at b{12} after PR #2's c{12} \(run 9, .*\), which does not stand in for the check before merging\.$/);
  // Once the base is what the run merged first, its pass is one on the base.
  const m = say({ outcome: 'passed', after: A, afterTask: 'demo.2', afterPr: 2, matches: true });
  assert.match(m, /^CI passed on it merged with main at b{12} \(run 9, asked for at 2026-12-30T10:00:00Z, which tested it after PR #2's c{12} before that merged: .*\), so it stands in for the check before merging/);
  assert.match(say({ outcome: 'failed', after: A, afterTask: 'demo.2', afterPr: 2 }), /^CI failed on it merged with main at b{12} after PR #2's c{12} \(/);
  for (const o of ['failed', 'cancelled', 'lost', 'unreadable', 'refused', null] as const) assert.doesNotMatch(say({ outcome: o }), /so it stands in/);
});
