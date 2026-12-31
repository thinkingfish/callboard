---
status: shipped
opened: 2026-12-30
updated: 2026-12-30
prs: [233]
---

# Rename a workspace with one command

Callboard task `callboard.228`. Single-PR lifecycle: the branch
`workspace-rename` merges it.

## Goal

`callboard workspace rename <old> <new>` gives a workspace another name and
keeps everything it has: tasks, history, preferences, ideas, memory, usage.
Today no command does it, and `workspace set <new>` makes a second, empty
workspace.

## Decision Criteria

From the brief:

1. Only the developer can run it.
2. It refuses a name in use. It refuses while the workspace has a live or
   launching session, and names each one with how to end it.
3. A crash at any point leaves either the old workspace whole or the new
   one, never a mix that stays.
4. All history is kept, and the output says what to restart.
5. The old name's fate is decided, so scripts do not break at once.

## Evidence

Read from the code at `7b4a2db`. The name is stored in five forms.

| Form | Where |
|---|---|
| The name itself | `clients.name`; every column called `client`; `prefs.scope` and `delegations.scope` where `layer = 'client'` (where it is `'initiative'`, they hold a standing ID) |
| Standing IDs made from it | initiatives `advisor-<name>` and `writer-<name>`; tasks `advisor-<name>`, `-<k>`, `-memory`, `writer-<name>`; participants `<task>.advisor` and `<task>.writer`; every column that refers to one, about half of them with no foreign key (`events.task_id`, `briefings.advisor`, `advisor_proposals.proposed_by`, `questions.raised_by`) |
| Inside a key | `notified.key` and `take_backs.item_key` (`advisor-full:<name>`, `writer-repo:<name>:<repo>`, `policy:<layer>:<name>:...`, and any key with a standing ID); settings `memory_maker_problem:<name>` and `refusals_dismissed:lane:<participant>`; `rejected_signals.spool_name` for lane refusals |
| Inside a path | `participants.worktree` and `tasks.repo` of standing seats; `case_dir` in `briefings` and `advisor_sessions` |
| Files in the home | `advisors/`, `writers/`, `spool/`, `status/`, and `lanes/`, each with a folder for the workspace; `console.json`, which keeps each console's port by workspace |

These findings shape the design:

- An advisor's checkout is under the repository's `.callboard-worktrees/`
  and named for the branch. No Git worktree has to move.
- `callboard start` does not take the tick lock, so a launch and a rename
  can interleave both ways. If the launch's row comes first, a check for
  live sessions inside the rename's transaction sees it. If the rename
  commits first, the launch has already read the old workspace and its lane
  (`launchParticipant`), and its insert still succeeds, as an ordinary
  task's ID does not change. The launch has to check again too.
- `workspace set` accepts any name that is not empty. `advisors/` and
  `writers/` join the raw name, so `acme` and `./acme` share a folder and
  `..` leaves it. `laneDirName` encodes such names for the other three.
- The watcher refills the advisor's standby within seconds. A developer who
  only ends those sessions would find new ones, so the refusal has to say
  how to keep them from starting first.
- `advisor off` is the wrong way to do that: it calls off the briefings and
  questions that wait. `advisor.standby 0` ends the idle sessions and keeps
  the queue. Neither stops the memory-maker, which starts while proposals
  wait and ends by itself once they are settled.

## Decisions

### The database commits first, then the folders follow

SQLite and the filesystem cannot commit together. One transaction changes
every row and also writes the folder moves still to do, as the setting
`workspace-rename`. That commit is the rename. The moves come after it, and
the setting goes once they are done.

- A crash before the commit changes nothing.
- A crash after it leaves a list of moves. The next pass finishes them
  before anything else, and so does the next command that opens the
  database to write, before it runs. Each move can be repeated: a source
  that is gone counts as done.
- The command holds the tick lock from its first check to its last move, so
  no pass sees the state between. A command that finds moves to do takes
  the lock first, and so waits for a rename still running.
- A move replaces an empty folder at its target and nothing else. One that
  fails (permissions, or a folder with files in the way) stays on the list
  with its reason. Nothing is overwritten or deleted.

Moving the folders first was rejected: a crash would leave the database
naming folders that are gone, with no record of why.

### Unfinished moves stop the workspace, not the others

If the workspace went on, a standby advisor would make and fill the new
folder, and the old one could then never move. So while moves are left:

- No session of that workspace starts. `launchParticipant` refuses at its
  top, before it drops a waiting launch, and again in the transaction that
  records the launch.
- A pass skips that workspace's advisor and writer, and does the rest.
- A command that changes anything is refused with the reason, for every
  workspace: the developer is there to clear it. Commands that only read
  work.
- Any rename is refused, so the list is never replaced.
- Attention shows a `[rename]` item with the folder, the reason, and what
  to do. The next pass or command after that finishes the moves, and the
  workspace goes on by itself.

### A launch checks its workspace again

The transaction that records a launch reads the participant and its
workspace anew. If the participant is gone or the workspace has another
name than the launch was prepared for, nothing is recorded or started. The
refusal says the workspace was renamed meanwhile and gives the command to
run again. The worktree it made is reused. A pass needs no retry of its
own, since it holds the tick lock and no rename can interleave with it.

### Standing IDs change too

Keeping `advisor-<old>` would need a second name on each workspace, read
everywhere an ID is built, and the old name would keep showing in views. So
the IDs are rewritten, with `PRAGMA defer_foreign_keys = ON` for the
transaction. SQLite checks every reference at the commit.

### What stays as it was

- Prose: event details, prompts already sent, rounds, reports, and digest
  bodies, which are snapshots.
- `launches.adapter_ref`. It names the tmux session that ran, and the
  scratch sweep finds leftovers by it. New sessions get the new name.
- `launches.temp_dir`. No session is live, and every pass removes ended
  sessions' lane scratch wherever it lies.
- A raw hook payload or a rejected signal's payload.

A handoff not sent yet is not history: the session that gets it would be
told to use an ID or a folder that is gone. But its prompt can also quote the
developer or an agent, and nobody's words may change. So no text is
replaced throughout a prompt:

- In a message between sessions and in an answer, only the lines Callboard
  wrote are changed: who sent it, the command to reply, and the task the
  answer is for.
- A question or a check that waits for an advisor's session goes back to
  wait, and its prompt is cancelled. The next pass writes it anew, from the
  developer's words as they were recorded.
- An advisor that has yet to start needs nothing: its first prompt is
  written as it starts.

### The old name stays as an alias

A new table, `former_workspaces (name PRIMARY KEY, client, renamed_at)`,
maps each old name to the workspace.

- `--workspace <old>` works in every command and goes on as `<new>`, with
  one line on standard error, so a script that reads standard output is not
  disturbed. It is resolved once, before the agents' gate, not at the 55
  places that read the flag (changed after the review; see Outcome).
  `lanes show <old>` resolves too.
- A signal in the old name's spool folder is taken as the new workspace's.
- `workspace set <old>` is refused: it would silently make an empty
  workspace that a stale script then fills. `callboard workspace forget
  <old>` drops the alias, and the name is free.
- Renaming twice points both old names at the newest. Renaming back is
  allowed, and is the way to undo.
- Old standing IDs (`advisor-<old>`) get no alias. Only the flag is what
  scripts pass.

An alias that expires was rejected: a monitor would break on a later day,
with nothing to connect it to the rename.

### What it refuses

In this order, each with its reason and what to run:

1. An agent or a delegate. `workspace` is already the developer's lane.
2. An `<old>` that does not exist, or the same name twice.
3. A `<new>` that does not match `^[A-Za-z0-9][A-Za-z0-9_.-]*$`: it becomes
   a folder, a task ID, and part of a tmux session name. For the same
   reason it has at most 64 characters: past what a folder's name may hold,
   the rename would commit and its folders could never move.
4. A `<new>` that is a workspace, or another workspace's former name.
5. A `<new>` whose standing IDs exist. Workspace `acme`'s memory-maker and
   workspace `acme-memory`'s first advisor share an ID.
6. A `<new>` whose folders exist and are not empty.
7. A home shared with another workspace, on either side. A home is the
   path `advisorHome` or `writerHome` gives, whether or not it exists: its
   nearest existing ancestor as a real path, plus the missing parts
   normalized. Two overlap when one is, holds, or lies in the other.
   - `<new>`'s homes may not overlap any other workspace's. With `./east`
     set up and never started, nothing can be renamed to `east`.
   - `<old>`'s homes must lie strictly inside `advisors/` and `writers/`,
     and may not overlap another workspace's, if `<old>` has ever had the
     advisor or writer the folder is for. If it has not, the folder holds
     nothing of its own: it stays, and the rename goes on. That is the way
     out of a shared name: rename the workspace that never started one.

   The refusal names both workspaces and the folder. The path columns are
   rewritten only under a folder that moves.
8. A live or launching session, of any role, a park still collecting
   notes, or a close still ending sessions. Each is listed with its command:

   | Session | Command |
   |---|---|
   | A task's | `callboard park <task>` |
   | A closed task's, left running | `callboard close <task>` |
   | An advisor's, on standby | `callboard pref set --workspace <old> advisor.standby 0`; the next pass ends it |
   | An advisor's, writing a briefing or an answer | None: wait until it is in, since freeing it now would start the work again |
   | An advisor's, done with its work | The same preference, then `callboard advisor free <session>` |
   | The memory-maker's | None: it ends by itself once the waiting proposals are settled |
   | The writer's | `callboard pref set --workspace <old> writer off`; it finishes its input and ends by itself |

   For a developer who will not wait for the writer, it adds `callboard
   writer restart --workspace <old>`, and says what that costs: the input in
   progress starts over later, and notes the writer has not sent yet on one
   it decided are lost.

   It also gives the commands that put those two preferences back
   afterwards, under the new name, with the value or the lack of one that
   the workspace has now.
9. A signal from the workspace that still waits after a fresh read of the
   spool, as one that needs GitHub can. It says to try again shortly.

A launch that waits for memory has no session. It is renamed with the rest
and starts later under the new name.

Ending the standing sessions itself was considered, as Callboard restarts
them anyway. The brief asks for a refusal, and an advisor may be part way
through a briefing.

### What it prints

The counts of tasks and ideas kept, the folders moved, that the old name
still works, and what to restart: each console or `watch --console` started
with `--workspace <old>`, whose view is fixed at its start. It keeps its
port and token. The watcher itself needs no restart. Parked tasks are
listed with `callboard resume <task>`.

## Plan

Each step starts with its failing test.

**1. Which columns hold what** (`src/core/rename.ts`, pure;
`test/workspace-rename.test.ts`)

- `standingId(id, old, new)` maps a standing ID and returns anything else
  unchanged. `renameKey(key, old, new)` maps a `:`-separated key: a segment
  that is a standing ID, and the name only in the kinds listed above.
- `RENAME_COLUMNS` declares each column by form: name, standing ID, key, or
  path.
- Test: `advisor-acme-memory` belongs to `acme` or to `acme-memory` by its
  initiative, so the caller passes the workspace's own IDs. A repository or
  topic that equals the workspace's name is unchanged.
- Test: every TEXT column of the current schema is in `RENAME_COLUMNS` or
  in the test's list of columns that hold no name. A column added later
  fails the test until someone sorts it.

**2. The alias table** (`src/db.ts`, `test/fixtures/schemas/`)

- Add `former_workspaces`, generate its schema fixture, and delete any
  fixture `test/migration.test.ts` calls unnecessary.

**3. The transaction** (`src/rename.ts`)

- `renameProblems(c, old, new): string[]` gives the refusals.
  `renameWorkspace(c, old, new): string[]` checks again inside
  `BEGIN IMMEDIATE`, updates, records the moves, and returns the output.
- Test: workspaces `acme` and `./acme`, each with an advisor's files. The
  rename of either is refused, and both homes and all rows are unchanged.
  The same for `acme` and `acme/x`, and for `..`. `odd name`, which shares
  with nobody, is renamed, its lane folders found by `laneDirName`.
- Test: `west` has an advisor's files and `./east` has never started one,
  so its home does not exist. Renaming `west` to `east` is refused, and the
  database and every file are unchanged. The same with `east/x`, and with a
  parent folder that is a link. Renaming `./east` to `north` first is
  allowed and moves nothing, and `west` to `east` then succeeds.
- Test: a home with two workspaces, `acme` and `acme-memory`, with every
  table that can name one filled. After the rename, a search of every
  column finds the old name only in those listed under "What stays as it
  was", `former_workspaces`, and the rename's own event. Every row of
  `acme-memory` is byte for byte the same, and so is every table's count.

**4. The folders, the crash, and the race** (`src/rename.ts`,
`src/engine.ts`, `src/launch.ts`, `src/view.ts`, `src/cli.ts`,
`src/faults.ts`)

- `finishRename(db)` does the moves and rewrites the port's key in
  `console.json`. `tick` calls it first, and `dispatch` after it opens the
  database.
- Crash points `rename-before-commit`, `rename-after-commit`, and
  `rename-between-moves`.
- Test, for each point: crash, then run `tick` in one case and an ordinary
  command in another. The home equals that of a rename that did not crash,
  or, before the commit, the home from before it.
- Test, in order, with a file in the way of the advisor's folder after a
  crash at `rename-after-commit`: a pass with standby due starts nothing
  for the workspace, makes no folder, and still serves another workspace; a
  waiting launch keeps waiting; a changing command and a second rename are
  refused, and the list is unchanged; attention shows `[rename]`. Once the
  file is removed, the next pass finishes the moves with every file intact,
  and standby starts.
- `launchIn` (`src/launch.ts`) checks its workspace again. Test: a new
  pause point, `launch-prepared`, just before the launch's transaction,
  where the test renames the workspace of an ordinary task in a lane. The
  start is refused, with no launch row, no session, and no folder under the
  old name. The same command then starts it in the new name's lane. The
  other order, with the launch recorded first, refuses the rename.

**5. The commands and the alias** (`src/cli.ts`, `src/engine.ts`, new
`test/cli-workspace-rename.test.ts`)

- `workspace rename` and `workspace forget`, their help, the alias in
  `dispatch` before `laneGate`, the refusal in `workspace set`, and the old
  spool folder in `ingestSpool`.
- Tests: each refusal and its text; an agent and a delegate refused; the
  alias in both flag spellings, with standard output unchanged; `--` and a
  message's text that contains `--workspace` left alone; rename twice, and
  back.

**6. With sessions** (new `test/e2e-workspace-rename.test.ts`)

- A pair task, an advisor on standby, and the writer run. The rename is
  refused and names all of them. The test runs the commands it printed and
  no others, renames, and resumes the task. New sessions carry the new name
  in their tmux names, with the advisor's memory intact.

**7. Docs**

- `docs/guide/workspace.md` (how to rename), `AGENTS.md` (Layout), and this
  entry's results.

## Risks

- **A column missed.** The completeness test in step 1 and the search in
  step 3 cover it from two sides.
- **An older Callboard still running** knows neither the alias nor the
  moves. Its watcher reads names from the database on each pass, so it goes
  on, but it would not finish a rename that crashed. The output says to
  restart a watcher started before the upgrade.
- **A console left on the old name** shows an empty board until restarted.
  The output names it.
- **Changes to schema and engine** need the full check, which CI runs here.

## Outcome

`callboard workspace rename <old> <new>` and `callboard workspace forget
<old>` do what the plan says.

Which tests were seen to fail before the code they cover:

- The first command-line tests, the schedule's, and those of the review's
  fixes, except the four below.
- Not the rest of the first implementation's. They were written after their
  code, which departs from the plan. Nothing made a failing test first
  impractical there: the code for several steps was written in one go.
- Not the two the review asked for of code already there: the writer while a
  folder has still to move, and a busy advisor. The table has both.
- Not these of the review's fixes. The test of an undelivered message's words
  first failed on its own setup, and was corrected together with the fix.
  The one of an advisor that took a question before it started was written
  after its code, and no broken copy was tried against it. The scan of the
  source for keys passed on the code before it, which changed every part of
  a key. The one of commands that cross a rename failed only because the
  check was missing; a copy without the check showed the wrong row.

For some of the parts whose tests came late, and some of the others, the part
was then taken out or broken, one at a time, in a copy, to show that a test
fails for it. The table below lists every one tried. A test it does not
account for has no such evidence.

What the tests found:

- The search of every table for the old name, with a neighbour workspace
  named like the memory-maker, found the first advisor's task still titled
  `Advisor for workspace <old>`. The rule for titles had matched too short a
  prefix.
- Taking each fence out in turn showed one that no test needed: a waiting
  launch held standby back by itself. The test now also runs a pass with no
  launch waiting.

| Taken out or broken | What then fails |
|---|---|
| The launch's second look at its workspace | The crossing start starts a session |
| The fence on waiting launches | `L1` is recorded while a folder has still to move |
| The fence on the advisor | Standby starts while a folder has still to move |
| The fence on the writer | Its waiting input fails, as its launch is refused |
| The look at live sessions | The rename goes through with sessions up |
| The look at signals in the spool | The rename goes through with one left there |
| An advisor counted as busy | The refusal says to free one that writes a briefing |
| The order standing IDs change in | A row is given an ID another still has |
| The rule for titles | The advisor's task keeps the old name |
| The old name's spool folder | A late signal is rejected as nobody's |
| The rule that an agent learns only its own workspace's new name | It is told another's |
| The error from a folder that cannot be looked at | The move counts as done |
| The second look at the workspace, or at the initiative | A preference is saved under the old name |
| A prompt changed whatever its kind | An answer keeps the old task |
| The requeue of an advisor's unsent question | It names the old folder |
| The layer in a preference's scope | Another's repository preference changes |
| Which part of a key is an ID | A neighbour's key changes |

What the implementation's review found, each fixed with a test (which of them
failed first is said above):

- **A start between its record and its session.** The rename's first look at
  the sessions found the launch recorded and no session, took it for one that
  a crash cut short, and failed it. Then nothing refused the rename, and the
  start went on under the old name. A pass did the same to any start it
  crossed. A launch now records the process that asks for its session
  (`launches.launcher`), and while that process runs, a pass leaves the
  launch alone and a rename counts it as starting.
- **IDs of different tables mixed.** Initiatives and tasks each have IDs of
  their own, so another workspace's initiative may be called
  `advisor-acme-2`, like `acme`'s second advisor task. The rename changed it
  too. Each table's IDs now have a map of their own, and a prompt is changed
  only in the workspace's own tasks.
- **A folder that cannot be looked at** counted as gone, so its move was
  dropped. Only what is not there counts as gone now. Otherwise the rename is
  refused, or the move stays on the list with its reason.
- **A name too long** for a folder (see "What it refuses").
- **`workspace set <old>` crossing a rename** could make the old name anew.
  It now looks at the former names and saves in one transaction.
- **Preferences and delegations on a standing initiative** kept its old ID,
  so a later initiative of that ID would have had them.
- **People's words in a prompt not sent yet** were changed where they named a
  standing ID or a folder that moved (see "What stays as it was").
- **A neighbour workspace named like a seat** (`advisor-acme`) had its keys
  changed. A key's kind now says which of its parts is an ID, and no other
  part is touched. A test reads the source for the attention items' keys and
  fails for one whose kind is not listed.
- **A command that waited behind the rename** saved a preference under the
  old name. Delegations, questions to the advisor, requests to the writer,
  its tracked repositories, and a delegate's handoff had the same gap. Each now
  looks for its workspace again in the transaction that writes
  (`inWorkspace`), and refuses with the new name.
- **Old names with a colon or a space.** `acme`'s rename changed the keys of
  a workspace `acme:west`, and `acme:west`'s own left some of its keys behind.
  Where a name or an ID ends in a key is now read from those that exist, with
  the task the row names. A key that may still be either workspace's refuses
  the rename. In a prompt, an ID with a space was not found; it is now
  matched whole.
- **Keys trading places.** Found while fixing those: `acme` renamed to
  `acme-memory` gives its advisor's key the text its memory-maker's had, and
  the rename failed. Keys now change in two steps.

The workspace's advisor found one more after the review converged:

- **An old name in an answer.** After `orchard` became `grove`, the answer
  `--workspace=orchard` was recorded as `--workspace=grove`. The plan's one
  resolution, before anything is parsed, cannot tell a flag from the words of
  an answer, a note, a title, or a progress line. The name is now resolved
  where `--workspace` is read: by the two functions every command parses its
  flags with, and by the agents' gate. The arguments are never changed.

What main brought in while this waited to merge (#226, #227, #230, #232):

- New text columns. The two of `stack_moves` that hold a task's ID are renamed;
  the others hold no workspace's name.
- A message that a delegate lets through has words of its own after the
  sender's task, so its old ID stayed. Both wordings are matched now.
- The key of the item for proposals that wait (`advisor-waiting:memory:`) ends
  with the workspace's name. It is renamed, and the test that reads the source
  for keys now looks for those that end with a name too.

Changes from the plan, all small:

- An agent that names another workspace's former name is refused as before
  and is not told the new one. The plan resolved the name for every caller,
  which would have shown one workspace's name to another's session.
- A folder whose place does not change (`./east` renamed to `east`) is not
  moved, so that rename is not refused for a folder that is its own.
- `lanes run <old>` takes the old name too, as `lanes show` does.
- While a rename is unfinished, a schedule's due time in that workspace
  waits. Its task would otherwise be queued and refused a start, and nothing
  would start it later.

The tests are in `test/workspace-rename.test.ts` (the rules, every table,
every kind of session), `test/cli-workspace-rename.test.ts` (refusals, the
old name, crashes, a folder that cannot move), and
`test/e2e-workspace-rename.test.ts` (real sessions ended by the printed
commands alone, starts that cross a rename or a pass, and the writer while its
folder has still to move).

Not covered: a command from an older Callboard running beside the rename.

## Appendix: Skills Invoked

- `superpowers:writing-plans`: its scope and self-review steps shaped the
  plan. Its file location and hand-off to subagents do not apply here.
- `superpowers:receiving-code-review`: each review finding was checked
  against the code before anything changed.
- `superpowers:test-driven-development`: followed for the command line, the
  schedule, and the review's fixes, not for the rest (see Outcome).
- `review-exchange`: the rounds with the reviewer.
