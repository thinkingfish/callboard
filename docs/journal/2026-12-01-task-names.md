---
status: shipped
opened: 2026-12-01
updated: 2026-12-02
prs: [57]
---

# Give each task a short name, shown beside its ID everywhere

## Goal

The developer, 2026-12-01: "we really need to give tasks titles and start
showing them in tabs, I feel this task kept getting lost." They had just
asked about a task as "callboard.48 (lane and bubblewrap)", because nothing
on screen said which task callboard.48 was. A task's `title` is a
one-sentence tagline, too long for a pane header, and most places did not
show it: the console headed a task pane `callboard.48`, an attention pane
`[question] callboard.48`, and the repositories view listed the branch,
which had been cut from the tagline (`each-client-s`).

Added the same day, through the lead: every dialog opened from an
attention item shows the exact tmux attach command for the session it is
about, copyable, beside the task's ID and name, and says when that session
has ended instead of showing a dead command. The developer: "In an
attention popup, always show the command to (tmux) attach to the session,
in case a simple answer is not sufficient."

Callboard task `callboard.65`. The entry follows the single-PR lifecycle.

## Decision Criteria

From the task brief, written before the work. It ships when:

1. a task can be given a name of at most about 32 characters with
   `task add --name` and `task name`, by the developer or a delegate, and
   a task without one shows a short form of its tagline, never nothing;
2. the name is shown after the ID, set apart, in every console pane header
   and list that names a task, every dialog heading about a task, the
   CLI's `status`, `attention`, `delegated`, and `log` headers, and push
   notifications, with the tagline kept where it showed;
3. a new task's branch is named from its name;
4. pane headers stay one line at narrow widths, the name cut and the ID
   never;
5. every dialog opened from an attention item (a question, a report, and
   the briefing or brief `b` opens) shows the attach command, or why there
   is none, tested with a live session and an ended one;
6. tests cover the name commands, the fallback, and the pane headers, and
   `npm run check` passes.

## Scope

In: the `name` column on `tasks` (`src/db.ts`, `src/store.ts`); the rule
(`src/core/names.ts`); `task add --name`, `task name`, and their help
(`src/cli.ts`, `src/tasks.ts`); a delegate's `task name`
(`src/delegate.ts`); `status`, `attention`, `delegated`, and the items'
`name` (`src/view.ts`); `log`, `report show`, `briefing show`
(`src/cli.ts`, `src/advisor.ts`); the push summary (`src/notify.ts`); the
board's names and the attach line (`src/board.ts`, `src/ideas.ts`); the
console's routes (`src/console.ts`) and page (`src/console.html`); the
design notes (`docs/design-m1.md`).

Out:

- Backfill. Existing tasks get only the fallback; the lead names the open
  ones after this merges.
- Existing branches keep their names.
- There is no `callboard questions` command. Open questions are listed in
  `attention` as `[decision]` items, whose header now carries the name.
- `derive --name`: a derived task falls back on the title its author gave;
  the developer or a delegate can name it with `task name`.
- The text inside attention items ("Task demo.1 "…" converged") keeps the
  tagline; each item's header carries the name.
- Launch prompts still name the task by ID and title.

## Evidence

- The brief's examples, checked in the code before the change:
  `taskPane` titled a pane `t.id` (`src/console.html`), `attentionPane`
  `[kind] ${i.task}`, and the repositories view listed `t.branch`;
  `branchFor` named a branch from the title's first three words
  (`src/tasks.ts`).
- Only two dialogs open from an attention item: `openDialog` (a
  question, with or without a PR body) and `openReport` (a `[finished]` or
  `[no-go]` item). Every other item's `a` puts a command on the command
  line or shows one in the message line. The merge with main added a
  third route: `b` (`askHere`), and `:brief` or `:briefing` with no
  task, open the focused item's briefing, or its brief before there is
  one.

## Design and Implementation

**One rule for what is shown.** `taskName` in `src/core/names.ts` returns
the task's own name, else its title's first four words cut to fit 32
characters (ending with `…` when words were left out, so a fragment does
not pass for a chosen name), else its branch. `taskLabel` gives
`callboard.48 lanes`. Every view goes through it, so the CLI, the console,
and a push cannot disagree.

**The name is stored as set.** `tasks.name` is `''` for none; views read
`taskName`, and the console's edit box starts from `ownName`. A name is
validated by `nameProblem`: one line, not empty, at most 32 characters.
`task name <task> --clear` drops it. Each change is a `name` event naming
who made it ("by the developer", or "by claude-lead under delegation
(ready)").

**A delegate may name a task its delegation covers**, of any kind, as it
may post a note: a name is only shown. `checkDelegated` takes `task name`
and refuses every other `task` subcommand.

**Attention items carry the name.** `withNames` fills `AttentionItem.name`
at the end of `attention()` and `idleTurns()`, one read per task, so a
closed task's item (`[close-left]`) is named too. `itemTask` gives the
header text for `attention`, `delegated`, and the push summary
(`[converged] callboard.48 lanes: …`).

**Status keeps the tagline below the name.** `▸ demo.1  advisor console
(repo, branch …)`, then `Title   <tagline>`. The title follows the name
(in `status`, `log`, `report show`, and `briefing show`) only when it says
more (`titleBeyond`): a task without a name whose short title is its whole
fallback would otherwise print the same words twice ("Briefing on demo.1
Task of demo ("Task of demo")", as the first full run showed). `task add`
keeps `task <id> added in …` as its first line, which the console's form
and other scripts read the ID from (review round 1: a name between the ID
and "added" stranded the form's task on hold), and says on a second line
what the task shows as beside its ID, with the command to name it when it
has no name. The form reads that line, so the launch plan's heading names
a new task before the board has its row.

**The console.** A pane may carry `sub`: its title (with the ID) gets
class `name id`, which never shrinks (`flex: none`), and the name follows
in dim as `.sub`, with an ellipsis and a large flex-shrink, so it is cut
before the tag and the ID never is. Task, thread, attention, and
delegated panes use it, and the status line shows the focused pane's
name. Rows elsewhere use `tid` (the ID with the name in dim) or
`tidText`: workstream rows, repository task rows and PR rows, idea task
rows (with the title below when it says more than the name), agents
rows, usage labels for the task dimension, the profile panes' token
shares, the crumbs, the start and close confirmations, and the headings
of the question, PR body, report, launch plan, brief, title, and name
dialogs. `:name` and `:title` read a first word that is a task the board
knows, or is shaped like a task ID (an initiative's ID may hold dots, as
in `ops.eu.3`), as the target, and change nothing when that task is closed
or does not exist, rather than renaming the task in view (review rounds 1
and 3). An open task's name comes
from its `TaskView`; any other task's (a closed one in attention, agents,
or usage) from the board's new `names` map. `:name [TASK] [WORDS]` and a
name dialog set it; the new-task form has a name field, and the branch it
suggests follows the name (`/api/branch?taskname=`).

**Branches.** `branchFor({ name, title }, id)` slugs the name's words (up
to four) when there is one, else the title's first three, else the ID;
`task add` says which it used ("named from the name").

**The attach line.** `attachOf(c, participant, who)` in `src/board.ts`
gives `{ command, note }`. The command is offered only when the stored
status says the session should exist (launching, running, unconfirmed,
ambiguous) and the runtime agrees: `adapter.inspect(ref)` finds the tmux
session, its harness is alive, and it carries the participant's latest
launch. The stored status lags until the watcher's next pass, and a reused
name can carry another launch, so trusting the row alone could offer a
dead command or one that reaches a different session (review round 1).
Otherwise the note says why: the session is gone or its harness exited
(retry once Callboard records it), the name now carries another launch,
the session has not started (`callboard start`), it failed or ended
(`callboard retry <participant>`), its task is closed, it is external, or
Callboard does not know it. `QuestionView.attach` is the asker's and
`ReportView.attach` the worker's. The dialogs show it right under the
heading: the command in a `code` element with a copy button, or the note
in amber. The line updates on each board while the dialog is open (a
session that ends, a task that closes, a question answered elsewhere),
without touching the drafts.

Merging main brought in the advisor's dialogs (the briefing, the ask
panel beside a question, a report, a brief, and an idea), whose headings
now name the task as the others do. `[advisor-waiting]` and the other
advisor items take the name in their headers like any attention item.
So does each change in `:memory`'s list that names a task (review round
9).

Those advisor dialogs open from an attention item too (`b`), so each
`AttentionView` now carries `attach`, the line for the session the item is
about (round 9). The item's producer names that session in its
`participant` field wherever it knows it: a relay names the participant
whose turn it is, advisor work the advisor session it was given to (or
the author whose answer a briefing waits on), and session items (stopped,
typed, permission, a launch, a handoff, idle, close-left) their session.
Reading it from the item's key instead picked the author for a reviewer's
relay (round 11). `itemParticipant` falls back to the task's author or
worker, who acts next, for an item about the task as a whole (converged,
ready, a PR). A question's line is its asker's and a report's its
worker's, as before. Where there is no session, the line says why: advisor
work no session has taken up yet, or a queued task with no roles planned
(`callboard plan`, then `start`). Only an item with no task and no
session has no line. The briefing, the brief, and the read-only brief
show the line under the heading when they open while an attention item of
their task is focused (`itemFor`), and not when opened from a task. They
keep the item's key and read its line from the latest board when they
draw it. So a board that arrives while the read-only brief is still
loading is not overridden by an older line (round 11). Each board updates
the line, and once the item is gone (acknowledged or resolved) the line
says so instead of offering a command.

A later request from the developer, added to the brief on 2026-12-02: the
"ask the advisor" box is five lines tall in every dialog (`ASK_ROWS`),
where it was three by default and two in the question, brief, and idea
dialogs. Nothing shrinks it; a dialog taller than the window scrolls in
its overlay.

## Outcome

Shipped: branch `task-names` merges it. All six decision criteria are met.

Verification: `npm run check` passes at the converged revision 9e57578
(400 unit tests, 127 end-to-end tests, and the leftover check). After the merge with main and the taller ask box, it passes again
(423 unit tests, 135 end-to-end tests, and the leftover check), and
with round 9's fixes (425 unit tests, 135 end-to-end tests, and the
leftover check). After a second merge with main, which brought in
background detection (#54; its idle items carry their session too), it
passes at 16e2880 (448 unit tests, 136 end-to-end tests, and the
leftover check). After a third merge with main, which brought in the
safe test cleanup (#56), it passes at acab392 (440 unit tests, 142
end-to-end tests, and the leftover check). New
tests:

- `test/names.test.ts`: the rule, `titleBeyond`, and the push summary.
- `test/board.test.ts`: the board's names, including closed tasks and
  excluding another client's. `attachOf` for a live session, a vanished
  one, an exited harness, a reused ref carrying another launch, a ref
  carrying none, and a closed, a not-started, and an ended task's
  session.
- `test/console-page.test.ts`: pane headers and their CSS, rows, crumbs,
  the status line, `:name` and its dialog, the form's name, branch, and
  launch-plan heading, the attach line on a question and a report with a
  live and an ended session and its refresh on board updates, and `:name`
  and `:title` with a closed, missing, dotted, or ordinary first word.
- `test/e2e-task-create.test.ts`: `task add --name` and its two lines,
  `task name`, `--clear`, the fallback, `status`, `attention`, `log`, and
  a delegate's name.

Twenty end-to-end expectations changed with the headers.

Review: codex-reviewer converged in round 7 after three rounds of
findings, all fixed.

- Round 1 had six findings:
  - a name between the ID and "added" stranded the form's task on hold;
  - the attach command trusted the stored status rather than the runtime;
  - an open dialog's attach line went stale;
  - `:name` with an unknown ID renamed the task in view;
  - the launch-plan heading showed IDs only;
  - idea rows lost the tagline.
- Round 3: a dotted initiative ID (`ops.eu.3`) was not read as a target.
- Round 5: a first word like `constructor` was found on the names map's
  prototype.
- Round 9, after the merge with main: the briefing or brief opened with
  `b` from an attention item had no attach line, and `:memory`'s changes
  named tasks by ID alone.
- Round 11: that line chose the author for a reviewer's relay and for
  advisor work, gave no line for a task with no sessions, and the
  read-only brief could open with a line older than the latest board.

## Deferred or Reopen Items

- The lead names the open tasks after this merges (brief item 4).

## Appendix: Skills Invoked

- `engineering-journal` — this entry, opened and closed.
- `review-exchange` — the author's rounds with codex-reviewer.
