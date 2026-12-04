---
status: shipped
opened: 2026-12-03
updated: 2026-12-04
prs: [84]
beta_skills: [pr-guide]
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
  `callboard-test-first-task-<home tag>-<task>.json` (a task's next run,
  with the task and its Callboard home), each written whole with a
  rename. Every waiter reads
  every request at each check, under the admission lock, and orders the
  waiters with `goesBefore` (`src/core/testqueue.ts`): a run moved first
  goes before every run that was not; of two moved first, the one moved
  later goes first; otherwise arrival. The brief suggested a field in the
  tickets. A separate file serves both cases, including a task with no
  run waiting yet, and never rewrites a file another waiter holds locked.
  A request moves one run: a task's moves the earliest of its waiting
  runs that one of its sessions started. The admitted run removes the
  requests that moved it, and no other run moves. A task's request no run
  took within a day is ignored and swept.
- **No deadlock with older runners.** A ticket carries `format: 2` when
  its runner reads requests. A ticket without it, from a branch that has
  not merged this change, is never moved, so a runner that orders by
  arrival alone and a new one never each count the other ahead. A test
  checks 300 seeded queues: exactly one waiter sees itself at the head,
  and it is the one `callboard tests` lists first.
- **What a run announces.** The ticket adds the directory the run tests
  (a real path), the Callboard session it was started from (task,
  participant, and the home's identity, from the environment every
  launched session has), its commit, cost, and how many files it names. A waiter
  writes why it waits to `callboard-test-wait-<pid>.why` at every check;
  it goes with the ticket. The run lock adds the same fields, its
  arrival, and who moved it first. A quick check holds
  `callboard-test-quick-<pid>.lock` while it runs; it still takes no
  place, writes no log line, and waits for nothing. The admitted log line
  gains `first=<by>` when a request moved the run.
- **Reading.** `src/testqueue.ts` reads the files and changes nothing; an
  entry whose pid is gone is left out at once, and the next admission
  check removes its file. A run maps to its session's task, else to the
  task that owns the worktree it tests. Time left is the median `took=` of the last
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

Shipped in #84 from branch `test-queue-view`, which merges this entry.
The review converged in round 11 at `f2bcb97`, where the reviewer's full
`npm run check` passed: typechecking, 570 unit tests, 200 end-to-end
tests, and the leftovers check, with none skipped. Each decision
criterion holds there:

1. A waiting run is listed with its place and the reason it last gave,
   moves to running once admitted, and is gone once killed
   (`test/runner.test.ts`, with real runners).
2. A run moved first is admitted before earlier waiters and still waits
   for room on the machine. Every waiter counts ahead of it the runs
   listed before it, so none deadlocks: a seeded test checks this over
   500 queues, 223 of them reordered by a request, including queues with
   older runners' waiters.
3. A run maps to its task from an author's and a reviewer's worktree, or
   from the session that started it (`test/testqueue.test.ts`).
4. `judge` in `test/admission.ts` is unchanged. Only the order changes,
   and only on a request.

Verification: `test/testqueue.test.ts` (order, agreement, estimates,
task mapping, client scoping, home identity, moving and undoing), three
tests in `test/runner.test.ts` with real runners (a waiting run listed
with its place and reason, then running, and a killed waiter gone; a run
moved first admitted before an earlier waiter; a task's request spent by
its earliest run only), a console-page test of the pane and `:tests
first`, an end-to-end test of the `tests` delegation and a session's
scoped read (`test/e2e-delegation.test.ts`), and
`test/e2e-lanes.test.ts`, which exercises the new read and developer
command. No test follows a real launched session that records
`CALLBOARD_HOME_ID` in its run: `buildLaunch` and the runner are tested
separately.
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

### Review round 3

The reviewer (round 3, at `d943e45`) confirmed round 1's findings 3, 5,
6, 7, and 8, and found six problems, all fixed:

1. A task's request made while no run of it waited still matched by
   directory. If the task closed and another client's task took over the
   worktree, the other task's run took the request. Directory ownership
   can change after a request is written, and the runner cannot read the
   database to check it. So the task's identity now comes from the run
   itself: every session Callboard launches carries `CALLBOARD_TASK` and
   `CALLBOARD_HOME`, and the runner records them in its ticket. A task's
   request matches only those, so a run started by hand in the worktree,
   or by another home's task of the same ID, takes nothing. A run already
   waiting is still moved by pid, judged by the view's mapping at the
   moment of the move.
2. The reader opened the admission lock to append, which a read-only
   sandbox refuses (`EROFS`). It then fell back to pids, which that
   sandbox cannot see, so the queue looked empty. Every read now opens
   read-only, an empty queue gets no lock file, and the held flocks decide
   whether a run is alive even when the gate is busy or missing.
3. One task request credited every waiting run of the task, so the list
   showed the reviewer's run ahead of an earlier waiter, and that changed
   as soon as the author's run spent the request. A request now credits
   one run, the task's earliest waiting (`credits`), and admission spends
   exactly the requests that moved the admitted run. The seeded test now
   checks, for every queue, that admitting any run leaves the rest in
   the order they had.
4. The list was labeled "in the order they start", but a unit-only run
   listed second can start before a held full run listed first. The
   numbers are now labeled queue order, and each line says when it can
   start.
5. Two estimate tests read the caller's `CALLBOARD_TEST_E2E_RUNS`. They
   now set or clear it for the test and restore it afterward.
6. The seeded generator multiplied past 2^53 and lost its low bits: of
   500 queues, one had a request and none reordered. It is now mulberry32
   in 32-bit integers, and the test asserts how many queues a request
   reordered (223 of 500), how many of those include an older runner's
   waiter (135), and how many a task's request moved (107).

### Review round 5

The reviewer (round 5, at `38e577a`) confirmed every earlier finding
resolved, and found two problems, both fixed:

1. A run whose session named another Callboard home fell through to the
   worktree owner, so it showed as a local task's run in that task's
   client's view. A local delegate could then move it, or undo by its pid
   the other home's request for its task. A session of another home now
   belongs to none of this home's tasks. Undo by pid never removes
   another home's task request. The worktree's owner decides only for a
   run started by hand.
2. The CLI and the runner compared homes as resolved paths, so a home
   reached through a symlink and the same home by its physical path did
   not match, and a pending request was stranded. The first fix matched
   any shared spelling; round 7 replaced it (below).

### Review round 7

The reviewer (round 7, at `718f730`) found that matching homes by any
shared spelling breaks when a symlink moves. A request made through
`current` while it named home A recorded `[A, current]`. A session of
home B, launched after `current` moved to B, recorded `[B, current]`. The
two shared `current`, so B's task of the same ID could spend A's request.

No path can fix this: a path can name another home later, and a lane
sees only the home's `spool` and `status`, bound at the path as given, so
a lane cannot compute the physical path at all. A home now has an
identity of its own: a random UUID that `openDb` makes once in the
`settings` table (`homeId`). Callboard passes it to every session it
launches as `CALLBOARD_HOME_ID`, in a lane or not, and the runner records
it. Requests and sessions match on it alone, and paths play no part. The
same database reached through a symlink has the same identity, and a
symlink moved to another home reaches another identity.

### Review round 9

The reviewer (round 9, at `7052920`) found that a session launched before
the home identity existed, which carries `CALLBOARD_TASK` but no
`CALLBOARD_HOME_ID`, was recorded as started by hand. Its run then went
to the owner of the worktree it tested, so another client's session in a
shared worktree could be shown as a local task's run and moved by that
task's delegate. Such a session's runs now record the task with an
unknown home. They belong to no task, are counted in a client's view as
others', are the developer's alone to move, and take no task's request.
Each session sheds this when it is relaunched. Only a run with no
Callboard session at all is attributed by its worktree.

### Merge with main

Main gained #77, #79, #81, #82 and #83 while this PR was open, and was
merged in as a merge commit. #80 (reviewer reuses check) merged later,
and main was merged in a second time, again as one merge commit. Its one
conflict was in `previewParticipant`'s launch arguments, where this
branch's `homeId` and #80's `writableDirs` are both kept. Only #81 (idle versus waiting)
touched the test queue. It moved the runner's ticket
and run-lock readers into a `src/testqueue.ts` of its own, so the
watcher could say how many runs wait ahead of a session's test run.
The two `src/testqueue.ts` files are now one: #81's readers first, then
`callboard tests`. The merge changed three things:

- **One ticket format.** #81's `parseTicket` now reads this runner's
  fields too (format, directory, session). The runner's `waiters` and
  `firstRequests` go through `waitersIn` and a new `requestsIn`.
- **The waiting count follows the order.** `queuePlace`, the watcher's
  "N runs ahead", reads the requests to move a run first and counts by
  `placeOf`, as the runner does. A run moved to the head reads "next in
  line", and the runs it passed count it ahead of them. The test is
  "a run moved to the head of the queue has the runs ahead of it counted
  as the runner counts them…" (`test/waiting.test.ts`).
- **A reader's lock try can't cost a run its registration.** #81 noted
  that trying a lock outside the admission lock can take a new ticket's
  lock just before its runner does, and the runner then falls back to
  the pid lock. `callboard tests` tries locks outside the admission lock
  when that lock stays busy for 2 s. It cannot read `/proc/locks`
  instead: in a lane's pid namespace that file hides outside processes'
  locks. So the runner now waits up to 2 s for a lock it has just made
  (its ticket, run lock, or quick check's file). The test is "a reader
  that tries a new ticket's lock as its run registers does not lose the
  run its place…" (`test/runner.test.ts`).

### Review round 13

The reviewer (round 13, at the merge commit `6dfcd74`) found that
`callboard tests` and the console left out a run of an older runner that
holds only a slot lock. Admission and #81's watcher count such a run. So
with an older runner holding slot 1 and the end-to-end limit at one, the
view said "0 running": it placed an earlier full run as "next, once the
machine has room", where admission held it, and a later unit-only run
"after 1 run", where admission let it pass. The view now reads the held
slot locks as `runsIn` does, leaving out a slot that names a run of this
runner. Such a run is listed by its slot, counts toward the limit, and
makes the summary say that a new run's wait is not known.
`test/waiting.test.ts` now checks the view against the runner's count in
#81's held-slot fixture, including a run of this runner that holds a
slot. The round also made a test from main deterministic: its "31m 00s"
assertion now allows for the seconds the test itself takes, because the
test clock is the real clock plus an offset.

The quick check after the second merge failed twice in
`test/waiting.test.ts`. A second "no progress for 32m 00s" assertion
from main had the same clock flake as round 13's, and now goes through
the same bounded check. The other failure was in this branch's test of
a moved run: the watcher read the run as waiting for no test run. #81's
`procLocks` read `/proc/locks` once, and the kernel writes that file a
page at a time by position in its list of locks. A lock taken or freed
elsewhere during the read can shift a lock held all along out of it. A
churn script missed a held lock in 4.9% of single readings, 0.15% of two
combined, and none of 441 three-reading tries. `procLocks` now combines
three readings (`LOCK_READS`). A lock freed during them still shows, so
a run that has just gone counts for one more look.

### Review round 15

The reviewer (round 15, at `f7b9215`) found that the fixture of the
three-readings test built the file's `/proc/locks` name from only the
low 8 bits of the device's minor and 12 of its major. On a temp
filesystem with device 0:300 it wrote `00:2c` where the watcher looks
for `00:12c`, and the test failed. The decoding is now one function,
`lockKey`, which the watcher and the fixture share, and a test checks
it against known devices, 0:300 among them. That test also found the
decoder let a major past 12 bits spill into the minor, which no Linux
device has; its masks now match glibc's `major()` and `minor()`.

### Third merge with main

Main gained #85 to #93 while #84 waited, and the lead asked for a third
merge. #89 had fixed the same missed `/proc/locks` lock its own way:
`procLocks` reads the file until two readings in a row agree, or ten
times, and counts a holder in any of them. That stops early on a quiet
machine and reads more under churn, so the merge keeps it and drops
this branch's fixed three readings (`LOCK_READS`). `lockKey`, with its
test, stays, and `procLocks` uses it. #89 also sorted tests into unit,
CLI, and end-to-end tiers and split `test/runner.test.ts`: this branch's
`callboard tests` delegation and lane checks moved with their tests to
`test/cli-delegation.test.ts` and `test/cli-lanes.test.ts`, and its
runner tests (the queue view, a moved run, a task's request, the
runner's brief wait for its new lock) to `test/runner-queue.test.ts`.
#93's health command sits beside this branch's `tests` in the console's
command list.

### Review round 18

The reviewer (round 18, at the merge `ebc416b`) found two ways
`callboard tests` misdescribed a run after #89. The runner counted the
files a run names from its argument tokens, so `npm test --
--test-name-pattern demo` read "1 file named" for the whole suite, and a
quoted glob read as one file whatever it took in. The count now comes
from the paths the runner itself selects, each file once by its
resolved path, with no path read as the full suite. And with #89's CLI
tier, a run without end-to-end files is no longer unit files only: the
view, its place text, and the runner's own message now say "no
end-to-end files", the recorded fact. Admission's rule is unchanged. A
test in `test/runner-queue.test.ts` holds three runs of the quick
fixture in the queue (options only, a glob, a CLI file named twice
beside a unit file) and checks how each is listed.

## Deferred or Reopen Items

- Show a task's recorded check commit (`callboard.99`) once it merges.

## Skill Feedback

### pr-guide (beta)

- **Confirmation**: its rule to report validation at its actual strength
  held. The body for #84 reports the reviewer's full check at `f2bcb97` as
  an observed check, and names the one path no test covers end to end, a
  launched session recording `CALLBOARD_HOME_ID`, rather than calling the
  change fully verified.

## Appendix: Skills Invoked

The context of this effort was compacted once, so this list is what the
record shows, and may be incomplete.

- `engineering-journal` — this entry, its review-round updates, and its
  close.
- `pr-guide` (beta) — the body of #84.
