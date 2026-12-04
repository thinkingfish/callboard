---
status: open
opened: 2026-12-03
updated: 2026-12-03
---

# Show the test queue, and move a run to its head

`callboard tests` lists the `npm test` runs in progress, those waiting in
the order they start, and the quick checks that run outside the queue,
each with its task. `callboard tests first <task>|<pid>` moves a waiting
run, or a task's next run, to the head of the queue. The console shows
the same in a pane of the agents view. Callboard task `callboard.102`.
Single-PR lifecycle.

## Goal

The developer asked, 2026-12-03, "how do you check the state of the test
queue?". The lead pieced it together from three sources:
`$XDG_RUNTIME_DIR/callboard-test-runs.log` (`admitted` and `finished`
lines, with no waiting runs in it), `pgrep -af test/run.ts` (every run
twice, with no task), and `uptime`. A waiting run said why it waited only
in its own output. With full runs waiting 60 to 80 minutes, nobody could
see who was ahead, whose run each was, or how long the wait would be.
The developer also said "having the ability to get to the head of the
test queue is valuable".

## Decision Criteria

Written at the start of the work:

1. A waiting run is listed with its place and the reason it last gave;
   an admitted run moves to running; an exited or killed run disappears
   from the list without a sweep.
2. A run moved first is admitted before earlier waiters, still waits for
   room on the machine, and no waiter deadlocks: every waiter computes
   the same head.
3. A run maps to its task from an author's and a reviewer's worktree.
4. `test/admission.ts`'s resource decisions do not change. Only the order
   changes, and only when the developer or a delegate asks.

## Scope

In: the runner's announcements (ticket fields, a `.why` file per waiter,
a file per quick check), the shared order rule, `callboard tests`,
`callboard tests first`, a `tests` delegation kind, the console pane and
`:tests first`.

Out: the recorded checks of `callboard.99` (PR #80), which had not merged
when this work started. Each run records the commit it tests (`git
rev-parse HEAD` at start) instead, and the view shows it for every run.

## Evidence

- Waiters already held tickets (`callboard-test-wait-<pid>.ticket`) with
  their arrival, and each kept its arrival in memory; the brief notes
  that a ticket edited by hand made every waiter count another as ahead,
  so none started.

## Design and Implementation

- **Order as requests, not edited tickets.** `callboard tests first`
  writes `callboard-test-first-pid-<pid>.json` (a waiting run) or
  `callboard-test-first-task-<task>.json` (a task's next run, with the
  task's worktrees), each written whole with a rename. Every waiter reads
  every request at each check, under the admission lock, and orders the
  waiters with `goesBefore` (`src/core/testqueue.ts`): a run moved first
  goes before every run that was not; of two moved first, the one moved
  later goes first; otherwise arrival. The brief suggested a field in the
  tickets. A separate file serves both cases, including a task with no
  run waiting yet, and never rewrites a file another waiter holds locked.
  The admitted run removes the requests that named it, so a task's
  request moves only its next run. A task's request no run took within a
  day is ignored and swept.
- **No deadlock with older runners.** A ticket carries `format: 2` when
  its runner reads requests. A ticket without it, from a branch that has
  not merged this change, is never moved, so a runner that orders by
  arrival alone and a new one never each count the other ahead. A test
  checks 300 seeded queues: exactly one waiter sees itself at the head,
  and it is the one `callboard tests` lists first.
- **What a run announces.** The ticket adds the directory the run tests
  (a real path), its commit, cost, and how many files it names. A waiter
  writes why it waits to `callboard-test-wait-<pid>.why` at every check;
  it goes with the ticket. The run lock adds the same fields, its
  arrival, and who moved it first. A quick check holds
  `callboard-test-quick-<pid>.lock` while it runs; it still takes no
  place, writes no log line, and waits for nothing. The admitted log line
  gains `first=<by>` when a request moved the run.
- **Reading.** `src/testqueue.ts` reads the files and changes nothing; an
  entry whose pid is gone is left out at once, and the next admission
  check removes its file. A run maps to a task when its directory is a
  participant's worktree. Time left is the median `took=` of the last
  five finished runs of the same cost, less the time run so far. A new
  full run's wait is modeled on the end-to-end limit alone: the runs in
  progress free their places as they end, and each waiter with
  end-to-end files ahead takes the next free place for its usual time.
- **Scope and delegation.** From a session Callboard launched, or in a
  client's console, runs of other clients' tasks and runs of no task show
  only as counts. `tests first` is the developer's, or a delegate's under
  the new `tests` kind, for a task the delegation covers; a run of no
  task stays the developer's to move.

## Outcome

Open. Verification so far: `test/testqueue.test.ts` (order, agreement,
estimates, task mapping for author and reviewer worktrees, client
scoping, moving and undoing) and two new tests in `test/runner.test.ts`
with real runners (a waiting run listed with its place and reason, then
running; a killed waiter gone; a run moved first admitted before an
earlier waiter, and the earlier one following), a console-page test of
the pane and `:tests first`, and an end-to-end test of the `tests`
delegation and a session's scoped read (`test/e2e-delegation.test.ts`);
`test/e2e-lanes.test.ts` exercises the new read and developer command.
Test homes read a queue of their own (`CALLBOARD_TEST_QUEUE`, set by
`setup`), never the developer's.

The console's board is pushed only when it changes, so its copy of the
queue is rounded to the minute and leaves the load out (the status bar
shows the machine); the CLI shows both exactly.

### Review round 1

The reviewer (round 1, at `786d856`) found eight problems, all fixed:

1. A task's move or undo used every directory the task had ever had, so a
   closed task could move the run of an open task (another client's) that
   reused its worktree. A task now names only the worktrees it owns, by
   the rule the view already used.
2. A run's liveness came from its pid, which a sandboxed session with its
   own pid namespace cannot see: the queue looked empty there. Liveness is
   now the held flock, tested under the admission lock; the pid stands in
   only without flock. Pid requests are swept when no held ticket names
   the pid.
3. Moving a run ahead of an earlier waiter of an older runner left both
   counting nobody ahead. The first version's seeded test applied the new
   rule to both. Older runners' waiters now start segments that no move
   crosses, and the seeded test checks each waiter under its own runner's
   rule: 500 queues, every waiter counting ahead of it exactly the runs
   listed before it.
4. The list did not show the unit-only bypass. The queue's place now comes
   from one function (`placeOf`) that admission and the view share, and
   each waiting run says where it stands; a run that already goes next has
   no "first" button.
5. A move read the queue outside the admission lock. It now reads and
   writes under it, and temporary files carry the writer's pid.
6. `--undo` with a pid missed a task's request that had moved it. It now
   removes whatever moved the run.
7. The new-run estimate assumed two end-to-end places with nobody waiting.
   Run locks now record their limit; the estimate takes the caller's
   setting, else the latest run's.
8. A request file holding JSON `null` threw in every admission check and
   board. It is now no request; tickets and run locks holding `null` are
   treated as empty too.

## Deferred or Reopen Items

- Show a task's recorded check commit (`callboard.99`) once it merges.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
