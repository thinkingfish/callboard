---
status: open
opened: 2026-12-03
updated: 2026-12-03
---

# Unit-only test runs pass runs held by the end-to-end limit

A run of unit files only now starts ahead of earlier runs that wait on
the end-to-end limit, instead of waiting behind every earlier run in the
test queue. Callboard task `callboard.96`, from idea I89. Single-PR
lifecycle.

## Goal

An author's one-file unit rerun starts when the machine has room for it,
not when every full run queued before it has started.

## Decision Criteria

Written at the start of the work:

1. With runs with end-to-end files waiting on the limit, a one-file unit
   run starts at once when its own footprint fits.
2. A full run that waits on CPU, disk, memory, or pressure alone is not
   passed by a unit run.
3. A run that passes others says so, waiting and starting, and the log
   records it.

## Evidence

- Seen on 2026-12-03 (reported in I89, not re-measured here): a rerun of
  `test/park-shutdown.test.ts` (cost 0.5) waited over 40 minutes with
  "3 earlier runs waiting first" while full runs went one at a time, at a
  load of about 12 on 16 cores.
- Cause: the end-to-end limit already left unit-only runs alone, but the
  first-come ticket did not. `admit` counted every earlier live waiter as
  ahead, and `judge` refused while that count was above zero
  (`callboard@4482f98:test/admission.ts:637` and `:248`).

## Design and Implementation

- A ticket now records whether its run has end-to-end files and the
  limit it waits under (`e2e`, `e2eRuns`). Tickets from older runners
  lack both and are never passed.
- `queue()` in `test/admission.ts` splits the earlier waiters. A run of
  unit files only passes an earlier run with end-to-end files when, at
  this check, the runs in progress fill that run's limit. It judges this
  from the runs in progress, not from the earlier run's last check, so a
  limit that freed a moment ago already counts. Every other earlier
  waiter goes first: unit-only runs, tickets of unknown kind, and full
  runs the limit lets go.
- Starvation. The full run passed is often held by CPU as well (at load
  12, a full run's projection does not fit), so the rule could not be
  "pass only waiters held by the limit alone"; that would not have helped
  the case above. A run held by the limit cannot start before a run in
  progress ends, whatever else holds it. Once the limit lets it go, it
  waits on the machine alone, no new unit run passes it, and the unit
  runs already admitted end. Its delay is bounded by those runs, which
  are short.
- Passing frees a run from the line, not from the machine: it still
  needs its own room, and `judge` still holds it by CPU, disk, memory,
  pressure, and the cap.
- Lines: waiting, "…; ahead of 2 earlier runs that wait on the
  end-to-end limit (this run has unit files only); next check in 10 s";
  starting without a wait, "starting ahead of 1 earlier run that waits
  on the end-to-end limit (this run has unit files only): CPU …"
  (`admittedLine`). The admission log line gains `passed=<n>`.
- Docs: the queue in `AGENTS.md`, the test runner's section in
  `docs/design-m1.md`, and the headers of `test/admission.ts` and
  `test/run.ts`.

## Outcome

Open until review converges. Verification: unit tests in
`test/admission.test.ts` for both criteria and the lines; the runner test
in `test/runner.test.ts` starts a unit-only run while a third full run
waits on the limit, and checks its line and `passed=1`.

## Deferred or Reopen Items

- Runners on branches without this change still write tickets without a
  kind, so a unit run cannot pass them until those branches merge main.

## Appendix: Skills Invoked

- `engineering-journal` — this entry.
