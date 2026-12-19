---
status: open
opened: 2026-12-18
updated: 2026-12-18
---

# Delete Callboard-launched session logs after their task closes

Callboard task `callboard.180`, branch `session-log-gc`. Intent-first
lifecycle: this entry opens with the plan, which is reviewed before any
code is written, and closes in the revision that merges.

## Goal

The harnesses keep every session's raw log on this machine, and nothing
removes them: Claude Code's transcripts under `~/.claude/projects` (1.2 GB
measured with `du -sh` on 2026-12-18) and Codex's rollouts under
`~/.codex/sessions` (1.5 GB, from the brief). Once a task closes, what
matters from a log is kept elsewhere: the briefing, the review rounds, the
journal entry, the PR body, the task log, and the usage Callboard read into
`usage_calls` and `session_usage`. Callboard deletes the logs of the
sessions it launched, a set number of days after their task closed.

## Decision Criteria

From the brief, each one a test that fails before the change:

1. A launch whose task closed 31 days ago is collected. One that closed
   29 days ago is not.
2. A file in the same harness folder that no launch names survives.
3. A path outside the profile, and a symlink that points out of it,
   survive.
4. A launch with unread usage waits until the reader has caught up.
5. After collection, a pass logs no error for the missing files.
6. `callboard gc --dry-run` deletes nothing.

## Scope

In scope: the files `sessionFiles` (`src/agents.ts:360`) names for a
launch. For Claude (and the fake harness), these are every transcript the
launch's hooks reported, each transcript's subagent transcripts, and their
`.meta.json` files. For Codex, it is the launch's rollout. Also in scope:
empty directories those files leave, up to but never including the
profile's session folder (`<profile>/projects` for Claude,
`<profile>/sessions` for Codex).

Out of scope: agy launches (no files there), summarizing or archiving,
Callboard's own files (case directories, lane files, check logs,
briefings, the database), and any file no launch row names.

One gap, from the brief's wording: a Claude session's directory also holds
`<session>/tool-results/`, which `sessionFiles` does not name (18 MB of
the 1.2 GB here, measured with `find … -path '*/tool-results/*' | du`).
Under the brief those files stay, so a session directory that has them
is not removed. I propose an idea for them rather than widening this task
(see Deferred).

## Evidence

- `collectUsage` (`src/agents.ts:392`) reads launches started in the last
  8 days (`KEEP_MS`) or still running, plus 5 older launches a pass, once
  per `USAGE_VERSION` (`BACKFILL_SETTING`). A launch whose task closed 30
  days ago is read only by the backfill.
- `readOne` (`src/agents.ts:437`) returns quietly when `statSync` fails,
  and `sessionFiles` drops a missing file because `inside()`
  (`src/paths.ts:45`) calls `realpathSync`, which throws on a missing
  path. So today a missing file logs **no** `error` event. The brief
  expected one. Criterion 5 is therefore a guard, not a fix, and its test
  passes before the change. The change still has every reader skip a
  collected launch by its record, so no reader touches the filesystem for
  it and nothing depends on that accident.
- Only `closeTask` (`src/close.ts:629`) sets `tasks.closed_at`, and only
  `reopenTask` (`src/close.ts:833`) clears it. Advisor slot tasks, the
  memory-maker's task (initiative lifecycle `advisor`), and the writer's
  task (lifecycle `writer`) are standing: they are never closed, and each
  new session is a new launch of the same participant.
- Nothing in the agents view or the usage pane shows a per-launch file
  state today, so nothing would say "missing". The view needs a new mark
  for "collected".

## Design and Implementation (plan, for review)

### 1. Which launches are eligible

A launch `l` of participant `p` in task `t` is eligible when all of these
hold:

- `t.closed_at IS NOT NULL` and `t.closed_at <= now - keep-days`, by
  `nowMs()` from `src/clock.ts`. `keep-days` is the task's effective
  `sessions.keep-days` (see Preferences). A task whose value is `off` is
  skipped.
- The close has finished: `t.close_finished_at IS NOT NULL` and
  `t.close_finished_at >= t.close_started_at`. A close that left sessions
  running (`finishLeftCloses`) is not finished.
- No participant of `t` is running. Every participant other than
  `external` has status `ended`, `failed`, `offline`, or `planned`. Also,
  no launch of `t` has an `adapter_ref` among the adapter's live sessions
  (`c.adapter.sessions()`, read once per sweep). That covers a status the
  watcher has not caught up with.
- `p.status <> 'external'` and `p.harness <> 'agy'`.
- The task's initiative lifecycle is not `advisor` or `writer`. That is
  already implied, because those tasks never close, but it is stated in
  the query so that a later change to standing tasks cannot make them
  eligible by accident.
- `l` has no record in `session_logs` (below).

What "closed" means for each lifecycle:

| Lifecycle | Closed when | Eligible |
| --- | --- | --- |
| pair | `callboard close` (converged, no-go, abandoned), or the merge close (`closeMerged`) | every launch of author and reviewer |
| solo | `callboard close` after `done` (finished, no-go), or abandoned | every launch of the worker |
| scheduled run | its task closes as pair or solo above (`schedule_runs.task_id`) | as its template |
| docs task (writer-started) | an ordinary pair task | as pair |
| advisor slot | never closed: a standing role | never |
| memory-maker | never closed: a standing role | never |
| writer | never closed: a standing role | never |
| parked task | `closed_at` is NULL while parked | not until it closes |
| reopened task | `reopenTask` clears `closed_at` | not until it closes again; launches collected before the reopen stay collected |

A reopened task's later sessions start from handoff notes and the brief.
Callboard never resumes a harness session from its log (no `--resume` in
`src/adapters/` or `src/launch.ts`), so collection takes nothing a reopen
needs.

### 2. How the reader and the collector agree a launch is read to the end

The collector does not decide for itself what has been read. For each
eligible launch, in the same process and under the tick lock:

1. It runs the reader's own per-launch step, `readLaunch(c, l, p)`. That
   step is `collectUsage`'s loop body, factored out, with the 30-second
   throttle (`USAGE_EVERY_MS`) skipped. It reads what is left of each file
   under the current `USAGE_VERSION`. A file last read under an older
   version is read again from the start, exactly as the backfill would.
2. It checks every file `sessionFiles` names that still exists. A file is
   read to the end when its `session_usage` row:
   - exists for (`launch_id`, `path`),
   - has a state whose `v` equals `USAGE_VERSION`,
   - has `ino` equal to the file's inode,
   - and has no complete line after `offset`. That means `offset ==
     size`, or the bytes from `offset` to the end hold no newline: a last
     line the session never finished, which `readAppended` can never
     read, and which cannot grow because no participant runs.
3. Only when every file passes are the files deleted. If any file fails
   (a read error, or a file that changed between the read and the check),
   the launch waits for the next sweep. `--dry-run` lists it as
   "waiting: usage not read to the end of <file>".

This makes "usage comes first" one code path (`readOne`), and it avoids a
wait that never ends. A closed launch is past `KEEP_MS`, so the watcher's
recent read never covers it again. A collector that only waited could
wait forever on a file that grew after the backfill passed it.

A launch with no `harness_session` is skipped by `collectUsage` today. The
collector runs `readLaunch` on it anyway, since its files are named by
hooks and not by the session ID.

Once a launch is collected, every reader skips it by its record:

- `collectUsage`'s two queries and the backfill exclude launches with a
  `session_logs` row.
- `sessionFiles` returns `[]` for a collected launch.

So no pass stats, opens, or logs anything for its files. A
`USAGE_VERSION` bump cannot re-read a collected launch, and its usage stays
as it was read before deletion. The dry run's output, `callboard gc`'s
output, and the user guide's usage page all say so.

### 3. The record

A new table:

```sql
-- A launch whose session logs Callboard deleted (src/sessionlogs.ts).
CREATE TABLE IF NOT EXISTS session_logs (
  launch_id    INTEGER PRIMARY KEY REFERENCES launches(id),
  task_id      TEXT NOT NULL,
  started_at   TEXT NOT NULL,   -- the collection began: files listed below
  collected_at TEXT,            -- every listed file is gone; NULL while deleting
  files        TEXT NOT NULL,   -- JSON [{path, bytes}] deleted
  kept         TEXT NOT NULL DEFAULT '[]', -- JSON [{path, why}] named but left: outside the profile, a link
  dirs         TEXT NOT NULL DEFAULT '[]', -- JSON [path] empty directories removed
  bytes        INTEGER NOT NULL
);
```

The row is written with `started_at` and the file list before anything is
deleted, then updated with `collected_at`. A crash in between leaves a
row the next sweep finishes. Its files are deleted again, and a missing
one counts as gone. Readers treat any row as collected, so a half-done
collection is never read again as if whole.

Each collection also logs an event on the task, so `callboard log <task>`
shows it:

```
2027-01-18T03:00:00Z  logs-collected       L1018 (callboard.180.author, claude): 3 files, 41.2 MB deleted (task closed 30d ago); 1 kept: link out of the profile
```

A launch whose files were all already gone (removed by hand) gets a row
with no files, so it is not checked again, and an event that says nothing
was left to delete.

### 4. What is deleted, and the guards

For each file `sessionFiles` names (the `inside(f, profile)` guard is kept
there), plus each subagent transcript's `.meta.json`, the collector
deletes it only when:

- `lstat` says it is a regular file. A symlink is never followed and never
  removed, even one that points inside the profile.
- `inside(path, profile)` still holds, checked again just before the
  `unlink`.

A `.meta.json` is a sibling of a subagent transcript that already passed
the guard, and it gets the same two checks. Then each emptied directory is
removed with `rmdir`, which refuses a non-empty directory. The collector
walks up from the file's directory and stops at the first directory that
is not empty, or at the profile's session folder (`<profile>/projects`,
`<profile>/sessions`), which is never removed. Nothing is removed outside
the realpath of that folder.

### 5. When it runs

- **The watcher.** A new step, `session logs`, runs after `usage` in the
  pass list (`src/engine.ts:2031`). A sweep starts at most once a day
  (setting `session_logs_swept_at`). It then takes at most 10 launches a
  pass (`SESSION_LOGS_PER_PASS`) on later passes until none is left
  eligible, and only then records the day's sweep as done. So the first
  sweep after an upgrade works through a backlog without any pass waiting
  on a large delete, and a quiet day costs one query.
- **`callboard gc --dry-run [--workspace <w>]`.** Under the tick lock, it
  lists every eligible launch per task: its files, their bytes, the total
  each task frees, and the grand total. It also lists the launches waiting
  on usage, with the file and the reason, and the closed tasks still
  inside their keep time, with the date each becomes eligible. It lists
  only paths launch rows name. It reads usage (step 2 runs) but deletes
  nothing. Its last line says that a later usage upgrade cannot re-read
  what is deleted.
- **`callboard gc [--workspace <w>]`.** It runs a whole sweep now, with no
  per-pass bound and no once-a-day wait, under the tick lock, and prints
  each launch as it goes.

### 6. Preferences

One key, `sessions.keep-days`: a whole number of days (at least 1) after
a task closes before its sessions' logs are deleted, or `off` to keep
them. The default is `30`. It can be set on the global and workspace
layers (`ONLY_ON`, as `digest.at` is), because a task's logs live in its
workspace's profiles. Off is a value of the same key, as with `digest.at
off`, not a second key.

### 7. What the agents view and the usage pane show

- **Agents view** (`agentRows`). `AgentRow` gains `logs: { collectedAt,
  bytes } | null` for the row's latest launch. The CLI text and the
  console's row add "logs deleted <ago> (41 MB)" after the exited state.
  Only ended sessions can have it, and those are listed only with `--all`.
  The model, context, and tokens still come from `session_usage` and
  `usage_calls`, which collection keeps.
- **Usage pane and `callboard usage`.** The report gains `collected: {
  launches, bytes }` for the launches in its range. When it is non-zero,
  the pane and the text say "N sessions' logs were deleted after their
  task closed; their use is as Callboard read it before." There is no
  per-row change: calls stay in `usage_calls`.

### 8. Files

- `src/sessionlogs.ts`: the eligibility query, the sweep, the deletion,
  and the record, and `callboard gc`.
- `src/core/sessionlogs.ts`: pure rules. The cutoff from `keep-days`, the
  read-to-the-end test on (row, stat, tail), the directory walk's stopping
  rule, and the dry run's render.
- `src/agents.ts`: `readLaunch` factored out of `collectUsage`, collected
  launches skipped.
- `src/db.ts`: the table. `src/core/prefs.ts`: the key. `src/engine.ts`:
  the step. `src/cli.ts`: `gc`. `src/usage.ts`, `src/console.html`: the
  marks.
- Tests: `test/sessionlogs.test.ts` (unit, temp database and temp
  profiles) for criteria 1 to 4 and 6, the crash-resume row, standing
  roles, and `off`. `test/agents.test.ts` for criterion 5 and the view's
  mark. A CLI test for `gc --dry-run` text.
- Docs: `docs/guide/usage.md` (retention, and usage fixed after
  deletion), the agents view's section, and the operator preferences
  list. The schema change puts the full check in scope.

## Outcome

Open: the plan awaits review.

## Deferred or Reopen Items

- Standing roles: advisor slots, the memory-maker, and the writer keep
  every launch's log forever under this rule, because their tasks never
  close, and they start a new launch per case. A later rule could collect
  a standing role's launch some days after a later launch of the same
  participant superseded it. To propose as an idea.
- `<session>/tool-results/` beside each Claude transcript is not named by
  `sessionFiles` and stays. To propose as an idea.

## Appendix: Skills Invoked

- `engineering-journal`: opened this entry.
