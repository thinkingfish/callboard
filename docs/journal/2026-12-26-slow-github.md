---
status: shipped
opened: 2026-12-26
updated: 2026-12-27
prs: [181]
---

# Keep slow GitHub replies from holding up every delivery

Callboard task `callboard.206`. Single-PR lifecycle: the branch
`slow-github` merges it in PR #181. Fixes idea I356. The plan below was
reviewed before any code.

## Goal

A pass never waits more than a few seconds in all for GitHub, and attention
never says a watcher that is only slow has stopped, or is to be killed.

## Decision Criteria

Written before the implementation, after the reproduction.

- With every `gh` call slower than the budget, a pass spends at most 3 s
  waiting for GitHub, however many PRs are due. Refuted by a pass whose
  waits add up to more.
- `gh pr create` runs at most once for one approval unless the developer
  asks for a retry, whether the watcher or the call dies before, during, or
  after it. Refuted by a second `pr create` nobody asked for.
- Recovery never overwrites text on GitHub that Callboard did not put or read
  there just before its write. Refuted by the loss of an edit made before
  that read. One made while the write's own request is on its way can be
  lost, as on `main`: GitHub has no conditional edit.
- No poll's data carries a time later than the poll's first call. Refuted by
  a `polled_at` after it.

## Scope

Every call to GitHub a pass makes. From the code, at `255f9c7`:

| Call | Where | Limit today | Kind |
| --- | --- | --- | --- |
| PR poll: `gh pr view`, authors' types, base tip, CI run, jobs and notices, linear-history rules, login | `src/prwatch.ts` | 20 s each | read |
| Visibility: `gh repo view` | `visibilityOf` in `src/privacy.ts`, from submissions, convergence, publishing, briefing posts | 20 s | read |
| `git push` of a converged commit, and again before the PR opens | `src/publish.ts` | 120 s | write |
| Branch head on GitHub before the PR opens | `src/publish.ts` | 20 s | read |
| `gh pr create`, `gh pr edit` | `src/publish.ts` | 20 s each | write |
| Comment list, `gh pr comment` | `src/briefingpost.ts` | 20 s each | read, write |
| `gh pr merge` of a scheduled run | `src/schedule.ts` | 20 s | write |
| `git fetch` of the base before a new branch | `branchStart` in `src/launch.ts` | 60 s | read |
| `git ls-remote` for a scheduled run's branch name | `branchUse` in `src/tasks.ts` | 15 s | read |

`park`, `close`, `resume`, and their kin take the tick lock to bring
sessions up to date (`freshenSessions` in `src/cli.ts`). That takes in the
spool, so it can ask for a repository's visibility, or start a derived task,
whose launch fetches. The budget therefore belongs to whoever holds the tick
lock, not only to a pass.

What a command calls without the lock (`pr restore`, `private-check`,
`start`, `task add`) still waits for its own answer: it holds up nobody
else.

tmux calls that never return are I160, not this task.

## Evidence

Reproduced on `main` at `255f9c7` with `test/cli-slow-github.test.ts`, three
PRs due and a fake `gh` that takes seconds a call. All three tests fail:

- A handoff waits for every poll: `the pass took 22056 ms with three PRs due
  and gh taking 3 s a call` (seven calls in a row).
- `[watcher]`, 70 s into a pass whose process was alive and calling `gh`:
  `The watcher is not running: the last pass was never, while 1 Callboard
  session runs`, with the command to start another.
- `[lock]`, in a pass that made another `gh` call meanwhile: `The tick lock
  has been held for 2m 34s ... so it may be stuck`, with `kill <pid>`.

The tests are not in the plan's commit, since they fail; they come with the
implementation.

The cause is as the report says. `pass` calls `watchPrs` before any task,
and each `gh` call is an `execFileSync`, so the calls add up. The two items
judge by elapsed time alone: `watcherHealth` by the age of the last finished
pass, `stuck` by how long the lock has been held. Neither looks at whether
the holder moves.

## Design and Implementation

### Calls that outlive the pass

A call to GitHub made in a pass runs as a child of its own, and a pass waits
for it only while its budget lasts (3 s for the whole pass). An answer that
comes later is read by the next pass. A command that takes in the spool
under the tick lock has the same budget; below, "pass" covers it too.

- **The call.** A new `src/github.ts` starts it detached, through a small
  `sh` wrapper that writes the output, the error, and last the exit status
  (by rename) into `<home>/github/<id>/`. It needs no new dependency.
- **The record.** A table `github_calls` holds one row per call: a unique
  key, the task, read or write, what it is in words, when it started, and
  for a write what it was for (commit, question, repository). The row is
  committed before the child starts.
- **The budget.** A pass waits only for calls it started itself, so a call
  already waited for in one pass costs the next nothing. When the budget is
  spent, a call still starts, and the step stops there until a later pass.
  At most 8 reads are in flight; polls beyond that stay due, oldest due
  first.
- **The step.** A step of several calls (a poll) runs again from its top in
  the next pass, and takes the answers already in from the record, so its
  code stays in order. An unanswered call throws `GithubPending`. The
  places that turn a failed `gh` into a default (`viewerLogin`, `ciOf`,
  `endedRun`, `linearHistory`, `visibilityOf`) pass it on, so "not answered
  yet" is never read as "no". The step's rows go in the transaction that
  stores its result.
- **Limits.** A read may take 60 s and a write 120 s. A pass that finds one
  older ends its process group, once `/proc` shows the pid is that call's,
  and treats it as failed (a read) or as of unknown outcome (a write).

With a fast GitHub everything still finishes in one pass, so what the
developer sees does not change.

Considered and rejected:

- *Stop polling once the budget is spent, keeping `execFileSync`.* The limit
  on one call would have to fall to the budget, and calls that took 4 to
  18 s on the day of the report would then never succeed. For a write, the
  limit kills a `pr create` whose outcome nobody then knows.
- *A worker thread in the watcher.* It dies with the watcher, and a
  `callboard tick` ends before its answers come. A restart during a
  `pr create` would lose the answer.
- *A second long-lived process that polls.* It needs its own lock, health
  item, and restart story, and publishing would still need the record above.

### How each step waits

- **Polls.** A poll records its start (`prs.poll_started_at`) and the local
  `origin/<branch>` it saw. When its result is stored, `polled_at` is the
  poll's start, never the time the result was applied. Anything that makes
  the PR's state newer than a poll in flight (Callboard's push, body edit,
  or merge, a sibling PR's merge, a PR recorded again) drops that poll and
  makes the PR due, through one function that replaces the bare
  `due_at = NULL` updates.
- **Merge readiness.** The `Check` line already gives `polled_at`; it will
  also say when a newer poll has not been answered yet. A scheduled run's
  merge waits while a due poll is unanswered, so it never merges on data
  older than it does today.
- **Private names.** While the visibility is unanswered, nothing is
  recorded and nothing is published. A submission is still taken in at once;
  its check is noted as owed and made by the next pass that has the answer.
- **Follow-ups.** When the convergence step waits for visibility, the task's
  existing follow-up handoffs are left as they are, neither cancelled nor
  sent, and its other handoffs go out.
- **Launches.** A launch in a pass whose fetch is unanswered waits in
  `launch_waits`, with the fetch as its reason, and is not listed as
  `[waiting: memory]`. A scheduled run whose branch name is unchecked is
  queued by the pass that has the answer.

### Pushing and opening a PR once

- A task has at most one write in flight. Until its outcome is known, that
  task publishes nothing else.
- Each pass first settles finished writes, by what the row says they were
  for, not by what the task wants now. So a PR opened for Q5 is recorded
  with Q5's body even when Q6 was approved meanwhile, and a task closed
  meanwhile still gets its PR recorded.
- An outcome is known only when the call exited 0 and gave what was asked
  (for a create, a PR URL). Every other end is **unclear**: a process that
  is gone or was ended at its limit, a non-zero exit (GitHub may have taken
  the write before the connection failed), or a create that printed no URL.
  An unclear write is compared with GitHub before anything else is done.
- What a create or an edit depends on is read in the same child as the
  write, just before it, never in an earlier pass. The child is a small
  script that reads, writes what it read into the call's directory, checks
  it, and only then runs `gh pr create` or `gh pr edit`. So however slow
  GitHub is, no pass interval falls between the check and the write. GitHub
  offers no edit conditioned on the text it replaces, so the time of the
  write's own request remains, as on `main`.
- The create's child reads the branch's head, which must be the converged
  commit, and the highest PR number from this branch in any state. The
  edit's reads the PR's title and body.

**Opening.** An unclear create lists the PRs from this branch into this base
in every state, and looks at those numbered above the recorded one. A PR is
Callboard's own when all of these hold: its head is in origin's repository
and at the converged commit, its author is the `gh` login, and its title and
body are the approved ones (`sameBody`).

- Exactly one, and it is Callboard's own: recorded, whatever its state. One
  closed meanwhile shows as `[pr-closed]`, and no other is opened.
- Any other new PR: nothing is recorded and nothing on it is changed.
  `[publish]` names the PRs and gives `callboard pr --task <task> --url
  <url>` to record the right one. Recording compares its body with the
  approved one and shows a difference as `[pr-body-edited]`.
- None: `[publish]` shows what `gh` said, or that the outcome is unknown.
  The create is not repeated by itself, since the list may lag. `callboard
  pr retry` makes the comparison again, against the first attempt's recorded
  number, and creates only if there is still none.

The approved text gets no marker, since the PR carries exactly what the
developer approved. A PR the developer opens by hand in that window, with
the same account, commit, title, and body, passes as Callboard's own; it is
the PR they approved, and recording it changes nothing on it.

**Editing the title and body.** An unclear edit reads the PR back and
compares each of the two with the approved text and the text recorded before
the edit:

- Both are the approved text: done.
- Each is the approved text or the earlier one: the edit did not arrive, or
  not whole. It is recorded as failed and shown as `[publish]`, whether `gh`
  said why or the outcome is unknown. It is never sent again by itself: the
  text just read may be a pass old, and someone may have edited it since.
  `callboard pr retry` sends it in a new child, which reads the PR afresh
  and writes only if the title and body are still the approved text or the
  earlier one. If not, it writes nothing, and the next case applies.
- Either is something else: someone edited the PR meanwhile, and nothing is
  written. The approval is recorded as the PR's (`body_question`) with
  GitHub's body, so `[pr-body-edited]` offers `pr restore` and `pr keep`. If
  only the title differs, it is left alone and logged. If a newer approval
  waits, its edit is recorded as failed, naming the change, and goes only
  when the developer retries it, and only over the text that failure showed.

**The others.**

- *push*: Callboard reads the branch's head on GitHub. At the converged
  commit, it is done. Otherwise a failure is a failure, as today, and an
  unknown outcome is pushed again by itself. That is safe on an old read,
  unlike an edit: it is never forced, so git itself refuses to replace
  commits the converged one does not contain.
- *comment*: a failed attempt, as today: found by its marker at the next
  try, after the back-off. If someone deleted the comment in between, it is
  posted again, as today.
- *merge*: the PR is polled first. If it is still open on the same head, a
  failure holds the run, as today, and an unknown outcome is tried again
  with `--match-head-commit`.

This also closes a gap on `main`: a watcher that dies between
`gh pr create` and its record tries to create the PR again.

### Telling slow from stuck

A pass writes what it is doing to a small file beside the lock,
`tick.progress`: its pid, the time, and the step in words ("polling PR
#12", "callboard.48", "usage"). It is written as each task and each step
starts, and each time a wait for GitHub starts.

- **Moving**: the holder's step changed within the last 2 minutes
  (`STUCK_AFTER_MS`, unchanged). **Stuck**: it did not. A holder that
  reports no steps (`callboard say`, an older Callboard) is judged by how
  long it has held the lock, as today.
- Who the watcher is and who holds the tick lock are two questions, answered
  by the two locks: `watch.lock` names the watcher, `tick.lock` the process
  that works now, and for what. That may be `callboard tick`, `park`, or a
  refresh before `close`, with or without a watcher. No text calls the
  tick lock's holder the watcher unless the same process holds both.
- `[watcher]`, no pass finished for 30 s and three intervals, reads:

  | Watcher | Tick lock | Text | Action |
  | --- | --- | --- | --- |
  | runs | its own, moving | "The watcher (process 41) is running, but its pass has taken 1m 10s so far. It is polling PR #12, for 4s." | wait |
  | runs | another's, moving | "The watcher (process 41) waits for callboard process 52 (callboard tick), which has worked for 1m 10s. It is polling PR #12, for 4s." | wait |
  | runs | free | "The watcher (process 41) is running, but has finished no pass since 16:57." | look at its terminal |
  | none | moving | "The watcher is not running. Callboard process 52 (callboard tick) is working now; no pass follows it until a watcher runs." | start a watcher, which waits for the lock |
  | none | free | as today | start a watcher |

  Each says that deliveries, questions, and hook events wait. Only the rows
  with no watcher suggest starting one, and none suggests a kill.
- A stuck holder raises `[lock]` instead, as today. When no watcher runs
  either, `[lock]` says so too, since freeing the lock would not be enough.
- `[lock]` is raised only for a stuck holder. It adds the last step and how
  long ago that began, and keeps `kill <pid>`.
- The same reading serves `status`, `resources`, the console's status bar
  and health view, and what a waiting command prints, since each of them
  repeats the wrong advice today.

### Tests

Failing first, in `test/cli-slow-github.test.ts` unless named:

1. A review handoff is made while three PRs are due and `gh` is slow
   (written; fails on `main`).
2. `[watcher]` for a slow pass (written; fails on `main`), and each other row
   of the table: a moving `callboard tick` with a watcher waiting for it and
   with none, a watcher with no pass running, and neither.
3. No `[lock]` and no kill for a pass that moves (written; fails on `main`); `[lock]`
   with a kill for one whose step has not changed for 2 minutes, with and
   without a watcher.
4. A poll answered passes later stores its start as `polled_at`; one
   overtaken by a push or a body edit is dropped and read again.
5. A slow `pr create` spans passes, and the watcher is killed before, during,
   and after it: one PR, one `done` row. The same for a push.
   Then the create's answer is lost after GitHub took it, by a killed
   wrapper, by a non-zero exit, and by output with no URL: the PR is
   recorded, also when someone closed it before the recovery. With an
   unrelated PR from the same branch, base, and commit, or with no PR listed,
   `[publish]` asks, no second create runs, and the unrelated PR's title and
   body are untouched.
   An edit's answer is lost after GitHub took it: done, with no second edit;
   with a collaborator's edit in between, that edit stays, and
   `[pr-body-edited]` offers keep and restore, also with a newer approval
   waiting.
   An edit never reaches GitHub and its wrapper dies. The recovery read
   returns the old text late, and a collaborator edits the PR before the
   next tick takes that answer in: no edit goes out by itself, and a `pr
   retry` then writes nothing over the collaborator's text. Without a
   collaborator's edit, the retry sets the approved text once.
6. Q6 approved while Q5's create is in flight; the task closed meanwhile.
7. An unanswered visibility publishes nothing, records nothing, and leaves
   the follow-ups as they were.
8. A launch waits for its fetch, then starts from the fetched base.

The other tests keep a long budget (`CALLBOARD_GITHUB_WAIT_MS`, read only
inside a test home), so a busy machine does not push a fake `gh` into the
next pass. The simulator does the same and stays deterministic. The change
touches the engine and the schema, so it needs the full check.

## Outcome

[PR #181](https://github.com/thinkingfish/callboard/pull/181) merges this on
`slow-github`. A pass now gives GitHub at most 3 s in all, a write to GitHub
is settled by evidence before anything is sent again, and `[watcher]` and
`[lock]` tell a slow pass from a stuck one.

Built as planned, but for the differences below. The review of the plan (rounds
1 to 5) found that recovery could open a second PR, take over someone
else's, or overwrite a collaborator's edit, that the attention text took any
holder of the tick lock for the watcher, and that an edit sent again by
itself could act on a read a pass old.

The three tests under Evidence pass. With three PRs due and `gh` taking 3 s a
call, the pass that took 22 s ends within the test's 8 s.

What differs from the plan:

- A push that `git` did not finish in 120 s is recorded as failed, as on
  `main`, not pushed again. Repeating a push that hangs would go on without
  anyone being told. A push whose process is gone is pushed again.
- The step a pass reports is in two parts. A view of one workspace, and what
  a waiting command prints, leave out the PR and the task, which may be
  another workspace's.
- An unanswered merge on a scheduled run is followed by a read of the PR
  whatever its outcome, so a failure said after GitHub merged it closes the
  task too.

The review of the code (round 6) found four faults, each reproduced by a
failing test before its fix:

- A merge that ended between passes was sent again from the state read
  before it. A run's PR now merges only on a read made after the last write.
- A call whose wrapper alone had died was settled while its `gh` could still
  write. Every process of a call now carries its directory in the
  environment (`CALLBOARD_GITHUB_CALL`), and it has ended when none is left.
- A late create replaced a PR recorded by hand meanwhile. The recorded PR
  stays, and `[publish]` names the other.
- The console's health view said to wait for a holder it called stuck.

Round 8 found two more, again with failing tests first. Without `/proc`, a
call left by a reboot could have killed a process group that had taken its
number; nothing is signalled now unless it is shown to be the call's. And a
PR recorded in another spelling of its URL was taken for a different PR.

Found while building: a call was taken for dead when its child wrote its pid
between two looks at the file. The pid is read once now. The older CI and
schedule tests showed it.

Verification, of `53b5a32`, the commit the code's review converged on in
round 10:

- **Local (measured).** `npm run check` passed on a clean tree in 7m 08s,
  recorded by `callboard check`: 1,294 unit and CLI tests and 168 end-to-end
  tests, none skipped.
- **CI (measured).** Both jobs of the full check passed on PR #181.
- **Decision criteria.** `test/cli-slow-github.test.ts` covers the wait per
  pass, one `pr create` when its answer is lost, a collaborator's edit
  surviving recovery, and a poll keeping the time it began.
- **Not verified.** Every slow or lost answer in the tests comes from a fake
  `gh`. This entry has no measurement of a pass against GitHub itself while
  it is slow.

After round 10, a quick check on a busy machine failed three tests of
`test/cli-slow-github.test.ts`. The races were in the tests: a pass could
settle a write before the test had set what recovery was to find, and a `gh`
meant to be slow could start after it was made fast again. They and the
others that waited the same way now set the scene before the next pass.
Round 11 found that this still failed when a call ended before the pass that
started it ran again. The fake `gh` now holds a call until the test has seen
it under way (`hold`), in every test that needs to see one, scheduled merges
included. They pass with each pass delayed until its call has ended.

The lead's check before merging then failed one of those tests once, and the
fault was in `src/`. Ending a write at its limit listed the write's processes
once and then stopped them, so a `gh pr edit` started between the two was
missed, and reached GitHub. In a loop of that test with tracing, which widens
the gap, the edit landed in 5 of 72 runs. Callboard had not recorded it
wrongly: it settles a write only once no process of it is left, and then
reads GitHub. A pass now looks again until it finds none that is new. A
process in the midst of its exec also has no environment to read for a
moment, and could have been taken for gone; one in the wrapper's session
now keeps the write unsettled, and is never signalled. The same loop then
passed 72 of 72, and two tests make each case happen every time.

Round 15 found that this could hold a task's publishing for good, unsaid: a
process started with no environment (`env -i`) never shows one, and its
session can have the number a write from before a reboot had. Such a write,
past its limit, is now shown as `[publish]` and settled with `callboard pr
retry`, as where there is no `/proc`. A process of the write's own still
holds it, whatever the developer answered.

The full check that followed failed one simulator test: two runs of seed 3
differed. The network was failing at the time, and the simulator's `git
fetch` and `git ls-remote` of `origin` went to the real github.com, as they
do on `main`. There, a run waits and falls back; here, they spent the pass's
budget, so its steps waited for a later pass. Shortening the budget gives
the same divergence at the same event. The simulator now lets git use files
only. Looking for the cause also showed that a wait for GitHub moved the
simulator's clock by how long it took, since each look read the clock; it
reads it once now.

## Deferred or Reopen Items

- I160: tmux calls that never return. The step a stuck pass names will show
  such a hang, but does not end it.

## Appendix: Skills Invoked

The author's session was relaunched before this entry was closed, so the
list may be incomplete.

- `superpowers:systematic-debugging`: the cause, traced from the code and
  reproduced before the design.
- `superpowers:test-driven-development`: the failing tests.
- `engineering-journal`: this entry.
- `review-exchange` and `superpowers:receiving-code-review`: the review.
