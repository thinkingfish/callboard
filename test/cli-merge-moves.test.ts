// Moving a PR to the front of the merge line (callboard merge first), who may,
// and what follows the line: CI's retests and an auto-merge run. Also where no
// line is shown, and what one workspace sees of another's PRs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { TmuxAdapter } from '../src/adapters/tmux.ts';
import { actFor, begin } from '../src/cli/common.ts';
import { mergeCmd } from '../src/cli/merging.ts';
import { openDb } from '../src/db.ts';
import { type Acting, checkDelegated } from '../src/delegate.ts';
import type { Ctx } from '../src/engine.ts';
import { rows } from './helpers.ts';
import { asked, BRANCH, type Case, end, type Home, inDb, line, lint, mainMoves, on, refused, runReady, stageOf, ticks } from './ci-retest-home.ts';

/** Runs callboard merge here for a delegate its gate let through before; what it says as it exits with 2. */
function letThrough(c: Ctx, gate: Acting, argv: string[]): string {
  const { exit } = process;
  const { write } = process.stderr;
  const session = process.env['CALLBOARD_PARTICIPANT'];
  let said = '';
  delete process.env['CALLBOARD_PARTICIPANT'];
  process.stderr.write = ((s: string) => { said += s; return true; }) as typeof process.stderr.write;
  process.exit = ((code: number) => { throw new Error(`exit ${code}`); }) as typeof process.exit;
  try {
    begin({});
    actFor(gate);
    assert.throws(() => mergeCmd(c, argv), /^Error: exit 2$/);
  } finally {
    begin({});
    process.exit = exit;
    process.stderr.write = write;
    if (session !== undefined) process.env['CALLBOARD_PARTICIPANT'] = session;
  }
  return said;
}

const cases: Case[] = [];
const onReady = (name: string, fn: (h: Home) => void | Promise<void>) => cases.push({ name, fn });

onReady('a PR moved to the front merges next, CI tests the others after it, and the log says who moved it', (h) => {
  const { e, gh, main, heads } = h;
  ticks(e);
  assert.deepEqual(asked(gh), [on('two', main, heads[1])]);
  const said = e.cb('merge', 'first', 'demo.3');
  assert.match(said, /^Moved PR #3 \(demo\.3\) to the front of the merge line for main of acme\/demo\. The line is now:\n {2}1\. PR #3 \(demo\.3\) .* {2}merging next · ready to merge\n {2}2\. PR #1 \(demo\.1\) .* {2}2nd to merge\n {2}3\. PR #2 \(demo\.2\) .* {2}3rd to merge\n?$/);
  assert.match(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'merge-first'")[0]!.detail, /^PR #3 \(demo\.3\) moved to the front of .*, past 2 PRs by the developer$/);
  ticks(e);
  assert.deepEqual(asked(gh).slice(1), [on('one', main, heads[3]).replace('one', 'demo')]);
  assert.match(e.cb('merge', 'first', 'demo.3'), /is at the front of .* already\. The line is:/);
});

onReady('before the approval, and with merge.order none, nothing of the line is said, and a move is refused with the reason', (h) => {
  const { e } = h;
  ticks(e);
  e.cb('pref', 'set', '--repo', e.repo, 'merge.order', 'none');
  assert.match(e.cb('merge'), /^No PR is in a merge line\./);
  assert.match(stageOf(e, 2), /^review converged at round 1 /);
  assert.match(e.cb('attention'), /converged: codex|converged: \S+ converged at round 1/);
  assert.match(refused(e, 'merge', 'first', 'demo.2'), /follow no order of Callboard's \(merge\.order none/);
  e.cb('pref', 'unset', '--repo', e.repo, 'merge.order');
  inDb(e, "UPDATE draft_prs SET approved_at = NULL WHERE number = 2");
  assert.match(stageOf(e, 2), /^review converged at round 1 /);
  assert.match(refused(e, 'merge', 'first', 'demo.2'), /the title and body of PR #2 are not approved/);
  assert.deepEqual(line(e), ['demo.1: merging next · ready to merge', 'demo.3: 2nd to merge']);
  assert.match(refused(e, 'merge', 'demo.1'), /Callboard does not merge the PR/);
});

onReady('a delegate moves a PR only past those it covers, and never past one the developer moved', (h) => {
  const { e } = h;
  ticks(e);
  assert.match(refused(e, 'merge', 'first', 'demo.3', '--as', 'lead'), /holds no converged delegation for demo\.3/);
  e.cb('delegate', 'add', 'lead', '--what', 'converged', '--initiative', 'demo');
  assert.match(e.cb('merge', 'first', 'demo.3', '--as', 'lead'), /^Moved PR #3/);
  assert.match(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'merge-first'")[0]!.detail, /by lead under delegation \(converged\)$/);
  assert.match(e.cb('delegated'), /waits on its turn to merge: 2nd to merge, [^\n]*\n[^\n]*\(PR #1: 2nd to merge\)/);
  e.cb('merge', 'first', 'demo.2');
  assert.match(refused(e, 'merge', 'first', 'demo.3', '--as', 'lead'), /would pass the PR of demo\.2, which the developer moved to the front/);
  // A delegate that moves it there again does not clear whose it was.
  e.cb('merge', 'first', 'demo.2', '--as', 'lead');
  refused(e, 'merge', 'first', 'demo.3', '--as', 'lead');
  assert.match(e.cb('merge', 'first', 'demo.3'), /^Moved PR #3/);
});

onReady('a delegate\'s move is judged again when it is written: a move of the developer\'s, or of a PR it does not cover, since its command was let through refuses it', (h) => {
  const { e } = h;
  e.cb('initiative', 'add', 'mine', '--workspace', 'acme', '--name', 'Mine', '--repo', e.repo);
  e.cb('delegate', 'add', 'lead', '--what', 'converged', '--initiative', 'demo');
  for (const [name, between, why] of [
    ['one the developer wants first, where it is already', () => e.cb('merge', 'first', 'demo.1'), /would pass the PR of demo\.1, which the developer moved to the front/],
    ['one it does not cover', () => { inDb(e, "UPDATE tasks SET initiative_id = 'mine' WHERE id = 'demo.3'"); e.cb('merge', 'first', 'demo.3'); }, /would move or pass the PR of demo\.3, for which lead holds no converged delegation/],
  ] as const) {
    inDb(e, 'UPDATE tasks SET merge_place = NULL, merge_place_by = NULL');
    const db = openDb(join(e.home, 'callboard.db'));
    try {
      const c = { db, adapter: {} as TmuxAdapter, out: () => {} };
      const gate = checkDelegated(c, ['merge', 'first', 'demo.2'], 'lead');
      assert.ok('agent' in gate, name);
      between();
      const then = line(e);
      assert.match(letThrough(c, gate, ['first', 'demo.2']), why, name);
      assert.deepEqual(line(e), then, name);
    } finally {
      db.close();
    }
  }
  assert.equal(rows(e, "SELECT 1 FROM events WHERE kind IN ('merge-first', 'delegated') AND detail LIKE '%by lead%'").length, 0);
});

onReady('a PR whose approval lapsed is in no order but its own: a delegate cannot pass another by moving the one it pulled ahead, and CI tests in the order shown', (h) => {
  const { e, gh, main, heads } = h;
  ticks(e);
  const before = asked(gh).length;
  // demo.1, approved first, builds on demo.3, and its approval lapsed before its text was on the PR.
  inDb(e, `INSERT INTO task_after (task_id, after, at) VALUES ('demo.1', 'demo.3', '2026-11-29T12:00:00Z');
    UPDATE questions SET status = 'withdrawn', lapsed_doc = approved_doc, approved_doc = NULL WHERE task_id = 'demo.1' AND kind = 'pr-body'`);
  assert.deepEqual(line(e), ['demo.2: merging next · ready to merge', 'demo.3: 2nd to merge']);
  e.cb('initiative', 'add', 'mine', '--workspace', 'acme', '--name', 'Mine', '--repo', e.repo);
  inDb(e, "UPDATE tasks SET initiative_id = 'mine' WHERE id = 'demo.3'");
  e.cb('delegate', 'add', 'lead', '--what', 'converged', '--initiative', 'mine');
  assert.match(refused(e, 'merge', 'first', 'demo.3', '--as', 'lead'), /would move or pass the PR of demo\.2/);
  assert.deepEqual(line(e).map((l) => l.split(':')[0]), ['demo.2', 'demo.3']);
  ticks(e);
  assert.deepEqual(asked(gh).slice(before), [on('three', main, heads[2])]);
  // Nor may it pass one that is out of the line for now and keeps its place.
  inDb(e, "DELETE FROM task_after; UPDATE tasks SET initiative_id = 'mine' WHERE id = 'demo.2'");
  assert.match(refused(e, 'merge', 'first', 'demo.3', '--as', 'lead'), /would move or pass the PR of demo\.1/);
});

onReady('a PR moved to the front while another is closed stays ahead of it once that one is open again', (h) => {
  const { e, gh } = h;
  e.cb('merge', 'first', 'demo.1');
  gh.set(1, { state: 'CLOSED' });
  ticks(e);
  e.cb('merge', 'first', 'demo.3');
  gh.set(1, { state: 'OPEN' });
  e.cb('pr', 'seen', 'demo.1');
  ticks(e);
  assert.deepEqual(line(e).map((l) => l.split(':')[0]), ['demo.3', 'demo.1', 'demo.2']);
});

onReady('CI tests the next PR after the first that nobody has to act on, and still tests the one held up by itself', (h) => {
  const { e, gh, heads } = h;
  gh.set(1, { reviewDecision: 'CHANGES_REQUESTED' });
  ticks(e);
  assert.match(line(e)[0]!, /^demo\.1: 1st in line, not ready · changes requested on GitHub$/);
  assert.deepEqual(asked(gh), [on('three', h.main, heads[2])]);
  const now = mainMoves(h);
  for (let i = 0; i < asked(gh).length && i < 6; i++) { end(h, i); ticks(e); }
  assert.ok(asked(gh).includes(on('demo', now)), asked(gh).join(', '));
  assert.ok(!asked(gh).some((a) => a.includes(`after ${heads[1]!.slice(0, 7)}`)), asked(gh).join(', '));
});

onReady('two workspaces share the line: a place counts every PR, a scoped view names none of the other\'s, and a delegate does not pass one', (h) => {
  const { e } = h;
  ticks(e);
  e.cb('workspace', 'set', 'other', '--fake', e.profile('other'));
  e.cb('initiative', 'add', 'hidden', '--workspace', 'other', '--name', 'Hidden', '--repo', e.repo);
  inDb(e, "UPDATE tasks SET initiative_id = 'hidden' WHERE id = 'demo.1'");
  e.cb('delegate', 'add', 'lead', '--what', 'converged', '--initiative', 'demo');
  const scoped = e.cb('merge', '--workspace', 'acme');
  assert.doesNotMatch(scoped, /demo\.1|#1\b/);
  assert.deepEqual(line(e, '--workspace', 'acme'), ['1: a PR of another workspace', 'demo.2: 2nd to merge', 'demo.3: 3rd to merge']);
  const no = refused(e, 'merge', 'first', 'demo.2', '--as', 'lead');
  assert.match(no, /holds no converged delegation/);
  // A session of demo.2's: its own workspace's view, whether or not it asks for it, and no move.
  const env = { CALLBOARD_PARTICIPANT: 'demo.2.author', CALLBOARD_TASK: 'demo.2', CALLBOARD_LAUNCH: '1' };
  const own = e.cbRaw(env, 'merge');
  assert.equal(own.status, 0, own.out);
  assert.doesNotMatch(own.out, /demo\.1|#1\b/);
  const theirs = e.cbRaw(env, 'merge', '--workspace', 'other');
  assert.notEqual(theirs.status, 0);
  assert.doesNotMatch(theirs.out, /demo\.1|#1\b/);
  assert.match(e.cbRaw(env, 'merge', 'first', 'demo.2').out, /this is the developer's action/);
  inDb(e, "INSERT INTO task_after (task_id, after, at) VALUES ('demo.3', 'demo.1', '2026-11-29T12:00:00Z')");
  assert.equal(line(e, '--workspace', 'acme').at(-1), 'demo.3: behind a PR of another workspace · stacked on it');
  assert.equal(line(e).at(-1), 'demo.3: behind #1 · stacked on it');
});

/** Makes the tasks runs of an auto-merge schedule. */
function autoMerge(h: Home, ...tasks: string[]): void {
  const { e } = h;
  const brief = join(e.dir, 'brief.md');
  writeFileSync(brief, 'Do it.\n');
  e.cb('schedule', 'add', 'auto', '--initiative', 'demo', '--every', 'day', '--after', '06:00', '--brief-file', brief, '--template', 'fakepair', '--pr', 'auto-merge');
  tasks.forEach((task, i) => inDb(e, `INSERT INTO schedule_runs (schedule_id, due_at, since, until, task_id, status, at) SELECT id, '2026-11-2${9 - i}T12:00:00Z', '2026-11-2${8 - i}T12:00:00Z', '2026-11-2${9 - i}T12:00:00Z', '${task}', 'queued', '2026-11-29T12:00:00Z' FROM schedules`));
}

onReady('Callboard merges an auto-merge run\'s PR only once it is the one that merges next', (h) => {
  const { e, gh } = h;
  autoMerge(h, 'demo.2');
  const merges = () => gh.calls().filter((c) => c.startsWith('pr merge'));
  ticks(e);
  assert.deepEqual(merges(), []);
  assert.match(e.cb('status'), /PR #2 is not the one that merges next: 2nd to merge .*callboard merge first demo\.2/);
  e.cb('merge', 'first', 'demo.2');
  // Next in line, it merges only once the line says it is ready.
  for (const [status, conclusion, said] of [['IN_PROGRESS', '', /^demo\.2: merging next · checks running$/], ['COMPLETED', 'CANCELLED', /^demo\.2: 1st in line, not ready · a check ended without a result$/]] as const) {
    lint(h, 2, status, conclusion);
    ticks(e);
    assert.match(line(e)[0]!, said);
    assert.deepEqual(merges(), []);
  }
  lint(h, 2, 'COMPLETED', 'SUCCESS');
  ticks(e);
  assert.equal(merges().length, 1);
  assert.match(merges()[0]!, /pull\/2 /);
});

onReady('a PR that GitHub did not let Callboard merge is held up, and the next scheduled one merges', (h) => {
  const { e, gh } = h;
  autoMerge(h, 'demo.1', 'demo.2');
  const merges = () => gh.calls().filter((c) => c.startsWith('pr merge')).map((c) => /pull\/\d+/.exec(c)![0]);
  gh.failMerge('GraphQL: Merging is blocked by a rule (mergePullRequest)');
  ticks(e, 1);
  assert.deepEqual(merges(), ['pull/1']);
  gh.failMerge(null);
  ticks(e);
  // Read again since, it is green still.
  assert.equal(rows(e, "SELECT 1 FROM prs WHERE number = 1 AND state = 'OPEN' AND mergeable = 'MERGEABLE' AND checks = 'passing' AND due_at IS NOT NULL AND poll_started_at IS NULL").length, 1);
  assert.equal(line(e)[0], 'demo.1: 1st in line, not ready · Callboard tried to merge it and failed');
  assert.deepEqual(merges(), ['pull/1', 'pull/2']);
});

onReady('a PR recorded by hand in place of the one pushed to stays next while its reviewed commit is pushed to it, with delivery on or off', async (h) => {
  const { e, gh } = h;
  ticks(e);
  // The branch is back at main on GitHub, where a new PR is opened from it. What is pushed there waits at a gate.
  e.git('push', '-qf', 'origin', `${h.main}:refs/heads/${BRANCH[1]}`);
  const hook = join(e.git('remote', 'get-url', 'origin'), 'hooks', 'pre-receive');
  const gate = join(e.dir, 'push-gate');
  mkdirSync(dirname(hook), { recursive: true });
  writeFileSync(hook, `#!/bin/sh\nwhile [ ! -e '${gate}' ]; do sleep 0.05; done\n`, { mode: 0o755 });
  const wait = e.env['CALLBOARD_GITHUB_WAIT_MS'];
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '300';
  try {
    const was = gh.view(1);
    gh.pr(4, { head: `@github:${BRANCH[1]}`, headRef: BRANCH[1], checks: 'passing', mergeable: 'MERGEABLE' });
    gh.set(4, { title: was.title, body: was.body, isDraft: false });
    e.cb('delivery', 'off', 'demo');
    e.cb('pr', '--task', 'demo.1', '--url', 'https://github.com/acme/demo/pull/4');
    await e.tickUntil('the push under way', () => rows(e, "SELECT 1 FROM github_calls WHERE task_id = 'demo.1' AND step = 'push'").length === 1);
    assert.equal(rows(e, "SELECT 1 FROM prs WHERE number = 4 AND polled_at IS NOT NULL AND head_oid = '" + h.main + "'").length, 1);
    for (const delivery of ['off', 'on']) {
      e.cb('delivery', delivery, 'demo');
      assert.deepEqual(line(e).slice(0, 2), ['demo.1: merging next · its latest commit is to be pushed', 'demo.2: 2nd to merge'], `delivery ${delivery}`);
    }
    autoMerge(h, 'demo.2');
    ticks(e);
    writeFileSync(gate, '');
    await e.tickUntil('the push', () => rows(e, "SELECT 1 FROM prs WHERE number = 4 AND head_oid = '" + h.heads[1] + "'").length === 1);
    assert.match(line(e)[0]!, /^demo\.1: merging next/);
    assert.deepEqual(gh.calls().filter((c) => c.startsWith('pr merge')), []);
  } finally {
    writeFileSync(gate, '');
    rmSync(hook);
    if (wait === undefined) delete e.env['CALLBOARD_GITHUB_WAIT_MS'];
    else e.env['CALLBOARD_GITHUB_WAIT_MS'] = wait;
  }
});

test('moving a PR in the merge line', (t) => runReady(t, cases));
