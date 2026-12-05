---
status: shipped
opened: 2026-12-04
updated: 2026-12-04
prs: [100]
beta_skills: [pr-guide]
---

# Recurring tasks: a workspace's schedules

## Goal

The developer, 2026-12-03: "I have some routines in claude, I'd like to
start a new workspace and automate the updates/maintenance of these
projects"; "mostly these are supposed to run weekly". Callboard task
`callboard.73`. A schedule queues a task from a saved brief at each due
time, so routine maintenance runs without the developer starting it.
Lifecycle mode: single-PR.

The developer's three routines set the shape: a weekly summary whose own
runner owns its time contract and publishes a PR; a daily maintenance pass
that merges its own PR unless a human decision is needed; and a weekly
research digest that should catch up "from the last check in, not
duplicating past findings", and opens a PR for review.

## Decision Criteria

Written after the work started, from the brief:

1. At each due time the watcher queues at most one task, named and branched
   with its due date, planned from the schedule's template, `[ready]`, and
   started only with `--start`.
2. No pile-ups: while the last run's task is open, a due time queues
   nothing and is recorded as skipped; two in a row reach attention.
3. A due time missed while nothing ran runs once, not once per slot, unless
   `--catch-up all`.
4. A run's window (`{{since}}` to `{{until}}`) starts where the last
   successful run's ended, so windows never skip or overlap, and a failed
   run leaves its window to the next.
5. Under `auto-merge`, Callboard merges a run's PR only after the run
   reported done (or its review converged, with the journal entry closed),
   only when the PR is the run's own branch into its base, and only when
   every check succeeded, bound to the head it read, and never forces
   anything; `auto-merge-unless-asked` leaves a run that asked the
   developer anything to the developer.
6. Every due time reads `nowMs()`, so tests and the simulator advance it.

## Scope

- `src/core/schedule.ts`: cadences and due times in any IANA zone, across
  a change of offset; the brief's placeholders; a run's names; the
  briefing's section and PR-policy text.
- `src/schedule.ts`: the `schedules` and `schedule_runs` tables' rules, the
  watcher's step (`schedulePass`: settle, merge, then the due step), the
  views (`schedule list|show`, status, attention, the console's pane), and
  `schedule add|pause|resume|rm`.
- Changes elsewhere: the engine's pass runs the step; a scheduled solo
  worker may record its routine's PR (`callboard pr`); the worker's
  guardrails let a scheduled run push its own branch; `[ready]` names the
  schedule and is pushed; `task discard` of a run's task fails the run
  instead of deleting it; the fake `gh` merges.
- Not in scope: cadences other than daily and weekly, and a merge method
  other than squash.

## Evidence

- The first routine's runner (private, read by the lead) already owns its
  cutoff, catch-up, lock, validation, and publishing; Callboard takes only
  the schedule, the workspace, and surfacing failures.
- The lead's merge path (squash with `--match-head-commit`, the SHA read
  from `gh pr view`, never forced) is the one Callboard uses.
- `src/writer.ts` already adds, plans, and starts tasks from the watcher's
  pass (`startDocsTask`); runs follow it.

## Design and Implementation

- **When a run queues.** Only due times after `counts_from` (when the
  schedule was added or last resumed) and after the latest recorded run
  count. The latest of them queues; the earlier ones are counted on it
  (`missed`). With `--catch-up all`, the oldest queues, and the next waits
  until its task closes. Errors (a repository gone, a template removed)
  are recorded as runs too, so a due time is acted on once.
- **No pile-ups by task, not by outcome.** A run's task that is still open
  holds the next run, even when it reported done: under review, the
  developer closes it; under auto-merge, Callboard closes it after the
  merge (or at once, for a run that opened no PR). This keeps finished
  sessions from accumulating one per day.
- **The window.** Read from runs, never stored on the schedule: a run's
  since is the until of the last run before it that succeeded. A queued
  run's state is read from its task while open (a `done` report, or a
  merged PR, succeeds) and settled when the task closes.
- **Who pushes.** A pair or docs run goes through review, and Callboard
  publishes it as any pair task. A solo run's routine opens its own PR
  (the first routine's runner does), so the scheduled worker's briefing
  allows pushing its own branch, never forced, and opening a PR from it.
  The developer's schedule is the permission on record. This departs from
  the solo briefing's "never open a pull request" for scheduled runs only.
  The developer-preferences section says the same, whatever the push
  policy: the run's own branch only, with the private-name check before
  every push.
- **Merging only the run's work.** A solo run's worker names the PR it
  records, so a wrong number would name someone else's work. Before
  merging, or closing the task on a merge, Callboard checks the PR's
  repository against the one the task's checkout fetches from (a checkout
  it cannot name on GitHub matches nothing, since recording a PR checks
  the URL only against a GitHub origin), the polled head (the task's
  branch there, not a fork) and base (the task's base), and holds on
  anything else, with an item that says to fix the record or the PR and
  never offers to merge it, before any other reason to hold it, such as a
  run that asked under `auto-merge-unless-asked` (review rounds 2, 4,
  and 6). The watcher now
  reads `baseRefName` too. The poll's `passing` lets through a cancelled
  check, which the PR line may show as passing, but a merge Callboard makes
  itself may not: checks that ended neither failing nor succeeding are
  kept as unsettled and hold the merge. A head with no checks waits 10
  minutes first, since CI registers its checks shortly after a push, and
  then merges only on a successful read from after the wait, which
  Callboard asks for once on its next pass: the read from before may
  predate a check (review round 4). Nothing merges on a read that failed,
  and after one the watcher's own retry time holds, so an outage does not
  read the PR on every pass (review round 6). A
  pair run waits for its journal close: the first convergence's head
  matches the PR before the author has closed the entry, so the merge
  waits until the entry is closed in the converged head.
- **Due times on a skipped or repeated wall time.** A time a change of
  offset skips is read with the offset before the change (03:30 for
  02:30), on either side of UTC; a repeated time is due at its first
  instant. The first version read the skipped time an hour early west of
  UTC.
- **Questions.** The briefing tells a run to raise a human decision with
  `callboard ask`, never only in the PR description. An open question
  holds any merge; under `auto-merge-unless-asked`, any question the run
  asked leaves its PR to the developer, as `[schedule-merge]`.
- **Attention.** `[schedule-error]` (no task queued), `[schedule-skipped]`
  (two or more due times in a row, counting those one pass recorded
  together, while the open task stays open), and `[schedule-merge]` (an
  auto-merge PR that needs the developer: not the run's, checks that
  failed or did not all succeed, a conflict, requested changes, a closed
  PR, a failed merge, or a run that asked), kept for a removed schedule's
  last run too. A failed run is its task's own `[no-go]` item.
- **Simulator.** `RunConfig.schedule` (never drawn from a seed) adds a
  daily schedule beside the pair task, half-day clock jumps, and the
  developer closing runs and pausing the schedule. The `schedule`
  invariant checks, after every event, at most one open run per schedule,
  runs only at due times and in order, and contiguous windows.

## Outcome

Shipped: the branch `recurring-tasks` merges it, as PR #100. Each
criterion above is met. The reviewer (codex-reviewer) converged in round 8
on commit 9f968ac, after three rounds of findings (2, 4, and 6). Those rounds are where
the PR identity check, the checks that hold a merge, the journal-close
wait, the clock-change rule, the skip count, and the one push rule come
from. `callboard check` recorded `npm run check` passing on a clean tree
of 9f968ac (5m 52s). One full check of the earlier commit d6dde10 failed
in `test/runner-admission.test.ts`, which this branch does not touch. It
expected `projected-disk=0%` and got 1%. It passed when rerun alone, and
it is proposed as an idea for later. Every merge path ran against the
fake `gh`; none has run against a real GitHub PR. Tests, run by the author:
`test/schedule.test.ts` (core), `test/cli-schedule.test.ts` (due,
skipped-while-open, missed-then-once, catch-up all, paused, removed,
discarded, a run that fails, two schedules in one workspace, a run that
cannot queue, auto-merge and unless-asked, skips one pass recorded
together, a PR that is not the run's, a cancelled check, a head with no
checks, a read from before the wait or a failed one, a checkout whose
origin is not on GitHub, a merged PR from another branch, a removed
schedule's held merge, and a pair run through both convergences), `test/cli-lanes.test.ts`
(schedule reads scoped to a session's workspace),
`test/e2e-schedule.test.ts` (a started run that auto-merges; a run in a
bubblewrap lane), and `test/sim-scenarios.test.ts` (the schedule in the
simulator).

## Derived Documents

- `docs/design-m1.md`: "Recurring tasks (callboard.73)".

## Deferred or Reopen Items

- Cadences beyond daily and weekly (every N days, monthly) wait for a
  routine that needs one.

## Skill Feedback

### pr-guide (beta)

- **Friction** — The PR body was asked for with a repository preference of
  about 400 words (decisions first). The skill says "Do not impose a fixed
  word count." I kept the four merge decisions whole and let the body run
  to about 500 words, and I said so to the developer when asking for
  approval. The skill gives no rule for when a stated length target
  should win.
- **Confirmation** — "Separate these claims" held. The validation section
  says the full check passed at 9f968ac, that a second agent converged,
  and that no merge has run against a real GitHub PR, without folding them
  into one "all verified".

## Appendix: Skills Invoked

The context of this effort was compacted once; skills invoked before the
compaction are known only from its summary.

- `engineering-journal` — this entry, opened and closed.
- `review-exchange` — answering review rounds 2, 4, and 6.
- `pr-guide` (beta) — the PR body for #100.
