---
status: shipped
opened: 2026-12-30
updated: 2026-12-30
prs: [221]
---

# A queue for each initiative, and linked tasks drawn as a stack

Callboard task `callboard.237`. Single-PR lifecycle: the branch
`stack-queue` merges it. The plan below was reviewed before any code; what
was built differently is under Outcome.

## Goal

An initiative becomes a named, standing queue. Its tasks have an order, so
"later" is a place in the queue. A link between tasks means only that one
depends on the other, and linked tasks are drawn together as a stack, the
bottom one merging first. A goal becomes optional, and it and the name can
be changed.

This is the first of three tasks agreed with the developer on 2026-12-29.
Starting a task when the draft PR of the one below opens is the second
(stack-work). Briefings that know the whole stack are the third
(stack-briefings). Neither is built here.

## Decision Criteria

Written before the implementation.

1. After an upgrade nothing starts being `[ready]`, and nothing stops: every
   existing wait holds as before. Refuted by any existing task whose
   readiness changes when the new version first opens the database.
2. `callboard status` and the console give the same order, the same stacks,
   and the same next task. Refuted by a test that builds both from one
   database and finds a difference.
3. No task is left out of the view or shown twice, whatever the links.
   Checked over every set of links among four tasks, in every order of
   making them.
4. A task's state can be read from the text of its row, without its color.
5. An initiative with no goal shows no goal line and no placeholder.

## Evidence

Read on commit 37c2b29.

- `task_after` holds the links. It gates `[ready]` (`readyItem` in
  `src/queue.ts`) and a delegate's `start` (`notReadyReason`). There is no
  order: status and the console list tasks by when they were added
  (`q.tasksOf`).
- Four places insert tasks: `task add`, a derived task, a schedule's run,
  and the writer's docs task.
- A started task whose sessions cannot run yet waits in another list,
  `launch_waits`, oldest start first (`startWaiting`, `heldLaunches`). The
  views call a place there "2nd in line".
- An initiative's name and goal are set by `initiative add` alone. Status
  prints `Goal      (not set)` when there is none. The console shows
  nothing.
- This repository's own initiative has the hard case today: five open tasks
  wait for `callboard.237`, and one waits for one of those five. The
  database does not say which of the five depend on it and which only meant
  "later".

## Plan

### 1. The order

`tasks` gets one column, `queue_place` (integer, NULL when never moved).
Tasks sort by place, those with none after the rest, then by when they were
added. So a new task goes to the end whichever of the four places adds it,
and an existing queue starts in the order its tasks were added, with no
migration beyond the column.

A task is in the queue while it has not started, by the one existing
definition (`isNotStarted` of its prediction). A held task and one that
waits for another keep their places.

    callboard task move <task> first | last
    callboard task move <task> before <other> | behind <other>

"Behind", since `task after` and `task add --after` already mean a
dependency. In the console, `:move [TASK] first|last|before T|behind T`
runs the same command, for the focused task when none is named, with Tab
completion and a line in the help.

A move renumbers the initiative's queue in one transaction. It is refused,
with the reason, for a task that has started or closed, and for another
initiative's task. Moving a task of a stack moves the stack's tasks that
have not started, together, and the reply says so. Moving one before or
behind a task of its own stack is refused, since its links set that order.
Moving is the developer's alone, as holding is: no delegation covers it.

**The next task** is the first in the queue that is not held and waits for
nothing. Status names it on a `Queue` line under the initiative; the console
names it in the workstream's pane. The other tasks each show their place,
such as "2nd in the queue". `[ready]` items of one initiative are listed in
the queue's order.

**The session limit and launches already waiting.** The queue holds what
nobody has started. `callboard start` takes a task out of it, and if no
session may run yet, its launches join the line for sessions, where they
start by themselves, oldest start first. So:

- The order of the line does not change: the watcher takes the oldest waiting
  launch first, and moving tasks in the queue does not reach it.
- The line orders only the launches in it, as today. `callboard start`
  asks at once whether a session may run now (`launchGate`) and does not
  look at the line. If a place frees and someone starts a task before the
  watcher's next pass, that task takes the place, and the waiting launch
  waits for another. This task leaves that as it is, and the design note
  says it; whether a start should join the line behind the launches that
  wait is proposed as an idea.
- Callboard still starts no task by itself. A free place does not start the
  next task.
- `callboard start` on a task other than the next still works, and prints a
  note naming the next one.

### 2. Links

`task after` and `--after` keep their commands and their effect. The help
and the guide say that a link is for a task that needs the other's work.

**Existing waits** all stay, as dependencies. None is dropped or converted
by the upgrade, and nothing guesses which meant "later".

To clear those that did:

    callboard task later                      # lists every open wait, with the command for each
    callboard task later <task>... [--for <other>]

`task later <task>` replaces the task's open waits, or only the one for
`--for`, with a place in the queue. Where tasks it waited for have not
started and are behind it in the queue, it moves to just behind the last of
them, so it stays later.

The command takes several tasks at once and settles them together. It
removes the waits, then places the tasks, each after those of them it
waited for, so the order of the arguments does not matter. In a queue B, C, A
where C waited for B and B for A, both `task later C B` and
`task later B C` give A, B, C. A task still in a stack through another link
moves with its stack. If a stack would then have to be both before and
behind another task, the command changes nothing, and names the wait to keep
or the link to clear.

Its reply
says which of them can start now, and that a delegate with `ready` may start
them, with `task hold` to keep one back. The event log records each wait removed.
`task after <task> --clear` stays, for a link made by mistake.

### 3. Stacks

A **stack** is a chain of open tasks of one initiative, each depending on
the one below it. It is worked out from the links when shown and is not
stored. The links are taken oldest first. A link joins two tasks when the
upper has none below it yet and the lower has none above it yet. A later
link therefore never changes a stack already drawn.

- **Two tasks depend on one.** The one linked first stands on it. The other
  starts a stack of its own, or stands alone, with its own place in the
  queue, and says "needs callboard.237, in another stack".
- **A task depends on two.** It stands on the first linked that is free, and
  says it also needs the other.
- **Another initiative's task** is always said in words. In a view of one
  workspace, another workspace's task is named only as one, as now.
- **A closed task** leaves its stack.

A stack takes one place in the queue, that of its first task in the queue's
order that has not started. Views list, for each initiative:

1. work under way: stacks with a task that has started, and started tasks
   that stand alone, oldest first;
2. the rest of the queue, in order;
3. with `--all`, closed tasks.

A stack under way whose upper tasks have not started keeps its place for
them, and they say it.

**In the console**, a workstream's pane draws a stack as one block, top task
first and bottom task last, as GitHub does. A vertical line in the column of
the state marks joins them. Under it: "merges from the bottom up". The line
is one character column inside the pane, so a narrow window wraps the text
beside it and never the line. Each row begins with its state as a word
beside the mark (running, ready, queued, held, parked, converged, and so on:
the words of the pane's title line). A screen reader gets a list labeled
with the stack's order. Inside a workstream, each task has a pane of its
own, in the same order, with a `stack` row: "2nd of 3 from the bottom; above
callboard.237, below callboard.239".

**In `callboard status`**, the same order, the line drawn at the left:

    ■ Callboard M1 [callboard]  workspace iop · delivery ON
      Queue     2 places; next to start: callboard.225 cost view
      ┌ ▸ callboard.239  stack briefings  (callboard, branch stack-briefings)
      │     Stage   queued after callboard.238
      ├ ▸ callboard.238  stacked work  (callboard, branch stack-work)
      │     Stage   queued after callboard.237
      └ ▸ callboard.237  stack queue  (callboard, branch stack-queue)
            Stage   ...
      ▸ callboard.225  cost view  (callboard, branch cost-view)
        Stage   queued, ready
        Queue   2nd, and next to start

A task named by itself (`status <task>`) prints a `Stack` line in place of
the drawing.

### 4. An initiative's name and goal

    callboard initiative edit <id> [--name N] [--goal G]

As `idea edit`. An empty `--goal` clears it; an empty name is refused. The
ID stays. The event log keeps the old text. In the console `:initiative
[ID]` opens a dialog with both fields, for the focused workstream when none
is named, and the workstream's pane says so. Without a goal, status leaves
out the line, and prompts leave it out as they do now. A session already
running keeps the goal its briefing gave it.

### Where the code goes

- `src/core/stacks.ts`, new and pure: the chains from the links, the views'
  order, the places, the next task, and a move.
- `src/queue.ts`: reads the rows for it, and holds `task move`, `task later`,
  and the texts both views share.
- `src/view.ts`, `src/board.ts`, `src/console.html`: the drawing. The board
  gives each workstream its groups in order, so the page works out nothing.
- `src/cli.ts`, `src/console.ts`: the commands, and what the console may run,
  with the same workspace check for each task a command names.
- `src/db.ts`: the column, with its schema fixture.
- The guide (`workspace.md`, `ideas.md`, `delegation.md`), the design note,
  and the console's help.

### Tests, each written first and seen to fail

- `test/stacks.test.ts` (unit): every set of links among four tasks, in
  every order of making them. Each task is in one group exactly once, each
  neighboring pair is a link, every open link not drawn is said in words,
  and adding a link leaves the groups drawn before it joined. Also the
  places and each kind of move.
- `test/queue.test.ts`: the next task past held and waiting ones, a launch
  that waits not being in the queue, and one database giving status and the
  board the same order and next task.
- The same file, for `task later`: every set of waits among four tasks, each
  subset of them converted, in every order of the arguments. The result is
  the same for each order, and no converted task is ahead of one it waited
  for, or the command is refused. B, C, A above is a case of its own.
- A CLI file: `task move`, `task later`, and `initiative edit`, with their
  refusals, and a new task from each kind of insert going last. Also a
  direct start while another task's launch waits, which pins what the design
  note says of it.
- `test/console-page.test.ts`: the block, its words, `:move`, and the
  dialog.
- `test/migration.test.ts`: the column, and an old fixture's readiness
  unchanged.
- By hand, in a browser: the pane at a narrow and a wide window, in a light
  and a dark theme, and in grayscale.

The schema change puts the PR in the full check's scope, which CI or a
recorded run covers as `check.full` says.

## The developer's choices

Each has a recommendation, which the implementation follows unless the
developer says otherwise.

1. **Does a delegate have to follow the order?** Recommended: no. It may
   start any `[ready]` task and is told which is next. Several tasks run at
   once, and a lead can have a reason to pass one, such as two tasks that
   touch the same files. The cost is that a place in the queue alone does
   not keep a delegate from starting a task early; `task hold` does. The
   other way is to refuse a delegate's start of any task but the next. Then
   one task that cannot start, such as a docs task with no readers, stops
   the queue until the developer holds or moves it.
2. **Which of two dependents stands on a task?** Recommended: the one linked
   first, since a stack then never changes shape because of a later link.
   The other way is a tree with branches, which keeps all of them together,
   but gives five unrelated tasks one place in the queue, and needs a column
   for each branch in a narrow window.

## Outcome

Built as planned. The criteria held:

1. `test/migration.test.ts` upgrades every schema fixture. A wait between two
   tasks is still there after it, and no task has a place.
2. `test/queue.test.ts` builds status and the board from one database and
   compares the order, the stacks, each task's place, and the next task.
3. `test/stacks.test.ts` goes over all 543 sets of links among four tasks that
   form no loop.
4. Each row of the console leads with its state as a word. Checked in a browser
   at 1200 and 380 pixels, in a light and a dark theme, and in grayscale. That
   look found one fault no test would have: the word ran into the task's name
   ("queued stack briefings"), so a dot now parts them.
5. `test/cli-initiative-queue.test.ts` clears a goal, and status shows no line
   for it.

What differs from the plan:

- **`task later` never has a conflict to refuse.** The plan had it refuse when
  a stack would have to be both before and behind another task. The test over
  every set of links, with any tasks named and with `--for`, finds no such
  case: the waits it drops are always all those of the tasks named, or all of
  theirs on one task. The rule in `src/core/stacks.ts` still throws there, for
  a caller that would drop other sets, and nothing is written then.
- **A move is refused only within a stack as drawn.** The links not drawn do
  not limit it, since they are said in words.
- **The direct start** is pinned at the gate (`launchGate`), in
  `test/queue.test.ts`, and not by a CLI test: the start that takes the free
  place would begin a session, which a CLI test may not.
- **The queue line** says "2nd in the queue; next to start", so that it cannot
  be read as "2nd in line", which is the line for sessions.

- **A wait for another initiative's task is not converted.** The plan missed
  that no place in one queue can keep a task behind one in another. The first
  implementation dropped the wait and called the task later. Review round 4
  found it, along with a listing that named another workspace's task, and a
  board that read a task's readiness from its display text, where a task ID
  can hold the same words. `task later` now refuses the wait and gives the
  command that clears it, the listing hides the task, and both views read the
  same readiness. Round 6 found
  that the listing still promised a place in the queue after either command. It
  now says that clearing keeps no order, and that after either one the task may
  start at once.

Proposed as an idea, not built: a start that joins the line behind the launches
already waiting for a session.

## Appendix: Skills Invoked

- `superpowers:brainstorming`: used to explore the code first. Its questions
  to the developer were left out: the design was agreed in the brief, and
  the plan goes to the reviewer.
- `engineering-journal`: this entry.
- `technical-prose`: the wording of this entry.
- `review-exchange` and `superpowers:receiving-code-review`: each finding was
  checked against the code before the plan changed.
