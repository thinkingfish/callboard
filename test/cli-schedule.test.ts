// Recurring tasks through the CLI, with no session: a schedule queues a task
// from its brief at each due time, with its window filled in; a due time
// that comes while the last run's task is open is skipped (twice in a row is
// an attention item); a due time missed while nothing ran runs once, or each
// in turn with --catch-up all; a paused or removed schedule queues nothing; a
// run that fails leaves its window to the next; a run that could not be
// queued is an attention item; two schedules of one workspace run apart; and
// an auto-merge run's PR is merged by Callboard, bound to the head it checked.
// The time is the test clock, advanced to each due time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { advance, clockNow, fakeGh, rows, setup, type Env } from './helpers.ts';
import { dueAfter, dueDate, parseCadence } from '../src/core/schedule.ts';

const DAY = 24 * 3600_000;
const DAILY = parseCadence({ every: 'day', after: '06:00', tz: 'UTC' });

/** A workspace and an initiative with a fake solo template, and a brief file using every placeholder. */
function workspace(e: Env): string {
  e.cb('workspace', 'set', 'acme', '--fake', e.profile('acme'));
  e.cb('initiative', 'add', 'ops', '--workspace', 'acme', '--name', 'Maintenance', '--goal', 'Routine upkeep', '--repo', e.repo, '--delivery', 'on');
  e.cb('template', 'set', 'fakesolo', '--worker', 'fake');
  const brief = join(e.dir, 'brief.md');
  writeFileSync(brief, 'Summarize what changed from {{since}} to {{until}}.\nLast time: {{previous}}\n');
  return brief;
}

/** Moves the clock just past the next due time of the cadence, and returns that due time. */
function toNextDue(e: Env, cad = DAILY): number {
  const due = dueAfter(cad, clockNow(e));
  advance(e, due - clockNow(e) + 1000);
  return due;
}

interface Run { due_at: string; since: string; until: string; status: string; task_id: string | null; missed: number; reason: string | null }
const runsOf = (e: Env, name: string) => rows<Run>(e, 'SELECT r.* FROM schedule_runs r JOIN schedules s ON s.id = r.schedule_id WHERE s.name = ? ORDER BY r.due_at, r.id', name);
const task = (e: Env, id: string) => rows<{ title: string; name: string; branch: string; brief: string; origin: string; template: string; closed_at: string | null }>(e, 'SELECT * FROM tasks WHERE id = ?', id)[0]!;

test('a due time queues a planned, [ready] task named for its date; the next one, while it is open, is skipped, and two skips in a row reach attention; a failed run leaves its window to the next', (t) => {
  const e = setup(t);
  const brief = workspace(e);
  const added = e.cb('schedule', 'add', 'daily-notes', '--initiative', 'ops', '--every', 'day', '--after', '06:00', '--brief-file', brief, '--template', 'fakesolo', '--title', 'Tidy the notes');
  assert.match(added, /^schedule daily-notes \(S1\) added in ops, workspace acme: every day after 06:00 UTC$/m);
  assert.match(added, /each run is a fakesolo task in .*, on a branch daily-notes-<due date>, \[ready\] for you to start; its PR: review/);
  const since = rows<{ since: string }>(e, 'SELECT since FROM schedules')[0]!.since;
  e.cb('tick');
  assert.equal(runsOf(e, 'daily-notes').length, 0, 'nothing is due before the first due time');

  const due1 = toNextDue(e);
  e.cb('tick');
  e.cb('tick');
  let runs = runsOf(e, 'daily-notes');
  assert.equal(runs.length, 1, 'one run per due time, however many passes see it');
  const first = runs[0]!.task_id!;
  const date1 = dueDate(due1, 'UTC');
  const t1 = task(e, first);
  assert.equal(t1.title, `Tidy the notes (due ${date1})`);
  assert.equal(t1.name, `daily-notes ${date1.slice(5)}`);
  assert.equal(t1.branch, `daily-notes-${date1}`);
  assert.equal(t1.origin, 'schedule daily-notes');
  assert.equal(t1.brief, `Summarize what changed from ${since} to ${new Date(due1).toISOString()}.\nLast time: none: no earlier run of this schedule has succeeded\n`);
  assert.equal(rows(e, "SELECT 1 FROM participants WHERE task_id = ? AND role = 'worker' AND status = 'planned'", first).length, 1, 'planned from the template');
  let att = e.cb('attention');
  assert.match(att, new RegExp(`\\[ready\\] Maintenance · ${first.replace('.', '\\.')}`));
  assert.match(att, new RegExp(`Task ${first.replace('.', '\\.')} "Tidy the notes \\(due ${date1}\\)" can start now: schedule daily-notes queued it at its due time\\. It is planned, not started; the schedule leaves starting it to you\\.\\n {3}→ callboard start ${first.replace('.', '\\.')}`));
  assert.equal(e.sessions().length, 0, 'without --start, nothing starts');

  // The next due time, with the first run still open: skipped, and the task says so.
  const due2 = toNextDue(e);
  e.cb('tick');
  runs = runsOf(e, 'daily-notes');
  assert.deepEqual(runs.map((r) => r.status), ['queued', 'skipped']);
  assert.equal(runs[1]!.reason, first);
  assert.match(e.cb('status'), new RegExp(`Schedule Skipped the run due ${dueDate(due2, 'UTC')}, since this task was still open; close it to let the next run queue`));
  assert.doesNotMatch(e.cb('attention'), /schedule-skipped/, 'one skip needs nothing from you');
  toNextDue(e);
  e.cb('tick');
  att = e.cb('attention');
  assert.match(att, /\[schedule-skipped\] Maintenance · ops\.1[^\n]*\n {3}Schedule daily-notes skipped 2 due times in a row, the last due [\d-]+: its last run, ops\.1, is still open, and no run queues while it is\./);
  assert.match(e.cb('schedule', 'show', 'daily-notes'), /due [\d-]+: skipped, since ops\.1 was still open/);

  // The run is given up: it failed, so the next run covers its window too.
  e.cb('close', first, '--abandon', '--reason', 'the routine broke');
  e.cb('tick');
  assert.equal(runsOf(e, 'daily-notes')[0]!.status, 'failed');
  assert.doesNotMatch(e.cb('attention'), /schedule-skipped/, 'the skips end with the open task');
  const due4 = toNextDue(e);
  e.cb('tick');
  runs = runsOf(e, 'daily-notes');
  const next = runs.at(-1)!;
  assert.equal(next.status, 'queued');
  assert.equal(next.since, since, 'the window starts where the last successful run stopped: no run has succeeded');
  assert.equal(next.until, new Date(due4).toISOString());
  assert.match(e.cb('status'), new RegExp(`Schedule Run of schedule daily-notes, due ${dueDate(due4, 'UTC')}, covering ${since.replace(/\./g, '\\.')} to `));
});

test('a run that succeeds advances the window and fills {{previous}}; a due time missed while nothing ran runs once, covering the others', (t) => {
  const e = setup(t);
  const brief = workspace(e);
  e.cb('schedule', 'add', 'digest', '--initiative', 'ops', '--every', 'day', '--after', '06:00', '--brief-file', brief, '--template', 'fakesolo');
  const due1 = toNextDue(e);
  e.cb('tick');
  const first = runsOf(e, 'digest')[0]!.task_id!;
  const report = join(e.dir, 'report.md');
  writeFileSync(report, 'Digest for the day: three findings.\n\nDetails here.\n');
  e.cb('done', '--task', first, '--as', 'fake-worker', '--note-file', report);
  e.cb('tick');
  e.cb('close', first);
  e.cb('tick');
  assert.equal(runsOf(e, 'digest')[0]!.status, 'succeeded');

  // The watcher stops for three due times; the next pass queues one run, which covers them all.
  advance(e, 2 * DAY);
  const due4 = toNextDue(e);
  e.cb('tick');
  const runs = runsOf(e, 'digest');
  assert.equal(runs.length, 2, 'one run for the missed due times, not one each');
  const second = runs[1]!;
  assert.equal(second.missed, 2);
  assert.equal(second.since, new Date(due1).toISOString(), 'it starts where the run that succeeded stopped');
  assert.equal(second.until, new Date(due4).toISOString());
  const b = task(e, second.task_id!).brief;
  assert.match(b, new RegExp(`^Summarize what changed from ${second.since.replace(/\./g, '\\.')} to ${second.until.replace(/\./g, '\\.')}\\.\nLast time: ${first.replace('.', '\\.')} \\(due ${dueDate(due1, 'UTC')}, covering [^)]+\\); its report:\nDigest for the day: three findings\\.`));
  assert.match(e.cb('schedule', 'show', 'digest'), /: ops\.2 running, covering 2 missed due times too/);
});

test('--catch-up all runs each missed due time, in turn, never two at once', (t) => {
  const e = setup(t);
  const brief = workspace(e);
  e.cb('schedule', 'add', 'weekly', '--initiative', 'ops', '--every', 'day', '--after', '06:00', '--brief-file', brief, '--template', 'fakesolo', '--catch-up', 'all');
  advance(e, 2 * DAY);
  toNextDue(e);
  e.cb('tick');
  e.cb('tick');
  let runs = runsOf(e, 'weekly');
  assert.equal(runs.length, 1, 'the oldest due time first, and the rest wait their turn');
  const dues = runs.map((r) => r.due_at);
  e.cb('close', runs[0]!.task_id!, '--abandon', '--reason', 'next');
  e.cb('tick');
  runs = runsOf(e, 'weekly');
  assert.equal(runs.length, 2);
  assert.equal(Date.parse(runs[1]!.due_at) - Date.parse(dues[0]!), DAY, 'the next due time, not the latest');
  assert.ok(runs.every((r) => r.status !== 'skipped'), 'nothing is skipped when every due time runs');
  assert.equal(runs[1]!.since, runs[0]!.since, 'the abandoned run left its window to the next');
});

test('a paused schedule queues nothing, and resumes from now; a removed one queues nothing more, and frees its name', (t) => {
  const e = setup(t);
  const brief = workspace(e);
  e.cb('schedule', 'add', 'notes', '--initiative', 'ops', '--every', 'day', '--after', '06:00', '--brief-file', brief, '--template', 'fakesolo');
  assert.match(e.cb('schedule', 'pause', 'notes'), /^notes paused: no run is queued until you resume it \(callboard schedule resume notes\)/m);
  toNextDue(e);
  e.cb('tick');
  assert.equal(runsOf(e, 'notes').length, 0, 'paused: nothing queued');
  assert.match(e.cb('schedule', 'list'), /S1 notes {2}acme\/ops · every day after 06:00 UTC · fakesolo · PR review · paused\n {4}last {2}none yet\n {4}next {2}none while paused/);
  const resumed = e.cb('schedule', 'resume', 'notes');
  assert.match(resumed, /^notes resumed: its next run is due [\d-]+ 06:00 UTC, and covers from /m);
  e.cb('tick');
  assert.equal(runsOf(e, 'notes').length, 0, 'the due time that passed while paused queues nothing');
  toNextDue(e);
  e.cb('tick');
  assert.equal(runsOf(e, 'notes').length, 1);

  // Discarding a run's task, which never started, fails the run: its due time is not queued again.
  const discarded = runsOf(e, 'notes')[0]!.task_id!;
  e.cb('task', 'discard', discarded);
  e.cb('tick');
  assert.deepEqual(runsOf(e, 'notes').map((r) => [r.status, r.task_id, r.reason]), [['failed', null, `${discarded} was discarded`]]);
  assert.match(e.cb('schedule', 'show', 'notes'), new RegExp(`due [\\d-]+: failed: ${discarded.replace('.', '\\.')} was discarded`));
  assert.match(e.cb('schedule', 'rm', 'notes'), /^notes removed: it queues no more runs$/m);
  toNextDue(e);
  e.cb('tick');
  assert.equal(runsOf(e, 'notes').length, 1, 'removed: nothing more queued');
  assert.match(e.cb('schedule', 'list'), /No schedules in|No schedules\./);
  const again = e.cbRaw({}, 'schedule', 'show', 'notes');
  assert.notEqual(again.status, 0);
  assert.match(again.out, /no schedule notes/);
  e.cb('schedule', 'add', 'notes', '--initiative', 'ops', '--every', 'week', '--on', 'mon', '--brief-file', brief, '--template', 'fakesolo');
  assert.match(e.cb('schedule', 'show', 'notes'), /^S2 notes: notes\n {2}Workspace {2}acme, initiative ops/m);
});

test('two schedules of one workspace run apart; one that cannot queue its run is an attention item, and the other goes on', (t) => {
  const e = setup(t);
  const brief = workspace(e);
  const other = join(e.dir, 'other');
  mkdirSync(other);
  for (const a of [['init', '-q', '-b', 'main'], ['config', 'user.email', 't@example.invalid'], ['config', 'user.name', 'T'], ['commit', '-q', '--allow-empty', '-m', 'init']]) execFileSync('git', a, { cwd: other });
  e.cb('schedule', 'add', 'daily', '--initiative', 'ops', '--every', 'day', '--after', '06:00', '--brief-file', brief, '--template', 'fakesolo');
  e.cb('schedule', 'add', 'gone', '--initiative', 'ops', '--every', 'day', '--after', '06:00', '--brief-file', brief, '--template', 'fakesolo', '--repo', other);
  execFileSync('rm', ['-rf', other]);
  toNextDue(e);
  e.cb('tick');
  assert.equal(runsOf(e, 'daily')[0]!.status, 'queued');
  const gone = runsOf(e, 'gone');
  assert.equal(gone.length, 1);
  assert.equal(gone[0]!.status, 'error');
  assert.equal(gone[0]!.reason!, `its repository, ${other}, is not there any more`);
  const att = e.cb('attention');
  assert.match(att, /\[schedule-error\] Maintenance[^\n]*\n {3}Schedule gone could not queue its run due [\d-]+: .*\. It tries again at its next due time\.\n {3}→ fix the cause, then wait for the next due time, or pause it: callboard schedule pause gone/);
  // A schedule add refuses what a run could not use.
  const refusals: [string[], RegExp][] = [
    [['schedule', 'add', 'daily', '--initiative', 'ops', '--every', 'day', '--brief-file', brief], /already has a schedule named daily/],
    [['schedule', 'add', 'x', '--initiative', 'ops', '--every', 'hour', '--brief-file', brief], /--every is day or week, not "hour"/],
    [['schedule', 'add', 'x', '--initiative', 'ops', '--every', 'week', '--on', 'someday', '--brief-file', brief], /--on is a day of the week/],
    [['schedule', 'add', 'x', '--initiative', 'ops', '--every', 'day', '--after', '25:00', '--brief-file', brief], /--after is a time of day, HH:MM/],
    [['schedule', 'add', 'x', '--initiative', 'ops', '--every', 'day', '--tz', 'Mars/Olympus', '--brief-file', brief], /--tz is a time zone/],
    [['schedule', 'add', 'Bad Name', '--initiative', 'ops', '--every', 'day', '--brief-file', brief], /lowercase letters, digits, and hyphens/],
    [['schedule', 'add', 'x', '--initiative', 'ops', '--every', 'day', '--brief-file', brief, '--pr', 'yolo'], /--pr is review, auto-merge, auto-merge-unless-asked/],
    [['schedule', 'add', 'x', '--initiative', 'nope', '--every', 'day', '--brief-file', brief], /no initiative nope/],
    [['schedule', 'add', 'x', '--initiative', 'ops', '--every', 'day', '--brief-file', brief, '--template', 'docs'], /a docs schedule names its readers/],
  ];
  for (const [argv, why] of refusals) {
    const r = e.cbRaw({}, ...argv);
    assert.notEqual(r.status, 0, argv.join(' '));
    assert.match(r.out, why);
  }
  const odd = join(e.dir, 'odd.md');
  writeFileSync(odd, 'From {{since}} to {{when}}\n');
  assert.match(e.cbRaw({}, 'schedule', 'add', 'x', '--initiative', 'ops', '--every', 'day', '--brief-file', odd).out, /the brief has \{\{when\}\}, which a run does not fill/);
});

test('auto-merge: Callboard merges a run\'s PR once the run reports done and its checks pass, bound to the head it read, then closes the task; unless-asked leaves a run that asked to you', (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const brief = workspace(e);
  e.cb('config', 'set', 'pr-poll', '0');
  e.cb('schedule', 'add', 'auto', '--initiative', 'ops', '--every', 'day', '--after', '06:00', '--brief-file', brief, '--template', 'fakesolo', '--pr', 'auto-merge');
  e.cb('schedule', 'add', 'careful', '--initiative', 'ops', '--every', 'day', '--after', '06:00', '--brief-file', brief, '--template', 'fakesolo', '--pr', 'auto-merge-unless-asked');
  toNextDue(e);
  e.cb('tick');
  const auto = runsOf(e, 'auto')[0]!.task_id!;
  const careful = runsOf(e, 'careful')[0]!.task_id!;
  const head = e.git('rev-parse', 'main');
  // Each run's routine opened a PR and the worker recorded it.
  for (const [id, n] of [[auto, 11], [careful, 12]] as const) {
    gh.pr(n, { head, checks: 'pending' });
    e.cb('pr', '--task', id, '--url', `https://github.com/acme/demo/pull/${n}`, '--as', 'fake-worker');
  }
  const report = join(e.dir, 'report.md');
  writeFileSync(report, 'Ran the routine; PR open.\n');
  e.cb('ask', '--task', careful, '--as', 'fake-worker', 'Should the notes keep the old section?');
  e.cb('tick');
  e.cb('answer', rows<{ id: number }>(e, 'SELECT id FROM questions WHERE task_id = ?', careful)[0]!.id.toString().replace(/^/, 'Q'), 'keep it');
  for (const id of [auto, careful]) e.cb('done', '--task', id, '--as', 'fake-worker', '--note-file', report);
  e.cb('tick');
  assert.equal(gh.calls().filter((c) => c.startsWith('pr merge')).length, 0, 'not while the checks run');
  gh.pr(11, { head, checks: 'passing' });
  gh.pr(12, { head, checks: 'passing' });
  e.cb('tick');
  const merges = gh.calls().filter((c) => c.startsWith('pr merge'));
  assert.deepEqual(merges, [`pr merge https://github.com/acme/demo/pull/11 --squash --match-head-commit ${head}`], 'only the run that asked nothing');
  e.cb('tick');
  e.cb('tick');
  assert.ok(task(e, auto).closed_at, 'merged, so Callboard closed it');
  assert.equal(runsOf(e, 'auto')[0]!.status, 'succeeded');
  const att = e.cb('attention');
  assert.match(att, new RegExp(`\\[schedule-merge\\][^\\n]*${careful.replace('.', '\\.')}[^\\n]*\\n {3}Callboard does not merge ${careful.replace('.', '\\.')}'s work by itself \\(schedule careful, auto-merge-unless-asked\\): the run asked you a question, so PR #12 waits for you, as under review\\.`));
  assert.ok(!task(e, careful).closed_at);
});
