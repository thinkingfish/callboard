---
status: shipped
opened: 2026-12-31
updated: 2026-12-31
prs: [242]
---

# Change a schedule in place, and give a run its whole last report

Callboard task `callboard.266`, idea I449. Single-PR lifecycle: the branch
`schedule-edit` merges it. The plan was reviewed before any code (review
rounds 1 to 5).

## Goal

A nightly run can build on the one before it. The developer can change a
schedule's brief or time without losing its history, and a run can read all
of its last report.

## Decision Criteria

1. After `schedule edit`, the runs, the window, and `{{previous}}` are what
   they were. A run already queued keeps its brief.
2. A changed time neither drops a run nor makes two within half a period.
3. Only the developer can edit. A delegate or a session is refused.
4. A session, in a lane or not, on Claude Code or Codex, can read a last
   report of any length `callboard done` accepts, without a prompt for
   permission. The brief says where it is, and that what it shows is a part.

## Evidence

Both problems exist at `fe26427`, the tip of main on 2026-12-31. A throwaway
CLI test (a daily schedule, a first run that reported 6,009 characters, a
second run) showed:

- `schedule edit` prints the usage. `schedule add`, `list`, `show`, `pause`,
  `resume`, and `rm` are all there is.
- The second run's brief ends with `[… cut at 4096 characters]`, without the
  report's last words.

The pointer to `callboard report show` did not serve for two reasons:

- **The run never sees it.** It is only in the comment above
  `PREVIOUS_REPORT_MAX` in `src/schedule.ts`. The text a run gets says that
  the report was cut, and not where the rest is.
- **The command is refused.** `report show` is the developer's in `LANES`
  (`src/cli.ts`). Run as the second run's session, it answered "this is the
  developer's action". The rule is the same in a lane, where Callboard's
  database is not bound either (`laneFor` in `src/lanes.ts`).

So a better sentence alone would not do.

How the next due time is found today (`dueStep` and `nextDue`): the first
time of the cadence after the last run's due time, or after `counts_from`
(when the schedule was added or resumed) if that is later. With a changed
time, that doubles runs. A daily run at 02:00 has run on the 31st. At 10:00
its time becomes 06:00. The first 06:00 after the last due time is that same
day's, already past, so a second run would be queued at once.

## Design

### `callboard schedule edit <name> [--workspace W]`

| Option | Changes |
|---|---|
| `--brief-file F` | the brief (`-` reads stdin), with the checks `add` makes |
| `--every`, `--on`, `--after`, `--tz` | when it runs; what is not given stays |
| `--title`, `--model` or `--no-model`, `--start` or `--no-start`, `--catch-up` | what later runs get; `--no-model` returns to the template's model |

At least one is required. All given are checked first and saved in one
update, so an edit that is refused changes nothing. `--on` with a daily
cadence is refused, as in `add`. A daily schedule made weekly without `--on`
runs on Sundays, as in `add`.

The output says what changed, when the next run is due and from when it
covers, and, if a run is open, that it keeps the brief it has. An edit that
changes nothing says so.

Not offered, and refused by name with the reason:

- `--pr` and `--template`: Callboard reads both from the schedule while a run
  is open (`mergeStand`, `scheduledCtx`). An edit would change how an open
  run's PR merges, against what its session was told.
- `--initiative`, `--repo`, `--base`, `--branch-prefix`, `--reader`, `--from`:
  where the work goes, or where the history starts. That is another schedule.

The entry in `LANES` already makes any `schedule` subcommand but `list` and
`show` the developer's, and no delegation covers it. A test holds that.

### The next due time after a change

One rule, in the pure core, used by `dueStep` and `nextDue` alike: after a
run, the next due time is the first one **more than half a period after the
last run's due time** (12 hours for daily, 3.5 days for weekly).
`counts_from` still applies when it is later.

For an unchanged cadence this gives the due times of today, since the next
one is a whole period away (an hour more or less when clocks change). For a
changed one, daily, with the last run due on the 31st at 02:00:

| Changed at | New time | Next due | After the last |
|---|---|---|---|
| 31st 10:00 | 06:00 | 1st 06:00 | 28 h |
| 31st 10:00 | 20:00 | 31st 20:00 | 18 h |
| 31st 10:00 | 01:00 | 1st 01:00 | 23 h |
| 1st 01:00 | 00:30 | 1st 00:30, already past: queued on the next pass | 22.5 h |

- Runs around a change of time are half to one and a half periods apart. The
  window has no gap in any case, since it starts where the last successful run
  stopped. Pausing and resuming after an edit cannot double a run.
- Changing the time twice gives what the last change alone would, unless a due
  time came in between: under the first change's times, or under a weekly
  cadence made daily again. A time that came stays owed. For example, the last
  daily run was Monday 02:00, and on Tuesday at 01:00 the time becomes 00:30,
  then 03:00, before a pass. The first edit made Tuesday 00:30 due at once and
  said so. That run is still queued, and the next is Wednesday 03:00. The
  direct edit to 03:00 waits for Tuesday 03:00. Either way, Tuesday has one
  run.
- With no run yet, the first due time after `counts_from` stands. If the new
  time has passed since then, the first run is due at once.

**What the old times already owe is kept.** An edit of the cadence first
lists the old cadence's due times that have come and that no pass has acted
on, each with its zone, and adds them to those an earlier edit kept, in a new
column `schedules.owed_json`. The due times a pass acts on are then the kept ones
later than the last run, and after them the new cadence's, where "the last
run" in the rule above is the last of the kept ones if there are any. So
several edits before a pass lose none. `--catch-up all` runs each, and
`latest` runs once for all that have come, as today. A paused schedule owes
nothing: an edit keeps none, and `resume` clears the column, as it drops
overdue times today.

**Weekly to daily** also sets `counts_from` to now, since the days before the
edit were never due. Two cases, both weekly on Sunday at 02:00, made daily at
02:00 on a Wednesday at 10:00:

| Last run | Owed | `all` | `latest` |
|---|---|---|---|
| this Sunday | nothing | Thursday | Thursday |
| the Sunday before, watcher down since | this Sunday | this Sunday, then Thursday | the same; one run for both if no pass comes before Thursday 02:00 |

Daily to weekly and back, before any pass: the last daily run was Monday
02:00, and Tuesday's is overdue when both edits are made at 10:00. Tuesday is
kept by the first edit and still there after the second. The next daily run
is Wednesday 02:00.

Daily to weekly needs no step of its own: the first such day 3.5 to 10.5 days
after the last run.

Rejected: *one run per calendar date*, since 23:00 changed to 01:00 would run
two hours after the last one; *count from the edit*, since the last row of
the first table would lose the run of the 1st; and *move `counts_from` back to
the owed weekly time*, this plan's first form, since `all` would then also run
Monday, Tuesday, and Wednesday, and an edit to weekly and back would lose an
overdue day (review round 1).

A pass that is queueing a run while the edit is saved queues it with the
brief it read, as if it had come just before the edit. `pause` has the same
order today.

### When the brief last changed

A new column `schedules.brief_changed_at`, empty until an edit changes the
text. `schedule show` heads the brief with "last changed <time>", or "as saved
when the schedule was added, <time>". It comes with an upgrade step and a
schema fixture, as do the other new columns. Old briefs are not kept: each
run's task has the one it ran with.

### The whole last report, in a file

- A report over 4,096 characters is still shown up to there in
  `{{previous}}`. The cut line becomes: "[… the first 4096 of 6009 characters.
  The whole report is in <path>. Read that whole file before you start.]"
- The path is `<home>/previous-reports/<task>.md`, named for the run that
  reads it, so it is known when the brief is filled, before any launch.
- **The source is pinned when the run is queued.** `schedule_runs` gets
  `previous`, the text `{{previous}}` was filled with, and `previous_report`,
  the ID of the report behind it. The section on the schedule and the file
  take them from there. Today the section looks the last run up again at each
  launch, and reopening that run would drop it or select a later report
  (`reopenTask`, `runState`). A report's row is never deleted and its text
  never changes, so the pin holds through relaunch and reopen. A run with no
  earlier success is pinned too, with an empty `previous`. NULL means only a
  run queued before the upgrade, which is looked up as today.
- Each launch of the run's sessions writes the file from the database before
  the session starts. It writes a new file and renames it into place, so a
  session that has the old one open still reads all of it. A relaunch or a
  reopen writes it again. Closing the task removes it. The file is the report
  exactly as it was given, white space and line endings included.
- The session may read that one file: a `Read(...)` rule for Claude Code, a
  read-only bind of the file in a lane. Codex reads outside its worktree
  already. The directory is not opened, so no run sees another's.
- A report that fits is shown whole, with no file.

Rejected: letting sessions run `report show`, which would open the reports of
other tasks and has no database to read in a lane; and raising the limit,
which lengthens every prompt (the section on the schedule repeats
`{{previous}}`).

## Tests

Each was written first and shown failing, unless marked as a guard.

- `test/schedule.test.ts`: the due-time rule over the table above, weekly
  cases, zone changes, and clock changes; that an unchanged cadence keeps its
  due times (guard); the merge of given and kept cadence options.
- `test/cli-schedule-edit.test.ts`: an edit keeps history, window, and
  `{{previous}}`; an open run keeps its brief; `show` gives the time of the
  change; no second run after a change, and none lost, with `--catch-up all`
  too; weekly to daily with nothing owed and with a week overdue, under `all`
  and `latest`; daily to weekly and back with a day overdue; 02:00 to
  00:30 to 03:00 at 01:00, where 00:30 stays owed; pause, edit, resume;
  refusals change nothing; a session is refused (guard).
- `test/cli-schedule-report.test.ts`: the last run reopened, and reported anew, between the queueing of a run and
  its launch: brief, section, and file still agree. The run closed and
  reopened: the file is back with the same text.
- The same file: the cut line and its path; the file written at launch,
  whole, and removed at close. `test/harness.test.ts`: Claude Code's rule.
  `test/e2e-schedule.test.ts`: a session in a real lane reads the file and
  reports what it read.
- `test/migration.test.ts` with the new fixture, `95-e41cf99.sql`. It made
  `99-5711aca.sql` unnecessary, which is deleted.

The change touches the schema, so its scope is the full check, which CI runs.

## Docs

`docs/guide/schedules.md` (editing, and the whole last report), the CLI help,
the console's line that names the schedule commands, and `docs/design-m1.md`
where it describes schedules.

## Outcome

The branch `schedule-edit` has both changes, as designed above.

- Before the change, the CLI tests of `edit` failed with the usage text, and
  the report test on `[… cut at 4096 characters]`. The unit tests of the rule
  failed against main's rule, which gave the 31st at 06:00, four hours after
  a run, where they expect the 1st. All pass now.
- The half-period rule gives every due time of an unchanged cadence through
  2027, in Berlin and Los Angeles, across the changes of clocks.
- Review round 6 found four faults, each now with a test that failed first:
  `edit` and `show` said that the watcher would queue a due time it would
  skip, hold, or pass over for a later one; an edit kept at most 1,000 owed
  due times; the report file lost white space at its ends; and a second
  launch wrote over the file while a session could be reading it.
- Not measured: whether a real nightly run now reads the file and skips what
  its last report settled. No real harness was started. The end-to-end test
  uses the fake one in a real lane.

After convergence, the advisor found that a run queued before a `--tz` edit
could start with two due dates: its title's, and one in the new zone in the
section on its schedule. Each run now keeps the zone it came due in
(`schedule_runs.tz`), and its date is read in that zone everywhere. The
upgrade gives earlier runs their schedule's zone, in the transaction that adds
the column. An owed due time in `owed_json` keeps its zone too, so an edit
before the watcher acts does not move its date. A run queued before the
upgrade still looks its last run up at launch, as the design says.

## Appendix: Skills Invoked

- `engineering-journal`: this entry.
- `review-exchange`: the review rounds.
