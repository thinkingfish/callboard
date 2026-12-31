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
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from '../src/spawn.ts';
import { advance, basicInitiative, clockNow, fakeGh, processesOf, rows, seededPair, setup, waitFor, type Env } from './helpers.ts';
import { openDb } from '../src/db.ts';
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
  assert.match(e.cb('status'), new RegExp(`Schedule Skipped 1 due time, the last due ${dueDate(due2, 'UTC')}, since this task was still open; close it to let the next run queue`));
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

test('due times that all came while the watcher was away, with the last run open, count as that many skips: three in one pass reach attention', (t) => {
  const e = setup(t);
  const brief = workspace(e);
  e.cb('schedule', 'add', 'notes', '--initiative', 'ops', '--every', 'day', '--after', '06:00', '--brief-file', brief, '--template', 'fakesolo');
  toNextDue(e);
  e.cb('tick');
  const first = runsOf(e, 'notes')[0]!.task_id!;
  // The watcher stops for three due times while the run is open; one pass records them as one row.
  advance(e, 2 * DAY);
  const last = toNextDue(e);
  e.cb('tick');
  const runs = runsOf(e, 'notes');
  assert.deepEqual(runs.map((r) => [r.status, r.missed]), [['queued', 0], ['skipped', 2]]);
  const date = dueDate(last, 'UTC');
  assert.match(e.cb('attention'), new RegExp(`\\[schedule-skipped\\][^\\n]*\\n {3}Schedule notes skipped 3 due times in a row, the last due ${date}: its last run, ${first.replace('.', '\\.')}, is still open`));
  const show = e.cb('schedule', 'show', 'notes');
  assert.match(show, /Skipped {4}3 due times in a row, while ops\.1 stayed open/);
  assert.match(show, new RegExp(`due ${date}: skipped, with the 2 due times before it, since ops\\.1 was still open`));
  assert.match(e.cb('status'), new RegExp(`Schedule Skipped 3 due times, the last due ${date}, since this task was still open`));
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
  assert.match(att, /\[schedule-error\] Maintenance[^\n]*\n {3}Schedule gone could not queue its run due [\d-]+: .*\. It tries again at its next due time\.\n {3}→ fix the cause\n {5}then wait for the next due time\n {5}or pause it: callboard schedule pause gone/);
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
    gh.pr(n, { head, checks: 'pending', headRef: task(e, id).branch });
    e.cb('pr', '--task', id, '--url', `https://github.com/acme/demo/pull/${n}`, '--as', 'fake-worker');
  }
  assert.match(e.cb('status', auto), /^ {4}Schedule not merged yet: the run has not reported yet$/m);
  const report = join(e.dir, 'report.md');
  writeFileSync(report, 'Ran the routine; PR open.\n');
  e.cb('ask', '--task', careful, '--as', 'fake-worker', 'Should the notes keep the old section?');
  e.cb('tick');
  e.cb('answer', rows<{ id: number }>(e, 'SELECT id FROM questions WHERE task_id = ?', careful)[0]!.id.toString().replace(/^/, 'Q'), 'keep it');
  for (const id of [auto, careful]) e.cb('done', '--task', id, '--as', 'fake-worker', '--note-file', report);
  e.cb('tick');
  assert.equal(gh.calls().filter((c) => c.startsWith('pr merge')).length, 0, 'not while the checks run');
  assert.match(e.cb('status', auto), /^ {4}Schedule not merged yet: PR #11's checks are running$/m);
  assert.match(e.cb('status', careful), /^ {4}Schedule not merged by itself: the run asked you a question, so PR #12 waits for you, as under review$/m);
  gh.pr(11, { head, checks: 'passing', headRef: task(e, auto).branch });
  gh.pr(12, { head, checks: 'passing', headRef: task(e, careful).branch });
  e.cb('tick');
  const merges = gh.calls().filter((c) => c.startsWith('pr merge'));
  assert.deepEqual(merges, [`pr merge https://github.com/acme/demo/pull/11 --squash --match-head-commit ${head}`], 'only the run that asked nothing');
  e.cb('tick');
  e.cb('tick');
  assert.ok(task(e, auto).closed_at, 'merged, so Callboard closed it');
  assert.equal(runsOf(e, 'auto')[0]!.status, 'succeeded');
  const att = e.cb('attention');
  assert.match(att, new RegExp(`\\[schedule-merge\\][^\\n]*${careful.replace('.', '\\.')}[^\\n]*\\n {3}Callboard does not merge ${careful.replace('.', '\\.')}'s work by itself \\(schedule careful, auto-merge-unless-asked\\): the run asked you a question, so PR #12 waits for you, as under review\\.`));
  assert.match(att, /→ review it and merge it yourself \(gh pr merge https:\/\/github\.com\/acme\/demo\/pull\/12 /, 'the run\'s own PR is offered to merge by hand');
  assert.ok(!task(e, careful).closed_at);
  // The PR the run recorded turns out to be from another branch: it is never offered to merge, asked or not.
  gh.pr(12, { head, checks: 'passing', headRef: 'feat/unrelated' });
  e.cb('tick');
  const after = e.cb('attention');
  assert.match(after, new RegExp(`Callboard does not merge ${careful.replace('.', '\\.')}'s work by itself \\(schedule careful, auto-merge-unless-asked\\): PR #12 is from feat/unrelated on acme/demo, not the run's branch`));
  assert.match(after, new RegExp(`→ if the run opened another PR, record it \\(callboard pr --task ${careful.replace('.', '\\.')} --url <its URL>\\)`));
  assert.doesNotMatch(after, /gh pr merge/);
});

test('status says on a solo run that GitHub has not answered the read of its PR', async (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const brief = workspace(e);
  e.cb('schedule', 'add', 'notes', '--initiative', 'ops', '--every', 'day', '--after', '06:00', '--brief-file', brief, '--template', 'fakesolo', '--pr', 'review');
  toNextDue(e);
  e.cb('tick');
  const id = runsOf(e, 'notes')[0]!.task_id!;
  gh.pr(11, { head: e.git('rev-parse', 'main'), checks: 'passing', headRef: task(e, id).branch });
  e.cb('pr', '--task', id, '--url', 'https://github.com/acme/demo/pull/11', '--as', 'fake-worker');
  const line = () => /^ {4}PR .*$/m.exec(e.cb('status', id))?.[0];
  const began = () => rows<{ at: string | null }>(e, 'SELECT poll_started_at AS at FROM prs WHERE task_id = ?', id)[0]?.at;
  const url = 'https://github.com/acme/demo/pull/11';
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '50';
  gh.hold('');
  e.cb('tick');
  assert.ok(began());
  assert.equal(line(), `    PR      PR #11 (not polled yet) (${url}); GitHub has not answered the read begun at ${began()} yet`);
  gh.hold(null);
  await e.tickUntil('the answer', () => !began());
  assert.equal(line(), `    PR      PR #11 open · checks passing (${url})`);
  // Due again, and GitHub does not answer: what the line says may be old.
  advance(e, 10 * 60_000);
  gh.hold('');
  e.cb('tick');
  assert.ok(began());
  assert.equal(line(), `    PR      PR #11 open · checks passing (${url}); GitHub has not answered the newer read begun at ${began()} yet`);
  gh.hold(null);
});

test('auto-merge leaves a draft PR alone, saying so, and merges it once it is marked ready', (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const brief = workspace(e);
  e.cb('config', 'set', 'pr-poll', '0');
  e.cb('schedule', 'add', 'auto', '--initiative', 'ops', '--every', 'day', '--after', '06:00', '--brief-file', brief, '--template', 'fakesolo', '--pr', 'auto-merge');
  toNextDue(e);
  e.cb('tick');
  const id = runsOf(e, 'auto')[0]!.task_id!;
  const head = e.git('rev-parse', 'main');
  gh.pr(11, { head, checks: 'passing', headRef: task(e, id).branch });
  gh.set(11, { isDraft: true });
  e.cb('pr', '--task', id, '--url', 'https://github.com/acme/demo/pull/11', '--as', 'fake-worker');
  const report = join(e.dir, 'report.md');
  writeFileSync(report, 'Ran the routine; PR open.\n');
  e.cb('done', '--task', id, '--as', 'fake-worker', '--note-file', report);
  e.cb('tick');
  e.cb('tick');
  const merges = () => gh.calls().filter((c) => c.startsWith('pr merge'));
  assert.deepEqual(merges(), []);
  assert.match(e.cb('attention'), new RegExp(`\\[schedule-merge\\][^\\n]*\\n {3}Callboard does not merge ${id.replace('.', '\\.')}'s work by itself \\(schedule auto, auto-merge\\): PR #11 is a draft \\(to mark it ready: gh pr ready https://github\\.com/acme/demo/pull/11\\)\\.`));
  gh.set(11, { isDraft: false });
  e.cb('tick');
  e.cb('tick');
  assert.deepEqual(merges(), [`pr merge https://github.com/acme/demo/pull/11 --squash --match-head-commit ${head}`]);
});

for (const state of ['open', 'merged'] as const) test(`a run's record of a PR Callboard opened as another task's draft goes: auto-merge neither merges it nor takes its merge for the run's (${state})`, (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const brief = workspace(e);
  e.cb('config', 'set', 'pr-poll', '0');
  e.cb('schedule', 'add', 'auto', '--initiative', 'ops', '--every', 'day', '--after', '06:00', '--brief-file', brief, '--template', 'fakesolo', '--pr', 'auto-merge');
  toNextDue(e);
  e.cb('tick');
  const id = runsOf(e, 'auto')[0]!.task_id!;
  e.cb('task', 'add', 'ops', '--repo', e.repo, '--branch', 'feat/other', '--title', 'Other');
  const other = rows<{ id: string }>(e, "SELECT id FROM tasks WHERE branch = 'feat/other'")[0]!.id;
  gh.pr(11, { head: e.git('rev-parse', 'main'), checks: 'passing', headRef: task(e, id).branch });
  e.cb('pr', '--task', id, '--url', 'https://github.com/acme/demo/pull/11', '--as', 'fake-worker');
  e.cb('tick');
  const approvedAt = (at: string) => {
    const db = openDb(join(e.home, 'callboard.db'));
    db.prepare("INSERT OR REPLACE INTO draft_prs (repo, number, task_id, url, own, opened_at, approved_at) VALUES ('acme/demo', 11, ?, 'https://github.com/acme/demo/pull/11', 1, '2026-01-01T00:00:00.000Z', ?)").run(other, at);
    db.close();
  };
  approvedAt('2099-01-01T00:00:00.000Z');
  if (state === 'merged') gh.set(11, { state: 'MERGED', mergedAt: '2026-12-28T00:00:00Z', mergeCommit: { oid: e.git('rev-parse', 'main') } });
  const report = join(e.dir, 'report.md');
  writeFileSync(report, 'Ran the routine; PR open.\n');
  e.cb('done', '--task', id, '--as', 'fake-worker', '--note-file', report);
  e.cb('tick');
  e.cb('tick');
  const merges = () => gh.calls().filter((c) => c.startsWith('pr merge'));
  assert.deepEqual(merges(), []);
  assert.deepEqual(rows(e, 'SELECT 1 FROM prs WHERE task_id = ?', id), []);
  assert.match(e.cb('attention'), new RegExp(`PR #11 is not ${id.replace('.', '\\.')}'s: Callboard opened it as a draft for ${other.replace('.', '\\.')}`));
  assert.deepEqual(rows(e, "SELECT 1 FROM events WHERE detail LIKE '%PR #11 merged%'"), []);
});

test('auto-merge merges only the run\'s own PR, with every check succeeded: another branch, another base, or a cancelled check holds it; a head with no checks waits first; a removed schedule\'s held merge stays in attention', (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const brief = workspace(e);
  e.cb('config', 'set', 'pr-poll', '0');
  e.cb('schedule', 'add', 'auto', '--initiative', 'ops', '--every', 'day', '--after', '06:00', '--brief-file', brief, '--template', 'fakesolo', '--pr', 'auto-merge');
  toNextDue(e);
  e.cb('tick');
  const id = runsOf(e, 'auto')[0]!.task_id!;
  const branch = task(e, id).branch;
  const head = e.git('rev-parse', 'main');
  const report = join(e.dir, 'report.md');
  writeFileSync(report, 'Ran the routine; PR open.\n');
  const merges = () => gh.calls().filter((c) => c.startsWith('pr merge'));
  const item = () => new RegExp(`\\[schedule-merge\\][^\\n]*${id.replace('.', '\\.')}[^\\n]*\\n {3}([^\\n]*)`).exec(e.cb('attention'))?.[1] ?? '';

  // The worker records a PR in the right repository, but from someone else's branch.
  gh.pr(31, { head, checks: 'passing', headRef: 'feat/someone-else' });
  e.cb('pr', '--task', id, '--url', 'https://github.com/acme/demo/pull/31', '--as', 'fake-worker');
  e.cb('done', '--task', id, '--as', 'fake-worker', '--note-file', report);
  e.cb('tick');
  e.cb('tick');
  assert.deepEqual(merges(), [], 'not a PR the run did not open');
  assert.match(item(), new RegExp(`: PR #31 is from feat/someone-else on acme/demo, not the run's branch ${branch} on acme/demo\\.`));
  // Not the run's PR: never offered to merge by hand.
  const action = () => new RegExp(`\\[schedule-merge\\][^\\n]*${id.replace('.', '\\.')}[^\\n]*\\n[^\\n]*\\n[^→]*→ ([^\\n]*(?:\\n {5}[^\\n]*)*)`).exec(e.cb('attention'))?.[1] ?? '';
  assert.match(action(), new RegExp(`^if the run opened another PR, record it \\(callboard pr --task ${id.replace('.', '\\.')} --url <its URL>\\)\\n {5}if this is the run's PR, point it at ${branch} into main`));
  assert.doesNotMatch(action(), /gh pr merge/);
  // A checkout whose origin Callboard cannot name on GitHub matches no PR: the URL is the worker's word only.
  e.git('remote', 'set-url', 'origin', join(e.dir, 'elsewhere.git'));
  e.cb('tick');
  assert.match(item(), /'s origin is not a GitHub repository Callboard can name, so it cannot tell PR #31 \(acme\/demo\) is this run's\./);
  e.git('remote', 'set-url', 'origin', 'https://github.com/acme/demo.git');
  // A fork's branch of the same name is not the run's either.
  gh.pr(31, { head, checks: 'passing', headRef: branch, headRepo: 'stranger/demo' });
  e.cb('tick');
  assert.match(item(), new RegExp(`: PR #31 is from ${branch} on stranger/demo, not the run's branch`));
  // The run's branch, into another base.
  gh.pr(31, { head, checks: 'passing', headRef: branch, baseRef: 'release' });
  e.cb('tick');
  assert.match(item(), /: PR #31 merges into release, not the run's base main\./);
  // The run's PR, with its test run cancelled.
  gh.pr(31, { head, checks: 'cancelled', headRef: branch });
  e.cb('tick');
  e.cb('tick');
  assert.deepEqual(merges(), []);
  assert.match(item(), /: PR #31's checks did not all succeed: test cancelled\./);

  // No check reports on the head: Callboard waits, in case the repository's CI registers its checks late, then merges.
  const file = join(e.dir, 'gh', 'pr-31.json');
  const bare = { state: 'OPEN', mergedAt: null, mergeCommit: null, headRefOid: head, headRefName: branch, mergeable: 'MERGEABLE', reviewDecision: '', statusCheckRollup: [], latestReviews: [], comments: [] };
  writeFileSync(file, JSON.stringify(bare));
  e.cb('tick');
  e.cb('tick');
  assert.deepEqual(merges(), [], 'not at once');
  assert.equal(item(), '', 'a wait is nothing for you to do');
  advance(e, 5 * 60_000);
  e.cb('tick');
  assert.deepEqual(merges(), [], 'not before the wait is over');
  advance(e, 6 * 60_000);
  e.cb('tick');
  assert.deepEqual(merges(), [`pr merge https://github.com/acme/demo/pull/31 --squash --match-head-commit ${head}`]);

  // A removed schedule's last run still merges, and what holds it still reaches you.
  e.cb('tick');
  e.cb('tick');
  assert.ok(task(e, id).closed_at);
  toNextDue(e);
  e.cb('tick');
  const id2 = runsOf(e, 'auto').at(-1)!.task_id!;
  gh.pr(32, { head, checks: 'passing', headRef: task(e, id2).branch, mergeable: 'CONFLICTING' });
  e.cb('pr', '--task', id2, '--url', 'https://github.com/acme/demo/pull/32', '--as', 'fake-worker');
  e.cb('done', '--task', id2, '--as', 'fake-worker', '--note-file', report);
  e.cb('schedule', 'rm', 'auto');
  e.cb('tick');
  e.cb('tick');
  assert.match(e.cb('attention'), new RegExp(`\\[schedule-merge\\][^\\n]*${id2.replace('.', '\\.')}[^\\n]*\\n {3}Callboard does not merge ${id2.replace('.', '\\.')}'s work by itself \\(schedule auto, auto-merge\\): PR #32 conflicts with its base\\.`));
});

test('a pair run under auto-merge waits for its journal entry to close in the PR: Callboard checks the close itself, then merges that head once CI passes on it, not the first', async (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  mkdirSync(join(e.repo, 'docs', 'journal'), { recursive: true });
  writeFileSync(join(e.repo, 'docs', 'journal', 'README.md'), '# Journal\n');
  e.git('add', 'docs');
  e.git('commit', '-qm', 'Keep a journal');
  basicInitiative(e, { profileDir: e.profile('acme'), delivery: 'on' });
  e.cb('config', 'set', 'pr-poll', '0');
  const brief = join(e.dir, 'brief.md');
  writeFileSync(brief, 'Update the dependencies changed from {{since}} to {{until}}.\n');
  e.cb('schedule', 'add', 'deps', '--initiative', 'demo', '--every', 'day', '--after', '06:00', '--brief-file', brief, '--template', 'fakepair', '--pr', 'auto-merge');
  toNextDue(e);
  e.cb('tick');
  const id = runsOf(e, 'deps')[0]!.task_id!;
  const s = seededPair(e, id);
  const entry = 'docs/journal/2026-12-06-deps.md';
  const first = s.commit(entry, '---\nstatus: open\nprs: []\n---\n# Deps\n', 'Update the dependencies');
  s.submit();
  s.review('converged');
  e.cb('answer', `Q${s.askPrBody().id}`, 'open it');
  await e.tickUntil('the PR opened', () => rows(e, 'SELECT 1 FROM prs WHERE task_id = ?', id).length === 1);
  const merges = () => gh.calls().filter((c) => c.startsWith('pr merge'));

  // The PR is the converged commit, its checks pass, and it can merge; but its journal entry is still open.
  gh.pr(7, { head: first, checks: 'passing', headRef: s.branch });
  e.cb('tick');
  e.cb('tick');
  assert.equal(rows(e, "SELECT 1 FROM handoffs WHERE task_id = ? AND kind = 'journal'", id).length, 1, 'Callboard asked the author to close the entry');
  assert.deepEqual(merges(), [], 'not before the entry closes');
  assert.doesNotMatch(e.cb('attention'), /schedule-merge/, 'a wait is nothing for you to do');

  // The author closes the entry with the PR's number, Callboard checks it with no reviewer round, and pushes it.
  const second = s.commit(entry, '---\nstatus: shipped\nprs: [7]\n---\n# Deps\n', 'Close the journal entry');
  s.submit();
  await e.tickUntil('the close pushed', () => rows(e, "SELECT 1 FROM publishes WHERE task_id = ? AND step = 'push' AND status = 'done' AND commit_sha = ?", id, second).length === 1);
  e.cb('tick');
  assert.deepEqual(merges(), [], 'not while the PR still shows the first head');
  // CI passed on the first head and only the journal changed since, which spares the lead a wait, not a merge Callboard makes itself.
  gh.pr(7, { head: second, checks: 'pending', headRef: s.branch });
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.equal(rows(e, "SELECT 1 FROM prs WHERE task_id = ? AND head_oid = ? AND checks = 'pending'", id, second).length, 1, 'the poll saw the close with its checks running');
  assert.deepEqual(merges(), [], 'not before CI ends on the close');
  gh.pr(7, { head: second, checks: 'passing', headRef: s.branch });
  await e.tickUntil('the merge', () => merges().length > 0);
  assert.deepEqual(merges(), [`pr merge https://github.com/acme/demo/pull/7 --squash --match-head-commit ${second}`]);
});

test('a pair run whose draft you approved waits while Callboard is to mark it ready, then merges', async (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  basicInitiative(e, { profileDir: e.profile('acme'), delivery: 'on' });
  e.cb('config', 'set', 'pr-poll', '0');
  e.cb('pref', 'set', '--workspace', 'acme', 'pr.draft-at-convergence', 'on');
  const brief = join(e.dir, 'brief.md');
  writeFileSync(brief, 'Update the dependencies changed from {{since}} to {{until}}.\n');
  e.cb('schedule', 'add', 'deps', '--initiative', 'demo', '--every', 'day', '--after', '06:00', '--brief-file', brief, '--template', 'fakepair', '--pr', 'auto-merge');
  toNextDue(e);
  e.cb('tick');
  const id = runsOf(e, 'deps')[0]!.task_id!;
  const s = seededPair(e, id);
  const head = s.commit('deps.md', 'deps\n');
  s.submit();
  s.review('converged');
  await e.tickUntil('the draft', () => rows(e, 'SELECT 1 FROM prs WHERE task_id = ?', id).length === 1);
  const merges = () => gh.calls().filter((c) => c.startsWith('pr merge'));
  gh.pr(7, { head, checks: 'passing', headRef: s.branch });
  gh.set(7, { isDraft: true });
  await e.tickUntil('the PR-body prompt', () => rows(e, "SELECT 1 FROM handoffs WHERE task_id = ? AND kind = 'pr-body'", id).length === 1);
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.deepEqual(merges(), []);
  assert.doesNotMatch(e.cb('attention'), /schedule-merge/, 'your approval is what it waits on');
  gh.failReady('GraphQL: no permission');
  e.cb('answer', `Q${s.askPrBody().id}`, '--approve');
  await e.tickUntil('the failure', () => /could not mark PR #7 ready/.test(e.cb('attention')));
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.deepEqual(merges(), []);
  assert.doesNotMatch(e.cb('attention'), /schedule-merge/, 'the publish item asks once');
  gh.failReady(null);
  e.cb('pr', 'retry', id);
  await e.tickUntil('the merge', () => merges().length > 0);
  assert.equal(gh.calls().filter((c) => c.startsWith('pr ready')).length, 2);
});

test('a head with no checks merges only on a read from after the wait: a check reported since, a failed read, or a PR merged from another branch holds it', (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const brief = workspace(e);
  e.cb('config', 'set', 'pr-poll', '3600');
  e.cb('schedule', 'add', 'auto', '--initiative', 'ops', '--every', 'day', '--after', '06:00', '--brief-file', brief, '--template', 'fakesolo', '--pr', 'auto-merge');
  toNextDue(e);
  e.cb('tick');
  const id = runsOf(e, 'auto')[0]!.task_id!;
  const branch = task(e, id).branch;
  const head = e.git('rev-parse', 'main');
  const report = join(e.dir, 'report.md');
  writeFileSync(report, 'Ran the routine; PR open.\n');
  const merges = () => gh.calls().filter((c) => c.startsWith('pr merge'));
  const item = () => new RegExp(`\\[schedule-merge\\][^\\n]*${id.replace('.', '\\.')}[^\\n]*\\n {3}([^\\n]*)`).exec(e.cb('attention'))?.[1] ?? '';
  const bare = (n: number, o: Record<string, unknown> = {}) => writeFileSync(join(e.dir, 'gh', `pr-${n}.json`), JSON.stringify({
    state: 'OPEN', mergedAt: null, mergeCommit: null, headRefOid: head, headRefName: branch, mergeable: 'MERGEABLE', reviewDecision: '', statusCheckRollup: [], latestReviews: [], comments: [], ...o,
  }));
  bare(41);
  e.cb('pr', '--task', id, '--url', 'https://github.com/acme/demo/pull/41', '--as', 'fake-worker');
  e.cb('done', '--task', id, '--as', 'fake-worker', '--note-file', report);
  e.cb('tick');
  assert.equal(rows<{ checks: string }>(e, 'SELECT checks FROM prs WHERE task_id = ?', id)[0]!.checks, 'none', 'read once, with no checks');

  // The wait ends, but the only read is from before it, and the read again fails: nothing merges on either.
  const views = () => gh.calls().filter((c) => c.startsWith('pr view')).length;
  const before = views();
  advance(e, 11 * 60_000);
  gh.fail('HTTP 502: Bad Gateway');
  e.cb('tick');
  e.cb('tick');
  assert.equal(views(), before + 1, 'it read the PR again once, whatever the poll interval');
  e.cb('tick');
  e.cb('tick');
  assert.equal(views(), before + 1, 'after a failed read, the watcher\'s own retry time holds: no read on every pass');
  assert.deepEqual(merges(), [], 'not on a read from before the wait, nor on a failed one');
  // Meanwhile CI reported a check on the head, and it was cancelled: the watcher's retry, once gh answers, shows it.
  gh.fail(null);
  gh.pr(41, { head, checks: 'cancelled', headRef: branch });
  advance(e, 1801_000);
  e.cb('tick');
  assert.equal(views(), before + 2);
  e.cb('tick');
  assert.deepEqual(merges(), []);
  assert.match(item(), /: PR #41's checks did not all succeed: test cancelled\./);
  // A later read shows no checks after the wait: it merges on that read.
  bare(41);
  advance(e, 3601_000);
  e.cb('tick');
  assert.deepEqual(merges(), [`pr merge https://github.com/acme/demo/pull/41 --squash --match-head-commit ${head}`]);
  e.cb('tick');
  e.cb('tick');
  assert.ok(task(e, id).closed_at);

  // A PR merged from another branch is not the run's: the run's task stays open, and you are told.
  toNextDue(e);
  e.cb('tick');
  const id2 = runsOf(e, 'auto').at(-1)!.task_id!;
  bare(42, { state: 'MERGED', mergedAt: '2026-12-01T00:00:00Z', mergeCommit: { oid: head }, headRefName: 'feat/someone-else' });
  e.cb('pr', '--task', id2, '--url', 'https://github.com/acme/demo/pull/42', '--as', 'fake-worker');
  e.cb('done', '--task', id2, '--as', 'fake-worker', '--note-file', report);
  e.cb('tick');
  e.cb('tick');
  assert.ok(!task(e, id2).closed_at, 'not closed on a merge of someone else\'s branch');
  assert.match(e.cb('attention'), new RegExp(`Callboard does not merge ${id2.replace('.', '\\.')}'s work by itself \\(schedule auto, auto-merge\\): PR #42 is from feat/someone-else on acme/demo, not the run's branch`));
});

test('a scheduled merge whose answer was lost is read from the PR first: merged, so it is not merged again, and the task closes', (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const brief = workspace(e);
  e.cb('config', 'set', 'pr-poll', '0');
  e.cb('schedule', 'add', 'auto', '--initiative', 'ops', '--every', 'day', '--after', '06:00', '--brief-file', brief, '--template', 'fakesolo', '--pr', 'auto-merge');
  toNextDue(e);
  e.cb('tick');
  const id = runsOf(e, 'auto')[0]!.task_id!;
  gh.pr(11, { head: e.git('rev-parse', 'main'), checks: 'passing', headRef: task(e, id).branch });
  e.cb('pr', '--task', id, '--url', 'https://github.com/acme/demo/pull/11', '--as', 'fake-worker');
  const report = join(e.dir, 'report.md');
  writeFileSync(report, 'Ran the routine; PR open.\n');
  e.cb('done', '--task', id, '--as', 'fake-worker', '--note-file', report);
  gh.lose('merge');
  for (let i = 0; i < 4; i++) e.cb('tick');
  assert.equal(gh.calls().filter((c) => c.startsWith('pr merge')).length, 1);
  assert.ok(task(e, id).closed_at, 'the poll found it merged');
  assert.doesNotMatch(e.cb('attention'), /schedule-merge/);
});

test('a due run whose branch name origin is slow to answer for is queued by the pass that has the answer, once', async (t) => {
  const e = setup(t);
  fakeGh(e);
  const brief = workspace(e);
  e.cb('schedule', 'add', 'slow', '--initiative', 'ops', '--every', 'day', '--after', '06:00', '--brief-file', brief, '--template', 'fakesolo');
  toNextDue(e);
  // A git whose ls-remote waits until the test lets it go.
  const gate = join(e.dir, 'ls-remote-open');
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const bin = join(e.dir, 'git-bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'git'), `#!/bin/sh\n[ "$1" = ls-remote ] && while [ ! -e '${gate}' ] && [ -d '${bin}' ]; do sleep 0.05; done\nexec '${real}' "$@"\n`, { mode: 0o755 });
  e.env['PATH'] = `${bin}:${e.env['PATH'] ?? ''}`;
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '0';
  e.cb('tick');
  assert.equal(runsOf(e, 'slow').length, 0, 'neither queued nor recorded as an error');
  writeFileSync(gate, '');
  await e.tickUntil('the run', () => runsOf(e, 'slow').length);
  e.cb('tick');
  assert.deepEqual(runsOf(e, 'slow').map((r) => r.status), ['queued']);
  assert.equal(rows(e, "SELECT 1 FROM events WHERE kind = 'error'").length, 0);
});

for (const [how, lost] of [['its answer comes in a later pass', false], ['its process is gone with no answer', true]] as const) {
  test(`a scheduled merge that ends between passes is not sent again before the PR is read afresh (${how})`, async (t) => {
    const e = setup(t);
    const gh = fakeGh(e);
    const brief = workspace(e);
    // No poll comes due by itself: only the read the merge asks for.
    e.cb('config', 'set', 'pr-poll', '600');
    e.cb('schedule', 'add', 'auto', '--initiative', 'ops', '--every', 'day', '--after', '06:00', '--brief-file', brief, '--template', 'fakesolo', '--pr', 'auto-merge');
    toNextDue(e);
    e.cb('tick');
    const id = runsOf(e, 'auto')[0]!.task_id!;
    gh.pr(11, { head: e.git('rev-parse', 'main'), checks: 'passing', headRef: task(e, id).branch });
    e.cb('pr', '--task', id, '--url', 'https://github.com/acme/demo/pull/11', '--as', 'fake-worker');
    e.cb('tick');
    const report = join(e.dir, 'report.md');
    writeFileSync(report, 'Ran the routine; PR open.\n');
    e.cb('done', '--task', id, '--as', 'fake-worker', '--note-file', report);
    if (lost) gh.lose('merge');
    e.env['CALLBOARD_GITHUB_WAIT_MS'] = '0';
    // Held, so that it cannot end in the pass that starts it.
    gh.hold('pr merge');
    e.cb('tick');
    assert.match(e.cb('status', id), /^ {4}Schedule not merged yet: merging PR #11 of ops\.1, begun at \S+Z, is not settled yet$/m);
    gh.hold(null);
    await waitFor('GitHub to merge it', () => gh.view(11)['state'] === 'MERGED', { env: e });
    const call = rows<{ id: number }>(e, "SELECT id FROM github_calls WHERE step = 'merge'")[0]!.id;
    if (!lost) await waitFor('its answer on file', () => existsSync(join(e.home, 'github', String(call), 'status')), { env: e });
    else await waitFor('its processes to end', () => !processesOf(e.home).some((p) => p.cmd.includes('pr merge')), { env: e });
    e.env['CALLBOARD_GITHUB_WAIT_MS'] = '60000';
    for (let i = 0; i < 4; i++) e.cb('tick');
    assert.equal(gh.calls().filter((c) => c.startsWith('pr merge')).length, 1);
    assert.ok(task(e, id).closed_at, 'the read found it merged');
  });
}

/** A due auto-merge pair run in a repository whose full check CI runs, and which keeps a journal if asked. */
function ciPairRun(e: Env, files: Record<string, string> = {}): { gh: ReturnType<typeof fakeGh>; id: string } {
  const gh = fakeGh(e, { here: true });
  writeFileSync(join(e.repo, 'package.json'), JSON.stringify({ name: 'demo', private: true, scripts: { check: 'true' } }));
  writeFileSync(join(e.repo, 'check-scope.json'), JSON.stringify({ quick: 'true', unit: ['test/*.test.ts'], classes: [{ name: 'docs', paths: ['docs/**'], check: 'quick', tests: ['test/docs.test.ts'] }, { name: 'code', paths: ['**'], check: 'full' }] }));
  for (const [f, text] of Object.entries({ 'test/docs.test.ts': '', ...files })) {
    mkdirSync(join(e.repo, f, '..'), { recursive: true });
    writeFileSync(join(e.repo, f), text);
  }
  e.git('add', '.');
  e.git('commit', '-qm', 'Declare the checks');
  basicInitiative(e, { profileDir: e.profile('acme'), delivery: 'on' });
  e.cb('config', 'set', 'pr-poll', '0');
  e.cb('pref', 'set', '--repo', e.repo, 'pr.draft-at-convergence', 'on');
  e.cb('pref', 'set', '--repo', e.repo, 'check.full', 'ci', '--because', 'CI is free here');
  const brief = join(e.dir, 'brief.md');
  writeFileSync(brief, 'Update the dependencies changed from {{since}} to {{until}}.\n');
  e.cb('schedule', 'add', 'deps', '--initiative', 'demo', '--every', 'day', '--after', '06:00', '--brief-file', brief, '--template', 'fakepair', '--pr', 'auto-merge');
  toNextDue(e);
  e.cb('tick');
  const id = runsOf(e, 'deps')[0]!.task_id!;
  return { gh, id };
}

test('where CI runs the full check, a pair run under auto-merge merges only on CI\'s pass, or a full check here, for its head and the base as it is now; green checks of an older base, no checks after 10 minutes, or a quick check do not', async (t) => {
  const e = setup(t);
  const { gh, id } = ciPairRun(e);
  const s = seededPair(e, id);
  const head = s.commit('deps.txt', 'v2\n', 'Update the dependencies');
  s.submit();
  s.review('converged');
  await e.tickUntil('the draft', () => rows(e, 'SELECT 1 FROM prs WHERE task_id = ?', id).length === 1);
  const n = rows<{ number: number }>(e, 'SELECT number FROM prs WHERE task_id = ?', id)[0]!.number;
  e.git('push', '-q', 'origin', 'main');
  const base = e.git('rev-parse', 'main');
  const ran = (on: string, run: number) => ({ run, checked: { head, base: on }, jobs: [{ id: run * 10, name: 'build', result: 'passed' as const, minutes: 5 }] });
  gh.pr(n, { head, base, checks: 'passing', headRef: s.branch, ci: ran(base, 1) });
  await e.tickUntil('the PR-body prompt', () => rows(e, "SELECT 1 FROM handoffs WHERE task_id = ? AND kind = 'pr-body'", id).length === 1);
  const merges = () => gh.calls().filter((c) => c.startsWith('pr merge'));
  const ticks = (k = 3) => { for (let i = 0; i < k; i++) e.cb('tick'); };

  // Main moves before the approval: CI's pass is on the old base, and every check is still green.
  const moved = e.git('commit-tree', '-p', 'main', '-m', 'main moves on', 'main^{tree}');
  e.git('push', '-q', 'origin', `${moved}:refs/heads/main`);
  e.cb('answer', `Q${s.askPrBody().id}`, '--approve');
  await e.tickUntil('the approved PR', () => gh.view(n)['isDraft'] === false);
  gh.set(n, { mergeable: 'MERGEABLE' });
  ticks();
  assert.deepEqual(merges(), [], 'not on green checks of an older base');
  assert.doesNotMatch(e.cb('attention'), /\[schedule-merge\]/, 'it waits for the run Callboard asks for by itself');
  assert.deepEqual(gh.asked().map((a) => a.inputs['base']), [moved]);
  // For a parked task Callboard asks for none, so its merge waits for the developer.
  const inDb = (sql: string) => { const d = openDb(join(e.home, 'callboard.db')); d.exec(sql); d.close(); };
  inDb(`DELETE FROM ci_runs; UPDATE tasks SET parked_at = '${new Date(clockNow(e)).toISOString()}' WHERE id = '${id}'`);
  ticks();
  assert.equal(gh.asked().length, 1);
  assert.match(e.cb('attention'), new RegExp(`\\[schedule-merge\\][\\s\\S]*CI passed on PR #${n} merged with main at ${base.slice(0, 12)}, and main is at ${moved.slice(0, 12)} now`));
  inDb(`UPDATE tasks SET parked_at = NULL WHERE id = '${id}'`);
  ticks();
  assert.equal(gh.asked().length, 2);
  // That one is refused: nothing more is coming, so the developer decides.
  inDb("UPDATE ci_runs SET run = NULL, outcome = 'refused', why = 'gh: Not Found (HTTP 404)', ended_at = asked_at");
  ticks();
  assert.deepEqual(merges(), []);
  assert.match(e.cb('attention'), new RegExp(`\\[schedule-merge\\][\\s\\S]*GitHub refused to start the run of CI on PR #${n}: gh: Not Found[\\s\\S]*callboard ci run ${id}`));
  // Nor does another PR's run, which ends the stop there, bring this one a result.
  inDb(`INSERT INTO ci_runs (request, task_id, repo, branch, head, base_ref, base, asked_by, asked_at, sent_at, run, outcome, ended_at)
    SELECT 'other', task_id, repo, 'feat/other', '${'e'.repeat(40)}', base_ref, base, 'developer', asked_at, sent_at, '9700', 'passed', asked_at FROM ci_runs LIMIT 1`);
  ticks();
  assert.match(e.cb('attention'), new RegExp(`\\[schedule-merge\\][\\s\\S]*GitHub refused to start the run of CI on PR #${n}`));

  // No check on the head at all, for longer than the wait.
  gh.pr(n, { head, base: moved, checks: 'passing', headRef: s.branch });
  gh.set(n, { statusCheckRollup: [] });
  ticks();
  advance(e, 11 * 60_000);
  ticks();
  assert.deepEqual(merges(), [], 'not on a head no check reported on');
  // Nor on a quick check of the head.
  e.git('checkout', '-q', '--detach', head);
  assert.equal(e.cbRaw({}, 'check', '--task', id, '--quick').status, 0);
  ticks();
  assert.deepEqual(merges(), [], 'not on a quick check');
  // CI passes on the base as polled, but main moves again before the merge, which a question of the author's held up.
  e.cb('ask', '--task', id, '--as', 'fake-author', 'Which one?');
  gh.pr(n, { head, base: moved, checks: 'passing', headRef: s.branch, ci: ran(moved, 3) });
  ticks();
  e.cb('config', 'set', 'pr-poll', '3600');
  ticks(1);
  const later = e.git('commit-tree', '-p', moved, '-m', 'main moves again', 'main^{tree}');
  e.git('push', '-q', 'origin', `${later}:refs/heads/main`);
  e.cb('answer', rows<{ id: number }>(e, "SELECT id FROM questions WHERE task_id = ? AND kind IS NULL", id).map((x) => `Q${x.id}`)[0]!, 'the first');
  assert.match(e.cb('status', id), new RegExp(`^ {4}Schedule not merged yet: nothing is known to hold PR #${n}; Callboard's next pass takes it up$`, 'm'));
  ticks(1);
  assert.deepEqual(merges(), [], 'not on a base that moved since the poll');
  e.cb('config', 'set', 'pr-poll', '0');
  gh.pr(n, { head, base: later, checks: 'passing', headRef: s.branch, ci: ran(later, 4) });
  await e.tickUntil('the merge', () => merges().length > 0);
  assert.equal(merges().length, 1);
  assert.match(merges()[0]!, new RegExp(`--match-head-commit ${head}$`));
});

test('where CI runs the full check, an auto-merge goes on the pass of a run asked for on the base as it is now, and not while it runs, after it failed, or on a stacked one', async (t) => {
  const e = setup(t);
  const { gh, id } = ciPairRun(e);
  const s = seededPair(e, id);
  const head = s.commit('deps.txt', 'v2\n', 'Update the dependencies');
  s.submit();
  s.review('converged');
  await e.tickUntil('the draft', () => rows(e, 'SELECT 1 FROM prs WHERE task_id = ?', id).length === 1);
  const n = rows<{ number: number }>(e, 'SELECT number FROM prs WHERE task_id = ?', id)[0]!.number;
  const base = e.git('rev-parse', 'main');
  const moved = e.git('commit-tree', '-p', 'main', '-m', 'main moves on', 'main^{tree}');
  e.git('push', '-q', 'origin', `${moved}:refs/heads/main`);
  gh.pr(n, { head, base, checks: 'passing', headRef: s.branch, ci: { run: 1, checked: { head, base }, jobs: [{ id: 10, name: 'build', result: 'passed', minutes: 5 }] } });
  await e.tickUntil('the PR-body prompt', () => rows(e, "SELECT 1 FROM handoffs WHERE task_id = ? AND kind = 'pr-body'", id).length === 1);
  e.cb('answer', `Q${s.askPrBody().id}`, '--approve');
  await e.tickUntil('the approved PR', () => gh.view(n)['isDraft'] === false);
  gh.set(n, { mergeable: 'MERGEABLE' });
  const merges = () => gh.calls().filter((c) => c.startsWith('pr merge')).length;
  const ticks = () => { for (let i = 0; i < 3; i++) e.cb('tick'); };
  const ask = () => { e.cb('ci', 'run', id); ticks(); return gh.asked().at(-1)!.id; };
  const end = (run: number, result: 'passed' | 'failed') => { gh.run({ run, checked: { head, base: moved }, jobs: [{ id: run * 10, name: 'build', result, minutes: 5 }] }); ticks(); };
  ticks();
  assert.equal(gh.asked().length, 1, 'Callboard asks for it by itself');
  const first = gh.asked()[0]!.id;
  assert.equal(merges(), 0, 'while it runs');
  assert.doesNotMatch(e.cb('attention'), /\[schedule-merge\]/);
  end(first, 'failed');
  assert.equal(merges(), 0);
  assert.doesNotMatch(e.cb('attention'), /\[schedule-merge\]/, 'its author has it');
  assert.equal(rows(e, "SELECT 1 FROM handoffs WHERE task_id = ? AND kind = 'checks'", id).length, 1);
  // The PR's own run, older than that one, passes on the same base, one of its jobs having waited for a runner until after it was asked for.
  const was = gh.view(n);
  const late = new Date(clockNow(e) + 60_000).toISOString();
  gh.pr(n, { head, base: moved, checks: 'passing', headRef: s.branch, ci: { run: 5, checked: { head, base: moved }, attemptAt: '2026-12-05T10:00:00Z', jobs: [{ id: 50, name: 'build', result: 'passed', minutes: 5 }, { id: 51, name: 'tests', result: 'passed', startedAt: late }] } });
  gh.set(n, { title: was['title'], body: was['body'], isDraft: false, mergeable: 'MERGEABLE' });
  ticks();
  assert.equal(rows(e, "SELECT 1 FROM prs WHERE task_id = ? AND ci_json LIKE '%runConclusion%tests%'", id).length, 1, 'read');
  assert.equal(merges(), 0, 'not on an older run, though a job of it started later');
  // That run started again passes, and then the next one asked for, started again too, fails, all before Callboard reads either.
  const again = ask();
  const [then, next] = [2, 4].map((min) => new Date(clockNow(e) + min * 60_000).toISOString()) as [string, string];
  gh.pr(n, { head, base: moved, checks: 'passing', headRef: s.branch, ci: { run: 5, checked: { head, base: moved }, attemptAt: then, jobs: [{ id: 52, name: 'build', result: 'passed', startedAt: then, attempt: 2 }] } });
  gh.set(n, { title: was['title'], body: was['body'], isDraft: false, mergeable: 'MERGEABLE' });
  gh.run({ run: again, checked: { head, base: moved }, attemptAt: next, jobs: [{ id: again * 10 + 1, name: 'build', result: 'failed', startedAt: next, attempt: 2 }] });
  ticks();
  assert.equal(rows(e, "SELECT 1 FROM ci_runs WHERE outcome = 'failed'").length, 2, 'read');
  assert.equal(merges(), 0, 'not on a pass older than the latest attempt, which failed');
  advance(e, 10 * 60_000);
  // Another task's PR, merged first: its pass says nothing of this one alone.
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/first', '--title', 'First', '--brief', 'x');
  const other = rows<{ id: string }>(e, "SELECT id FROM tasks WHERE branch = 'feat/first'")[0]!.id;
  e.cb('assign', other, '--role', 'author', '--agent', 'other-author', '--harness', 'fake', '--profile', e.profile('acme'));
  const ahead = e.git('commit-tree', '-p', moved, '-m', 'first', `${moved}^{tree}`);
  e.git('push', '-q', 'origin', `${ahead}:refs/heads/feat/first`);
  e.cb('pr', '--task', other, '--url', 'https://github.com/acme/demo/pull/90', '--as', 'other-author');
  gh.pr(90, { head: ahead, headRef: 'feat/first' });
  ticks();
  e.cb('ci', 'run', id, '--after', other);
  ticks();
  const stacked = gh.asked().at(-1)!;
  assert.equal(stacked.inputs['after'], ahead);
  gh.run({ run: stacked.id, checked: { head, base: moved, after: ahead, tree: 'f'.repeat(40) }, jobs: [{ id: 7, name: 'build', result: 'passed', minutes: 5 }] });
  ticks();
  assert.equal(rows(e, "SELECT 1 FROM ci_runs WHERE outcome = 'passed'").length, 1);
  assert.equal(merges(), 0, 'not on a stacked pass');
  end(ask(), 'passed');
  await e.tickUntil('the merge', () => merges() === 1);
});

test('where CI runs the full check, a journal close that an auto-merge waits on shows as [ci] when CI never starts on it, or passes without saying what it checked, though its quick check passed', async (t) => {
  const e = setup(t);
  const { gh, id } = ciPairRun(e, { 'docs/journal/README.md': '# Journal\n' });
  const s = seededPair(e, id);
  const entry = 'docs/journal/2026-12-06-deps.md';
  s.commit(entry, '---\nstatus: open\nprs: []\n---\n# Deps\n', 'Update the dependencies');
  const first = s.commit('deps.txt', 'v2\n', 'Move the versions');
  s.submit();
  s.review('converged');
  await e.tickUntil('the draft', () => rows(e, 'SELECT 1 FROM prs WHERE task_id = ?', id).length === 1);
  const n = rows<{ number: number }>(e, 'SELECT number FROM prs WHERE task_id = ?', id)[0]!.number;
  e.git('push', '-q', 'origin', 'main');
  const base = e.git('rev-parse', 'main');
  const ran = (head: string, run: number, notice = true) => ({ run, checked: { head, base }, jobs: [{ id: run * 10, name: 'build', result: 'passed' as const, minutes: 5, ...(notice ? {} : { notice: false as const }) }] });
  gh.pr(n, { head: first, base, checks: 'passing', headRef: s.branch, ci: ran(first, 1) });
  await e.tickUntil('the PR-body prompt', () => rows(e, "SELECT 1 FROM handoffs WHERE task_id = ? AND kind = 'pr-body'", id).length === 1);
  e.cb('answer', `Q${s.askPrBody().id}`, '--approve');
  await e.tickUntil('the journal prompt', () => rows(e, "SELECT 1 FROM handoffs WHERE task_id = ? AND kind = 'journal'", id).length === 1);

  const close = s.commit(entry, `---\nstatus: shipped\nprs: [${n}]\n---\n# Deps\n`, 'Close the journal entry');
  e.git('checkout', '-q', '--detach', close);
  assert.match(e.cbRaw({}, 'check', '--task', id, '--quick').out, /`true` passed on a clean tree/);
  s.submit();
  await e.tickUntil('the close pushed', () => rows(e, "SELECT 1 FROM publishes WHERE task_id = ? AND step = 'push' AND status = 'done' AND commit_sha = ?", id, close).length === 1);
  const ticks = () => { for (let i = 0; i < 3; i++) e.cb('tick'); };
  gh.pr(n, { head: close, base, checks: 'passing', headRef: s.branch });
  gh.set(n, { statusCheckRollup: [] });
  ticks();
  assert.doesNotMatch(e.cb('attention'), /\[ci\]/);
  advance(e, 11 * 60_000);
  ticks();
  assert.match(e.cb('attention'), new RegExp(`\\[ci\\][\\s\\S]*CI has not started on ${close.slice(0, 10)}[\\s\\S]*the merge waits for it`));
  gh.pr(n, { head: close, base, checks: 'passing', headRef: s.branch, ci: ran(close, 2, false) });
  ticks();
  // Callboard asks for one run by itself; one that says no more leaves it to the developer.
  assert.equal(gh.asked().length, 1);
  gh.run({ run: 9501, jobs: [{ id: 95010, name: 'build', result: 'passed', minutes: 5 }] });
  ticks();
  assert.equal(gh.asked().length, 1);
  assert.match(e.cb('attention'), /\[ci\][\s\S]*\(run 9501\) passed, but build names no commits it checked/);
  assert.equal(gh.calls().filter((c) => c.startsWith('pr merge')).length, 0);
  gh.pr(n, { head: close, base, checks: 'passing', headRef: s.branch, ci: ran(close, 9600) });
  await e.tickUntil('the merge', () => gh.calls().some((c) => c.startsWith('pr merge')));
});
