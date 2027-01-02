// Moving a PR to the front of the merge line (callboard merge first), who may,
// and what follows the line: CI's retests and an auto-merge run. Also where no
// line is shown, and what one workspace sees of another's PRs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { rows } from './helpers.ts';
import { asked, type Case, type Home, inDb, line, on, refused, runReady, stageOf, ticks } from './ci-retest-home.ts';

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

onReady('Callboard merges an auto-merge run\'s PR only once it is the one that merges next', (h) => {
  const { e, gh } = h;
  const brief = join(e.dir, 'brief.md');
  writeFileSync(brief, 'Do it.\n');
  e.cb('schedule', 'add', 'auto', '--initiative', 'demo', '--every', 'day', '--after', '06:00', '--brief-file', brief, '--template', 'fakepair', '--pr', 'auto-merge');
  inDb(e, "INSERT INTO schedule_runs (schedule_id, due_at, since, until, task_id, status, at) SELECT id, '2026-11-29T12:00:00Z', '2026-11-28T12:00:00Z', '2026-11-29T12:00:00Z', 'demo.2', 'queued', '2026-11-29T12:00:00Z' FROM schedules");
  const merges = () => gh.calls().filter((c) => c.startsWith('pr merge'));
  ticks(e);
  assert.deepEqual(merges(), []);
  assert.match(e.cb('status'), /PR #2 is not the one that merges next: 2nd to merge .*callboard merge first demo\.2/);
  e.cb('merge', 'first', 'demo.2');
  ticks(e);
  assert.equal(merges().length, 1);
  assert.match(merges()[0]!, /pull\/2 /);
});

test('moving a PR in the merge line', (t) => runReady(t, cases));
