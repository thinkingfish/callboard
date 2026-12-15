---
status: shipped
opened: 2026-12-09
updated: 2026-12-14
prs: [129]
---

# Stop the coverage test's fixture from hanging a test run

Every fixture process `test/coverage.test.ts` starts is now killed when its
test ends, whatever happened, and the fixture exits by itself once the
directory of the file it waits for is gone. Callboard task `callboard.150`.
Single-PR lifecycle: branch `coverage-fixture-hang`.

## Goal

On 2026-12-08 two runs at once, on a busy machine (about 13 of 16 cores),
each sat for more than 40 minutes in `test/coverage.test.ts`: callboard.138's
full check and callboard.147's quick check. In each, the test file's process
had one child left, `test/fixtures/coverage/work.ts after <tmp>/go`, polling
for a gate whose temp directory was already removed. The child's stdout pipe
kept the test file's event loop alive, so `node --test` never ended the file,
and the run's place in the test queue was never freed.

## Evidence

- The args (`after <gate>`, no step) match one test only: "a process whose
  coverage directory is gone stops recording, and exits once its work is
  done". It killed its fixture only after its 15 s race, with no `t.after`,
  so a throw between `started()` and the race orphaned the child. The one
  step there that can throw is `rmSync(dir, { recursive: true })`, which
  fails with ENOTEMPTY when the fixture's coverage preload adds a file as
  the removal empties the directory: likelier under load.
- Reproduced by throwing an ENOTEMPTY in place of that `rmSync`: the test
  failed in 180 ms, and the file did not exit until `timeout 120` killed it
  (exit 124).
- `work()` had the same gap: a throw in its `waitFor` left an `idle` or
  `busy` fixture running. Two `idle` fixtures from another worktree's runs of
  this file were found still running on 2026-12-09, almost four days old,
  each under its test file's process.

## Decisions

- **Kill at the test's end, in the helpers.** `started()` and `work()` take
  the test and register `t.after(() => child.kill('SIGKILL'))` as they spawn
  (`killedAtEnd`), as does the lane test's bwrap spawn. The two tests that
  registered their own kill no longer do. node:test runs `after` hooks in
  the order registered and stops at the first that throws; `tempDir`'s
  cleanup, registered first, catches its own errors, so the kill always runs.
- **The fixture exits 3 once its gate's directory is gone.** Each file it
  waits for (`after`'s and `late`'s gate, `hold`'s gate and go) is read
  through `there()`, which exits the process with status 3 when the file's
  directory no longer exists. Status 3 is no status a test waits for, so a
  test that wanted the wait to end fails rather than passes. Either half
  alone ends the reproduction's file in about a second.
- **A wait on a fixture's output fails once that output ends.** The ready
  wait (`started()`, `work()`) and `readLines` fail when the fixture's
  stdout ends without the line they wait for, and the new test has a
  deadline of its own (`WAIT_BUDGET_MS`) for a fixture alive but silent; a
  timed-out test still runs its `after` hooks. Review round 1: a fixture
  that exited before saying "working" left that test, and its three
  siblings, waiting forever (reproduced by exiting `hold` right after its
  gate: no result in 90 s; with the change, a failure naming the fixture
  in 1 s, nothing left running).
- **The removal retries.** The test's `rmSync` passes `maxRetries: 10`,
  which Node retries on ENOTEMPTY. This race shows only under load, so it
  has no failing-first test; the two changes above make it a plain test
  failure rather than a hang.
- **No per-file budget in the runner here.** The brief made it optional. A
  file kept alive after its tests by a live handle is not ended by
  node:test's per-test timeout, so it would need a watchdog in
  `test/run.ts` over both phases' file processes, a change to the runner
  that needs the full check. Proposed as an idea instead.

## Tests

- New: "the fixture exits by itself once the directory of the file it waits
  for is gone, at its gate or at work toward go": `after`, `late`, and
  `hold` waiting at their gates, and `hold` working toward go, each exit 3
  once that directory is removed. Before the fixture change it failed with
  "timed out waiting for the fixture to exit"; that failing run itself ended
  in 23 s, as the kills at the test's end reaped the four fixtures.
- The reproduction (injected throw), with the fix: the file ends in 1 s,
  with the kill alone and with the fixture's exit alone.

## Outcome

Shipped in PR #129 (branch `coverage-fixture-hang`), from commits 41845c3
and 28aa043. The review converged at round 3 on 28aa043, and the full check
(`callboard check --task callboard.150`) passed on a clean tree of that
commit. Against the brief:

- Every fixture a coverage test spawns is killed when its test ends, whatever
  happened (`killedAtEnd`, in `started()`, `work()`, and the lane test's
  spawn).
- The fixture exits with status 3 once the directory of the file it waits
  for is gone (`there()` in `test/fixtures/coverage/work.ts`).
- The runner's per-file budget, which the brief made optional, was not done.

## Deferred or Reopen Items

- A watchdog in `test/run.ts` that ends a test file outliving a generous
  budget, and names it, so that no leftover handle can hang the queue.
  Proposed to the developer as an idea.

## Appendix: Skills Invoked

The roster is incomplete: the session that did the work was ended at a
handoff, and its list of skills did not carry over.

- `engineering-journal`: closing this entry.
