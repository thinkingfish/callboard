// The merge line where CI runs the full check (src/mergeline.ts): three PRs
// approved in order, and what status, attention, the board, and callboard
// merge say of each as main, CI, and GitHub move. Moving one:
// test/cli-merge-moves.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { TmuxAdapter } from '../src/adapters/tmux.ts';
import { buildBoard } from '../src/board.ts';
import { openDb } from '../src/db.ts';
import { type Env } from './helpers.ts';
import { type Case, checkLine, draft, end, type Home, inDb, line, lint, mainMoves, own, parked, refused, runReady, stageOf, ticks } from './ci-retest-home.ts';

const cases: Case[] = [];
const onReady = (name: string, fn: (h: Home) => void | Promise<void>) => cases.push({ name, fn });

const adapter = { name: 'tmux', inspect: () => null, status: () => null, attachCommand: () => '', sessions: () => new Map() } as unknown as TmuxAdapter;
const boardOf = (e: Env) => {
  // Built in this process, whose home must be the test's own: the build reads the tick lock there.
  const home = process.env['CALLBOARD_HOME'];
  process.env['CALLBOARD_HOME'] = e.home;
  const db = openDb(join(e.home, 'callboard.db'));
  try {
    return buildBoard({ db, adapter, out: () => {} }, {}).tasks;
  } finally {
    db.close();
    if (home === undefined) delete process.env['CALLBOARD_HOME'];
    else process.env['CALLBOARD_HOME'] = home;
  }
};

onReady('status, the board, the converged item and callboard merge say the same of each PR, in the order of approval', (h) => {
  const { e } = h;
  ticks(e);
  assert.deepEqual(line(e), ['demo.1: merging next · ready to merge', 'demo.2: 2nd to merge', 'demo.3: 3rd to merge']);
  const said = ['merging next · ready to merge', '2nd to merge', '3rd to merge'];
  said.forEach((text, i) => {
    assert.match(stageOf(e, i + 1), new RegExp(`^${text}; review converged at round 1 `));
    assert.ok(e.cb('attention').includes(`converged (PR #${i + 1}: ${text}): `));
  });
  const tasks = boardOf(e);
  assert.deepEqual([1, 2, 3].map((n) => tasks.find((t) => t.id === `demo.${n}`)!).map((t) => [t.merge!.text, t.word]), said.map((s) => [s, 'to merge']));
});

onReady('a PR that conflicts keeps its place while the next one merges, and is next again once it does not', (h) => {
  const { e } = h;
  own(h, 1, { mergeable: 'CONFLICTING' });
  ticks(e);
  assert.deepEqual(line(e).slice(0, 2), ['demo.1: 1st in line, not ready · conflicts with main', 'demo.2: merging next · ready to merge']);
  own(h, 1);
  ticks(e);
  assert.equal(line(e)[0], 'demo.1: merging next · ready to merge');
});

onReady('when main moves, the next one waits for CI there; one whose check fails is held up', (h) => {
  const { e } = h;
  mainMoves(h);
  ticks(e);
  assert.equal(line(e)[0], 'demo.1: merging next · CI on current main');
  assert.doesNotMatch(checkLine(e, 1), /so it stands in/);
  end(h, 0, 'failed');
  ticks(e);
  assert.deepEqual(line(e).slice(0, 2), ['demo.1: 1st in line, not ready · a check fails', 'demo.2: merging next · CI on current main']);
});

onReady('a green PR is not ready to merge while a newer read of it, or a check besides CI, has not ended, and is held up by one that ended without a result', (h) => {
  const { e } = h;
  ticks(e);
  assert.equal(line(e)[0], 'demo.1: merging next · ready to merge');
  for (const unread of ["due_at = NULL", "poll_started_at = '2026-11-29T12:00:00Z'"]) {
    inDb(e, `UPDATE prs SET ${unread} WHERE number = 1`);
    assert.equal(line(e)[0], 'demo.1: merging next · GitHub is to be read again', unread);
    if (unread.startsWith('poll')) assert.match(checkLine(e, 1), /GitHub has not answered/);
    inDb(e, "UPDATE prs SET due_at = '2026-11-29T12:00:00Z', poll_started_at = NULL WHERE number = 1");
  }
  lint(h, 1, 'IN_PROGRESS', '');
  ticks(e);
  assert.match(checkLine(e, 1), /CI passed/);
  assert.equal(line(e)[0], 'demo.1: merging next · checks running');
  // Polled by a version that did not keep which check runs, until the next read says.
  inDb(e, 'UPDATE prs SET others_pending = NULL, fingerprint = NULL WHERE number = 1');
  assert.equal(line(e)[0], 'demo.1: merging next · checks running');
  lint(h, 1, 'COMPLETED', 'SUCCESS');
  ticks(e);
  assert.equal(line(e)[0], 'demo.1: merging next · ready to merge');
  lint(h, 1, 'COMPLETED', 'CANCELLED');
  ticks(e);
  assert.deepEqual(line(e).slice(0, 2), ['demo.1: 1st in line, not ready · a check ended without a result', 'demo.2: merging next · ready to merge']);
});

onReady('a job of CI\'s own run that was cancelled holds nothing up once a run asked for passed', (h) => {
  const { e } = h;
  own(h, 1, { ci: { run: 1, jobs: [{ id: 10, name: 'build', result: 'cancelled' }] } });
  draft(h, 2, 3);
  // Callboard asks for one itself, as nothing says how CI stands.
  ticks(e);
  end(h, h.gh.asked().length - 1);
  ticks(e);
  assert.match(checkLine(e, 1), /passed/);
  assert.equal(line(e)[0], 'demo.1: merging next · ready to merge');
});

onReady('GitHub refused a run for another task: a PR nobody has CI test is held up, one tested on this main is next, and a run on demand puts the first back', (h) => {
  const { e, gh } = h;
  const now = mainMoves(h);
  own(h, 2, { base: now, run: 12 });
  // The request that was refused is demo.3's.
  draft(h, 1, 3);
  ticks(e);
  inDb(e, `INSERT INTO ci_runs (request, task_id, repo, branch, head, base_ref, base, asked_by, asked_at, sent_at, outcome, why, ended_at)
    VALUES ('cb-x', 'demo.3', 'acme/demo', 'feat/three', '${h.heads[3]}', 'main', '${h.main}', 'callboard', '2026-11-29T12:00:00Z', '2026-11-29T12:00:00Z', 'refused', 'no workflow_dispatch', '2026-11-29T12:00:00Z')`);
  gh.set(1, { isDraft: false });
  ticks(e);
  assert.deepEqual(line(e).slice(0, 2), ['demo.1: 1st in line, not ready · GitHub refuses to start CI', 'demo.2: merging next · ready to merge']);
  e.cb('ci', 'run', 'demo.1');
  ticks(e);
  assert.equal(line(e)[0], 'demo.1: merging next · CI on current main');
});

onReady('a PR that merged or closed leaves the line, one reopened is back in its place, and a parked task is held up', (h) => {
  const { e, gh } = h;
  gh.set(2, { state: 'CLOSED' });
  ticks(e);
  assert.deepEqual(line(e), ['demo.1: merging next · ready to merge', 'demo.3: 2nd to merge']);
  assert.match(refused(e, 'merge', 'first', 'demo.2'), /PR #2 of demo\.2 is closed/);
  e.cb('pr', 'seen', 'demo.2');
  gh.set(2, { state: 'OPEN' });
  ticks(e);
  // A fork's PR has no place in it.
  inDb(e, "UPDATE prs SET head_repo = 'someone/demo' WHERE number = 3");
  assert.match(refused(e, 'merge', 'first', 'demo.3'), /PR #3 is from a fork/);
  assert.deepEqual(line(e), ['demo.1: merging next · ready to merge', 'demo.2: 2nd to merge']);
  inDb(e, "UPDATE prs SET head_repo = 'acme/demo' WHERE number = 3");
  parked(e, 'demo.1');
  assert.deepEqual(line(e), ['demo.1: 1st in line, not ready · its task is parked', 'demo.2: merging next · ready to merge', 'demo.3: 3rd to merge']);
  // Merged out of order: the others close up.
  gh.set(2, { state: 'MERGED', mergedAt: '2026-11-30T12:00:00Z', mergeCommit: { oid: h.main } });
  ticks(e);
  assert.deepEqual(line(e), ['demo.1: 1st in line, not ready · its task is parked', 'demo.3: merging next · ready to merge']);
});

onReady('a PR whose branch on GitHub someone else moved is held up once it was read, with delivery on or off', (h) => {
  const { e, gh } = h;
  ticks(e);
  gh.set(1, { headRefOid: h.heads[3]! });
  for (const delivery of ['on', 'off']) {
    e.cb('delivery', delivery, 'demo');
    ticks(e);
    assert.deepEqual(line(e).slice(0, 2), ['demo.1: 1st in line, not ready · its branch on GitHub is not at the reviewed commit', 'demo.2: merging next · ready to merge'], `delivery ${delivery}`);
  }
});

test('the merge line where CI runs the full check', (t) => runReady(t, cases));
