---
status: shipped
opened: 2027-01-01
updated: 2027-01-02
prs: [265]
---

# Small faults in test runs

Callboard task `callboard.292`, from ideas I557, I545, I409, and I442.
Single-PR lifecycle for the branch `small-tests`, which merges this entry. The
branch builds on `nested-tests` (`callboard.286`).

## Goal

Fix four faults of test runs that do not depend on one another, each in a
commit of its own.

## Decision Criteria

- Each fault is shown to happen still before it is fixed.
- I557's cause is measured, not taken from the idea's guess.
- No CPU limit is raised if shared setup or a split keeps the files under it.
- A run that opens the developer's locks again fails.

## What was found and done

All four still happened. The measurements are of this machine (16 cores, other
runs beside), at `09ed1711` and after.

**A waiting run's place in the queue (I557).** The guess was half right: a
reading of `/proc/locks` skips a held lock when another is dropped between two
of its pages. But the code already read again, until two readings in a row
agreed, and the commit whose CI failed had that. Agreement proves nothing. One
process that takes and drops the same lock leaves the same text each time, with
the same line missing. With one such process and 300 locks held:

| | Readings that missed a held lock |
| --- | --- |
| one reading | 2,987 of 3,000 |
| `procLocks` before, two readings that agree | 1,212 of 3,000 |
| `procLocks` after | 2 of 1,000 |

Each counts as a miss when any one of the 300 is missing, so the chance for one
ticket is far smaller. `procLocks` now reads once, and reads again only for a
file that is there and that no reading named, up to ten readings in all. Both
its callers, `queuePlace` and `placeHolder`, get that. The CI failure itself was
not reproduced: that this is its cause is inferred from the fault, which gives
exactly its symptom.

**The CPU limit of the CI retest files (I545).** `cli-ci-retest` used 80 s and
`cli-ci-retest-slow` 83 s, where 75 s are allowed. Each already makes its setup
once. Nearly all the rest is `git`, which each pass runs many times as real
processes. So they are split by subject, with no limit raised and the same 25
cases:

| File | CPU |
| --- | --- |
| `cli-ci-retest`: what CI is asked for | 58 s |
| `cli-ci-retest-told`: who is told of a run | 37 s |
| `cli-ci-retest-slow`: what is asked while GitHub is slow | 39 s |
| `cli-ci-retest-unsent`: a request made and not yet sent | 58 s |

**Lock files of the real home (I409).** A temporary log in `src/ticklock.ts`, in
a run of 112 unit files, named two: `advisor-memory` and `usage`. Each builds a
view from a database of its own, but the view looks at the watcher and tick
locks of the home the environment names. CI's first full run with the guard
(53267781974) named four CLI files that do the same in the test's own process:
`cli-briefing`, `cli-carry`, `cli-stale-text`, and `cli-standing`. Its
end-to-end files named none. All six now name a home of their own (`ownHome`
and `inHome` in `test/base.ts`). The guard, `test/real-home.ts`, is loaded in
every test file's process: it refuses such an open, and fails the file even when
the code under test swallows the refusal. It does not see a process that a test
starts.

**Runs with a queue directory of their own (I442).** `callboard tests` now looks
in `/proc` for runs of `test/run.ts` whose queue directory is another one, and
lists each last, with its directory and task. A workspace's view names its own
and counts the rest. They are not counted in the queue and cannot be moved, and
the console does not show them. Left out are runs under another run, and runs
whose queue is in a test run's `cb-run-*` directory, which the runner's own
tests start. On this machine it named a run started with its own
`XDG_RUNTIME_DIR`, and left out the nested runs of `test/runner-queue.test.ts`
going at the same time. The look took 43 ms with the rest of the view.

## Results

Each new test failed before its change:

| Test | Failure before |
| --- | --- |
| `waiting`, "a lock one reading of /proc/locks skips…" | holders `[]`, expected `[4242]` |
| `real-home`, "a run fails when a test…" (3) | the run exits 0, expected 1 |
| `testqueue`, "callboard tests names the runs that wait in a queue directory of their own…" | none named, expected two (the view's fields were there, empty) |

With the guard and before their fix, 7 tests of `advisor-memory` and 6 of
`usage` failed, and the four CLI files failed in CI. The split has no failing test: the limit itself is the check.

## Deferred

`test/ci-times.json` still has the times from before the split, so CI's parts
are a little uneven until `node test/parts.ts --refresh` is run on passing runs
that have the new files.

## Appendix: Skills Invoked

- `superpowers:systematic-debugging` — the cause of I557 and I409 before a fix.
- `superpowers:test-driven-development` — failing tests before each fix.
- `engineering-journal` — this entry.
