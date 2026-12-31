// callboard schedule edit through the CLI, with no session: a schedule's
// brief and time change in place, and its runs, its window, and {{previous}}
// stay; a run already queued keeps its brief; after a change of time no run
// comes twice and none that came due is lost, whichever way it catches up;
// and only the developer edits. The rule for the next due time is checked by
// itself in test/schedule.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { advance, clockNow, rows, setup, type Cleanup, type Env } from './helpers.ts';
import { openDb, setUp } from '../src/db.ts';
import { scheduledCtx } from '../src/schedule.ts';
import { dueAfter, parseCadence, type Cadence } from '../src/core/schedule.ts';

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString();
const shown = (ms: number) => `${iso(ms).slice(0, 10)} ${iso(ms).slice(11, 16)} UTC`;

interface Run { due_at: string; since: string; status: string; task_id: string | null; missed: number }
const runsOf = (e: Env) => rows<Run>(e, 'SELECT * FROM schedule_runs ORDER BY due_at, id');
const dues = (e: Env) => runsOf(e).map((r) => r.due_at);
const briefOf = (e: Env, id: string) => rows<{ brief: string }>(e, 'SELECT brief FROM tasks WHERE id = ?', id)[0]!.brief;
const row = (e: Env) => rows<Record<string, unknown>>(e, 'SELECT * FROM schedules')[0]!;

/** Moves the clock to that time, a second past it, and runs a pass. */
function passAt(e: Env, ms: number): void {
  goTo(e, ms);
  e.cb('tick');
}
function goTo(e: Env, ms: number): void {
  advance(e, ms + 1000 - clockNow(e));
}

/** The last run's task finishes with a report, and closes. */
function finish(e: Env, text: string): void {
  const id = runsOf(e).at(-1)!.task_id!;
  const f = join(e.dir, 'report.md');
  writeFileSync(f, text);
  e.cb('done', '--task', id, '--as', 'fake-worker', '--note-file', f);
  e.cb('tick');
  e.cb('close', id);
  e.cb('tick');
}

/** A schedule "notes" whose first run came at its first due time and finished; returns that time. */
function ranOnce(t: Cleanup, when: string[], cad: Cadence, more: string[] = []): { e: Env; first: number } {
  const e = setup(t);
  e.cb('workspace', 'set', 'acme', '--fake', e.profile('acme'));
  e.cb('initiative', 'add', 'ops', '--workspace', 'acme', '--name', 'Maintenance', '--goal', 'Routine upkeep', '--repo', e.repo, '--delivery', 'on');
  e.cb('template', 'set', 'fakesolo', '--worker', 'fake');
  const brief = join(e.dir, 'brief.md');
  writeFileSync(brief, 'Old brief.\nLast time: {{previous}}\n');
  e.cb('schedule', 'add', 'notes', '--initiative', 'ops', ...when, '--brief-file', brief, '--template', 'fakesolo', ...more);
  const first = dueAfter(cad, clockNow(e));
  passAt(e, first);
  assert.deepEqual(dues(e), [iso(first)]);
  finish(e, 'Three findings.\n');
  return { e, first };
}
const AT2 = ['--every', 'day', '--after', '02:00'];
const DAILY2 = parseCadence({ every: 'day', after: '02:00' });
const SUN2 = ['--every', 'week', '--on', 'sun', '--after', '02:00'];
const SUNDAY2 = parseCadence({ every: 'week', on: 'sun', after: '02:00' });

test('an edit of the brief and the time keeps the runs, the window, and {{previous}}; the next run is the next day, not a second one the same day; show says when the brief changed', (t) => {
  const { e, first } = ranOnce(t, AT2, DAILY2);
  assert.match(e.cb('schedule', 'show', 'notes'), /\nThe brief, as saved when the schedule was added, [^\n]+ \(/);
  goTo(e, first + 8 * HOUR);
  const brief = join(e.dir, 'new.md');
  writeFileSync(brief, 'New brief, from {{since}}.\nLast time: {{previous}}\n');
  const next = first + DAY + 4 * HOUR;
  const out = e.cb('schedule', 'edit', 'notes', '--brief-file', brief, '--after', '06:00');
  assert.match(out, /^schedule notes \(S1\) edited: its brief; every day after 06:00 UTC, was every day after 02:00 UTC$/m);
  assert.match(out, new RegExp(`its next run is due ${shown(next)}, and covers from ${iso(first)}`));
  const changed = row(e)['brief_changed_at'] as string;
  const show = e.cb('schedule', 'show', 'notes');
  assert.ok(show.includes(`\nThe brief, last changed ${changed} (`), show);
  assert.match(show, /ops\.1 succeeded/, 'the history is there');
  e.cb('tick');
  assert.equal(dues(e).length, 1, 'no second run on the day that had one');
  passAt(e, next);
  assert.deepEqual(dues(e), [iso(first), iso(next)]);
  const second = runsOf(e)[1]!;
  assert.equal(second.since, iso(first));
  assert.match(briefOf(e, second.task_id!), new RegExp(`^New brief, from ${iso(first)}\\.\nLast time: ops\\.1 \\(due [\\s\\S]*its report:\nThree findings\\.`));

  // With that run open, another edit leaves its brief alone, and says so.
  const before = briefOf(e, second.task_id!);
  writeFileSync(brief, 'Third brief.\n');
  assert.match(e.cb('schedule', 'edit', 'notes', '--brief-file', brief), /ops\.2 is still open, and keeps the brief it has/);
  assert.equal(briefOf(e, second.task_id!), before);
  assert.equal(row(e)['brief'], 'Third brief.\n');
  // The same again changes nothing, the time of the change included.
  const kept = row(e);
  assert.match(e.cb('schedule', 'edit', 'notes', '--brief-file', brief, '--after', '6:00'), /^nothing changed: /m);
  assert.deepEqual(row(e), kept);
});

test('a new time that has passed today, before today\'s run, is due at once, so the day is not dropped', (t) => {
  const { e, first } = ranOnce(t, AT2, DAILY2);
  goTo(e, first + 23 * HOUR);
  const due = first + 22.5 * HOUR;
  assert.match(e.cb('schedule', 'edit', 'notes', '--after', '00:30'), new RegExp(`its next run is due ${shown(due)} \\(due now: the watcher queues it on its next pass\\)`));
  e.cb('tick');
  assert.deepEqual(dues(e), [iso(first), iso(due)]);
});

for (const how of ['latest', 'all']) {
  test(`a weekly schedule made daily starts at the next daily time, and a week overdue is still run (--catch-up ${how})`, (t) => {
    const { e, first } = ranOnce(t, SUN2, SUNDAY2, ['--catch-up', how]);
    const wednesday = first + 3 * DAY + 8 * HOUR;
    goTo(e, wednesday);
    e.cb('schedule', 'edit', 'notes', '--every', 'day');
    e.cb('tick');
    assert.equal(dues(e).length, 1, 'the days before the edit were never due');
    e.cb('schedule', 'edit', 'notes', '--every', 'week', '--on', 'sun');
    // The watcher is away over the next Sunday.
    goTo(e, wednesday + 7 * DAY);
    e.cb('schedule', 'edit', 'notes', '--every', 'day');
    e.cb('tick');
    assert.deepEqual(dues(e), [iso(first), iso(first + 7 * DAY)]);
    assert.equal(runsOf(e)[1]!.missed, 0);
    finish(e, 'Sunday\'s.\n');
    assert.equal(dues(e).length, 2, 'not Monday, Tuesday, or Wednesday');
    passAt(e, first + 11 * DAY);
    assert.deepEqual(dues(e).at(-1), iso(first + 11 * DAY), 'then Thursday');
    assert.equal(dues(e).length, 3);
  });

  test(`an overdue day survives an edit to weekly and back before any pass (--catch-up ${how})`, (t) => {
    const { e, first } = ranOnce(t, AT2, DAILY2, ['--catch-up', how]);
    goTo(e, first + DAY + 8 * HOUR);
    e.cb('schedule', 'edit', 'notes', '--every', 'week', '--on', 'sun');
    e.cb('schedule', 'edit', 'notes', '--every', 'day');
    e.cb('tick');
    assert.deepEqual(dues(e), [iso(first), iso(first + DAY)]);
    finish(e, 'Done.\n');
    assert.equal(dues(e).length, 2);
    passAt(e, first + 2 * DAY);
    assert.deepEqual(dues(e).at(-1), iso(first + 2 * DAY));
  });
}

test('a time that came between two edits stays owed: 02:00 to 00:30 to 03:00 at 01:00 queues 00:30, then the next day\'s 03:00', (t) => {
  const { e, first } = ranOnce(t, AT2, DAILY2);
  goTo(e, first + 23 * HOUR);
  e.cb('schedule', 'edit', 'notes', '--after', '00:30');
  e.cb('schedule', 'edit', 'notes', '--after', '03:00');
  e.cb('tick');
  assert.deepEqual(dues(e), [iso(first), iso(first + 22.5 * HOUR)]);
  finish(e, 'Done.\n');
  passAt(e, first + DAY + HOUR);
  assert.equal(dues(e).length, 2, 'not 03:00 the same day');
  passAt(e, first + 2 * DAY + HOUR);
  assert.deepEqual(dues(e).at(-1), iso(first + 2 * DAY + HOUR));
});

test('what edit and show say comes next is what the next pass does: with a run open, under both ways of catching up, and with several due times overdue', (t) => {
  const { e, first } = ranOnce(t, AT2, DAILY2);
  const nextLine = () => /^ {2}Next {7}(.*)$/m.exec(e.cb('schedule', 'show', 'notes'))![1];
  // Three due times overdue, nothing open: one run, at the last of them.
  goTo(e, first + 3 * DAY + HOUR);
  const third = `${shown(first + 3 * DAY)} (due now: the watcher queues it on its next pass)`;
  assert.ok(e.cb('schedule', 'edit', 'notes', '--title', 'A').includes(`its next run is due ${third}, and covers from ${iso(first)}`));
  assert.equal(nextLine(), third);
  e.cb('tick');
  assert.deepEqual(dues(e), [iso(first), iso(first + 3 * DAY)]);
  // That run open: under latest, the next pass skips what is due.
  goTo(e, first + 4 * DAY + HOUR);
  const skip = `${shown(first + 4 * DAY)} (due now, but ops.2 is still open: the watcher skips it on its next pass)`;
  const out = e.cb('schedule', 'edit', 'notes', '--title', 'B');
  assert.ok(out.includes(`its next run is due ${skip}`), out);
  assert.match(out, /ops\.2 is still open, and keeps the brief it has; a due time that comes while it is open is skipped/);
  assert.equal(nextLine(), skip);
  // Under all, it waits for that run to close.
  const wait = `${shown(first + 4 * DAY)} (due now: the watcher queues it once ops.2 closes)`;
  const all = e.cb('schedule', 'edit', 'notes', '--catch-up', 'all');
  assert.ok(all.includes(`its next run is due ${wait}`), all);
  assert.match(all, /the next run waits until it closes/);
  assert.equal(nextLine(), wait);
  e.cb('tick');
  assert.equal(dues(e).length, 2);
  goTo(e, first + 5 * DAY + HOUR);
  e.cb('close', 'ops.2', '--abandon', '--reason', 'enough');
  assert.equal(nextLine(), `${shown(first + 4 * DAY)} (due now: the watcher queues it on its next pass)`, 'under all, the oldest first');
  e.cb('tick');
  assert.deepEqual([dues(e).at(-1), runsOf(e).at(-1)!.status], [iso(first + 4 * DAY), 'queued']);
  // Back to latest with that run open: a pass skips.
  assert.match(e.cb('schedule', 'edit', 'notes', '--catch-up', 'latest'), /the watcher skips it on its next pass/);
  e.cb('tick');
  assert.equal(runsOf(e).at(-1)!.status, 'skipped');
});

test('a change of zone leaves each run its date: in the text its session starts with, status, show, and what the next run is told', (t) => {
  const { e, first } = ranOnce(t, AT2, DAILY2);
  const day = (ms: number) => iso(ms).slice(0, 10);
  passAt(e, first + DAY);
  // 02:00 UTC is the evening before in Los Angeles.
  e.cb('schedule', 'edit', 'notes', '--tz', 'America/Los_Angeles');
  const title = rows<{ title: string }>(e, "SELECT title FROM tasks WHERE id = 'ops.2'")[0]!.title;
  assert.equal(title, `notes (due ${day(first + DAY)})`);
  const db = openDb(join(e.home, 'callboard.db'));
  assert.equal(scheduledCtx(db, 'ops.2')!.due, day(first + DAY), 'as the title and the branch have it');
  db.close();
  assert.match(e.cb('status', 'ops.2'), new RegExp(`Run of schedule notes, due ${day(first + DAY)},`));
  const show = e.cb('schedule', 'show', 'notes');
  assert.ok(show.includes(`due ${day(first)}: ops.1 succeeded`), show);
  finish(e, 'Second.\n');
  goTo(e, first + 3 * DAY);
  e.cb('tick');
  const third = runsOf(e).at(-1)!.task_id!;
  assert.equal(third, 'ops.3');
  assert.ok(briefOf(e, third).includes(`Last time: ops.2 (due ${day(first + DAY)}, `), briefOf(e, third));
});

test('runs from before their zone was kept get their schedule\'s at the upgrade, also when the upgrade was cut short and runs again', (t) => {
  const { e, first } = ranOnce(t, AT2, DAILY2);
  const db = openDb(join(e.home, 'callboard.db'));
  t.after(() => db.isOpen && db.close());
  const zones = () => rows<{ tz: string }>(e, 'SELECT tz FROM schedule_runs').map((r) => r.tz);
  db.exec('ALTER TABLE schedule_runs DROP COLUMN tz');
  db.exec("CREATE TRIGGER cut BEFORE UPDATE ON schedule_runs BEGIN SELECT RAISE(ABORT, 'cut short'); END");
  assert.throws(() => setUp(db), /cut short/);
  db.exec('DROP TRIGGER cut');
  setUp(db);
  assert.deepEqual(zones(), ['UTC']);
  e.cb('schedule', 'edit', 'notes', '--tz', 'America/Los_Angeles');
  setUp(db);
  assert.deepEqual(zones(), ['UTC'], 'and an upgrade after an edit changes none');
  db.close();
  assert.ok(e.cb('schedule', 'show', 'notes').includes(`due ${iso(first).slice(0, 10)}: ops.1 succeeded`));
});

test('a due time that came before a change of zone keeps its date, whether its run is queued, skipped, or cannot be', (t) => {
  const { e, first } = ranOnce(t, AT2, DAILY2);
  const day = (n: number) => iso(first + n * DAY).slice(0, 10);
  const last = () => rows<{ status: string; tz: string }>(e, 'SELECT status, tz FROM schedule_runs ORDER BY due_at DESC LIMIT 1').map((r) => [r.status, r.tz])[0];
  // Overdue, and two zones follow before the watcher acts.
  goTo(e, first + DAY + HOUR);
  const out = e.cb('schedule', 'edit', 'notes', '--tz', 'America/Los_Angeles');
  assert.ok(out.includes(`its next run is due ${shown(first + DAY)} (due now`), out);
  e.cb('schedule', 'edit', 'notes', '--tz', 'America/New_York');
  e.cb('tick');
  assert.deepEqual(last(), ['queued', 'UTC']);
  assert.deepEqual(rows(e, "SELECT title, branch FROM tasks WHERE id = 'ops.2'").map((r) => ({ ...(r as object) })), [{ title: `notes (due ${day(1)})`, branch: `notes-${day(1)}` }]);
  // Skipped: back at 02:00 UTC, due again with that run open, and moved before the pass.
  e.cb('schedule', 'edit', 'notes', '--tz', 'UTC');
  goTo(e, first + 2 * DAY + HOUR);
  e.cb('schedule', 'edit', 'notes', '--tz', 'America/Los_Angeles');
  e.cb('tick');
  assert.deepEqual(last(), ['skipped', 'UTC']);
  assert.ok(e.cb('schedule', 'show', 'notes').includes(`due ${day(2)}: skipped`));
  // Not queued: the repository is gone.
  e.cb('close', 'ops.2', '--abandon', '--reason', 'enough');
  e.cb('schedule', 'edit', 'notes', '--tz', 'UTC');
  goTo(e, first + 3 * DAY + HOUR);
  e.cb('schedule', 'edit', 'notes', '--tz', 'America/Los_Angeles');
  const db = openDb(join(e.home, 'callboard.db'));
  db.exec("UPDATE schedules SET repo = '/nowhere/at/all'");
  db.close();
  e.cb('tick');
  assert.deepEqual(last(), ['error', 'UTC']);
  assert.ok(e.cb('schedule', 'show', 'notes').includes(`due ${day(3)}: no task queued`));
});

test('an edit while paused owes nothing for the pause, and resuming does not run twice in a day', (t) => {
  const { e, first } = ranOnce(t, AT2, DAILY2);
  e.cb('schedule', 'pause', 'notes');
  goTo(e, first + 2 * HOUR);
  assert.match(e.cb('schedule', 'edit', 'notes', '--after', '06:00'), /it is paused: no run is queued until you resume it/);
  e.cb('schedule', 'resume', 'notes');
  passAt(e, first + 4 * HOUR);
  assert.equal(dues(e).length, 1, '06:00 comes four hours after the run at 02:00');
  passAt(e, first + DAY + 4 * HOUR);
  assert.deepEqual(dues(e), [iso(first), iso(first + DAY + 4 * HOUR)]);
  // Overdue, edited, then paused and resumed: a pause drops what was overdue, as without an edit.
  finish(e, 'Done.\n');
  goTo(e, first + 2 * DAY + 5 * HOUR);
  e.cb('schedule', 'edit', 'notes', '--after', '07:00');
  e.cb('schedule', 'pause', 'notes');
  e.cb('schedule', 'resume', 'notes');
  e.cb('tick');
  assert.equal(dues(e).length, 2);
});

test('the title, the model, starting, and catching up change for later runs; a refused edit changes nothing, and says why', (t) => {
  const { e } = ranOnce(t, AT2, DAILY2);
  const out = e.cb('schedule', 'edit', 'S1', '--workspace', 'acme', '--title', 'Tidy  notes', '--model', 'big', '--start', '--catch-up', 'all');
  assert.match(out, /edited: title "Tidy notes", was "notes"; model big, was the template's; each run starts once queued; catching up every missed due time/);
  assert.deepEqual([row(e)['title'], row(e)['model'], row(e)['start'], row(e)['catch_up'], row(e)['brief_changed_at']], ['Tidy notes', 'big', 1, 'all', null]);
  e.cb('schedule', 'edit', 'notes', '--no-model', '--no-start');
  assert.deepEqual([row(e)['model'], row(e)['start']], [null, 0]);
  const kept = row(e);
  const odd = join(e.dir, 'odd.md');
  writeFileSync(odd, 'Since {{when}}\n');
  const empty = join(e.dir, 'empty.md');
  writeFileSync(empty, ' \n');
  const refusals: [string[], RegExp][] = [
    [[], /name what to change/],
    [['--title', 'X', '--brief-file', odd], /the brief has \{\{when\}\}/],
    [['--brief-file', empty], /the brief is empty/],
    [['--title', ' '], /--title is empty/],
    [['--title', 'X', '--on', 'mon'], /--on names the day of a weekly schedule/],
    [['--title', 'X', '--after', '25:00'], /--after is a time of day/],
    [['--tz', 'Mars/Olympus'], /--tz is a time zone/],
    [['--catch-up', 'some'], /--catch-up is latest or all/],
    [['--start', '--no-start'], /--start and --no-start/],
    [['--model', 'm', '--no-model'], /--model and --no-model/],
    [['--title', 'X', '--pr', 'auto-merge'], /schedule edit does not change --pr: a run still open reads it from the schedule/],
    [['--template', 'pair'], /schedule edit does not change --template: a run still open reads it/],
    [['--repo', e.repo], /schedule edit does not change --repo: .*another schedule/],
    [['--from', '2026-01-01'], /schedule edit does not change --from: .*another schedule/],
  ];
  for (const [argv, why] of refusals) {
    const r = e.cbRaw({}, 'schedule', 'edit', 'notes', ...argv);
    assert.notEqual(r.status, 0, argv.join(' '));
    assert.match(r.out, why);
  }
  assert.match(e.cbRaw({}, 'schedule', 'edit', 'none', '--title', 'X').out, /no schedule none/);
  assert.deepEqual(row(e), kept);
  // A session, a delegate's too, may not edit.
  const as = { CALLBOARD_PARTICIPANT: 'ops.1.worker', CALLBOARD_TASK: 'ops.1', CALLBOARD_LAUNCH: '1' };
  assert.match(e.cbRaw(as, 'schedule', 'edit', 'notes', '--title', 'X').out, /this is the developer's action/);
  assert.deepEqual(row(e), kept);
});
