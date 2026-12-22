---
status: shipped
opened: 2026-12-18
updated: 2026-12-22
prs: [156]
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

Added in review round 1:

7. A subagents folder that links to another session's folder, inside the
   same profile, leaves that session's files intact (finding 1).
8. After an interrupted collection, a remaining file that was appended to,
   or replaced by another of the same size, is read in full before it is
   deleted (finding 2). Round 3 adds a same-inode rewrite. The test
   truncates the transcript and rewrites it in place, at the same size
   with a changed message ID, which keeps the inode deterministically. The
   new ID must be in `usage_calls` before the file goes.
9. An unreadable subagents folder defers the whole launch, main
   transcript included. Once access is restored, the next sweep reads the
   subagent's usage and collects the launch (finding 3).

Added in review round 3:

10. An attempt interrupted after the main transcript's `unlink`, with a
    subagent transcript left and then appended to, has that subagent read
    to its new end and collected on the retry. The test fakes the
    interruption by deleting the main transcript by hand with the row's
    `collected_at` NULL, since children-first order means a real crash
    cannot leave it.
11. A subagent with its `.meta.json` is collected: the transcript, the
    sidecar, and the emptied `subagents/` and session folders all go.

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
- No close is still under way. A close that started (`close_started_at`)
  must have finished (`close_finished_at >= close_started_at`). A close
  that left sessions running (`finishLeftCloses`) is not finished. A task
  closed before Callboard recorded a close's progress has neither time,
  and is judged by the next rule alone. Requiring `close_finished_at IS
  NOT NULL`, as the plan first did, would have kept those, the oldest
  logs, forever (the advisor's note at convergence).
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
- `l` has no finished record in `session_logs` (`collected_at` set;
  section 4). An interrupted attempt is retried from the start.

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

### 2. The inventory: which files a launch has, found strictly

The usage reader's discovery is lenient by design. `inside()` returns
false on any `realpath` error, `subagentFiles` returns `[]` on any
`readdir` error, and `findCodexRollout` treats a failed directory read as
no match. For reading usage that is right, but for deletion it is not: a
failure would look like an empty folder (round 1, finding 3). So the
collector does not reuse `sessionFiles` as it is. It takes a strict
inventory of its own, `logInventory(db, l, p)`, which starts from the
same sources (the hooks' `transcript_path`s, a known
`session_usage.path`, or the rollout search) and returns, for each path:

- `file`: a regular file, contained (below), with its role (`main`,
  `subagent`, or `sidecar`) and its identity `{dev, ino, size, mtimeNs,
  ctimeNs}` from `lstat` with `bigint: true`;
- `missing`: `ENOENT` on the path itself. It is gone, and there is
  nothing to delete;
- `kept`: deliberately left. The path is outside the trusted root, a
  component below the root is a symlink, or the leaf is not a regular
  file. The reason is recorded;
- `error`: any other failure (`EACCES`, `EIO`, `ELOOP`, `ENOTDIR` on a
  component that should be a directory, a `readdir` of `subagents/` that
  fails with anything but `ENOENT`, or a rollout search that fails to read
  a directory).

Subagents are found from the transcript path the hook named, not from
the main file (round 3, finding 2). For `<dir>/<id>.jsonl`, the inventory
reads `<dir>/<id>/subagents/` whether or not `<id>.jsonl` still exists.
Today `sessionFiles` drops a missing main before it looks for children
(`src/agents.ts:373`), so a crash between unlinks could strand them. The
strict inventory does not depend on that order.

Two kinds of file come out of it (round 3, finding 3):

- **Transcripts** (`main`, `subagent`): the files usage is read from. Each
  must pass the read-to-the-end check in section 3.
- **Sidecars** (`sidecar`): a subagent's `agent-<id>.meta.json`, listed
  only beside a subagent transcript the inventory found. A sidecar has no
  `session_usage` cursor. `readOne` reads it into `usage_subagents` under
  the transcript's path. So it gets only the containment and identity
  checks, never the cursor check.

Any `error` defers the whole launch: nothing of it is deleted, nothing is
recorded, and the dry run lists it as "waiting: cannot read <path>:
<code>". The next sweep takes a fresh inventory, so restoring access lets
it read and collect the launch. The rollout search used here reports read
failures instead of swallowing them, as a strict variant beside
`findCodexRollout`. The lenient one stays for the reader.

**Containment (round 1, finding 1).** The trusted root is the profile's
session folder: `<profile>/projects` for Claude and the fake harness,
`<profile>/sessions` for Codex. Its realpath `R` is taken once per
launch. A path `P` is contained only when all of these hold:

- `P` is lexically under the root, i.e. `relative(root, P)` neither starts
  with `..` nor is absolute;
- every component from the root down to `P`'s directory is a real
  directory: `lstat` says directory, not symlink;
- `realpath(dirname(P)) === join(R, dirname(rel))`, which catches a
  symlink anywhere below the root;
- `lstat(P)` is a regular file.

Subagent enumeration applies the same check to `<session>/` and
`<session>/subagents/` before it reads the directory. So a `subagents`
that links to another session's folder is `kept`, not listed, and
nothing inside it is reached. The `.meta.json` beside each listed subagent
transcript goes through the same check. Directory cleanup removes only
directories that pass it. This is stricter than `inside(f, profile)`,
which only bounds where a path resolves. It does not say that the path
is the file the launch named.

A residual race remains between the check and the `unlink`: a component
replaced by a symlink in that window. The window is one `lstat` and one
`unlink` per file, on the developer's own machine, under the developer's
own user. I accept it and say so here. Node has no `unlinkat` relative to
a held directory descriptor, which would close it.

### 3. How the reader and the collector agree a launch is read to the end

The collector does not decide for itself what has been read. For each
eligible launch, in the same process and under the tick lock:

1. It takes the strict inventory (section 2). Any `error` defers the
   launch.
2. It reads every transcript the inventory lists **from the start to its
   end**, through the reader's own per-file step, `readOne`, with two
   options: the 30-second throttle (`USAGE_EVERY_MS`) skipped, and the
   cursor discarded, as `readOne` already does when `USAGE_VERSION`
   changes (its `fresh` path). The files come from the inventory, not
   from `sessionFiles`, so a subagent whose main transcript is already
   gone is still read. The read records the identity `{dev, ino, size,
   mtimeNs, ctimeNs}` it read from: one `fstat` on the descriptor it
   read, before and after the read, which must agree.
3. A transcript is read to the end when that read ended at its last
   newline. Either `offset == size`, or the bytes after `offset` hold no
   newline: a last line the session never finished, which
   `readAppended` can never read, and which cannot grow because no
   participant runs.
4. Only when every transcript passes, the inventory taken again lists the
   same paths, and each file's identity still equals the one recorded, does
   deletion begin. Otherwise the launch waits for the next sweep, and
   `--dry-run` lists it as "waiting: usage not read to the end of <file>".

**Why every collection re-reads from zero (round 3, finding 1).** A
cursor `(ino, offset)` cannot prove that the bytes before `offset` are
the bytes that were read. A file deleted and rewritten at the same size
can get the same inode back. The reviewer reproduced this: both inodes
were 12069770, and `claude:msg_9` was never read. Re-reading from zero
proves it directly, and it costs one full read per transcript, once in
the launch's life. The re-read adds nothing twice: `usage_calls` is
upserted by call key with `MAX` counts, `skill_uses` and the failed-turn
events are `INSERT OR IGNORE`, and `session_usage` is replaced. This is
the same path a `USAGE_VERSION` upgrade already takes for every launch
the backfill reaches. Once the read is done, `ctimeNs` closes the same-inode
window up to the `unlink`. A rewrite between the read and the `unlink`
changes `ctime`, which no user call can set back, so the `unlink` is
refused.

To bound the read, a pass takes launches until it has read 256 MB
(`SESSION_LOGS_BYTES_PER_PASS`) as well as at most 10 launches. A single
launch larger than that goes alone in its own pass.

This makes "usage comes first" one code path (`readOne`), and it avoids a
wait that never ends. A closed launch is past `KEEP_MS`, so the watcher's
recent read never covers it again. A collector that only waited could
wait forever on a file that grew after the backfill passed it.

A launch with no `harness_session` is skipped by `collectUsage` today. The
collector reads its inventory's transcripts anyway, since its files are named by
hooks and not by the session ID.

Once a launch is collected (its record's `collected_at` is set), every
reader skips it:

- `collectUsage`'s two queries and the backfill exclude it.
- `sessionFiles` returns `[]` for it.

So no pass stats, opens, or logs anything for its files. A launch whose
collection was interrupted (`collected_at` NULL) is not skipped. Its
remaining files are read as before, and missing ones are passed over as
today. Deletion goes children first (section 4), so the lenient reader
still finds any remaining subagent through its main transcript. A `USAGE_VERSION` bump cannot re-read a collected launch, and its
usage stays as it was read before deletion. The dry run's output,
`callboard gc`'s output, and the user guide's usage page all say so.

### 4. The record, and an interrupted collection

A new table:

```sql
-- A launch whose session logs Callboard deleted (src/sessionlogs.ts).
CREATE TABLE IF NOT EXISTS session_logs (
  launch_id    INTEGER PRIMARY KEY REFERENCES launches(id),
  task_id      TEXT NOT NULL,
  started_at   TEXT NOT NULL,   -- the latest attempt began
  collected_at TEXT,            -- every verified file is gone; NULL while deleting or after an interrupted attempt
  files        TEXT NOT NULL,   -- JSON [{path, role, dev, ino, size, mtime, ctime, deleted}] as verified before deleting
  kept         TEXT NOT NULL DEFAULT '[]', -- JSON [{path, why}] named but left: outside the root, a symlink, not a file
  dirs         TEXT NOT NULL DEFAULT '[]', -- JSON [path] empty directories removed
  bytes        INTEGER NOT NULL -- the sum of the deleted files' sizes
);
```

The order of one attempt:

1. Write the row with `started_at`, `collected_at` NULL, and the verified
   list, every file `deleted: false`.
2. Delete children first: every sidecar, then every subagent
   transcript, then the main transcript or the rollout last. For each
   file, `lstat` it again just before the `unlink` (`bigint: true`), and
   unlink it only when `dev`, `ino`, `size`, `mtimeNs`, and `ctimeNs`
   still equal the verified identity. Then mark it `deleted: true`. A file
   that changed is left alone and the attempt stops: the row keeps
   `collected_at` NULL.
3. Remove the emptied directories, then set `collected_at`.

**A retry (round 1, finding 2; round 3, findings 1 and 2).** A row with
`collected_at` NULL is not finished by replaying its list. It is ignored
as a plan. The launch goes through sections 2 and 3 from the start: a
fresh inventory, which finds the subagents left even if the main
transcript went, and a fresh full read of each remaining transcript from
zero. So any content there now is read before it can go, whether
appended, replaced with a new inode, or rewritten on the same one. Only then does a new attempt overwrite the
row's list (the files already deleted are `missing` in the new inventory,
and the earlier list's deleted entries and bytes are carried over). Until
`collected_at` is set, the readers keep reading the launch's remaining
files (section 3). An interrupted attempt therefore never hides unread
content.

Each finished collection logs an event on the task, so `callboard log
<task>` shows it:

```
2027-01-18T03:00:00Z  logs-collected       L1018 (callboard.180.author, claude): 3 files, 41.2 MB deleted (task closed 30d ago); 1 kept: subagents/ is a symlink
```

A launch whose files were all already gone (removed by hand), and whose
inventory has no `error`, gets a finished row with no files, so it is not
checked again, and an event that says nothing was left to delete.

### 5. What is deleted

Only the files section 2 lists as `file`: transcripts that passed
section 3, and sidecars beside a listed subagent transcript, which pass
only containment and identity. Each is unlinked as in section 4.
`kept` paths survive. That covers a symlink leaf, a symlinked component,
and a path outside the root, even one that resolves inside the profile.
Then each emptied directory is removed with `rmdir`, which refuses a
non-empty directory. The collector walks up from the file's directory,
checking containment at each step, and stops at the first directory that
is not empty, or at the root, which is never removed.

### 6. When it runs

- **The watcher.** A new step, `session logs`, runs after `usage` in the
  pass list (`src/engine.ts:2031`). A sweep starts at most once a day
  (setting `session_logs_swept_at`). It then takes at most 10 launches, and
  at most 256 MB of transcript to read, a pass (section 3) on later passes until none is left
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

### 7. Preferences

One key, `sessions.keep-days`: a whole number of days (at least 1) after
a task closes before its sessions' logs are deleted, or `off` to keep
them. The default is `30`. It can be set on the global and workspace
layers (`ONLY_ON`, as `digest.at` is), because a task's logs live in its
workspace's profiles. Off is a value of the same key, as with `digest.at
off`, not a second key.

### 8. What the agents view and the usage pane show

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

### 9. Files

- `src/sessionlogs.ts`: the eligibility query, the sweep, the deletion,
  and the record, and `callboard gc`.
- `src/core/sessionlogs.ts`: pure rules. The cutoff from `keep-days`, the
  read-to-the-end test on (read result, identity, tail), the deletion order, the directory walk's stopping
  rule, and the dry run's render.
- `src/agents.ts`: `readOne` gains options to skip the throttle and read
  from zero, and to report the identity it read; collected launches are
  skipped. `src/adapters/harness.ts`: a strict rollout search
  that reports read failures.
- `src/db.ts`: the table. `src/core/prefs.ts`: the key. `src/engine.ts`:
  the step. `src/cli.ts`: `gc`. `src/usage.ts`, `src/console.html`: the
  marks.
- Tests: `test/sessionlogs.test.ts` (unit, temp database and temp
  profiles) for criteria 1 to 4 and 6 to 11, standing roles, and `off`.
  Criterion 9 makes a folder unreadable with `chmod 000`, and is skipped
  when the test runs as root, which `chmod` does not stop. `test/agents.test.ts` for criterion 5 and the view's
  mark. A CLI test for `gc --dry-run` text.
- Docs: `docs/guide/usage.md` (retention, and usage fixed after
  deletion), the agents view's section, and the operator preferences
  list. The schema change puts the full check in scope.

## Outcome

Shipped in PR #156, which merges the branch `session-log-gc`. Callboard
now deletes the logs of the sessions it launched 30 days after their task
closes, or after `sessions.keep-days` days, or never when that is `off`.
The watcher sweeps once a day, and `callboard gc` sweeps on request.

- **Review.** Ten rounds. The plan converged in round 5. The
  implementation converged in round 10 on 6a3e5e4, after seven findings
  in round 6 and two in round 8, all resolved below.
- **Check (measured).** `npm run check` passed on a clean tree of 6a3e5e4
  in 5m 57s, recorded by `callboard check`.
- **Criteria.** All eleven are covered by tests, listed at the end of this
  section.
- **Not measured.** How much disk a sweep frees on this machine.
  `callboard gc --dry-run` reports it per task.
- **Known limit.** A file replaced between the last identity check and its
  `unlink` would still be deleted. The tests cover static links and
  interrupted sweeps, not that race.

The implementation follows the plan, with the differences below.

What landed, by file:

- `src/sessionlogs.ts`: the strict inventory (`inventory`, `classify`,
  `placeDir`, `findRollouts`), the full read before deletion
  (`readFully`), one launch's collection (`collectLaunch`), the sweep
  (`sweepSessionLogs`), the watcher's step (`sessionLogsStep`), and
  `callboard gc`'s text (`sweepText`).
- `src/core/sessionlogs.ts`: the pure rules. The cutoff is decided only in
  `logsDueAt(closedAt, keep)`, and the sweep's timing only in
  `sweepDue(lastDoneAt, now)`. A billing-period rule would replace those
  two functions and nothing else. The module also holds the keep-days
  parse, the deletion order, the read-to-the-end test, and the directory
  walk.
- `src/agents.ts`: `readOne(…, { now, fromStart })` returns the offset it
  reached, or null. `collectUsage` and `sessionFiles` skip a launch with a
  finished `session_logs` row. Each agents row carries `logs` and
  `logsAgo`.
- `src/usage.ts`: `collected` and `collectedNote` on the report, shown by
  `callboard usage` and the console's usage pane.
- `src/db.ts`: `session_logs`. `src/core/prefs.ts`: `sessions.keep-days`
  (global and workspace layers). `src/engine.ts`: the `session logs` step
  after `usage`. `src/cli.ts`: `gc`, developer-only. `src/faults.ts`:
  `CALLBOARD_CRASH_AT=after-log-unlink`.

Differences from the plan:

- The identity a read is checked against is taken with `lstat` (bigint)
  on the path, before the read in the inventory and again after it. The
  plan said `fstat` on the descriptor the read used. `readOne` opens the
  file through `readAppended`, which does not hand its descriptor out.
  `ctimeNs` moves on any write or replacement, so two equal `lstat`
  identities around the read show that nothing changed during it, as the
  `fstat` pair would.
- The strict rollout search is in `src/sessionlogs.ts`
  (`findRollouts`), not beside `findCodexRollout` in
  `src/adapters/harness.ts`. Only the collector uses it.
- The close-finished rule, corrected as section 1 now says, so a task
  closed before close progress was recorded is not kept forever.
- A real interruption is tested too. A CLI test spawns `callboard gc`
  with `CALLBOARD_CRASH_AT=after-log-unlink`, which stops it after the
  sidecar goes, and a second `gc` finishes the launch
  (`test/cli-gc.test.ts`).

Changed in review round 6 (implementation):

- **Linked session folder.** The session folder (`<profile>/projects`,
  `<profile>/sessions`) must be a real folder that resolves to the same
  name in the resolved profile. When it is a link, or resolves anywhere
  else, its launches wait, and the dry run says why each day. Nothing is
  deleted or recorded for them. Before, a link to a folder outside the
  profile was trusted, because containment was checked only below it.
- **Codex rollouts by identity.** A rollout counts only when its name is
  Codex's own (`rollout-<YYYY-MM-DDTHH-MM-SS>-<thread>.jsonl`) and its
  first line, the `session_meta`, names the launch's thread. This holds
  for a path the usage reader cached and for one the search found. Any
  other file is `kept`. Two that both pass leave the launch waiting, with
  both files left. Before, any file whose name ended with the thread ID
  was deleted.
- **One try per launch per sweep.** The watcher's passes walk the
  candidates in launch-ID order, each pass starting after the last launch
  the one before reached. A sweep ends when it reaches the end, and what
  waited is tried again in the next day's sweep. Before, each pass
  restarted from the oldest candidate, so ten launches that waited could
  hold back every later one indefinitely.
- **A failed delete is the launch's own.** An `unlink` that fails leaves
  that launch's record unfinished and its wait reported. So does any other
  error in one launch's collection. The sweep goes on with the rest.
- **The byte budget comes before the read.** A pass takes the inventory's
  transcript bytes before reading, and stops before a launch that would
  take it past 256 MB. The exception is the pass's first launch, which
  goes alone however large it is. `sessionLogsStep(c, limits)` takes the
  budget, so a test can make it small.
- **Deleted means deleted.** A collection that deleted nothing (every
  file kept, or already gone) still gets its finished record, so it is
  not checked again. But the agents view, the usage pane, and `callboard
  gc`'s totals count only collections that deleted a file. `gc` lists
  the others apart, as "Nothing to delete for N sessions". An empty file
  that was deleted counts.

Changed in review round 8:

- **Canonical paths only.** A path the collector is given, from a hook,
  the reader's cache, or the rollout search, must be absolute and already
  normalized (`normalize(path) === path`, no trailing separator). Any
  other path is `kept` before any path arithmetic. `relative()` collapses
  `..`, but the filesystem takes it through a link, so
  `projects/link/../x.jsonl` had passed the checks while naming a file
  outside the profile.
- **The meta file the inventory verified.** `readOne` takes the
  subagent's meta file from its caller (`ReadOpts.meta`). The collector
  passes the sidecar its inventory found as a regular file, or none. It no
  longer lets the reader open the path beside the transcript, which a link
  could point anywhere. The watcher's own reads are unchanged.

Tests: `test/sessionlogs.test.ts` (unit) covers criteria 1 to 11, the round 6
and round 8 regressions, standing roles, `off`, the watcher's daily and per-pass bounds, and the
view marks. `test/cli-gc.test.ts` covers the dry run's text, the
interrupted `gc`, and a watcher pass.

## Deferred or Reopen Items

- Standing roles: advisor slots, the memory-maker, and the writer keep
  every launch's log forever under this rule, because their tasks never
  close, and they start a new launch per case. A later rule could collect
  a standing role's launch some days after a later launch of the same
  participant superseded it. Proposed as idea I318.
- `<session>/tool-results/` beside each Claude transcript is not named by
  `sessionFiles` and stays. Proposed as idea I319.

## Appendix: Skills Invoked

The author's session was replaced on 2026-12-21, so this list may be
incomplete.

- `engineering-journal`: opened and closed this entry.
- `superpowers:test-driven-development`: each rule's test was written and
  seen to fail before its code.
