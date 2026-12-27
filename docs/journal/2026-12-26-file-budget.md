---
status: shipped
opened: 2026-12-26
updated: 2026-12-27
prs: [179]
---

# End a test file that outlives a generous budget

Callboard task `callboard.205`, for report I252. Single-PR lifecycle: branch
`runner-budget`.

## Goal

A test file that never ends no longer holds its run, and the run's place in
the test queue, until someone kills it. The runner ends the file, names it
and what it still ran, and fails the run. The cause seen before was removed in
[the coverage fixture's hang](2026-12-09-coverage-fixture-hang.md), which
deferred this budget.

## Decision Criteria

From the brief: a false kill is worse than a slow run, so the budget is
generous and rests on the times the runner keeps; ending a file goes through
the shutdown of #168; nothing the file started is left behind.

## Evidence

- Still so on main (255f9c7): a file whose one test passes and leaves a child
  with a piped stdout keeps the run going. Both new runner tests, one for each
  phase, reported the fixture's test `ok` and then failed after 60 s with "the
  quick check ended within a minute".
- The longest time recorded for a unit or CLI file is 112 s
  (`test/runner.test.ts`). No time is recorded for end-to-end files. In the
  admission log of 2026-12-22 to 2026-12-26, 81 whole runs took 346 s at the
  median and 1075 s at most, which bounds what any one file took in them.
- `node --test` waits for a file's stdout to close as well as for its process.
  A passing file that left `sleep 12` with its stdout inherited held the phase
  for 12 s after it exited, and passed.

## Decisions

- **Ten times the file's last passing time, and at least 20 minutes.** The
  least is above the longest whole run in the log, so a file must take longer
  than any suite did there. Today it applies to every file: ten times
  112 s is under 19 minutes. The factor takes over for a file that grows past
  2 minutes. `CALLBOARD_TEST_FILE_BUDGET_MS` sets the least, for a debugger and
  for the runner's tests.
- **Only time the file could run counts.** Time the CPU gate holds a file is
  left out, and one look at the processes adds at most two intervals (10 s), so
  a machine that slept brings no file nearer its budget.
- **The file ends, not the run.** The other files still run and report, and
  the run fails at the end. The file fails its tier even where its process
  exits 0 at the signal, and its time is not recorded.
- **One shutdown.** `stopTests`'s steps (signal, grace, SIGKILL, wait) are now
  `shutDown`, which a stopped run uses on the process group and an ended file
  on its own processes. A file has no process group of its own, as node:test
  starts it and Node cannot set one, so its processes are found by parent in
  `/proc`.
- **A stopped run waits for the files it is ending.** `node --test` may end
  with the file while a child that ignores SIGTERM still has its grace time.
  A signal then found no test process, and the runner exited and left the
  child running (review round 1).
- **Every run's budgets read the recorded times**, also a run that passes
  `node --test` options of its own, which neither orders its files by them nor
  records any (review round 1).
- **A process seen under the file stays the file's when its parent ends**,
  while it is in the run's process group. One that left the group is let go:
  a tmux server may be the developer's.
- **The runner watches `/proc`, not the CPU gate's connections**, so the budget
  holds with the gate off or unreachable. Without `/proc` there is no budget.

## Tests

- `test/file-budget.test.ts`: the budget's rules on made-up process lists.
- `test/runner-budget.test.ts`: the runner ends a unit file with a child that
  ignores SIGTERM, and an end-to-end file that exits 0 at SIGTERM. Neither
  leaves a process, a directory, or a held place. A run stopped while it ends
  a file leaves none either, and a recorded time gives the same budget with
  and without an option of the run's own.
- `test/cpugate.test.ts`: the gate says which files it holds.

## Outcome

[PR #179](https://github.com/thinkingfish/callboard/pull/179) merges the
change from `runner-budget`. The runner ends a test file that runs past its
budget, with the processes it still runs, names both, and fails the run.

- **Review.** Converged at round 3 on de96975, after the two fixes from
  round 1.
- **Check (measured).** `npm run check` passed on a clean tree of de96975 in
  11m 26s, recorded by `callboard check`: 1,274 unit and CLI tests and 168
  end-to-end tests.

## Deferred or Reopen Items

- A child that holds the output of a file that started and exited between two
  looks (5 s apart) is not seen under the file, and still holds the run.
  Proposed to the developer as idea I358.

## Appendix: Skills Invoked

The effort resumed in a new session before the close, so this list may be
incomplete.

- `superpowers:test-driven-development`: the failing tests came first.
- `engineering-journal`: this entry and its close.
